const { Plugins, Actions, log, EventEmitter } = require('./utils/plugin');
const { exec } = require('child_process');
const path = require('path');

const plugin = new Plugins('demo');
const scriptPath = path.join(__dirname, 'scripts', 'AudioControl.ps1');

// Store mute state per context
const muteStates = {};

plugin.didReceiveGlobalSettings = ({ payload: { settings } }) => {
    log.info('didReceiveGlobalSettings', settings);
};

plugin.demo = new Actions({
    default: {},
    async _willAppear({ context, payload }) {
        log.info("demo: willAppear", context);
        const settings = payload.settings || {};

        // Use process name to find current PID (handles app restarts)
        if (settings.selectedProcessName) {
            log.info(`Looking up PID for process: ${settings.selectedProcessName}`);
            findPidAndUpdateIcon(context, settings.selectedProcessName);
        } else if (settings.selectedAppPid) {
            // Fallback to saved PID for backward compatibility
            checkMuteAndUpdateIcon(context, settings.selectedAppPid);
        }
    },
    _willDisappear({ context }) {
        log.info('willDisAppear', context);
        delete muteStates[context];
    },
    _propertyInspectorDidAppear({ context }) {
    },

    // Called when settings change (e.g., user selects a new app)
    _didReceiveSettings({ context, payload }) {
        const settings = payload.settings || {};
        log.info('didReceiveSettings for context:', context, 'settings:', settings);

        // When user selects an app, use process name for lookup
        if (settings.selectedProcessName) {
            findPidAndUpdateIcon(context, settings.selectedProcessName);
        } else if (settings.selectedAppPid) {
            checkMuteAndUpdateIcon(context, settings.selectedAppPid);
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

        // Try to get current PID using process name first
        const processName = settings.selectedProcessName;
        let pid = settings.selectedAppPid;

        if (processName) {
            // Get current PID by process name, then toggle
            const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command getpid -ProcessName "${processName}"`;
            exec(command, { encoding: 'utf8' }, (error, stdout, stderr) => {
                if (error) {
                    log.error(`getpid error: ${error}`);
                    plugin.setTitle(context, "Not Running");
                    return;
                }

                const currentPid = parseInt(stdout.trim());
                if (currentPid > 0) {
                    toggleMuteWithPid(context, currentPid);
                } else {
                    log.info(`Process ${processName} is not running`);
                    plugin.setTitle(context, "Not Running");
                    // Show grayscale icon
                    if (pid) {
                        fetchAndSetIcon(context, pid, true);
                    }
                }
            });
        } else if (pid) {
            toggleMuteWithPid(context, pid);
        } else {
            plugin.setTitle(context, "No App");
        }
    },
    dialDown({ context, payload }) { },
    dialRotate({ context, payload }) { }
});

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

        // Update icon based on mute status
        fetchAndSetIcon(context, pid, isMuted);
    });
}

// Find PID by process name and update icon
function findPidAndUpdateIcon(context, processName) {
    if (!processName) return;

    log.info(`Finding PID for process: ${processName}`);
    const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command getpid -ProcessName "${processName}"`;

    exec(command, { encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error) {
            log.error(`getpid error: ${error}`);
            plugin.setTitle(context, "Not Running");
            return;
        }

        const pid = parseInt(stdout.trim());
        if (pid > 0) {
            log.info(`Found PID ${pid} for process ${processName}`);
            checkMuteAndUpdateIcon(context, pid);
        } else {
            log.info(`Process ${processName} is not running (pid: ${pid})`);
            plugin.setTitle(context, "Not Running");
            // We can't show the icon if the app isn't running and we don't have a cached icon
        }
    });
}

// Check mute status and update icon accordingly
function checkMuteAndUpdateIcon(context, pid) {
    if (!pid) return;

    log.info(`Checking mute status for PID ${pid}`);
    const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command getmute -TargetPid ${pid}`;

    exec(command, { encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error) {
            log.error(`getmute error: ${error}`);
            // If error (app might not be running), show grayscale
            fetchAndSetIcon(context, pid, true);
            return;
        }

        const isMuted = stdout.trim().toLowerCase() === 'true';
        log.info(`Mute status for PID ${pid}: ${isMuted}`);

        // Store mute state
        muteStates[context] = isMuted;

        // Clear any "Not Running" title
        plugin.setTitle(context, "");

        // Fetch and set icon based on mute status
        fetchAndSetIcon(context, pid, isMuted);
    });
}

// Helper function to fetch app icon and set it on the button
function fetchAndSetIcon(context, pid, grayscale = false) {
    if (!pid) return;

    log.info(`Fetching icon for PID ${pid}, grayscale: ${grayscale}`);

    // Build command with optional grayscale flag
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
            plugin.setImage(context, iconData);
        } else {
            log.info(`No icon returned for PID ${pid}`);
        }
    });
}