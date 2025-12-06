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
    },
    _willDisappear({ context }) {
        log.info('willDisAppear', context)
    },
    _propertyInspectorDidAppear({ context }) {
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
                    plugin.sendToPropertyInspector(context, { event: 'appList', data: appList });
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
            // Optional: You could update the title/icon state here if you wanted to reflect mute state
        });
    },
    dialDown({ context, payload }) { },
    dialRotate({ context, payload }) { }
});