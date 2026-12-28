# Self-test for test.ps1 -Filter with a comma list (#906). Run by test.ps1 on
# every full run; standalone:
#   pwsh -NoProfile -File scripts/check-test-ps1-filter.ps1
#
# PowerShell binds an unquoted -Filter a,b as an array, which a [string]
# parameter refuses: test.ps1 never started, and $LASTEXITCODE kept the
# previous command's value, so a caller checking it read green. Each case
# types its filter into a
# child shell's command line, so that shell's parser reads it as a person's
# would, and runs test.ps1 -JsOnly with an npm shim first on PATH. The shim
# logs its arguments and exits 99, so the run stops at the bundle build before
# anything builds or runs. The unquoted and the quoted list must both reach
# the build as the same comma list, in Windows PowerShell 5.1 and in
# PowerShell 7 (each one present). A first case calls the shim directly, so
# the shadowing itself is proved live.
#
# A long list (-Affected picks hundreds of files) must reach the build too:
# npm is npm.cmd, so its command line passes through cmd.exe, whose limit is
# 8191 characters, and 394 files once stopped -Affected there ("The command
# line is too long"). 400 names, on the one-bundle build and the sharded one
# (-Affected shards past 40 files), must arrive whole; the list goes by file
# (--filter-file), so the shim reads it from there.

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$TestPs1 = Join-Path $RepoRoot "test.ps1"
# test.ps1 runs ensure-js-deps first; under the shim an out-of-date
# js/node_modules would send its npm ci to the shim. Bring it in step first.
& node (Join-Path $PSScriptRoot "ensure-js-deps.mjs")
if ($LASTEXITCODE -ne 0) { Write-Host "X test.ps1 -Filter check: ensure-js-deps failed" -ForegroundColor Red; exit 1 }
$Work = Join-Path ([System.IO.Path]::GetTempPath()) ("magerie-filter-check-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $Work | Out-Null
$Log = Join-Path $Work "npm.log"
# Redirection first: "echo ... 1>>log" would read a trailing digit as a stream.
Set-Content -Path (Join-Path $Work "npm.cmd") -Value "@>>`"%MAGERIE_FILTER_CHECK_LOG%`" echo %*`r`n@exit /b 99`r`n" -NoNewline -Encoding ascii
$env:MAGERIE_FILTER_CHECK_LOG = $Log
# Each run below stops red and writes a verdict: here, not over the verdict of
# the run that started this check, whose green then read as red (#1477).
$OwnBuild = Join-Path $Work "build"
$env:MAGERIE_TEST_BUILD_DIR = $OwnBuild
$env:PATH = $Work + ";" + $env:PATH

$List = "graph-model,third-party-notices"
# 400 test file names, 13 600 characters as a comma list.
$Long = (1..400 | ForEach-Object { "long-filter-check-{0:d3}.test.tsx" -f $_ }) -join ","
$Failures = New-Object System.Collections.Generic.List[string]
$Shells = @(@("powershell", "pwsh") | Where-Object { Get-Command $_ -ErrorAction SilentlyContinue })

# The list a build call carries: the file --filter-file names, else --filter's.
function Get-BuildList([string]$call) {
    if ($call -match '--filter-file "?([^"]+?)"?(\s|$)') {
        if (-not (Test-Path $Matches[1])) { return "(no file $($Matches[1]))" }
        return ([System.IO.File]::ReadAllText($Matches[1])).Trim([char]0xFEFF).Trim()
    }
    if ($call -match '--filter (\S+)') { return $Matches[1] }
    return "(no list)"
}

# The checkout's files a run of test.ps1 writes before its bundle build: each
# one's write time and hash, or "none". A second run's own verdict (-slot<n>)
# is left out: it may end while this check runs.
function Get-RealFiles {
    foreach ($name in @("test-verdict.json", "test-filter.txt")) {
        $f = Join-Path $RepoRoot "build\$name"
        $is = if (Test-Path -LiteralPath $f) { "{0:o} {1}" -f (Get-Item -LiteralPath $f).LastWriteTimeUtc, (Get-FileHash -LiteralPath $f).Hash } else { "none" }
        "build\${name}: $is"
    }
}

# The npm calls a command made, one line each.
function Get-NpmCalls([string]$shell, [string]$command) {
    if (Test-Path $Log) { Remove-Item $Log -Force }
    & $shell -NoProfile -ExecutionPolicy Bypass -Command $command *> $null
    if (Test-Path $Log) { return , @(Get-Content $Log | ForEach-Object { $_.Trim() }) }
    return , @()
}

$RealBefore = @(Get-RealFiles)
try {
    if ($Shells.Count -eq 0) { $Failures.Add("neither powershell nor pwsh is on PATH") }
    foreach ($sh in $Shells) {
        $probe = Get-NpmCalls $sh "npm probe"
        if ($probe -notcontains "probe") {
            $Failures.Add(("{0}: the npm shim was not reached (calls: '{1}')" -f $sh, ($probe -join " | ")))
            continue
        }
        # name, command, the list, the build's mode (its --shards, or none)
        foreach ($case in @(
            @("-Filter $List", "& '$TestPs1' -JsOnly -Filter $List", $List, ""),
            @("-Filter '$List'", "& '$TestPs1' -JsOnly -Filter '$List'", $List, ""),
            @("-Filter <400 files>", "& '$TestPs1' -JsOnly -Serial -Filter '$Long'", $Long, ""),
            @("-Filter <400 files> -Parallel 4", "& '$TestPs1' -JsOnly -Parallel 4 -Filter '$Long'", $Long, "--shards 4")
        )) {
            $calls = Get-NpmCalls $sh $case[1]
            $build = @($calls | Where-Object { $_ -like "run build:test*" })
            $got = if ($build.Count -eq 1) { Get-BuildList $build[0] } else { "" }
            $shards = if ($build.Count -eq 1 -and $build[0] -match '--shards \d+') { $Matches[0] } else { "" }
            if ($build.Count -ne 1 -or $got -ne $case[2] -or $shards -ne $case[3]) {
                $why = if ($calls.Count -eq 0) { " (test.ps1 stopped before the build: a -Filter that fails to bind, or a command line past cmd.exe's limit, does that)" } else { "" }
                $seen = ($calls | ForEach-Object { if ($_.Length -gt 160) { $_.Substring(0, 160) + "..." } else { $_ } }) -join " | "
                $Failures.Add(("{0}, {1}: npm got '{2}' (its list {3} names{4}), want the list of {5} names{6}{7}" -f $sh, $case[0], $seen,
                    @($got -split ",").Count, $(if ($got -ne $case[2] -and $got) { ", not the list given" } else { "" }), @($case[2] -split ",").Count,
                    $(if ($case[3]) { " and $($case[3])" } else { "" }), $why))
            }
            # Liveness for the check below: this run did write a verdict.
            $own = @(Get-ChildItem -Path $OwnBuild -Filter "test-verdict*.json" -ErrorAction SilentlyContinue)
            if ($own.Count -eq 0) { $Failures.Add(("{0}, {1}: no verdict in this check's own folder" -f $sh, $case[0])) }
            $own | Remove-Item -Force
        }
    }
    $RealAfter = @(Get-RealFiles)
    for ($i = 0; $i -lt $RealBefore.Count; $i++) {
        if ($RealAfter[$i] -ne $RealBefore[$i]) { $Failures.Add(("this check wrote in the checkout's build folder (#1477): {0}, was {1}" -f $RealAfter[$i], $RealBefore[$i])) }
    }
} finally {
    Remove-Item -Recurse -Force $Work -ErrorAction SilentlyContinue
}

if ($Failures.Count -gt 0) {
    Write-Host "X test.ps1 -Filter: a comma list does not reach the bundle build as that list, or this check wrote outside its own folder" -ForegroundColor Red
    $Failures | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
    exit 1
}
Write-Host ("test.ps1 -Filter: the unquoted and the quoted comma list, and a list of 400 files, reach the bundle build as the same list ({0})" -f ($Shells -join ", "))
exit 0
