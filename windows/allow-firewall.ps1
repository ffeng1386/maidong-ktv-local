# 允許區網連到點歌台（手機連不上時執行）
#
# 用法：在這個檔案上按右鍵 →「使用 PowerShell 執行」，
#       或開一個「以系統管理員身分執行」的 PowerShell 跑：
#       powershell -ExecutionPolicy Bypass -File allow-firewall.ps1
#
# 會新增一條「TCP 8765 允許連入」的規則。用「連接埠」而不是「程式路徑」，
# 這樣換 node.exe（例如改用內附的 runtime\node.exe）也不用重新放行。
param([int]$Port = 8765)

$ErrorActionPreference = 'Stop'

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host '[firewall] 需要系統管理員權限：請右鍵「以系統管理員身分執行」再跑一次。'
  exit 1
}

$ruleName = "Maidong KTV $Port"
$exists = netsh advfirewall firewall show rule name="$ruleName" 2>$null | Select-String -SimpleMatch $ruleName
if ($exists) {
  Write-Host "[firewall] 規則已存在：$ruleName"
  exit 0
}

netsh advfirewall firewall add rule name="$ruleName" dir=in action=allow protocol=TCP localport=$Port profile=private,domain | Out-Null
Write-Host "[firewall] 已新增規則：$ruleName (TCP $Port, 私人/網域網路)"
Write-Host '[firewall] 若手機仍然連不上，請確認目前網路類型是「私人網路」而不是「公用網路」。'
