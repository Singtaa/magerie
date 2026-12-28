# Fetches the gitignored Windows vendor trees a build uses when one is missing,
# so a fresh clone or worktree runs .\test.ps1 / .\run.ps1 / .\golden-path.ps1
# with no hand-copied folders (#893). The vendor/ twin of ensure-js-deps.mjs.
#
#   vendor\conpty\          scripts\fetch-conpty.ps1       (#591: the terminal e2e needs it)
#   vendor\onnxruntime-dml\ scripts\fetch-onnxruntime.ps1  (#705: a full run is red without it)
#   vendor\webview2\       scripts\fetch-webview2.ps1     (#1089: CMake refuses to configure without it)
#   vendor\sherpa-onnx\     scripts\build-sherpa-onnx.ps1  (compiles: never run from here, only
#                                                           named when missing or not at its pin)
#
# Each fetch is pinned by version and SHA-256, so a fetch is reproducible and a
# changed download fails. A present tree is checked against its script's pin
# (the script's VERSION.txt stamp, vendor-pin.ps1) and never touched: a stale
# one is reported with how to refresh it. A failed fetch (offline box, a moved
# URL) or a stale tree is left to the caller: test.ps1 and run.ps1 go on, a
# release lane refuses (the exit code counts both).
#
#   pwsh -NoProfile -File scripts\ensure-vendor-deps.ps1          # all of them

[CmdletBinding()]
param(
    [switch]$Steam
)

$Root = Split-Path -Parent $PSScriptRoot
$deps = @(
    @{ Name = "ConPTY redist";             Dir = "vendor\conpty";          Probe = "vendor\conpty\conpty.dll";                              Script = "fetch-conpty.ps1" },
    @{ Name = "ONNX Runtime + DirectML";   Dir = "vendor\onnxruntime-dml"; Probe = "vendor\onnxruntime-dml\bin\onnxruntime.dll";            Script = "fetch-onnxruntime.ps1" },
    @{ Name = "WebView2 SDK";              Dir = "vendor\webview2";       Probe = "vendor\webview2\lib\WebView2LoaderStatic.lib";          Script = "fetch-webview2.ps1" }
)

$failed = 0
foreach ($d in $deps) {
    if ($d.DirectOnly -and $Steam) { continue }
    $present = Test-Path (Join-Path $Root $d.Probe)
    if (-not $present) { Write-Host ("> {0} missing ({1}\), fetching: scripts\{2}" -f $d.Name, $d.Dir, $d.Script) -ForegroundColor Yellow }
    $code = 1
    try {
        # A fetch script that succeeds ends without `exit`, which leaves
        # $LASTEXITCODE as it was: clear it so an older failure is not read.
        $global:LASTEXITCODE = 0
        & (Join-Path $PSScriptRoot $d.Script)
        $code = $LASTEXITCODE
    } catch {
        Write-Host ("  {0}" -f $_.Exception.Message) -ForegroundColor Red
    }
    if ($present -and $code -ne 0) {
        Write-Host ("! {0}\ is not the pinned {1} (above); the run goes on with it." -f $d.Dir, $d.Name) -ForegroundColor Yellow
        $failed++
    } elseif ($code -ne 0 -or -not (Test-Path (Join-Path $Root $d.Probe))) {
        Write-Host ("! Could not fetch the {0}; the run goes on without it." -f $d.Name) -ForegroundColor Yellow
        $failed++
    }
}
$global:LASTEXITCODE = 0
& (Join-Path $PSScriptRoot "build-sherpa-onnx.ps1") -Check
if ($LASTEXITCODE -ne 0) { $failed++ }
# 0 when every tree is in place at its pin, else how many are missing or stale.
exit $failed
