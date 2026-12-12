# installer/build-installer.ps1 — PowerShell / Inno Setup 6 build wrapper
param(
  [string]$Version = "0.67.0",
  [string]$OutputName = "KotatsuDesktop-Setup-v67"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$iss = Join-Path $PSScriptRoot "KotatsuDesktop.iss"
$portable = Join-Path $root "KotatsuDesktop-Portable"

$required = @(
  (Join-Path $portable "KotatsuDesktop.exe"),
  (Join-Path $portable "runtime\kotatsu-parser-bridge.jar"),
  (Join-Path $portable "runtime\jre\bin\java.exe")
)
foreach ($path in $required) {
  if (-not (Test-Path -LiteralPath $path)) {
    throw "Missing required bundle component: $path"
  }
}

$isccCandidates = @(
  (Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe"),
  "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
  "C:\Program Files\Inno Setup 6\ISCC.exe"
)
$iscc = $isccCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $iscc) {
  $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
  if ($cmd) { $iscc = $cmd.Source }
}
if (-not $iscc) {
  throw "Inno Setup 6 (ISCC.exe) was not found."
}

& $iscc "/DMyAppVersion=$Version" "/DOutputName=$OutputName" $iss
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}

$outExe = Join-Path $root "$OutputName.exe"
$item = Get-Item -LiteralPath $outExe
$hash = (Get-FileHash -LiteralPath $outExe -Algorithm SHA256).Hash
Write-Host ("INSTALLER={0} SIZE={1} SHA256={2}" -f $item.FullName, $item.Length, $hash)
