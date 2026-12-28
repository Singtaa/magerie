# Start-DisplayHold: starts scripts\display-hold.ps1 hidden for a run, waits for
# its -Status verdict, and prints it, so a hold that does not hold says so in
# the run's output instead of failing in a hidden window. Dot-sourced by
# test.ps1 and golden-path.ps1; the caller kills the returned process when its
# run ends.
function Start-DisplayHold([string]$Root, [int]$Parent, [int]$MaxMinutes) {
    $status = Join-Path ([IO.Path]::GetTempPath()) "magerie-display-hold-$Parent.txt"
    Remove-Item -LiteralPath $status -Force -ErrorAction SilentlyContinue
    $hold = Start-Process (Get-Process -Id $Parent).Path -WindowStyle Hidden -PassThru -ArgumentList @(
        "-NoProfile", "-File", "`"$(Join-Path $Root 'scripts\display-hold.ps1')`"",
        "-Parent", $Parent, "-MaxMinutes", $MaxMinutes, "-Status", "`"$status`"")
    # Add-Type compiles first: a second or two. A verdict line ends with a newline.
    # "$(...)" and not [string](...): an empty pipeline casts to $null.
    $deadline = (Get-Date).AddSeconds(20)
    $line = ""
    while ((Get-Date) -lt $deadline) {
        $text = "$(Get-Content -LiteralPath $status -Raw -ErrorAction SilentlyContinue)"
        if ($text.EndsWith("`n")) { $line = $text.Trim(); break }
        if ($hold.HasExited) { Start-Sleep -Milliseconds 200; $line = "$(Get-Content -LiteralPath $status -Raw -ErrorAction SilentlyContinue)".Trim(); break }
        Start-Sleep -Milliseconds 100
    }
    if ($line -like "held*") {
        Write-Host "> Display held on for the run: $line" -ForegroundColor Blue
    } else {
        if (-not $line) { $line = if ($hold.HasExited) { "it exited with $($hold.ExitCode) and no verdict" } else { "no verdict in 20 s" } }
        Write-Host "! Display NOT held: $line. A display that sleeps mid-run skips the vsync cases." -ForegroundColor Yellow
    }
    return $hold
}
