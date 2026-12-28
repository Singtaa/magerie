# Self-test for scripts/quiet-error-mode.ps1. Run by test.ps1 on every full
# run (scripts/run-gates.mjs, Windows only); standalone:
#   pwsh -NoProfile -File scripts/check-quiet-error-mode.ps1
#
# 1. The lanes that start apps and test binaries call Set-QuietErrorMode
#    (test.ps1, golden-path.ps1, scripts/guard-run.ps1), and test.ps1 starts
#    the test binary with Start-QuietProcess.
# 2. Live: a copy of a small System32 exe whose msvcrt.dll import is renamed
#    to a DLL that does not exist is started hidden, as test.ps1 starts the
#    test binary (Start-QuietProcess -Hidden). This process first drops to the
#    default error mode (node, which runs the gates, has the quiet one and
#    would pass it down), then calls Set-QuietErrorMode. The copy must exit
#    0xC0000135 within 10 s, with no "System Error" box. -Red starts it with
#    Start-Process -WindowStyle Hidden instead (test.ps1's launch before), to
#    show the check catch the box; it closes any box it raised.

param([switch]$Red)
$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot "quiet-error-mode.ps1")
$Failures = New-Object System.Collections.Generic.List[string]

foreach ($rel in "test.ps1", "golden-path.ps1") {
    $text = Get-Content (Join-Path $RepoRoot $rel) -Raw
    if ($text -notmatch '(?m)^\s*\$null\s*=\s*Set-QuietErrorMode\b') { $Failures.Add("$rel does not call Set-QuietErrorMode before it starts anything") }
}
if ((Get-Content (Join-Path $RepoRoot "test.ps1") -Raw) -notmatch 'Start-QuietProcess -FilePath \$ExePath\b') { $Failures.Add("test.ps1 does not start the test binary with Start-QuietProcess") }

Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class MagerieBoxes {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
}
"@
function Get-Boxes([string]$title) {
    $found = New-Object System.Collections.Generic.List[IntPtr]
    [void][MagerieBoxes]::EnumWindows({ param($h, $l)
        $sb = New-Object System.Text.StringBuilder 256
        [void][MagerieBoxes]::GetWindowText($h, $sb, 256)
        if ($sb.ToString() -eq $title -and [MagerieBoxes]::IsWindowVisible($h)) { $found.Add($h) }
        $true }, [IntPtr]::Zero)
    , $found
}

# The test exe: the first small System32 exe that imports msvcrt.dll, with the
# import's name changed in place to one of the same length that nothing ships.
$Work = Join-Path ([System.IO.Path]::GetTempPath()) ("magerie-errmode-check-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $Work | Out-Null
$name = "noimport-check.exe"
$exe = Join-Path $Work $name
$from = $null
$enc = [System.Text.Encoding]::ASCII
foreach ($candidate in "whoami.exe", "where.exe", "find.exe", "sort.exe", "hostname.exe") {
    $p = Join-Path $env:SystemRoot "System32\$candidate"
    if (-not (Test-Path $p)) { continue }
    $bytes = [System.IO.File]::ReadAllBytes($p)
    $text = $enc.GetString($bytes)
    $at = $text.IndexOf("msvcrt.dll", [System.StringComparison]::OrdinalIgnoreCase)
    if ($at -lt 0) { continue }
    $patched = $enc.GetBytes("mgnone.dll")
    while ($at -ge 0) {
        [Array]::Copy($patched, 0, $bytes, $at, $patched.Length)
        $at = $text.IndexOf("msvcrt.dll", $at + 1, [System.StringComparison]::OrdinalIgnoreCase)
    }
    [System.IO.File]::WriteAllBytes($exe, $bytes)
    $from = $candidate
    break
}

$code = $null
if (-not $from) {
    $Failures.Add("no System32 exe importing msvcrt.dll to build the test exe from")
} else {
    [void](Get-ErrorModeApi)::SetErrorMode(0)
    $null = Set-QuietErrorMode
    $proc = if ($Red) { Start-Process -FilePath $exe -WindowStyle Hidden -PassThru } else { Start-QuietProcess -FilePath $exe -Hidden }
    $null = $proc.Handle
    $exited = $proc.WaitForExit(10000)
    $title = "$name - System Error"
    $boxes = Get-Boxes $title
    if ($exited) { $code = $proc.ExitCode } else { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
    foreach ($h in $boxes) { [void][MagerieBoxes]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
    if ($boxes.Count) { $Failures.Add("a launch with a missing DLL put up $($boxes.Count) '$title' box(es) (closed again)") }
    if (-not $exited) { $Failures.Add("a launch with a missing DLL was still running after 10 s (it waits on the box)") }
    elseif ($code -ne -1073741515) { $Failures.Add("a launch with a missing DLL exited $code, not 0xC0000135 (STATUS_DLL_NOT_FOUND)") }
}
Remove-Item $Work -Recurse -Force -ErrorAction SilentlyContinue

if ($Failures.Count) {
    foreach ($f in $Failures) { Write-Host "X $f" -ForegroundColor Red }
    Write-Host "  Fix: dot-source scripts\quiet-error-mode.ps1, call `$null = Set-QuietErrorMode first, and start an app hidden with Start-QuietProcess -Hidden, never Start-Process -WindowStyle." -ForegroundColor Red
    exit 1
}
Write-Host "OK   a launch with a missing DLL fails quietly (exit 0xC0000135 from $from's copy, no box), test.ps1, golden-path.ps1 and guard-run.ps1 set the quiet mode, and test.ps1 starts the test binary with Start-QuietProcess"
exit 0
