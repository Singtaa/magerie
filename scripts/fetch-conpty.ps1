# Fetch the ConPTY redistributable pair into vendor/conpty/ (#561).
#
# The Terminal node talks to a pseudoconsole. Windows ships one in kernel32,
# but its behaviour and bug-fix level track the OS build, so a Win10 1809 box
# and a current Win11 box run visibly different conhosts. Bundling the
# redistributable pair (conpty.dll + OpenConsole.exe) pins one known-good
# implementation everywhere - the same practice WezTerm and node-pty follow.
#
# Optional, like every other vendor/ dependency: with vendor/conpty/ absent the
# build says so and the app falls back to the OS pseudoconsole.
#
#   pwsh -NoProfile -File scripts/fetch-conpty.ps1
#   pwsh -NoProfile -File scripts/fetch-conpty.ps1 -Version <v> -Sha256 <hash of that .nupkg>
#
# The download is pinned by SHA-256 (#893): a package that is not the pinned
# one fails here instead of landing in vendor/. A new -Version needs its own
# -Sha256 (Get-FileHash on the .nupkg).

[CmdletBinding()]
param(
    [string]$Version = "1.24.260710001",
    [string]$Sha256 = "175640566A3B59C4B132070EE96C2C77E5AB7EDD2E92732A5EB3610BBF63D90E",
    [string]$Rid = "win-x64"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$VendorDir = Join-Path $Root "vendor\conpty"
$PackageId = "microsoft.windows.console.conpty"

# A present tree passes only as this pin (vendor-pin.ps1); it is not fetched again.
. (Join-Path $PSScriptRoot "vendor-pin.ps1")
if (Test-Path (Join-Path $VendorDir "conpty.dll")) {
    if (Test-VendorPin -Dir $VendorDir -Pin "$PackageId $Version ($Rid)" -Script "fetch-conpty.ps1") { exit 0 }
    exit 1
}

Write-Host "Fetching $PackageId $Version ($Rid)..." -ForegroundColor Cyan

$tmp = Join-Path ([System.IO.Path]::GetTempPath()) "magerie-conpty-$Version"
$nupkg = "$tmp.nupkg"
$url = "https://api.nuget.org/v3-flatcontainer/$PackageId/$Version/$PackageId.$Version.nupkg"

try {
    Invoke-WebRequest -Uri $url -OutFile $nupkg -UseBasicParsing -TimeoutSec 120
} catch {
    Write-Host "ERROR: download failed: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "The build treats vendor/conpty/ as optional - it will fall back to the OS ConPTY."
    exit 1
}

$got = (Get-FileHash -Path $nupkg -Algorithm SHA256).Hash
if ($got -ne $Sha256) {
    Remove-Item $nupkg -Force -ErrorAction SilentlyContinue
    Write-Host "ERROR: $PackageId $Version is not the pinned download." -ForegroundColor Red
    Write-Host "  expected SHA-256 $Sha256"
    Write-Host "  got               $got"
    exit 1
}

if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
Expand-Archive -Path $nupkg -DestinationPath $tmp -Force

# The two halves sit in DIFFERENT trees and use different naming:
#   conpty.dll      runtimes/<rid>/native/          e.g. runtimes/win-x64/native
#   OpenConsole.exe build/native/runtimes/<arch>/   e.g. build/native/runtimes/x64
# Search rather than hard-code, so a layout change fails loudly here instead of
# shipping half a pair.
$arch = $Rid -replace "^win-", ""
$dll = Get-ChildItem -Path $tmp -Recurse -Filter "conpty.dll" |
    Where-Object { $_.Directory.Parent.Name -eq $Rid } | Select-Object -First 1
$exe = Get-ChildItem -Path $tmp -Recurse -Filter "OpenConsole.exe" |
    Where-Object { $_.Directory.Name -eq $arch } | Select-Object -First 1

if (-not $dll -or -not $exe) {
    Write-Host "ERROR: conpty.dll / OpenConsole.exe not found for $Rid in the package." -ForegroundColor Red
    Write-Host "Extracted tree is at $tmp - check whether the package layout changed."
    exit 1
}

New-Item -ItemType Directory -Path $VendorDir -Force | Out-Null
Copy-Item $dll.FullName (Join-Path $VendorDir "conpty.dll") -Force
Copy-Item $exe.FullName (Join-Path $VendorDir "OpenConsole.exe") -Force
Set-Content -Path (Join-Path $VendorDir "VERSION.txt") -Value "$PackageId $Version ($Rid)"

Remove-Item $nupkg -Force -ErrorAction SilentlyContinue
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue

Write-Host "OK ConPTY redist in vendor\conpty\:" -ForegroundColor Green
Get-ChildItem $VendorDir | ForEach-Object { Write-Host ("  {0,-18} {1,10:N0} bytes" -f $_.Name, $_.Length) }
Write-Host "Re-run cmake so the build picks it up."
