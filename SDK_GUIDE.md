# Stream Dock Node.js SDK V2 使用指南

本文件說明 Stream Dock Node.js SDK V2 的基本用法與常見範例。

## 基本架構

```
├── plugin/
│   ├── index.js              # Plugin 主邏輯（必要）
│   └── utils/
│       └── plugin.js         # SDK 核心類別
└── propertyInspector/
    └── <action>/
        ├── index.html        # Property Inspector UI
        └── index.js          # Property Inspector 邏輯
```

---

## Plugin 後端 (plugin/index.js)

### 初始化 Plugin

```javascript
const { Plugins, Actions, log } = require('./utils/plugin');

// 建立 Plugin 實例，名稱需與 manifest.json 中的 action 對應
const plugin = new Plugins('demo');
```

### 定義 Action

```javascript
plugin.demo = new Actions({
    // 預設設定值
    default: {
        volume: 50,
        muted: false
    },

    // 按鍵出現時觸發
    _willAppear({ context, payload }) {
        const settings = payload.settings || {};
        log.info('Button appeared:', context);
    },

    // 按鍵消失時觸發
    _willDisappear({ context }) {
        log.info('Button disappeared:', context);
    },

    // 按鍵按下後放開時觸發
    keyUp({ context, payload }) {
        const settings = payload.settings || {};
        log.info('Key pressed:', settings);
    },

    // 設定變更時觸發
    _didReceiveSettings({ context, payload }) {
        const settings = payload.settings || {};
        log.info('Settings changed:', settings);
    },

    // 接收 Property Inspector 訊息
    sendToPlugin({ payload, context }) {
        log.info('Message from PI:', payload);
        
        if (payload.event === 'getData') {
            // 回傳資料給 Property Inspector
            plugin.sendToPropertyInspector({ 
                event: 'dataResponse', 
                data: { value: 123 } 
            });
        }
    }
});
```

### Plugin API 參考

#### 設定按鍵標題
```javascript
plugin.setTitle(context, "Hello");
```

#### 設定按鍵圖示
```javascript
// 使用 Base64 PNG
plugin.setImage(context, "data:image/png;base64,iVBORw0...");
```

#### 儲存設定（重要：會覆蓋所有設定！）
```javascript
// ⚠️ 這會覆蓋所有現有設定
plugin.setSettings(context, { key: "value" });

// ✅ 正確做法：先合併再儲存
const currentSettings = payload.settings || {};
const merged = { ...currentSettings, newKey: "newValue" };
plugin.setSettings(context, merged);
```

#### 發送訊息給 Property Inspector
```javascript
// 注意：不需要 context 參數！
plugin.sendToPropertyInspector({ 
    event: 'myEvent', 
    data: { foo: 'bar' } 
});
```

#### 顯示警告/成功圖示
```javascript
plugin.showAlert(context);  // 顯示警告
plugin.showOk(context);     // 顯示成功
```

---

## 應用程式事件監聽

StreamDock 支援監聽系統應用程式的啟動與關閉事件。

### 設定 manifest.json

在 `manifest.json` 中添加 `ApplicationsToMonitor` 配置：

```json
{
  "ApplicationsToMonitor": {
    "windows": [
      "Notepad.exe",
      "chrome.exe",
      "spotify.exe"
    ],
    "mac": [
      "com.apple.Notes",
      "com.google.Chrome"
    ]
  }
}
```

> ⚠️ **重要：Windows 11 進程名稱區分大小寫！**
> - ✅ `Notepad.exe`（大寫 N）
> - ❌ `notepad.exe`（小寫 n 可能無法匹配）
>
> 使用 PowerShell `Get-Process` 確認實際進程名稱。

### 限制與注意事項

1. **只能監聽列表內的應用程式** - 只有在 `ApplicationsToMonitor` 中明確列出的應用程式才會觸發事件，無法監聽所有應用程式
2. **修改列表需重啟 StreamDock** - 更新 `manifest.json` 的 `ApplicationsToMonitor` 後，必須完全關閉並重新啟動 StreamDock 軟體才會生效
3. **進程名稱必須完全匹配** - 包含大小寫、副檔名 `.exe` 等
4. **macOS 使用 Bundle Identifier** - 例如 `com.apple.Safari`，而非執行檔名稱
5. **無法取得進程詳細資訊** - 事件只包含應用程式名稱，不包含 PID、路徑等

### 監聽事件

```javascript
// 應用程式啟動事件
plugin.applicationDidLaunch = (data) => {
    const app = data.payload?.application || 'Unknown';
    log.info(`Application launched: ${app}`);
};

// 應用程式關閉事件
plugin.applicationDidTerminate = (data) => {
    const app = data.payload?.application || 'Unknown';
    log.info(`Application terminated: ${app}`);
};
```

### 發送事件到 Property Inspector

由於 `sendToPropertyInspector` 預設只發送到當前活躍的 PI，需要追蹤 PI 狀態並使用直接 WebSocket 發送：

```javascript
let activePI = null;

plugin.myAction = new Actions({
    _propertyInspectorDidAppear({ context }) {
        activePI = context;
    },
    _propertyInspectorDidDisappear({ context }) {
        if (activePI === context) activePI = null;
    }
});

plugin.applicationDidLaunch = (data) => {
    if (activePI) {
        plugin.ws.send(JSON.stringify({
            action: 'com.example.myaction',
            context: activePI,
            event: 'sendToPropertyInspector',
            payload: {
                event: 'applicationEvent',
                data: { type: 'launch', application: data.payload.application }
            }
        }));
    }
};
```

---

## Property Inspector (propertyInspector/index.js)

### 基本結構

```javascript
// 全域變數（由 SDK 提供）
// $websocket - WebSocket 通訊物件
// $settings  - 目前的設定（Proxy 物件）
// $callbacks - 回調函數物件
// $dom       - DOM 元素快取

// 初始化函數
function initPI() {
    console.log('PI initialized');
    console.log('Current settings:', $settings);
}

// 接收設定回調
$callbacks.didReceiveSettings = function(settings) {
    console.log('Received settings:', settings);
    initPI();
};

// 接收 Plugin 訊息回調
$callbacks.sendToPropertyInspector = function(payload) {
    console.log('Message from plugin:', payload);
    
    if (payload.event === 'dataResponse') {
        updateUI(payload.data);
    }
};
```

### 發送訊息給 Plugin

```javascript
// ✅ 正確用法
$websocket.sendToPlugin({ 
    event: 'getData',
    params: { id: 123 }
});

// ❌ 錯誤用法（sendToPlugin 不是全域函數）
sendToPlugin({ ... });  // Error: sendToPlugin is not defined
```

### 儲存設定

```javascript
// 方法 1：直接修改 $settings（自動儲存）
$settings.volume = 75;
$settings.muted = true;

// 方法 2：使用 saveData（較明確）
$websocket.saveData({ volume: 75, muted: true });
```

### DOM 操作

```javascript
// ⚠️ common.js 定義的 $ 不是 jQuery！
const element = $('myId');  // 等同於 document.getElementById('myId')

// ✅ 使用原生 DOM API
const select = document.getElementById('appSelect');
select.addEventListener('change', function() {
    $settings.selectedApp = this.value;
});
```

### 完整範例

```html
<!-- index.html -->
<div class="sdpi-wrapper">
    <div class="sdpi-item">
        <label class="sdpi-item-label">應用程式</label>
        <select id="appSelect" class="sdpi-item-value">
            <option value="">選擇...</option>
        </select>
    </div>
    <button id="refreshBtn" class="sdpi-item-value">重新整理</button>
</div>
```

```javascript
// index.js
$callbacks.didReceiveSettings = function(settings) {
    initPI();
};

$callbacks.sendToPropertyInspector = function(payload) {
    if (payload.event === 'appList') {
        updateAppList(payload.data);
    }
};

function initPI() {
    // 請求資料
    $websocket.sendToPlugin({ event: 'getAppList' });
    
    // 設定事件監聽
    document.getElementById('refreshBtn').addEventListener('click', () => {
        $websocket.sendToPlugin({ event: 'getAppList' });
    });
    
    document.getElementById('appSelect').addEventListener('change', function() {
        $settings.selectedApp = this.value;
        $settings.selectedName = this.options[this.selectedIndex].text;
    });
}

function updateAppList(apps) {
    const select = document.getElementById('appSelect');
    select.innerHTML = '<option value="">選擇...</option>';
    
    apps.forEach(app => {
        const option = document.createElement('option');
        option.value = app.id;
        option.textContent = app.name;
        select.appendChild(option);
    });
    
    // 恢復之前的選擇
    if ($settings.selectedApp) {
        select.value = $settings.selectedApp;
    }
}
```

---

## 常見問題

### Q: 設定沒有被儲存？
A: 確認使用 `$websocket.saveData()` 或直接修改 `$settings` 物件。

### Q: Plugin 收不到 PI 的訊息？
A: 確認使用 `$websocket.sendToPlugin()` 而非直接呼叫 `sendToPlugin()`。

### Q: PI 收不到 Plugin 的訊息？
A: 確認設定了 `$callbacks.sendToPropertyInspector` 回調函數。

### Q: setSettings 覆蓋了其他設定？
A: `setSettings` 會完全替換設定。需自行合併：
```javascript
const merged = { ...existingSettings, ...newSettings };
plugin.setSettings(context, merged);
```

### Q: $ 函數不像 jQuery？
A: SDK 的 `$` 是 `document.getElementById` 的簡寫，不是 jQuery。使用原生 DOM API。

---

## 生命週期圖

```
┌─────────────────────────────────────────────────────────────┐
│                        Plugin                                │
├─────────────────────────────────────────────────────────────┤
│  willAppear ──► keyUp/keyDown ──► willDisappear            │
│       │              │                                       │
│       └──────────────┼───────► didReceiveSettings           │
│                      │                                       │
│  sendToPlugin ◄──────┼───────► sendToPropertyInspector      │
│       ▲              │                    │                  │
│       │              │                    ▼                  │
├───────┼──────────────┼────────────────────┼─────────────────┤
│       │         Property Inspector        │                  │
│       │                                   │                  │
│  $websocket.sendToPlugin()    $callbacks.sendToPropertyInspector │
│                                                              │
│  didReceiveSettings ──► initPI() ──► User Interaction       │
└─────────────────────────────────────────────────────────────┘
```

## 授權

MIT License
