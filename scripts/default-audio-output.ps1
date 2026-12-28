# The default audio output and every active one, for the golden path's loop
# step (Windows), as one JSON line. A read only: the MMDevice enumerator's
# GetDefaultAudioEndpoint (render, console role) and GetState, names from the
# MMDevices registry key. It sets, enables or wakes nothing (nobody touches
# the PC's audio settings).
#
#   pwsh -NoProfile -File scripts/default-audio-output.ps1
#
# Prints {"default":{"name":..,"state":..},"active":[..]}: state 1 active,
# 2 disabled, 4 not present, 8 unplugged. "default" is null, with "hr", when
# Windows has no default output. A monitor's audio (HDMI / DisplayPort)
# reads unplugged while its display is off, and Windows then falls back to
# another output.
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IGpDeviceEnumerator { int EnumAudioEndpoints(int flow, int mask, out IntPtr devs); [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IGpDevice dev); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IGpDevice { int Activate(ref Guid iid, int ctx, IntPtr p, out IntPtr o); int OpenPropertyStore(int access, out IntPtr store); [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id); [PreserveSig] int GetState(out int state); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class GpDeviceEnumeratorCo { }
public static class GpDefaultOutput {
    // "id|state", or "|hr" when there is no default render output.
    public static string Read() {
        var e = (IGpDeviceEnumerator)new GpDeviceEnumeratorCo(); IGpDevice d;
        int hr = e.GetDefaultAudioEndpoint(0, 0, out d);
        if (hr != 0) return "|0x" + hr.ToString("X8");
        string id; d.GetId(out id); int st; d.GetState(out st);
        return id + "|" + st;
    }
}
"@
$Render = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\Render"
function Get-OutputName([string]$Key) {
    $p = Get-ItemProperty "$Render\$Key\Properties" -ErrorAction SilentlyContinue
    "$($p.'{a45c254e-df1c-4efd-8020-67d146a850e0},2') ($($p.'{b3f8fa53-0004-438e-9003-51a46e139bfc},6'))"
}
$id, $tail = [GpDefaultOutput]::Read() -split '\|', 2
# The driver device an output hangs from: ROOT\... is a software device
# (Steam Streaming Speakers, a virtual cable), HDAUDIO\, USB\ or BTHENUM\ a
# real one.
function Get-OutputParent([string]$Id) {
    try { "$((Get-PnpDeviceProperty -InstanceId "SWD\MMDEVAPI\$Id" -KeyName DEVPKEY_Device_Parent -ErrorAction Stop).Data)" } catch { "" }
}
$default = if ($id) {
    $parent = Get-OutputParent $id
    [ordered]@{ name = Get-OutputName ($id -split '\.')[-1]; state = [int]$tail; parent = $parent; software = $parent -like 'ROOT\*' }
} else { $null }
$active = @(Get-ChildItem $Render | Where-Object { ((Get-ItemProperty $_.PSPath).DeviceState -band 0xF) -eq 1 } | ForEach-Object { Get-OutputName $_.PSChildName })
$out = [ordered]@{ default = $default; active = $active }
if (-not $id) { $out.hr = $tail }
$out | ConvertTo-Json -Compress -Depth 3
