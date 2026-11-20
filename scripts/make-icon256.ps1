
Add-Type -AssemblyName System.Drawing
$size = 256
$bmp = New-Object System.Drawing.Bitmap $size,$size
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.TextRenderingHint = 'AntiAlias'
$rect = New-Object System.Drawing.Rectangle 0,0,$size,$size
$brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, ([System.Drawing.Color]::FromArgb(30,111,255)), ([System.Drawing.Color]::FromArgb(127,196,255)), 45
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$r = 56
$path.AddArc(0,0,$r,$r,180,90)
$path.AddArc($size-$r,0,$r,$r,270,90)
$path.AddArc($size-$r,$size-$r,$r,$r,0,90)
$path.AddArc(0,$size-$r,$r,$r,90,90)
$path.CloseFigure()
$g.FillPath($brush, $path)
$font = New-Object System.Drawing.Font ('Segoe UI Symbol'), 130
$sf = New-Object System.Drawing.StringFormat
$sf.Alignment = 'Center'
$sf.LineAlignment = 'Center'
$g.DrawString('♪', $font, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF 0,6,$size,$size), $sf)
$bmp.Save('D:\DSH\yinxia\build\icon.png', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output ('ICON_PNG=' + (Get-Item 'D:\DSH\yinxia\build\icon.png').Length)
