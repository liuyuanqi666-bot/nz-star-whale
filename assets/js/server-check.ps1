param(
  [int]$Port = 8321,
  [int]$ExpectedVersion = 7,
  [Parameter(Mandatory = $true)]
  [string]$NodePath
)

$ErrorActionPreference = "Stop"
$statusUrl = "http://localhost:$Port/api/status"
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\.."))
$expectedNode = [IO.Path]::GetFullPath($NodePath)
$mustRestart = $false

function Get-FileIdentity([string]$Path) {
  try {
    $fullPath = [IO.Path]::GetFullPath($Path)
    if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) { return "" }
    $file = Get-Item -LiteralPath $fullPath -ErrorAction Stop
    $query = & fsutil.exe file queryfileid $fullPath 2>$null
    if ($LASTEXITCODE -ne 0) { return "" }
    $match = [regex]::Match(($query -join " "), "0x[0-9a-fA-F]+")
    if (-not $match.Success) { return "" }
    return "$($match.Value.ToLowerInvariant()):$($file.Length)"
  } catch {
    return ""
  }
}

function Test-SameFile([string]$Left, [string]$Right) {
  try {
    $leftFull = [IO.Path]::GetFullPath($Left)
    $rightFull = [IO.Path]::GetFullPath($Right)
    if ($leftFull -eq $rightFull) { return $true }
    $leftIdentity = Get-FileIdentity $leftFull
    $rightIdentity = Get-FileIdentity $rightFull
    return $leftIdentity -and $rightIdentity -and $leftIdentity -eq $rightIdentity
  } catch {
    return $false
  }
}

function Test-SameProject([string]$LeftRoot, [string]$RightRoot) {
  if (-not $LeftRoot -or -not $RightRoot) { return $false }
  $sentinels = @("index.html", "assets\js\server.js", "assets\js\product-data.js")
  foreach ($relativePath in $sentinels) {
    if (-not (Test-SameFile (Join-Path $LeftRoot $relativePath) (Join-Path $RightRoot $relativePath))) {
      return $false
    }
  }
  return $true
}

try {
  $status = Invoke-RestMethod -Uri $statusUrl -UseBasicParsing -TimeoutSec 2
  $servedRoot = if ($status.projectRoot) { [IO.Path]::GetFullPath([string]$status.projectRoot) } else { "" }
  if ([int]$status.serverVersion -eq $ExpectedVersion -and (Test-SameProject $servedRoot $projectRoot)) {
    exit 0
  }
  $mustRestart = $true
} catch {
  try {
    Invoke-RestMethod -Uri "http://localhost:$Port/api/files" -UseBasicParsing -TimeoutSec 2 | Out-Null
    $mustRestart = $true
  } catch {
    $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $listener) { exit 1 }
    $mustRestart = $true
  }
}

if ($mustRestart) {
  $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $listener) { exit 1 }
  $ownerProcessId = $listener.OwningProcess
  $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$ownerProcessId" -ErrorAction SilentlyContinue
  $ownerExecutable = if ($owner -and $owner.ExecutablePath) { [IO.Path]::GetFullPath($owner.ExecutablePath) } else { "" }
  $isThisProjectServer = (Test-SameFile $ownerExecutable $expectedNode) -and $owner.CommandLine -match 'assets[\\/]js[\\/]server\.js'
  if (-not $isThisProjectServer) { exit 3 }
  Stop-Process -Id $ownerProcessId -Force
  Start-Sleep -Milliseconds 350
  exit 2
}

exit 1
