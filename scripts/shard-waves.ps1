# test.ps1's shards in waves, dot-sourced by it: Invoke-ShardWaves runs them,
# Wait-TestProcess / Stop-TestProcessTree serve its one-process mode too.
#
# MAGERIE_WAVE_HOLD=<file>: a run that can be stopped for a hot PC and lose one
# wave, not everything. A recorder outside rewrites the file every few seconds;
# its first word is `go` or `hold`. Anything but a fresh `go` holds: another
# word, no file, or one not rewritten for $HoldStaleSeconds (a dead recorder).
#   - Between waves: the next one waits for `go`. The wait is on no wave's clock.
#   - During a wave: its own processes are stopped, its results thrown away, and
#     it starts over after `go`.
#   - What it had already shown red stays red (`held-red`): a FAIL line, a
#     compute-cb or D3D error, a process that died by itself, a shard cut at
#     the deadline. Its log is kept beside the shard logs (*.stopped<n>.txt).
#   - A wave stopped $HoldMostStops times, or a wait past $HoldMostSeconds, ends
#     the run red (`held`).
# Self-test: check-shard-waves.ps1.

$HoldStaleSeconds = 60
$HoldMostStops = 3
$HoldMostSeconds = 7200

# What a run's waves left, for the caller: the finally, the merge, the verdict.
$script:testProcs = @()      # one per shard that counts; their pids name their temp folders
$script:shardCodes = @()
$script:shardTimedOut = @()
$script:timedOut = $false
$script:waveCount = 0        # how many the run needs
$script:verdictWaves = @()   # run-verdict.mjs --wave groups
$script:waveBuilds = @()
$script:heldProcs = @()      # processes of thrown-away waves
$script:heldLogs = @()       # their logs, where one had a red
$script:heldReds = @()       # those reds, in words
$script:heldWaves = @()      # "3/8 stopped 2 time(s)"
$script:heldOut = ""         # why the hold ended the run

# Wait for a test process until $Deadline, in short slices. A test process
# shares the console and exits on a Ctrl-C itself, which ends a long wait at
# once; the slices keep a Ctrl-C prompt even when one does not (a hung
# process), since PowerShell acts on it only between statements. The caller's
# finally then stops the run's processes (#822 item 28).
# A hold during the wait ends it too: $script:holdWhy says why.
function Wait-TestProcess {
    param($Proc, [datetime]$Deadline, [string]$HoldFile = "")
    $script:holdWhy = ""
    while (-not $Proc.WaitForExit(250)) {
        if ((Get-Date) -ge $Deadline) { return $false }
        if ($HoldFile) {
            $script:holdWhy = Get-WaveHold $HoldFile
            if ($script:holdWhy) { return $false }
        }
    }
    return $true
}

# Stop a test process that still runs, with its child processes (taskkill /T:
# a test that spawns a shell or node leaves no orphan; Process.Kill($true)
# needs .NET Core).
function Stop-TestProcessTree {
    param($Proc)
    if ($null -ne $Proc -and -not $Proc.HasExited) {
        & taskkill.exe /T /F /PID $Proc.Id 2>&1 | Out-Null
        # ExitCode throws until the process has exited.
        $null = $Proc.WaitForExit(10000)
    }
}

# "" on a fresh `go`, else why not. A read that misses (the recorder is moving
# a new file over this one) keeps the last word until that is stale.
$script:holdSaid = ""
$script:holdWritten = [datetime]::MinValue
function Get-WaveHold {
    param([string]$File)
    try {
        $stream = [System.IO.File]::Open($File, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]"ReadWrite, Delete")
        try { $said = (New-Object System.IO.StreamReader($stream)).ReadToEnd().Trim() } finally { $stream.Dispose() }
        $written = (Get-Item -LiteralPath $File -ErrorAction Stop).LastWriteTimeUtc
        if ($said) { $script:holdSaid = $said; $script:holdWritten = $written }
    } catch {}
    if ($script:holdWritten -eq [datetime]::MinValue) { return "no word in $File" }
    $age = [int]([datetime]::UtcNow - $script:holdWritten).TotalSeconds
    if ([math]::Abs($age) -gt $HoldStaleSeconds) { return "$File is $age s old" }
    if ($script:holdSaid -match '^go\b') { return "" }
    return ($script:holdSaid -split "\r?\n")[0]
}

# Wait for `go`. False: none within $HoldMostSeconds.
function Wait-WaveHold {
    param([string]$File, [string]$Next)
    $why = Get-WaveHold $File
    if (-not $why) { return $true }
    $from = Get-Date
    Write-Host ("> Hold at {0:HH:mm:ss}: {1} waits ({2})" -f $from, $Next, $why) -ForegroundColor Yellow
    while (Get-WaveHold $File) {
        if (((Get-Date) - $from).TotalSeconds -ge $HoldMostSeconds) { return $false }
        Start-Sleep -Milliseconds 500
    }
    Write-Host ("> Go at {0:HH:mm:ss}: {1} starts after {2} s" -f (Get-Date), $Next, [int]((Get-Date) - $from).TotalSeconds) -ForegroundColor Yellow
    return $true
}

# What a stopped shard had already shown red, in words.
function Get-StoppedReds {
    param([string]$Log, $Proc, [bool]$Ended, [bool]$Cut)
    $reds = @()
    $text = if (Test-Path -LiteralPath $Log) { [System.IO.File]::ReadAllText($Log) } else { "" }
    $pattern = '(?m)^(?:\s*\S+ FAIL: (.+?)|(\[compute-cb\] .+?)|(\[d3d-debug\]\[(?:ERROR|CORRUPTION)\].*?))\r?$'
    foreach ($m in [regex]::Matches($text, $pattern)) { $reds += "$($m.Groups[1].Value)$($m.Groups[2].Value)$($m.Groups[3].Value)".Trim() }
    if ($Cut) { $reds += "cut at the deadline" }
    elseif ($Ended -and $Proc.ExitCode -ne 0 -and $reds.Count -eq 0) { $reds += "exit code $($Proc.ExitCode)" }
    return @($reds | Select-Object -Unique)
}

# The hold ended the run: no wave starts after this.
function Stop-HeldRun {
    param([string]$Shards, [int]$Stops, [string]$Why)
    $script:heldOut = "shards ${Shards}: $Why"
    Add-RunReason held "shards=$Shards" "stops=$Stops" "message=$Why"
    Write-Host "X Held: $($script:heldOut); the run ends here" -ForegroundColor Red
}

# Run shard k's process for every k, $AtOnce at a time; each wave ends before
# the next starts and has $Seconds of its own. A red wave does not stop the
# run: the next one's results still count.
#   -Names    each shard as the verdict names it ("1/8")
#   -Logs     each shard's log
#   -Start    { param($k) } starts shard k, returns its process
#   -Build    {} the build the wave runs, as a short hash
#   -Started  { param($procs) } once a wave's processes run
function Invoke-ShardWaves {
    param([string[]]$Names, [string[]]$Logs, [int]$AtOnce, [int]$Seconds,
        [scriptblock]$Start, [scriptblock]$Build, [scriptblock]$Started, [string]$HoldFile = "")
    $script:waveCount = [int][math]::Ceiling($Names.Count / $AtOnce)
    for ($w = 0; $w -lt $script:waveCount; $w++) {
        $first = $w * $AtOnce
        $last = [math]::Min($first + $AtOnce, $Names.Count) - 1
        $waveNames = $Names[$first..$last] -join ","
        $stops = 0
        while ($true) {
            if ($HoldFile -and -not (Wait-WaveHold $HoldFile "wave $($w + 1) of $($script:waveCount)")) {
                Stop-HeldRun $waveNames $stops "no go for $HoldMostSeconds s"
                return
            }
            $waveBuild = & $Build
            $script:waveBuilds += $waveBuild
            $waveStart = Get-Date
            $before = $script:testProcs.Count
            $procs = @()
            foreach ($k in $first..$last) {
                Remove-Item -LiteralPath $Logs[$k] -ErrorAction SilentlyContinue
                # Into $testProcs at once: the caller's finally stops what it lists.
                $proc = & $Start $k
                $script:testProcs += $proc
                $procs += $proc
            }
            & $Started $procs
            # One deadline a wave: its shards run at the same time.
            $deadline = $waveStart.AddSeconds($Seconds)
            $codes = @()
            $cut = @()
            $held = ""
            foreach ($p in $procs) {
                $ended = Wait-TestProcess $p $deadline $HoldFile
                if ($script:holdWhy) { $held = $script:holdWhy; break }
                if (-not $ended) { Stop-TestProcessTree $p }
                $cut += -not $ended
                $codes += $p.ExitCode
            }
            if (-not $held) { break }

            $stops++
            # Asked before the stop, which gives a process a code not its own.
            $endedItself = @($procs | ForEach-Object { $_.HasExited })
            foreach ($p in $procs) { Stop-TestProcessTree $p }
            Write-Host ("X Wave {0} of {1} (shards {2}) stopped, {3} of {4} time(s): {5}" -f ($w + 1), $script:waveCount, $waveNames, $stops, $HoldMostStops, $held) -ForegroundColor Yellow
            for ($i = 0; $i -lt $procs.Count; $i++) {
                $log = $Logs[$first + $i]
                $reds = @(Get-StoppedReds $log $procs[$i] $endedItself[$i] ($i -lt $cut.Count -and $cut[$i]))
                if ($reds.Count -gt 0) {
                    $name = $Names[$first + $i]
                    # The verdict goes over a command line: the log holds the rest.
                    foreach ($red in ($reds | Select-Object -First 20)) {
                        $script:heldReds += "$name $red"
                        Add-RunReason held-red "shard=$name" "stop=$stops" "test=$($red.Substring(0, [math]::Min(300, $red.Length)) -replace '"', "'")"
                        Write-Host "  stays red: shard $name $red" -ForegroundColor Red
                    }
                    if ($reds.Count -gt 20) { Write-Host "  and $($reds.Count - 20) more, in its log" -ForegroundColor Red }
                    if (Test-Path -LiteralPath $log) {
                        $kept = $log -replace '\.txt$', ".stopped$stops.txt"
                        Move-Item -LiteralPath $log $kept -Force
                        $script:heldLogs += $kept
                    }
                }
                Remove-Item -LiteralPath $log -ErrorAction SilentlyContinue
            }
            $script:testProcs = @($script:testProcs | Select-Object -First $before)
            $script:heldProcs += $procs
            $script:heldWaves = @($script:heldWaves | Where-Object { $_ -notlike "$waveNames stopped *" }) + "$waveNames stopped $stops time(s)"
            if ($stops -ge $HoldMostStops) {
                Stop-HeldRun $waveNames $stops "stopped $stops times"
                return
            }
        }
        $waveSeconds = [int]((Get-Date) - $waveStart).TotalSeconds
        $waveCut = @(for ($i = 0; $i -lt $procs.Count; $i++) { if ($cut[$i]) { $Names[$first + $i] } })
        $script:shardCodes += $codes
        $script:shardTimedOut += $cut
        if ($waveCut.Count -gt 0) { $script:timedOut = $true }
        $script:verdictWaves += @("--wave", "shards=$waveNames", "seconds=$waveSeconds", "build=$waveBuild")
        if ($waveCut.Count -gt 0) { $script:verdictWaves += "cut=$($waveCut -join ',')" }
        if ($stops -gt 0) { $script:verdictWaves += "held=$stops" }
        Write-Host ("> Wave {0} of {1}: shards {2} in {3} s of {4}{5}{6}" -f ($w + 1), $script:waveCount, $waveNames, $waveSeconds, $Seconds,
            $(if ($waveCut.Count -gt 0) { ", cut: $($waveCut -join ', ')" }), $(if ($stops -gt 0) { ", after $stops stop(s)" })) -ForegroundColor $(if ($waveCut.Count -gt 0) { "Red" } else { "Blue" })
    }
}
