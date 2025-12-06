param (
    [string]$Command,
    [int]$TargetPid
)

$code = @"
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;

namespace AudioControl {
    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IMMDevice {
        int Activate(ref Guid id, int clsCtx, int activationParams, out object interfacePointer);
    }

    [Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IMMDeviceEnumerator {
        int EnumAudioEndpoints(int dataFlow, int dwState, out object ppDevices);
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
    }

    [Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    public class MMDeviceEnumerator { }

    [Guid("77AA99A0-1BD6-484F-8BC2-3C8D54A23907"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioSessionManager2 {
        int GetSessionEnumerator(out IAudioSessionEnumerator SessionEnum);
    }

    [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioSessionEnumerator {
        int GetCount(out int SessionCount);
        int GetSession(int SessionCount, out IAudioSessionControl Session);
    }

    [Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioSessionControl {
        int GetState(out int pRetVal);
        int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    }

    [Guid("BFB7FF88-7239-4FC9-8FA2-07C647F045BF"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioSessionControl2 : IAudioSessionControl {
        int GetProcessId(out uint pRetVal);
        int IsSystemSoundsSession();
    }

    [Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface ISimpleAudioVolume {
        int SetMasterVolume(float fLevel, ref Guid EventContext);
        int GetMasterVolume(out float pfLevel);
        int SetMute(bool bMute, ref Guid EventContext);
        int GetMute(out bool pbMute);
    }

    public class AudioUtils {
        public static List<Dictionary<string, object>> GetAudioSessions() {
            var sessions = new List<Dictionary<string, object>>();
            try {
                var deviceEnumerator = new MMDeviceEnumerator() as IMMDeviceEnumerator;
                if (deviceEnumerator == null) return sessions;

                IMMDevice speakers;
                // eRender = 0, eConsole = 0
                int hr = deviceEnumerator.GetDefaultAudioEndpoint(0, 0, out speakers);
                if (hr != 0 || speakers == null) return sessions;

                object oSessionManager;
                var IID_IAudioSessionManager2 = typeof(IAudioSessionManager2).GUID;
                speakers.Activate(ref IID_IAudioSessionManager2, 0, 0, out oSessionManager);
                var sessionManager = oSessionManager as IAudioSessionManager2;
                if (sessionManager == null) return sessions;

                IAudioSessionEnumerator sessionEnumerator;
                sessionManager.GetSessionEnumerator(out sessionEnumerator);
                if (sessionEnumerator == null) return sessions;

                int count;
                sessionEnumerator.GetCount(out count);

                for (int i = 0; i < count; i++) {
                    IAudioSessionControl ctl;
                    sessionEnumerator.GetSession(i, out ctl);
                    if (ctl == null) continue;

                    var ctl2 = ctl as IAudioSessionControl2;
                    if (ctl2 != null) {
                        uint pid;
                        ctl2.GetProcessId(out pid);

                        if (pid != 0) {
                            try {
                                var proc = System.Diagnostics.Process.GetProcessById((int)pid);
                                var entry = new Dictionary<string, object>();
                                entry["pid"] = pid;
                                entry["name"] = proc.ProcessName;
                                entry["title"] = proc.MainWindowTitle;
                                sessions.Add(entry);
                            } catch {
                                // Process might have exited
                            }
                        }
                        Marshal.ReleaseComObject(ctl2);
                    }
                    Marshal.ReleaseComObject(ctl);
                }
                
                Marshal.ReleaseComObject(sessionEnumerator);
                Marshal.ReleaseComObject(sessionManager);
                Marshal.ReleaseComObject(speakers);
                Marshal.ReleaseComObject(deviceEnumerator);
            } catch {
                // Console.WriteLine(ex.Message);
            }

            return sessions;
        }

        public static void ToggleMute(int pid) {
            try {
                var deviceEnumerator = new MMDeviceEnumerator() as IMMDeviceEnumerator;
                if (deviceEnumerator == null) return;

                IMMDevice speakers;
                int hr = deviceEnumerator.GetDefaultAudioEndpoint(0, 1, out speakers);
                if (hr != 0 || speakers == null) return;

                object oSessionManager;
                var IID_IAudioSessionManager2 = typeof(IAudioSessionManager2).GUID;
                speakers.Activate(ref IID_IAudioSessionManager2, 0, 0, out oSessionManager);
                var sessionManager = oSessionManager as IAudioSessionManager2;
                if (sessionManager == null) return;

                IAudioSessionEnumerator sessionEnumerator;
                sessionManager.GetSessionEnumerator(out sessionEnumerator);
                if (sessionEnumerator == null) return;

                int count;
                sessionEnumerator.GetCount(out count);

                Guid guid = Guid.Empty;

                for (int i = 0; i < count; i++) {
                    IAudioSessionControl ctl;
                    sessionEnumerator.GetSession(i, out ctl);
                    var ctl2 = ctl as IAudioSessionControl2;
                    
                    if (ctl2 != null) {
                        uint currentPid;
                        ctl2.GetProcessId(out currentPid);

                        if (currentPid == pid) {
                            var vol = ctl2 as ISimpleAudioVolume;
                            bool isMuted;
                            vol.GetMute(out isMuted);
                            vol.SetMute(!isMuted, ref guid);
                        }
                        Marshal.ReleaseComObject(ctl2);
                    }
                    Marshal.ReleaseComObject(ctl);
                }

                Marshal.ReleaseComObject(sessionEnumerator);
                Marshal.ReleaseComObject(sessionManager);
                Marshal.ReleaseComObject(speakers);
                Marshal.ReleaseComObject(deviceEnumerator);
            } catch { }
        }
    }
}
"@

Add-Type -TypeDefinition $code -Language CSharp

if ($Command -eq "list") {
    $sessions = [AudioControl.AudioUtils]::GetAudioSessions()
    $json = ConvertTo-Json $sessions
    # Force UTF8 output for console
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    Write-Output $json
}
elseif ($Command -eq "toggle") {
    if ($TargetPid -gt 0) {
        [AudioControl.AudioUtils]::ToggleMute($TargetPid)
        Write-Output "Toggled mute for PID $TargetPid"
    }
    else {
        Write-Error "Invalid PID"
    }
}
