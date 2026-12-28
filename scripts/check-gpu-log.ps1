# Says whether a GPU log (build\gpu-log.csv, nvidia-smi CSV rows) covers a
# run, so a red that might be the box has GPU data for its moment (#961): its
# first row by the run's start (5 s grace), its last within 10 s of the end,
# and no two rows more than 10 s apart. A full test.ps1 run calls it on its own
# log; given any saved log and its run's times, it checks that one the same way.
# It is diagnostics: it prints one line, blue or red, and never fails a run.
#
# Usage:
#   & scripts\check-gpu-log.ps1 -Path build\gpu-log.csv -Start $StartTime -End (Get-Date)
#   pwsh -NoProfile -File scripts\check-gpu-log.ps1 -Path <csv> -Start "<run start>" -End "<run end>"
param(
    [Parameter(Mandatory)][string]$Path,
    [Parameter(Mandatory)][datetime]$Start,
    [Parameter(Mandatory)][datetime]$End
)

# A row's time is its first field; a row cut inside it (a stopped writer) is not a row.
$times = @(Get-Content $Path -ErrorAction SilentlyContinue | ForEach-Object {
    $t = [datetime]::MinValue
    if ([datetime]::TryParseExact(($_ -split ',')[0].Trim(), 'yyyy/MM/dd HH:mm:ss.fff',
            [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$t)) { $t }
})
if ($times.Count -eq 0) {
    Write-Host ("X GPU log: no rows in {0}" -f $Path) -ForegroundColor Red
    return
}
$first = $times[0]
$last = $times[-1]
$maxGap = 0.0
for ($i = 1; $i -lt $times.Count; $i++) {
    $maxGap = [Math]::Max($maxGap, ($times[$i] - $times[$i - 1]).TotalSeconds)
}
$late = @()
if ($first -gt $Start.AddSeconds(5)) { $late += "first row after the start" }
if ($last -lt $End.AddSeconds(-10)) { $late += "last row {0:0} s before the end" -f ($End - $last).TotalSeconds }
if ($maxGap -gt 10) { $late += "a gap over 10 s" }
$msg = "{0} rows {1:HH:mm:ss}-{2:HH:mm:ss}, largest gap {3:0.0} s, for the run {4:HH:mm:ss}-{5:HH:mm:ss}" -f $times.Count, $first, $last, $maxGap, $Start, $End
if ($late.Count -eq 0) {
    Write-Host ("> GPU log: {0}, covers it ({1})" -f $msg, $Path) -ForegroundColor Blue
} else {
    Write-Host ("X GPU log: {0}, does NOT cover it: {1} ({2})" -f $msg, ($late -join "; "), $Path) -ForegroundColor Red
}
