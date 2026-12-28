# Windows: watches every top-level window of one app (its exe path) for a
# whole golden path run and says which of them were on the screen. The golden
# runs its launches hidden (MAGERIE_TEST_WINDOW=cloak), so the person at the PC
# sees none; this is the check that holds it to that (golden-path.mjs, "windows:").
#
# On screen: visible, not minimized, not cloaked (DWMWA_CLOAKED), and some of
# it inside the virtual desktop. Every -IntervalMs until -StopFile exists or
# -ParentPid exits, it writes -Out (JSON): samples taken, the app windows seen
# (by pid and handle, hidden or not), and each one seen on the screen, with its
# class, rect and the first sample it showed in.
param(
    [Parameter(Mandatory)][string]$Exe,
    [Parameter(Mandatory)][string]$Out,
    [Parameter(Mandatory)][string]$StopFile,
    [int]$ParentPid = 0,
    [int]$IntervalMs = 100
)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class GoldenWindowWatch {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder s, ref int n);

    static readonly Dictionary<uint, bool> isApp = new Dictionary<uint, bool>();
    public static readonly HashSet<string> seen = new HashSet<string>();
    public static readonly Dictionary<string, string> onScreen = new Dictionary<string, string>();
    public static readonly HashSet<uint> pids = new HashSet<uint>();
    public static int samples = 0;

    static bool IsApp(uint pid, string exe) {
        bool v;
        if (isApp.TryGetValue(pid, out v)) return v;
        v = false;
        IntPtr p = OpenProcess(0x1000, false, pid);   // PROCESS_QUERY_LIMITED_INFORMATION
        if (p != IntPtr.Zero) {
            var sb = new StringBuilder(1024); int n = sb.Capacity;
            if (QueryFullProcessImageName(p, 0, sb, ref n)) v = string.Equals(sb.ToString(), exe, StringComparison.OrdinalIgnoreCase);
            CloseHandle(p);
        }
        isApp[pid] = v;
        return v;
    }

    public static void Sample(string exe) {
        samples++;
        int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
        EnumWindows((h, l) => {
            uint pid; GetWindowThreadProcessId(h, out pid);
            if (!IsWindowVisible(h) || !IsApp(pid, exe)) return true;
            string key = pid + ":" + h.ToInt64();
            seen.Add(key); pids.Add(pid);
            if (onScreen.ContainsKey(key) || IsIconic(h)) return true;
            int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;   // DWMWA_CLOAKED
            RECT r; if (!GetWindowRect(h, out r)) return true;
            int ix = Math.Min(r.R, vx + vw) - Math.Max(r.L, vx), iy = Math.Min(r.B, vy + vh) - Math.Max(r.T, vy);
            if (ix <= 0 || iy <= 0) return true;
            var cls = new StringBuilder(64); GetClassName(h, cls, 64);
            onScreen[key] = string.Format("{0} pid {1} at ({2},{3})-({4},{5}), sample {6}", cls, pid, r.L, r.T, r.R, r.B, samples);
            return true;
        }, IntPtr.Zero);
    }
}
"@

function Write-State {
    $state = [ordered]@{
        samples = [GoldenWindowWatch]::samples
        windows = [GoldenWindowWatch]::seen.Count
        pids = @([GoldenWindowWatch]::pids | ForEach-Object { [int]$_ })
        onScreen = @([GoldenWindowWatch]::onScreen.Values)
    }
    $tmp = "$Out.tmp"
    $state | ConvertTo-Json -Compress | Set-Content -Path $tmp -Encoding utf8
    Move-Item -Path $tmp -Destination $Out -Force
}

$lastWrite = [DateTime]::MinValue
while (-not (Test-Path $StopFile)) {
    if ($ParentPid -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
    [GoldenWindowWatch]::Sample($Exe)
    if (([DateTime]::UtcNow - $lastWrite).TotalMilliseconds -ge 1000) { Write-State; $lastWrite = [DateTime]::UtcNow }
    Start-Sleep -Milliseconds $IntervalMs
}
Write-State
