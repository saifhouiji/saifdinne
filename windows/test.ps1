# Installs the real package on a throwaway machine (CI only), then breaks things on purpose.
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'This test installs and removes HouijiStore. It only runs in CI.' }
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$package = Resolve-Path "package\HouijiStore-$version"
$base = 'http://127.0.0.1:3000/api'
$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
function Post($path, $body) { Invoke-RestMethod "$base$path" -Method Post -Body ($body | ConvertTo-Json -Depth 5) -ContentType 'application/json' -WebSession $session }
function Check($ok, $what) { if (-not $ok) { throw "FAILED: $what" }; Write-Host "ok: $what" }
function Install($folder, $extra = @()) {
  # Windows PowerShell 5.1, as on the shop PC.
  powershell -NoProfile -ExecutionPolicy Bypass -File "$folder\installer.ps1" @extra | Out-Host
  return $LASTEXITCODE
}
function Copy-Package($name, $newVersion) {
  $folder = "$env:RUNNER_TEMP\$name"
  Copy-Item $package $folder -Recurse
  $json = Get-Content "$folder\package.json" -Raw | ConvertFrom-Json
  $json.version = $newVersion
  $json | ConvertTo-Json -Depth 5 | Set-Content "$folder\package.json"
  return $folder
}
function Wait-Version($v) {
  for ($i = 0; $i -lt 30; $i++) { Start-Sleep 1; try { if ((Invoke-RestMethod "$base/health" -TimeoutSec 2).version -eq $v) { return $true } } catch { } }
  return $false
}
function Mine { @(Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$env:ProgramFiles\Rackwell\*" }) }

$usb = "$env:RUNNER_TEMP\usb"
Check ((Install $package @('-Copie', $usb)) -eq 0) 'first installation'
Check ((Invoke-RestMethod "$base/health").version -eq $version) 'the right version answers'
Post '/setup' @{ name = 'Patron'; username = 'patron'; password = 'motdepasse'; shopName = 'Test' } | Out-Null
Post '/customers' @{ name = 'Client gardé'; kind = 'individual' } | Out-Null
$owner = (Get-CimInstance Win32_Process -Filter "ProcessId = $((Mine)[0].Id)" | Invoke-CimMethod -MethodName GetOwnerSid).Sid
Check ($owner -eq 'S-1-5-19') 'runs without administrator rights'
Check ((Invoke-RestMethod 'https://127.0.0.1:3443/api/health' -SkipCertificateCheck).version -eq $version) 'the https address for phones answers'
Check ((Get-NetFirewallRule -Name Rackwell | Get-NetFirewallPortFilter).LocalPort -contains '3443') 'phones may reach it'
# The program answers before its first backup is finished.
for ($i = 0; $i -lt 30 -and -not (Get-ChildItem $usb -Filter 'rackwell-*.db'); $i++) { Start-Sleep 1 }
Check (Get-ChildItem $usb -Filter 'rackwell-*.db') 'second copy written'

Mine | Stop-Process -Force
Check (Wait-Version $version) 'starts again by itself after a crash'

$told = powershell -NoProfile -ExecutionPolicy Bypass -File "$package\installer.ps1" -MotDePasse patron | Out-String
Check ($told -match '\b(\w{4}-\w{4}-\w{4})\b') 'a new password for an administrator who forgot it'
Post '/login' @{ username = 'patron'; password = $Matches[1] } | Out-Null
Check (@(Invoke-RestMethod "$base/customers" -WebSession $session)[0].name -eq 'Client gardé') 'it opens the account, without stopping HouijiStore'

$broken = Copy-Package 'broken' '99.0.0'
# Worse than a crash at start: it also damages the data first.
Set-Content "$broken\server\index.ts" "import { writeFileSync } from 'node:fs'; writeFileSync(process.env.RACKWELL_DB!, 'x'); process.exit(1);"
Check ((Install $broken @('-Attente', '15')) -ne 0) 'a broken update is refused'
Check (Wait-Version $version) 'the old version is back'
Check (@(Invoke-RestMethod "$base/customers" -WebSession $session)[0].name -eq 'Client gardé') 'with its data'

# A shop installed under the first name of the program has the old shortcut.
$desktop = Join-Path $env:PUBLIC 'Desktop'
Set-Content "$desktop\Rackwell.url" 'old'
$next = Copy-Package 'next' '99.0.1'
Check ((Install $next) -eq 0) 'a good update'
Check ((Invoke-RestMethod "$base/health").version -eq '99.0.1') 'the new version answers'
Check ((Test-Path "$desktop\HouijiStore.url") -and -not (Test-Path "$desktop\Rackwell.url")) 'one shortcut, with the new name'
$icon = [string](Get-Content "$desktop\HouijiStore.url" | Where-Object { $_ -like 'IconFile=*' }) -replace '^IconFile='
Check ($icon -and (Test-Path $icon)) 'with the logo'
Check (@(Invoke-RestMethod "$base/customers" -WebSession $session)[0].name -eq 'Client gardé') 'the data is still there'

Invoke-WebRequest "$base/backup" -WebSession $session -OutFile "$env:RUNNER_TEMP\retour.db" -UseBasicParsing
Post '/customers' @{ name = 'Client en trop'; kind = 'individual' } | Out-Null
Check ((Install $next @('-Restaurer', "$env:RUNNER_TEMP\retour.db")) -eq 0) 'restore a backup'
Check (Wait-Version '99.0.1') 'starts again after the restore'
Check (@(Invoke-RestMethod "$base/customers" -WebSession $session).Count -eq 1) 'the database is the one from the backup'

Check ((Install $next @('-Desinstaller')) -eq 0) 'removal'
Check (-not (Mine)) 'nothing is left running'
Check (Test-Path "$env:ProgramData\Rackwell\data\rackwell.db") 'the data is kept'
