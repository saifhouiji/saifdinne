<#
  Installe HouijiStore sur le poste principal, ou le met à jour. Lancer Installer.cmd.
  Le programme va dans Program Files, les données restent dans ProgramData\Rackwell.
  Si la nouvelle version ne démarre pas, l'ancienne est remise avec ses données.

  -Copie D:\Sauvegardes   garde aussi chaque sauvegarde dans ce dossier (clé USB, autre disque)
  -Restaurer rackwell-2026-12-22.db   remet une sauvegarde à la place des données actuelles
  -MotDePasse patron      crée un nouveau mot de passe pour cet administrateur (? donne la liste)
  -Desinstaller           retire le programme et garde les données
#>
#Requires -RunAsAdministrator
param([string]$Copie, [string]$Restaurer, [string]$MotDePasse, [switch]$Desinstaller, [int]$Port = 3000, [int]$Attente = 60)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# The program was first called Rackwell. Its folders, task, files and variables keep that name, so that an update finds the data.
$app = Join-Path $env:ProgramFiles 'Rackwell'
$root = Join-Path $env:ProgramData 'Rackwell'
$data = Join-Path $root 'data'
$logs = Join-Path $root 'journaux'
$run = Join-Path $app 'demarrer.cmd'
$options = Join-Path $root 'reglages.cmd'
$task = 'Rackwell'
$shortcut = Join-Path $env:PUBLIC 'Desktop\HouijiStore.url'
$oldShortcut = Join-Path $env:PUBLIC 'Desktop\Rackwell.url'
$service = '*S-1-5-19'  # LOCAL SERVICE : un compte sans droits d'administrateur

function Stop-Rackwell {
  if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $task }
  for ($i = 0; $i -lt 40; $i++) {
    # Only our own copy of Node.js, never another program that uses Node.js.
    # Path is read once: it becomes empty when the process ends meanwhile, and -like accepts that.
    $mine = @(Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$app\*" })
    if (-not $mine) { return }
    $mine | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500
  }
  throw "HouijiStore ne s'arrête pas. Redémarrez le poste, puis recommencez."
}

function Wait-Rackwell([string]$expected) {
  $end = (Get-Date).AddSeconds($Attente)
  while ((Get-Date) -lt $end) {
    try { if ((Invoke-RestMethod "http://127.0.0.1:$Port/api/health" -TimeoutSec 3).version -eq $expected) { return $true } } catch { }
    Start-Sleep -Seconds 1
  }
  return $false
}

if ($Desinstaller) {
  Stop-Rackwell
  Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
  Remove-NetFirewallRule -Name 'Rackwell' -ErrorAction SilentlyContinue
  Remove-Item $shortcut, $oldShortcut -ErrorAction SilentlyContinue
  if (Test-Path $app) { Remove-Item $app -Recurse -Force }
  Write-Host "HouijiStore est retiré. Les données restent dans $root."
  return
}

if ($Restaurer -or $MotDePasse) {
  $current = Get-ChildItem (Join-Path $app 'versions') -Directory | Sort-Object CreationTime -Descending | Select-Object -First 1
  if (-not $current) { throw "HouijiStore n'est pas installé sur ce poste." }
}
if ($MotDePasse) {
  $env:RACKWELL_DB = Join-Path $data 'rackwell.db'
  & "$($current.FullName)\node.exe" "$($current.FullName)\server\password.ts" $MotDePasse
  if ($LASTEXITCODE) { throw "Aucun mot de passe n'a été changé." }
  return
}
if ($Restaurer) {
  Stop-Rackwell
  $env:RACKWELL_DB = Join-Path $data 'rackwell.db'
  & "$($current.FullName)\node.exe" "$($current.FullName)\server\restore.ts" $Restaurer
  $failed = $LASTEXITCODE
  Start-ScheduledTask -TaskName $task
  if ($failed) { throw "Rien n'a été restauré. HouijiStore redémarre avec les données actuelles." }
  return
}

$version = (Get-Content (Join-Path $PSScriptRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$stamp = Get-Date -Format 'yyyyMMddHHmmss'
$target = Join-Path $app "versions\$version-$stamp"
$update = Test-Path $run
Write-Host "Installation de HouijiStore $version..."

# 1. Copy the new version beside the old one. The shop can still sell during this step.
New-Item -ItemType Directory -Force $target, $data, $logs | Out-Null
foreach ($item in 'node.exe', 'package.json', 'server', 'shared', 'dist', 'node_modules') { Copy-Item (Join-Path $PSScriptRoot $item) $target -Recurse }

# The data holds customers and accounts: other Windows users of this PC cannot read it.
icacls $root /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' "${service}:(OI)(CI)RX" | Out-Null
if (-not $LASTEXITCODE) { icacls $data /grant "${service}:(OI)(CI)M" | Out-Null }
if (-not $LASTEXITCODE) { icacls $logs /grant "${service}:(OI)(CI)M" | Out-Null }
if ($LASTEXITCODE) { throw "Les droits du dossier $root n'ont pas pu être réglés." }
if ($Copie) {
  New-Item -ItemType Directory -Force $Copie | Out-Null
  icacls $Copie /grant "${service}:(OI)(CI)M" | Out-Null
  [IO.File]::WriteAllText($options, "set `"RACKWELL_BACKUP_COPY=$Copie`"`r`n", [Text.UTF8Encoding]::new($false))
}

# 2. Stop, and keep the data as it was.
$before = Join-Path $data "avant-$stamp"
Stop-Rackwell
if ($update) { Copy-Item $run "$run.avant" -Force }
if (Test-Path (Join-Path $data 'rackwell.db')) {
  New-Item -ItemType Directory $before | Out-Null
  Copy-Item (Join-Path $data 'rackwell.db*') $before
}

# 3. Start the new version. The loop starts HouijiStore again if it ever stops.
$script = @"
@echo off
chcp 65001 >nul
cd /d "$target"
set "NODE_ENV=production"
set "PORT=$Port"
set "PORT_HTTPS=$($Port + 443)"
set "RACKWELL_DB=$data\rackwell.db"
if exist "$options" call "$options"
:boucle
for %%F in ("$logs\rackwell.log") do if %%~zF GTR 10000000 move /y "%%F" "%%F.ancien" >nul
"$target\node.exe" server\index.ts >> "$logs\rackwell.log" 2>&1
ping -n 6 127.0.0.1 >nul
goto boucle
"@
[IO.File]::WriteAllText($run, ($script -replace "`r?`n", "`r`n"), [Text.UTF8Encoding]::new($false))

$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument "/c `"`"$run`"`""
$principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-19' -LogonType ServiceAccount
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $task -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $task

if (-not (Wait-Rackwell $version)) {
  # 4. It did not answer: go back.
  if (Test-Path "$logs\rackwell.log") { Get-Content "$logs\rackwell.log" -Tail 20 -Encoding UTF8 | Write-Host }
  Stop-Rackwell
  if (-not $update) { throw "HouijiStore n'a pas démarré. Le journal est dans $logs." }
  if (Test-Path $before) {
    Remove-Item (Join-Path $data 'rackwell.db*') -Force
    Copy-Item (Join-Path $before 'rackwell.db*') $data
  }
  Move-Item "$run.avant" $run -Force
  Start-ScheduledTask -TaskName $task
  throw "La version $version n'a pas démarré. L'ancienne version a été remise avec ses données."
}

# 5. Open the shop network, add the shortcut, and tidy up.
Remove-NetFirewallRule -Name 'Rackwell' -ErrorAction SilentlyContinue
New-NetFirewallRule -Name 'Rackwell' -DisplayName 'HouijiStore' -Direction Inbound -Protocol TCP -LocalPort $Port, ($Port + 443) -Action Allow -Profile Private, Domain -RemoteAddress LocalSubnet | Out-Null
# Outside the folder of the version, so that the shortcut keeps its icon after an update.
$icon = Join-Path $app 'HouijiStore.ico'
Copy-Item (Join-Path $target 'dist\houijistore.ico') $icon -Force
[IO.File]::WriteAllText($shortcut, "[InternetShortcut]`r`nURL=http://localhost:$Port`r`nIconFile=$icon`r`nIconIndex=0`r`n")
Remove-Item $oldShortcut -ErrorAction SilentlyContinue
Get-ChildItem (Join-Path $app 'versions') -Directory | Sort-Object CreationTime -Descending | Select-Object -Skip 2 | Remove-Item -Recurse -Force
Get-ChildItem $data -Directory -Filter 'avant-*' | Sort-Object Name -Descending | Select-Object -Skip 3 | Remove-Item -Recurse -Force
Write-Host "HouijiStore $version est prêt : http://localhost:$Port"
