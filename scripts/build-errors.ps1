# Show-BuildErrors: the diagnostics of a failed Windows native build, read
# from its full log (build\build-cpp.log). Dot-sourced by test.ps1, run.ps1
# and golden-path.ps1 after a `cmake --build` that exited non-zero.
#
# A parallel MSBuild prints the real error mid-build, so the log's tail holds
# only MSB8066 and the dependency lines after it. The patterns cover each
# tool the build runs: MSVC (C####), the linker (LNK####), MSBuild (MSB####),
# the resource compiler (RC####), and cargo / rustc for the spreadsheet
# engine (`error:` and `error[E####]:` with the two lines after them, which
# hold the reason and the `-->` source line, and the "process didn't exit
# successfully" line naming the failed command). Before
# the cargo patterns, a sheet engine failure showed as MSB8066 alone.

function Show-BuildErrors([string]$Log, [int]$Max = 40) {
    if (-not (Test-Path $Log)) { Write-Host "(no build log at $Log)" -ForegroundColor Yellow; return }
    $lines = @(Get-Content $Log)
    # A cargo error says what in its first line and why in the next ones
    # ("rustc 1.87.0 is not supported" / "magerie_sheet requires rustc
    # 1.88"), so those keep two lines after; the MSVC codes are one line.
    # MSBuild rewrites a custom build's `error: x` as `CUSTOMBUILD : error : x`
    # (seen on the box, 8 Nov 2026), so both shapes count.
    $keep = [System.Collections.Generic.SortedSet[int]]::new()
    for ($i = 0; $i -lt $lines.Count; $i++) {
        $l = $lines[$i]
        if ($l -match 'error\s+(C|LNK|MSB|RC)\d' -or $l -match "process didn't exit successfully") { [void]$keep.Add($i) }
        elseif ($l -match '^\s*error(\[E\d+\])?:' -or $l -match 'CUSTOMBUILD\s*:\s*error\b') { foreach ($j in $i..[Math]::Min($i + 2, $lines.Count - 1)) { [void]$keep.Add($j) } }
    }
    $errs = @($keep | Select-Object -Last $Max | ForEach-Object { $lines[$_] })
    if ($errs.Count) {
        Write-Host "--- build errors ---" -ForegroundColor Red
        $errs | ForEach-Object { Write-Host $_ }
    }
    Write-Host "Full build log: $Log" -ForegroundColor Yellow
}
