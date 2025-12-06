param(
    [string]$Command = "list",
    [int]$TargetPid
)

$code = @"
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text;

namespace AudioControl {

    // ------------------ Native API for QueryFullProcessImageName ------------------
    
    public static class NativeMethods {
        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);
        
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        public static extern bool QueryFullProcessImageName(IntPtr hProcess, uint dwFlags, StringBuilder lpExeName, ref uint lpdwSize);
        
        [DllImport("kernel32.dll")]
        public static extern bool CloseHandle(IntPtr hObject);
        
        public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        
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
        
        public static string GetIconBase64(int pid) {
            try {
                // Try QueryFullProcessImageName first (works for elevated processes)
                string exePath = NativeMethods.GetProcessPath(pid);
                
                // Fallback to Process.MainModule
                if (string.IsNullOrEmpty(exePath)) {
                    try {
                        var proc = System.Diagnostics.Process.GetProcessById(pid);
                        exePath = proc.MainModule.FileName;
                    } catch { }
                }
                
                if (string.IsNullOrEmpty(exePath) || !File.Exists(exePath)) {
                    return "";
                }
                
                Icon icon = Icon.ExtractAssociatedIcon(exePath);
                if (icon == null) return "";
                
                using (Bitmap bmp = icon.ToBitmap())
                using (Bitmap resized = new Bitmap(72, 72))
                using (Graphics g = Graphics.FromImage(resized)) {
                    g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                    g.DrawImage(bmp, 0, 0, 72, 72);
                    
                    using (MemoryStream ms = new MemoryStream()) {
                        resized.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
                        return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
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
        Write-Output "Toggled mute for PID $TargetPid"
    }
}
elseif ($Command -eq "geticon") {
    if ($TargetPid -gt 0) {
        $base64 = [AudioControl.AudioUtils]::GetIconBase64($TargetPid)
        Write-Output $base64
    }
}
