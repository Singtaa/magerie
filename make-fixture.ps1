# Magerie Fixture Builder (Windows)
#
# Sibling of make-fixture.sh. Keep flag set aligned. If you add a flag to the
# bash version, add it here too.
#
# Usage:
#   .\make-fixture.ps1 <name> [-Out <path>]
#
# Where <name> matches a key in `js/src/fixtures/index.ts`'s registry
# (and a file at `js/src/fixtures/<name>.ts` exporting a FixtureSpec).
#
# Output:
#   With no -Out, the .mage lands at the spec's default path (usually
#   `fixtures/<name>.mage` relative to the repo root). With -Out, the
#   override wins. The override may be:
#     - a full file path (e.g. C:\Users\foo\Desktop\my-dirt.mage)
#     - a directory (e.g. "C:\Documents\Mage files\"): the script appends
#       `<name>.mage` automatically
#   `~` is expanded to $HOME; the parent directory is created if missing.
#
# See `js/src/fixtures/README.md` for the full subsystem doc.

[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [string]$Name = "",
    [string]$Out = "",
    [Alias("h")]
    [switch]$Help
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BuildDir  = Join-Path $ScriptDir "build"
$JsDir     = Join-Path $ScriptDir "js"

function Show-Help {
    Write-Host "Magerie Fixture Builder (Windows)"
    Write-Host ""
    Write-Host "Usage:"
    Write-Host "  .\make-fixture.ps1 <name> [-Out <path>]"
    Write-Host ""
    Write-Host "  <name>           Fixture key (see list below)"
    Write-Host "  -Out <path>      Override the fixture's default output path."
    Write-Host "                   Accepts a file path or a directory (with or"
    Write-Host "                   without trailing slash); ~ is expanded; the"
    Write-Host "                   parent directory is created if missing."
    Write-Host ""
    Write-Host "Available fixtures:"
    $fxDir = Join-Path $JsDir "src\fixtures"
    if (Test-Path $fxDir) {
        Get-ChildItem $fxDir -Filter "*.ts" |
            Where-Object { $_.Name -notmatch '^(_|runner\.ts$|helpers\.ts$|index\.ts$)' } |
            ForEach-Object { Write-Host ("  - " + [System.IO.Path]::GetFileNameWithoutExtension($_.Name)) }
    }
}

if ($Help -or -not $Name) {
    Show-Help
    exit 0
}

# Resolve -Out: expand ~, treat directory or trailing-slash as a destination
# folder, then ensure the parent exists so createDocument can write into it.
if ($Out) {
    if ($Out.StartsWith("~")) {
        $Out = $Out -replace '^~', $HOME
    }
    $endsWithSlash = ($Out.EndsWith("\") -or $Out.EndsWith("/"))
    if ((Test-Path $Out -PathType Container) -or $endsWithSlash) {
        $Out = ($Out.TrimEnd('\', '/')) + "\$Name.mage"
    }
    $outDir = Split-Path -Parent $Out
    if ($outDir -and -not (Test-Path $outDir)) {
        New-Item -ItemType Directory -Path $outDir -Force | Out-Null
    }
}

Write-Host "Magerie Fixture Builder" -ForegroundColor Blue
Write-Host ("Building fixture: {0}" -f $Name)
Write-Host ""

# js/node_modules in step with js/package-lock.json (npm ci when not).
& node (Join-Path $ScriptDir "scripts\ensure-js-deps.mjs")
if ($LASTEXITCODE -ne 0) { exit 1 }

# Step 1: Build the fixtures bundle for the requested name. The -Out
# override (if any) is baked into the bundle as a compile-time define so
# the runner can prefer it over the spec's default.
Write-Host "> Building JS fixtures bundle..." -ForegroundColor Yellow
Push-Location $JsDir
try {
    # `npm run build:fixture -- args` collapses args weirdly through PS; call
    # build.js directly with the flag the bash version passes via --.
    $buildArgs = @("build.js", "--fixture", $Name)
    if ($Out) { $buildArgs += @("--out", $Out) }
    & node @buildArgs 2>&1 | Where-Object { $_ -and ($_ -notmatch "^>") }
    if ($LASTEXITCODE -ne 0) {
        Write-Host "X Failed to build fixtures bundle" -ForegroundColor Red
        exit 1
    }
} finally {
    Pop-Location
}
Write-Host "OK Fixtures bundle built" -ForegroundColor Green
Write-Host ""

# The gitignored vendor trees (the WebView2 SDK is required at configure).
& (Join-Path $ScriptDir "scripts\ensure-vendor-deps.ps1")

# Step 2: Build the C++ app (incremental, usually a no-op). PowerShell
# threads through $LASTEXITCODE naturally, so the bash "pipefail" hazard
# (a tail consuming the real exit code) doesn't apply, but we still tail
# the last lines to keep the output compact.
Write-Host "> Building C++ app..." -ForegroundColor Yellow
if (-not (Test-Path $BuildDir)) {
    New-Item -ItemType Directory -Path $BuildDir | Out-Null
}
Push-Location $BuildDir
try {
    # Configured every time as a dev build, like test.ps1: without the flag a
    # fresh copy builds the real app's identity.
    & cmake "-DMAGERIE_STEAM_BUILD=OFF" "-DMAGERIE_EDGE_BUILD=0" "-DMAGERIE_DEV_BUILD=ON" "-DMAGERIE_HOT_RELOAD=OFF" .. | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "X CMake configure failed" -ForegroundColor Red
        exit 1
    }
    $BuildJobs = & (Join-Path $PSScriptRoot "scripts\build-jobs.ps1")
    . (Join-Path $PSScriptRoot "scripts\build-guard.ps1")
    Enter-BuildGuard $BuildDir
    $buildLines = & cmake --build . --config Release --parallel $BuildJobs 2>&1
    $buildExit = $LASTEXITCODE
    Exit-BuildGuard $BuildDir
    if ($buildExit -ne 0) {
        Write-Host "X Failed to build C++ app" -ForegroundColor Red
        $buildLines | Select-Object -Last 20 | ForEach-Object { Write-Host $_ }
        exit 1
    }
    Write-Host "OK C++ app built" -ForegroundColor Green
} finally {
    Pop-Location
}
Write-Host ""

# Step 3: Verify fixtures bundle is present.
$FixturesBundle = Join-Path $JsDir "dist\fixtures-bundle.js"
if (-not (Test-Path $FixturesBundle)) {
    Write-Host ("X Fixtures bundle missing at {0}" -f $FixturesBundle) -ForegroundColor Red
    exit 1
}

# Step 4: Run the engine headlessly against the fixtures bundle. The
# bundle's index.ts dispatches on the compile-time __FIXTURE_NAME__ and
# calls magerie.exitApp(...) when done: fail-fast posture, exit code
# propagates from the runner.
$ExePath = Join-Path $BuildDir "Release\Magerie.exe"

# cd back to repo root so the fixture's relative outputPath
# ("fixtures/<name>.mage") lands at <repo>/fixtures/<name>.mage.
Push-Location $ScriptDir
try {
    $fixturesDir = Join-Path $ScriptDir "fixtures"
    if (-not (Test-Path $fixturesDir)) {
        New-Item -ItemType Directory -Path $fixturesDir | Out-Null
    }

    Write-Host "> Running headless engine..." -ForegroundColor Yellow
    Write-Host ""

    $TIMEOUT_SECONDS = 60
    $p = Start-Process -FilePath $ExePath `
            -ArgumentList @("--test=$FixturesBundle", "--headless") `
            -WorkingDirectory $ScriptDir -WindowStyle Hidden -PassThru
    if (-not $p.WaitForExit($TIMEOUT_SECONDS * 1000)) {
        try { $p.Kill() } catch {}
        Write-Host ("X Fixture build timed out after {0}s" -f $TIMEOUT_SECONDS) -ForegroundColor Red
        exit 1
    }

    $exitCode = $p.ExitCode
    Write-Host ""
    if ($exitCode -ne 0) {
        Write-Host ("X Fixture build failed (engine exit code {0})" -f $exitCode) -ForegroundColor Red
        # Surface the engine's log so the user sees why.
        $OutputFile = Join-Path (Split-Path -Parent $ExePath) "magerie_test_output.txt"
        if (Test-Path $OutputFile) {
            Write-Host "--- engine output (last 40 lines) ---"
            Get-Content $OutputFile -Tail 40
        }
        exit $exitCode
    }
    Write-Host "OK Fixture built successfully" -ForegroundColor Green
} finally {
    Pop-Location
}
