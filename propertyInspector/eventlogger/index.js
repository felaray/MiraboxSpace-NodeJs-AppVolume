/// <reference path="../utils/common.js" />
/// <reference path="../utils/action.js" />

// $local 是否國際化
// $back 是否自行決定回顯時機
// $dom 獲取文檔元素
const $local = false, $back = false, $dom = {
    main: document.querySelector('.sdpi-wrapper') || document.body,
    eventConsole: null,
    clearBtn: null,
    statusBadge: null
};

let piInitialized = false;

// Log function that writes to the console UI
function logToConsole(msg, type = 'info') {
    const console = document.getElementById('eventConsole');
    if (console) {
        const time = new Date().toLocaleTimeString('zh-TW', { hour12: false });
        let colorClass = '';
        let prefix = '';

        switch (type) {
            case 'launch':
                colorClass = 'color: #3fb950;'; // Green
                prefix = '🚀 [LAUNCH]';
                break;
            case 'terminate':
                colorClass = 'color: #f85149;'; // Red
                prefix = '💀 [TERMINATE]';
                break;
            case 'info':
            default:
                colorClass = 'color: #8b949e;'; // Gray
                prefix = 'ℹ️ [INFO]';
                break;
        }

        const logLine = document.createElement('div');
        logLine.style.cssText = colorClass;
        logLine.textContent = `[${time}] ${prefix} ${msg}`;
        console.appendChild(logLine);
        console.scrollTop = console.scrollHeight;
    }
}

const $propEvent = {
    didReceiveGlobalSettings(payload) {
        console.log('[didReceiveGlobalSettings]', payload);
    },
    didReceiveSettings(payload) {
        console.log('[didReceiveSettings]', payload);

        // Initialize PI on first settings receive (WebSocket is ready)
        if (!piInitialized) {
            piInitialized = true;
            initPI();
        }
    },
    sendToPropertyInspector(payload) {
        console.log('[sendToPropertyInspector]', payload);

        // Handle application events from plugin
        if (payload.event === 'applicationEvent') {
            const data = payload.data;
            if (data.type === 'launch') {
                logToConsole(data.application, 'launch');
            } else if (data.type === 'terminate') {
                logToConsole(data.application, 'terminate');
            }
        }
    }
};

function initPI() {
    console.log('Event Logger PI initialized');

    // Get DOM elements
    $dom.eventConsole = document.getElementById('eventConsole');
    $dom.clearBtn = document.getElementById('clearBtn');
    $dom.statusBadge = document.getElementById('statusBadge');

    if (!$dom.eventConsole) {
        console.error('ERROR: eventConsole not found!');
        return;
    }

    // Clear initial message
    $dom.eventConsole.innerHTML = '';
    logToConsole('Event Logger started - listening for application events...', 'info');

    // Clear button handler
    if ($dom.clearBtn) {
        $dom.clearBtn.addEventListener('click', () => {
            $dom.eventConsole.innerHTML = '';
            logToConsole('Console cleared', 'info');
        });
    }

    // Notify plugin that PI is ready to receive events
    if ($websocket) {
        $websocket.sendToPlugin({ event: 'piReady' });
    }

    console.log('initPI() complete');
}

// Handle DOMContentLoaded
document.addEventListener('DOMContentLoaded', () => {
    console.log('DOMContentLoaded fired');
    if (!$dom.main || $dom.main === document.body) {
        $dom.main = document.querySelector('.sdpi-wrapper') || document.body;
    }
});
