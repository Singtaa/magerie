# Self-test for the Windows release payload curation (scripts/windows-payload.ps1,
# #739). Run by test.ps1 on every full run; standalone:
#   pwsh -NoProfile -File scripts/check-windows-payload.ps1
#
# Builds synthetic build\Release trees in a temp dir (no build, no network, no
# release) and asserts what New-WindowsPayload ships from each. The payload is
# an ALLOW list: a file the release has not named must stop the release, not
# ride into every install (0.1.31's rehearsal nupkgs carried a stale
# magerie_stderr.txt that nothing in the tree writes).

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot "windows-payload.ps1")

$Work = Join-Path ([System.IO.Path]::GetTempPath()) ("magerie-payload-check-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$Failures = New-Object System.Collections.Generic.List[string]

function Add-File([string]$root, [string]$rel) {
    $p = Join-Path $root $rel
    New-Item -ItemType Directory -Path (Split-Path -Parent $p) -Force | Out-Null
    Set-Content -Path $p -Value $rel -NoNewline
}

function Get-RelFiles([string]$root) {
    $prefix = (Resolve-Path $root).Path.TrimEnd('\') + '\'
    @(Get-ChildItem $root -Recurse -File | ForEach-Object { $_.FullName.Substring($prefix.Length) } | Sort-Object)
}

# Every file the runtime needs, as the CMake POST_BUILD step lays it out. The
# copied repo trees come from the ship list's own $script:PayloadCopiedDirs,
# which check-payload-dirs.mjs holds to CMakeLists.txt.
$RepoCopied = @(foreach ($pair in $script:PayloadCopiedDirs) {
    $src = Join-Path $RepoRoot $pair[0]
    Get-ChildItem $src -Recurse -File | ForEach-Object { "$($pair[1])\" + $_.FullName.Substring($src.Length + 1) }
})
$Grains = @("paper.png", "graphite.jpg", "charcoal.jpg", "charcoal_coarse.jpg", "paint_cloud.png")
$Shippable = @("Magerie.exe", "magerie-route.exe", "AGENTS.txt", "THIRD-PARTY-NOTICES.txt", "conpty.dll", "OpenConsole.exe", "onnxruntime.dll", "DirectML.dll", "velopack_libc.dll") +
    @($script:PayloadDefaultShapes | ForEach-Object { "Resources\assets\brush-shapes\$_" }) +
    @($Grains | ForEach-Object { "Resources\assets\brush-grains\$_" }) +
    $RepoCopied
# What a dev box's build\Release also holds after builds and a test run.
$BuildOnly = @("Magerie.pdb", "quickjs.lib", "sqlite3.lib", "magerie-bundlec.exe", "magerie_test_output.txt",
    "teardown-trace.txt", "splatter-heart-ornaments.png", "brush-x-16s.png",
    "explore-screenshots\step-01.png", "Resources\bundle.js", "Resources\bundle.bin", "Resources\test-bundle.js",
    "Resources\assets\brush-shapes\fixture-only.png")

function New-BuildTree([string]$name, [string[]]$extra = @(), [string[]]$omit = @()) {
    $root = Join-Path $Work $name
    foreach ($rel in ($Shippable + $BuildOnly + $extra)) {
        if ($rel -notin $omit) { Add-File $root $rel }
    }
    $root
}

function Invoke-Curation([string]$build) {
    $payload = "$build-payload"
    New-WindowsPayload -BuildDir $build -PayloadDir $payload -RepoRoot $RepoRoot 6>$null | Out-Null
    $payload
}

function Assert-Refused([string]$label, [string]$build, [string]$mustName) {
    try {
        $payload = Invoke-Curation $build
    } catch {
        if ($_.Exception.Message -like "*$mustName*") {
            Write-Host "OK   $label"
        } else {
            $Failures.Add("$label`: refused, but the message does not name '$mustName': $($_.Exception.Message)")
        }
        return
    }
    $shipped = if (Get-ChildItem $payload -Recurse -File -Filter $mustName) { " and SHIPPED it" } else { "" }
    $Failures.Add("$label`: curation accepted the tree$shipped; it must refuse and name '$mustName'")
}

try {
    New-Item -ItemType Directory -Path $Work -Force | Out-Null

    # 1. A dev box's build tree: exactly the runtime files ship, every known
    #    build-only file stays behind. The JS bundle is the bytecode step's
    #    (bundle.bin is rebuilt from js\dist, bundle.js pruned and gated there).
    $payload = Invoke-Curation (New-BuildTree "clean")
    $got = @(Get-RelFiles $payload | Where-Object { $_ -notin "Resources\bundle.bin", "Resources\bundle.js" })
    $want = @($Shippable | Sort-Object)
    $extraShipped = @($got | Where-Object { $_ -notin $want })
    $missing = @($want | Where-Object { $_ -notin $got })
    if ($extraShipped.Count -eq 0 -and $missing.Count -eq 0) {
        Write-Host "OK   build tree after a test run ships exactly the runtime files ($($got.Count))"
    } else {
        $Failures.Add("clean tree: shipped non-runtime [$($extraShipped -join ', ')]; dropped runtime [$($missing -join ', ')]")
    }

    # 2. The 0.1.31 rehearsal: a stale file at the root nothing has named.
    Assert-Refused "a stray root file stops the release" (New-BuildTree "stray-root" -extra @("magerie_stderr.txt")) "magerie_stderr.txt"

    # 3. The same class one level down: Resources\ is not a free-for-all.
    Assert-Refused "a stray file under Resources stops the release" (New-BuildTree "stray-res" -extra @("Resources\notes.txt")) "notes.txt"

    # 4. An unknown runtime-looking file (a new DLL) must be added on purpose.
    Assert-Refused "an unlisted DLL stops the release" (New-BuildTree "new-dll" -extra @("newdep.dll")) "newdep.dll"

    # 5. Gutted trees: required runtime files missing.
    Assert-Refused "a tree without AGENTS.txt is refused" (New-BuildTree "no-agents" -omit @("AGENTS.txt")) "AGENTS.txt"
    Assert-Refused "a tree without the third-party notices is refused" (New-BuildTree "no-notices" -omit @("THIRD-PARTY-NOTICES.txt")) "THIRD-PARTY-NOTICES.txt"
    Assert-Refused "a tree missing a built-in brush shape is refused" (New-BuildTree "no-shape" -omit @("Resources\assets\brush-shapes\ink.jpg")) "ink.jpg"
} finally {
    if (Test-Path $Work) { Remove-Item $Work -Recurse -Force -ErrorAction SilentlyContinue }
}

if ($Failures.Count -gt 0) {
    Write-Host ""
    Write-Host "Release payload curation (scripts/windows-payload.ps1) is not an allow-list:"
    foreach ($f in $Failures) { Write-Host "FAIL $f" }
    Write-Host "Ship list and known build-only outputs live in scripts/windows-payload.ps1 (#739)."
    exit 1
}
exit 0
