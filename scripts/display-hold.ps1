# Holds the display on, and the box awake, while a gate runs: a full test.ps1
# run and every golden-path.ps1 run start it. A
# sleeping display has no vsync, so the vsync cases skip and an unattended gate
# would prove nothing about them, whether the display was already off at its
# idle timeout or reaches it mid-run. Twin of display-hold.sh --screen
# (`caffeinate -i -d -w <pid>`), which on the Mac never wakes a display that
# is already off (#1007).
#
# The request (ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED)
# belongs to this process's thread and ends with it: when the caller kills it
# at the end of the run, when -Parent exits, or after -MaxMinutes (the bound
# for a run stopped with Ctrl+C in a shell that stays open). A zero-distance
# mouse move first wakes a display that is already off (caffeinate -u); it
# moves nothing.

# Hidden, it reports through -Status: one line, "held" once the system
# execution state reads back with the display flag, else "failed: ..." and
# exit 1. Start it with Start-DisplayHold (display-hold-start.ps1).
param([int]$Parent = 0, [int]$MaxMinutes = 30, [string]$Status = "")
$ErrorActionPreference = "Stop"

function Write-Status([string]$line) {
    if ($Status) { Set-Content -LiteralPath $Status -Value $line -Encoding utf8 }
}

Add-Type -Namespace MagerieDisplayHold -Name Native -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, uint data, System.UIntPtr extra);
[DllImport("powrprof.dll")] public static extern uint CallNtPowerInformation(int level, System.IntPtr inBuf, uint inLen, out uint state, uint outLen);
'@
# The flags in decimal: a hex literal past 0x7FFFFFFF is a negative Int32 in
# PowerShell, and its [uint32] cast throws.
$ES_CONTINUOUS = [uint32]2147483648
$ES_DISPLAY_REQUIRED = [uint32]2
$ES_SYSTEM_REQUIRED = [uint32]1
try {
    # Returns the previous state, or 0 when the call failed.
    $prev = [MagerieDisplayHold.Native]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_DISPLAY_REQUIRED -bor $ES_SYSTEM_REQUIRED)
    if ($prev -eq 0) { throw "SetThreadExecutionState returned 0" }
    # SystemExecutionState (level 16): the requests every thread holds now.
    $state = [uint32]0
    $nt = [MagerieDisplayHold.Native]::CallNtPowerInformation(16, [IntPtr]::Zero, 0, [ref]$state, 4)
    if ($nt -ne 0) { throw ("CallNtPowerInformation returned 0x{0:X8}" -f $nt) }
    if (($state -band $ES_DISPLAY_REQUIRED) -eq 0) { throw ("the system state reads 0x{0:X8}, no display request" -f $state) }
} catch {
    Write-Status "failed: $($_.Exception.Message)"
    [Console]::Error.WriteLine("display-hold: failed: $($_.Exception.Message)")
    exit 1
}
# MOUSEEVENTF_MOVE by (0, 0): counts as input, so a display already off wakes.
[MagerieDisplayHold.Native]::mouse_event(0x0001, 0, 0, 0, [UIntPtr]::Zero)
Write-Status ("held (system state 0x{0:X8})" -f $state)

$until = (Get-Date).AddMinutes($MaxMinutes)
while ((Get-Date) -lt $until) {
    if ($Parent -gt 0 -and -not (Get-Process -Id $Parent -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Seconds 2
}
[void][MagerieDisplayHold.Native]::SetThreadExecutionState($ES_CONTINUOUS)
