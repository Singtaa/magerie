# Keeps a dev build from trusting objects a cut-off build left behind (#963).
# MSBuild's dependency logs (the *.tlog directories under build\) record the
# headers each object was compiled against. A build stopped part way can leave
# an entry short, and every later incremental build then keeps that object
# when one of its headers changes, links it without an error, and the app runs
# with two layouts of one class. A marker in build\ says a build is under way:
# found at the start of the next build, it means the last one never returned,
# so the logs are cleared and this build recompiles everything once.
#
# The marker is cleared on the line after the build returns, never in a
# finally: Ctrl+C runs finally blocks, and a build cut that way must leave the
# marker for the next one.
#
# Usage (every Windows build: the dev scripts and both release lanes):
#   . (Join-Path $Root "scripts\build-guard.ps1")
#   Enter-BuildGuard $BuildDir
#   & cmake --build . --config Release ...
#   Exit-BuildGuard $BuildDir

function Enter-BuildGuard {
    param([Parameter(Mandatory)][string]$BuildDir)
    $marker = Join-Path $BuildDir ".build-in-progress"
    if (Test-Path $marker) {
        $cut = (Get-Content $marker -Raw -ErrorAction SilentlyContinue)
        $logs = @(Get-ChildItem -Path $BuildDir -Recurse -Directory -Filter "*.tlog" -ErrorAction SilentlyContinue)
        $logs | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
        Write-Host ("> The last build here never finished ({0}): {1} dependency log(s) cleared, so this build recompiles everything once (#963)" -f "$cut".Trim(), $logs.Count) -ForegroundColor Yellow
    }
    Set-Content -Path $marker -Value ("started by pid {0} at {1:yyyy-MM-dd HH:mm:ss}" -f $PID, (Get-Date))
}

function Exit-BuildGuard {
    param([Parameter(Mandatory)][string]$BuildDir)
    Remove-Item (Join-Path $BuildDir ".build-in-progress") -ErrorAction SilentlyContinue
}
