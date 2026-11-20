
Add-Type -AssemblyName System.Drawing
$exe = 'C:\Users\Administrator\AppData\Local\音匣\音匣.exe'
$appDir = 'C:\Users\Administrator\AppData\Local\音匣'
$buildDir = 'D:\DSH\yinxia\build'
$desktop = [Environment]::GetFolderPath('Desktop')

# 1) 画蓝白渐变圆角方块 + 白色音符 → PNG
$bmp = New-Object System.Drawing.Bitmap 256,256
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.TextRenderingHint = 'AntiAlias'
$rect = New-Object System.Drawing.Rectangle 0,0,256,256
$brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, ([System.Drawing.Color]::FromArgb(30,111,255)), ([System.Drawing.Color]::FromArgb(127,196,255)), 45
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$r = 56
$path.AddArc(0,0,$r,$r,180,90)
$path.AddArc(256-$r,0,$r,$r,270,90)
$path.AddArc(256-$r,256-$r,$r,$r,0,90)
$path.AddArc(0,256-$r,$r,$r,90,90)
$path.CloseFigure()
$g.FillPath($brush, $path)
$font = New-Object System.Drawing.Font ('Segoe UI Symbol'), 130
$sf = New-Object System.Drawing.StringFormat
$sf.Alignment = 'Center'
$sf.LineAlignment = 'Center'
$g.DrawString('♪', $font, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF 0,6,256,256), $sf)
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
$png = $ms.ToArray()
$g.Dispose(); $bmp.Dispose()

# 2) PNG-in-ICO（Vista+）
New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
$ico = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $ico
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1)
$w.Write([byte]64); $w.Write([byte]64); $w.Write([byte]0); $w.Write([byte]0)
$w.Write([uint16]1); $w.Write([uint16]32)
$w.Write([uint32]$png.Length); $w.Write([uint32]22)
$w.Write($png)
[IO.File]::WriteAllBytes("$buildDir\yinxia.ico", $ico.ToArray())
$w.Dispose()

# 3) 桌面快捷方式
$ws = New-Object -ComObject WScript.Shell
$lnkPath = Join-Path $desktop '音匣 YinXia.lnk'
$lnk = $ws.CreateShortcut($lnkPath)
$lnk.TargetPath = $exe
$lnk.WorkingDirectory = $appDir
$lnk.IconLocation = "$buildDir\yinxia.ico,0"
$lnk.Description = '音匣 YinXia - 本地音乐管理播放器'
$lnk.Save()

# 4) 回读验证
$chk = $ws.CreateShortcut($lnkPath)
Write-Output ('LNK=' + $lnkPath)
Write-Output ('TARGET=' + $chk.TargetPath)
Write-Output ('ICON=' + $chk.IconLocation)
Write-Output ('EXE_EXISTS=' + (Test-Path $exe))
Write-Output ('ICO_SIZE=' + (Get-Item "$buildDir\yinxia.ico").Length)
