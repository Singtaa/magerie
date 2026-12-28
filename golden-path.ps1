# Golden path: build the app, then drive the REAL built app the way a person
# does (drop files, edit layers, undo/redo, Save As, File > Save, quit, Don't
# Save, reopen) and check the result. Run before every merge to main and
# before any build handed out to try, next to .\test.ps1. A few minutes.
#
#   .\golden-path.ps1            build (incremental) + run
#   .\golden-path.ps1 -NoBuild   run against the current build\Release\Magerie.exe
#   .\golden-path.ps1 -Keep      keep the scratch world (logs, the saved .mage); a failed
#                                run keeps its logs anyway, in build\golden-failures\
#   .\golden-path.ps1 -Crash  kill the app mid-segment and mid-autosave, Restore, check the timelapse (#766)
#   .\golden-path.ps1 -Crash -CrashRepeatB 20  step A, then step B (killed mid-autosave) 20 times
#   .\golden-path.ps1 -StaleFrames  every launch checks idle frames against the scene (#760)
#   .\golden-path.ps1 -RetainCheck  every frame the board's kept picture stands in is compared with a full redraw (#1116)
#   .\golden-path.ps1 -Window visible  show the run's windows (debugging); default cloak, or offscreen
#
# Windows twin of ./golden-path.sh; both run scripts/golden-path.mjs. It
# launches its own instance in the background (no focus change) with an
# isolated %USERPROFILE% and %TEMP%, so your settings, recents and sessions
# are never touched. Every launch's window and dialogs are cloaked, so the
# person at the PC sees none of them (-Window; the "windows:" check).
#
# [CmdletBinding()] makes an unknown switch an error. Without it a stale flag
# (the removed -Draft, #855) landed in $args and ran an ordinary golden.
[CmdletBinding()]
param(
    [switch]$NoBuild,
    [switch]$Keep,
    [switch]$StaleFrames,
    [switch]$RetainCheck,
    [switch]$Crash,
    [int]$CrashRepeatB = 0,
    [ValidateSet("cloak", "offscreen", "visible")][string]$Window = ""
)

$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
# A missing DLL fails the launch quietly, never a "System Error" box on the
# person's desktop (node sets this mode itself; the build and helpers do not).
. (Join-Path $Root "scripts\quiet-error-mode.ps1")
$null = Set-QuietErrorMode
$BuildDir = Join-Path $Root "build"

# The verdict as data (scripts\run-verdict.mjs): golden-path.mjs writes it,
# and a stop before the run writes the stage it stopped in.
$Verdict = Join-Path $BuildDir "golden-verdict.json"
Remove-Item $Verdict -Force -ErrorAction SilentlyContinue
function Stop-BeforeRun([int]$Code, [string]$Stage) {
    & node (Join-Path $Root "scripts\run-verdict.mjs") golden --out $Verdict --reason $Stage "message=golden-path.ps1 stopped (exit $Code) before the run"
    if ($LASTEXITCODE -eq 0) { Write-Host "verdict: build/golden-verdict.json" }
    exit $Code
}

$passArgs = @()
if ($Keep) { $passArgs += "--keep" }
if ($StaleFrames) { $passArgs += "--stale-frames" }
if ($RetainCheck) { $passArgs += "--retain-check" }
if ($Crash) { $passArgs += "--crash" }
if ($CrashRepeatB -gt 0) { $passArgs += @("--crash-repeat-b", "$CrashRepeatB") }
if ($Window) { $passArgs += @("--window", $Window) }
# golden-path.mjs owns the flag list: ask it first, as golden-path.sh does, so
# a flag it no longer takes is refused before anything builds.
& node (Join-Path $Root "scripts\golden-path.mjs") --check-args @passArgs
if ($LASTEXITCODE -ne 0) { Stop-BeforeRun 2 "arguments" }

if (-not $NoBuild) {
    # js/node_modules in step with js/package-lock.json (npm ci when not).
    & node (Join-Path $Root "scripts\ensure-js-deps.mjs")
    if ($LASTEXITCODE -ne 0) { Stop-BeforeRun 1 "js/node_modules" }
    # The gitignored vendor trees the build uses, fetched pinned when one is
    # missing (#893); the golden builds the direct channel, so vpkc too.
    & (Join-Path $Root "scripts\ensure-vendor-deps.ps1")
    if (-not (Test-Path $BuildDir)) { New-Item -ItemType Directory -Path $BuildDir | Out-Null }
    Push-Location $BuildDir
    try {
        # Same pins as .\run.ps1, pinned every run as the build dir caches
        # them: the direct channel, a dev build (only a dev build honours the
        # --dev-ui surface this drives).
        & cmake "-DMAGERIE_STEAM_BUILD=OFF" "-DMAGERIE_EDGE_BUILD=0" "-DMAGERIE_DEV_BUILD=ON" .. | Out-Null
        if ($LASTEXITCODE -ne 0) { Write-Host "golden-path: CMake configure failed" -ForegroundColor Red; Stop-BeforeRun 1 "C++ build" }
        $BuildLog = Join-Path $BuildDir "build-cpp.log"
        # Bounded project-level parallelism (MSBuild /m); /MP inside the
        # Magerie project comes from CMakeLists.txt. scripts/build-jobs.ps1.
        $BuildJobs = & (Join-Path $Root "scripts\build-jobs.ps1")
        . (Join-Path $Root "scripts\build-guard.ps1")
        Enter-BuildGuard $BuildDir
        & cmake --build . --config Release --parallel $BuildJobs 2>&1 | Tee-Object -FilePath $BuildLog | Select-Object -Last 3
        $buildExit = $LASTEXITCODE
        Exit-BuildGuard $BuildDir
        if ($buildExit -ne 0) {
            . (Join-Path $Root "scripts\build-errors.ps1")
            Show-BuildErrors $BuildLog 20
            Write-Host "golden-path: C++ build failed (full log: $BuildLog)" -ForegroundColor Red
            Stop-BeforeRun 1 "C++ build"
        }
    } finally {
        Pop-Location
    }
    # The app ships the JS bundle cmake built from js/src (#1434): the golden
    # drives exactly what a bare build ships, bundle.bin included.
} else {
    # -NoBuild drives whatever binary is in build\: refuse one built from
    # other native sources than src\ holds now (scripts\source-stamp.mjs).
    & node (Join-Path $Root "scripts\source-stamp.mjs") --check (Join-Path $BuildDir "Release\Magerie.exe") --how -NoBuild
    if ($LASTEXITCODE -ne 0) { Stop-BeforeRun 1 "source stamp" }
}

$nodeArgs = @((Join-Path $Root "scripts\golden-path.mjs")) + $passArgs
# Light the display and hold it on for the run (scripts\display-hold.ps1): a
# sleeping display draws nothing, and the window checks fail on it. Released when the
# run ends (the finally covers Ctrl+C too). Twin of golden-path.sh's caffeinate.
. (Join-Path $Root "scripts\display-hold-start.ps1")
$hold = Start-DisplayHold $Root $PID 60
try {
    & node @nodeArgs
    $code = $LASTEXITCODE
} finally {
    if (-not $hold.HasExited) { $hold.Kill() }
}
exit $code
