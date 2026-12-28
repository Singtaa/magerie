# Magerie Test Runner (Windows)
#
# Sibling of test.sh. Keep flags and exit semantics aligned with the bash
# version so CI and habit muscle-memory carry over. If you add a flag to
# test.sh, add it here too.
#
# Usage: .\test.ps1 [options]
#
# Options:
#   -NoBuild              Skip C++ rebuild (use existing binary)
#   -Steam                Build and test the Steam channel (updater compiled out)
#   -JsOnly               Only rebuild JS test bundle (skip C++ build entirely)
#   -Filter "pattern"     Only run tests/suites whose TITLE contains pattern
#                         (case-insensitive), OR name test files exactly
#                         (-Filter graph-model, -Filter "a.test.tsx,b") to
#                         bundle and run just those files (file mode, ~1s).
#                         A filtered run is the FAST LANE: only tsc gates it;
#                         lint + the static check scripts are skipped.
#   -Gates                Run every gate on a filtered run too
#   -Affected             Run static checks and tests selected from changes since origin/main
#   -AffectedBase REF     Compare with another branch or commit
#   -Parallel N           Split tests into N shards, up to $ShardsAtOnce at a time
#   -Serial               One process, no shards (same as -Parallel 1)
#   -Shard i/N            Run shard i of a full N-shard run, alone: the same
#                         build and suite plan as -Parallel N, no other shard
#                         beside it (docs/merge-gate.md, the first step after
#                         a red full run). Takes no -Filter, -Parallel, -Serial
#                         or -Lane; like a filtered run, gates only with -Gates
#   -Repeat N             Run the filtered files N times, each a fresh process
#                         over the one bundle: "3x alone" in one call (matches
#                         test.sh --repeat, which also repeats a --shard; here
#                         it takes -Filter only). Prints each run's counts; the
#                         summary adds them up.
#   -Explore            Run explore tests with full output (AI agent exploration)
#   -Lane                 The FILTERED LANE: a run that may go beside a full
#                         suite in another checkout. Needs
#                         -Filter <test files> and -NoBuild; runs below normal
#                         priority; refuses files that bind a fixed test port
#                         (see LANE below).
#   -D3DDebug             D3D11 debug layer on (needs Graphics Tools); red on
#                         any ERROR / CORRUPTION, or a process without the
#                         layer. Slow: set MAGERIE_TEST_TIMEOUT for a full run
#   -Detach               Start the run (any flags above) as its own hidden
#                         process and return at once: prints its run id. Output
#                         in build\test-output\<id>\ (run.log, verdict.json)
#   -Status [-Id <id>] [-Wait <s>]
#                         The latest (or named) detached run: progress, or the
#                         verdict and its FAIL lines. -Wait polls up to <s>
#                         seconds for the end. Exits with the run's code, 3
#                         while it is still running
#   -Help, -h             Show this help message

[CmdletBinding()]
param(
    [switch]$NoBuild,
    # Steam channel (#555/#612): who ships updates. Pairs with run.ps1 -Steam
    # and test.sh --steam.
    [switch]$Steam,
    [switch]$JsOnly,
    [string[]]$Filter = @(),
    [int]$Parallel = 0,
    # One process, no shards (matches test.sh --serial).
    [switch]$Serial,
    # One shard of a full run, alone: "i/N" (matches test.sh --shard).
    [string]$Shard = "",
    # The filtered files N times, a fresh process each (matches test.sh --repeat).
    [int]$Repeat = 1,
    [switch]$Explore,
    # Force lint + every static check on a filtered run (matches test.sh --gates).
    [switch]$Gates,
    # The filtered lane beside a full suite (matches test.sh --lane).
    [switch]$Lane,
    # The test files nearest this branch's changes (matches test.sh --affected).
    [switch]$Affected,
    [string]$AffectedBase = "",
    [switch]$D3DDebug,
    # A run outside the caller's tool call (see DETACHED RUN below).
    [switch]$Detach,
    [switch]$Status,
    [string]$Id = "",
    [int]$Wait = 0,
    # Internal: the supervisor process -Detach starts.
    [string]$DetachedTo = "",
    [Alias("h")]
    [switch]$Help
)

# An unquoted list, -Filter a,b, binds as an array, which a [string] -Filter
# refused: test.ps1 never started and $LASTEXITCODE kept the previous
# command's 0, so a caller read green (#906). Join it into the list the quoted
# form gives. The lane re-launch forwards $PSBoundParameters, so the bound
# value takes the joined form too.
[string]$Filter = $Filter -join ","
if ($PSBoundParameters.ContainsKey("Filter")) { $PSBoundParameters["Filter"] = $Filter }

# The shards of a full run, and of an -Affected run with many files. Eight on
# Windows, four on the Mac (test.sh). On main f52ea3390 the four Windows shards
# took 509, 521, 475 and 539 s against the 600 s cut, so five (#1272); on main
# 2288ee749 (29 Nov) the five summed 576 s a shard with the PC's peer load
# beside them, and on 5c4d364e0 every shard ran out, so six; on 18500b3f2 (24
# Dec) the suites took 4078 s, more than six cuts hold, and four healthy shards
# were cut, so eight.
# The cut stays, since it is what catches a hang.
# A red shard is rerun with the same count: a different count changes the plan.
$FullShards = 8
# How many of them run at once. Six at once ran this PC out of its 600 s on
# healthy tests (full5 to full7b, 21 Dec: 0 failed, 1 to 3 shards cut), so a
# run of more shards goes in waves, each with its own cut.
# The verdict is green only when every wave of the one run is, on one build.
# MAGERIE_SHARDS_AT_ONCE: fewer, beside a neighbour that needs the memory.
$ShardsAtOnce = 3
if ($env:MAGERIE_SHARDS_AT_ONCE) { $ShardsAtOnce = [math]::Max(1, [int]$env:MAGERIE_SHARDS_AT_ONCE) }

$ErrorActionPreference = "Stop"

# Resolve script directory
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
# Every process this run starts inherits a quiet error mode: a missing DLL
# fails the launch, never a "System Error" box on the person's desktop.
. (Join-Path $ScriptDir "scripts\quiet-error-mode.ps1")
$null = Set-QuietErrorMode
$BuildDir  = Join-Path $ScriptDir "build"
# A self-test that runs this script keeps the run's files (verdict, filter
# list, logs) out of the real build\ (#1477, scripts\check-test-ps1-filter.ps1).
# With -JsOnly only, which builds nothing native there.
if ($JsOnly -and $env:MAGERIE_TEST_BUILD_DIR) { $BuildDir = $env:MAGERIE_TEST_BUILD_DIR }
$JsDir     = Join-Path $ScriptDir "js"

# The temp root every step and test process inherits, chosen here, not taken
# from the launcher (#985, as test.sh does): the MCP path jail refuses a
# hidden path component, so tests whose fixtures live under magerie.fs.tempDir
# pass or fail on whether the launching session's %TEMP% sits under a dot
# folder (an agent host's ~\.claude\...). The per-user temp dir is what an
# Explorer or Terminal launch gets; each test process still makes its own
# magerie-test-<pid> folder under it (#697).
$UserTemp = [Environment]::GetEnvironmentVariable("TEMP", "User")
if (-not $UserTemp -or -not (Test-Path -LiteralPath $UserTemp -PathType Container)) { $UserTemp = Join-Path $env:LOCALAPPDATA "Temp" }
$env:TEMP = $UserTemp
$env:TMP  = $UserTemp

if ($Help) {
    Write-Host "Magerie Test Runner (Windows)"
    Write-Host ""
    Write-Host "Usage: .\test.ps1 [options]"
    Write-Host ""
    Write-Host "Options:"
    Write-Host "  -NoBuild              Skip C++ rebuild (use existing binary)"
    Write-Host "  -Steam                Build and test the Steam channel (updater compiled out)"
    Write-Host "  -JsOnly               Only rebuild JS test bundle (skip C++ build entirely)"
    Write-Host "  -Filter `"pattern`"     Only run tests/suites whose title contains pattern, OR"
    Write-Host "                        name test files exactly to run just those files (~1s)"
    Write-Host "  -Gates                Run lint + every static check on a filtered run too"
    Write-Host "  -Parallel N           Run N test shards, up to $ShardsAtOnce at a time."
    Write-Host "                        Defaults to $FullShards for a full run and 1 for a filtered run."
    Write-Host "  -Serial               One process, no shards (same as -Parallel 1)"
    Write-Host "  -Shard i/N            Shard i of a full N-shard run, alone (same plan as -Parallel N)"
    Write-Host "  -Repeat N             Run the -Filter files N times, a fresh process each, over one bundle"
    Write-Host "  -Explore             Run explore tests with full output"
    Write-Host "  -Affected             Run static checks and tests selected from changes since origin/main"
    Write-Host "  -AffectedBase REF     Compare with another branch or commit"
    Write-Host "  -Lane                 Filtered lane beside ANOTHER session's full suite: needs -Filter <files>"
    Write-Host "                        and -NoBuild; below normal priority; refuses port-binding files."
    Write-Host "                        In your own claimed slot, run plain -Filter instead"
    Write-Host "  -D3DDebug             D3D11 debug layer on; red on any ERROR / CORRUPTION message"
    Write-Host "                        (needs Graphics Tools; set MAGERIE_TEST_TIMEOUT for a full run)"
    Write-Host "  -Detach               Start the run as its own hidden process; returns at once with a run id"
    Write-Host "  -Status [-Id <id>] [-Wait <s>]"
    Write-Host "                        A detached run's progress or verdict; exit = the run's code, 3 = running"
    Write-Host "  -Help, -h             Show this help message"
    Write-Host ""
    Write-Host "Examples:"
    Write-Host "  .\test.ps1 -Filter graph-model        Run js/tests/graph-model.test.tsx (file mode)"
    Write-Host "  .\test.ps1 -Filter `"Graph Model`"      Run suites/tests whose title matches"
    Write-Host "  .\test.ps1 -Filter foo -Gates         Filtered run with every gate"
    Write-Host "  .\test.ps1 -Serial                    Full run in one process"
    Write-Host "  .\test.ps1 -Shard 3/$FullShards                 Rerun shard 3 of a full run on its own"
    Write-Host "  .\test.ps1 -Detach                    Full run outside the tool call; then:"
    Write-Host "  .\test.ps1 -Status -Wait 500          its verdict, waiting up to 500 s"
    exit 0
}

# DETACHED RUN: a full verdict (build, shards, gates) can outrun an agent's
# 600 s tool call, and a background tool call starves the Windows TUI. -Detach
# hands the run to a hidden supervisor (this script with -DetachedTo) and
# returns. The supervisor runs it with stdout and stderr in run.log /
# stderr.log (every process it starts inherits them), then copies the run's
# build\test-verdict.json to verdict.json. -Status reads them back. No test.sh
# twin: a Mac agent can background a call.
$TestOutputRoot = Join-Path $BuildDir "test-output"
function Read-RunInfo([string]$dir) {
    $f = Join-Path $dir "run.json"
    if (Test-Path $f) { return Get-Content $f -Raw | ConvertFrom-Json }
    return $null
}
function Test-SupervisorAlive($info) {
    if (-not $info) { return $false }
    $p = Get-Process -Id $info.pid -ErrorAction SilentlyContinue
    return [bool]($p -and $p.StartTime.ToUniversalTime().Ticks -eq [int64]$info.startTicks)
}
if (($Id -or $Wait) -and -not $Status) {
    Write-Host "X -Id and -Wait go with -Status." -ForegroundColor Red
    exit 2
}
if ($Detach -or $DetachedTo) {
    if ($Status) {
        Write-Host "X -Status reads a detached run; it takes no -Detach." -ForegroundColor Red
        exit 2
    }
    $runArgs = @()
    foreach ($k in $PSBoundParameters.Keys) {
        if (@("Detach", "DetachedTo", "Id", "Wait") -contains $k) { continue }
        $v = $PSBoundParameters[$k]
        if ($v -is [System.Management.Automation.SwitchParameter]) {
            if ($v.IsPresent) { $runArgs += "-$k" }
        } else {
            $runArgs += @("-$k", "$v")
        }
    }
    $quote = { param($a) '"{0}"' -f ($a -replace '"', '\"') }
}
if ($Detach) {
    $Id = Get-Date -Format "yyyyMMdd-HHmmss"
    $runDir = Join-Path $TestOutputRoot $Id
    for ($n = 2; Test-Path $runDir; $n++) { $runDir = Join-Path $TestOutputRoot "$Id-$n" }
    $Id = Split-Path -Leaf $runDir
    New-Item -ItemType Directory -Force $runDir | Out-Null
    $supArgs = @("-NoProfile", "-File", $PSCommandPath, "-DetachedTo", $runDir) + $runArgs
    $sup = Start-Process (Get-Process -Id $PID).Path -WindowStyle Hidden -PassThru `
        -ArgumentList ($supArgs | ForEach-Object { & $quote $_ })
    [ordered]@{
        id = $Id; args = ($runArgs -join " "); pid = $sup.Id
        startTicks = $sup.StartTime.ToUniversalTime().Ticks; started = (Get-Date).ToString("o")
    } | ConvertTo-Json | Set-Content (Join-Path $runDir "run.json") -Encoding utf8
    Write-Host ("> Detached run {0} (pid {1}): .\test.ps1 {2}" -f $Id, $sup.Id, ($runArgs -join " ")) -ForegroundColor Blue
    Write-Host ("  log:     {0}" -f (Join-Path $runDir "run.log"))
    Write-Host ("  verdict: .\test.ps1 -Status -Id {0} -Wait 500" -f $Id)
    exit 0
}
if ($DetachedTo) {
    $log = Join-Path $DetachedTo "run.log"
    $t0 = Get-Date
    # UTF-8 to the log: the summary's marks are not in the OEM code page.
    $env:MAGERIE_TEST_DETACHED = "1"
    $run = Start-Process (Get-Process -Id $PID).Path -NoNewWindow -Wait -PassThru `
        -RedirectStandardOutput $log -RedirectStandardError (Join-Path $DetachedTo "stderr.log") `
        -ArgumentList ((@("-NoProfile", "-File", $PSCommandPath) + $runArgs) | ForEach-Object { & $quote $_ })
    $code = $run.ExitCode
    $info = Read-RunInfo $DetachedTo
    $info | Add-Member exitCode $code
    $info | Add-Member seconds ([int]((Get-Date) - $t0).TotalSeconds)
    $info | ConvertTo-Json | Set-Content (Join-Path $DetachedTo "run.json") -Encoding utf8
    # Last: -Status takes verdict.json as the end. It is the run's own
    # build\test-verdict.json; none = the run died first.
    $runVerdict = Join-Path $BuildDir "test-verdict.json"
    $verdictOut = Join-Path $DetachedTo "verdict.json"
    if ((Test-Path $runVerdict) -and (Get-Item $runVerdict).LastWriteTime -ge $t0) {
        Copy-Item $runVerdict "$verdictOut.tmp"
        Move-Item "$verdictOut.tmp" $verdictOut
    } else {
        $mode = if ($Shard) { "shard" } elseif ($Filter) { "filtered" } else { "full" }
        $nodeArgs = @((Join-Path $ScriptDir "scripts\run-verdict.mjs"), "test", "--out", $verdictOut, "--mode", $mode,
            "--parallel", "$Parallel", "--repeat", "$Repeat")
        if ($Shard) { $nodeArgs += @("--shard", $Shard) }
        if ($Filter) { $nodeArgs += @("--filter", $Filter) }
        & node @nodeArgs --reason aborted "message=died before writing a verdict" "code=$code" | Out-Null
    }
    exit $code
}
if ($Status) {
    $runDir = if ($Id) { Join-Path $TestOutputRoot $Id } else {
        Get-ChildItem $TestOutputRoot -Directory -ErrorAction SilentlyContinue |
            Sort-Object Name | Select-Object -Last 1 -ExpandProperty FullName
    }
    if (-not $runDir -or -not (Test-Path $runDir)) {
        Write-Host ("X No detached run{0} in {1}." -f $(if ($Id) { " $Id" } else { "" }), $TestOutputRoot) -ForegroundColor Red
        exit 2
    }
    $info = Read-RunInfo $runDir
    $verdictFile = Join-Path $runDir "verdict.json"
    $log = Join-Path $runDir "run.log"
    $tWait = Get-Date
    while (-not (Test-Path $verdictFile) -and (Test-SupervisorAlive $info) -and ((Get-Date) - $tWait).TotalSeconds -lt $Wait) {
        Start-Sleep -Seconds 2
    }
    $name = Split-Path -Leaf $runDir
    if (Test-Path $verdictFile) {
        $v = Get-Content $verdictFile -Raw | ConvertFrom-Json
        $info = Read-RunInfo $runDir
        $code = if ($null -ne $info.exitCode) { [int]$info.exitCode } elseif ($v.green) { 0 } else { 1 }
        $color = if ($v.green) { "Green" } else { "Red" }
        Write-Host ("> {0}: {1} (exit {2}) in {3} s at {4}{5}: .\test.ps1 {6}" -f $name, $(if ($v.green) { "GREEN" } else { "RED" }),
            $code, $info.seconds, $v.sha, $(if ($v.dirty) { " (dirty)" } else { "" }), $info.args) -ForegroundColor $color
        $c = $v.counts
        if ($c -and ($v.green -or $c.passed + $c.failed + $c.skipped -gt 0)) {
            Write-Host ("  {0} passed, {1} failed, {2} skipped" -f $c.passed, $c.failed, $c.skipped)
        }
        # aborted carries only a code: the run's own words are its X lines.
        if (@($v.reasons | Where-Object { $_.kind -eq "aborted" }).Count) {
            Get-Content $log -Encoding utf8 -ErrorAction SilentlyContinue | Where-Object { $_ -match '^X ' } |
                Select-Object -Unique -First 5 | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
        }
        foreach ($r in $v.reasons) {
            if ($r.kind -eq "tests") {
                foreach ($t in $r.failed) {
                    $where = (@($t.file, $t.suite, $t.name) | Where-Object { $_ }) -join " > "
                    $times = if ($t.times) { " (x$($t.times))" } else { "" }
                    Write-Host "  FAIL: $where$times" -ForegroundColor Red
                    if ($t.message) { Write-Host "        $(($t.message -split "`n")[0])" -ForegroundColor Red }
                }
                continue
            }
            $fields = ($r.PSObject.Properties | Where-Object { $_.Name -ne "kind" } | ForEach-Object {
                "{0}={1}" -f $_.Name, $(if ($_.Value -is [string] -or $_.Value -is [ValueType]) { $_.Value } else { $_.Value | ConvertTo-Json -Compress -Depth 4 })
            }) -join " "
            Write-Host "  $($r.kind): $fields" -ForegroundColor Red
        }
        Write-Host "  verdict: $verdictFile"
        Write-Host "  log: $log"
        exit $code
    }
    if (Test-SupervisorAlive $info) {
        $secs = [int]((Get-Date) - [datetime]$info.started).TotalSeconds
        Write-Host ("> {0}: running for {1} s (pid {2}): .\test.ps1 {3}" -f $name, $secs, $info.pid, $info.args) -ForegroundColor Blue
        Get-Content $log -Tail 5 -Encoding utf8 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  $_" }
        exit 3
    }
    Write-Host ("X {0}: its supervisor is gone and left no verdict. Log tail:" -f $name) -ForegroundColor Red
    Get-Content $log -Tail 15 -Encoding utf8 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  $_" }
    exit 1
}
if ($env:MAGERIE_TEST_DETACHED -eq "1") {
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
}

# The verdict as data for the merge (scripts\run-verdict.mjs). Every exit
# writes one (Exit-Run, the trap), so a file from an earlier run never stands
# in for this one. Matches test.sh.
$VerdictFile = Join-Path $BuildDir "test-verdict.json"
Remove-Item $VerdictFile -Force -ErrorAction SilentlyContinue
$script:verdictReasons = @()
$script:verdictMode = ""
$script:verdictInput = ""
# Shard runs only: how many waves the run needs, and each one that ran.
$script:waveCount = 0
$script:verdictWaves = @()
$script:waveBuilds = @()
$script:verdictDone = $false
$script:verdictNote = ""
$script:testStepStarted = $false
function Add-RunReason {
    param([Parameter(ValueFromRemainingArguments)][string[]]$Fields)
    $script:verdictReasons += @("--reason") + $Fields
}
# The SUITE RED line's words, then the verdict file's reason (kind, fields).
function Add-Red {
    param([string]$Words, [Parameter(ValueFromRemainingArguments)][string[]]$Fields)
    $script:redReasons += $Words
    Add-RunReason @Fields
}
function Write-RunVerdict {
    $script:verdictDone = $true
    $mode = if ($script:verdictMode) { $script:verdictMode } elseif ($Shard) { "shard" } elseif ($Filter) { "filtered" } else { "full" }
    $nodeArgs = @((Join-Path $ScriptDir "scripts\run-verdict.mjs"), "test", "--out", $VerdictFile, "--mode", $mode,
        "--parallel", "$Parallel", "--repeat", "$Repeat")
    if ($Shard) { $nodeArgs += @("--shard", $Shard) }
    if ($Filter) {
        # By file: -Affected can pick over a thousand files, more than a
        # Windows command line holds.
        [System.IO.File]::WriteAllText("$VerdictFile.filter.txt", $Filter)
        $nodeArgs += @("--filter-file", "$VerdictFile.filter.txt")
    }
    if ($script:verdictInput) { $nodeArgs += @("--input", $script:verdictInput) }
    if ($script:waveCount) { $nodeArgs += @("--waves", "$($script:waveCount)") + $script:verdictWaves }
    $nodeArgs += $script:verdictReasons
    & node @nodeArgs
    $script:verdictNote = if ($LASTEXITCODE -eq 0) { "  verdict: build/test-verdict.json" } else { "  (verdict not written)" }
}
# A red run's log outlives the next run (#964): the next test.ps1 rewrites
# magerie_test_output.txt, which holds every -Repeat run and every shard, and
# in test mode the binary's own stderr too (WinMain.cpp, #663). So the log,
# any shard log a cut-short run left unmerged, and the verdict are copied to
# build\test-logs\red\<time>; the newest 20 copies stay. A copy that fails
# never changes the run's exit.
function Save-RedLogs {
    # Before the test step the logs on disk are the last run's, not this one's.
    if (-not $script:testStepStarted) { return }
    try {
        $logs = @(@($OutputFile) + @($shardLogs) | Where-Object { $_ -and (Test-Path -LiteralPath $_) })
        if ($logs.Count -eq 0) { return }
        $files = $logs + @(@($VerdictFile) | Where-Object { Test-Path -LiteralPath $_ })
        $redRoot = Join-Path $BuildDir "test-logs\red"
        $redDir = Join-Path $redRoot ("{0:yyyyMMdd-HHmmss}" -f (Get-Date))
        New-Item -ItemType Directory -Path $redDir -Force | Out-Null
        $files | ForEach-Object { Copy-Item -LiteralPath $_ -Destination $redDir }
        Get-ChildItem $redRoot -Directory | Sort-Object Name -Descending | Select-Object -Skip 20 |
            Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
        Write-Host ("This red run's logs, kept past the next run: {0}" -f $redDir) -ForegroundColor Yellow
    } catch {
        Write-Host ("  (the red run's logs were not kept: {0})" -f $_.Exception.Message) -ForegroundColor Yellow
    }
}
# A run that stops before its verdict line is red with what it knew.
function Exit-Run([int]$Code) {
    if (-not $script:verdictDone) {
        if ($script:verdictReasons.Count -eq 0) { Add-RunReason aborted "code=$Code" }
        Write-RunVerdict
        Write-Host $script:verdictNote.Trim()
        # A run that stopped having counted no test judged nothing: its last
        # line says no verdict, not a red of the tree (31 Oct, a 0/0/0 full).
        try {
            $v = Get-Content $VerdictFile -Raw | ConvertFrom-Json
            if ($v.ranNothing) {
                Write-Host ("X NO VERDICT (exit {0}): ran nothing ({1})" -f $Code, ((@($v.reasons) | ForEach-Object { $_.kind }) -join ", ")) -ForegroundColor Red
            }
        } catch {}
    }
    if ($Code -ne 0) { Save-RedLogs }
    Remove-PortSlot
    exit $Code
}
trap {
    if (-not $script:verdictDone) {
        Add-RunReason aborted ("message={0}" -f $_.Exception.Message)
        Write-RunVerdict
        Write-Host $script:verdictNote.Trim()
    }
    Remove-PortSlot
    break
}

# A test port slot for this run (js/tests/ports.ts; test.sh's twin): a second
# run on this machine (another checkout, a filtered run beside a full) takes
# the next slot, and its suites bind the table moved by
# MAGERIE_TEST_PORT_OFFSET, so two runs never fight over a port. A slot is a
# directory under %TEMP%\magerie-test-port-slots holding its owner's pid and
# start time (Windows hands a dead process's pid out again soon); one whose
# owner is gone is taken over. Slot 0 is the table as written.
$script:portSlotDir = ""
# The offset this run exported goes with its slot: a caller that runs test.ps1
# in its own process (& .\test.ps1, twice in one lane) would otherwise hand
# it to its next run, which would then skip its claim.
function Remove-PortSlot {
    if ($script:portSlotDir) {
        Remove-Item -LiteralPath $script:portSlotDir -Recurse -Force -ErrorAction SilentlyContinue
        $script:portSlotDir = ""
        Remove-Item Env:MAGERIE_TEST_PORT_OFFSET -ErrorAction SilentlyContinue
    }
}
function Test-SlotOwnerAlive([string]$Dir) {
    try {
        $line = (Get-Content -LiteralPath (Join-Path $Dir "pid") -Raw -ErrorAction Stop).Trim()
        $parts = $line -split " "
        $p = Get-Process -Id ([int]$parts[0]) -ErrorAction Stop
        return $parts.Count -lt 2 -or $p.StartTime.ToUniversalTime().Ticks -eq [long]$parts[1]
    } catch { return $false }
}
if (-not $env:MAGERIE_TEST_PORT_OFFSET) {
    $slotRoot = Join-Path ([IO.Path]::GetTempPath()) "magerie-test-port-slots"
    New-Item -ItemType Directory -Path $slotRoot -Force | Out-Null
    $self = Get-Process -Id $PID
    foreach ($n in 0..4) {
        $d = Join-Path $slotRoot "slot-$n"
        # New-Item fails on a directory that exists: the claim is atomic.
        $claimed = $false
        try { New-Item -ItemType Directory -Path $d -ErrorAction Stop | Out-Null; $claimed = $true } catch {}
        if (-not $claimed) {
            if (Test-SlotOwnerAlive $d) { continue }
            Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
            try { New-Item -ItemType Directory -Path $d -ErrorAction Stop | Out-Null } catch { continue }
        }
        Set-Content -LiteralPath (Join-Path $d "pid") -Value ("{0} {1}" -f $PID, $self.StartTime.ToUniversalTime().Ticks) -NoNewline
        $script:portSlotDir = $d
        $env:MAGERIE_TEST_PORT_OFFSET = "$($n * 10000)"
        break
    }
    if (-not $script:portSlotDir) {
        Write-Host ("X all 5 test port slots in {0} are held by live runs: wait for one, or set MAGERIE_TEST_PORT_OFFSET" -f $slotRoot) -ForegroundColor Red
        Exit-Run 2
    }
    if ($env:MAGERIE_TEST_PORT_OFFSET -ne "0") {
        Write-Host ("> Test port slot {0} (another run holds slot 0): ports +{1}" -f ($script:portSlotDir -replace '.*-', ''), $env:MAGERIE_TEST_PORT_OFFSET) -ForegroundColor Cyan
    }
}
# A run on a slot past 0 runs beside another one, maybe from this checkout:
# it keeps its own log, verdict, last-run copy, shard logs and bundle copy
# (-slot<n>). Slot 0 keeps the names every doc and script reads.
$SlotTag = ""
if ($env:MAGERIE_TEST_PORT_OFFSET -and $env:MAGERIE_TEST_PORT_OFFSET -ne "0") {
    $SlotTag = "-slot{0}" -f ([int]$env:MAGERIE_TEST_PORT_OFFSET / 10000)
    $VerdictFile = Join-Path $BuildDir ("test-verdict{0}.json" -f $SlotTag)
    Remove-Item $VerdictFile -Force -ErrorAction SilentlyContinue
}
# `-Explore` implies `-Filter explore` (matches test.sh)
if ($Explore -and -not $Filter) { $Filter = "explore" }

# -Shard i/N: one shard of a full N-shard run, alone (docs/merge-gate.md: the
# first step on a red full run; matches test.sh --shard). The same build and
# plan as the full run (build.js --shards N), so the shard holds the same
# suites in the same order, and it runs through the same launcher, deadline,
# log merge and plan check as one shard of -Parallel N; only the other shards
# are not running beside it. Like a filtered run it is PARTIAL: it keeps no
# suite times, the full-run-only guards stay off, and the gates run only with
# -Gates.
# The affected test selector imports packages from js/node_modules.
function Install-JsDependencies {
    & node (Join-Path $ScriptDir "scripts\ensure-js-deps.mjs")
    if ($LASTEXITCODE -ne 0) { Add-RunReason setup "message=js/node_modules (scripts\ensure-js-deps.mjs)"; Exit-Run 1 }
}

if ($AffectedBase) { $Affected = [switch]$true }
if ($Affected) {
    if ($Filter -or $Shard -or $Explore) {
        Write-Host "X -Affected picks the files itself: it takes no -Filter, -Shard or -Explore." -ForegroundColor Red
        Exit-Run 2
    }
    Install-JsDependencies
    $base = if ($AffectedBase) { $AffectedBase } else { "origin/main" }
    $sel = @{}
    foreach ($line in (& node (Join-Path $ScriptDir "scripts\affected-tests.mjs") --shell --base $base)) {
        if ($line -match '^(AFFECTED_[A-Z]+)=(.*)$') { $sel[$Matches[1]] = $Matches[2] }
    }
    if ($LASTEXITCODE -ne 0 -or -not $sel.ContainsKey("AFFECTED_MODE")) {
        Write-Host "X -Affected: scripts\affected-tests.mjs failed (above)." -ForegroundColor Red
        Exit-Run 2
    }
    if ($sel["AFFECTED_GATES"] -eq "1") { $Gates = [switch]$true }
    if ($sel["AFFECTED_MODE"] -eq "all") {
        Write-Host "> This change needs the full test suite. Run .\test.ps1" -ForegroundColor Yellow
        Exit-Run 3
    }
    if ($sel["AFFECTED_MODE"] -eq "none") {
        Write-Host "> No tests selected. Running static checks only." -ForegroundColor Cyan
        Write-Host "No native code was built or tested. To check changes under src/, run .\test.ps1"
        # Its verdict is the gates' own, green or red (matches test.sh).
        $script:verdictMode = "gates"
        $dir = Join-Path $BuildDir "gates-affected"
        Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
        New-Item -ItemType Directory -Force $dir | Out-Null
        node (Join-Path $ScriptDir "scripts\run-gates.mjs") run --dir $dir --phase pre-build *>&1 | Out-File -FilePath (Join-Path $dir "run.log") -Encoding utf8
        node (Join-Path $ScriptDir "scripts\run-gates.mjs") report --dir $dir --style ps1 --phase pre-build
        if ($LASTEXITCODE -eq 0) {
            Write-RunVerdict
            Write-Host ("OK GATES GREEN (no test file to run){0}" -f $script:verdictNote) -ForegroundColor Green
            Exit-Run 0
        }
        foreach ($r in (Get-Content (Join-Path $dir "red") -ErrorAction SilentlyContinue)) { Add-Red $r gate "label=$r" }
        Exit-Run 1
    }
    $Filter = $sel["AFFECTED_FILES"]
    Write-Host ("> -Affected: {0} test file(s) near this branch's changes (scripts\affected-tests.mjs --why <file> says why)" -f $sel["AFFECTED_COUNT"]) -ForegroundColor Cyan
    # Many files: shards, as a full would (file mode shards since build.js --shards takes a list).
    if ($Parallel -eq 0 -and -not $Serial -and -not $Lane -and [int]$sel["AFFECTED_COUNT"] -gt 40) { $Parallel = $FullShards }
}

$Partial = [bool]$Filter
$ShardIndex = -1
$ShardCount = 0
if ($Shard) {
    if ($Shard -notmatch '^([1-9][0-9]*)/([1-9][0-9]*)$' -or [bigint]$Matches[1] -gt [bigint]$Matches[2]) {
        Write-Host ("X -Shard takes i/N with 1 <= i <= N (got `"{0}`"), e.g. -Shard 3/4." -f $Shard) -ForegroundColor Red
        Exit-Run 2
    }
    $ShardIndex = [int]$Matches[1] - 1
    $ShardCount = [int]$Matches[2]
    if ($Filter -or $Serial -or $PSBoundParameters.ContainsKey("Parallel") -or $Lane) {
        Write-Host "X -Shard runs one shard of the full plan: it takes no -Filter, -Parallel, -Serial or -Lane." -ForegroundColor Red
        Exit-Run 2
    }
    $Partial = $true
}

# -Repeat N: the filtered files, N fresh processes, one bundle (matches
# test.sh --repeat). A full run repeats as N separate .\test.ps1 calls.
if ($Repeat -lt 1 -or $Repeat -gt 99) {
    Write-Host ("X -Repeat takes a whole number of runs from 1 to 99 (got {0})." -f $Repeat) -ForegroundColor Red
    Exit-Run 2
}
if ($Repeat -gt 1) {
    if (-not $Filter) {
        Write-Host "X -Repeat needs -Filter <files>: it repeats a filtered run, not the whole suite or a -Shard." -ForegroundColor Red
        Exit-Run 2
    }
    if ($Parallel -gt 1) {
        Write-Host ("X -Repeat runs one process at a time: it takes no -Parallel {0}." -f $Parallel) -ForegroundColor Red
        Exit-Run 2
    }
}

# LANE: one filtered run may go beside a full suite on this box. Rule set
# 2026-10-10 from measurement on the Windows box (RTX 3080, main 32c47dda):
# a full -Parallel 4 run alone took 167 s, 11760 passed; with a below-normal
# filtered video + kernel-parity loop beside it, twice, 176 s and 179 s, all
# green, the lane 8/8 green each time. Never two full suites at once (the Mac
# measured those red), and no build beside one.
# The lane must not take a resource the suite takes too: the
# fixed ports in js/tests/ports.ts, which js/build.js refuses in a lane bundle
# (MAGERIE_TEST_LANE=1; it sees every module the bundle imports). This block
# pins the rest: files only, no build, one process, its own checkout, below
# normal priority.
if ($Lane) {
    if (-not $Filter) {
        Write-Host "X -Lane needs -Filter naming test files: the lane runs files, never the whole suite." -ForegroundColor Red
        Exit-Run 2
    }
    if (-not $NoBuild) {
        Write-Host "X -Lane needs -NoBuild: a lane runs beside another session's suite, and no build may run beside one. In your own claimed slot, drop -Lane and run plain -Filter (it builds)." -ForegroundColor Red
        Exit-Run 2
    }
    if ($Parallel -gt 1) {
        Write-Host ("X -Lane is one process: -Parallel {0} would take cores from the suite beside it." -f $Parallel) -ForegroundColor Red
        Exit-Run 2
    }
    # The lane and the suite beside it must be different checkouts: one
    # checkout's runs share js/dist, Resources\bundle.js and the test log.
    # A lane run that just ended can leave its harness exiting for a moment,
    # so back-to-back lane runs wait up to 10 s for it before refusing.
    for ($i = 0; $i -lt 20; $i++) {
        $live = @(Get-Process Magerie -ErrorAction SilentlyContinue | Where-Object {
            $_.Path -and $_.Path.StartsWith($BuildDir + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)
        })
        if ($live.Count -eq 0) { break }
        Start-Sleep -Milliseconds 500
    }
    if ($live.Count -gt 0) {
        Write-Host ("X -Lane: this checkout's build is running (pid {0}). Run the lane from another checkout." -f (($live | ForEach-Object Id) -join ", ")) -ForegroundColor Red
        Exit-Run 2
    }
    if ($env:MAGERIE_TEST_LANE -ne "1") {
        # Run the lane in a child pwsh: below normal priority and
        # MAGERIE_TEST_LANE must not outlive the run in the caller's shell
        # (.\test.ps1 runs IN that shell, so setting them here would leave the
        # next full run in it at below normal and refused as a lane).
        $fwd = @("-NoProfile", "-File", $PSCommandPath)
        foreach ($k in $PSBoundParameters.Keys) {
            $v = $PSBoundParameters[$k]
            if ($v -is [System.Management.Automation.SwitchParameter]) {
                if ($v.IsPresent) { $fwd += "-$k" }
            } else {
                $fwd += @("-$k", "$v")
            }
        }
        $psi = [System.Diagnostics.ProcessStartInfo]::new((Get-Process -Id $PID).Path)
        foreach ($a in $fwd) { $psi.ArgumentList.Add($a) }
        $psi.UseShellExecute = $false
        $psi.Environment["MAGERIE_TEST_LANE"] = "1"
        $child = [System.Diagnostics.Process]::Start($psi)
        $child.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::BelowNormal
        $child.WaitForExit()
        exit $child.ExitCode
    }
    # In the child: below normal for this script and everything it starts
    # (npm, node, the test binary). CreateProcess hands a BELOW_NORMAL
    # parent's class down to children that do not ask for one.
    (Get-Process -Id $PID).PriorityClass = [System.Diagnostics.ProcessPriorityClass]::BelowNormal
    Write-Host "> Lane: below normal priority, port-binding files refused" -ForegroundColor Blue
}

# A full run defaults to $FullShards shards (test.sh: 4), $ShardsAtOnce at a time. Each shard writes its own
# log and test.ps1 merges them, failing closed on a shard that left no
# results (see the parallel block below). On the Windows box (RTX 3080,
# 2026-10-10) a full -Parallel 4 run took 167-179 s wall, 11760 passed.
# A filtered run stays one process: file mode cannot be sharded, and a small
# run gains nothing. -Serial (or -Parallel 1) still runs a full suite in one
# process. -Shard leaves -Parallel at 0: its one shard goes through the shard
# path below on its own.
if ($Serial) {
    if ($Parallel -gt 1) {
        Write-Host ("X -Serial and -Parallel {0} contradict each other." -f $Parallel) -ForegroundColor Red
        Exit-Run 2
    }
    $Parallel = 1
} elseif ($Parallel -eq 0 -and -not $Partial) {
    $Parallel = $FullShards
}

# The kernel-parity record sentinel turns every parity test into a pass that
# rewrites its baseline (matches test.sh, #822 item 11).
if (-not $Filter -and (Test-Path (Join-Path $PSScriptRoot "js\tests\fixtures\kernel-parity\.record"))) {
    Write-Host "X js\tests\fixtures\kernel-parity\.record exists, so every parity test would re-record instead of checking. Remove it, or record with -Filter kernel-parity." -ForegroundColor Red
    Exit-Run 2
}

# The shards this run starts, of how many: all of -Parallel N's, or -Shard's
# one. Empty for a single-process run (a filtered run, -Serial).
$shardTotal = 0
$shardSet = @()
if ($Parallel -gt 1) {
    $shardTotal = $Parallel
    $shardSet = @(0..($Parallel - 1))
} elseif ($Shard) {
    $shardTotal = $ShardCount
    $shardSet = @($ShardIndex)
}

# Fast lane (agent iteration loop; matches test.sh). A filtered run or a
# -Shard run only gates on tsc: lint and the whole-tree static checks are
# skipped unless -Gates is passed. A full run (no -Filter) runs everything.
$FastLane = $Partial -and -not $Gates

Write-Host "Magerie Test Runner" -ForegroundColor Blue
Write-Host ""

# Build flavour (#608, #612), resolved once. Display form agreed with test.sh:
# the direct build untagged, the Steam channel named - "Magerie, Steam".
$SteamFlag   = if ($Steam) { "ON" } else { "OFF" }
$FlavourName = if ($Steam) { "Magerie, Steam" } else { "Magerie" }

if (-not $Affected) { Install-JsDependencies }

# The gitignored vendor trees the build uses (ConPTY, ONNX Runtime, vpkc),
# fetched pinned when one is missing, so a fresh clone or worktree runs
# without hand-copied folders (#893). One that cannot be fetched is left to
# the checks before the build, which say what it costs.
if (-not $JsOnly) { & (Join-Path $ScriptDir "scripts\ensure-vendor-deps.ps1") -Steam:$Steam }

# Step 1: Build JS test bundle(s)
# The filter goes by file (build.js --filter-file): npm is npm.cmd, so its
# arguments pass through cmd.exe, whose 8191-character line -Affected's
# hundreds of files once passed ("The command line is too long").
$filterArgs = @()
if ($Filter) {
    New-Item -ItemType Directory -Force $BuildDir | Out-Null
    $filterFile = Join-Path $BuildDir "test-filter.txt"
    [System.IO.File]::WriteAllText($filterFile, $Filter)
    $filterArgs = @("--filter-file", $filterFile)
}

Push-Location $JsDir
try {
    if ($Parallel -gt 1) {
        # One build for every shard (build.js --shards; matches test.sh): the
        # shard bundles differ only in the shard value, which build.js writes
        # into each copy and checks appears exactly once. Byte-identical to N
        # --shard builds, which ran one after another.
        Write-Host ("> Building {0} JS test bundles (one build)..." -f $Parallel) -ForegroundColor Yellow
        # NB: $args is a PowerShell automatic variable; using it as a local
        # collapses the array into a single argument when splatted. Use a
        # plain name and splat explicitly with @.
        $npmArgs = @("run", "build:test", "--") + $filterArgs + @("--shards", "$Parallel")
        & npm @npmArgs 2>&1 | Where-Object { $_ -and ($_ -notmatch "^>") }
        if ($LASTEXITCODE -ne 0) {
            Write-Host "X Failed to build the JS test bundles" -ForegroundColor Red
            Add-RunReason build "message=JS test bundles"
            Exit-Run 1
        }
    } elseif ($Shard) {
        # The full run's build (every shard bundle from one build); one is run.
        Write-Host ("> Building the {0}-shard JS test bundles (one build) for shard {1}..." -f $ShardCount, $Shard) -ForegroundColor Yellow
        $npmArgs = @("run", "build:test", "--", "--shards", "$ShardCount")
        & npm @npmArgs 2>&1 | Where-Object { $_ -and ($_ -notmatch "^>") }
        if ($LASTEXITCODE -ne 0) {
            Write-Host "X Failed to build the JS test bundles" -ForegroundColor Red
            Add-RunReason build "message=JS test bundles"
            Exit-Run 1
        }
    } else {
        Write-Host "> Building JS test bundle..." -ForegroundColor Yellow
        $npmArgs = @("run", "build:test", "--") + $filterArgs
        & npm @npmArgs 2>&1 | Where-Object { $_ -and ($_ -notmatch "^>") }
        if ($LASTEXITCODE -ne 0) {
            Write-Host "X Failed to build JS test bundle" -ForegroundColor Red
            Add-RunReason build "message=JS test bundle"
            Exit-Run 1
        }
    }
    Write-Host "OK JS test bundle built" -ForegroundColor Green
} finally {
    Pop-Location
}
Write-Host ""

# Step 1a: Start type check in background (parallel with C++ build / tests)
# A tsc cache built at another commit can flip a checker limit (TS2859) on a
# tree a fresh check passes: drop it at a new HEAD (scripts\tsc-buildinfo.mjs).
& node (Join-Path $ScriptDir "scripts\tsc-buildinfo.mjs") (Join-Path $JsDir "dist\.tsbuildinfo")
$TscOutputFile = [System.IO.Path]::GetTempFileName()
$TscJob = Start-Job -ScriptBlock {
    param($jsDir, $outFile)
    Set-Location $jsDir
    npx tsc --noEmit *>&1 | Out-File -FilePath $outFile -Encoding utf8
    return $LASTEXITCODE
} -ArgumentList $JsDir, $TscOutputFile
Write-Host "> Type checking (background)..." -ForegroundColor Blue

$TestsTscJob = $null
# Gates write to the same directory before and after the native build.
$GatesJob = $null; $GatesPostJob = $null; $GatesDir = $null
if (-not $FastLane) {
# Lint and the static gates, in parallel, from the one list in
# scripts\run-gates.mjs (#822 item 23; test.sh runs the same list). Each
# writes <key>.out / <key>.exit into $GatesDir; the report after the tests
# reads them and counts a gate with no exit file as red. Gates that need
# the native binary run after it is ready.
$GatesDir = Join-Path ([System.IO.Path]::GetTempPath()) ("magerie-gates-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $GatesDir | Out-Null
$GatesJob = Start-Job -ScriptBlock {
    param($repoDir, $dir)
    node (Join-Path $repoDir "scripts\run-gates.mjs") run --dir $dir --phase pre-build *>&1 | Out-File -FilePath (Join-Path $dir "run.log") -Encoding utf8
    return $LASTEXITCODE
} -ArgumentList $PSScriptRoot, $GatesDir
Write-Host "> Lint + static gates (background, scripts\run-gates.mjs)..." -ForegroundColor Blue
} else {
Write-Host ("> Fast lane: lint + static checks skipped ({0})" -f $(if ($Shard) { "single-shard run; -Gates runs them" } else { "filtered run" })) -ForegroundColor Blue
# The lane is where a sender proves its files before the gate, so the tests
# type-drift ratchet runs there, scoped to exactly the files it bundled: the
# list build.js writes in file mode (js/dist/test-bundle.files). Fail closed:
# no list is a red ratchet, never a skipped one. (Matches test.sh --lane.)
if ($Lane) {
    $TestsTscOutputFile = [System.IO.Path]::GetTempFileName()
    $laneListPath = Join-Path $JsDir "dist\test-bundle.files"
    $laneFiles = if (Test-Path $laneListPath) {
        @(Get-Content $laneListPath | Where-Object { $_.Trim() }) -join ","
    } else { "" }
    if (-not $laneFiles) {
        $TestsTscJob = Start-Job -ScriptBlock {
            param($outFile)
            "check-tests-tsc: build.js wrote no file list (js/dist/test-bundle.files)" | Out-File -FilePath $outFile -Encoding utf8
            return 1
        } -ArgumentList $TestsTscOutputFile
    } else {
        $TestsTscJob = Start-Job -ScriptBlock {
            param($repoDir, $outFile, $files)
            node (Join-Path $repoDir "scripts\check-tests-tsc.mjs") --check --files $files *>&1 | Out-File -FilePath $outFile -Encoding utf8
            return $LASTEXITCODE
        } -ArgumentList $PSScriptRoot, $TestsTscOutputFile, $laneFiles
    }
    Write-Host "> Tests type-drift ratchet, scoped to the lane's files (background)..." -ForegroundColor Blue
}
}

# Early-exit paths must reap ALL background jobs.
function Stop-BackgroundChecks {
    foreach ($job in @($TscJob, $TestsTscJob, $GatesJob, $GatesPostJob)) {
        if ($job) {
            Stop-Job $job -ErrorAction SilentlyContinue
            Remove-Job $job -Force -ErrorAction SilentlyContinue
        }
    }
}

# Step 1b: Check for unregistered test files
$IndexPath = Join-Path $JsDir "tests\index.tsx"
$IndexContent = Get-Content $IndexPath -Raw
$Unregistered = @()
# Throwaway scratch probes are intentionally
# unregistered and must not red-light the suite. test.sh has always skipped them;
# this twin did not, so a probe left in the tree failed on Windows only.
Get-ChildItem (Join-Path $JsDir "tests") -Filter "*.test.*" | Where-Object { -not $_.Name.StartsWith("_scratch-") } | ForEach-Object {
    # BaseName strips the final extension (.tsx / .ts) leaving e.g. "foo.test".
    # That matches what index.tsx imports (`import "./foo.test"`), so don't
    # strip a second time.
    $name = $_.BaseName
    if ($IndexContent -notmatch "[`"']\./$([regex]::Escape($name))[`"']") {
        $Unregistered += $name
    }
}
if ($Unregistered.Count -gt 0) {
    Write-Host "ERROR: Unregistered test files found:" -ForegroundColor Red
    $Unregistered | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    Write-Host "Register them in js/tests/index.tsx"
    Stop-BackgroundChecks
    Add-RunReason unregistered ("files={0}" -f ($Unregistered -join ","))
    Exit-Run 1
}

# Step 2: Build C++ app if needed
$AppPath = Join-Path $BuildDir "Release\Magerie.exe"

# The ConPTY redist is load-bearing, not optional (#591): the OS pseudoconsole
# filters the mouse-mode DECSETs (?1000h/?1006h) out of the VT stream, so the
# terminal mouse-reporting e2e times out on a checkout without vendor\conpty\ -
# a failure that reads like a product bug and cost weeks of misattribution.
# Fail fast with the remedy instead. Deliberately testing the kernel32
# fallback: set MAGERIE_ALLOW_OS_CONPTY=1.
if (-not $JsOnly -and -not $env:MAGERIE_ALLOW_OS_CONPTY) {
    $conptyDll = Join-Path $PSScriptRoot "vendor\conpty\conpty.dll"
    if (-not (Test-Path $conptyDll)) {
        Write-Host "X ConPTY redist missing (vendor\conpty\). The OS pseudoconsole filters" -ForegroundColor Red
        Write-Host "  mouse-mode enables, so the terminal mouse-reporting e2e CANNOT pass (#591)." -ForegroundColor Red
        Write-Host "  Fix:  pwsh -NoProfile -File scripts\fetch-conpty.ps1   (then re-run; cmake reconfigures automatically)" -ForegroundColor Yellow
        Write-Host "  To test the kernel32 fallback on purpose: MAGERIE_ALLOW_OS_CONPTY=1" -ForegroundColor Yellow
        Stop-BackgroundChecks
        Add-RunReason setup "message=ConPTY redist missing (vendor\conpty)"
        Exit-Run 1
    }
}

# ONNX Runtime + DirectML is gitignored like the ConPTY redist, so a fresh
# checkout lacks it (#705). Without it the build compiles inference out, the
# real-runtime e2e skips, and a full run ends red on UNDER-COVERAGE after ~5 min
# with 0 failures. Say so now, before the run, instead of only at the end.
# A warning, not a gate: filtered runs and headless boxes legitimately go without.
if (-not $JsOnly) {
    $ortDll = Join-Path $PSScriptRoot "vendor\onnxruntime-dml\bin\onnxruntime.dll"
    if (-not (Test-Path $ortDll)) {
        Write-Host "! ONNX Runtime missing (vendor\onnxruntime-dml\). On-device inference builds out," -ForegroundColor Yellow
        Write-Host "  so a full run ends red on UNDER-COVERAGE (inference-onnx-runtime skips) (#705)." -ForegroundColor Yellow
        Write-Host "  Fix:  pwsh -NoProfile -File scripts\fetch-onnxruntime.ps1   (then re-run; cmake reconfigures automatically)" -ForegroundColor Yellow
        Write-Host ""
    }
}

# -NoBuild and -JsOnly test whatever exe is already built, so ask the binary
# for its flavour (scripts\built-flavour.ps1), as run.ps1 and test.sh's
# check_channel do. Without this, a -NoBuild run reported whatever was on disk
# under the requested flavour (#822 item 10).
. (Join-Path $PSScriptRoot "scripts\built-flavour.ps1")
function Assert-BuiltFlavour([string]$How) {
    if (-not (Test-Path $AppPath)) { return }
    $builtName = Get-BuiltFlavour $AppPath
    if ($builtName -ne $FlavourName) {
        Write-Host ("X {0} would test '{1}' but this run is for '{2}'. Drop {0} so the flavour gets built." -f $How, $builtName, $FlavourName) -ForegroundColor Red
        Stop-BackgroundChecks
        Add-RunReason build "message=build\ holds the other flavour's app"
        Exit-Run 1
    }
}

# And the native sources it was built from: the build compiles in a content
# hash of them (scripts/source-stamp.mjs), so a binary older than src/, an
# uncommitted edit included, is refused instead of tested (#922 M18).
function Assert-SourceStamp([string]$How) {
    if (-not (Test-Path $AppPath)) { return }
    $why = & node (Join-Path $PSScriptRoot "scripts\source-stamp.mjs") --check $AppPath --how $How 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Host ("X {0}" -f ($why -join " ")) -ForegroundColor Red
        Stop-BackgroundChecks
        Add-RunReason build "message=build\ holds a binary built from other native sources"
        Exit-Run 1
    }
}

if ($JsOnly) { Assert-BuiltFlavour "-JsOnly"; Assert-SourceStamp "-JsOnly" }

if (-not $JsOnly) {
    $shouldBuild = $true
    if ($NoBuild -and (Test-Path $AppPath)) {
        Assert-BuiltFlavour "-NoBuild"
        Assert-SourceStamp "-NoBuild"
        Write-Host ("> Skipping C++ build (-NoBuild), existing app is {0}" -f $FlavourName) -ForegroundColor Blue
        Write-Host ""
        $shouldBuild = $false
    }

    if ($shouldBuild) {
        Write-Host ("> Building C++ app ({0})..." -f $FlavourName) -ForegroundColor Yellow

        if (-not (Test-Path $BuildDir)) {
            New-Item -ItemType Directory -Path $BuildDir | Out-Null
        }

        Push-Location $BuildDir
        try {
            # Reconfigure when there is no cache, and also when the ConPTY
            # redist arrived AFTER the last configure: its presence is a
            # configure-time flag (#591), so a stale cache silently keeps
            # building without the POST_BUILD copy.
            # Configure EVERY time with the flavour pinned (#608). This used to
            # be gated on the cache being absent, which was safe with one
            # flavour and silently wrong with two: after any manual
            # `cmake -DMAGERIE_STEAM_BUILD=ON`, a plain `.\test.ps1` would
            # build and TEST the Steam binary while reporting an ordinary pass
            # count. run.ps1 puts a window on screen so a wrong flavour shows
            # itself in seconds; a pass count does not, and with no CI this
            # script is the gate. The ConPTY case below (#591) folds into the
            # same call rather than needing its own trigger.
            # A wrong channel (#612) shows as NOTHING - a green pass count
            # against a binary with the updater compiled out is
            # indistinguishable from a green pass count against the real
            # thing. Reproduced before fixing: a hand `-DMAGERIE_STEAM_BUILD=ON`
            # followed by a plain .\test.ps1 kept the Steam flavour.
            # The dev build pinned ON too (item 20): only a dev build honours --dev-ui, and a release lane's OFF must not stick in this cache.
            & cmake "-DMAGERIE_STEAM_BUILD=$SteamFlag" "-DMAGERIE_EDGE_BUILD=0" "-DMAGERIE_DEV_BUILD=ON" "-DMAGERIE_HOT_RELOAD=OFF" .. | Out-Null
            if ($LASTEXITCODE -ne 0) {
                Write-Host "X CMake configure failed" -ForegroundColor Red
                Stop-BackgroundChecks
                Add-RunReason build "message=CMake configure"
                Exit-Run 1
            }

            # The whole build goes to build\build-cpp.log (as in run.ps1 and
            # golden-path.ps1), so a failure keeps its real error: a parallel
            # build prints it mid-run, and the tail held only MSB8066.
            # Bounded project-level parallelism (MSBuild /m); /MP inside the
            # Magerie project comes from CMakeLists.txt. scripts/build-jobs.ps1.
            $BuildJobs = & (Join-Path $PSScriptRoot "scripts\build-jobs.ps1")
            $BuildLog = Join-Path $BuildDir "build-cpp.log"
            . (Join-Path $PSScriptRoot "scripts\build-guard.ps1")
            . (Join-Path $PSScriptRoot "scripts\build-errors.ps1")
            Enter-BuildGuard $BuildDir
            & cmake --build . --config Release --parallel $BuildJobs *>&1 | Out-File $BuildLog
            $buildExit = $LASTEXITCODE
            Exit-BuildGuard $BuildDir
            if ($buildExit -ne 0) {
                Write-Host "X Failed to build C++ app" -ForegroundColor Red
                Get-Content $BuildLog | Select-Object -Last 10 | ForEach-Object { Write-Host $_ }
                Show-BuildErrors $BuildLog
                Stop-BackgroundChecks
                Add-RunReason build "message=C++ app"
                Exit-Run 1
            }
            Write-Host ("OK C++ app built{0}" -f $(if ($Steam) { " ($FlavourName)" } else { "" })) -ForegroundColor Green
        } finally {
            Pop-Location
        }
        Write-Host ""
    }
}

# The crash-dump probe and harness identity check use the built app.
if (-not $FastLane) {
    $GatesPostJob = Start-Job -ScriptBlock {
        param($repoDir, $dir)
        node (Join-Path $repoDir "scripts\run-gates.mjs") run --dir $dir --phase post-build *>&1 | Out-File -FilePath (Join-Path $dir "run-post.log") -Encoding utf8
        return $LASTEXITCODE
    } -ArgumentList $PSScriptRoot, $GatesDir
    Write-Host "> Checks requiring the built app (background)..." -ForegroundColor Blue
}

# Step 3: Run tests
$ExePath        = Join-Path $BuildDir "Release\Magerie.exe"
$ExeDir         = Split-Path -Parent $ExePath
$ResourcesDir   = Join-Path $ExeDir "Resources"
$OutputFile     = Join-Path $ExeDir ("magerie_test_output{0}.txt" -f $SlotTag)
# The last run's output at the path test.sh keeps it too (#922 H4), copied
# from $OutputFile once the run's sections are in it.
$LastRunLog     = Join-Path $PSScriptRoot ("build\test-output\last-run{0}.log" -f $SlotTag)
function Save-LastRunLog {
    if (-not (Test-Path $OutputFile)) { return }
    New-Item -ItemType Directory -Force -Path (Split-Path $LastRunLog) | Out-Null
    Copy-Item -LiteralPath $OutputFile -Destination $LastRunLog -Force
}
$DistDir        = Join-Path $JsDir "dist"

if (-not (Test-Path $ResourcesDir)) {
    New-Item -ItemType Directory -Path $ResourcesDir | Out-Null
}

# Expose the brush-shape fixtures under Resources\assets\brush-shapes so tests
# resolve them via magerie.fs.bundleResourceDir, the way the Mac .app bundle
# does. Tests run with CWD=build\Release (two levels below the repo root), so
# their CWD-relative "..\assets" candidate misses; the bundle-dir candidate is
# the reliable one cross-platform. We COPY (not junction) this specific dir:
# the CMake post-build step also copies a few brush shapes into it, and a
# whole-tree junction would turn that copy into a self-copy. Idempotent (only
# runs when hard.png, the fixture tests reference, isn't already present).
$ResBrushShapes = Join-Path $ResourcesDir "assets\brush-shapes"
if (-not (Test-Path (Join-Path $ResBrushShapes "hard.png"))) {
    New-Item -ItemType Directory -Force -Path $ResBrushShapes | Out-Null
    Copy-Item (Join-Path $ScriptDir "assets\brush-shapes\*") $ResBrushShapes -Force -Recurse -ErrorAction SilentlyContinue
}

# Create explore-screenshots dir for exploration mode
if ($Explore) {
    $ExploreDir = Join-Path $BuildDir "explore-screenshots"
    if (-not (Test-Path $ExploreDir)) {
        New-Item -ItemType Directory -Path $ExploreDir | Out-Null
    }
    # Screenshots are read right after the run; anything older than a day is
    # an orphan (matches test.sh).
    Get-ChildItem $ExploreDir -Filter "*.png" -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-1) } |
        Remove-Item -ErrorAction SilentlyContinue
}

Write-Host "> Running tests..." -ForegroundColor Yellow
Write-Host ""

# What a run measured, kept whichever way it ends: a full run writes its
# per-suite times to build\last-suite-times.txt (`node
# scripts/suite-timings.mjs --update --windows` turns them into the committed
# column) and refreshes build\suite-timings.local.json, this box's own
# timings, which build.js lays over the committed table for the next plan. A
# red run's finished suites count too: on 5 Nov (m134) a three-week-old
# column planned a 153 s suite at 10 ms and a shard ran out of its 600 s, and
# a red that a stale table causes must not keep it stale. A filtered or
# -Shard run keeps none. Every run prints the [shard-budget] lines its shards
# wrote: a suite or a shard well past its plan, by name.
function Update-SuiteTimings([string]$text) {
    $budget = @($text -split "\r?\n" | Where-Object { $_ -match '\[shard-budget\]' } | ForEach-Object { $_.Trim() })
    if ($budget.Count) {
        Write-Host ("! {0} past the shard plan:" -f $budget.Count) -ForegroundColor Yellow
        $budget | ForEach-Object { Write-Host "  $_" -ForegroundColor Yellow }
    }
    if ($Partial) { return }
    $suiteTimeLines = @($text -split "\r?\n" | Where-Object { $_ -match '(?:^|\s)(?:[✓✗] .* passed|· .* \(no tests,).*ms\)$' })
    Set-Content -Path (Join-Path $BuildDir "last-suite-times.txt") -Value $suiteTimeLines -Encoding utf8
    $said = @(& node (Join-Path $ScriptDir "scripts\suite-timings.mjs") --local --windows 2>&1)
    $color = if ($LASTEXITCODE -eq 0) { "Blue" } else { "Yellow" }
    $said | ForEach-Object { Write-Host "> $_" -ForegroundColor $color }
}

# Each test process's window at its end, and whether its 1 ms timer was still
# honoured (#1292; WindowsWindow.cpp, PrintTimerFooting). A cloaked or
# minimized window loses it about 9 s in, so a timing figure from this run
# describes a throttled process unless this line says otherwise. Every run,
# a filtered one too: timing measurements are taken filtered.
function Write-TimerFooting([string]$text) {
    $rows = @([regex]::Matches($text, '\[test-window\] at the end: ([^;\r\n]+); Sleep\(1\) ([\d.]+) ms each over 200 ms: the 1 ms timer (is|is not) honoured') | ForEach-Object {
        [pscustomobject]@{ Key = ("{0}, the 1 ms timer {1} honoured" -f $_.Groups[1].Value, $_.Groups[3].Value); Ms = $_.Groups[2].Value }
    })
    if ($rows.Count -eq 0) {
        Write-Host "> Run context: no test process said how its window and timer ended (#1292)" -ForegroundColor Blue
        return
    }
    $parts = @($rows | Group-Object Key | ForEach-Object {
        "{0} x {1} (Sleep(1) {2} ms)" -f $_.Count, $_.Name, (@($_.Group | ForEach-Object { $_.Ms }) -join " ")
    })
    Write-Host ("> Run context: the test windows at the end (#1292): {0}" -f ($parts -join "; ")) -ForegroundColor Blue
}

# A run that chose a shown window (MAGERIE_TEST_WINDOW=visible: the timing
# measurements) must have one a person could see (#1305). A shown window under
# a maximized browser composes and presents, but DWM puts none of its frames on
# the screen, and it paces differently: set D's "visible" drags were of covered
# windows. Each process says at its first present how much of its window is on
# a screen with nothing above it (WindowsWindow.cpp, NoteTestWindowShown); any
# process short of all of it, or a run where none said, fails. After 120
# presents each says whether DXGI's frame statistics are live: context only,
# since they stopped on a fully uncovered second display too (set E).
# Nothing is moved: the person's windows are theirs. The reply says which
# windows were above.
function Get-WindowShownProblem([string]$text) {
    if ($env:MAGERIE_TEST_WINDOW -ne "visible") { return $null }
    $first = @([regex]::Matches($text, '\[test-window\] at the first present: (\w+), (\d+)% of it on a screen with nothing above it \(#1305\); above it: ([^\r\n]*)'))
    $frames = @([regex]::Matches($text, '\[test-window\] after 120 presents: frame statistics (live|stopped|unread)'))
    if ($first.Count -eq 0) { return "MAGERIE_TEST_WINDOW=visible, but no test process said whether its window was seen" }
    $short = @($first | Where-Object { $_.Groups[1].Value -ne "shown" -or [int]$_.Groups[2].Value -lt 100 })
    if ($short.Count -gt 0) {
        $m = $short[0]
        return ("MAGERIE_TEST_WINDOW=visible, but {0} of {1} test window(s) were not all on the screen: {2}, {3}% uncovered; above it: {4}" -f
            $short.Count, $first.Count, $m.Groups[1].Value, $m.Groups[2].Value, $m.Groups[3].Value.Trim())
    }
    $live = @($frames | Where-Object { $_.Groups[1].Value -eq "live" })
    Write-Host ("> Run context: MAGERIE_TEST_WINDOW=visible, {0} test window(s) all on the screen; frame statistics live in {1} of {2} (#1305)" -f $first.Count, $live.Count, $frames.Count) -ForegroundColor Blue
    return $null
}

# Every run lights the display and holds it on while the tests run
# (scripts\display-hold.ps1): a sleeping display has no vsync, so the vsync
# cases skip, and frame-paced files fail (a run can start with the display
# already off at its idle timeout, or reach that timeout mid-run). Filtered,
# -Shard and lane runs too: on 5 Nov a filtered win32-webvideo-input went red
# twice on its lag pin (3 frames presented where a lit display gives 12) and
# green with the display held. Holding it costs a run nothing, and a list of
# the files that need it would drift. Twin of test.sh's caffeinate -i -d -u
# (every run there too, #927); the holder is killed once the test processes
# end, and exits on its own when this shell does.
. (Join-Path $ScriptDir "scripts\display-hold-start.ps1")
# The cap only bounds a Ctrl+C in a shell that stays open (the hold ends with
# this shell and is killed when the tests end), so it sits past any run.
$displayHold = Start-DisplayHold $ScriptDir $PID ([Math]::Max(120, 60 * [Math]::Max(1, $Repeat)))
function Stop-DisplayHold {
    if ($displayHold -and -not $displayHold.HasExited) { $displayHold.Kill() }
}

# A full run records its context (#961), so a red that might be the box has
# it: the power plan, each test process's priority class (Write-RunPriority,
# once they start) and a GPU log beside the run (nvidia-smi every 5 s: clocks,
# power, temperature, throttle reasons), checked at the end to cover the run.
# One nvidia-smi call per row, each appended as it comes: nvidia-smi -l -f
# writes through a 4 KB buffer that stopping it throws away.
$GpuLog = Join-Path $BuildDir "gpu-log.csv"
$gpuLogger = $null
if (-not $Partial) {
    $scheme = (& powercfg.exe /getactivescheme 2>$null) -join " "
    $plan = if ($scheme -match 'GUID:\s*(\S+)\s*\((.+)\)') { "$($Matches[2]) ($($Matches[1]))" } else { "unknown" }
    Write-Host ("> Run context: power plan {0}; this script at {1} priority" -f $plan, (Get-Process -Id $PID).PriorityClass) -ForegroundColor Blue
    Remove-Item $GpuLog -ErrorAction SilentlyContinue
    $smi = Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue
    if ($smi) {
        $gpuQuery = "--query-gpu=timestamp,clocks.gr,clocks.mem,power.draw,power.limit,temperature.gpu,utilization.gpu,clocks_throttle_reasons.active"
        # The header and first row before the run starts, then a row every 5 s.
        # Diagnostics only: a logger that cannot start leaves the run alone.
        try {
            Set-Content -Path $GpuLog -Value (& $smi.Source $gpuQuery "--format=csv" 2>$null) -Encoding utf8
            # The job keeps a sidecar (#1133): when it started, its last
            # nvidia-smi call's start and end, and every failure, so a log
            # with one row says whether the job never ran, hung in a call
            # or could not write.
            Remove-Item "$GpuLog.job.txt" -ErrorAction SilentlyContinue
            $gpuLogger = Start-Job -ScriptBlock {
                param($exe, $query, $path)
                $side = "$path.job.txt"
                $head = "started $(Get-Date -Format HH:mm:ss.fff), pid $PID"
                $notes = [System.Collections.Generic.List[string]]::new()
                Set-Content -Path $side -Value $head
                while ($true) {
                    Start-Sleep -Seconds 5
                    $began = Get-Date -Format HH:mm:ss.fff
                    Set-Content -Path $side -Value (@($head, "last call began $began, not returned") + $notes)
                    try {
                        $row = & $exe $query "--format=csv,noheader" 2>$null
                        if ($row) { Add-Content -Path $path -Value $row -Encoding utf8 }
                        else { $notes.Add("$began nvidia-smi gave no row (exit $LASTEXITCODE)") }
                    } catch {
                        $notes.Add("$began $_")
                    }
                    Set-Content -Path $side -Value (@($head, "last call began $began, returned $(Get-Date -Format HH:mm:ss.fff)") + $notes)
                }
            } -ArgumentList $smi.Source, $gpuQuery, $GpuLog
        } catch {
            Write-Host "> GPU log: not started ($_)" -ForegroundColor Blue
        }
    } else {
        Write-Host "> GPU log: no nvidia-smi on this box" -ForegroundColor Blue
    }
}
$gpuLoggerAtStop = ""
function Stop-GpuLog {
    if ($gpuLogger) {
        $script:gpuLoggerAtStop = "job $($gpuLogger.State) at the stop"
        $jobErrors = @(Receive-Job $gpuLogger -Keep -ErrorAction SilentlyContinue 2>&1 | ForEach-Object { "$_" })
        if ($jobErrors.Count -gt 0) { $script:gpuLoggerAtStop += "; job output: $($jobErrors -join ' / ')" }
        Stop-Job $gpuLogger -ErrorAction SilentlyContinue
        Remove-Job $gpuLogger -Force -ErrorAction SilentlyContinue
    }
}
function Write-RunPriority {
    param($Procs)
    if ($Partial) { return }
    $classes = @($Procs | ForEach-Object {
        try { "{0} {1}" -f $_.Id, $_.PriorityClass } catch { "{0} unknown" -f $_.Id }
    })
    Write-Host ("> Run context: test processes {0}" -f ($classes -join ", ")) -ForegroundColor Blue
}

# The real home's top level, to compare once the test processes end: a run
# leaves nothing new there (scripts/home-entries.mjs, as test.sh).
$homeBefore = [System.IO.Path]::GetTempFileName()
node (Join-Path $PSScriptRoot "scripts\home-entries.mjs") snapshot --out $homeBefore
$homeEntriesExit = $LASTEXITCODE
$homeEntriesText = ""

$StartTime = Get-Date

# 600s timeout for the test run. By default Windows runs the whole suite in
# ONE serial process, so this budget is the full suite's wall time; under
# -Parallel each wave of shards ($ShardsAtOnce) has its own. History: 120s, then
# 360s on 2026-07-07 (~7.8k tests) when the grown suite began hitting the
# old budget on HEALTHY runs. By 2026-10-06 the suite was ~11.4k tests (166
# test files added since 2026-09-01; no single culprit, the newest slow ones
# are pill-context-click ~9s and the terminal CLI discovery/busy pair ~11s)
# and healthy runs took 330-361s: two of six timed out with 0 failures, and a
# timeout skips lint and every static gate. 600s gives the suite room to grow
# by about two thirds again. A run that needs more than that is a slow-test
# regression to find in the slowest-10 list, not a budget to raise again.
# MAGERIE_TEST_TIMEOUT overrides it for runs that are long rather than hung
# (matches test.sh: the demo-video recorder's ~15 min render).
$TIMEOUT_SECONDS = 600
if ($env:MAGERIE_TEST_TIMEOUT) { $TIMEOUT_SECONDS = [int]$env:MAGERIE_TEST_TIMEOUT }

function Invoke-MagerieTest {
    param([string]$BundlePath, [string]$LogPath)
    # @() around the if: a one-element array would unroll to a string, and
    # += would then concatenate the next flag onto it.
    $argList = @(if ($BundlePath) { "--test=$BundlePath" } else { "--test" })
    if ($LogPath) { $argList += "--test-log=$LogPath" }
    # Start-QuietProcess, not Start-Process -WindowStyle Hidden: that one goes
    # through ShellExecute, and a binary missing a DLL then puts a "System
    # Error" box on the desktop and waits on it (scripts\quiet-error-mode.ps1).
    $proc = Start-QuietProcess -FilePath $ExePath -ArgumentList $argList -WorkingDirectory $ExeDir -Hidden
    # Windows PowerShell 5.1 reports a null ExitCode for a -PassThru process
    # whose handle was never read; reading it now keeps the exit code.
    $null = $proc.Handle
    return $proc
}

# Wait for a test process until $Deadline, in short slices. A test process
# shares the console and exits on a Ctrl-C itself, which ends a long wait at
# once; the slices keep a Ctrl-C prompt even when one does not (a hung
# process), since PowerShell acts on it only between statements. The finally
# below then stops the run's processes (#822 item 28).
function Wait-TestProcess {
    param($Proc, [datetime]$Deadline)
    while (-not $Proc.WaitForExit(250)) {
        if ((Get-Date) -ge $Deadline) { return $false }
    }
    return $true
}

# Stop every test process this run started that still runs, with its child
# processes (taskkill /T: a test that spawns a shell or node leaves no
# orphan; Process.Kill($true) needs .NET Core). Every way out of the test
# step runs it: a Ctrl-C, an exit, a timeout.
function Stop-TestProcessTree {
    param($Proc)
    if ($null -ne $Proc -and -not $Proc.HasExited) {
        & taskkill.exe /T /F /PID $Proc.Id 2>&1 | Out-Null
        # ExitCode throws until the process has exited.
        $null = $Proc.WaitForExit(10000)
    }
}
function Stop-TestProcesses {
    foreach ($tp in @($testProcs)) { Stop-TestProcessTree $tp }
}

# The build a wave runs: the exe and every shard's bundle, as one short hash.
# A rebuild between two waves would otherwise join two builds in one verdict.
function Get-WaveBuild {
    param([string[]]$Bundles)
    $hashes = @($ExePath) + $Bundles | ForEach-Object { (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash }
    $bytes = [System.Text.Encoding]::ASCII.GetBytes($hashes -join " ")
    $sha = [System.Security.Cryptography.SHA256]::Create()
    return ([System.BitConverter]::ToString($sha.ComputeHash($bytes)) -replace "-", "").Substring(0, 16).ToLower()
}

# Delete any stale output from a previous run: WinMain rewrites this file,
# but if the new process dies before reaching that point (loader error,
# missing DLL, startup crash) we would otherwise parse the PREVIOUS run's
# counts and report them as current. (#287 item 3)
Remove-Item $OutputFile -ErrorAction SilentlyContinue
Remove-Item $LastRunLog -ErrorAction SilentlyContinue
# From here the logs on disk are this run's (Save-RedLogs).
$script:testStepStarted = $true

$shardLogs = @()
$shardPlanExit = 0
$shardCodes = @()
$shardTimedOut = @()
$timedOut = $false
# Each test process that wrote its results but was still running at the
# deadline ("shard 3/4", "the test binary"): red as exit-hang, counts kept.
$exitHangs = @()
# The test processes this run started; their pids name their temp folders.
$testProcs = @()

# Shard logs live outside build\Release: a run that dies before the merge
# below leaves them, and a stray file in the payload tree fails the next
# release (#822 item 28: an interrupted run blocked a rehearsal).
$ShardLogDir = Join-Path $BuildDir ("test-logs{0}" -f $SlotTag)
if ($shardSet.Count -gt 0 -and -not (Test-Path $ShardLogDir)) {
    New-Item -ItemType Directory -Path $ShardLogDir | Out-Null
}

# A Ctrl-C or an exit inside this step runs the finally: no test process,
# display hold or background job outlives the run (#822 item 28). A run cut
# short keeps its shard logs in build\test-logs to inspect.
$testStepDone = $false
# Restored in the finally: this script runs in the caller's session.
$callerD3DDebug = $env:MAGERIE_D3D_DEBUG
if ($D3DDebug) { $env:MAGERIE_D3D_DEBUG = "1" }
try {
    if ($shardSet.Count -gt 0) {
        # Shard mode: this run's shards (all N of -Parallel N, or the one of
        # -Shard i/N), $ShardsAtOnce at a time; each wave ends before the next starts. Each shard writes its own log
        # (--test-log). Until 2026-10-10 they all wrote
        # magerie_test_output.txt, each opening it CREATE_ALWAYS, so a shard
        # truncated the others and the summary counted whichever wrote last
        # (5762 of ~11.7k tests at -Parallel 2), and a failure in a lost shard
        # read as green. The logs are merged below into one summary.
        if ($Shard) {
            Write-Host ("> Shard {0} alone: the full run's plan, no other shard beside it" -f $Shard) -ForegroundColor Blue
        }
        $shardBundles = @($shardSet | ForEach-Object { Join-Path $DistDir ("test-bundle-{0}-{1}.js" -f $_, $shardTotal) })
        foreach ($shardBundle in $shardBundles) {
            if (-not (Test-Path $shardBundle)) {
                Write-Host ("X Test bundle not found: {0}" -f $shardBundle) -ForegroundColor Red
                Add-RunReason build "message=test bundle not found"
                Exit-Run 1
            }
        }
        $script:waveCount = [int][math]::Ceiling($shardSet.Count / $ShardsAtOnce)
        # A red wave does not stop the run: the next one's results still count.
        for ($w = 0; $w -lt $script:waveCount; $w++) {
            $first = $w * $ShardsAtOnce
            $last = [math]::Min($first + $ShardsAtOnce, $shardSet.Count) - 1
            $waveBuild = Get-WaveBuild $shardBundles
            $script:waveBuilds += $waveBuild
            $waveStart = Get-Date
            $waveProcs = @()
            foreach ($k in $first..$last) {
                $shardLog = Join-Path $ShardLogDir ("magerie_test_output-{0}-{1}.txt" -f $shardSet[$k], $shardTotal)
                Remove-Item $shardLog -ErrorAction SilentlyContinue
                $shardLogs += $shardLog
                # Into $testProcs at once: the finally stops what it lists.
                $proc = Invoke-MagerieTest -BundlePath $shardBundles[$k] -LogPath $shardLog
                $testProcs += $proc
                $waveProcs += $proc
            }
            Write-RunPriority $waveProcs
            # One deadline a wave: its shards run at the same time.
            $deadline = $waveStart.AddSeconds($TIMEOUT_SECONDS)
            $waveCut = @()
            for ($k = $first; $k -le $last; $k++) {
                $p = $waveProcs[$k - $first]
                if (Wait-TestProcess $p $deadline) {
                    $shardTimedOut += $false
                } else {
                    Stop-TestProcessTree $p
                    $shardTimedOut += $true
                    $timedOut = $true
                    $waveCut += "{0}/{1}" -f ($shardSet[$k] + 1), $shardTotal
                }
                $shardCodes += $p.ExitCode
            }
            $waveSeconds = [int]((Get-Date) - $waveStart).TotalSeconds
            $waveNames = @($first..$last | ForEach-Object { "{0}/{1}" -f ($shardSet[$_] + 1), $shardTotal }) -join ","
            $script:verdictWaves += @("--wave", "shards=$waveNames", "seconds=$waveSeconds", "build=$waveBuild")
            if ($waveCut.Count -gt 0) { $script:verdictWaves += "cut=$($waveCut -join ',')" }
            Write-Host ("> Wave {0} of {1}: shards {2} in {3} s of {4}{5}" -f ($w + 1), $script:waveCount, $waveNames, $waveSeconds, $TIMEOUT_SECONDS,
                $(if ($waveCut.Count -gt 0) { ", cut: $($waveCut -join ', ')" })) -ForegroundColor $(if ($waveCut.Count -gt 0) { "Red" } else { "Blue" })
        }
        # The first non-zero shard code carries into the verdict, like the serial
        # binary's (a shard exits non-zero whenever one of its tests fails). A
        # shard stopped at the deadline has taskkill's code, not its own: the
        # merge below reports it (timeout, or exit-hang when it wrote results).
        $exitCode = 0
        for ($k = 0; $k -lt $shardCodes.Count; $k++) {
            if ($shardTimedOut[$k]) { continue }
            $c = $shardCodes[$k]
            if ($null -eq $c) { $c = 1 }
            if ([int]$c -ne 0) { $exitCode = [int]$c; break }
        }
    } else {
        # Single-process mode: copy the canonical bundle and run.
        $bundleSrc = Join-Path $DistDir "test-bundle.js"
        $bundleDst = Join-Path $ResourcesDir ("test-bundle{0}.js" -f $SlotTag)
        if (-not (Test-Path $bundleSrc)) {
            Write-Host ("X Test bundle not found: {0}" -f $bundleSrc) -ForegroundColor Red
            Add-RunReason build "message=test bundle not found"
            Exit-Run 1
        }
        Copy-Item $bundleSrc $bundleDst -Force

        # -Repeat N: N fresh processes over the one bundle. Each run's log is
        # printed as counts and kept; the logs are joined into $OutputFile, so
        # the summary below adds them up. A run that times out or emits no
        # results stops the repeat and leaves its own log in $OutputFile, for
        # the fail-closed checks below.
        $repeatLog = New-Object System.Text.StringBuilder
        $repeatDead = $false
        # The first run's non-zero exit code carries into the verdict.
        $exitCode = $null
        for ($run = 1; $run -le $Repeat; $run++) {
            if ($run -gt 1) { Remove-Item $OutputFile -ErrorAction SilentlyContinue }
            # Slot 0: the binary's own defaults (Resources\test-bundle.js, magerie_test_output.txt).
            $testProcs = @(if ($SlotTag) { Invoke-MagerieTest -BundlePath $bundleDst -LogPath $OutputFile } else { Invoke-MagerieTest })
            if ($run -eq 1) { Write-RunPriority $testProcs }
            $p = $testProcs[0]
            if (-not (Wait-TestProcess $p (Get-Date).AddSeconds($TIMEOUT_SECONDS))) {
                Stop-TestProcessTree $p
                $timedOut = $true
            }
            if ($null -eq $exitCode -or [int]$exitCode -eq 0) { $exitCode = $p.ExitCode }
            if ($Repeat -gt 1) {
                $runOut = if (Test-Path $OutputFile) { Get-Content $OutputFile -Raw } else { "" }
                if (-not $runOut) { $runOut = "" }
                if ($timedOut -or $runOut -notmatch '__TEST_RESULTS_JSON__') {
                    Write-Host ("X Run {0} of {1} ended without emitting test results" -f $run, $Repeat) -ForegroundColor Red
                    $repeatDead = $true
                    break
                }
                [void]$repeatLog.AppendLine(("[test.ps1] run {0}/{1} (exit {2})" -f $run, $Repeat, $p.ExitCode))
                [void]$repeatLog.AppendLine($runOut)
                $counts = (@([regex]::Matches($runOut, '"(passed|failed|skipped)"\s*:\s*\d+') | ForEach-Object { $_.Value -replace '[\s"]', '' })) -join ' '
                Write-Host ("> Run {0} of {1}: {2}" -f $run, $Repeat, $counts) -ForegroundColor Blue
            }
        }
        if ($Repeat -gt 1 -and -not $repeatDead) {
            Set-Content -Path $OutputFile -Value $repeatLog.ToString() -Encoding utf8 -NoNewline
        }
    }
    $testStepDone = $true
} finally {
    $env:MAGERIE_D3D_DEBUG = $callerD3DDebug
    Stop-TestProcesses
    Stop-DisplayHold
    Stop-GpuLog
    if (-not $testStepDone) {
        Stop-BackgroundChecks
        Write-Host "X Test run stopped before it finished; its test processes are stopped" -ForegroundColor Red
    }
}

$ElapsedSeconds = [int]((Get-Date) - $StartTime).TotalSeconds
if ($homeEntriesExit -eq 0) {
    $homeEntriesText = (node (Join-Path $PSScriptRoot "scripts\home-entries.mjs") check --before $homeBefore) -join "`n"
    $homeEntriesExit = $LASTEXITCODE
} else {
    $homeEntriesText = "X could not list the home before the run"
}
Remove-Item $homeBefore -ErrorAction SilentlyContinue

# The GPU log must cover the run, or a red has no GPU data for its moment
# (#961): scripts\check-gpu-log.ps1 says whether it does, in one line.
if ($gpuLogger) {
    try {
        & (Join-Path $ScriptDir "scripts\check-gpu-log.ps1") -Path $GpuLog -Start $StartTime -End (Get-Date)
    } catch {
        Write-Host "X GPU log: the check failed ($_)" -ForegroundColor Red
    }
    # Header and the first row only: the job never logged (#1133). Its own
    # account, and its state when the run stopped it.
    if (@(Get-Content $GpuLog -ErrorAction SilentlyContinue).Count -le 2) {
        $side = @(Get-Content "$GpuLog.job.txt" -ErrorAction SilentlyContinue)
        $said = if ($side.Count -gt 0) { $side -join " | " } else { "no sidecar: the job never started" }
        Write-Host "  GPU log job: $said; $gpuLoggerAtStop" -ForegroundColor Red
    }
}

# Merge the shard logs into magerie_test_output.txt, one section per shard, so
# the file the docs point at (grep a DIAG line after a run) holds the whole run
# and the counts below sum every shard. A shard that emitted no results (a
# crash, a runner abort, a timeout) fails the run closed: its tests would
# otherwise vanish from the totals and read as a smaller green run. (test.sh
# does the same.)
if ($shardSet.Count -gt 0) {
    $merged = New-Object System.Text.StringBuilder
    $shardDead = $false
    for ($k = 0; $k -lt $shardSet.Count; $k++) {
        $i = $shardSet[$k]
        $shardOut = ""
        if (Test-Path $shardLogs[$k]) { $shardOut = Get-Content $shardLogs[$k] -Raw }
        if (-not $shardOut) { $shardOut = "" }
        $codeText = if ($shardTimedOut[$k]) { "stopped at the {0}s deadline" -f $TIMEOUT_SECONDS } else { "exit {0}" -f $shardCodes[$k] }
        [void]$merged.AppendLine(("[test.ps1] shard {0}/{1} (pid {2}, {3})" -f ($i + 1), $shardTotal, $testProcs[$k].Id, $codeText))
        [void]$merged.AppendLine($shardOut)
        if ($shardOut -notmatch '__TEST_RESULTS_JSON__') {
            $shardDead = $true
            if ($shardTimedOut[$k]) {
                Write-Host ("X Shard {0}/{1} timed out after {2}s" -f ($i + 1), $shardTotal, $TIMEOUT_SECONDS) -ForegroundColor Red
                $lastStart = $shardOut -split "`n" | Where-Object { $_ -match '▶ START:' } | Select-Object -Last 1
                Add-RunReason timeout ("shard={0}/{1}" -f ($i + 1), $shardTotal) ("test={0}" -f ($lastStart -replace '^\s*▶ START:\s*', '').Trim())
                if ($lastStart) {
                    Write-Host ("Likely culprit (last test to start, never finished): {0}" -f ($lastStart -replace '^\s*▶ START:\s*', '').Trim()) -ForegroundColor Yellow
                }
            } else {
                Write-Host ("X Shard {0}/{1} exited (code {2}) without emitting test results" -f ($i + 1), $shardTotal, $shardCodes[$k]) -ForegroundColor Red
                Add-RunReason no-results ("shard={0}/{1}" -f ($i + 1), $shardTotal) ("code={0}" -f $shardCodes[$k])
            }
            Write-Host "Last 30 lines of that shard's log:" -ForegroundColor Yellow
            $shardOut -split "`n" | Select-Object -Last 30 | ForEach-Object { Write-Host $_ }
        } elseif ($shardTimedOut[$k]) {
            # It finished its tests and wrote its results, then its process did
            # not exit by the deadline: a teardown hang. Its counts stay in the
            # totals; the hang is its own red reason (31 Oct: one such shard
            # once dropped every shard's counts, a 0/0/0 verdict).
            Write-Host ("X Shard {0}/{1} hung on exit: it wrote its results, then was still running at the {2}s deadline (stopped; its counts are kept)" -f ($i + 1), $shardTotal, $TIMEOUT_SECONDS) -ForegroundColor Red
            $exitHangs += ("shard {0}/{1}" -f ($i + 1), $shardTotal)
        }
    }
    Set-Content -Path $OutputFile -Value $merged.ToString() -Encoding utf8 -NoNewline
    Save-LastRunLog
    foreach ($f in $shardLogs) { Remove-Item $f -ErrorAction SilentlyContinue }
    if ($shardDead) {
        Write-Host ("Every shard's log: {0}" -f $OutputFile) -ForegroundColor Yellow
        Stop-BackgroundChecks
        $script:verdictInput = $OutputFile
        if ($merged.ToString() -match '"failed"\s*:\s*[1-9]') { Add-RunReason tests }
        Update-SuiteTimings $merged.ToString()
        Write-TimerFooting $merged.ToString()
        Exit-Run 1
    }

    # Each shard's own time (the runner's "Duration:" line) and its part of
    # the shard plan (TestOutput.shardPlan: "i/N mine/all hash", i from 0).
    # Matches test.sh.
    $shardTimes = @()
    $shardPlans = @()
    # @(): a -Shard run has ONE section, and one pipeline result unwraps to a
    # string, whose [0] is its first character (no Duration, no plan).
    $sections = @($merged.ToString() -split '(?m)^\[test\.ps1\] shard \d+/\d+ .*$' | Select-Object -Skip 1)
    for ($k = 0; $k -lt $shardSet.Count; $k++) {
        $sec = if ($k -lt $sections.Count) { $sections[$k] } else { "" }
        $ms = ([regex]::Matches($sec, '(?m)^Duration: (\d+)ms\r?$') | Select-Object -Last 1)
        $shardTimes += ("{0}/{1} {2}s" -f ($shardSet[$k] + 1), $shardTotal, $(if ($ms) { [int]([int64]$ms.Groups[1].Value / 1000) } else { 0 }))
        $plan = ([regex]::Matches($sec, '"shardPlan":"([^"]*)"') | Select-Object -Last 1)
        $shardPlans += $(if ($plan) { $plan.Groups[1].Value } else { "" })
    }
    Write-Host ("> Shard times: {0}" -f ($shardTimes -join ", ")) -ForegroundColor Blue

    # Fail closed on the shard PLAN (js/tests/framework/shard-plan.ts): each
    # shard ran its part of one plan (one suite count, one hash) under the
    # index its bundle was built for, and, when every shard ran, the indices
    # are 0..N-1 once each and the parts add up to every suite. A shard that
    # planned over a different suite list, or a bundle that lost its shard,
    # would otherwise run some suites twice and others never. A -Shard run
    # checks its one part: the right index of the right N, and a plan.
    $planProblem = ""
    $planFirst = ""
    $planSum = 0
    $planSeen = @{}
    for ($k = 0; $k -lt $shardPlans.Count; $k++) {
        $p = $shardPlans[$k]
        if ($p -notmatch '^(\d+)/(\d+) (\d+)/(\d+) ([0-9a-f]+)$') {
            $planProblem = "a shard reported no plan (`"$p`")"; break
        }
        $pIndex = $Matches[1]; $pTotal = [int]$Matches[2]; $pMine = [int]$Matches[3]; $pKey = "{0} {1}" -f $Matches[4], $Matches[5]
        if (-not $planFirst) { $planFirst = $pKey }
        if ($pTotal -ne $shardTotal) { $planProblem = "a shard planned for $pTotal shards, not $shardTotal"; break }
        if ([int]$pIndex -ne $shardSet[$k]) { $planProblem = "the bundle for shard index $($shardSet[$k]) ran as index $pIndex"; break }
        if ($pKey -ne $planFirst) { $planProblem = "the shards planned differently ($planFirst vs $pKey)"; break }
        if ($planSeen.ContainsKey($pIndex)) { $planProblem = "shard index $pIndex ran twice"; break }
        $planSeen[$pIndex] = $true
        $planSum += $pMine
    }
    if (-not $planProblem) {
        $planAll = [int](($planFirst -split ' ')[0])
        if ($shardPlans.Count -ne $shardSet.Count) {
            $planProblem = "$($shardPlans.Count) shard plans for $($shardSet.Count) shards"
        } elseif ($shardSet.Count -eq $shardTotal -and $planSum -ne $planAll) {
            $planProblem = "the shards ran $planSum suites of $planAll planned"
        }
    }
    if ($planProblem) {
        $shardPlanExit = 1
        Write-Host ("X Shard plan: {0}" -f $planProblem) -ForegroundColor Red
    } elseif ($Shard) {
        Write-Host ("OK Shard plan: shard {0} ran {1} of {2} suites, its part of the full plan (plan {3})" -f $Shard, $planSum, $planAll, ($planFirst -split ' ')[1]) -ForegroundColor Green
    } else {
        Write-Host ("OK Shard plan: {0} suites across {1} shards, each exactly once (plan {2})" -f $planSum, $shardTotal, ($planFirst -split ' ')[1]) -ForegroundColor Green
    }
}

Save-LastRunLog
# A single process that timed out after it wrote its results hung on exit, like
# a shard above: its counts are kept. (A -Repeat run that timed out stopped
# its repeat and keeps the timeout path below.) Under -Parallel every timed-out
# shard is in $exitHangs or stopped the run above, so the path below is the
# serial binary's alone, and its log is the one that names the hung test.
if ($timedOut -and $shardSet.Count -eq 0 -and $Repeat -le 1 -and (Test-Path $OutputFile) -and
        ((Get-Content $OutputFile -Raw) -match '__TEST_RESULTS_JSON__')) {
    Write-Host ("X The test binary hung on exit: it wrote its results, then was still running at the {0}s deadline (stopped; its counts are kept)" -f $TIMEOUT_SECONDS) -ForegroundColor Red
    $exitHangs += "the test binary"
    $exitCode = 0
}
if ($timedOut -and $exitHangs.Count -eq 0) {
    Write-Host ("X Tests timed out after {0}s!" -f $TIMEOUT_SECONDS) -ForegroundColor Red
    if (Test-Path $OutputFile) {
        Write-Host "Captured pre-timeout stdout (last 50 lines):" -ForegroundColor Yellow
        Get-Content $OutputFile -Tail 50
    }
    $hung = if (Test-Path $OutputFile) { (@(Get-Content $OutputFile) -match '▶ START:' | Select-Object -Last 1) -replace '^\s*▶ START:\s*', '' } else { "" }
    Stop-BackgroundChecks
    Add-RunReason timeout ("test={0}" -f "$hung".Trim())
    Exit-Run 1
}

# Step 4: Report results
if (-not (Test-Path $OutputFile)) {
    Write-Host ("X Test output file not found: {0}" -f $OutputFile) -ForegroundColor Red
    Write-Host "  WinMain.cpp writes to <exeDir>/magerie_test_output.txt. Was the exe redirected?"
    Stop-BackgroundChecks
    Add-RunReason no-results "message=test output file not found"
    Exit-Run 1
}

$output = Get-Content $OutputFile -Raw
if (-not $output) { $output = "" }
$script:verdictInput = $OutputFile

# A full run keeps its per-suite times and refreshes this box's own
# (Update-SuiteTimings, above).
Update-SuiteTimings $output
Write-TimerFooting $output
$windowShownProblem = Get-WindowShownProblem $output
if ($windowShownProblem) { Write-Host ("X {0} (#1305)" -f $windowShownProblem) -ForegroundColor Red }

# Fail closed when the binary died before emitting results: a crash or a
# runner abort (magerie.exitApp(1) emits no JSON) would otherwise parse as
# "0 passed, 0 failed" and report success. (#287 item 3)
if ($output -notmatch '__TEST_RESULTS_JSON__') {
    Write-Host ("X Test binary exited (code {0}) without emitting test results" -f $exitCode) -ForegroundColor Red
    Write-Host "Last 30 lines of output:" -ForegroundColor Yellow
    $output -split "`n" | Select-Object -Last 30 | ForEach-Object { Write-Host $_ }
    Stop-BackgroundChecks
    Add-RunReason no-results ("code={0}" -f $exitCode)
    Exit-Run 1
}

# Extract pass/fail/skip: sum across shards (the runner emits one JSON marker
# per shard when invoked with --test=<path>).
$passed  = 0
$failed  = 0
$skipped = 0
[regex]::Matches($output, '"passed"\s*:\s*(\d+)')  | ForEach-Object { $passed  += [int]$_.Groups[1].Value }
[regex]::Matches($output, '"failed"\s*:\s*(\d+)')  | ForEach-Object { $failed  += [int]$_.Groups[1].Value }
[regex]::Matches($output, '"skipped"\s*:\s*(\d+)') | ForEach-Object { $skipped += [int]$_.Groups[1].Value }

# #437: capability-gated (describeIf) suite coverage. Bundle-global (identical
# across shards), so take the MAX, not the sum. (Matches test.sh.)
$condSkipped = 0
$condRan     = 0
[regex]::Matches($output, '"conditionalSkipped"\s*:\s*(\d+)') | ForEach-Object { $v = [int]$_.Groups[1].Value; if ($v -gt $condSkipped) { $condSkipped = $v } }
[regex]::Matches($output, '"conditionalRan"\s*:\s*(\d+)')     | ForEach-Object { $v = [int]$_.Groups[1].Value; if ($v -gt $condRan)     { $condRan     = $v } }
$condNames = ""
$condNamesMatch = [regex]::Match($output, 'Skipped capability suites: (.*)')
if ($condNamesMatch.Success) { $condNames = $condNamesMatch.Groups[1].Value.Trim() }
# Declared platform gates ({ platformGated } true on this platform) - informational only.
$platGated = 0
[regex]::Matches($output, '"platformGatedSkipped"\s*:\s*(\d+)') | ForEach-Object { $v = [int]$_.Groups[1].Value; if ($v -gt $platGated) { $platGated = $v } }
$platNames = ""
$platNamesMatch = [regex]::Match($output, 'Platform-gated suites skipped by design: (.*)')
if ($platNamesMatch.Success) { $platNames = $platNamesMatch.Groups[1].Value.Trim() }

# Zero parsed tests means the suite ran nothing, most likely a typo'd
# -Filter. A green "0 passed, 0 failed" is exactly the ghost pass an agent
# can't catch, so fail closed. (#287 item 3; matches test.sh)
if ($passed -eq 0 -and $failed -eq 0 -and $skipped -eq 0) {
    Write-Host "X No tests ran" -ForegroundColor Red
    Add-RunReason no-tests ("filter={0}" -f $(if ($Filter.Length -le 2000) { $Filter } else { "$($Filter.Split(",").Count) files" }))
    if ($Filter) {
        Write-Host ("Filter `"{0}`" matched no tests or suites." -f $Filter) -ForegroundColor Yellow
        Write-Host "-Filter matches describe/test TITLES, or an exact test file name (file mode)." -ForegroundColor Yellow
        $firstWord = ($Filter.ToLower() -replace " ", "-").Split("-")[0]
        $similar = Get-ChildItem (Join-Path $JsDir "tests") -Filter "*.test.*" |
            Where-Object { $_.Name -match [regex]::Escape($firstWord) } |
            Select-Object -First 8 | ForEach-Object { $_.Name -replace "\.test\.tsx?$", "" }
        if ($similar) {
            Write-Host ("Test files with a similar name (use one as the filter): {0}" -f ($similar -join " ")) -ForegroundColor Yellow
        }
    }
    Stop-BackgroundChecks
    Exit-Run 1
}

# Every failed test with its Error: block, uncapped (test.sh print_failures).
# The result stream below is cut at 200 lines and $output is not kept, so a
# failure past the cut would otherwise lose its message for good. An Error:
# block runs until the next result line, Stack:, the diagnostics, or the next
# test's START beacon; at most 20 continuation lines per failure, and the
# test's captured console errors after them, which the runner caps at 20 plus
# a count of the rest (#922 H4).
function Write-FailedTests([string]$Text) {
    # Each failure first gets its test's own line ("    At: js/tests/...")
    # from the bundle's map (scripts/map-test-stack.mjs, #922 H4); a mapper
    # that fails leaves the text as is. Shard bundles share the build's map.
    $map = Join-Path $JsDir "dist\test-bundle.js.map"
    if (Test-Path $map) {
        $mapped = $Text | node (Join-Path $PSScriptRoot "scripts\map-test-stack.mjs") $map 2>$null
        if ($LASTEXITCODE -eq 0 -and $mapped) { $Text = ($mapped -join "`n") }
    }
    $inErr = $false
    $n = 0
    $cap = 20
    foreach ($line in ($Text -split "`n")) {
        $line = $line.TrimEnd("`r")
        if ($line -match '^  ✗') { Write-Host $line -ForegroundColor Red; $inErr = $false; continue }
        if ($line -match '^    Error:') { Write-Host $line -ForegroundColor Red; $inErr = $true; $n = 0; $cap = 20; continue }
        if (-not $inErr) { continue }
        if ($line -match '^(  (✓|○|⚡)|    Stack:|    Available testIDs:|    Focused element:|  ▶ START)') { $inErr = $false; continue }
        if ($line -match '^    Console errors \(') { Write-Host $line -ForegroundColor Red; $n = 0; $cap = 21; continue }
        $n++
        if ($n -le $cap) { Write-Host $line -ForegroundColor Red }
        elseif ($n -eq $cap + 1) { Write-Host "    ... (error message cut at $cap lines)" -ForegroundColor Red }
    }
}

if ($Explore) {
    # Show everything except the JSON marker line
    $output -split "`n" | Where-Object { $_ -notmatch "__TEST_RESULTS_JSON__" } | ForEach-Object { Write-Host $_ }
} else {
    # Filter to the same markers test.sh shows. These glyphs are DATA,
    # not prose: they have to byte-match what the runner prints, so unlike
    # the punctuation elsewhere in this file they cannot be ASCII-ised.
    $pattern = '^(  ✓|  ✗|  ○|  ⚡|    Error:|    Available testIDs:|    Focused element:|Magerie Test Runner|=)'
    $output -split "`n" | Where-Object { $_ -match $pattern } | Select-Object -First 200 | ForEach-Object { Write-Host $_ }
    # Each process's report of the timers its tests left pending (#897):
    # the header line and its indented rows, which the filter above drops.
    # Its "made at" rows' bundle frames read as source lines through the
    # bundle's map (scripts/map-test-stack.mjs); a mapper that fails leaves
    # the rows as they are.
    $inLeftover = $false
    $leftover = New-Object System.Collections.Generic.List[string]
    foreach ($line in ($output -split "\r?\n")) {
        if ($line -match "^Timers left pending at a test's end") { $inLeftover = $true; $leftover.Add($line); continue }
        if ($inLeftover -and $line -match '^  \S') { $leftover.Add($line); continue }
        $inLeftover = $false
    }
    if ($leftover.Count -gt 0) {
        $leftoverText = $leftover -join "`n"
        $map = Join-Path $JsDir "dist\test-bundle.js.map"
        if (Test-Path $map) {
            $mapped = $leftoverText | node (Join-Path $PSScriptRoot "scripts\map-test-stack.mjs") $map 2>$null
            if ($LASTEXITCODE -eq 0 -and $mapped) { $leftoverText = ($mapped -join "`n") }
        }
        $leftoverText -split "`n" | ForEach-Object { Write-Host $_ }
    }
}

Write-Host ""
Write-Host ("-" * 50)

$writesExit = 0
# Where the suite's time goes (full runs only; matches test.sh).
if (-not $FastLane) {
    $slowFile = [System.IO.Path]::GetTempFileName()
    Set-Content -Path $slowFile -Value $output -Encoding utf8
    Get-Content $slowFile -Raw | node (Join-Path $PSScriptRoot "scripts\slow-tests.mjs") 10
    # What suites left alive for the runner's texture sweep (#1271; matches test.sh).
    Get-Content $slowFile -Raw | node (Join-Path $PSScriptRoot "scripts\swept-textures.mjs") 10
    # Where its disk writes go, and a full holds their budget (#1158).
    $writesArgs = @()
    if (-not $Partial) { $writesArgs = @("--budget") }
    Get-Content $slowFile -Raw | node (Join-Path $PSScriptRoot "scripts\test-writes.mjs") @writesArgs
    $writesExit = $LASTEXITCODE
    Remove-Item $slowFile -ErrorAction SilentlyContinue
    Write-Host ""
}

# Flavour tag on the SUMMARY line, not just the build line (#608). People paste
# the last line, so that is where it has to survive. Tagged for Steam only
# (#612): the direct build is the default and nearly every run, so tagging it
# too would add noise to every line forever. Agreed with test.sh so the two
# read alike.
$flavourTag = if ($Steam) { " [Steam]" } else { "" }
# A repeated run's counts are its runs' sum; the summary says how many.
if ($Repeat -gt 1) { $flavourTag += (" ({0} runs)" -f $Repeat) }

if ($failed -eq 0) {
    if ($skipped -eq 0) {
        Write-Host ("OK All tests passed! ({0} passed, {1} failed) {2}s{3}" -f $passed, $failed, $ElapsedSeconds, $flavourTag) -ForegroundColor Green
    } else {
        Write-Host ("OK All tests passed! ({0} passed, {1} failed, {2} skipped) {3}s{4}" -f $passed, $failed, $skipped, $ElapsedSeconds, $flavourTag) -ForegroundColor Green
    }
} else {
    Write-Host ("X Some tests failed ({0} passed, {1} failed) {2}s{3}" -f $passed, $failed, $ElapsedSeconds, $flavourTag) -ForegroundColor Red
    Write-Host ""
    Write-Host "Failed tests:" -ForegroundColor Red
    Write-FailedTests $output
}

# A test that skipped because the display was asleep (or the screen locked)
# counts as skipped, never as passed, and the summary names it, so a gate
# cannot read as having run its vsync cases when it did not.
# Read from the results JSON, which quiet suites fill too.
$asleepSkips = @([regex]::Matches($output, '"name":"((?:[^"\\]|\\.)*)","status":"skipped","reason":"((?:[^"\\]|\\.)*)"') |
    Where-Object { $_.Groups[2].Value -match '(?i)display (is )?asleep|screen is locked' } |
    ForEach-Object { $_.Groups[1].Value -replace '\\(.)', '$1' })
if ($asleepSkips.Count -gt 0) {
    Write-Host ("!! {0} test(s) skipped with the display asleep or the screen locked (skipped, not passed): {1}" -f $asleepSkips.Count, ($asleepSkips -join "; ")) -ForegroundColor Yellow
}

# -D3DDebug tally by id + kernel. No layer-active marker = silent fallback, red.
$d3dDebugExit = 0
$d3dDebugProblem = ""
if ($D3DDebug) {
    $layerOn = ([regex]::Matches($output, '\[d3d-debug\] D3D11 debug layer active')).Count
    $procCount = [Math]::Max(1, @($testProcs).Count)
    $d3dLines = @([regex]::Matches($output, '(?m)^\[d3d-debug\]\[(ERROR|CORRUPTION|WARNING)\] id=(-?\d+)(?: kernel=(\S+))?'))
    $d3dBad = @($d3dLines | Where-Object { $_.Groups[1].Value -ne "WARNING" })
    $d3dWarn = $d3dLines.Count - $d3dBad.Count
    if ($layerOn -lt $procCount) {
        $d3dDebugProblem = "active in {0} of {1} test process(es)" -f $layerOn, $procCount
        Write-Host ("X D3D debug layer: {0}. Install Graphics Tools (Settings > Optional features)" -f $d3dDebugProblem) -ForegroundColor Red
        $d3dDebugExit = 1
    } elseif ($d3dBad.Count -gt 0) {
        Write-Host ("X D3D debug layer: {0} ERROR / CORRUPTION message(s), {1} warning(s)" -f $d3dBad.Count, $d3dWarn) -ForegroundColor Red
        $d3dBad | Group-Object { "{0} id={1} kernel={2}" -f $_.Groups[1].Value, $_.Groups[2].Value, $(if ($_.Groups[3].Success) { $_.Groups[3].Value } else { "-" }) } |
            Sort-Object Count -Descending | ForEach-Object { Write-Host ("  {0,6}  {1}" -f $_.Count, $_.Name) }
        $first = [regex]::Match($output, '(?m)^\[d3d-debug\]\[(ERROR|CORRUPTION)\].*$')
        if ($first.Success) { Write-Host ("  first: {0}" -f $first.Value.Trim()) -ForegroundColor Yellow }
        $d3dDebugProblem = "{0} ERROR / CORRUPTION message(s); first: {1}" -f $d3dBad.Count, $(if ($first.Success) { $first.Value.Trim() } else { "-" })
        $d3dDebugExit = 1
    } else {
        Write-Host ("OK D3D debug layer: no ERROR / CORRUPTION messages ({0} warning(s), {1} process(es))" -f $d3dWarn, $procCount) -ForegroundColor Green
    }
}

# Every run: a compute kernel refused for reading past its upload (D2DRenderer::DispatchCompute).
$computeCb = @([regex]::Matches($output, '(?m)^\[compute-cb\] .*$') | ForEach-Object { $_.Value.Trim() } | Sort-Object -Unique)
if ($computeCb.Count -gt 0) {
    Write-Host ("X {0} compute kernel(s) read past their constant upload:" -f $computeCb.Count) -ForegroundColor Red
    $computeCb | ForEach-Object { Write-Host ("  {0}" -f $_) }
}

# Wait for type check. Take the LAST output object (the job's return value)
# in case anything else leaked into the output stream.
$tscRaw = @(Receive-Job -Job $TscJob -Wait -ErrorAction SilentlyContinue -ErrorVariable tscJobErrors)
$tscJobState = $TscJob.State
$tscJobReason = $TscJob.JobStateInfo.Reason
Remove-Job -Job $TscJob -Force -ErrorAction SilentlyContinue
$tscExit = $tscRaw | Select-Object -Last 1
$tscReturned = if ($null -eq $tscExit) { "nothing" } else { "'{0}' ({1})" -f $tscExit, $tscExit.GetType().Name }
# Fail closed: a job that crashed (or never reached `return $LASTEXITCODE`)
# yields $null, which must read as a FAILED type check, not a passed one.
# test.sh has the same semantics (missing exit file defaults to "1").
# (#287 item 3) Anything but a whole number fails closed too.
$tscParsed = 0
$tscExit = if ($null -ne $tscExit -and [int]::TryParse("$tscExit", [ref]$tscParsed)) { $tscParsed } else { 1 }

$tscSilent = $false
if ($tscExit -ne 0) {
    $tscLines = @(Get-Content $TscOutputFile -ErrorAction SilentlyContinue | Where-Object { "$_".Trim() })
    $tscBytes = if (Test-Path $TscOutputFile) { (Get-Item $TscOutputFile).Length } else { "no" }
    $tscSilent = $tscLines.Count -eq 0
    Write-Host ""
    if ($tscSilent) {
        # A tsc with errors prints them, so an empty file is the job failing
        # (it died, or its node was cut), not the code.
        Write-Host "X Type check failed without output: the tsc job, not a type error" -ForegroundColor Red
    } else {
        Write-Host "X TypeScript type errors found" -ForegroundColor Red
        $tscLines | ForEach-Object { Write-Host $_ }
    }
    # What the job itself says, so a red names its cause.
    $why = if ($tscJobReason) { ": $($tscJobReason.Message)" } else { "" }
    Write-Host ("  tsc job: state {0}{1}; returned {2} of {3} object(s); output file {4} bytes" -f $tscJobState, $why, $tscReturned, $tscRaw.Count, $tscBytes)
    foreach ($e in @($tscJobErrors)) { Write-Host "  tsc job error: $e" }
} else {
    Write-Host "OK Type check passed" -ForegroundColor Green
}

Remove-Item $TscOutputFile -ErrorAction SilentlyContinue

$testsTscExit = 0
$gatesRed = @()
if ($FastLane) {
    if ($TestsTscJob) {
        # The lane's scoped ratchet; same fail-closed semantics as the full one.
        $testsTscExit = Receive-Job -Job $TestsTscJob -Wait -AutoRemoveJob | Select-Object -Last 1
        if ($null -eq $testsTscExit -or "$testsTscExit" -eq "") { $testsTscExit = 1 }
        $testsTscExit = [int]$testsTscExit
        if ($testsTscExit -ne 0) {
            Write-Host ""
            Write-Host "X Test-suite type drift in the lane's files exceeds the frozen baseline" -ForegroundColor Red
            Get-Content $TestsTscOutputFile | ForEach-Object { Write-Host $_ }
        } else {
            Write-Host "OK Tests type-drift ratchet holding on the lane's files" -ForegroundColor Green
        }
        Remove-Item $TestsTscOutputFile -ErrorAction SilentlyContinue
        Write-Host "!! Lane: lint + the static checks skipped (tsc and the lane's tests ratchet ran). Full .\test.ps1 or -Gates runs them." -ForegroundColor Yellow
    } else {
        Write-Host ("!! Fast lane: lint + the static checks skipped ({0}; tsc ran). Full .\test.ps1 or -Gates runs them." -f $(if ($Shard) { "single-shard run" } else { "filtered run" })) -ForegroundColor Yellow
    }
} else {
# Lint and the static gates (scripts\run-gates.mjs). $gatesRed is the red
# labels in list order. The report exits 0 with an empty red list or 1 with
# the labels in it; anything else (no red file, a crash, an exit that
# disagrees with the list) is the report failing, and that is red too.
$null = Receive-Job -Job $GatesJob -Wait -AutoRemoveJob
if ($GatesPostJob) { $null = Receive-Job -Job $GatesPostJob -Wait -AutoRemoveJob }
node (Join-Path $PSScriptRoot "scripts\run-gates.mjs") report --dir $GatesDir --style ps1
$reportExit = $LASTEXITCODE
$gatesRedFile = Join-Path $GatesDir "red"
$gatesRed = @()
if (Test-Path $gatesRedFile) { $gatesRed = @(Get-Content $gatesRedFile | Where-Object { $_ }) }
$reportOk = (Test-Path $gatesRedFile) -and (($reportExit -eq 0 -and $gatesRed.Count -eq 0) -or ($reportExit -eq 1 -and $gatesRed.Count -gt 0))
if (-not $reportOk) { $gatesRed = @("static-gates-report") }
Remove-Item $GatesDir -Recurse -Force -ErrorAction SilentlyContinue
}

# #437: capability-suite coverage gate. A green run that silently skipped whole
# describeIf categories (GPU / native FS / archive) is under-covering, which
# reads as "verified" when it isn't. Enforce only on a FULL run (a -Filter or
# -Shard run legitimately under-covers); MAGERIE_HEADLESS=1 acknowledges a genuinely
# capability-less CI box. (Matches test.sh.)
$gateExit = 0
Write-Host ("OK Capability suites (describeIf): ran {0}, skipped {1}" -f $condRan, $condSkipped) -ForegroundColor Green
if ($platGated -gt 0) {
    Write-Host ("  {0} platform-gated suite(s) skipped by design: {1}" -f $platGated, $platNames) -ForegroundColor Yellow
}
# Why single tests skipped: shard tallies never reach the console (#899). A
# full run holds them against the baseline (#922 M12). (Matches test.sh.)
$skipArgs = @()
if (-not $Partial) { $skipArgs = @("--baseline", (Join-Path $PSScriptRoot "scripts\skip-baseline.win.json")) }
$skipReasons = $output | node (Join-Path $PSScriptRoot "scripts\skip-reasons.mjs") @skipArgs
$skipBaselineExit = if ($Partial) { 0 } else { $LASTEXITCODE }
if ($skipReasons) { Write-Host ($skipReasons -join "`n") -ForegroundColor $(if ($skipBaselineExit -eq 0) { "Yellow" } else { "Red" }) }
if ($condSkipped -gt 0) {
    if ($Partial) {
        Write-Host "  (filtered or single-shard run - capability-skip guard not enforced)" -ForegroundColor Yellow
    } elseif ($env:MAGERIE_HEADLESS -eq "1") {
        Write-Host ("  MAGERIE_HEADLESS=1 set - {0} capability suite(s) skipped, not enforced" -f $condSkipped) -ForegroundColor Yellow
    } else {
        Write-Host ""
        Write-Host ("X {0} capability suite(s) SKIPPED on a full run - UNDER-COVERAGE" -f $condSkipped) -ForegroundColor Red
        Write-Host "  A native capability (GPU / FS / archive) was unavailable at test-host startup," -ForegroundColor Red
        Write-Host "  so these describeIf suites did not run (skipped != failed = a silent green):" -ForegroundColor Red
        Write-Host ("  {0}" -f $condNames) -ForegroundColor Yellow
        Write-Host "  The skip may be transient (re-run) or DETERMINISTIC on this box: a vendored" -ForegroundColor Yellow
        Write-Host "  dependency or hardware the suite needs is absent. Check the skipped test file's" -ForegroundColor Yellow
        Write-Host "  header comment for the remedy (e.g. inference-onnx-runtime.test.tsx documents" -ForegroundColor Yellow
        Write-Host "  scripts/fetch-onnxruntime.ps1 + a cmake reconfigure). Genuinely headless box:" -ForegroundColor Yellow
        Write-Host "  set MAGERIE_HEADLESS=1." -ForegroundColor Yellow
        $gateExit = 1
    }
}

# Fail closed if the binary itself exited non-zero beyond reported test
# failures (e.g. a crash during shutdown after results were written).
# Under -Parallel, $exitCode is the first non-zero shard's code. (#287 item 3)
$binExit = if ($null -ne $exitCode) { [int]$exitCode } else { 0 }
if ($binExit -ne 0 -and $failed -eq 0) {
    Write-Host ""
    Write-Host ("X Test binary exited with code {0} despite 0 reported failures" -f $binExit) -ForegroundColor Red
}

# H4: the overall verdict is the LAST line, always. The "All tests passed"
# headline above is printed before the tsc / lint / checker / capability gates
# run, so a run can be green by headline and red by exit code ~150 lines later
# (the under-coverage gate did exactly that and got relayed as green). Every
# gate contributes a reason so the tail says WHICH one went red; the earlier
# lines stay as they are because other tooling greps them. Same shape and
# wording as test.sh.
$redReasons = @()
if ($failed -ne 0) { Add-Red ("{0} test(s) failed" -f $failed) "tests" }
if ($tscExit -ne 0) {
    if ($tscSilent) { Add-Red "tsc (no output: the job, $tscJobState)" "tsc" "output=empty" "job=$tscJobState" }
    else { Add-Red "tsc" "tsc" }
}
foreach ($r in $gatesRed) { Add-Red $r "gate" "label=$r" }
if ($testsTscExit -ne 0) { Add-Red "tests-tsc-ratchet" "tests-tsc-ratchet" }
if ($gateExit -ne 0) { Add-Red "under-coverage" "under-coverage" }
if ($skipBaselineExit -ne 0) { Add-Red "skip-baseline" "skip-baseline" }
if ($writesExit -ne 0) { Add-Red "disk-writes" "disk-writes" }
if ($homeEntriesExit -ne 0) {
    $homeEntriesText -split "`n" | ForEach-Object { Write-Host $_ -ForegroundColor Red }
    Add-Red "home-entries" "home-entries"
} else {
    Write-Host "> $homeEntriesText" -ForegroundColor Blue
}
if ($shardPlanExit -ne 0) { Add-Red "shard-plan" "shard-plan" "message=$planProblem" }
if (@($script:waveBuilds | Select-Object -Unique).Count -gt 1) {
    Write-Host "X The app or a test bundle was rebuilt between two waves: not one build's run" -ForegroundColor Red
    Add-Red "waves of different builds" "waves" "message=the waves ran different builds: $($script:waveBuilds -join ', ')"
}
if ($d3dDebugExit -ne 0) { Add-Red "d3d-debug" "d3d-debug" "message=$d3dDebugProblem" }
if ($windowShownProblem) { Add-Red "test window not seen" "window-not-seen" "message=$windowShownProblem" }
if ($computeCb.Count -gt 0) { Add-Red "compute-cb" "compute-cb" ("message={0} kernel(s); first: {1}" -f $computeCb.Count, $computeCb[0]) }
if ($binExit -ne 0) { Add-Red ("binary exit {0}" -f $binExit) "binary-exit" "code=$binExit" }
foreach ($h in $exitHangs) {
    $hangFields = @("exit-hang")
    if ($h -match '^shard (\d+/\d+)$') { $hangFields += "shard=$($Matches[1])" }
    Add-Red ("{0} hung on exit" -f $h) @hangFields
}

# Each test process writes its scratch to its own magerie-test-<pid> folder
# (#697) under the temp dir. A green run removes them; a red run keeps them
# to inspect, and the next run's dead-pid prune sweeps them. Start-Process
# returns the Magerie process itself, so its pid names the folder.
$runTempDirs = @()
foreach ($testProc in $testProcs) {
    if ($null -ne $testProc) {
        $runTempDirs += Join-Path ([System.IO.Path]::GetTempPath()) ("magerie-test-{0}" -f $testProc.Id)
    }
}

Write-RunVerdict
Write-Host ""
if ($redReasons.Count -gt 0) {
    $kept = @($runTempDirs | Where-Object { Test-Path -LiteralPath $_ -PathType Container })
    if ($kept.Count -gt 0) {
        Write-Host "Kept for inspection (removed by the next run):" -ForegroundColor Yellow
        $kept | ForEach-Object { Write-Host ("  {0}" -f $_) }
    }
    Save-RedLogs
    Write-Host ("X SUITE RED (exit 1): {0}{1}{2}" -f ($redReasons -join ", "), $flavourTag, $script:verdictNote) -ForegroundColor Red
    Remove-PortSlot
    exit 1
}
foreach ($dir in $runTempDirs) {
    $leaf = Split-Path -Leaf $dir
    if ($leaf -match '^magerie-test-\d+$' -and (Test-Path -LiteralPath $dir -PathType Container)) {
        Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
Write-Host ("OK SUITE GREEN (exit 0){0}{1}" -f $flavourTag, $script:verdictNote) -ForegroundColor Green
Remove-PortSlot
exit 0
