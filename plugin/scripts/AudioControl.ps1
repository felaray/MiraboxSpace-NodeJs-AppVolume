param(
    [string]$Command = "list",
    [int]$TargetPid,
    [string]$ProcessName,
    [switch]$Grayscale,
    [switch]$Dimmed
)

$code = @"
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text;

namespace AudioControl {

    // ------------------ Native API ------------------
    
    public static class NativeMethods {
        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);
        
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        public static extern bool QueryFullProcessImageName(IntPtr hProcess, uint dwFlags, StringBuilder lpExeName, ref uint lpdwSize);
        
        [DllImport("kernel32.dll")]
        public static extern bool CloseHandle(IntPtr hObject);
        
        // Shell32 for large icons
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        public static extern IntPtr ExtractIcon(IntPtr hInst, string lpszExeFileName, int nIconIndex);
        
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        public static extern int SHGetFileInfo(string pszPath, uint dwFileAttributes, ref SHFILEINFO psfi, uint cbFileInfo, uint uFlags);
        
        [DllImport("user32.dll")]
        public static extern bool DestroyIcon(IntPtr hIcon);
        
        // For jumbo icons (256x256)
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        public static extern int SHGetImageList(int iImageList, ref Guid riid, out IImageList ppv);
        
        [DllImport("comctl32.dll", SetLastError = true)]
        public static extern IntPtr ImageList_GetIcon(IntPtr himl, int i, int flags);
        
        public const uint SHGFI_ICON = 0x100;
        public const uint SHGFI_LARGEICON = 0x0;
        public const uint SHGFI_SMALLICON = 0x1;
        public const uint SHGFI_SYSICONINDEX = 0x4000;
        public const int SHIL_JUMBO = 4; // 256x256 if available
        public const int SHIL_EXTRALARGE = 2; // 48x48
        
        public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        public struct SHFILEINFO {
            public IntPtr hIcon;
            public int iIcon;
            public uint dwAttributes;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string szDisplayName;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)]
            public string szTypeName;
        }
        
        [ComImport, Guid("46EB5926-582E-4017-9FDF-E8998DAA0950"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IImageList {
            int Add(IntPtr hbmImage, IntPtr hbmMask, out int pi);
            int ReplaceIcon(int i, IntPtr hicon, out int pi);
            int SetOverlayImage(int iImage, int iOverlay);
            int Replace(int i, IntPtr hbmImage, IntPtr hbmMask);
            int AddMasked(IntPtr hbmImage, int crMask, out int pi);
            int Draw(ref IMAGELISTDRAWPARAMS pimldp);
            int Remove(int i);
            int GetIcon(int i, int flags, out IntPtr picon);
        }
        
        [StructLayout(LayoutKind.Sequential)]
        public struct IMAGELISTDRAWPARAMS {
            public int cbSize;
            public IntPtr himl;
            public int i;
            public IntPtr hdcDst;
            public int x, y, cx, cy;
            public int xBitmap, yBitmap;
            public int rgbBk, rgbFg;
            public int fStyle, dwRop;
            public int fState, Frame, crEffect;
        }
        
        public static string GetProcessPath(int pid) {
            IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (handle == IntPtr.Zero) return null;
            
            try {
                StringBuilder sb = new StringBuilder(1024);
                uint size = 1024;
                if (QueryFullProcessImageName(handle, 0, sb, ref size)) {
                    return sb.ToString();
                }
            } finally {
                CloseHandle(handle);
            }
            return null;
        }
        
        public static Icon GetLargeIcon(string filePath) {
            try {
                // Try to get jumbo icon (256x256) first
                SHFILEINFO shfi = new SHFILEINFO();
                int result = SHGetFileInfo(filePath, 0, ref shfi, (uint)Marshal.SizeOf(shfi), SHGFI_SYSICONINDEX);
                
                if (result != 0) {
                    Guid iidImageList = new Guid("46EB5926-582E-4017-9FDF-E8998DAA0950");
                    IImageList imgList;
                    
                    // Try jumbo first (256x256)
                    if (SHGetImageList(SHIL_JUMBO, ref iidImageList, out imgList) == 0) {
                        IntPtr hIcon;
                        imgList.GetIcon(shfi.iIcon, 0, out hIcon);
                        if (hIcon != IntPtr.Zero) {
                            Icon icon = Icon.FromHandle(hIcon).Clone() as Icon;
                            DestroyIcon(hIcon);
                            return icon;
                        }
                    }
                    
                    // Fallback to extra large (48x48)
                    if (SHGetImageList(SHIL_EXTRALARGE, ref iidImageList, out imgList) == 0) {
                        IntPtr hIcon;
                        imgList.GetIcon(shfi.iIcon, 0, out hIcon);
                        if (hIcon != IntPtr.Zero) {
                            Icon icon = Icon.FromHandle(hIcon).Clone() as Icon;
                            DestroyIcon(hIcon);
                            return icon;
                        }
                    }
                }
            } catch { }
            
            // Final fallback
            return Icon.ExtractAssociatedIcon(filePath);
        }
    }

    // ------------------ CoreAudio Interfaces ------------------

    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IMMDevice {
        [PreserveSig]
        int Activate(ref Guid id, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object interfacePointer);
    }

    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IMMDeviceEnumerator {
        [PreserveSig]
        int EnumAudioEndpoints(int dataFlow, int dwState, out object ppDevices);
        [PreserveSig]
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    public class MMDeviceEnumerator {}

    [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioSessionEnumerator {
        [PreserveSig]
        int GetCount(out int SessionCount);
        [PreserveSig]
        int GetSession(int SessionCount, out IAudioSessionControl Session);
    }

    [Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioSessionControl {
        [PreserveSig]
        int GetState(out int state);
        [PreserveSig]
        int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        [PreserveSig]
        int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, ref Guid EventContext);
        [PreserveSig]
        int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
        [PreserveSig]
        int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid EventContext);
        [PreserveSig]
        int GetGroupingParam(out Guid groupingParam);
        [PreserveSig]
        int SetGroupingParam(ref Guid groupingParam, ref Guid EventContext);
        [PreserveSig]
        int RegisterAudioSessionNotification(IntPtr NewNotifications);
        [PreserveSig]
        int UnregisterAudioSessionNotification(IntPtr NewNotifications);
    }

    [Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown), ComImport]
    public interface IAudioSessionControl2 : IAudioSessionControl {
        [PreserveSig]
        new int GetState(out int state);
        [PreserveSig]
        new int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        [PreserveSig]
        new int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, ref Guid EventContext);
        [PreserveSig]
        new int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
        [PreserveSig]
        new int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid EventContext);
        [PreserveSig]
        new int GetGroupingParam(out Guid groupingParam);
        [PreserveSig]
        new int SetGroupingParam(ref Guid groupingParam, ref Guid EventContext);
        [PreserveSig]
        new int RegisterAudioSessionNotification(IntPtr NewNotifications);
        [PreserveSig]
        new int UnregisterAudioSessionNotification(IntPtr NewNotifications);
        [PreserveSig]
        int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string sessionId);
        [PreserveSig]
        int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string sessionInstanceId);
        [PreserveSig]
        int GetProcessId(out uint pid);
        [PreserveSig]
        int IsSystemSoundsSession();
        [PreserveSig]
        int SetDuckingPreference(bool optOut);
    }

    [Guid("BFA971F1-4D5E-40BB-935E-967039BFBEE4"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown), ComImport]
    public interface IAudioSessionManager {
        [PreserveSig]
        int GetAudioSessionControl([MarshalAs(UnmanagedType.LPStruct)] Guid sessionId, uint streamFlags, [MarshalAs(UnmanagedType.Interface)] out IAudioSessionControl sessionControl);
        [PreserveSig]
        int GetSimpleAudioVolume([MarshalAs(UnmanagedType.LPStruct)] Guid sessionId, uint streamFlags, [MarshalAs(UnmanagedType.Interface)] out ISimpleAudioVolume audioVolume);
    }

    [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown), ComImport]
    public interface IAudioSessionManager2 : IAudioSessionManager {
        [PreserveSig]
        new int GetAudioSessionControl([MarshalAs(UnmanagedType.LPStruct)] Guid sessionId, uint streamFlags, [MarshalAs(UnmanagedType.Interface)] out IAudioSessionControl sessionControl);
        [PreserveSig]
        new int GetSimpleAudioVolume([MarshalAs(UnmanagedType.LPStruct)] Guid sessionId, uint streamFlags, [MarshalAs(UnmanagedType.Interface)] out ISimpleAudioVolume audioVolume);
        [PreserveSig]
        int GetSessionEnumerator(out IAudioSessionEnumerator sessionEnum);
        [PreserveSig]
        int RegisterSessionNotification(IntPtr sessionNotification);
        [PreserveSig]
        int UnregisterSessionNotification(IntPtr sessionNotification);
        [PreserveSig]
        int RegisterDuckNotification([MarshalAs(UnmanagedType.LPWStr)] string sessionId, IntPtr audioVolumeDuckNotification);
        [PreserveSig]
        int UnregisterDuckNotification(IntPtr audioVolumeDuckNotification);
    }

    [Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioMeterInformation {
        [PreserveSig]
        int GetPeakValue(out float peak);
    }

    [Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface ISimpleAudioVolume {
        [PreserveSig]
        int SetMasterVolume(float level, ref Guid eventContext);
        [PreserveSig]
        int GetMasterVolume(out float level);
        [PreserveSig]
        int SetMute(bool mute, ref Guid eventContext);
        [PreserveSig]
        int GetMute(out bool mute);
    }

    // ------------------ Utils ------------------

    public class AudioUtils {

        public static List<Dictionary<string, object>> GetAudioSessions() {
            var list = new List<Dictionary<string, object>>();

            try {
                var devEnum = new MMDeviceEnumerator() as IMMDeviceEnumerator;
                if (devEnum == null) return list;

                IMMDevice device;
                int hr = devEnum.GetDefaultAudioEndpoint(0, 0, out device);
                if (hr != 0 || device == null) hr = devEnum.GetDefaultAudioEndpoint(0, 1, out device);
                if (device == null) return list;

                object mgrObj;
                Guid IID = typeof(IAudioSessionManager2).GUID;
                hr = device.Activate(ref IID, 0, IntPtr.Zero, out mgrObj);
                if (hr != 0 || mgrObj == null) {
                    Marshal.ReleaseComObject(device);
                    return list;
                }

                var mgr = mgrObj as IAudioSessionManager2;
                IAudioSessionEnumerator sessions;
                hr = mgr.GetSessionEnumerator(out sessions);
                if (hr != 0 || sessions == null) {
                    Marshal.ReleaseComObject(mgr);
                    Marshal.ReleaseComObject(device);
                    return list;
                }

                int count;
                sessions.GetCount(out count);

                for (int i = 0; i < count; i++) {
                    IAudioSessionControl ctl;
                    sessions.GetSession(i, out ctl);
                    if (ctl == null) continue;

                    var ctl2 = ctl as IAudioSessionControl2;
                    if (ctl2 == null) {
                        Marshal.ReleaseComObject(ctl);
                        continue;
                    }

                    uint pid;
                    ctl2.GetProcessId(out pid);
                    if (pid == 0) {
                        Marshal.ReleaseComObject(ctl2);
                        Marshal.ReleaseComObject(ctl);
                        continue;
                    }

                    float peak = 0;
                    var meter = ctl as IAudioMeterInformation;
                    if (meter != null) meter.GetPeakValue(out peak);

                    try {
                        var proc = System.Diagnostics.Process.GetProcessById((int)pid);
                        if (proc != null) {
                            var entry = new Dictionary<string, object>();
                            entry["pid"] = pid;
                            entry["name"] = proc.ProcessName;
                            entry["title"] = proc.MainWindowTitle;
                            entry["peak"] = peak;
                            list.Add(entry);
                        }
                    } catch { }

                    Marshal.ReleaseComObject(ctl2);
                    Marshal.ReleaseComObject(ctl);
                }

                Marshal.ReleaseComObject(sessions);
                Marshal.ReleaseComObject(mgr);
                Marshal.ReleaseComObject(device);
                Marshal.ReleaseComObject(devEnum);
            } catch { }

            return list;
        }
        
        // Find PID by process name from active audio sessions
        public static int GetPidByName(string processName) {
            try {
                var devEnum = new MMDeviceEnumerator() as IMMDeviceEnumerator;
                if (devEnum == null) return -1;

                IMMDevice device;
                int hr = devEnum.GetDefaultAudioEndpoint(0, 0, out device);
                if (hr != 0 || device == null) hr = devEnum.GetDefaultAudioEndpoint(0, 1, out device);
                if (device == null) return -1;

                object mgrObj;
                Guid IID = typeof(IAudioSessionManager2).GUID;
                hr = device.Activate(ref IID, 0, IntPtr.Zero, out mgrObj);
                if (hr != 0 || mgrObj == null) {
                    Marshal.ReleaseComObject(device);
                    return -1;
                }

                var mgr = mgrObj as IAudioSessionManager2;
                IAudioSessionEnumerator sessions;
                hr = mgr.GetSessionEnumerator(out sessions);
                if (hr != 0 || sessions == null) {
                    Marshal.ReleaseComObject(mgr);
                    Marshal.ReleaseComObject(device);
                    return -1;
                }

                int count;
                sessions.GetCount(out count);
                int foundPid = -1;

                for (int i = 0; i < count; i++) {
                    IAudioSessionControl ctl;
                    sessions.GetSession(i, out ctl);
                    if (ctl == null) continue;

                    var ctl2 = ctl as IAudioSessionControl2;
                    if (ctl2 == null) {
                        Marshal.ReleaseComObject(ctl);
                        continue;
                    }

                    uint pid;
                    ctl2.GetProcessId(out pid);
                    if (pid == 0) {
                        Marshal.ReleaseComObject(ctl2);
                        Marshal.ReleaseComObject(ctl);
                        continue;
                    }

                    try {
                        var proc = System.Diagnostics.Process.GetProcessById((int)pid);
                        if (proc != null && proc.ProcessName.Equals(processName, StringComparison.OrdinalIgnoreCase)) {
                            foundPid = (int)pid;
                            Marshal.ReleaseComObject(ctl2);
                            Marshal.ReleaseComObject(ctl);
                            break;
                        }
                    } catch { }

                    Marshal.ReleaseComObject(ctl2);
                    Marshal.ReleaseComObject(ctl);
                }

                Marshal.ReleaseComObject(sessions);
                Marshal.ReleaseComObject(mgr);
                Marshal.ReleaseComObject(device);
                Marshal.ReleaseComObject(devEnum);
                return foundPid;
            } catch { return -1; }
        }

        // Look up several process names in ONE pass over the audio sessions.
        // Returns name -> { pid, muted }. Names with no audio session get pid = -1.
        public static Dictionary<string, object> GetStatus(string[] processNames) {
            var result = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
            if (processNames == null) return result;
            foreach (var n in processNames) {
                if (string.IsNullOrEmpty(n) || result.ContainsKey(n)) continue;
                var e = new Dictionary<string, object>();
                e["pid"] = -1;
                e["muted"] = false;
                result[n] = e;
            }
            if (result.Count == 0) return result;

            try {
                var devEnum = new MMDeviceEnumerator() as IMMDeviceEnumerator;
                if (devEnum == null) return result;

                IMMDevice device;
                int hr = devEnum.GetDefaultAudioEndpoint(0, 0, out device);
                if (hr != 0 || device == null) hr = devEnum.GetDefaultAudioEndpoint(0, 1, out device);
                if (device == null) { Marshal.ReleaseComObject(devEnum); return result; }

                object mgrObj;
                Guid IID = typeof(IAudioSessionManager2).GUID;
                hr = device.Activate(ref IID, 0, IntPtr.Zero, out mgrObj);
                if (hr != 0 || mgrObj == null) {
                    Marshal.ReleaseComObject(device);
                    Marshal.ReleaseComObject(devEnum);
                    return result;
                }

                var mgr = mgrObj as IAudioSessionManager2;
                IAudioSessionEnumerator sessions;
                hr = mgr.GetSessionEnumerator(out sessions);
                if (hr != 0 || sessions == null) {
                    Marshal.ReleaseComObject(mgr);
                    Marshal.ReleaseComObject(device);
                    Marshal.ReleaseComObject(devEnum);
                    return result;
                }

                int count;
                sessions.GetCount(out count);

                for (int i = 0; i < count; i++) {
                    IAudioSessionControl ctl;
                    sessions.GetSession(i, out ctl);
                    if (ctl == null) continue;

                    var ctl2 = ctl as IAudioSessionControl2;
                    if (ctl2 != null) {
                        uint spid;
                        ctl2.GetProcessId(out spid);
                        if (spid != 0) {
                            try {
                                var proc = System.Diagnostics.Process.GetProcessById((int)spid);
                                object entryObj;
                                if (proc != null && result.TryGetValue(proc.ProcessName, out entryObj)) {
                                    var entry = (Dictionary<string, object>)entryObj;
                                    // Keep the first session found, same as GetPidByName
                                    if ((int)entry["pid"] <= 0) {
                                        entry["pid"] = (int)spid;
                                        bool muted = false;
                                        var vol = ctl as ISimpleAudioVolume;
                                        if (vol != null) vol.GetMute(out muted);
                                        entry["muted"] = muted;
                                    }
                                }
                            } catch { }
                        }
                        Marshal.ReleaseComObject(ctl2);
                    }
                    Marshal.ReleaseComObject(ctl);
                }

                Marshal.ReleaseComObject(sessions);
                Marshal.ReleaseComObject(mgr);
                Marshal.ReleaseComObject(device);
                Marshal.ReleaseComObject(devEnum);
            } catch { }

            return result;
        }

        public static void ToggleMute(int pid) {
            try {
                var devEnum = new MMDeviceEnumerator() as IMMDeviceEnumerator;
                if (devEnum == null) return;

                IMMDevice device;
                int hr = devEnum.GetDefaultAudioEndpoint(0, 0, out device);
                if (hr != 0 || device == null) hr = devEnum.GetDefaultAudioEndpoint(0, 1, out device);
                if (device == null) return;

                object mgrObj;
                Guid IID = typeof(IAudioSessionManager2).GUID;
                hr = device.Activate(ref IID, 0, IntPtr.Zero, out mgrObj);
                if (hr != 0 || mgrObj == null) {
                    Marshal.ReleaseComObject(device);
                    return;
                }

                var mgr = mgrObj as IAudioSessionManager2;
                IAudioSessionEnumerator sessions;
                hr = mgr.GetSessionEnumerator(out sessions);
                if (hr != 0 || sessions == null) {
                    Marshal.ReleaseComObject(mgr);
                    Marshal.ReleaseComObject(device);
                    return;
                }

                int count;
                sessions.GetCount(out count);
                Guid empty = Guid.Empty;

                for (int i = 0; i < count; i++) {
                    IAudioSessionControl ctl;
                    sessions.GetSession(i, out ctl);
                    if (ctl == null) continue;

                    var ctl2 = ctl as IAudioSessionControl2;
                    if (ctl2 != null) {
                        uint spid;
                        ctl2.GetProcessId(out spid);
                        if (spid == pid) {
                            var vol = ctl as ISimpleAudioVolume;
                            if (vol != null) {
                                bool muted;
                                vol.GetMute(out muted);
                                vol.SetMute(!muted, ref empty);
                            }
                        }
                        Marshal.ReleaseComObject(ctl2);
                    }
                    Marshal.ReleaseComObject(ctl);
                }

                Marshal.ReleaseComObject(sessions);
                Marshal.ReleaseComObject(mgr);
                Marshal.ReleaseComObject(device);
                Marshal.ReleaseComObject(devEnum);
            } catch { }
        }
        
        public static bool GetMuteStatus(int pid) {
            try {
                var devEnum = new MMDeviceEnumerator() as IMMDeviceEnumerator;
                if (devEnum == null) return false;

                IMMDevice device;
                int hr = devEnum.GetDefaultAudioEndpoint(0, 0, out device);
                if (hr != 0 || device == null) hr = devEnum.GetDefaultAudioEndpoint(0, 1, out device);
                if (device == null) return false;

                object mgrObj;
                Guid IID = typeof(IAudioSessionManager2).GUID;
                hr = device.Activate(ref IID, 0, IntPtr.Zero, out mgrObj);
                if (hr != 0 || mgrObj == null) {
                    Marshal.ReleaseComObject(device);
                    return false;
                }

                var mgr = mgrObj as IAudioSessionManager2;
                IAudioSessionEnumerator sessions;
                hr = mgr.GetSessionEnumerator(out sessions);
                if (hr != 0 || sessions == null) {
                    Marshal.ReleaseComObject(mgr);
                    Marshal.ReleaseComObject(device);
                    return false;
                }

                int count;
                sessions.GetCount(out count);
                bool muted = false;

                for (int i = 0; i < count; i++) {
                    IAudioSessionControl ctl;
                    sessions.GetSession(i, out ctl);
                    if (ctl == null) continue;

                    var ctl2 = ctl as IAudioSessionControl2;
                    if (ctl2 != null) {
                        uint spid;
                        ctl2.GetProcessId(out spid);
                        if (spid == pid) {
                            var vol = ctl as ISimpleAudioVolume;
                            if (vol != null) {
                                vol.GetMute(out muted);
                            }
                            Marshal.ReleaseComObject(ctl2);
                            Marshal.ReleaseComObject(ctl);
                            break;
                        }
                        Marshal.ReleaseComObject(ctl2);
                    }
                    Marshal.ReleaseComObject(ctl);
                }

                Marshal.ReleaseComObject(sessions);
                Marshal.ReleaseComObject(mgr);
                Marshal.ReleaseComObject(device);
                Marshal.ReleaseComObject(devEnum);
                return muted;
            } catch { return false; }
        }
        
        public static string GetIconBase64(int pid, bool grayscale = false, bool dimmed = false) {
            try {
                // Get executable path using QueryFullProcessImageName
                string exePath = NativeMethods.GetProcessPath(pid);
                
                if (string.IsNullOrEmpty(exePath)) {
                    try {
                        var proc = System.Diagnostics.Process.GetProcessById(pid);
                        exePath = proc.MainModule.FileName;
                    } catch { }
                }
                
                if (string.IsNullOrEmpty(exePath) || !File.Exists(exePath)) {
                    return "";
                }
                
                // Try to get large icon (256x256 or 48x48)
                Icon icon = NativeMethods.GetLargeIcon(exePath);
                if (icon == null) return "";
                
                using (Bitmap bmp = icon.ToBitmap()) {
                    int targetSize = 144;
                    
                    using (Bitmap resized = new Bitmap(targetSize, targetSize))
                    using (Graphics g = Graphics.FromImage(resized)) {
                        g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                        g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.HighQuality;
                        g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
                        g.CompositingQuality = System.Drawing.Drawing2D.CompositingQuality.HighQuality;
                        g.DrawImage(bmp, 0, 0, targetSize, targetSize);
                        
                        Bitmap finalImage = resized;
                        
                        // Apply color transformation if needed
                        if (grayscale || dimmed) {
                            finalImage = new Bitmap(targetSize, targetSize);
                            using (Graphics gEffect = Graphics.FromImage(finalImage)) {
                                float[][] matrix;
                                
                                if (dimmed) {
                                    // Dark grayscale: grayscale + 35% brightness (more visible dimming)
                                    float brightness = 0.35f;
                                    matrix = new float[][] {
                                        new float[] {0.3f * brightness, 0.3f * brightness, 0.3f * brightness, 0, 0},
                                        new float[] {0.59f * brightness, 0.59f * brightness, 0.59f * brightness, 0, 0},
                                        new float[] {0.11f * brightness, 0.11f * brightness, 0.11f * brightness, 0, 0},
                                        new float[] {0, 0, 0, 1, 0},
                                        new float[] {0, 0, 0, 0, 1}
                                    };
                                } else {
                                    // Normal grayscale
                                    matrix = new float[][] {
                                        new float[] {0.3f, 0.3f, 0.3f, 0, 0},
                                        new float[] {0.59f, 0.59f, 0.59f, 0, 0},
                                        new float[] {0.11f, 0.11f, 0.11f, 0, 0},
                                        new float[] {0, 0, 0, 1, 0},
                                        new float[] {0, 0, 0, 0, 1}
                                    };
                                }
                                
                                var colorMatrix = new System.Drawing.Imaging.ColorMatrix(matrix);
                                var attributes = new System.Drawing.Imaging.ImageAttributes();
                                attributes.SetColorMatrix(colorMatrix);
                                gEffect.DrawImage(resized, 
                                    new Rectangle(0, 0, targetSize, targetSize),
                                    0, 0, targetSize, targetSize,
                                    GraphicsUnit.Pixel, attributes);
                            }
                        }
                        
                        using (MemoryStream ms = new MemoryStream()) {
                            finalImage.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
                            if ((grayscale || dimmed) && finalImage != resized) finalImage.Dispose();
                            return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
                        }
                    }
                }
            } catch {
                return "";
            }
        }
    }
}
"@

Add-Type -TypeDefinition $code -Language CSharp -ReferencedAssemblies System.Drawing

# Main logic
if ($Command -eq "list") {
    $sessions = [AudioControl.AudioUtils]::GetAudioSessions()
    $json = ConvertTo-Json $sessions -Depth 2
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    Write-Output $json
}
elseif ($Command -eq "toggle") {
    if ($TargetPid -gt 0) {
        [AudioControl.AudioUtils]::ToggleMute($TargetPid)
        # Return new mute status after toggle
        $muted = [AudioControl.AudioUtils]::GetMuteStatus($TargetPid)
        Write-Output $muted
    }
}
elseif ($Command -eq "getmute") {
    if ($TargetPid -gt 0) {
        $muted = [AudioControl.AudioUtils]::GetMuteStatus($TargetPid)
        Write-Output $muted
    }
}
elseif ($Command -eq "geticon") {
    if ($TargetPid -gt 0) {
        $base64 = [AudioControl.AudioUtils]::GetIconBase64($TargetPid, $Grayscale, $Dimmed)
        Write-Output $base64
    }
}
elseif ($Command -eq "getpid") {
    if ($ProcessName) {
        $foundPid = [AudioControl.AudioUtils]::GetPidByName($ProcessName)
        Write-Output $foundPid
    }
}
elseif ($Command -eq "status") {
    # One-shot form of the worker's status command: -ProcessName "a,b,c"
    $names = @()
    if ($ProcessName) { $names = $ProcessName.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ } }
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    Write-Output (ConvertTo-Json ([AudioControl.AudioUtils]::GetStatus([string[]]$names)) -Depth 3 -Compress)
}
elseif ($Command -eq "serve") {
    # Long-running worker: the C# above is compiled once, then requests are
    # served over stdin/stdout. One JSON object per line in each direction:
    #   in : {"id":1,"cmd":"status","names":["BH3","javaw"]}
    #   out: {"id":1,"ok":true,"result":{...}}
    # The worker exits when stdin closes (the Node plugin exited).
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    $stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
    $stdout = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
    $stdout.AutoFlush = $true
    $stdout.WriteLine('{"id":0,"ok":true,"result":"ready"}')

    while ($true) {
        $line = $stdin.ReadLine()
        if ($null -eq $line) { break }
        if ($line.Trim() -eq '') { continue }

        $id = $null
        try {
            $req = $line | ConvertFrom-Json
            $id = $req.id
            $pidArg = [int]$req.pid
            switch ($req.cmd) {
                'status'  { $result = [AudioControl.AudioUtils]::GetStatus([string[]]@($req.names)) }
                'list'    { $result = @([AudioControl.AudioUtils]::GetAudioSessions()) }
                'getpid'  { $result = [AudioControl.AudioUtils]::GetPidByName([string]$req.name) }
                'getmute' { $result = [AudioControl.AudioUtils]::GetMuteStatus($pidArg) }
                'toggle'  {
                    [AudioControl.AudioUtils]::ToggleMute($pidArg)
                    $result = [AudioControl.AudioUtils]::GetMuteStatus($pidArg)
                }
                'geticon' { $result = [AudioControl.AudioUtils]::GetIconBase64($pidArg, [bool]$req.grayscale, [bool]$req.dimmed) }
                'ping'    { $result = 'pong' }
                default   { throw "unknown command: $($req.cmd)" }
            }
            $resp = @{ id = $id; ok = $true; result = $result }
        } catch {
            $resp = @{ id = $id; ok = $false; error = $_.Exception.Message }
        }
        $stdout.WriteLine((ConvertTo-Json $resp -Depth 4 -Compress))
    }
}
