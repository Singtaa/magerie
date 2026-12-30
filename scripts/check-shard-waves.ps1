# Self-test for scripts/shard-waves.ps1, test.ps1's shards in waves and
# MAGERIE_WAVE_HOLD. Run by test.ps1 on every full run (scripts/run-gates.mjs,
# Windows only); standalone, about 30 s, nothing built:
#   pwsh -NoProfile -File scripts/check-shard-waves.ps1
#
# The shards are small node stand-ins that write a log, sleep and exit. One
# more node process plays the temperature recorder: it rewrites the hold file
# every 0.1 s, and says `hold` for a while when a stand-in asks it to. Each
# case ends in the real run-verdict.mjs.

$ErrorActionPreference = "Stop"
$Work = Join-Path ([System.IO.Path]::GetTempPath()) ("magerie-shard-waves-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $Work | Out-Null
$HoldFile = Join-Path $Work "heat.txt"
$Ask = Join-Path $Work "ask.txt"
$Failures = New-Object System.Collections.Generic.List[string]

# argv: log, plan (say, ms, code, ask, askMs, child), shard index, shard total.
Set-Content -Path (Join-Path $Work "standin.mjs") -Encoding ascii -Value @'
import fs from "node:fs"
import { spawn } from "node:child_process"
const [log, planFile, i, n] = process.argv.slice(2)
const plan = JSON.parse(fs.readFileSync(planFile, "utf8"))
const child = plan.child ? spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "ignore" }) : null
if (child) fs.writeFileSync(planFile + ".child", String(child.pid))
fs.writeFileSync(log, "  > START: one\n" + (plan.say ?? []).map(l => l + "\n").join(""))
if (plan.ask) setTimeout(() => fs.writeFileSync(plan.askFile, plan.ask), plan.askMs ?? 0)
setTimeout(() => {
    fs.appendFileSync(log, `__TEST_RESULTS_JSON__\n{"passed":1,"failed":0,"skipped":0,"duration":1,"suites":[],"standalone":[],"shardPlan":"${i}/${n} 1/${n} abcd"}\n__TEST_RESULTS_JSON_END__\n`)
    process.exit(plan.code ?? 0)
}, plan.ms ?? 200)
'@
# "hold <ms>": hold that long, then go. "die": the last word stays, never renewed.
Set-Content -Path (Join-Path $Work "recorder.mjs") -Encoding ascii -Value @'
import fs from "node:fs"
const [file, ask] = process.argv.slice(2)
let until = 0, misses = 0
setInterval(() => {
    let word = ""
    try { word = fs.readFileSync(ask, "utf8"); fs.rmSync(ask) } catch {}
    if (word === "die") process.exit(0)
    if (word) until = Date.now() + Number(word.split(" ")[1])
    fs.writeFileSync(file + ".new", Date.now() < until ? "hold 91 mean 60 s" : "go 52")
    try { fs.renameSync(file + ".new", file) } catch { fs.writeFileSync(file + ".misses", String(++misses)) }
}, 100)
setTimeout(() => process.exit(0), 120000)
'@

function Start-Node([string[]]$NodeArgs) {
    $quoted = $NodeArgs | ForEach-Object { "`"$_`"" }
    $p = Start-Process node -ArgumentList $quoted -PassThru -WindowStyle Hidden
    $null = $p.Handle
    return $p
}
function Start-Recorder {
    Remove-Item $HoldFile, $Ask -ErrorAction SilentlyContinue
    $script:recorder = Start-Node @((Join-Path $Work "recorder.mjs"), $HoldFile, $Ask)
    $t = Get-Date
    while (-not (Test-Path $HoldFile)) {
        if (((Get-Date) - $t).TotalSeconds -gt 10) { throw "the stand-in recorder did not start" }
        Start-Sleep -Milliseconds 50
    }
}
# As in test.ps1.
function Add-RunReason {
    param([Parameter(ValueFromRemainingArguments)][string[]]$Fields)
    $script:verdictReasons += @("--reason") + $Fields
}

# One run of $Shards stand-ins. $Plans["2.1"]: shard 2's first start; a start
# without a plan sleeps 0.2 s and exits 0.
function Invoke-Case {
    param([int]$Shards, [int]$AtOnce, [hashtable]$Plans = @{}, [string]$Hold = "", [int]$Seconds = 20, [int]$Stale = 60, [int]$MostSeconds = 60)
    # A fresh state, as a run of test.ps1 has.
    . (Join-Path $PSScriptRoot "shard-waves.ps1")
    $HoldStaleSeconds = $Stale
    $HoldMostSeconds = $MostSeconds
    $script:verdictReasons = @()
    $script:starts = @{}
    $logs = @(1..$Shards | ForEach-Object { Join-Path $Work "log-$_-$Shards.txt" })
    $logs | ForEach-Object { Remove-Item $_, ($_ -replace '\.txt$', '.stopped*.txt') -ErrorAction SilentlyContinue }
    $startShard = {
        param($k)
        $script:starts[$k + 1]++
        $key = "$($k + 1).$($script:starts[$k + 1])"
        $plan = if ($Plans[$key]) { $Plans[$key].Clone() } else { @{} }
        $plan.askFile = $Ask
        $planFile = Join-Path $Work "plan-$key.json"
        [System.IO.File]::WriteAllText($planFile, ($plan | ConvertTo-Json))
        Start-Node @((Join-Path $Work "standin.mjs"), $logs[$k], $planFile, $k, $Shards)
    }
    $from = Get-Date
    $said = Invoke-ShardWaves -Names @(1..$Shards | ForEach-Object { "$_/$Shards" }) -Logs $logs -AtOnce $AtOnce -Seconds $Seconds -HoldFile $Hold `
        -Start $startShard -Build { "b1" } -Started { param($procs) } 6>&1 | Out-String
    $input1 = Join-Path $Work "input.txt"
    $texts = @($logs | Where-Object { Test-Path $_ } | ForEach-Object { [System.IO.File]::ReadAllText($_) })
    [System.IO.File]::WriteAllText($input1, ($texts -join "`n"))
    $out = Join-Path $Work "verdict.json"
    $nodeArgs = @((Join-Path $PSScriptRoot "run-verdict.mjs"), "test", "--out", $out, "--mode", "full", "--parallel", "$Shards", "--input", $input1, "--waves", "$($script:waveCount)") + $script:verdictWaves + $script:verdictReasons
    & node @nodeArgs
    return @{ said = $said; seconds = ((Get-Date) - $from).TotalSeconds; verdict = (Get-Content $out -Raw | ConvertFrom-Json)
        starts = (1..$Shards | ForEach-Object { "$([int]$script:starts[$_])" }) -join " "; logs = $logs }
}
function Assert-That([string]$What, [bool]$Ok, $Got) {
    if ($Ok) { Write-Host "  ok  $What" } else { $Failures.Add($What); Write-Host "  FAIL $What" -ForegroundColor Red; Write-Host ($Got | ConvertTo-Json -Depth 6) }
}
function Test-Alive([int]$ProcessId) { return [bool](Get-Process -Id $ProcessId -ErrorAction SilentlyContinue) }

$fail = "  x FAIL: planted `"red`" (5ms) [js/tests/a.test.tsx]"
$recorder = $null
try {
    $r = Invoke-Case -Shards 3 -AtOnce 2 -Plans @{ "2.1" = @{ code = 1; say = @($fail) } }
    Assert-That "no hold file: two waves, each shard once, its code kept, nothing about a hold" `
        ($r.starts -eq "1 1 1" -and ($script:shardCodes -join " ") -eq "0 1 0" -and $r.verdict.waves.Count -eq 2 -and $r.verdict.green -and $r.said -notmatch "Hold|held|stop" -and $script:heldReds.Count -eq 0) $r

    $r = Invoke-Case -Shards 2 -AtOnce 2 -Seconds 1 -Plans @{ "2.1" = @{ ms = 15000 } }
    Assert-That "no hold file: a shard past its deadline is stopped and named" `
        ($script:timedOut -and ($script:shardTimedOut -join " ") -eq "False True" -and $r.verdict.waves[0].cut[0] -eq "2/2" -and -not $r.verdict.green) $r

    Start-Recorder
    Set-Content $Ask "hold 2500" -NoNewline
    Start-Sleep -Milliseconds 400
    $r = Invoke-Case -Shards 2 -AtOnce 1 -Seconds 2 -Hold $HoldFile
    Assert-That "a hold before a wave: it waits, off the wave's clock, with one line at each end" `
        ($r.starts -eq "1 1" -and $r.seconds -gt 2 -and $r.verdict.green -and $r.verdict.waves[0].seconds -le 1 -and [regex]::Matches($r.said, "Hold at").Count -eq 1 -and [regex]::Matches($r.said, "Go at").Count -eq 1) $r

    $r = Invoke-Case -Shards 3 -AtOnce 1 -Hold $HoldFile -Plans @{ "2.1" = @{ ms = 15000; ask = "hold 800"; child = $true } }
    $child = [int](Get-Content (Join-Path $Work "plan-2.1.json.child"))
    Assert-That "a clean wave stopped once runs again: green, one held wave, every shard counted once" `
        ($r.starts -eq "1 2 1" -and $r.verdict.green -and $r.verdict.counts.passed -eq 3 -and $r.verdict.waves[1].held -eq 1 -and $null -eq $r.verdict.waves[0].held -and $script:testProcs.Count -eq 3 -and $script:heldProcs.Count -eq 1 -and $r.seconds -lt 12) $r
    Assert-That "the stop ends the wave's process and its child, and nothing else" `
        (-not (Test-Alive $script:heldProcs[0].Id) -and -not (Test-Alive $child) -and -not $recorder.HasExited) @{ child = $child }

    $r = Invoke-Case -Shards 2 -AtOnce 1 -Hold $HoldFile -Plans @{ "2.1" = @{ ms = 15000; ask = "hold 500"; say = @($fail) } }
    $why = @($r.verdict.reasons)
    Assert-That "a FAIL from before the stop stays red though the second run is green" `
        ($r.starts -eq "1 2" -and -not $r.verdict.green -and $r.verdict.counts.failed -eq 0 -and $why.Count -eq 1 -and $why[0].kind -eq "held-red" -and $why[0].shard -eq "2/2" -and $why[0].test -match "^planted 'red' .*a\.test\.tsx\]$") $r
    Assert-That "its log is kept" ($script:heldLogs.Count -eq 1 -and (Get-Content $script:heldLogs[0] -Raw) -match "FAIL: planted") $script:heldLogs

    $r = Invoke-Case -Shards 2 -AtOnce 2 -Hold $HoldFile -Plans @{ "1.1" = @{ ms = 50; code = 5 }; "2.1" = @{ ms = 15000; ask = "hold 500"; askMs = 1500 } }
    $why = @($r.verdict.reasons)
    Assert-That "a shard that had died by itself before the stop stays red" `
        ($r.starts -eq "2 2" -and -not $r.verdict.green -and $why.Count -eq 1 -and $why[0].shard -eq "1/2" -and $why[0].test -eq "exit code 5") $r

    $stop = @{ ms = 15000; ask = "hold 300" }
    $r = Invoke-Case -Shards 3 -AtOnce 1 -Hold $HoldFile -Plans @{ "2.1" = $stop; "2.2" = $stop; "2.3" = $stop }
    $why = @($r.verdict.reasons)
    Assert-That "the third stop of a wave ends the run red: held, no later wave starts" `
        ($r.starts -eq "1 3 0" -and -not $r.verdict.green -and $why.Count -eq 1 -and $why[0].kind -eq "held" -and $why[0].stops -eq 3 -and $script:shardCodes.Count -eq 1 -and ($script:heldWaves -join ";") -eq "2/3 stopped 3 time(s)") $r

    $r = Invoke-Case -Shards 2 -AtOnce 1 -Hold $HoldFile -Stale 1 -MostSeconds 2 -Plans @{ "1.1" = @{ ms = 15000; ask = "die" } }
    $why = @($r.verdict.reasons)
    Assert-That "a dead recorder stops the wave, and the run ends red after the longest wait" `
        ($r.starts -eq "1 0" -and $why[0].kind -eq "held" -and $r.verdict.ranNothing -and $r.said -match "s old" -and $r.seconds -lt 12) $r

    Remove-Item $HoldFile
    $r = Invoke-Case -Shards 1 -AtOnce 1 -Hold $HoldFile -MostSeconds 1
    Assert-That "a hold file that never was: nothing starts" ($r.starts -eq "0" -and -not $r.verdict.green -and $r.said -match "no word in") $r
} finally {
    if ($recorder) { Stop-Process -Id $recorder.Id -Force -ErrorAction SilentlyContinue; $null = $recorder.WaitForExit(5000) }
    if (Test-Path "$HoldFile.misses") { Write-Host "  the stand-in recorder missed $(Get-Content "$HoldFile.misses") move(s) while the file was read" }
    Remove-Item $Work -Recurse -Force -ErrorAction SilentlyContinue
}
if ($Failures.Count -gt 0) { Write-Host "X shard waves: $($Failures.Count) check(s) failed" -ForegroundColor Red; exit 1 }
Write-Host "OK shard waves: a held wave runs again and its reds stay"
exit 0
