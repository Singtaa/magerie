# Builds vendor/sherpa-onnx/: the static library behind Voice Notes on Windows
# (docs/design/voice-notes.md section 15), from pinned sources, against the
# ONNX Runtime the app ships already (vendor/onnxruntime-dml). CMake turns the
# speech engine on only when this folder exists; without it Windows keeps the
# null engine. ensure-vendor-deps.ps1 only says when it is missing: this one compiles.
#
#   pwsh -NoProfile -File scripts\build-sherpa-onnx.ps1             # the lot
#   pwsh -NoProfile -File scripts\build-sherpa-onnx.ps1 -FetchOnly  # sources only, checked and unpacked
#   pwsh -NoProfile -File scripts\build-sherpa-onnx.ps1 -Check      # is it there, at the pin? one line and exit 1 when not
#
# Every source archive is pinned by SHA-256 (sherpa-onnx's own pins, in its
# cmake/*.cmake) and kept in vendor/sherpa-onnx/sources/. Eigen's must stay
# there: it is MPL-2.0, so we hand its source over when asked. No source is
# patched; an edit to an Eigen file would have to be published.
#
# A version bump: change the pin here, then the licence texts and `version` in
# third-party/ (scripts/check-third-party.mjs fails until they follow).

[CmdletBinding()]
param([switch]$FetchOnly, [switch]$Check)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

# `file` is the name sherpa-onnx's cmake looks for in its build folder before
# it downloads. `src` is the folder FetchContent unpacks it to.
$Sources = @(
    @{ name = "sherpa-onnx"; version = "2.0.1"; file = "sherpa-onnx-2.0.1.tar.gz"
       url = "https://github.com/k2-fsa/sherpa-onnx/archive/refs/tags/v2.0.1.tar.gz"
       sha256 = "24ECC0FCCF6344C2556E7C229C849E9F61BF9456B915615197D85F35E3F177E7" },
    @{ name = "kaldi-native-fbank"; version = "1.22.4"; file = "kaldi-native-fbank-1.22.4.tar.gz"; src = "kaldi_native_fbank-src"
       url = "https://github.com/csukuangfj/kaldi-native-fbank/archive/refs/tags/v1.22.4.tar.gz"
       sha256 = "257FEA639585CA6EE00860493BB9D7AB32488B8A5407FFE434C1F361EA545FAE" },
    @{ name = "kissfft"; version = "febd4caeed32"; file = "kissfft-febd4caeed32e33ad8b2e0bb5ea77542c40f18ec.zip"; src = "kissfft-src"
       url = "https://github.com/mborgerding/kissfft/archive/febd4caeed32e33ad8b2e0bb5ea77542c40f18ec.zip"
       sha256 = "497103E664168EBE39580B757ADBE616F6CF85A16572AF581CA7BC42D0AB13FD" },
    @{ name = "kaldi-decoder"; version = "0.3.0"; file = "kaldi-decoder-0.3.0.tar.gz"; src = "kaldi_decoder-src"
       url = "https://github.com/k2-fsa/kaldi-decoder/archive/refs/tags/v0.3.0.tar.gz"
       sha256 = "B9F34CFB4FD3B1344100EEAD79EF4D37AA15962274B9E3056DE345021F76A1B0" },
    @{ name = "kaldifst"; version = "1.8.0"; file = "kaldifst-1.8.0.tar.gz"; src = "kaldifst-src"
       url = "https://github.com/k2-fsa/kaldifst/archive/refs/tags/v1.8.0.tar.gz"
       sha256 = "3F247B7E5A2409071202F5E2BC6200060F66728C0A3443C03923AD2723E040B3" },
    @{ name = "openfst"; version = "1.8.5-2026-07-09"; file = "openfst-1.8.5-2026-07-09.tar.gz"; src = "openfst-src"
       url = "https://github.com/csukuangfj/openfst/archive/refs/tags/v1.8.5-2026-07-09.tar.gz"
       sha256 = "2FF712A32952FCB01D351121A6BC8CCF4FDC6B2AA06CE8DF2B3095DEDD518C0E" },
    @{ name = "simple-sentencepiece"; version = "0.7"; file = "simple-sentencepiece-0.7.tar.gz"; src = "simple-sentencepiece-src"
       url = "https://github.com/pkufool/simple-sentencepiece/archive/refs/tags/v0.7.tar.gz"
       sha256 = "1748A822060A35BAA9F6609F84EFC8EB54DC0E74B9ECE3D82367B7119FDC75AF" },
    @{ name = "utf8proc"; version = "2.12.0"; file = "utf8proc-2.12.0.tar.gz"; src = "utf8proc-src"
       url = "https://github.com/JuliaStrings/utf8proc/archive/refs/tags/v2.12.0.tar.gz"
       sha256 = "F564011D38B2888D583D510B08E69FFA15AA117155DB1B9B49EF1DFE1FA25111" },
    @{ name = "nlohmann-json"; version = "3.12.0"; file = "json-3.12.0.tar.gz"; src = "json-src"
       url = "https://github.com/nlohmann/json/archive/refs/tags/v3.12.0.tar.gz"
       sha256 = "4B92EB0C06D10683F7447CE9406CB97CD4B453BE18D7279320F7B2F025C10187" },
    @{ name = "eigen"; version = "5.0.1"; file = "eigen-5.0.1.tar.gz"; src = "eigen-src"
       url = "https://gitlab.com/libeigen/eigen/-/archive/5.0.1/eigen-5.0.1.tar.gz"
       sha256 = "E9C326DC8C05CD1E044C71F30F1B2E34A6161A3B6ECF445D56B53FF1669E3DEC" }
)
$Sherpa = $Sources[0]
$OrtPin = "onnxruntime-directml 1.23.0 + DirectML 1.15.4"
$Pin = "sherpa-onnx $($Sherpa.version) on ONNX Runtime 1.23.0"

$repoRoot = Split-Path -Parent $PSScriptRoot
$vendorDir = Join-Path $repoRoot "vendor\sherpa-onnx"
$ortDir = Join-Path $repoRoot "vendor\onnxruntime-dml"
$sourcesDir = Join-Path $vendorDir "sources"
# Short: MSBuild still trips over a path past 260 characters, and TEMP can be long.
$work = Join-Path $env:LOCALAPPDATA "Temp\mg-sherpa"
$build = Join-Path $work "b"
$log = Join-Path $work "build.log"

function Stop-Recipe([string]$why) {
    Write-Host "ERROR: $why" -ForegroundColor Red
    exit 1
}

if ($Check) {
    $stamp = Join-Path $vendorDir "VERSION.txt"
    $have = if (Test-Path $stamp) { (Get-Content $stamp -Raw).Trim() } else { "" }
    if ($have -eq $Pin -and (Test-Path (Join-Path $vendorDir "lib\sherpa-onnx-c-api.lib"))) { exit 0 }
    $why = if ($have) { "holds $have, not $Pin" } else { "is missing" }
    Write-Host "! vendor\sherpa-onnx $why`: this build has no Voice Notes. Build it: scripts\build-sherpa-onnx.ps1" -ForegroundColor Yellow
    exit 1
}

. (Join-Path $PSScriptRoot "vendor-pin.ps1")
if (-not $FetchOnly -and (Test-Path (Join-Path $vendorDir "lib\sherpa-onnx-c-api.lib"))) {
    if (Test-VendorPin -Dir $vendorDir -Pin $Pin -Script "build-sherpa-onnx.ps1") { exit 0 }
    exit 1
}

# 1. The sources, each the pinned file or nothing.
New-Item -ItemType Directory -Force $sourcesDir | Out-Null
foreach ($s in $Sources) {
    $path = Join-Path $sourcesDir $s.file
    if (-not (Test-Path $path)) {
        Write-Host "downloading $($s.name) $($s.version)"
        Invoke-WebRequest -Uri $s.url -OutFile "$path.part" -UseBasicParsing -TimeoutSec 300
        Move-Item "$path.part" $path -Force
    }
    $got = (Get-FileHash -Path $path -Algorithm SHA256).Hash
    if ($got -ne $s.sha256) {
        Remove-Item $path -Force
        Stop-Recipe "$($s.name) $($s.version) is not the pinned download.`n  expected SHA-256 $($s.sha256)`n  got               $got"
    }
}

# 2. A clean work folder: sherpa-onnx's library part, and its libraries where
#    its cmake looks before it downloads. The rest of the archive is examples
#    in other languages, some of them symlinks Windows tar cannot make.
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force $build | Out-Null
$top = "sherpa-onnx-$($Sherpa.version)"
& "$env:SystemRoot\System32\tar.exe" -xf (Join-Path $sourcesDir $Sherpa.file) -C $work "$top/CMakeLists.txt" "$top/LICENSE" "$top/cmake" "$top/sherpa-onnx"
if ($LASTEXITCODE -ne 0) { Stop-Recipe "could not unpack $($Sherpa.file)" }
$source = Join-Path $work $top
foreach ($s in $Sources | Select-Object -Skip 1) { Copy-Item (Join-Path $sourcesDir $s.file) $build }

Write-Host "sources: $($Sources.Count) archives, each at its pin, in $sourcesDir"
if ($FetchOnly) { exit 0 }

# 3. Configure. One ONNX Runtime: ours, never the one sherpa-onnx downloads.
$ortStamp = Join-Path $ortDir "VERSION.txt"
if (-not (Test-Path $ortStamp) -or (Get-Content $ortStamp -Raw).Trim() -ne $OrtPin) {
    Stop-Recipe "vendor\onnxruntime-dml is not $OrtPin. Run scripts\fetch-onnxruntime.ps1."
}
$ortLib = (Join-Path $ortDir "lib") -replace "\\", "/"
$env:SHERPA_ONNXRUNTIME_INCLUDE_DIR = (Join-Path $ortDir "include") -replace "\\", "/"
$env:SHERPA_ONNXRUNTIME_LIB_DIR = $ortLib
# __FILE__ is in sherpa-onnx's log lines: no builder's path in a shipped app
# (scripts/check-builder-paths.mjs).
$trim = "/d1trimfile:$work\"
$options = @(
    "-S", $source, "-B", $build, "-A", "x64",
    "-DCMAKE_POLICY_VERSION_MINIMUM=3.5",
    "-DCMAKE_C_FLAGS=/DWIN32 /D_WINDOWS $trim",
    "-DCMAKE_CXX_FLAGS=/DWIN32 /D_WINDOWS /EHsc $trim",
    "-DBUILD_SHARED_LIBS=OFF",
    "-DSHERPA_ONNX_USE_STATIC_CRT=OFF",             # /MD, as the app
    # Named here: left alone, sherpa-onnx 2.0.1 names a debug one CMake refuses.
    "-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreadedDLL",
    "-Dlocation_onnxruntime_lib2=$ortLib/onnxruntime.lib", # read by its cmake, set only for GPU
    "-DSHERPA_ONNX_ENABLE_C_API=ON",
    "-DSHERPA_ONNX_ENABLE_TTS=OFF",                 # speech synthesis
    "-DSHERPA_ONNX_ENABLE_SPEAKER_DIARIZATION=OFF",
    "-DSHERPA_ONNX_ENABLE_PORTAUDIO=OFF",
    "-DSHERPA_ONNX_ENABLE_WEBSOCKET=OFF",
    "-DSHERPA_ONNX_ENABLE_BINARY=OFF",
    "-DSHERPA_ONNX_BUILD_C_API_EXAMPLES=OFF",
    "-DSHERPA_ONNX_ENABLE_PYTHON=OFF",
    "-DSHERPA_ONNX_ENABLE_TESTS=OFF",
    "-DSHERPA_ONNX_ENABLE_GPU=OFF",
    "-DSHERPA_ONNX_ENABLE_DIRECTML=OFF"
)
Write-Host "configuring ($log)"
& cmake @options *>&1 | Out-File $log
if ($LASTEXITCODE -ne 0) { Get-Content $log -Tail 30 | Write-Host; Stop-Recipe "configure failed: $log" }

# A library nobody read the licence of must not slip in with a version bump.
$have = @(Get-ChildItem (Join-Path $build "_deps") -Directory -Filter "*-src" | ForEach-Object Name | Sort-Object)
$want = @($Sources | Where-Object { $_.src } | ForEach-Object { $_.src } | Sort-Object)
$odd = Compare-Object $want $have
if ($odd) { Stop-Recipe ("the build does not use the libraries this recipe lists: " + (($odd | ForEach-Object { "$($_.InputObject) $($_.SideIndicator)" }) -join ", ")) }

# 4. Build.
$jobs = & (Join-Path $PSScriptRoot "build-jobs.ps1")
Write-Host "building, $jobs projects at once"
& cmake --build $build --config Release --target sherpa-onnx-c-api --parallel $jobs *>&1 | Out-File $log -Append
if ($LASTEXITCODE -ne 0) {
    Select-String -Path $log -Pattern "\berror\b" | Select-Object -First 20 | ForEach-Object { Write-Host $_.Line }
    Stop-Recipe "build failed: $log"
}

# 5. Speech synthesis stays out: espeak-ng and piper1-gpl are GPL-3.0.
#    sherpa-onnx 2.0.1 fetches neither; a later version might again.
$libs = @(Get-ChildItem $build -Recurse -Filter "*.lib" | Where-Object { $_.Directory.Name -eq "Release" })
foreach ($need in "sherpa-onnx-c-api.lib", "sherpa-onnx-core.lib") {
    if ($libs.Name -notcontains $need) { Stop-Recipe "the build made no $need" }
}
foreach ($l in $libs) {
    if ($l.Name -cmatch "espeak|[Pp]iper") { Stop-Recipe "$($l.Name) is in the output: speech synthesis is not left out" }
    # -CaseSensitive: "OfflineSpeaker" holds "eSpeak". (?<!w): "wespeaker" is
    # a speaker model sherpa-onnx names in an error.
    $hit = Select-String -Path $l.FullName -Pattern "(?<!w)espeak|[Pp]iper" -CaseSensitive -List
    if ($hit) { Stop-Recipe "$($l.Name) holds '$($hit.Matches[0].Value)': speech synthesis is not left out" }
}

# 6. What CMake reads.
New-Item -ItemType Directory -Force "$vendorDir\include\sherpa-onnx\c-api", "$vendorDir\lib" | Out-Null
Copy-Item (Join-Path $source "sherpa-onnx\c-api\c-api.h") "$vendorDir\include\sherpa-onnx\c-api\" -Force
$libs | ForEach-Object { Copy-Item $_.FullName "$vendorDir\lib\" -Force }
Set-Content (Join-Path $vendorDir "VERSION.txt") $Pin
Remove-Item -Recurse -Force $work

Write-Host "vendor/sherpa-onnx populated:"
Get-ChildItem -Recurse $vendorDir -File | ForEach-Object {
    Write-Host ("  {0}  {1:n0} KB" -f $_.FullName.Substring($vendorDir.Length + 1), ($_.Length / 1KB))
}
