# Magerie Dev Runner (Windows)
#
# Sibling of run.sh. Keep flags aligned. If you add a flag to run.sh, add it
# here too.
#
# Usage:
#   .\run.ps1                       Build and run the main app
#   .\run.ps1 my-feature            Build and run an example
#   .\run.ps1 -Prod                 Force the PRODUCTION backend (api.magerie.com)
#   .\run.ps1 -Local                Force the LOCAL backend (localhost:8788)
#   .\run.ps1 -Dev                  Build, watch for changes, and run with live reload
#   .\run.ps1 -Dev my-feature       Same but for an example
#   .\run.ps1 -Port 7897            Override MCP server port (multi-instance)
#   .\run.ps1 -NoBuild              Skip C++ rebuild (use existing binary)
#   .\run.ps1 -Mal                  Open assets/mal/library.mage for editing
#   .\run.ps1 -Steam                Build and run the Steam channel (updater compiled out)

[CmdletBinding()]
param(
    [switch]$Dev,
    # Backend target overrides. Neither set = follow build mode (-Dev is local,
    # otherwise production), matching what every existing command already did.
    [switch]$Local,
    [switch]$Prod,
    [switch]$NoBuild,
    # Steam channel (#555/#612): WHO SHIPS UPDATES. The Steam flavour links
    # NullUpdater, so Velopack is compiled out and the update UI does not
    # render. Pairs with run.sh --steam.
    [switch]$Steam,
    [int]$Port = 0,
    # Keep the UI injection surface so `magerie ui ...` / the ui_* MCP tools
    # can see and click the running app (agent loop). Pairs with run.sh --dev-ui.
    [switch]$DevUI,
    # Open the window without taking the foreground (no focus steal): an agent
    # launching Magerie while a person types elsewhere. Pairs with run.sh --background.
    [switch]$Background,
    [switch]$Mal,
    [Parameter(Position = 0)]
    [string]$Example = ""
)

$ErrorActionPreference = "Stop"

if ($Local -and $Prod) { throw "Pass -Local or -Prod, not both." }

# Build flavour (#612). Resolved up front so every later step - the
# configure, the -NoBuild guard, the summary line - reads one value rather
# than re-deriving it and drifting. Pinned explicitly ON/OFF on every
# configure: leaving it off the command line means "whatever the cache
# holds", and a shared build\ directory holds whatever was configured LAST -
# by this script, by test.ps1, or by hand.
$SteamFlag   = if ($Steam) { "ON" } else { "OFF" }
# Display form, agreed with run.sh/test.sh: the direct build is untagged, the
# Steam channel is named - "Magerie, Steam".
$FlavourName = if ($Steam) { "Magerie, Steam" } else { "Magerie" }
# Splatted into every build.js call, including the live-reload watcher: without
# it the watcher's first rebuild would silently revert the target.
$ApiArgs = @()
if ($Local) { $ApiArgs = @("--api", "local") }
elseif ($Prod) { $ApiArgs = @("--api", "prod") }

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BuildDir  = Join-Path $ScriptDir "build"
$JsDir     = Join-Path $ScriptDir "js"
$ExePath   = Join-Path $BuildDir "Release\Magerie.exe"

# Resolve optional file-to-open (mirrors `run.sh --mal`)
$OpenFile = $null
if ($Mal) {
    $OpenFile = Join-Path $ScriptDir "assets\mal\library.mage"
    if (-not (Test-Path $OpenFile)) {
        Write-Host ("ERROR: file not found: {0}" -f $OpenFile) -ForegroundColor Red
        exit 1
    }
}

# js/node_modules in step with js/package-lock.json (npm ci when not).
& node (Join-Path $ScriptDir "scripts\ensure-js-deps.mjs")
if ($LASTEXITCODE -ne 0) { exit 1 }

# The gitignored vendor trees the build uses, fetched pinned when one is
# missing (#893). A fetch that fails leaves the build to go without it.
if (-not $NoBuild) { & (Join-Path $ScriptDir "scripts\ensure-vendor-deps.ps1") -Steam:$Steam }

# Build C++
if ($NoBuild -and (Test-Path $ExePath)) {
    # -NoBuild skips the build entirely, so it cannot switch flavour - it runs
    # whatever binary is already sitting there. Refuse rather than launch the
    # wrong flavour under the requested name, which is the exact silent failure
    # this script otherwise avoids by reconfiguring every time. The binary
    # itself says which it is (scripts\built-flavour.ps1): nothing is inferred
    # from a directory name or the cache.
    . (Join-Path $ScriptDir "scripts\built-flavour.ps1")
    $existingName = Get-BuiltFlavour $ExePath
    if ($existingName -ne $FlavourName) {
        Write-Host ("ERROR: -NoBuild cannot switch flavour. The existing binary is '{0}', you asked for '{1}'." -f $existingName, $FlavourName) -ForegroundColor Red
        Write-Host "       Drop -NoBuild to rebuild in the requested flavour." -ForegroundColor Yellow
        exit 1
    }
    # Nor may it be older than src\ (scripts\source-stamp.mjs).
    & node (Join-Path $ScriptDir "scripts\source-stamp.mjs") --check $ExePath --how "-NoBuild"
    if ($LASTEXITCODE -ne 0) { exit 1 }
    Write-Host ("Skipping C++ build (-NoBuild) - existing binary is {0}" -f $FlavourName) -ForegroundColor Blue
} else {
    Write-Host ("Building C++ app ({0})..." -f $FlavourName) -ForegroundColor Yellow
    if (-not (Test-Path $BuildDir)) {
        New-Item -ItemType Directory -Path $BuildDir | Out-Null
    }
    Push-Location $BuildDir
    try {
        # Configure EVERY time with the flavour pinned, not just when the cache
        # is missing; a reconfigure is a few seconds. Before the channel was
        # pinned (#612), any `cmake -DMAGERIE_STEAM_BUILD=ON` in this directory
        # made every later plain run a Steam build with nothing on screen to
        # say so - the only symptom is Check for Updates missing from the kebab.
        # The dev build pinned ON too (item 20): only a dev build honours --dev-ui, and a release lane's OFF must not stick in this cache.
        # Hot reload only for -Dev (MAGERIE_HOT_RELOAD in CMakeLists.txt): run.ps1 builds Release, which never reloaded.
        $HotReload = if ($Dev) { "ON" } else { "OFF" }
        & cmake "-DMAGERIE_STEAM_BUILD=$SteamFlag" "-DMAGERIE_EDGE_BUILD=0" "-DMAGERIE_DEV_BUILD=ON" "-DMAGERIE_HOT_RELOAD=$HotReload" .. | Out-Null
        if ($LASTEXITCODE -ne 0) {
            Write-Host "ERROR: CMake configure failed" -ForegroundColor Red
            exit 1
        }
        # Tee the full build output to a log so failures stay diagnosable.
        # Piping straight to `Select-Object -Last 5` would drop the actual
        # compiler/linker errors (they appear mid-build, not in the tail) and
        # leave only the trailing dependency-link lines + harmless warnings.
        $BuildLog = Join-Path $BuildDir "build-cpp.log"
        # Bounded project-level parallelism (MSBuild /m); /MP inside the
        # Magerie project comes from CMakeLists.txt. scripts/build-jobs.ps1.
        $BuildJobs = & (Join-Path $PSScriptRoot "scripts\build-jobs.ps1")
        . (Join-Path $PSScriptRoot "scripts\build-guard.ps1")
        Enter-BuildGuard $BuildDir
        & cmake --build . --config Release --parallel $BuildJobs 2>&1 | Tee-Object -FilePath $BuildLog | Select-Object -Last 5
        $buildExit = $LASTEXITCODE
        Exit-BuildGuard $BuildDir
        if ($buildExit -ne 0) {
            Write-Host "ERROR: Failed to build C++ app" -ForegroundColor Red
            # The real diagnostics (MSVC, linker, MSBuild, rc, cargo / rustc).
            . (Join-Path $PSScriptRoot "scripts\build-errors.ps1")
            Show-BuildErrors $BuildLog
            exit 1
        }
    } finally {
        Pop-Location
    }
}

# Build JS (production or watch)
$WatchProcess = $null
$ReadyFile = $null

if ($Example) {
    Write-Host ("Building example: {0}" -f $Example)
    Push-Location $JsDir
    try {
        if ($Dev) {
            # node build.js handles --dev as an initial build + watch start.
            # We still want a clean initial build before launching the app, so
            # invoke once with --dev, then separately start a --watch.
            & node build.js --dev --example $Example @ApiArgs
            if ($LASTEXITCODE -ne 0) { Write-Host "ERROR: JS dev build failed" -ForegroundColor Red; exit 1 }
        } else {
            & node build.js --example $Example @ApiArgs
            if ($LASTEXITCODE -ne 0) { Write-Host "ERROR: JS example build failed" -ForegroundColor Red; exit 1 }
        }
    } finally {
        Pop-Location
    }
} else {
    Write-Host "Building main app"
    Push-Location $JsDir
    try {
        if ($Dev) {
            & node build.js --dev @ApiArgs
            if ($LASTEXITCODE -ne 0) { Write-Host "ERROR: JS dev build failed" -ForegroundColor Red; exit 1 }
        } else {
            & node build.js @ApiArgs
            if ($LASTEXITCODE -ne 0) { Write-Host "ERROR: JS build failed" -ForegroundColor Red; exit 1 }
        }
    } finally {
        Pop-Location
    }
}

# Copy bundle next to the exe (mirrors run.sh `cp ... build/Magerie.app/...`).
$DistBundle = Join-Path $JsDir "dist\bundle.js"
$ResourcesDir = Join-Path (Split-Path -Parent $ExePath) "Resources"
if (Test-Path $DistBundle) {
    if (-not (Test-Path $ResourcesDir)) { New-Item -ItemType Directory -Path $ResourcesDir | Out-Null }
    Copy-Item $DistBundle (Join-Path $ResourcesDir "bundle.js") -Force
} else {
    Write-Host ("WARN: bundle not found at {0}" -f $DistBundle) -ForegroundColor Yellow
}

# Optionally start esbuild watch in background for live reload.
if ($Dev) {
    Write-Host "Starting file watcher (live reload enabled)..." -ForegroundColor Cyan
    # The watch's first build rewrites the bundle, and an app already up reloads on it before the document it opens
    # (-Mal, -OpenFile) is open: build.js writes $ReadyFile once that build is on disk, and the launch waits for it.
    $ReadyFile = Join-Path ([System.IO.Path]::GetTempPath()) ("magerie-watch-ready-{0}" -f [guid]::NewGuid().ToString("N"))
    Push-Location $JsDir
    try {
        # Start-Process joins ArgumentList unquoted: the path is quoted, as `&` does.
        $watchArgs = @("build.js", "--watch", "--ready", ('"{0}"' -f $ReadyFile)) + $ApiArgs
        if ($Example) { $watchArgs += @("--example", $Example) }
        # Start-Process returns a Process object; capture so the trap can kill it.
        $WatchProcess = Start-Process -FilePath "node" -ArgumentList $watchArgs `
            -WorkingDirectory $JsDir -PassThru -NoNewWindow
    } finally {
        Pop-Location
    }
}

# Ensure the watcher is killed when the app exits: register both Ctrl+C and
# normal-exit paths via try/finally.
function Stop-Watcher {
    if ($WatchProcess -and -not $WatchProcess.HasExited) {
        try {
            $WatchProcess.Kill()
            $WatchProcess.WaitForExit(3000) | Out-Null
        } catch { }
    }
    if ($ReadyFile) { Remove-Item -LiteralPath $ReadyFile -ErrorAction SilentlyContinue }
}

try {
    if ($WatchProcess) {
        # The app starts after the watch's first build: up to 60 s, less if the watcher exits.
        $readyBy = (Get-Date).AddSeconds(60)
        while (-not (Test-Path -LiteralPath $ReadyFile) -and -not $WatchProcess.HasExited -and (Get-Date) -lt $readyBy) {
            Start-Sleep -Milliseconds 100
        }
        if (-not (Test-Path -LiteralPath $ReadyFile)) {
            Write-Host "WARN: the watcher's first build is not on disk; the app may reload once as it starts" -ForegroundColor Yellow
        }
    }

    # Launch the app
    $envBlock = @{}
    # The app's output comes to this terminal; any other launch writes it to
    # the session log instead (#1079, WinMain.cpp).
    $envBlock["MAGERIE_STDERR_TO_CONSOLE"] = "1"
    if ($Port -gt 0) { $envBlock["MAGERIE_MCP_PORT"] = "$Port" }
    if ($Background) { $envBlock["MAGERIE_BACKGROUND"] = "1" }
    if ($DevUI) { $envBlock["MAGERIE_DEV_UI"] = "1"; Write-Host "UI injection surface ON (-DevUI): magerie ui tree / click / type ... work against this run" -ForegroundColor Yellow }

    foreach ($k in $envBlock.Keys) {
        [System.Environment]::SetEnvironmentVariable($k, $envBlock[$k], "Process")
    }

    $argsList = @()
    if ($OpenFile) { $argsList += $OpenFile }

    # Name the flavour at launch: the direct and Steam builds ship the same
    # exe filename, so without this the console gives no clue which one is
    # about to appear.
    Write-Host ("Launching {0}" -f $FlavourName) -ForegroundColor Green

    if ($Dev) {
        # Magerie.exe is a GUI program, so `&` returns as soon as it starts,
        # and the finally below stopped the watcher at launch: -Dev never
        # reloaded. Wait for the app, as run.sh does,
        # so the watcher lives as long as it. The console stays shared, so the
        # app's output still lands here (WinMain's AttachConsole); a pipe such
        # as `| Out-Null` would make PowerShell wait but swallow it.
        $startArgs = @{
            FilePath         = $ExePath
            WorkingDirectory = (Get-Location).ProviderPath
            NoNewWindow      = $true
            PassThru         = $true
        }
        # Start-Process joins ArgumentList unquoted: quote each one, as `&` does.
        if ($argsList.Count -gt 0) { $startArgs.ArgumentList = @($argsList | ForEach-Object { '"{0}"' -f $_ }) }
        $app = Start-Process @startArgs
        # Windows PowerShell 5.1 reports a null ExitCode for a -PassThru
        # process whose handle was never read (test.ps1 does the same).
        $null = $app.Handle
        # Short slices: PowerShell acts on a Ctrl-C only between statements.
        while (-not $app.WaitForExit(250)) { }
        $exit = $app.ExitCode
    } else {
        if ($argsList.Count -gt 0) {
            & $ExePath @argsList
        } else {
            & $ExePath
        }
        $exit = $LASTEXITCODE
    }
} finally {
    Stop-Watcher
}

exit $exit
