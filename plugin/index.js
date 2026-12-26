const { Plugins, Actions, log, EventEmitter } = require('./utils/plugin');
const path = require('path');
const { AudioWorker } = require('./audioWorker');

const plugin = new Plugins('appvolume');
const scriptPath = path.join(__dirname, 'scripts', 'AudioControl.ps1');

// One long-running PowerShell process serves every audio request
const worker = new AudioWorker(scriptPath, log);
worker.start();

// Store mute state and settings per context
const muteStates = {};
const contextSettings = {};
const pollingContexts = new Set();  // control buttons currently on screen
let pollingTimer = null;
let pollInFlight = false;

const POLLING_INTERVAL = 2000;  // 2 seconds; one status query costs ~50 ms in the worker

// Bump when the icon rendering changes, so buttons re-fetch cached icons.
// 2: small exe icons fill the button; window icon for apps like Minecraft.
const ICON_CACHE_VERSION = 2;

plugin.didReceiveGlobalSettings = ({ payload: { settings } }) => {
    log.info('didReceiveGlobalSettings', settings);
};

// ==================== Event Logger Action ====================
// Store contexts for event logger to broadcast events
const eventLoggerContexts = new Set();
// Track which PI is currently open for eventlogger
let eventLoggerActivePI = null;

// Helper function to send event to eventlogger PI
function sendEventToLogger(eventType, application) {
    if (eventLoggerActivePI) {
        log.info(`Sending ${eventType} event to PI: ${application}`);
        plugin.ws.send(JSON.stringify({
            action: 'com.mirabox.streamdock.appvolume.eventlogger',
            context: eventLoggerActivePI,
            event: 'sendToPropertyInspector',
            payload: {
                event: 'applicationEvent',
                data: { type: eventType, application, timestamp: new Date().toISOString() }
            }
        }));
    } else {
        log.info(`No active PI for ${eventType}: ${application}`);
    }
}

// Listen for application launch events
plugin.applicationDidLaunch = (data) => {
    log.info('applicationDidLaunch', data);
    const application = data.payload?.application || 'Unknown';
    sendEventToLogger('launch', application);
};

// Listen for application terminate events
plugin.applicationDidTerminate = (data) => {
    log.info('applicationDidTerminate', data);
    const application = data.payload?.application || 'Unknown';
    sendEventToLogger('terminate', application);
};

// Event Logger Action Handler
plugin.eventlogger = new Actions({
    default: {},
    _willAppear({ context, payload }) {
        log.info("eventlogger: willAppear", context);
        eventLoggerContexts.add(context);
        plugin.setTitle(context, "Events");
    },
    _willDisappear({ context }) {
        log.info('eventlogger: willDisappear', context);
        eventLoggerContexts.delete(context);
        if (eventLoggerActivePI === context) {
            eventLoggerActivePI = null;
        }
    },
    _propertyInspectorDidAppear({ context }) {
        log.info('eventlogger: propertyInspectorDidAppear', context);
        eventLoggerActivePI = context;
    },
    _propertyInspectorDidDisappear({ context }) {
        log.info('eventlogger: propertyInspectorDidDisappear', context);
        if (eventLoggerActivePI === context) {
            eventLoggerActivePI = null;
        }
    },
    sendToPlugin({ payload, context }) {
        log.info('eventlogger: sendToPlugin received:', payload);
        if (payload.event === 'piReady') {
            log.info('Event Logger PI is ready, context:', context);
            eventLoggerActivePI = context;
        }
    },
    keyUp({ context, payload }) {
        log.info('eventlogger: keyUp', context);
        // Button press can be used to trigger a test event or show status
        plugin.showOk(context);
    }
});

plugin.control = new Actions({
    default: {},
    async _willAppear({ context, payload }) {
        log.info("control: willAppear", context);
        const settings = payload.settings || {};

        // Cache settings for this context
        contextSettings[context] = { ...settings };

        // Initial check
        if (settings.selectedProcessName) {
            log.info(`Looking up PID for process: ${settings.selectedProcessName}`);
            findPidAndUpdateIcon(context, settings);
        } else if (settings.selectedAppPid) {
            checkMuteAndUpdateIcon(context, settings.selectedAppPid, settings);
        }

        // Start polling timer
        startPolling(context);
    },
    _willDisappear({ context }) {
        log.info('willDisAppear', context);

        // Stop polling timer
        stopPolling(context);

        delete muteStates[context];
        delete contextSettings[context];
    },
    _propertyInspectorDidAppear({ context }) {
    },

    // Called when settings change (e.g., user selects a new app)
    _didReceiveSettings({ context, payload }) {
        const settings = payload.settings || {};
        log.info('didReceiveSettings for context:', context, 'settings:', settings);

        // Update cached settings
        contextSettings[context] = { ...settings };

        // Immediately check new app status
        if (settings.selectedProcessName) {
            findPidAndUpdateIcon(context, settings);
        } else if (settings.selectedAppPid) {
            checkMuteAndUpdateIcon(context, settings.selectedAppPid, settings);
        }
    },

    sendToPlugin({ payload, context }) {
        log.info('sendToPlugin received:', payload);
        if (payload.event === 'getAppList') {
            worker.call('list').then((appList) => {
                log.info('Got appList:', appList);
                plugin.sendToPropertyInspector({ event: 'appList', data: appList });
            }).catch((error) => {
                log.error(`getAppList error: ${error}`);
            });
        }
    },
    keyUp({ context, payload }) {
        log.info('keyUp', context);
        const settings = payload.settings || {};

        // Update cached settings
        contextSettings[context] = { ...settings };

        // Try to get current PID using process name first
        const processName = settings.selectedProcessName;

        if (processName) {
            // Get current PID by process name, then toggle
            worker.call('getpid', { name: processName }).then((currentPid) => {
                if (currentPid > 0) {
                    toggleMuteWithPid(context, currentPid);
                } else {
                    log.info(`Process ${processName} is not running`);
                    showNotRunning(context, settings);
                }
            }).catch((error) => {
                log.error(`getpid error: ${error}`);
                showNotRunning(context, settings);
            });
        } else {
            plugin.setTitle(context, "No App");
        }
    },
    dialDown({ context, payload }) { },
    dialRotate({ context, payload }) { }
});

// Add a button to the shared poll. A single timer serves every button.
function startPolling(context) {
    pollingContexts.add(context);
    if (!pollingTimer) {
        log.info(`Starting shared ${POLLING_INTERVAL} ms polling`);
        pollingTimer = setInterval(pollAllStatus, POLLING_INTERVAL);
    }
}

// Remove a button from the shared poll; stop the timer when none are left.
function stopPolling(context) {
    pollingContexts.delete(context);
    if (pollingTimer && pollingContexts.size === 0) {
        log.info('Stopping shared polling');
        clearInterval(pollingTimer);
        pollingTimer = null;
    }
}

// One worker request covers every visible button.
function pollAllStatus() {
    if (pollInFlight) return;  // previous poll still running: skip this tick

    const names = new Set();
    for (const context of pollingContexts) {
        const name = contextSettings[context]?.selectedProcessName;
        if (name) names.add(name);
    }
    if (names.size === 0) return;

    pollInFlight = true;
    worker.call('status', { names: [...names] }).then((status) => {
        for (const context of pollingContexts) {
            const settings = contextSettings[context];
            const name = settings?.selectedProcessName;
            if (!name) continue;

            // Process names are matched case-insensitively by the worker
            const key = Object.keys(status).find((k) => k.toLowerCase() === name.toLowerCase());
            const entry = key ? status[key] : null;
            if (entry && entry.pid > 0) {
                handleAppRunning(context, entry.pid, entry.muted, settings);
            } else {
                handleAppNotRunning(context, settings);
            }
        }
    }).catch((error) => {
        // Worker restarting or timed out: keep the current icons, try next tick
        log.error(`poll error: ${error}`);
    }).finally(() => {
        pollInFlight = false;
    });
}

// Handle when app is running
function handleAppRunning(context, pid, isMuted, settings) {
    const previousMuted = muteStates[context];

    // Only update if state changed
    if (previousMuted !== isMuted || previousMuted === undefined) {
        log.info(`Status changed for ${settings.selectedProcessName}: muted=${isMuted}`);
        muteStates[context] = isMuted;

        // Clear "Not Running" title
        plugin.setTitle(context, "");

        // Update icon based on mute status (re-fetch if the cache is from an
        // older icon renderer)
        const cacheValid = settings.iconCacheVersion === ICON_CACHE_VERSION;
        if (!cacheValid) {
            fetchAndSetIcon(context, pid, isMuted, true);
        } else if (isMuted && settings.cachedIconGrayscale) {
            plugin.setImage(context, settings.cachedIconGrayscale);
        } else if (!isMuted && settings.cachedIconBase64) {
            plugin.setImage(context, settings.cachedIconBase64);
        } else {
            // Need to fetch icon
            fetchAndSetIcon(context, pid, isMuted, true);
        }
    }
}

// Handle when app is not running
function handleAppNotRunning(context, settings) {
    const wasRunning = muteStates[context] !== 'not_running';

    if (wasRunning) {
        log.info(`App stopped running: ${settings.selectedProcessName}`);
        muteStates[context] = 'not_running';
        showNotRunning(context, settings);
    }
}

// Save settings with merge (preserves existing settings)
function saveSettings(context, newSettings) {
    const existing = contextSettings[context] || {};
    const merged = { ...existing, ...newSettings };
    // Mark icon caches with the renderer version that produced them
    if (Object.keys(newSettings).some((k) => k.startsWith('cachedIcon'))) {
        merged.iconCacheVersion = ICON_CACHE_VERSION;
    }
    contextSettings[context] = merged;
    log.info('Saving merged settings:', Object.keys(merged));
    plugin.setSettings(context, merged);
}

// Show not running state with dimmed (dark grayscale) icon - no title
function showNotRunning(context, settings) {
    // Clear any title - just show the dimmed icon
    plugin.setTitle(context, "");
    if (settings.cachedIconDimmed) {
        log.info('Using cached dimmed icon');
        plugin.setImage(context, settings.cachedIconDimmed);
    } else if (settings.cachedIconGrayscale) {
        // Fallback to grayscale if dimmed not available
        log.info('Using cached grayscale icon (dimmed not available)');
        plugin.setImage(context, settings.cachedIconGrayscale);
    }
}

// Toggle mute using a specific PID
function toggleMuteWithPid(context, pid) {
    worker.call('toggle', { pid }).then((isMuted) => {
        log.info(`Toggle result for PID ${pid}: isMuted=${isMuted}`);

        // Store mute state
        muteStates[context] = isMuted;

        // Clear title
        plugin.setTitle(context, "");

        // Update icon based on mute status (and cache it)
        fetchAndSetIcon(context, pid, isMuted, true);
    }).catch((error) => {
        log.error(`toggle mute error: ${error}`);
        plugin.setTitle(context, "Error");
    });
}

// Find PID by process name and update icon
function findPidAndUpdateIcon(context, settings) {
    const processName = settings.selectedProcessName;
    if (!processName) return;

    log.info(`Finding PID for process: ${processName}`);
    worker.call('getpid', { name: processName }).then((pid) => {
        if (pid > 0) {
            log.info(`Found PID ${pid} for process ${processName}`);
            checkMuteAndUpdateIcon(context, pid, settings);
        } else {
            log.info(`Process ${processName} is not running (pid: ${pid})`);
            showNotRunning(context, settings);
        }
    }).catch((error) => {
        log.error(`getpid error: ${error}`);
        showNotRunning(context, settings);
    });
}

// Check mute status and update icon accordingly
function checkMuteAndUpdateIcon(context, pid, settings) {
    if (!pid) return;

    log.info(`Checking mute status for PID ${pid}`);
    worker.call('getmute', { pid }).then((isMuted) => {
        log.info(`Mute status for PID ${pid}: ${isMuted}`);

        // Store mute state
        muteStates[context] = isMuted;

        // Clear any "Not Running" title
        plugin.setTitle(context, "");

        // Fetch and set icon based on mute status, save to settings
        fetchAndSetIcon(context, pid, isMuted, true);
    }).catch((error) => {
        log.error(`getmute error: ${error}`);
        // App might not be running
        showNotRunning(context, settings);
    });
}

// Ask the worker for an icon; resolves to a data URL, or null if none.
function getIcon(pid, { grayscale = false, dimmed = false } = {}) {
    return worker.call('geticon', { pid, grayscale, dimmed }).then((iconData) => {
        return (typeof iconData === 'string' && iconData.startsWith('data:image/png;base64,')) ? iconData : null;
    });
}

// Helper function to fetch app icon and set it on the button
function fetchAndSetIcon(context, pid, grayscale = false, saveToSettings = false) {
    if (!pid) return;

    log.info(`Fetching icon for PID ${pid}, grayscale: ${grayscale}, saveToSettings: ${saveToSettings}`);

    getIcon(pid, { grayscale }).then((iconData) => {
        if (!iconData) {
            log.info(`No icon returned for PID ${pid}`);
            return;
        }
        log.info(`Got icon for PID ${pid}, length: ${iconData.length}, grayscale: ${grayscale}`);

        // Display the icon
        plugin.setImage(context, iconData);

        // Cache both versions if saveToSettings is true
        if (saveToSettings) {
            if (grayscale) {
                // We got grayscale, save it and also fetch color for caching
                log.info('Saving grayscale icon to settings');
                saveSettings(context, { cachedIconGrayscale: iconData });
                fetchColorForCache(context, pid);
            } else {
                // We got color, save it and also fetch grayscale for caching
                log.info('Saving color icon to settings');
                saveSettings(context, { cachedIconBase64: iconData });
                fetchGrayscaleForCache(context, pid);
            }
        }
    }).catch((error) => {
        log.error(`geticon error: ${error}`);
    });
}

// Fetch color icon for caching (don't display it)
function fetchColorForCache(context, pid) {
    getIcon(pid).then((iconData) => {
        if (iconData) {
            log.info('Caching color icon');
            saveSettings(context, { cachedIconBase64: iconData });
        }
    }).catch(() => { });
}

// Fetch grayscale icon for caching (don't display it)
function fetchGrayscaleForCache(context, pid) {
    getIcon(pid, { grayscale: true }).then((iconData) => {
        if (iconData) {
            log.info('Caching grayscale icon');
            saveSettings(context, { cachedIconGrayscale: iconData });
            // Also cache dimmed version for "not running" state
            fetchDimmedForCache(context, pid);
        }
    }).catch(() => { });
}

// Fetch dimmed icon for caching (dark grayscale for "not running" state)
function fetchDimmedForCache(context, pid) {
    getIcon(pid, { dimmed: true }).then((iconData) => {
        if (iconData) {
            log.info('Caching dimmed icon');
            saveSettings(context, { cachedIconDimmed: iconData });
        }
    }).catch(() => { });
}
