
Add-Type -AssemblyName System.Drawing
$icoPath = 'D:\DSH\yinxia\build\yinxia.ico'
$desktop = [Environment]::GetFolderPath('Desktop')

$bmp = New-Object System.Drawing.Bitmap 64,64
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.TextRenderingHint = 'AntiAlias'
$rect = New-Object System.Drawing.Rectangle 0,0,64,64
$brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, ([System.Drawing.Color]::FromArgb(30,111,255)), ([System.Drawing.Color]::FromArgb(127,196,255)), 45
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$r = 14
$path.AddArc(0,0,$r,$r,180,90)
$path.AddArc(64-$r,0,$r,$r,270,90)
$path.AddArc(64-$r,64-$r,$r,$r,0,90)
$path.AddArc(0,64-$r,$r,$r,90,90)
$path.CloseFigure()
$g.FillPath($brush, $path)
$font = New-Object System.Drawing.Font ('Segoe UI Symbol'), 33
$sf = New-Object System.Drawing.StringFormat
$sf.Alignment = 'Center'
$sf.LineAlignment = 'Center'
$g.DrawString('♪', $font, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF 0,1,64,64), $sf)

$w = 64; $h = 64
$xor = New-Object byte[] ($w*$h*4)
for ($y = 0; $y -lt $h; $y++) {
  for ($x = 0; $x -lt $w; $x++) {
    $c = $bmp.GetPixel($x, $y)
    $dst = (($h-1-$y)*$w + $x)*4
    $xor[$dst] = $c.B; $xor[$dst+1] = $c.G; $xor[$dst+2] = $c.R; $xor[$dst+3] = $c.A
  }
}
$bmp.Dispose(); $g.Dispose()
$and = New-Object byte[] (($w/8)*$h)

$ms = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter $ms
# ICONDIR
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]1)
# ICONDIRENTRY
$bw.Write([byte]$w); $bw.Write([byte]$h); $bw.Write([byte]0); $bw.Write([byte]0)
$bw.Write([uint16]1); $bw.Write([uint16]32)
$bw.Write([uint32](40 + $xor.Length + $and.Length)); $bw.Write([uint32]22)
# BITMAPINFOHEADER 完整 40 字节
$bw.Write([uint32]40)
$bw.Write([int32]$w)
$bw.Write([int32]($h*2))
$bw.Write([uint16]1)
$bw.Write([uint16]32)
$bw.Write([uint32]0)
$bw.Write([uint32]($xor.Length + $and.Length))
$bw.Write([int32]0)   # biXPels
$bw.Write([int32]0)   # biYPels
$bw.Write([uint32]0)  # biClrUsed
$bw.Write([uint32]0)  # biClrImportant
# XOR + AND
$bw.Write($xor)
$bw.Write($and)
[IO.File]::WriteAllBytes($icoPath, $ms.ToArray())
$bw.Dispose()

$ico = New-Object System.Drawing.Icon ($icoPath)
$out = $ico.ToBitmap()
$out.Save('D:\DSH\yinxia\.smoke\icon-bmp.png', [System.Drawing.Imaging.ImageFormat]::Png)
Write-Output ('ICO_SIZE=' + (Get-Item $icoPath).Length + ' PARSE_OK=' + $ico.Width + 'x' + $ico.Height)

$ws = New-Object -ComObject WScript.Shell
$lnkPath = Join-Path $desktop '音匣 YinXia.lnk'
Remove-Item $lnkPath -Force
$lnk = $ws.CreateShortcut($lnkPath)
$lnk.TargetPath = 'C:\Users\Administrator\AppData\Local\音匣\音匣.exe'
$lnk.WorkingDirectory = 'C:\Users\Administrator\AppData\Local\音匣'
$lnk.IconLocation = $icoPath + ',0'
$lnk.Description = '音匣 YinXia - 本地音乐管理播放器'
$lnk.Save()
Start-Process ie4uinit.exe -ArgumentList '-show' -WindowStyle Hidden
Write-Output ('LNK_RECREATED=' + (Test-Path $lnkPath))
