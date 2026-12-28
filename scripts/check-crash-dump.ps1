# The test-mode crash dump (#1163). Run by test.ps1 on every full run
# (scripts/run-gates.mjs, Windows only); standalone, after a build:
#   pwsh -NoProfile -File scripts/check-crash-dump.ps1 [-Exe build\Release\Magerie.exe]
#
# The built binary is started twice in test mode with
# MAGERIE_CRASH_AT_START_FOR_TESTS=1, so it crashes right after its crash
# tracer is installed (src/platform/windows/WindowsTestLog.cpp):
#   1. with MAGERIE_CRASH_DUMP_DIR set to a fresh folder: the process must exit
#      0xC0000005, its log must hold the __MAGERIE_CRASH__ block and a
#      "crash-dump: <path>" line, and that path must be a minidump (MDMP) in the
#      folder;
#   2. with it unset: the same crash and block, no "crash-dump:" line, and no
#      file in the folder.
# Both stacks must name OpenTestLog, the crashing function: symbols resolve.
# Why: crash dumps on the gate box came from a ProcDump attach, which froze each
# test process about 11 s and failed the timing test running then. The process
# now writes its own dump, only when the variable asks for one.

param([string]$Exe = "")
$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot "quiet-error-mode.ps1")
if (-not $Exe) { $Exe = Join-Path $RepoRoot "build\Release\Magerie.exe" }
$Failures = New-Object System.Collections.Generic.List[string]

if (-not (Test-Path $Exe)) {
    Write-Host "X no binary at $Exe" -ForegroundColor Red
    Write-Host "  Fix: build first (.\test.ps1 builds before its gates), or pass -Exe." -ForegroundColor Red
    exit 1
}

$Work = Join-Path ([System.IO.Path]::GetTempPath()) ("magerie-crashdump-check-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$Dumps = Join-Path $Work "dumps"
New-Item -ItemType Directory -Path $Dumps | Out-Null
$null = Set-QuietErrorMode

function Invoke-Crash([string]$label, [bool]$withDir) {
    $log = Join-Path $Work "$label.log"
    $env:MAGERIE_CRASH_AT_START_FOR_TESTS = "1"
    if ($withDir) { $env:MAGERIE_CRASH_DUMP_DIR = $Dumps } else { Remove-Item Env:MAGERIE_CRASH_DUMP_DIR -ErrorAction SilentlyContinue }
    try {
        $proc = Start-QuietProcess -FilePath $Exe -ArgumentList @("--test", "--test-log=$log") -Hidden
        $null = $proc.Handle
        $exited = $proc.WaitForExit(60000)
        if (-not $exited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
    } finally {
        Remove-Item Env:MAGERIE_CRASH_AT_START_FOR_TESTS -ErrorAction SilentlyContinue
        Remove-Item Env:MAGERIE_CRASH_DUMP_DIR -ErrorAction SilentlyContinue
    }
    $text = if (Test-Path $log) { Get-Content $log -Raw } else { "" }
    [pscustomobject]@{ Exited = $exited; Code = $(if ($exited) { $proc.ExitCode } else { $null }); Log = $text }
}

function Test-Crashed($r, [string]$label) {
    if (-not $r.Exited) { $Failures.Add("$label`: the test process was still running after 60 s (ended)"); return $false }
    if ($r.Code -ne -1073741819) { $Failures.Add("$label`: the test process exited $($r.Code), not 0xC0000005 (the crash on purpose did not happen)"); return $false }
    if ($r.Log -notmatch '__MAGERIE_CRASH__' -or $r.Log -notmatch '__MAGERIE_CRASH_END__') { $Failures.Add("$label`: the log has no __MAGERIE_CRASH__ ... END block"); return $false }
    # The stack names the function that crashed: the PDB beside the exe was
    # found, though the exe names it by file name only (/PDBALTPATH).
    if ($r.Log -notmatch '(?m)^  #\d\d 0x[0-9A-F]+ (\w+::)*OpenTestLog\+') { $Failures.Add("$label`: the crash stack names no OpenTestLog frame, so the tracer found no symbols (Magerie.pdb beside the exe, SymInitializeW's search path)"); return $false }
    return $true
}

# 1. Asked: a dump.
$a = Invoke-Crash "with-dir" $true
$dumpFiles = @(Get-ChildItem $Dumps -Filter *.dmp -ErrorAction SilentlyContinue)
$dumpSize = 0
if (Test-Crashed $a "MAGERIE_CRASH_DUMP_DIR set") {
    $m = [regex]::Match($a.Log, '(?m)^crash-dump: (.+?)\r?$')
    if (-not $m.Success) { $Failures.Add("MAGERIE_CRASH_DUMP_DIR set: the log has no 'crash-dump:' line") }
    elseif ($m.Groups[1].Value -notlike "$Dumps\Magerie-*.dmp") { $Failures.Add("MAGERIE_CRASH_DUMP_DIR set: the log says '$($m.Groups[0].Value)', not a dump in the folder") }
    if ($dumpFiles.Count -ne 1) { $Failures.Add("MAGERIE_CRASH_DUMP_DIR set: $($dumpFiles.Count) .dmp file(s) in the folder, not 1") }
    else {
        $dumpSize = $dumpFiles[0].Length
        $head = [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($dumpFiles[0].FullName)[0..3])
        if ($head -ne "MDMP") { $Failures.Add("MAGERIE_CRASH_DUMP_DIR set: $($dumpFiles[0].Name) is not a minidump (starts '$head')") }
    }
}
Get-ChildItem $Dumps -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

# 2. Not asked: no dump.
$b = Invoke-Crash "without-dir" $false
if (Test-Crashed $b "MAGERIE_CRASH_DUMP_DIR unset") {
    if ($b.Log -match '(?m)^crash-dump:') { $Failures.Add("MAGERIE_CRASH_DUMP_DIR unset: the log has a 'crash-dump:' line") }
    $left = @(Get-ChildItem $Dumps -ErrorAction SilentlyContinue)
    if ($left.Count) { $Failures.Add("MAGERIE_CRASH_DUMP_DIR unset: $($left.Count) file(s) in the folder") }
}
Remove-Item $Work -Recurse -Force -ErrorAction SilentlyContinue

if ($Failures.Count) {
    foreach ($f in $Failures) { Write-Host "X $f" -ForegroundColor Red }
    Write-Host "  Fix: the crash tracer in src/platform/windows/WindowsTestLog.cpp writes a minidump into MAGERIE_CRASH_DUMP_DIR when it is set (WriteCrashDump), and only then." -ForegroundColor Red
    exit 1
}
Write-Host ("OK   a test-mode crash writes a minidump only when MAGERIE_CRASH_DUMP_DIR asks ({0:N1} MB), and the crash block, symbols named, either way" -f ($dumpSize / 1MB))
exit 0
