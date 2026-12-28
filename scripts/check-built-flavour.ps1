# Self-test for scripts/built-flavour.ps1. Run by test.ps1 on every full run
# (scripts/run-gates.mjs, Windows only); standalone:
#   pwsh -NoProfile -File scripts/check-built-flavour.ps1
#
# 1. Small files stand in for the exe: the channel comes from the marker, with
#    or without the updater's strings beside it. A direct build without
#    vendor\vpkc was once taken for a Steam build, so -NoBuild refused it.
# 2. run.ps1 and test.ps1 ask Get-BuiltFlavour and read no updater strings.
# 3. build\Release\Magerie.exe, when it is there, says the channel its
#    CMakeCache.txt was configured for.

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot "built-flavour.ps1")
$Failures = New-Object System.Collections.Generic.List[string]

$cases = @(
    @{ Name = "direct, no updater";        Text = "x magerie:channel=direct x";              Want = "direct" },
    @{ Name = "direct, with the updater";  Text = "vpkc Velopack magerie:channel=direct";    Want = "direct" },
    @{ Name = "Steam";                     Text = "x magerie:channel=steam x";               Want = "steam" },
    @{ Name = "no marker";                 Text = "vpkc Velopack";                           Want = "" },
    @{ Name = "both markers";              Text = "magerie:channel=direct magerie:channel=steam"; Want = "" }
)
$file = Join-Path ([System.IO.Path]::GetTempPath()) ("magerie-built-flavour-" + [guid]::NewGuid().ToString("N") + ".bin")
try {
    foreach ($c in $cases) {
        [System.IO.File]::WriteAllText($file, $c.Text)
        $got = Get-BuiltChannel $file
        if ($got -ne $c.Want) { $Failures.Add("$($c.Name): read as '$got', not '$($c.Want)'") }
    }
} finally { Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue }

foreach ($rel in "run.ps1", "test.ps1") {
    $text = Get-Content (Join-Path $RepoRoot $rel) -Raw
    if ($text -notmatch '(?m)^\s*\$\w+\s*=\s*Get-BuiltFlavour\b') { $Failures.Add("$rel does not ask Get-BuiltFlavour which flavour the built exe is") }
    if ($text -match 'Contains\("(vpkc|Velopack)"\)') { $Failures.Add("$rel reads the updater's strings to tell a Steam build: a direct build without vendor\vpkc has none either") }
}

$exe = Join-Path $RepoRoot "build\Release\Magerie.exe"
$cache = Join-Path $RepoRoot "build\CMakeCache.txt"
$seen = "no built exe to ask"
if ((Test-Path $exe) -and (Test-Path $cache)) {
    $want = if (Select-String -Path $cache -Pattern '^MAGERIE_STEAM_BUILD:BOOL=ON' -Quiet) { "steam" } else { "direct" }
    $got = Get-BuiltChannel $exe
    $seen = "the built exe says $got"
    if ($got -ne $want) { $Failures.Add("build\Release\Magerie.exe says '$got', and build\ is configured for '$want'") }
}

if ($Failures.Count) {
    foreach ($f in $Failures) { Write-Host "X $f" -ForegroundColor Red }
    exit 1
}
Write-Host "OK built-flavour: $($cases.Count) cases, run.ps1 and test.ps1 ask the exe, $seen" -ForegroundColor Green
exit 0
