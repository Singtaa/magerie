# Populates vendor/onnxruntime-dml/ with the ONNX Runtime + DirectML
# prebuilt binaries the Windows on-device inference engine links against
# (#355). Mirrors the vendor/ pattern used by Sparkle (Mac) and vpkc
# (Windows): CMake enables WindowsOnnxRuntime.cpp only when this directory
# exists, so a fresh clone still builds without it (inference reports
# unavailable, addon AI nodes stay gated).
#
# Versions are pinned. ORT 1.23.0 is the version the #355 spike validated
# (including the ORT_ENABLE_BASIC workaround for the constant-folding
# ShapeInferenceError); bumping it requires re-running the spike checks in
# docs/archive/on-device-inference-spike-2026-06-16.md.

$ErrorActionPreference = "Stop"

$OrtVersion = "1.23.0"
$DmlVersion = "1.15.4"

$repoRoot = Split-Path -Parent $PSScriptRoot
$vendorDir = Join-Path $repoRoot "vendor\onnxruntime-dml"
$work = Join-Path $env:TEMP "magerie-ort-fetch"

# A present tree passes only as this pin (vendor-pin.ps1).
. (Join-Path $PSScriptRoot "vendor-pin.ps1")
if (Test-Path (Join-Path $vendorDir "bin\onnxruntime.dll")) {
    if (Test-VendorPin -Dir $vendorDir -Pin "onnxruntime-directml $OrtVersion + DirectML $DmlVersion" -Script "fetch-onnxruntime.ps1") { exit 0 }
    exit 1
}

New-Item -ItemType Directory -Force $work | Out-Null
New-Item -ItemType Directory -Force "$vendorDir\include", "$vendorDir\lib", "$vendorDir\bin" | Out-Null

# Each package is pinned by SHA-256 too (#893): a download that is not the
# pinned .nupkg fails here instead of landing in vendor/. A version bump needs
# the new package's hash (Get-FileHash on the .nupkg).
$pkgs = @(
    @{ name = "Microsoft.ML.OnnxRuntime.DirectML"; version = $OrtVersion; sha256 = "A33EC2382B3C440BAB74042A135733BB6E5085F293B908D3997688A58FE307E7" },
    @{ name = "Microsoft.AI.DirectML"; version = $DmlVersion; sha256 = "4E7CB7DDCE8CF837A7A75DC029209B520CA0101470FCDF275C1F49736A3615B9" }
)

foreach ($p in $pkgs) {
    $zip = Join-Path $work "$($p.name).zip"
    $dst = Join-Path $work $p.name
    if (-not (Test-Path $dst)) {
        $url = "https://www.nuget.org/api/v2/package/$($p.name)/$($p.version)"
        Write-Host "downloading $($p.name) $($p.version)"
        Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 300
        $got = (Get-FileHash -Path $zip -Algorithm SHA256).Hash
        if ($got -ne $p.sha256) {
            Remove-Item $zip -Force -ErrorAction SilentlyContinue
            Write-Host "ERROR: $($p.name) $($p.version) is not the pinned download." -ForegroundColor Red
            Write-Host "  expected SHA-256 $($p.sha256)"
            Write-Host "  got               $got"
            exit 1
        }
        Expand-Archive -Path $zip -DestinationPath $dst -Force
    }
}

$ort = Join-Path $work "Microsoft.ML.OnnxRuntime.DirectML"
$dml = Join-Path $work "Microsoft.AI.DirectML"

Copy-Item "$ort\build\native\include\*" "$vendorDir\include\" -Force
Copy-Item "$ort\runtimes\win-x64\native\onnxruntime.lib" "$vendorDir\lib\" -Force
Copy-Item "$ort\runtimes\win-x64\native\onnxruntime.dll" "$vendorDir\bin\" -Force
Copy-Item "$dml\bin\x64-win\DirectML.dll" "$vendorDir\bin\" -Force

Set-Content (Join-Path $vendorDir "VERSION.txt") "onnxruntime-directml $OrtVersion + DirectML $DmlVersion"
Remove-Item -Recurse -Force $work

Write-Host "vendor/onnxruntime-dml populated:"
Get-ChildItem -Recurse $vendorDir -File | ForEach-Object {
    Write-Host ("  {0}  {1:n0} KB" -f $_.FullName.Substring($vendorDir.Length + 1), ($_.Length / 1KB))
}
