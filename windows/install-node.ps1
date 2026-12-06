# 自動安裝 Node.js（只在找不到 node.exe 時由 start.bat 呼叫）
#
# 策略：
#   1. 先用 winget 裝 LTS（最省事，但需要網路與權限）
#   2. 失敗就抓官方免安裝 zip，只取 node.exe 放進 runtime\（跟 zip 內附的一樣）
#
# 成功時 runtime\node.exe 會存在，start.bat 會優先用它。
$ErrorActionPreference = 'SilentlyContinue'
$root = $PSScriptRoot
$target = Join-Path $root 'runtime'
New-Item -ItemType Directory -Force -Path $target | Out-Null
$dest = Join-Path $target 'node.exe'

if (Test-Path $dest) { Write-Host "[node] already present: $dest"; exit 0 }

# ── 1) winget ────────────────────────────────────────────────────────────
if (Get-Command winget -ErrorAction SilentlyContinue) {
  Write-Host '[node] trying winget (OpenJS.NodeJS.LTS)...'
  winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements --disable-interactivity | Out-Null
  foreach ($candidate in @("$env:ProgramFiles\nodejs\node.exe", "${env:ProgramFiles(x86)}\nodejs\node.exe")) {
    if (Test-Path $candidate) {
      Copy-Item $candidate $dest -Force
      Write-Host "[node] copied from $candidate"
      exit 0
    }
  }
}

# ── 2) 官方免安裝 zip ────────────────────────────────────────────────────
Write-Host '[node] winget unavailable, downloading portable build...'
try {
  $index = Invoke-RestMethod 'https://nodejs.org/dist/index.json' -TimeoutSec 20
  $lts = $index | Where-Object { $_.lts } | Select-Object -First 1
  if (-not $lts) { throw 'no LTS release found' }
  $ver = $lts.version
  $url = "https://nodejs.org/dist/$ver/node-$ver-win-x64.zip"
  $zip = Join-Path $env:TEMP "node-$ver-win-x64.zip"
  $work = Join-Path $env:TEMP "node-$ver-extract"
  Write-Host "[node] downloading $url"
  Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 300
  if (Test-Path $work) { Remove-Item $work -Recurse -Force }
  Expand-Archive -Path $zip -DestinationPath $work -Force
  $exe = Get-ChildItem $work -Recurse -Filter node.exe | Select-Object -First 1
  if (-not $exe) { throw 'node.exe not found in archive' }
  Copy-Item $exe.FullName $dest -Force
  Remove-Item $zip, $work -Recurse -Force
  Write-Host "[node] installed $ver -> $dest"
  exit 0
} catch {
  Write-Host "[node] automatic install failed: $($_.Exception.Message)"
  exit 1
}
