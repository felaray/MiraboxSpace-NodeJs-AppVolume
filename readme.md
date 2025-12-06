# Stream Dock 音訊控制外掛程式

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
- 儲存程式名稱而非 PID，確保程式重啟後設定仍有效
- 重新開啟 Stream Dock 時自動偵測程式是否執行中
- 若程式未執行，顯示 "Not Running"

## 技術架構

```
├── plugin/
│   ├── index.js          # Node.js 後端邏輯
│   └── scripts/
│       └── AudioControl.ps1  # PowerShell + C# 音訊控制腳本
└── propertyInspector/
    └── demo/
        ├── index.html    # 設定介面
        └── index.js      # 設定介面邏輯
```

### AudioControl.ps1 指令

| 指令 | 參數 | 說明 |
|------|------|------|
| `list` | - | 列出所有正在播放音訊的應用程式 |
| `toggle` | `-TargetPid <PID>` | 切換指定 PID 的靜音狀態 |
| `getmute` | `-TargetPid <PID>` | 查詢靜音狀態 (True/False) |
| `geticon` | `-TargetPid <PID> [-Grayscale]` | 取得圖示 Base64 PNG |
| `getpid` | `-ProcessName <名稱>` | 依程式名稱查找 PID |

## 使用的 API

- **Windows Core Audio (WASAPI)** - 音訊會話管理
- **Shell32 IImageList** - 高解析度圖示提取  
- **QueryFullProcessImageName** - 取得管理員程式路徑

## 建置

```bash
cd plugin
npm run build
```

## 開發備註：PowerShell + C# 難點

### COM 介面定義
| 問題 | 解法 |
|------|------|
| `E_NOINTERFACE` 錯誤 | 介面需加上 `[ComImport]` 屬性，GUID 必須完全正確 |
| `InvalidCastException` | 所有 COM 方法需加 `[PreserveSig]`，指標用 `IntPtr` 而非直接型別 |
| 繼承介面方法衝突 | 子介面需用 `new` 關鍵字重新宣告父介面方法 |

### 取得程式路徑
| 問題 | 解法 |
|------|------|
| `MainModule.FileName` 失敗 | 對管理員權限程式會拋例外 |
| WMI `ExecutablePath` 為空 | 同上，權限不足 |
| **最終解法** | 使用 `QueryFullProcessImageName` API + `PROCESS_QUERY_LIMITED_INFORMATION` |

### 圖示提取
| 問題 | 解法 |
|------|------|
| 圖示模糊 | 預設只取 32x32，改用 Shell32 `IImageList` 取 256x256 Jumbo icon |
| 灰階轉換 | 使用 `ColorMatrix` 進行 RGB → Grayscale 轉換 |

### PowerShell 語法
| 問題 | 解法 |
|------|------|
| `$pid` 是唯讀變數 | 改用 `$foundPid` 等其他變數名稱 |
| 額外參數不進入 `$args` | 需在 `param()` 區塊明確宣告所有參數 |

## 授權

MIT License