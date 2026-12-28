# Returns how many projects a dev `cmake --build . --config Release --parallel N`
# runs side by side (MSBuild /m:N) in test.ps1, golden-path.ps1, run.ps1,
# bench.ps1, make-fixture.ps1, release-steam.ps1 and release-windows.ps1.
# Twin of scripts/build-jobs.sh.
#
# The compile-level parallelism inside the Magerie project is /MP, set in
# CMakeLists.txt (Visual Studio generators). This bounds the project level:
#   MAGERIE_BUILD_JOBS   if set to a positive integer, that;
#   otherwise            the physical cores (Win32_Processor.NumberOfCores);
#   fallback             half the logical processors, at least 1.
# Always returns one positive integer.

if ($env:MAGERIE_BUILD_JOBS -match '^[0-9]+$' -and [int]$env:MAGERIE_BUILD_JOBS -gt 0) {
    return [int]$env:MAGERIE_BUILD_JOBS
}
$cores = 0
try {
    $cores = [int]((Get-CimInstance -ClassName Win32_Processor -ErrorAction Stop | Measure-Object -Property NumberOfCores -Sum).Sum)
} catch {
    $cores = 0
}
if ($cores -lt 1) { $cores = [Math]::Max(1, [int][Math]::Floor([Environment]::ProcessorCount / 2)) }
return $cores
