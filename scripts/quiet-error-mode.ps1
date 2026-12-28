# Windows: a launch from a test lane must fail quietly, never put a "System
# Error" box on the desktop of the person at the PC (31 Oct: an exe whose
# import, velopack_libc.dll, was not beside it left one up until someone
# closed it, and the test process waited on it until its 600 s timeout).
#
# A process created with CreateProcess inherits its parent's error mode, so a
# launcher that calls Set-QuietErrorMode first makes what it starts with & exe,
# Start-Process -NoNewWindow or Start-QuietProcess inherit
# SEM_FAILCRITICALERRORS | SEM_NOOPENFILEERRORBOX: a missing DLL then ends the
# launch at once with exit 0xC0000135 (STATUS_DLL_NOT_FOUND). Start-Process
# -WindowStyle goes through ShellExecute instead, and that child gets the
# default mode, so the box comes back (measured on the box, 31 Oct): start an
# app hidden with Start-QuietProcess -Hidden, never Start-Process -WindowStyle.
# node sets the quiet mode for itself (libuv), so what node spawns is quiet.
# test.ps1, golden-path.ps1 and guard-run.ps1 each call Set-QuietErrorMode.
# Self-test: scripts/check-quiet-error-mode.ps1.

$script:SEM_FAILCRITICALERRORS = 0x0001
$script:SEM_NOOPENFILEERRORBOX = 0x8000

function Get-ErrorModeApi {
    if (-not ("MagerieErrorMode" -as [type])) {
        Add-Type -TypeDefinition @"
using System.Runtime.InteropServices;
public static class MagerieErrorMode {
    [DllImport("kernel32.dll")] public static extern uint SetErrorMode(uint mode);
    [DllImport("kernel32.dll")] public static extern uint GetErrorMode();
}
"@
    }
    [MagerieErrorMode]
}

# Adds the two flags to this process's mode (keeping any others it has) and
# returns the mode it had before.
function Set-QuietErrorMode {
    $api = Get-ErrorModeApi
    $before = $api::GetErrorMode()
    [void]$api::SetErrorMode($before -bor $script:SEM_FAILCRITICALERRORS -bor $script:SEM_NOOPENFILEERRORBOX)
    $before
}

# Start-Process -PassThru's twin through CreateProcess, so the child keeps this
# process's error mode. -Hidden asks for SW_HIDE in its STARTUPINFO, which
# .NET passes on in PowerShell 7. Windows PowerShell 5.1's .NET Framework
# drops it there, so 5.1 keeps Start-Process -WindowStyle Hidden (and the
# default error mode) rather than show the window.
function Start-QuietProcess {
    param([Parameter(Mandatory)][string]$FilePath, [string[]]$ArgumentList = @(), [string]$WorkingDirectory, [switch]$Hidden)
    if ($PSVersionTable.PSEdition -eq "Desktop") {
        $a = @{ FilePath = $FilePath; PassThru = $true }
        if ($ArgumentList.Count) { $a.ArgumentList = $ArgumentList }
        if ($WorkingDirectory) { $a.WorkingDirectory = $WorkingDirectory }
        if ($Hidden) { $a.WindowStyle = "Hidden" } else { $a.NoNewWindow = $true }
        return Start-Process @a
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo $FilePath
    $psi.UseShellExecute = $false
    foreach ($arg in $ArgumentList) { $psi.ArgumentList.Add($arg) }
    if ($WorkingDirectory) { $psi.WorkingDirectory = $WorkingDirectory }
    if ($Hidden) { $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden }
    [System.Diagnostics.Process]::Start($psi)
}
