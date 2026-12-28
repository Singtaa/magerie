# Populates vendor/webview2/ with the WebView2 SDK the Windows Webpage node
# renders through (#1089): its two headers and the static loader, so no
# WebView2Loader.dll ships. Mirrors fetch-onnxruntime.ps1, except that CMake
# requires this one: configure stops without it. scripts/ensure-vendor-deps.ps1
# runs it before test.ps1, run.ps1, golden-path.ps1, bench.ps1 and
# make-fixture.ps1 build.
#
# The SDK is not the runtime. The runtime (Evergreen) ships with Windows 11;
# a Windows 10 machine without it gets "needs the WebView2 Runtime" from the
# node.

$ErrorActionPreference = "Stop"

$Version = "1.0.4314.35"
# Pinned (#893): a download that is not this .nupkg fails before it lands in
# vendor/. A version bump needs the new hash (Get-FileHash on the .nupkg).
$Sha256 = "90778DEB1B77E36292828B4B5833C9255C27533F40E0DDD55891AE718944EDC4"

$repoRoot = Split-Path -Parent $PSScriptRoot
$vendorDir = Join-Path $repoRoot "vendor\webview2"
$work = Join-Path $env:TEMP "magerie-webview2-fetch"

# A present tree passes only as this pin (vendor-pin.ps1).
. (Join-Path $PSScriptRoot "vendor-pin.ps1")
if (Test-Path (Join-Path $vendorDir "lib\WebView2LoaderStatic.lib")) {
    if (Test-VendorPin -Dir $vendorDir -Pin "Microsoft.Web.WebView2 $Version" -Script "fetch-webview2.ps1") { exit 0 }
    exit 1
}

New-Item -ItemType Directory -Force $work | Out-Null
$zip = Join-Path $work "webview2.zip"
$url = "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/$Version"
Write-Host "downloading Microsoft.Web.WebView2 $Version"
Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 300
$got = (Get-FileHash -Path $zip -Algorithm SHA256).Hash
if ($got -ne $Sha256) {
    Remove-Item $zip -Force -ErrorAction SilentlyContinue
    Write-Host "ERROR: Microsoft.Web.WebView2 $Version is not the pinned download." -ForegroundColor Red
    Write-Host "  expected SHA-256 $Sha256"
    Write-Host "  got               $got"
    exit 1
}
$pkg = Join-Path $work "pkg"
Expand-Archive -Path $zip -DestinationPath $pkg -Force

New-Item -ItemType Directory -Force "$vendorDir\include", "$vendorDir\lib" | Out-Null
Copy-Item "$pkg\build\native\include\WebView2.h", "$pkg\build\native\include\WebView2EnvironmentOptions.h" "$vendorDir\include\" -Force
Copy-Item "$pkg\build\native\x64\WebView2LoaderStatic.lib" "$vendorDir\lib\" -Force
Copy-Item "$pkg\LICENSE.txt" "$vendorDir\" -Force

Set-Content (Join-Path $vendorDir "VERSION.txt") "Microsoft.Web.WebView2 $Version"
Remove-Item -Recurse -Force $work

Write-Host "vendor/webview2 populated:"
Get-ChildItem -Recurse $vendorDir -File | ForEach-Object {
    Write-Host ("  {0}  {1:n0} KB" -f $_.FullName.Substring($vendorDir.Length + 1), ($_.Length / 1KB))
}
