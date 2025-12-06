/// <reference path="../utils/common.js" />
/// <reference path="../utils/action.js" />

// $local 是否国际化
// $back 是否自行决定回显时机
// $dom 获取文档元素 - 不是动态的都写在这里面
const $local = false, $back = false, $dom = {
    main: $('.sdpi-wrapper'),
    appSelect: '#appSelect',
    refreshBtn: '#refreshBtn'
};

const $propEvent = {
    didReceiveGlobalSettings({ settings }) {
    },
    didReceiveSettings(data) {
        console.log('[PI] didReceiveSettings:', data);
        const settings = data.payload.settings || {};
        if (settings.selectedAppPid) {
            console.log('[PI] Restoring selection:', settings.selectedAppPid);
            // We'll update the selection when the list loads, or if it's already loaded
            $($dom.appSelect).val(settings.selectedAppPid);
        }
    },
    sendToPropertyInspector(data) {
        console.log('[PI] sendToPropertyInspector:', data);
        const payload = data.payload;
        if (payload.event === 'appList') {
            console.log('[PI] Received appList:', payload.data);
            updateAppList(payload.data);
        }
    }
};

let currentSettings = {};

// Initialization
$(document).ready(() => {
    // Request app list on load
    console.log('[PI] Requesting app list...');
    sendToPlugin({ event: 'getAppList' });

    // Refresh button handler
    $($dom.refreshBtn).on('click', () => {
        console.log('[PI] Refresh clicked');
        sendToPlugin({ event: 'getAppList' });
    });

    // Select change handler
    $($dom.appSelect).on('change', function () {
        const pid = $(this).val();
        const name = $(this).find('option:selected').text();
        console.log('[PI] Selection changed:', pid, name);
        const settings = {
            selectedAppPid: pid,
            selectedAppName: name
        };
        currentSettings = settings;
        setSettings(settings); // Send to plugin to save
    });
});

function updateAppList(appList) {
    console.log('[PI] Updating dropdown with:', appList);
    const $select = $($dom.appSelect);
    const currentVal = $select.val() || (currentSettings && currentSettings.selectedAppPid);

    $select.empty();
    $select.append('<option value="">Select an App...</option>');

    if (appList && Array.isArray(appList)) {
        appList.forEach(app => {
            console.log('[PI] Adding app option:', app);
            $select.append(`<option value="${app.pid}">${app.title || app.name} (${app.name})</option>`);
        });
    } else {
        console.warn('[PI] appList is not an array:', appList);
    }

    if (currentVal) {
        console.log('[PI] Re-selecting value:', currentVal);
        $select.val(currentVal);
    }
}
