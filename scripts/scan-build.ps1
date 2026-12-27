# Unpacks a build that already passed check-submission.js and scans it with
# Microsoft Defender. Nothing in it is started.
#
# Exit code: 0 clean, 2 something was found, 3 the scan could not be done.
param([Parameter(Mandatory)][string]$Zip, [Parameter(Mandatory)][string]$Folder)

$scanner = Get-ChildItem "$env:ProgramData\Microsoft\Windows Defender\Platform\*\MpCmdRun.exe" -ErrorAction SilentlyContinue |
  Sort-Object FullName | Select-Object -Last 1 -ExpandProperty FullName
if (-not $scanner) { $scanner = "$env:ProgramFiles\Windows Defender\MpCmdRun.exe" }
if (-not (Test-Path $scanner)) { Write-Output "Microsoft Defender is not on this machine"; exit 3 }

& $scanner -SignatureUpdate | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Output "Defender's definitions could not be updated"; exit 3 }

New-Item -ItemType Directory -Force $Folder | Out-Null
& "$env:SystemRoot\System32\tar.exe" -xf $Zip -C $Folder
if ($LASTEXITCODE -ne 0) { Write-Output "The build could not be unpacked"; exit 3 }

foreach ($target in @($Zip, $Folder)) {
  $output = & $scanner -Scan -ScanType 3 -File $target -DisableRemediation
  $code = $LASTEXITCODE
  $output | Select-String "^Threat\s+:" | ForEach-Object { Write-Output $_.Line.Trim() }
  if ($code -eq 2) { exit 2 }
  if ($code -ne 0) { Write-Output "The scan stopped with code $code"; exit 3 }
}
exit 0
