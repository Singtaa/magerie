# Which flavour a built Magerie.exe is, asked of the exe itself. run.ps1 and
# test.ps1 dot-source this for -NoBuild and -JsOnly, which use whatever is on
# disk. The exe carries "magerie:channel=steam" or "magerie:channel=direct"
# (ElementBindings.cpp, the string `magerie.buildFlavor` is read from). The
# updater's strings can't answer it: a direct build made without vendor\vpkc
# has no updater either.

# "steam", "direct", or "" when the file says neither or both.
function Get-BuiltChannel([string]$Exe) {
    $text = [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($Exe))
    $said = @("steam", "direct" | Where-Object { $text.Contains("magerie:channel=$_") })
    if ($said.Count -eq 1) { return $said[0] }
    return ""
}

# The name run.ps1 and test.ps1 use: "Magerie" for the direct build, "Magerie, Steam".
function Get-BuiltFlavour([string]$Exe) {
    $name = (Get-Item $Exe).VersionInfo.ProductName
    switch (Get-BuiltChannel $Exe) {
        "direct" { return $name }
        "steam" { return "$name, Steam" }
        default { return "$name, channel unknown" }
    }
}
