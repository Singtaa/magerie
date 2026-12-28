
# gen-windows-icon.ps1 - regenerate assets/windows/Magerie.ico from the Mac icon.
#
# The Mac icon (src/platform/apple/macos/Magerie.icns) sits on Apple's icon
# grid: the artwork fills only ~80% of the canvas (824px plate on a 1024px
# frame), with a transparent margin macOS expects. Windows icons are authored
# full-bleed, so exporting the Mac frames verbatim renders ~20% smaller than
# neighboring apps on the taskbar. This script extracts the 1024px master
# frame from the .icns, crops the transparent margin, and rebuilds the .ico
# with every frame scaled to fill the canvas.
#
# Output structure matches what the resource compiler and Velopack expect:
# 32-bit BMP frames (XOR + AND mask) at 16/24/32/48/64/128, PNG-compressed
# frame at 256. The same file feeds Magerie.rc.in (IDI_APPICON, see
# CMakeLists.txt MAGERIE_WIN_ICON) and scripts/release-windows.ps1 (vpk --icon).
#
# Usage: pwsh -NoProfile -File scripts/gen-windows-icon.ps1
# Rerun whenever Magerie.icns changes, then rebuild so the exe re-embeds it.

param(
    [string]$Icns = (Join-Path (Split-Path $PSScriptRoot -Parent) "src\platform\apple\macos\Magerie.icns"),
    [string]$OutIco = (Join-Path (Split-Path $PSScriptRoot -Parent) "assets\windows\Magerie.ico")
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

# extract the 1024px master frame (icns chunk "ic10", PNG payload)
$icnsBytes = [System.IO.File]::ReadAllBytes($Icns)
if ([System.Text.Encoding]::ASCII.GetString($icnsBytes, 0, 4) -ne "icns") {
    throw "$Icns is not an icns file"
}
$masterPng = $null
$pos = 8
while ($pos + 8 -le $icnsBytes.Length) {
    $type = [System.Text.Encoding]::ASCII.GetString($icnsBytes, $pos, 4)
    # [int] casts required: -shl computes in the left operand's type, and a
    # [byte] left operand truncates the shift result to 0
    $len = ([int]$icnsBytes[$pos + 4] -shl 24) -bor ([int]$icnsBytes[$pos + 5] -shl 16) -bor
           ([int]$icnsBytes[$pos + 6] -shl 8) -bor [int]$icnsBytes[$pos + 7]
    if ($len -lt 8 -or $pos + $len -gt $icnsBytes.Length) { throw "Corrupt icns chunk '$type' (len=$len) at offset $pos" }
    if ($type -eq "ic10") {
        $masterPng = New-Object byte[] ($len - 8)
        [Array]::Copy($icnsBytes, $pos + 8, $masterPng, 0, $len - 8)
        break
    }
    $pos += $len
}
if (-not $masterPng) { throw "No 1024px frame (ic10) found in $Icns" }

$srcStream = New-Object System.IO.MemoryStream(,$masterPng)
$src = [System.Drawing.Bitmap]::new($srcStream)
Write-Host "Master frame: $($src.Width)x$($src.Height)"

# find content bounds via alpha channel (LockBits; GetPixel is too slow at 1024)
$rect = [System.Drawing.Rectangle]::new(0, 0, $src.Width, $src.Height)
$data = $src.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$stride = $data.Stride
$px = New-Object byte[] ($stride * $src.Height)
[System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $px, 0, $px.Length)
$src.UnlockBits($data)

$minX = $src.Width; $minY = $src.Height; $maxX = -1; $maxY = -1
for ($y = 0; $y -lt $src.Height; $y++) {
    $row = $y * $stride
    for ($x = 0; $x -lt $src.Width; $x++) {
        if ($px[$row + $x * 4 + 3] -gt 0) {
            if ($x -lt $minX) { $minX = $x }
            if ($x -gt $maxX) { $maxX = $x }
            if ($y -lt $minY) { $minY = $y }
            if ($y -gt $maxY) { $maxY = $y }
        }
    }
}
$cw = $maxX - $minX + 1
$ch = $maxY - $minY + 1
Write-Host "Content bounds: x=[$minX..$maxX] y=[$minY..$maxY] => ${cw}x${ch} ($([math]::Round(100 * $cw / $src.Width))% fill)"

# Square crop centered on the content (bounds should already be near-square)
$side = [Math]::Max($cw, $ch)
$cx = [int](($minX + $maxX) / 2)
$cy = [int](($minY + $maxY) / 2)
$cropX = [Math]::Max(0, $cx - [int]($side / 2))
$cropY = [Math]::Max(0, $cy - [int]($side / 2))
if ($cropX + $side -gt $src.Width)  { $cropX = $src.Width - $side }
if ($cropY + $side -gt $src.Height) { $cropY = $src.Height - $side }
$cropRect = [System.Drawing.Rectangle]::new($cropX, $cropY, $side, $side)

# resample to each ico size
$sizes = @(16, 24, 32, 48, 64, 128, 256)
$frames = @{}
foreach ($size in $sizes) {
    $bmp = [System.Drawing.Bitmap]::new($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $destRect = [System.Drawing.Rectangle]::new(0, 0, $size, $size)
    $g.DrawImage($src, $destRect, $cropRect, [System.Drawing.GraphicsUnit]::Pixel)
    $g.Dispose()
    $frames[$size] = $bmp
}
$src.Dispose()
$srcStream.Dispose()

# encode frame payloads: PNG for 256, classic 32bpp BMP (XOR + AND mask) below
function Get-BmpPayload([System.Drawing.Bitmap]$bmp) {
    $w = $bmp.Width; $h = $bmp.Height
    $r = [System.Drawing.Rectangle]::new(0, 0, $w, $h)
    $d = $bmp.LockBits($r, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $raw = New-Object byte[] ($d.Stride * $h)
    [System.Runtime.InteropServices.Marshal]::Copy($d.Scan0, $raw, 0, $raw.Length)
    $bmp.UnlockBits($d)

    $xorSize = $w * $h * 4
    $andStride = [int]([Math]::Ceiling($w / 32.0) * 4)   # 1bpp rows padded to 32-bit
    $andSize = $andStride * $h
    $payload = New-Object byte[] (40 + $xorSize + $andSize)

    # BITMAPINFOHEADER: biHeight doubled (XOR + AND), 32bpp, BI_RGB
    $ms = New-Object System.IO.MemoryStream
    $bw = New-Object System.IO.BinaryWriter($ms)
    $bw.Write([uint32]40); $bw.Write([int32]$w); $bw.Write([int32]($h * 2))
    $bw.Write([uint16]1); $bw.Write([uint16]32); $bw.Write([uint32]0)
    $bw.Write([uint32]($xorSize + $andSize))
    $bw.Write([int32]0); $bw.Write([int32]0); $bw.Write([uint32]0); $bw.Write([uint32]0)
    $header = $ms.ToArray(); $bw.Dispose()
    [Array]::Copy($header, 0, $payload, 0, 40)

    # XOR image: BGRA rows bottom-up (LockBits gives top-down)
    for ($y = 0; $y -lt $h; $y++) {
        [Array]::Copy($raw, ($h - 1 - $y) * $d.Stride, $payload, 40 + $y * $w * 4, $w * 4)
    }
    # AND mask: left all zeros; the 32bpp alpha channel carries transparency
    # Comma prevents PowerShell from unrolling the byte[] into object[]
    return ,$payload
}

$payloads = @{}
foreach ($size in $sizes) {
    if ($size -eq 256) {
        $ms = New-Object System.IO.MemoryStream
        $frames[$size].Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $payloads[$size] = $ms.ToArray()
        $ms.Dispose()
    } else {
        $payloads[$size] = Get-BmpPayload $frames[$size]
    }
    $frames[$size].Dispose()
}

# assemble ICO
$ms = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter($ms)
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
foreach ($size in $sizes) {
    $p = $payloads[$size]
    $dim = ($size -eq 256) ? 0 : $size
    $bw.Write([byte]$dim); $bw.Write([byte]$dim)          # width, height (0 = 256)
    $bw.Write([byte]0); $bw.Write([byte]0)                # palette, reserved
    $bw.Write([uint16]1); $bw.Write([uint16]32)           # planes, bpp
    $bw.Write([uint32]$p.Length); $bw.Write([uint32]$offset)
    $offset += $p.Length
}
foreach ($size in $sizes) { $bw.Write([byte[]]$payloads[$size]) }
[System.IO.File]::WriteAllBytes($OutIco, $ms.ToArray())
$bw.Dispose()
Write-Host "Wrote $OutIco ($((Get-Item $OutIco).Length) bytes)"
