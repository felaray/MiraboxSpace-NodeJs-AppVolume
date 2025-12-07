const { Plugins, Actions, log, EventEmitter } = require('./utils/plugin');
const { exec } = require('child_process');
const path = require('path');

const plugin = new Plugins('appvolume');
const scriptPath = path.join(__dirname, 'scripts', 'AudioControl.ps1');

// Store mute state, settings, and polling timers per context
const muteStates = {};
const contextSettings = {};
const pollingTimers = {};  // Store polling timers for cleanup

const POLLING_INTERVAL = 5000;  // 5 seconds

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
            const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command list`;
            log.info('Executing command:', command);
            exec(command, { encoding: 'utf8' }, (error, stdout, stderr) => {
                if (error) {
                    log.error(`getAppList error: ${error}`);
                    log.error(`stderr: ${stderr}`);
                    return;
                }
                log.info(`getAppList stdout raw: ${stdout}`);
                try {
                    const appList = JSON.parse(stdout);
                    log.info('Parsed appList:', appList);
                    plugin.sendToPropertyInspector({ event: 'appList', data: appList });
                } catch (e) {
                    log.error('Failed to parse app list JSON', e);
                    log.error('Raw stdout was:', stdout);
                }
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
            const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command getpid -ProcessName "${processName}"`;
            exec(command, { encoding: 'utf8' }, (error, stdout, stderr) => {
                if (error) {
                    log.error(`getpid error: ${error}`);
                    showNotRunning(context, settings);
                    return;
                }

                const currentPid = parseInt(stdout.trim());
                if (currentPid > 0) {
                    toggleMuteWithPid(context, currentPid);
                } else {
                    log.info(`Process ${processName} is not running`);
                    showNotRunning(context, settings);
                }
            });
        } else {
            plugin.setTitle(context, "No App");
        }
    },
    dialDown({ context, payload }) { },
    dialRotate({ context, payload }) { }
});

// Start polling for app status
function startPolling(context) {
    // Clear any existing timer
    stopPolling(context);

    log.info(`Starting 5-second polling for context: ${context}`);

    pollingTimers[context] = setInterval(() => {
        pollAppStatus(context);
    }, POLLING_INTERVAL);
}

// Stop polling for app status
function stopPolling(context) {
    if (pollingTimers[context]) {
        log.info(`Stopping polling for context: ${context}`);
        clearInterval(pollingTimers[context]);
        delete pollingTimers[context];
    }
}

// Poll app status and update icon
function pollAppStatus(context) {
    const settings = contextSettings[context];
    if (!settings || !settings.selectedProcessName) {
        return;
    }

    const processName = settings.selectedProcessName;
    log.info(`Polling status for: ${processName}`);

    const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command getpid -ProcessName "${processName}"`;

    exec(command, { encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error) {
            // App not running
            handleAppNotRunning(context, settings);
            return;
        }

        const pid = parseInt(stdout.trim());
        if (pid > 0) {
            // App is running - check mute status
            handleAppRunning(context, pid, settings);
        } else {
            // App not running
            handleAppNotRunning(context, settings);
        }
    });
}

// Handle when app is running
function handleAppRunning(context, pid, settings) {
    const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command getmute -TargetPid ${pid}`;

    exec(command, { encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error) {
            handleAppNotRunning(context, settings);
            return;
        }

        const isMuted = stdout.trim().toLowerCase() === 'true';
        const previousMuted = muteStates[context];

        // Only update if state changed
        if (previousMuted !== isMuted || previousMuted === undefined) {
            log.info(`Status changed for ${settings.selectedProcessName}: muted=${isMuted}`);
            muteStates[context] = isMuted;

            // Clear "Not Running" title
            plugin.setTitle(context, "");

            // Update icon based on mute status
            if (isMuted && settings.cachedIconGrayscale) {
                plugin.setImage(context, settings.cachedIconGrayscale);
            } else if (!isMuted && settings.cachedIconBase64) {
                plugin.setImage(context, settings.cachedIconBase64);
            } else {
                // Need to fetch icon
                fetchAndSetIcon(context, pid, isMuted, true);
            }
        }
    });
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
    const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command toggle -TargetPid ${pid}`;
    exec(command, { encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error) {
            log.error(`toggle mute error: ${error}`);
            plugin.setTitle(context, "Error");
            return;
        }

        // Parse mute status from output (True/False)
        const isMuted = stdout.trim().toLowerCase() === 'true';
        log.info(`Toggle output: ${stdout}, isMuted: ${isMuted}`);

        // Store mute state
        muteStates[context] = isMuted;

        // Clear title
        plugin.setTitle(context, "");

        // Update icon based on mute status (and cache it)
        fetchAndSetIcon(context, pid, isMuted, true);
    });
}

// Find PID by process name and update icon
function findPidAndUpdateIcon(context, settings) {
    const processName = settings.selectedProcessName;
    if (!processName) return;

    log.info(`Finding PID for process: ${processName}`);
    const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command getpid -ProcessName "${processName}"`;

    exec(command, { encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error) {
            log.error(`getpid error: ${error}`);
            showNotRunning(context, settings);
            return;
        }

        const pid = parseInt(stdout.trim());
        if (pid > 0) {
            log.info(`Found PID ${pid} for process ${processName}`);
            checkMuteAndUpdateIcon(context, pid, settings);
        } else {
            log.info(`Process ${processName} is not running (pid: ${pid})`);
            showNotRunning(context, settings);
        }
    });
}

// Check mute status and update icon accordingly
function checkMuteAndUpdateIcon(context, pid, settings) {
    if (!pid) return;

    log.info(`Checking mute status for PID ${pid}`);
    const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command getmute -TargetPid ${pid}`;

    exec(command, { encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error) {
            log.error(`getmute error: ${error}`);
            // App might not be running
            showNotRunning(context, settings);
            return;
        }

        const isMuted = stdout.trim().toLowerCase() === 'true';
        log.info(`Mute status for PID ${pid}: ${isMuted}`);

        // Store mute state
        muteStates[context] = isMuted;

        // Clear any "Not Running" title
        plugin.setTitle(context, "");

        // Fetch and set icon based on mute status, save to settings
        fetchAndSetIcon(context, pid, isMuted, true);
    });
}

// Helper function to fetch app icon and set it on the button
function fetchAndSetIcon(context, pid, grayscale = false, saveToSettings = false) {
    if (!pid) return;

    log.info(`Fetching icon for PID ${pid}, grayscale: ${grayscale}, saveToSettings: ${saveToSettings}`);

    // Fetch the appropriate version
    let command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command geticon -TargetPid ${pid}`;
    if (grayscale) {
        command += ' -Grayscale';
    }

    exec(command, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 5 }, (error, stdout, stderr) => {
        if (error) {
            log.error(`geticon error: ${error}`);
            return;
        }

        const iconData = stdout.trim();
        if (iconData && iconData.startsWith('data:image/png;base64,')) {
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
        } else {
            log.info(`No icon returned for PID ${pid}`);
        }
    });
}

// Fetch color icon for caching (don't display it)
function fetchColorForCache(context, pid) {
    const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command geticon -TargetPid ${pid}`;

    exec(command, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 5 }, (error, stdout, stderr) => {
        if (error) return;

        const iconData = stdout.trim();
        if (iconData && iconData.startsWith('data:image/png;base64,')) {
            log.info('Caching color icon');
            saveSettings(context, { cachedIconBase64: iconData });
        }
    });
}

// Fetch grayscale icon for caching (don't display it)
function fetchGrayscaleForCache(context, pid) {
    const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command geticon -TargetPid ${pid} -Grayscale`;

    exec(command, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 5 }, (error, stdout, stderr) => {
        if (error) return;

        const iconData = stdout.trim();
        if (iconData && iconData.startsWith('data:image/png;base64,')) {
            log.info('Caching grayscale icon');
            saveSettings(context, { cachedIconGrayscale: iconData });
            // Also cache dimmed version for "not running" state
            fetchDimmedForCache(context, pid);
        }
    });
}

// Fetch dimmed icon for caching (dark grayscale for "not running" state)
function fetchDimmedForCache(context, pid) {
    const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command geticon -TargetPid ${pid} -Dimmed`;

    exec(command, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 5 }, (error, stdout, stderr) => {
        if (error) return;

        const iconData = stdout.trim();
        if (iconData && iconData.startsWith('data:image/png;base64,')) {
            log.info('Caching dimmed icon');
            saveSettings(context, { cachedIconDimmed: iconData });
        }
    });
}