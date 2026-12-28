# Shared Windows release payload curation (#174 phase1, #739). Dot-sourced by
# release-windows.ps1 (Velopack lane) and release-steam.ps1 (Steam depot), and
# self-tested by check-windows-payload.ps1 (a test.ps1 gate).
#
# The payload is an ALLOW list. New-WindowsPayload sorts every file in the
# build tree (build\Release) into one of three classes:
#
#   ship        named below, or derived from the repo tree the CMake
#               POST_BUILD step copies from; copied into the payload
#   build-only  a known build or test output (static libs, symbols, test
#               bundle and logs, the bytecode compiler, ...); left behind
#   unknown     anything else; the release STOPS and names it
#
# It used to copy everything and prune a deny-list, so every stray file rode
# into installs until someone named it: test bundles and libs (#174), the
# bytecode compiler (to 0.1.24), stray images (to 0.1.19), explore
# screenshots (0.1.30), a stale magerie_stderr.txt (0.1.31 rehearsal).
# A new runtime file now has to be added here on purpose.
#
# The JS bundle is not copied: the release scripts compile Resources\
# bundle.bin from js\dist\bundle.js straight into the payload, and gate that
# no bundle.js ships.

# Root files next to Magerie.exe. conpty.dll + OpenConsole.exe (#618),
# onnxruntime.dll + DirectML.dll (addon nodes) and Velopack's
# velopack_libc.dll (the updater, #1088: a DLL so its Rust std stays out of the
# exe) are copied by CMake only when their vendor/ trees exist, so they are
# allowed, not required (release-windows.ps1 requires vpkc on its own). The
# licences require THIRD-PARTY-NOTICES.txt to ship with the binaries (#886).
$script:PayloadRootFiles = @("Magerie.exe", "magerie-route.exe", "AGENTS.txt", "THIRD-PARTY-NOTICES.txt", "conpty.dll", "OpenConsole.exe", "onnxruntime.dll", "DirectML.dll", "velopack_libc.dll")
$script:PayloadRequiredRootFiles = @("Magerie.exe", "magerie-route.exe", "AGENTS.txt", "THIRD-PARTY-NOTICES.txt")

# Built-in brush shapes. Keep in sync with CMake's MAGERIE_BUNDLED_SHAPES + BOTH
# `shapeAssetPath` sources (js/src/brush-library/defaults.ts,
# js/src/brush-simple/categories.ts); check-bundled-assets.mjs gates it.
$script:PayloadDefaultShapes = @("charcoal.jpg", "acrylic-smear.jpg", "ink.jpg",
    "medium-hard.png", "hard.png", "soft.png", "ultra-soft.png", "glow.png", "water-blotch-1.jpg", "spray-medium.jpg", "spray-fine.jpg",
    "brick-1.png", "charcoal_1.png", "paint_spray.png")
# Bundled grains. Keep in sync with CMake's MAGERIE_BUNDLED_GRAINS.
$script:PayloadGrains = @("paper.png", "graphite.jpg", "charcoal.jpg", "charcoal_coarse.jpg", "paint_cloud.png")

# The repo trees CMake copy_directory's next to Magerie.exe (its Windows
# block), as (repo path, build-tree path): every file under them ships and is
# required. check-payload-dirs.mjs holds this list to CMakeLists.txt, both ways.
$script:PayloadCopiedDirs = @(
    @("assets\mal", "Resources\assets\mal"),
    @("assets\terminal\bin", "Resources\bin"),
    @("assets\skeleton-templates", "Resources\assets\skeleton-templates"),
    @("assets\check-body", "Resources\assets\check-body")
)

# Every path the payload must carry, relative to the build tree, lower-cased.
function Get-WindowsPayloadShipList([string]$RepoRoot) {
    $ship = @{}
    foreach ($f in $script:PayloadRootFiles) { $ship[$f.ToLowerInvariant()] = $f -in $script:PayloadRequiredRootFiles }
    foreach ($f in $script:PayloadDefaultShapes) { $ship["resources\assets\brush-shapes\$f".ToLowerInvariant()] = $true }
    foreach ($f in $script:PayloadGrains) { $ship["resources\assets\brush-grains\$f".ToLowerInvariant()] = $true }
    foreach ($pair in $script:PayloadCopiedDirs) {
        $src = Join-Path $RepoRoot $pair[0]
        if (-not (Test-Path $src)) { throw "payload ship list: $($pair[0]) is missing from the repo" }
        foreach ($f in Get-ChildItem $src -Recurse -File) {
            $ship[("$($pair[1])\" + $f.FullName.Substring($src.Length + 1)).ToLowerInvariant()] = $true
        }
    }
    $ship
}

# Known build and test outputs: present in a dev build tree, never shipped.
function Test-WindowsPayloadBuildOnly([string]$rel) {
    $lower = $rel.ToLowerInvariant()
    $parts = $lower.Split('\')
    $ext = [System.IO.Path]::GetExtension($lower)
    # Static libs (linked into the exe), symbols and MSVC link by-products.
    if ($ext -in ".lib", ".pdb", ".exp", ".ilk") { return $true }
    if ($parts.Count -eq 1) {
        # Build-time bytecode compiler (shipped by accident up to 0.1.24) and
        # the test runner's logs.
        if ($lower -in "magerie-bundlec.exe", "magerie_test_output.txt", "teardown-trace.txt") { return $true }
        # Example/test runs drop images at the root (splatter-*.png,
        # *-preview.png; shipped up to 0.1.19). Runtime images live under
        # Resources\.
        if ($ext -in ".png", ".jpg", ".jpeg", ".bmp") { return $true }
        return $false
    }
    # Test runs leave whole directories at the root (explore-screenshots\, the
    # 0.1.30 cut shipped 485 PNGs from it). Resources\ is the only runtime one.
    if ($parts[0] -ne "resources") { return $true }
    # The JS bundles: bundle.bin is rebuilt into the payload, bundle.js never
    # ships, the test bundle is test.ps1's.
    if ($lower -in "resources\bundle.js", "resources\bundle.bin", "resources\test-bundle.js", "resources\test-bundle.bin") { return $true }
    # test.ps1 mirrors every authoring shape (~13 MB; the 0.1.19 cut shipped
    # them) into Resources so tests can load fixtures; those ship inside
    # library.mage instead.
    if ($lower.StartsWith("resources\assets\brush-shapes\")) { return $true }
    return $false
}

function New-WindowsPayload {
    param(
        [Parameter(Mandatory = $true)][string]$BuildDir,
        [Parameter(Mandatory = $true)][string]$PayloadDir,
        [Parameter(Mandatory = $true)][string]$RepoRoot
    )
    $ship = Get-WindowsPayloadShipList $RepoRoot
    $buildRoot = (Resolve-Path $BuildDir).Path.TrimEnd('\')
    $toCopy = New-Object System.Collections.Generic.List[string]
    $unknown = New-Object System.Collections.Generic.List[string]
    $skipped = 0; $skippedBytes = 0
    foreach ($f in Get-ChildItem $buildRoot -Recurse -File -Force) {
        $rel = $f.FullName.Substring($buildRoot.Length + 1)
        if ($ship.ContainsKey($rel.ToLowerInvariant())) { $toCopy.Add($rel) }
        elseif (Test-WindowsPayloadBuildOnly $rel) { $skipped++; $skippedBytes += $f.Length }
        else { $unknown.Add($rel) }
    }
    if ($unknown.Count -gt 0) {
        throw ("Release payload: {0} file(s) in {1} are neither shipped nor a known build output: {2}. " +
            "A runtime file goes in the ship list in scripts/windows-payload.ps1; a stray gets deleted from the build tree. Not releasing.") -f
            $unknown.Count, $buildRoot, ($unknown -join ", ")
    }
    $present = @{}
    foreach ($rel in $toCopy) { $present[$rel.ToLowerInvariant()] = $true }
    $missing = @($ship.Keys | Where-Object { $ship[$_] -and -not $present.ContainsKey($_) } | Sort-Object)
    if ($missing.Count -gt 0) {
        throw ("Release payload: {0} required file(s) missing from {1}: {2}. Rebuild (cmake --build) so the POST_BUILD step copies them. Not releasing." -f
            $missing.Count, $buildRoot, ($missing -join ", "))
    }

    if (Test-Path $PayloadDir) { Remove-Item $PayloadDir -Recurse -Force }
    New-Item -ItemType Directory -Path $PayloadDir -Force | Out-Null
    $bytes = 0
    foreach ($rel in $toCopy) {
        $dst = Join-Path $PayloadDir $rel
        $dstDir = Split-Path -Parent $dst
        if (-not (Test-Path $dstDir)) { New-Item -ItemType Directory -Path $dstDir -Force | Out-Null }
        Copy-Item -LiteralPath (Join-Path $buildRoot $rel) -Destination $dst -Force
        $bytes += (Get-Item -LiteralPath $dst).Length
    }
    Write-Host ("> Curated payload: shipped {0} allow-listed file(s), {1:N1} MB; left {2} build-only file(s), {3:N1} MB" -f
        $toCopy.Count, ($bytes / 1MB), $skipped, ($skippedBytes / 1MB)) -ForegroundColor DarkGray
}
