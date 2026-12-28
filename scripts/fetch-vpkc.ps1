# Fetch Velopack's C library (vpkc) into vendor/vpkc/ (#893).
#
# Magerie.exe links vpkc's DLL (lib\, #1088) for the Windows auto-updater's check /
# download / apply flow (RELEASING.md, "Velopack integration shape"). Without
# vendor/vpkc/ the build still succeeds, but MAGERIE_VELOPACK is undefined and
# the updater compiles out, which reads as a Steam build (test.ps1's flavour
# check refuses the next -NoBuild run).
#
# The version must match the vpk tool the release lane packs with: both ship on
# the same Velopack release tag (vendor/README.md). Bumping it means a new
# -Version, a new -Sha256 (the release's velopack_libc_<version>.zip) AND a new
# -DllSha256 (lib\velopack_libc_win_x64_msvc.dll inside it, the file that ships).
# A present vendor/vpkc passes only as that pin (vendor-pin.ps1); a stale one
# is refused with how to refresh it.
#
#   pwsh -NoProfile -File scripts/fetch-vpkc.ps1

[CmdletBinding()]
param(
    [string]$Version = "1.2.0",
    [string]$Sha256 = "547262ED7A1AB1FF62F580AA53851EDE2F1A451AC61B8974EB7BC01117488835",
    [string]$DllSha256 = "C36D8B984639A8AF9D3397088D3FFB8213FE1BD0917F555CF0C6E33F014403EC"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$VendorDir = Join-Path $Root "vendor\vpkc"
$Probe = Join-Path $VendorDir "lib\velopack_libc_win_x64_msvc.dll.lib"

$Dll = "lib\velopack_libc_win_x64_msvc.dll"
. (Join-Path $PSScriptRoot "vendor-pin.ps1")
if (Test-Path $Probe) {
    if (Test-VendorPin -Dir $VendorDir -Pin "velopack_libc $Version" -Script "fetch-vpkc.ps1" -File $Dll -FileSha256 $DllSha256) { exit 0 }
    exit 1
}

$zip = Join-Path ([System.IO.Path]::GetTempPath()) "magerie-vpkc-$Version.zip"
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) "magerie-vpkc-$Version"
$url = "https://github.com/velopack/velopack/releases/download/$Version/velopack_libc_$Version.zip"

Write-Host "Fetching velopack_libc $Version..." -ForegroundColor Cyan
try {
    Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 120
} catch {
    Write-Host "ERROR: download failed: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "Without vendor/vpkc/ the build compiles the auto-updater out."
    exit 1
}

$got = (Get-FileHash -Path $zip -Algorithm SHA256).Hash
if ($got -ne $Sha256) {
    Remove-Item $zip -Force -ErrorAction SilentlyContinue
    Write-Host "ERROR: velopack_libc_$Version.zip is not the pinned download." -ForegroundColor Red
    Write-Host "  expected SHA-256 $Sha256"
    Write-Host "  got               $got"
    exit 1
}

if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
Expand-Archive -Path $zip -DestinationPath $tmp -Force
if (-not (Test-Path (Join-Path $tmp "lib\velopack_libc_win_x64_msvc.dll.lib")) -or
    -not (Test-Path (Join-Path $tmp "lib\velopack_libc_win_x64_msvc.dll")) -or
    -not (Test-Path (Join-Path $tmp "include\Velopack.hpp"))) {
    Write-Host "ERROR: the archive has no lib\velopack_libc_win_x64_msvc.dll(.lib) or include\Velopack.hpp." -ForegroundColor Red
    Write-Host "Extracted tree is at $tmp - check whether the release layout changed."
    exit 1
}
$gotDll = (Get-FileHash -Path (Join-Path $tmp $Dll) -Algorithm SHA256).Hash
if ($gotDll -ne $DllSha256) {
    Write-Host "ERROR: the zip's $Dll is not the pinned DLL." -ForegroundColor Red
    Write-Host "  expected SHA-256 $DllSha256"
    Write-Host "  got               $gotDll"
    exit 1
}

New-Item -ItemType Directory -Path $VendorDir -Force | Out-Null
Copy-Item (Join-Path $tmp "*") $VendorDir -Recurse -Force
Set-Content -Path (Join-Path $VendorDir "VERSION.txt") -Value "velopack_libc $Version"

Remove-Item $zip -Force -ErrorAction SilentlyContinue
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue

Write-Host "OK vpkc $Version in vendor\vpkc\" -ForegroundColor Green
