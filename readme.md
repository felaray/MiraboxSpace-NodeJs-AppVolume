# Stream Dock App Volume Control / 應用程式音量控制外掛程式

Stream Dock 外掛程式，用於控制 Windows 應用程式的音訊靜音狀態。

## 功能特點

### 🎮 應用程式音訊控制
- 從 Property Inspector 選擇正在播放音訊的應用程式
- 按下 Stream Dock 按鈕切換該應用程式的靜音狀態
- 支援所有 Windows 音訊應用程式（包括遊戲、瀏覽器等）

### 🖼️ 動態圖示顯示
- 自動提取並顯示所選應用程式的圖示（最高 256x256 → 縮放至 144x144）
- **靜音狀態**：圖示轉為灰階
- **未靜音狀態**：顯示彩色圖示
- 支援管理員權限執行的程式（如遊戲）

### 💾 持久化設定
- 儲存程式名稱（而非 PID），確保程式重啟後設定仍有效
- **快取圖示 Base64**（彩色 + 灰階兩個版本）
- 重新開啟 Stream Dock 時自動偵測程式是否執行中
- 若程式未執行，顯示灰階快取圖示 + "Not Running" 標題

## 技術架構

```
├── plugin/
│   ├── index.js              # Node.js 後端邏輯
│   └── scripts/
│       └── AudioControl.ps1  # PowerShell + C# 音訊控制腳本
└── propertyInspector/
    └── demo/
        ├── index.html        # 設定介面
        └── index.js          # 設定介面邏輯
```

### AudioControl.ps1 指令

| 指令 | 參數 | 說明 |
|------|------|------|
| `list` | - | 列出所有正在播放音訊的應用程式 |
| `toggle` | `-TargetPid <PID>` | 切換靜音狀態，回傳新狀態 (True/False) |
| `getmute` | `-TargetPid <PID>` | 查詢靜音狀態 (True/False) |
| `geticon` | `-TargetPid <PID> [-Grayscale]` | 取得圖示 Base64 PNG |
| `getpid` | `-ProcessName <名稱>` | 依程式名稱查找 PID |

### 儲存的設定項目

| 設定項 | 說明 |
|--------|------|
| `selectedAppPid` | 上次選擇的 PID（向後相容） |
| `selectedAppName` | 顯示名稱 |
| `selectedProcessName` | 程式名稱（用於跨重啟查找） |
| `cachedIconBase64` | 快取的彩色圖示 |
| `cachedIconGrayscale` | 快取的灰階圖示 |

## 使用的 API

- **Windows Core Audio (WASAPI)** - 音訊會話管理
- **Shell32 IImageList** - 高解析度圖示提取（Jumbo 256x256）
- **QueryFullProcessImageName** - 取得管理員程式路徑

## 建置

```bash
cd plugin
npm run build
```

---

## 開發備註：遇到的難點與解決方案

### 1. WASAPI COM 介面存取

**功能**：使用 Windows Core Audio API 列出音訊應用程式並控制靜音

**問題**：
- PowerShell 透過 C# 嵌入呼叫 COM 介面時，出現 `E_NOINTERFACE` 和 `InvalidCastException` 錯誤
- 介面查詢失敗，無法取得 `IAudioSessionManager2`

**解決**：
- 所有 COM 介面需加上 `[ComImport]`、`[Guid]`、`[InterfaceType]` 屬性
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
- P/Invoke 呼叫 `SHGetFileInfo` + `SHGetImageList` + `ImageList_GetIcon`
- 縮放至 144x144 時使用 `InterpolationMode.HighQualityBicubic`

---

### 4. 灰階圖示轉換

**功能**：靜音或程式未執行時顯示灰階圖示

**問題**：
- .NET 沒有直接的灰階轉換方法

**解決**：
- 使用 `System.Drawing.Imaging.ColorMatrix` 進行 RGB → Grayscale 轉換
- 套用標準亮度權重：R×0.3 + G×0.59 + B×0.11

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
- 維護 `contextSettings` 快取，儲存前先合併新舊設定：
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

## 授權

MIT License