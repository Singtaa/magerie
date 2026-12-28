# Is a present vendor tree the pinned one? Dot-sourced by the fetch-*.ps1
# scripts. A tree that is there is not therefore right: each fetch writes the
# pin it fetched into the tree's VERSION.txt, and a present tree passes only
# when that stamp is the script's pin and, where the script pins one, a
# shipped file's SHA-256 matches too. Anything else is refused with the way to
# refresh it; nothing here deletes or fetches.

function Test-VendorPin {
    param(
        [Parameter(Mandatory = $true)][string]$Dir,
        [Parameter(Mandatory = $true)][string]$Pin,
        [Parameter(Mandatory = $true)][string]$Script,
        [string]$File = "",
        [string]$FileSha256 = ""
    )
    # The tree's path from the checkout (Windows PowerShell 5.1 has no GetRelativePath).
    $root = (Split-Path -Parent $PSScriptRoot).TrimEnd('\', '/')
    $rel = if ($Dir.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)) { $Dir.Substring($root.Length).TrimStart('\', '/') } else { $Dir }
    $stamp = Join-Path $Dir "VERSION.txt"
    $have = if (Test-Path $stamp) { (Get-Content $stamp -Raw).Trim() } else { "" }
    $why = $null
    if ($have -ne $Pin) {
        $why = if ($have) { "holds $have" } else { "has no VERSION.txt (fetched before the stamp, or copied by hand)" }
    } elseif ($File) {
        $path = Join-Path $Dir $File
        $got = if (Test-Path $path) { (Get-FileHash -Path $path -Algorithm SHA256).Hash } else { "(missing)" }
        if ($got -ne $FileSha256) { $why = "says $Pin, but its $File is $got, not the pinned $FileSha256" }
    }
    if ($null -eq $why) {
        Write-Host "$rel is the pinned $Pin."
        return $true
    }
    Write-Host "ERROR: $rel $why; the pin is $Pin." -ForegroundColor Red
    Write-Host "  Refresh: delete $rel, then run scripts\$Script." -ForegroundColor Red
    return $false
}
