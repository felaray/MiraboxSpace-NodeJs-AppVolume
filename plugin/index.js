const { Plugins, Actions, log, EventEmitter } = require('./utils/plugin');
const { exec } = require('child_process');
const path = require('path');

const plugin = new Plugins('demo');
const scriptPath = path.join(__dirname, 'scripts', 'AudioControl.ps1');

plugin.didReceiveGlobalSettings = ({ payload: { settings } }) => {
    log.info('didReceiveGlobalSettings', settings);
};

plugin.demo = new Actions({
    default: {},
    async _willAppear({ context, payload }) {
        log.info("demo: willAppear", context);
        // Load icon if there's a saved app selection
        const settings = payload.settings || {};
        if (settings.selectedAppPid) {
            fetchAndSetIcon(context, settings.selectedAppPid);
        }
    },
    _willDisappear({ context }) {
        log.info('willDisAppear', context)
    },
    _propertyInspectorDidAppear({ context }) {
    },

    // Called when settings change (e.g., user selects a new app)
    _didReceiveSettings({ context, payload }) {
        const settings = payload.settings || {};
        log.info('didReceiveSettings for context:', context, 'settings:', settings);

        // When user selects an app, update the icon
        if (settings.selectedAppPid) {
            fetchAndSetIcon(context, settings.selectedAppPid);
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
        const pid = settings.selectedAppPid;

        if (!pid) {
            plugin.setTitle(context, "No App");
            return;
        }

        const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command toggle -TargetPid ${pid}`;
        exec(command, { encoding: 'utf8' }, (error, stdout, stderr) => {
            if (error) {
                log.error(`toggle mute error: ${error}`);
                plugin.setTitle(context, "Error");
                return;
            }
            log.info(`Toggle output: ${stdout}`);
        });
    },
    dialDown({ context, payload }) { },
    dialRotate({ context, payload }) { }
});

// Helper function to fetch app icon and set it on the button
function fetchAndSetIcon(context, pid) {
    if (!pid) return;

    log.info(`Fetching icon for PID ${pid}`);
    const command = `powershell -ExecutionPolicy Bypass -File "${scriptPath}" -Command geticon -TargetPid ${pid}`;

    exec(command, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 5 }, (error, stdout, stderr) => {
        if (error) {
            log.error(`geticon error: ${error}`);
            return;
        }

        const iconData = stdout.trim();
        if (iconData && iconData.startsWith('data:image/png;base64,')) {
            log.info(`Got icon for PID ${pid}, length: ${iconData.length}`);
            plugin.setImage(context, iconData);
        } else {
            log.info(`No icon returned for PID ${pid}`);
        }
    });
}