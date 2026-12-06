# 輸出主螢幕的**工作區**（已扣掉工作列）與 DPI：x,y,width,height,dpi
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MaidongDpi {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern uint GetDpiForSystem();
}
'@
[MaidongDpi]::SetProcessDPIAware() | Out-Null
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$dpi = [MaidongDpi]::GetDpiForSystem()
if (-not $dpi) { $dpi = 96 }
Write-Output ("{0},{1},{2},{3},{4}" -f $wa.X, $wa.Y, $wa.Width, $wa.Height, $dpi)
