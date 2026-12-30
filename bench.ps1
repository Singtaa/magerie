# Magerie Benchmark Runner (Windows)
#
# Sibling of bench.sh. Keep flags aligned. If you add a flag to bench.sh, add
# it here too.
#
# Usage: .\bench.ps1 [options]
#
# Options:
#   -Build, -b            Force rebuild of C++ app
#   -Filter "pattern"     Only run benchmarks matching pattern
#   -SaveBaseline         Run benchmarks and save results as baseline
#   -Compare              Run benchmarks and compare against saved baseline
#                         (exit 1 when a row moves past its own threshold)
#   -Runs N               Launch the bench N times; a row's time is its median
#                         across them (default 5 with -SaveBaseline, 3 with
#                         -Compare, else 1)
#   -Help, -h             Show this help message

[CmdletBinding()]
param(
    [Alias("b")]
    [switch]$Build,
    [string]$Filter = "",
    [switch]$SaveBaseline,
    [switch]$Compare,
    [int]$Runs = 0,
    [Alias("h")]
    [switch]$Help
)

$ErrorActionPreference = "Stop"

$ScriptDir    = Split-Path -Parent $MyInvocation.MyCommand.Path
$BuildDir     = Join-Path $ScriptDir "build"
$JsDir        = Join-Path $ScriptDir "js"
$BaselineFile = Join-Path $ScriptDir ".bench-baseline.json"

if ($Help) {
    Write-Host "Magerie Benchmark Runner (Windows)"
    Write-Host ""
    Write-Host "Usage: .\bench.ps1 [options]"
    Write-Host ""
    Write-Host "Options:"
    Write-Host "  -Build, -b            Force rebuild of C++ app"
    Write-Host "  -Filter `"pattern`"     Only run benchmarks matching pattern"
    Write-Host "  -SaveBaseline         Run benchmarks and save results as baseline"
    Write-Host "  -Compare              Run benchmarks and compare against saved baseline"
    Write-Host "                        (exit 1 when a row moves past its own threshold)"
    Write-Host "  -Runs N               Launch the bench N times; a row's time is its median across"
    Write-Host "                        them, and a baseline's spread sets each row's threshold"
    Write-Host "                        (default 5 with -SaveBaseline, 3 with -Compare, else 1)"
    Write-Host "  -Help, -h             Show this help message"
    exit 0
}

Write-Host "Magerie Benchmark Runner" -ForegroundColor Blue
Write-Host ""

# js/node_modules in step with js/package-lock.json (npm ci when not).
& node (Join-Path $ScriptDir "scripts\ensure-js-deps.mjs")
if ($LASTEXITCODE -ne 0) { exit 1 }

# Step 1: Build JS benchmark bundle
Write-Host "> Building JS benchmark bundle..." -ForegroundColor Yellow
Push-Location $JsDir
try {
    if ($Filter) {
        # `npm run` swallows args after --; invoke node directly to forward
        # them cleanly.
        & node build.js --bench --filter $Filter 2>&1 | Where-Object { $_ -and ($_ -notmatch "^>") }
    } else {
        & npm run build:bench 2>&1 | Where-Object { $_ -and ($_ -notmatch "^>") }
    }
    if ($LASTEXITCODE -ne 0) {
        Write-Host "X Failed to build JS benchmark bundle" -ForegroundColor Red
        exit 1
    }
} finally {
    Pop-Location
}
Write-Host "OK JS benchmark bundle built" -ForegroundColor Green
Write-Host ""

# The gitignored vendor trees (the WebView2 SDK is required at configure).
& (Join-Path $ScriptDir "scripts\ensure-vendor-deps.ps1")

# Step 2: Build C++ app if needed
$ExePath = Join-Path $BuildDir "Release\Magerie.exe"

if (-not (Test-Path $ExePath) -or $Build) {
    Write-Host "> Building C++ app..." -ForegroundColor Yellow
    if (-not (Test-Path $BuildDir)) {
        New-Item -ItemType Directory -Path $BuildDir | Out-Null
    }
    Push-Location $BuildDir
    try {
        # A dev build every time, as test.ps1 configures it.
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
} else {
    Write-Host "> C++ app exists, skipping build (use -Build to force)" -ForegroundColor Cyan
    Write-Host ""
}

# Step 3: Swap bench bundle into test-bundle.js location.
# WinMain.cpp loads `Resources\test-bundle.js` when started with --test, so
# swap there (the macOS sibling instead swaps `js/dist/test-bundle.js`,
# which the ScriptLoader's debug-relative path resolves to).
Write-Host "> Installing benchmark bundle..." -ForegroundColor Yellow
# Match bench.sh: swap js/dist/test-bundle.js, not the Resources/test-bundle.js
# next to the .exe. ScriptLoader in debug mode (--test) resolves the bundle
# relative to the source tree (`../../js/dist/test-bundle.js`), so the
# Resources copy is never loaded in test runs. Swapping the wrong file makes
# the runner silently execute the real test suite instead of the benches.
$DistDir        = Join-Path $JsDir "dist"
$BenchSrc       = Join-Path $DistDir "bench-bundle.js"
$TestBundleDst  = Join-Path $DistDir "test-bundle.js"
$BackupFile     = ""

if (-not (Test-Path $BenchSrc)) {
    Write-Host ("X Benchmark bundle not found: {0}" -f $BenchSrc) -ForegroundColor Red
    exit 1
}

if (Test-Path $TestBundleDst) {
    $BackupFile = "$TestBundleDst.bak"
    Copy-Item $TestBundleDst $BackupFile -Force
}
Copy-Item $BenchSrc $TestBundleDst -Force
Write-Host "OK Benchmark bundle installed" -ForegroundColor Green
Write-Host ""

# Restore the previous test-bundle.js on exit (success or failure). Mirrors
# the bash trap.
try {
    # Step 4: Run benchmarks
    Write-Host "> Running benchmarks..." -ForegroundColor Yellow
    Write-Host ""

    $ExeDir     = Split-Path -Parent $ExePath
    $OutputFile = Join-Path $ExeDir "magerie_test_output.txt"

    # One line of results per run (#651): a baseline's spread across them sets
    # each row's threshold, and a row's time is its median across them. A
    # compare takes three: one cold launch must not decide (bench.sh).
    if ($Runs -le 0) { $Runs = if ($SaveBaseline) { 5 } elseif ($Compare) { 3 } else { 1 } }
    $allResults = @()
    for ($run = 1; $run -le $Runs; $run++) {
        if ($Runs -gt 1) { Write-Host ("Run {0} of {1}" -f $run, $Runs) }

        # The app makes its log anew at its start; the last launch's must not be
        # read as this one's, by the watch or below.
        Remove-Item $OutputFile -ErrorAction SilentlyContinue
        $p = Start-Process -FilePath $ExePath -ArgumentList "--test" `
                -WorkingDirectory $ExeDir -WindowStyle Hidden -PassThru
        # Each row's own cap, from its saved wall time, in place of one fixed cap
        # on the launch (scripts\bench-watch.mjs, #1303). It ends when the app does.
        & node (Join-Path $ScriptDir "scripts\bench-watch.mjs") --pid $p.Id --log $OutputFile --baseline $BaselineFile
        $watchExit = $LASTEXITCODE
        if ($watchExit -ne 0) {
            try { $p.Kill() } catch {}
            Write-Host ("X Benchmarks stopped: a row ran past its cap (above), or the watch failed (exit {0})" -f $watchExit) -ForegroundColor Red
            if (Test-Path $OutputFile) { Get-Content $OutputFile -Tail 20 | ForEach-Object { Write-Host $_ } }
            exit 1
        }
        $p.WaitForExit()

        if (-not (Test-Path $OutputFile)) {
            Write-Host ("X Output file not found: {0}" -f $OutputFile) -ForegroundColor Red
            exit 1
        }

        $output = Get-Content $OutputFile -Raw
        if (-not $output) { $output = "" }

        # Show the formatted table output (between markers).
        $inTable = $false
        foreach ($line in $output -split "`n") {
            if ($line -match "Magerie Benchmark Results") { $inTable = $true }
            if ($line -match "__BENCH_RESULTS_JSON__")    { $inTable = $false; continue }
            if ($inTable) { Write-Host $line }
        }

        # Surface info lines.
        $output -split "`n" | Where-Object { $_ -match "^\s+\[info\]" } | ForEach-Object { Write-Host $_ }
        # The run's window and timer at its end (#1292, js/tests/bench/README.md).
        $output -split "`n" | Where-Object { $_ -match "\[test-window\] at the end:" } | ForEach-Object { Write-Host ("  " + $_.Trim()) }

        # Extract JSON from the line immediately after the marker.
        $resultsJson = ""
        $lines = $output -split "`n"
        for ($i = 0; $i -lt $lines.Length; $i++) {
            if ($lines[$i] -match "__BENCH_RESULTS_JSON__" -and ($i + 1) -lt $lines.Length) {
                $resultsJson = $lines[$i + 1].Trim()
                break
            }
        }
        if ($resultsJson) { $allResults += $resultsJson }
    }
    $resultsJson = $allResults -join "`n"

    # Step 5: Handle -SaveBaseline (scripts/bench-baseline.mjs stamps the commit)
    $baselineScript = Join-Path $ScriptDir "scripts\bench-baseline.mjs"
    $env:BENCH_FILTER = $Filter
    if ($SaveBaseline) {
        Write-Host ""
        $resultsJson | & node $baselineScript save $BaselineFile
        if ($LASTEXITCODE -ne 0) { exit 1 }
    }

    # Step 6: Handle -Compare: where the baseline is from first (#651), then
    # the rows; exits 1 when a row moves past its own threshold, as bench.sh does
    $exitCode = 0
    # Budgets first, on every run: a row over its ceiling fails (scripts/bench-budget.mjs).
    $resultsJson | & node (Join-Path $ScriptDir "scripts\bench-budget.mjs")
    if ($LASTEXITCODE -ne 0) { $exitCode = 1 }
    if ($Compare) {
        Write-Host ""
        $resultsJson | & node $baselineScript compare $BaselineFile
        if ($LASTEXITCODE -ne 0) { $exitCode = 1 }

        if ($exitCode -eq 1) {
            Write-Host ""
            Write-Host "Regressions detected, or no baseline or results to compare." -ForegroundColor Red
        } else {
            Write-Host ""
            Write-Host "No regressions." -ForegroundColor Green
        }
    }

    Write-Host ""
    Write-Host "Done." -ForegroundColor Green
    exit $exitCode
} finally {
    # Restore previous test-bundle (or delete the swap if we created it).
    if ($BackupFile -and (Test-Path $BackupFile)) {
        Move-Item $BackupFile $TestBundleDst -Force
    } elseif (-not $BackupFile -and (Test-Path $TestBundleDst)) {
        Remove-Item $TestBundleDst -ErrorAction SilentlyContinue
    }
}
