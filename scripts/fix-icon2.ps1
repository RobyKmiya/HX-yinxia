
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class ShellFix {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  public static extern int SHDefExtractIcon(string path, int index, uint flags, out IntPtr hLarge, out IntPtr hSmall, uint size);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
}
'@
$icoNew = 'C:\Users\Administrator\AppData\Local\音匣\yinxia.ico'
$desktop = [Environment]::GetFolderPath('Desktop')

# shell 提取验证（新路径 ico）
$h1 = [IntPtr]::Zero; $h2 = [IntPtr]::Zero
$hr = [ShellFix]::SHDefExtractIcon($icoNew, 0, 0, [ref]$h1, [ref]$h2, 64)
Write-Output ('EXTRACT_HR=' + $hr + ' LARGE_OK=' + ($h1 -ne [IntPtr]::Zero))
if ($h1 -ne [IntPtr]::Zero) { [void][ShellFix]::SHDefExtractIcon($icoNew,0,0,[ref]$h1,[ref]$h2,0) }

# 重建 lnk（图标指向 AppData 副本）
$ws = New-Object -ComObject WScript.Shell
$lnkPath = Join-Path $desktop '音匣 YinXia.lnk'
Remove-Item $lnkPath -Force
$lnk = $ws.CreateShortcut($lnkPath)
$lnk.TargetPath = 'C:\Users\Administrator\AppData\Local\音匣\音匣.exe'
$lnk.WorkingDirectory = 'C:\Users\Administrator\AppData\Local\音匣'
$lnk.IconLocation = $icoNew + ',0'
$lnk.Description = '音匣 YinXia - 本地音乐管理播放器'
$lnk.Save()

# 广播刷新桌面目录
$deskPtr = [System.Runtime.InteropServices.Marshal]::StringToHGlobalUni($desktop)
[ShellFix]::SHChangeNotify(0x00001000, 0x0005, $deskPtr, [IntPtr]::Zero)   # UPDATEDIR | PATHW
[System.Runtime.InteropServices.Marshal]::FreeHGlobal($deskPtr)
Write-Output ('LNK=' + (Test-Path $lnkPath) + ' ICON=' + (($ws.CreateShortcut($lnkPath)).IconLocation))
