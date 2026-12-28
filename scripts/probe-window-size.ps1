# Launch the built app the way a user does (no --test), read its first window
# back, and stop ONLY the process this script started, by pid.
#
# The first-launch content size is kDefaultClientWidth x kDefaultClientHeight
# (src/core/app/App.h) in LOGICAL px, fitted to the monitor's work area and
# centred there. The probe thread switches to per-monitor DPI awareness before
# measuring: a DPI-unaware caller gets virtualized rects, which on a 200 %
# display read as half size.
#
# Usage: .\scripts\probe-window-size.ps1 [-Repo <checkout>]
param([string]$Repo = (Split-Path -Parent $PSScriptRoot))
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class W {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public int dwFlags; }
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
    [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
}
"@
$exe = Join-Path $Repo "build\Release\Magerie.exe"
if (-not (Test-Path $exe)) { throw "no $exe - build first (.\run.ps1 or .\test.ps1)" }
$env:MAGERIE_BACKGROUND = "1"   # open without taking focus from the person at the machine
$p = Start-Process -FilePath $exe -WorkingDirectory $Repo -PassThru
try {
    $h = [IntPtr]::Zero
    for ($i = 0; $i -lt 100 -and $h -eq [IntPtr]::Zero; $i++) {
        Start-Sleep -Milliseconds 100
        $p.Refresh()
        $h = $p.MainWindowHandle
    }
    if ($h -eq [IntPtr]::Zero) { throw "no window within 10 s (pid $($p.Id))" }
    Start-Sleep -Milliseconds 1500   # let startup settle (layout, any resize)
    [W]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null   # PER_MONITOR_AWARE_V2: physical px
    $c = New-Object W+RECT; $w = New-Object W+RECT
    [W]::GetClientRect($h, [ref]$c) | Out-Null
    [W]::GetWindowRect($h, [ref]$w) | Out-Null
    $dpi = [W]::GetDpiForWindow($h); $scale = $dpi / 96.0
    $mi = New-Object W+MONITORINFO; $mi.cbSize = [Runtime.InteropServices.Marshal]::SizeOf($mi)
    [W]::GetMonitorInfo([W]::MonitorFromWindow($h, 2), [ref]$mi) | Out-Null
    $wk = $mi.rcWork
    "dpi $dpi (scale $scale)"
    "client logical {0}x{1} (physical {2}x{3})" -f [math]::Round(($c.R - $c.L) / $scale), [math]::Round(($c.B - $c.T) / $scale), ($c.R - $c.L), ($c.B - $c.T)
    "window physical {0}x{1} at ({2},{3})" -f ($w.R - $w.L), ($w.B - $w.T), $w.L, $w.T
    "work area physical {0}x{1} at ({2},{3}); window inside it: {4}" -f ($wk.R - $wk.L), ($wk.B - $wk.T), $wk.L, $wk.T, ($w.L -ge $wk.L -and $w.T -ge $wk.T -and $w.R -le $wk.R -and $w.B -le $wk.B)
} finally {
    if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force }
    Remove-Item Env:MAGERIE_BACKGROUND -ErrorAction SilentlyContinue
}
