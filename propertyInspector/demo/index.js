/// <reference path="../utils/common.js" />
/// <reference path="../utils/action.js" />

// Debug log function that writes to both console and UI
function log(msg) {
    console.log(msg);
    const logDiv = document.getElementById('debugLog');
    if (logDiv) {
        const time = new Date().toLocaleTimeString();
        logDiv.textContent += `\n[${time}] ${msg}`;
        logDiv.scrollTop = logDiv.scrollHeight;
    }
}

// $local 是否国际化
// $back 是否自行决定回显时机
// $dom 获取文档元素 - MUST initialize $dom.main properly for action.js
const $local = false, $back = false, $dom = {
    // IMPORTANT: $dom.main MUST be set immediately because action.js uses it!
    main: document.querySelector('.sdpi-wrapper') || document.body,
    appSelect: null,
    refreshBtn: null
};

let piInitialized = false;

const $propEvent = {
    didReceiveGlobalSettings(payload) {
        log('[didReceiveGlobalSettings] ' + JSON.stringify(payload));
    },
    didReceiveSettings(payload) {
        log('[didReceiveSettings] ' + JSON.stringify(payload));
        const settings = payload.settings || {};

        // Initialize PI on first settings receive (WebSocket is ready)
        if (!piInitialized) {
            log('First didReceiveSettings - initializing PI...');
            piInitialized = true;
            initPI();
        }

        if (settings.selectedAppPid && $dom.appSelect) {
            log('Restoring selection: ' + settings.selectedAppPid);
            $dom.appSelect.value = settings.selectedAppPid;
        }
    },
    sendToPropertyInspector(payload) {
        log('[sendToPropertyInspector] ' + JSON.stringify(payload));
        if (payload.event === 'appList') {
            log('Received appList with ' + (payload.data ? payload.data.length : 0) + ' items');
            updateAppList(payload.data);
        }
    }
};

let currentSettings = {};

// Log script load
log('index.js loaded');
log('$dom.main = ' + ($dom.main ? 'OK' : 'NULL'));

function initPI() {
    log('initPI() called');

    // Get DOM elements using native selectors
    $dom.appSelect = document.getElementById('appSelect');
    $dom.refreshBtn = document.getElementById('refreshBtn');

    if (!$dom.appSelect) {
        log('ERROR: appSelect not found!');
        return;
    }
    if (!$dom.refreshBtn) {
        log('ERROR: refreshBtn not found!');
        return;
    }

    log('DOM elements found OK');

    // Check WebSocket status
    if (typeof $websocket === 'undefined') {
        log('ERROR: $websocket is undefined!');
        return;
    }
    if (!$websocket) {
        log('ERROR: $websocket is null/falsy!');
        return;
    }

    log('WebSocket ready, readyState: ' + $websocket.readyState);

    // Request app list
    log('Sending getAppList request...');
    try {
        $websocket.sendToPlugin({ event: 'getAppList' });
        log('getAppList sent successfully');
    } catch (e) {
        log('ERROR sending getAppList: ' + e.message);
    }

    // Refresh button handler
    $dom.refreshBtn.addEventListener('click', () => {
        log('Refresh button clicked');
        if ($websocket) {
            $websocket.sendToPlugin({ event: 'getAppList' });
            log('getAppList sent via refresh');
        }
    });

    // Select change handler
    $dom.appSelect.addEventListener('change', function () {
        const pid = this.value;
        const selectedOption = this.options[this.selectedIndex];
        const displayName = selectedOption.text;
        const processName = selectedOption.dataset.processName || '';
        log('Selection changed: pid=' + pid + ', displayName=' + displayName + ', processName=' + processName);
        const settings = {
            selectedAppPid: pid,
            selectedAppName: displayName,
            selectedProcessName: processName  // This persists across app restarts!
        };
        currentSettings = settings;
        if ($websocket) {
            $websocket.saveData(settings);
            log('Settings saved');
        }
    });

    log('initPI() complete');
}

function updateAppList(appList) {
    log('updateAppList() called with: ' + JSON.stringify(appList));

    if (!$dom.appSelect) {
        $dom.appSelect = document.getElementById('appSelect');
        if (!$dom.appSelect) {
            log('ERROR: appSelect still not found!');
            return;
        }
    }

    const currentVal = $dom.appSelect.value || (currentSettings && currentSettings.selectedAppPid);
    log('Current value: ' + currentVal);

    // Clear existing options
    $dom.appSelect.innerHTML = '<option value="">Select an App...</option>';

    if (appList && Array.isArray(appList)) {
        log('Adding ' + appList.length + ' options...');
        appList.forEach((app, i) => {
            const option = document.createElement('option');
            option.value = app.pid;
            option.textContent = `${app.title || app.name} (${app.name})`;
            option.dataset.processName = app.name;  // Store process name for persistence
            $dom.appSelect.appendChild(option);
            log('  [' + i + '] pid=' + app.pid + ', name=' + app.name);
        });
    } else {
        log('WARNING: appList is not an array: ' + typeof appList);
    }

    if (currentVal) {
        log('Re-selecting: ' + currentVal);
        $dom.appSelect.value = currentVal;
    }

    log('updateAppList() complete');
}

// Also log when the page is ready
document.addEventListener('DOMContentLoaded', () => {
    log('DOMContentLoaded fired');
    // Re-check $dom.main in case it was null before
    if (!$dom.main || $dom.main === document.body) {
        $dom.main = document.querySelector('.sdpi-wrapper') || document.body;
        log('$dom.main re-initialized: ' + ($dom.main ? 'OK' : 'NULL'));
    }
});
