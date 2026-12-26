# Stream Dock App Volume Control / 應用程式音量控制外掛程式

Stream Dock 外掛程式：一鍵切換個別 Windows 應用程式（遊戲、瀏覽器、音樂播放器等）的靜音狀態，並在按鈕上顯示該程式的圖示與狀態。

## 功能

- **一鍵靜音**：按下按鈕切換所選程式的靜音狀態，不影響其他程式的聲音。程式有多個音訊工作階段時，會一起靜音或一起恢復。
- **圖示即狀態**：按鈕顯示程式的圖示，未靜音為彩色、已靜音為灰階、未執行為暗色。
  - 優先使用 exe 的高解析度圖示（256×256 縮放至 144×144）。
  - exe 沒有大圖示時，改用程式視窗上的圖示（例如在 `javaw.exe` 裡執行的 Minecraft 會顯示草方塊，而不是 Java 圖示）；小圖示會放大填滿按鈕，像素風圖示保持銳利。
- **跨重啟有效**：以程式名稱（而非 PID）記住設定，程式或 Stream Dock 重開後仍能對應。
- **自動偵測**：每 2 秒更新一次所有按鈕的狀態。按下按鈕立即生效；從外部（例如 Windows 音量混音器）改變靜音，約 2 秒內反映在按鈕上。
- **低資源占用**：不論有幾個按鈕，背景只有一個常駐的 PowerShell 程序，每次查詢約 50 毫秒，閒置時幾乎不占用 CPU。
- **支援管理員權限程式**：以系統管理員身分執行的遊戲（如崩壞3rd）也能取得圖示並控制。
- **Event Logger**（實驗功能）：另一個按鈕動作，在設定介面中顯示程式啟動／結束事件。只會收到 `manifest.json` 的 `ApplicationsToMonitor` 所列程式的事件（目前是記事本、瀏覽器、Spotify、Discord 等 12 個，不含遊戲）。

## 使用方式

1. 將「App Volume Control」動作拖到 Stream Dock 按鈕上。
2. 讓要控制的程式先播放一點聲音（程式需建立音訊工作階段才會出現在清單中）。
3. 在設定介面的 **Application** 下拉選單選擇程式；清單沒有出現時，按旁邊的重新整理按鈕。
4. 之後按下按鈕即可切換該程式的靜音。

## 運作方式

```
Stream Dock ──WebSocket──▶ plugin/index.js (Node.js)
                              │
                              │ stdin/stdout，每行一個 JSON
                              ▼
                         AudioControl.ps1 -Command serve （常駐）
                              │
                              ▼
                         C#：Windows Core Audio (WASAPI)、Shell32 圖示 API
```

- **常駐 worker**：外掛啟動時開一個 PowerShell（`AudioControl.ps1 -Command serve`），內嵌的 C# 只編譯一次，之後所有操作（查狀態、切換靜音、取圖示、列清單）都透過同一個程序處理，每次請求約數十毫秒。
- **單一輪詢**：不論有幾個按鈕，全域只有一個計時器。每 2 秒送出一次 `status`，一次查完所有按鈕對應的程式；上一輪還沒回來就跳過這一輪。只有狀態改變時才更新按鈕圖示。
- **自動復原**：worker 意外結束時自動重啟，間隔從 1 秒開始加倍，最多 30 秒；每個請求 15 秒逾時。Node 結束時 stdin 關閉，worker 也會跟著結束。
- **圖示快取**：第一次看到程式時取得彩色、灰階、暗色三種圖示，存進按鈕設定，之後切換狀態直接使用快取，不再重新擷取。圖示的產生方式改變時會調高 `ICON_CACHE_VERSION`，舊快取會在程式下次執行時自動重新擷取。

### 專案結構

```
├── manifest.json
├── plugin/
│   ├── index.js              # 外掛主邏輯：按鈕事件、輪詢、圖示快取
│   ├── audioWorker.js        # 常駐 PowerShell worker 的管理（請求／逾時／重啟）
│   ├── autofile.js           # 建置後安裝到 Stream Dock 的腳本
│   ├── utils/plugin.js       # Stream Dock SDK 包裝、log4js 設定
│   └── scripts/
│       └── AudioControl.ps1  # PowerShell + 內嵌 C# 音訊控制
├── propertyInspector/
│   ├── demo/                 # App Volume Control 的設定介面
│   └── eventlogger/          # Event Logger 的設定介面
└── static/                   # 圖示資源
```

## AudioControl.ps1

### 常駐模式（外掛使用）

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File AudioControl.ps1 -Command serve
```

啟動完成後先輸出 `{"id":0,"ok":true,"result":"ready"}`，之後每讀到一行 JSON 請求就回覆一行 JSON：

```
→ {"id":1,"cmd":"status","names":["BH3","javaw"]}
← {"id":1,"ok":true,"result":{"BH3":{"pid":12345,"muted":false},"javaw":{"pid":-1,"muted":false}}}

→ {"id":2,"cmd":"bogus"}
← {"id":2,"ok":false,"error":"unknown command: bogus"}
```

| `cmd` | 參數 | 回傳 |
|-------|------|------|
| `status` | `names`：程式名稱陣列 | `{名稱: {pid, muted}}`；沒有音訊工作階段的程式 `pid` 為 `-1` |
| `list` | - | 正在使用音訊的程式陣列 `[{pid, name, title, peak}]` |
| `getpid` | `name` | PID，找不到為 `-1` |
| `getmute` | `pid` | `true` / `false` |
| `toggle` | `pid` | 切換後的靜音狀態 |
| `geticon` | `pid`、`grayscale`、`dimmed` | `data:image/png;base64,...`，失敗為空字串 |
| `ping` | - | `"pong"` |

### 單次指令（除錯用）

不需要啟動外掛，直接在終端機執行即可確認 C# 部分是否正常：

```powershell
powershell -ExecutionPolicy Bypass -File AudioControl.ps1 -Command status -ProcessName "BH3,javaw"
```

| `-Command` | 參數 | 說明 |
|------------|------|------|
| `list` | - | 列出所有正在使用音訊的程式（JSON） |
| `status` | `-ProcessName "a,b,c"` | 一次查詢多個程式的 PID 與靜音狀態（JSON） |
| `getpid` | `-ProcessName <名稱>` | 依程式名稱查找 PID |
| `getmute` | `-TargetPid <PID>` | 查詢靜音狀態（True/False） |
| `toggle` | `-TargetPid <PID>` | 切換靜音，回傳新狀態（True/False） |
| `geticon` | `-TargetPid <PID> [-Grayscale] [-Dimmed]` | 取得圖示 Base64 PNG |

> 程式名稱是不含 `.exe` 的進程名稱（例如 `BH3`、`GenshinImpact`），不分大小寫。

## 按鈕設定項目

| 設定項 | 說明 |
|--------|------|
| `selectedProcessName` | 程式名稱，用於跨重啟查找 PID |
| `selectedAppName` | 顯示名稱 |
| `selectedAppPid` | 上次選擇時的 PID（向後相容） |
| `cachedIconBase64` | 彩色圖示快取 |
| `cachedIconGrayscale` | 灰階圖示快取（已靜音） |
| `cachedIconDimmed` | 暗色圖示快取（未執行） |
| `iconCacheVersion` | 產生快取圖示的版本，與 `ICON_CACHE_VERSION` 不同時重新擷取 |

## 建置與安裝

```bash
cd plugin
npm install        # 第一次建置前
npm run build
```

`npm run build` 會用 [ncc](https://github.com/vercel/ncc) 將 `index.js` 打包到 `plugin/build/`（`AudioControl.ps1` 會被當成資源一起複製），接著執行 `autofile.js` 安裝到：

```
%APPDATA%\HotSpot\StreamDock\plugins\com.mirabox.streamdock.appvolume.sdPlugin
```

> ⚠️ `autofile.js` 會**先刪除整個已安裝的外掛資料夾**（包含 `log/`）再複製新版，不會備份。需要保留舊版時請先自行複製一份，且備份不要放在 `plugins` 資料夾內，以免 Stream Dock 載入兩份相同 UUID 的外掛。

安裝後，在 Stream Dock 重新啟動外掛（或重開 Stream Dock）即可載入新版。

## 除錯

- **外掛日誌**：`%APPDATA%\HotSpot\StreamDock\plugins\com.mirabox.streamdock.appvolume.sdPlugin\log\<年.月.日>.log`
- **Stream Dock 日誌**：`%APPDATA%\HotSpot\StreamDock\logs\`（外掛崩潰時會出現 `restartPlugin`）
- **確認 worker 正在執行**：工作管理員或下列指令應只看到一個 `-Command serve` 的 PowerShell：
  ```powershell
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object CommandLine -match 'AudioControl.*serve'
  ```
- **設定介面**的 Debug Log 區塊會顯示 Property Inspector 端的訊息。

## 已知限制

- **只看預設播放裝置**：只查詢 Windows 預設播放裝置上的音訊。輸出到其他裝置的程式不會出現在清單中，按鈕會顯示未執行。
- **「執行中」是指「有音訊工作階段」**：程式開著但從未發出聲音時，不會出現在清單中，按鈕也會顯示未執行。
- **同名程式只控制一個**：有多個同名程序時（例如瀏覽器），只會控制第一個找到、有音訊工作階段的那個程序。
- **多個工作階段視為一體**：同一個程序的所有工作階段都靜音時，才算「已靜音」；按下按鈕時，只要有任何一個沒靜音就全部靜音，否則全部恢復。
- **僅支援 Windows**：依賴 PowerShell 與 Windows API。

## 使用的 API

- **Windows Core Audio (WASAPI)**：`IAudioSessionManager2`、`ISimpleAudioVolume` 等，列舉音訊工作階段與控制靜音
- **Shell32 `IImageList`**：擷取 Jumbo（256×256）圖示
- **`QueryFullProcessImageName`**：取得以管理員權限執行的程式路徑

---

## 開發備註：遇到的難點與解決方案

### 1. WASAPI COM 介面存取

**功能**：使用 Windows Core Audio API 列出音訊應用程式並控制靜音

**問題**：
- PowerShell 透過 C# 嵌入呼叫 COM 介面時，出現 `E_NOINTERFACE` 和 `InvalidCastException` 錯誤
- 介面查詢失敗，無法取得 `IAudioSessionManager2`

**解決**：
- 介面加上 `[Guid]`、`[InterfaceType(InterfaceIsIUnknown)]`；需要從 COM 物件轉型取得的介面（如 `IAudioSessionControl2`、`IAudioSessionManager2`）另外加上 `[ComImport]`
- COM 方法需加 `[PreserveSig]` 屬性，回傳值用 `int` (HRESULT)
- 指標參數使用 `IntPtr` 而非直接型別
- 子介面需用 `new` 關鍵字重新宣告繼承的方法

---

### 2. 管理員權限程式的執行檔路徑

**功能**：提取應用程式圖示需要取得 exe 路徑

**問題**：
- `Process.MainModule.FileName` 對以管理員權限執行的程式（如「崩壞3rd」）會拋出存取被拒例外
- WMI 的 `Win32_Process.ExecutablePath` 同樣因權限不足回傳空值

**解決**：
- 使用 P/Invoke 呼叫 `kernel32.dll` 的 `QueryFullProcessImageName` API
- 搭配 `PROCESS_QUERY_LIMITED_INFORMATION` 權限開啟 process handle
- 此權限等級足以查詢路徑，無需管理員權限

---

### 3. 圖示解析度不足

**功能**：在 Stream Dock 按鈕上顯示清晰的應用程式圖示

**問題**：
- `Icon.ExtractAssociatedIcon()` 只取得 32x32 像素圖示，放大後模糊

**解決**：
- 使用 Shell32 的 `IImageList` API 取得 Jumbo icon（256x256 像素）
- P/Invoke 呼叫 `SHGetFileInfo` 取得系統圖示索引，再用 `SHGetImageList(SHIL_JUMBO)` 取得 `IImageList` COM 介面，以 `IImageList.GetIcon` 取出圖示；沒有 Jumbo 時退回 `SHIL_EXTRALARGE`（48×48）
- 縮放至 144x144 時使用 `InterpolationMode.HighQualityBicubic`（32px 以下的小圖示見第 9 點）

---

### 4. 灰階圖示轉換

**功能**：靜音或程式未執行時顯示灰階／暗色圖示

**問題**：
- .NET 沒有直接的灰階轉換方法

**解決**：
- 使用 `System.Drawing.Imaging.ColorMatrix` 進行 RGB → Grayscale 轉換
- 套用標準亮度權重：R×0.3 + G×0.59 + B×0.11
- 暗色版本（未執行）在灰階權重上再乘以 0.35 降低亮度

---

### 5. PID 無法跨程式重啟保留

**功能**：重開 Stream Dock 後，設定的應用程式仍能正常運作

**問題**：
- 原本只儲存 PID，程式重啟後 PID 會改變，導致設定失效

**解決**：
- 改為儲存 `processName`（如 "BH3"）
- 新增 `getpid` 指令，透過程式名稱從音訊會話中查找當前 PID
- 按鈕出現時自動執行查找

---

### 6. SDK `setSettings` 覆蓋問題

**功能**：快取圖示 Base64 到設定中

**問題**：
- SDK 的 `setSettings(context, payload)` 會**完全替換**現有設定
- 儲存圖示時意外覆蓋掉 `selectedProcessName` 等其他設定

**解決**：
- 實作 `saveSettings()` 輔助函數
- 維護 `contextSettings` 快取，儲存前先合併新舊設定（簡化版，實際程式碼還會在儲存圖示快取時寫入 `iconCacheVersion`）：
```javascript
function saveSettings(context, newSettings) {
    const merged = { ...contextSettings[context], ...newSettings };
    plugin.setSettings(context, merged);
}
```

---

### 7. SDK API 呼叫方式不一致

**功能**：Plugin 與 Property Inspector 之間通訊

**問題**：
- `sendToPropertyInspector(payload)` 不需要 context，但 `setSettings(context, payload)` 需要
- Property Inspector 中 `sendToPlugin` 需透過 `$websocket.sendToPlugin()` 呼叫
- `common.js` 定義的 `$` 不是 jQuery，導致語法錯誤

**解決**：
- 仔細查看 SDK 原始碼確認各 API 的正確簽名
- Property Inspector 使用原生 DOM API 而非 jQuery 語法
- WebSocket 相關操作使用 `$websocket` 物件的方法

---

### 8. 輪詢造成每 5 秒的 CPU 尖峰

**功能**：定時偵測程式是否執行中與靜音狀態

**問題**：
- 原本每個按鈕各自用 `setInterval` 每 5 秒 `exec` 一個新的 PowerShell，而且程式執行中時還要再呼叫一次 `getmute`
- 每次都要啟動 PowerShell 並用 `Add-Type` 重新編譯約 600 行 C#，一次約 2～2.5 秒 CPU
- 4 個按鈕時，整台 CPU（16 執行緒）每 5 秒衝到 50～60%

**解決**：
- `AudioControl.ps1` 新增 `serve` 模式：C# 只編譯一次，常駐並透過 stdin/stdout 處理請求
- 新增 `status` 指令，一次列舉音訊工作階段就查完所有程式
- Node 端改為全域單一計時器，上一輪未完成時跳過
- 結果：每次查詢約 50 毫秒，不再產生新的 PowerShell 程序，CPU 尖峰消失；之後也因此把輪詢間隔從 5 秒縮短為 2 秒

---

### 9. 部分程式的圖示只佔按鈕一角

**功能**：讓每個程式的圖示都填滿按鈕，並顯示使用者認得的圖示

**問題**：
- 有些 exe 沒有 256×256 圖示（例如 `javaw.exe` 最大只有 48×48），Shell 的 Jumbo 清單會把小圖示放在 256×256 畫布的**左上角**，其餘透明，縮到 144×144 後只剩約 28×28
- Minecraft 在 `javaw.exe` 中執行，exe 圖示是 Java 咖啡杯，草方塊圖示其實是遊戲設在**視窗**上的

**解決**：
- 計算圖示中非透明像素的範圍；內容不到畫布一半時，裁成以內容為中心的正方形再放大
- exe 沒有大圖示時，讀取程式主視窗的圖示（`WM_GETICON`，用 `SendMessageTimeout` 避免卡在沒回應的視窗）；與 exe 圖示看起來不同時改用視窗圖示
- 32px 以下的圖示以整數倍、最近鄰放大並置中，像素風圖示不會糊掉
- 按鈕設定加上 `iconCacheVersion`，讓已快取的舊圖示自動重新擷取

---

### 10. 多個音訊工作階段的靜音狀態不一致

**功能**：按下按鈕時，讓整個程式靜音或恢復

**問題**：
- 一個程式可以有多個音訊工作階段（例如不同的音訊串流）
- 原本查詢靜音狀態只看**第一個**工作階段，切換時卻把**每個**工作階段各自反轉
- 若原本一個靜音、一個沒有，切換後仍然一個靜音、一個沒有；按鈕顯示「已靜音」時，程式其實還有聲音

**解決**：
- 統一規則：所有工作階段都靜音才算「已靜音」
- 切換時，只要有任何一個工作階段沒靜音，就全部靜音；否則全部恢復
- 查詢（`getmute`、`status`）與切換（`toggle`）共用同一個列舉函式 `VisitPidSessions`，規則不會再分歧

---

## 授權

MIT License
