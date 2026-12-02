# Rev Hub (Suraasa CRM): one-click setup and start for Windows 10 and 11.
#
# Run it by double-clicking "Start CRM.bat" (in the main folder). It is safe to run any number of times:
#   1. installs what is missing: Git, Node.js 22 or newer, pnpm, PostgreSQL 17 (Windows asks permission once)
#   2. downloads the CRM into %USERPROFILE%\SuraasaCRM\suraasa-crm, or updates it if it is already there
#   3. creates the CRM database, its tables and sample data, runs the automatic tests, builds the CRM
#   4. starts the CRM and opens http://localhost:3000
# It stops with a plain message saying what to do if anything goes wrong, instead of carrying on half done.
# This file must stay plain ASCII (Windows PowerShell 5.1 reads it without a byte-order mark).

param(
  [switch]$Force,     # rebuild and re-run the tests even if nothing changed
  [switch]$NoStart,   # set up only, do not start the CRM
  [switch]$Updated    # internal: this copy was just downloaded or updated by another copy
)

$ErrorActionPreference = 'Stop'
$RepoUrl   = 'https://github.com/salesinsights-ship-it/suraasa-crm.git'
$Branch    = 'main'
$CrmHome   = Join-Path $env:USERPROFILE 'SuraasaCRM'
$AppDir    = Join-Path $CrmHome 'suraasa-crm'
$StateDir  = Join-Path $env:LOCALAPPDATA 'SuraasaCRM'
$PgPassFile = Join-Path $StateDir 'postgres-admin-password.txt'
New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
try { Start-Transcript -Path (Join-Path $StateDir 'windows-setup-log.txt') -Append | Out-Null } catch { }

function Say([string]$Text, [string]$Color = 'Gray') { Write-Host $Text -ForegroundColor $Color }
function Step([string]$Text) { Write-Host ''; Write-Host "== $Text" -ForegroundColor Cyan }

function Stop-Setup([string]$Problem, [string]$Fix) {
  Write-Host ''
  Write-Host ('-' * 70) -ForegroundColor Red
  Write-Host "SETUP STOPPED: $Problem" -ForegroundColor Red
  if ($Fix) { Write-Host ''; Write-Host "What to do: $Fix" -ForegroundColor Yellow }
  Write-Host ''
  Write-Host "A log of this run is in $StateDir" -ForegroundColor DarkGray
  Write-Host ('-' * 70) -ForegroundColor Red
  try { Stop-Transcript | Out-Null } catch { }
  exit 1
}

function Refresh-Path {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user"
  foreach ($extra in @("$env:ProgramFiles\Git\cmd", "$env:ProgramFiles\nodejs", "$env:APPDATA\npm")) {
    if ((Test-Path $extra) -and ($env:Path -notlike "*$extra*")) { $env:Path = "$env:Path;$extra" }
  }
}

function Has([string]$Command) { return [bool](Get-Command $Command -ErrorAction SilentlyContinue) }

# Runs a program and returns its exit code. Its output is shown in the window (Out-Host), not returned.
function Invoke-Native([string]$Exe, [string[]]$Arguments) {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $Exe @Arguments | Out-Host; return $LASTEXITCODE } finally { $ErrorActionPreference = $old }
}

function Install-WithWinget([string]$Id, [string]$Name, [string]$Override = '') {
  if (-not (Has 'winget')) {
    Stop-Setup "$Name is missing, and the Windows installer tool (winget) is not available to install it" `
      'Open the Microsoft Store, search for "App Installer", install or update it, then run Start CRM again.'
  }
  Say "Installing $Name. Windows may ask for permission: click Yes. This can take a few minutes." 'Yellow'
  $wingetArgs = @('install', '--id', $Id, '--exact', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements', '--silent')
  if ($Override) { $wingetArgs += @('--override', $Override) }
  $code = Invoke-Native 'winget' $wingetArgs
  Refresh-Path
  return $code
}

try { Clear-Host } catch { }
Say '======================================================================' 'Cyan'
Say '  Rev Hub - setup and start' 'Cyan'
Say '  Leave this window open. It tells you if anything needs you.' 'Cyan'
Say '======================================================================' 'Cyan'

# ---------------------------------------------------------------- 1. Basic checks
Step 'Checking this computer'
if (-not [Environment]::Is64BitOperatingSystem) { Stop-Setup 'This computer runs 32-bit Windows' 'The CRM needs 64-bit Windows 10 or 11.' }
$os = [Environment]::OSVersion.Version
if ($os.Major -lt 10) { Stop-Setup "This is Windows version $os" 'The CRM needs Windows 10 or 11.' }
$freeGb = [math]::Round((Get-PSDrive -Name ($env:USERPROFILE.Substring(0, 1))).Free / 1GB, 1)
if ($freeGb -lt 4) { Stop-Setup "Only $freeGb GB of disk space is free" 'Free up at least 4 GB (for example empty the Recycle Bin), then run Start CRM again.' }
Refresh-Path
Say "OK: Windows $($os.Major), 64-bit, $freeGb GB free" 'Green'

# ---------------------------------------------------------------- 2. Git
Step 'Git (downloads and updates the CRM)'
if (-not (Has 'git')) { [void](Install-WithWinget 'Git.Git' 'Git') }
if (-not (Has 'git')) { Stop-Setup 'Git could not be installed' 'Install Git from https://git-scm.com/download/win (all default choices), then run Start CRM again.' }
Say "OK: $(git --version)" 'Green'

# ---------------------------------------------------------------- 3. Node.js and pnpm
Step 'Node.js (runs the CRM)'
function Node-Major { if (Has 'node') { $v = & node -v; if ($v -match '^v(\d+)\.') { return [int]$Matches[1] } }; return 0 }
if ((Node-Major) -lt 22) { [void](Install-WithWinget 'OpenJS.NodeJS.LTS' 'Node.js') }
if ((Node-Major) -lt 22) { Stop-Setup 'Node.js 22 or newer could not be installed' 'Install the "LTS" version from https://nodejs.org (all default choices), then run Start CRM again.' }
Say "OK: Node.js $(node -v)" 'Green'

$pnpmOk = $false
if (Has 'pnpm.cmd') { $pv = & pnpm.cmd --version; if ($pv -match '^10\.') { $pnpmOk = $true } }
if (-not $pnpmOk) {
  Say 'Installing pnpm (the CRM package tool)...' 'Yellow'
  $code = Invoke-Native 'npm.cmd' @('install', '--global', 'pnpm@10.28.0')
  Refresh-Path
  if ($code -ne 0 -or -not (Has 'pnpm.cmd')) { Stop-Setup 'pnpm could not be installed' 'Check the internet connection, then run Start CRM again.' }
}
Say "OK: pnpm $(pnpm.cmd --version)" 'Green'

# ---------------------------------------------------------------- 4. PostgreSQL
Step 'PostgreSQL (the database, stays on this computer)'
function Find-PgService { return Get-Service -Name 'postgresql*' -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1 }
$pgService = Find-PgService
if (-not $pgService) {
  # A new random admin password, saved only on this computer (in your own AppData folder).
  if (-not (Test-Path $PgPassFile)) {
    $chars = [char[]]'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
    $pw = -join (1..24 | ForEach-Object { $chars[(Get-Random -Maximum $chars.Length)] })
    Set-Content -Path $PgPassFile -Value $pw -NoNewline -Encoding ASCII
  }
  $pw = (Get-Content $PgPassFile -Raw).Trim()
  $override = "--mode unattended --unattendedmodeui minimal --superpassword $pw --serverport 5432 --disable-components pgAdmin,stackbuilder"
  [void](Install-WithWinget 'PostgreSQL.PostgreSQL.17' 'PostgreSQL 17' $override)
  $pgService = Find-PgService
  if (-not $pgService) {
    Stop-Setup 'PostgreSQL could not be installed' 'Run Start CRM again and click Yes when Windows asks for permission. If it fails twice, restart the computer and try once more.'
  }
}
if ($pgService.Status -ne 'Running') {
  Say "Starting the PostgreSQL service ($($pgService.Name)). Windows may ask for permission: click Yes." 'Yellow'
  try { Start-Service $pgService.Name } catch {
    try { Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList @('-NoProfile', '-Command', "Start-Service '$($pgService.Name)'") } catch { }
  }
  Start-Sleep -Seconds 3
  $pgService = Find-PgService
  if ($pgService.Status -ne 'Running') {
    Stop-Setup 'The PostgreSQL service is installed but not running' 'Press the Windows key, type Services, open it, find the service whose name starts with postgresql, right-click it and choose Start. Then run Start CRM again.'
  }
}
# Where an existing PostgreSQL listens and what its admin login is called. The PostgreSQL installer records both
# in the registry; otherwise the port comes from postgresql.conf in its data folder. Defaults: 5432 and postgres.
$PgPort = '5432'
$PgSuper = 'postgres'
try {
  $reg = Get-ItemProperty -Path "HKLM:\SOFTWARE\PostgreSQL\Services\$($pgService.Name)" -ErrorAction Stop
  if ($reg.Port) { $PgPort = [string]$reg.Port }
  if ($reg.'Database Superuser') { $PgSuper = [string]$reg.'Database Superuser' }
} catch {
  try {
    $cmdLine = (Get-CimInstance Win32_Service -Filter "Name='$($pgService.Name)'").PathName
    if ($cmdLine -match '-D\s+"?([^"]+?)"?(\s+-|$)') {
      $conf = Join-Path $Matches[1] 'postgresql.conf'
      $line = Select-String -Path $conf -Pattern '^\s*port\s*=\s*(\d+)' | Select-Object -First 1
      if ($line) { $PgPort = $line.Matches[0].Groups[1].Value }
    }
  } catch { }
}
$env:CRM_PG_PORT = $PgPort
Say "OK: PostgreSQL service $($pgService.Name) is running (port $PgPort)" 'Green'

# ---------------------------------------------------------------- 5. The CRM itself
Step 'The CRM code'
$here = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$hereIsCheckout = Test-Path (Join-Path $here '.git')
if ($hereIsCheckout) { $AppDir = $here.Path }

if (Test-Path (Join-Path $AppDir '.git')) {
  if (-not $Updated) {
    Say 'Checking for updates...'
    Push-Location $AppDir
    $code = Invoke-Native 'git' @('pull', '--ff-only')
    Pop-Location
    if ($code -ne 0) { Say 'Could not check for updates (no internet, or files changed by hand). Using the version already here.' 'Yellow' }
  }
} else {
  Say "Downloading the CRM into $AppDir" 'Yellow'
  Say 'If a GitHub sign-in window opens, sign in with the GitHub account that has access to the CRM.' 'Yellow'
  New-Item -ItemType Directory -Force -Path $CrmHome | Out-Null
  $code = Invoke-Native 'git' @('clone', '--branch', $Branch, $RepoUrl, $AppDir)
  if ($code -ne 0) { Stop-Setup 'The CRM could not be downloaded from GitHub' 'Check the internet connection and that your GitHub account can open the suraasa-crm repository, then run Start CRM again.' }
}
# Carry on with the copy of this script inside the CRM folder, as just downloaded or updated, so that
# changes to the setup itself take effect at once. That copy runs with -Updated and skips this part.
if (-not $Updated) {
  $own = Join-Path $AppDir 'scripts\windows\setup-crm.ps1'
  $pass = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $own, '-Updated')
  if ($Force) { $pass += '-Force' }
  if ($NoStart) { $pass += '-NoStart' }
  try { Stop-Transcript | Out-Null } catch { }
  & powershell.exe @pass
  exit $LASTEXITCODE
}
Say "OK: CRM code in $AppDir ($(git -C $AppDir log -1 --format='%h, %cd' --date=short))" 'Green'

Step 'Installing the CRM packages'
Push-Location $AppDir
$code = Invoke-Native 'pnpm.cmd' @('install', '--frozen-lockfile')
if ($code -ne 0) { Pop-Location; Stop-Setup 'The CRM packages could not be installed' 'Check the internet connection, then run Start CRM again.' }

# ---------------------------------------------------------------- 6. Google sign-in values (optional)
$envFile = Join-Path $AppDir '.env'
$googleSet = (Test-Path $envFile) -and -not (Select-String -Path $envFile -Pattern '^GOOGLE_CLIENT_ID=(NOT_SET_YET|CHANGE_ME)' -Quiet) -and (Select-String -Path $envFile -Pattern '^GOOGLE_CLIENT_ID=.+' -Quiet)
$env:CRM_GOOGLE_CLIENT_ID = ''
$env:CRM_GOOGLE_CLIENT_SECRET = ''
if (-not $googleSet -and -not $env:CI) {
  Step 'Google sign-in (optional for now)'
  Say 'Nobody can sign in until your Google Workspace admin has created the CRM sign-in app'
  Say '(the steps are in docs\google-sign-in.md). The admin gives you a Client ID and a Client secret.'
  $id = Read-Host 'Paste the Client ID now, or just press Enter to skip'
  if ($id.Trim()) {
    $sec = Read-Host 'Paste the Client secret (it stays hidden)' -AsSecureString
    $env:CRM_GOOGLE_CLIENT_ID = $id.Trim()
    $env:CRM_GOOGLE_CLIENT_SECRET = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
  } else { Say 'Skipped. The CRM will still start; its sign-in page will say Google is not set up yet.' 'Yellow' }
}

# ---------------------------------------------------------------- 7. Database, tests, build (scripts\local\setup.mjs)
Step 'Database, checks and build'
function Admin-Url([string]$Password) {
  return 'postgres://' + [uri]::EscapeDataString($PgSuper) + ':' + [uri]::EscapeDataString($Password) + "@127.0.0.1:$PgPort/postgres"
}
if (Test-Path $PgPassFile) { $env:CRM_PG_ADMIN_URL = Admin-Url ((Get-Content $PgPassFile -Raw).Trim()) }
$setupArgs = @('scripts\local\setup.mjs')
if ($Force) { $setupArgs += '--force' }
$code = Invoke-Native 'node' $setupArgs
# 3 = the CRM's database is not made yet and the admin password is needed; 4 = the password typed was wrong.
$tries = 0
while (($code -eq 3 -or $code -eq 4) -and $tries -lt 3) {
  $tries++
  Say ''
  if ($code -eq 3) {
    Say "PostgreSQL was already on this computer, so the CRM needs its admin (`"$PgSuper`") password once," 'Yellow'
    Say 'to create its own database (suraasa_crm). Nothing else in PostgreSQL is changed, and the password is not saved.' 'Yellow'
    Say 'It is the password typed when PostgreSQL was installed. Nothing shows on screen while you type it.' 'Yellow'
  } else {
    Say "That password was not accepted. Try again ($tries of 3)." 'Yellow'
  }
  $sec = Read-Host "PostgreSQL admin password for `"$PgSuper`"" -AsSecureString
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
  if (-not $plain) { $code = 4; continue }
  $env:CRM_PG_ADMIN_URL = Admin-Url $plain
  $plain = $null
  $code = Invoke-Native 'node' $setupArgs
}
if ($code -eq 3 -or $code -eq 4) {
  $env:CRM_PG_ADMIN_URL = ''
  Pop-Location
  Stop-Setup 'The PostgreSQL admin password was not accepted' "If nobody remembers it, tell the CRM team: it can be reset, or PostgreSQL can be uninstalled (Settings > Apps) so that Start CRM installs a fresh copy with its own password. Nothing was changed in PostgreSQL."
}
$env:CRM_PG_ADMIN_URL = ''
$env:CRM_GOOGLE_CLIENT_SECRET = ''
if ($code -ne 0) { Pop-Location; Stop-Setup 'The CRM setup did not finish (the message above says why)' "Follow the message above. The full log is in $AppDir\.local\setup.log" }

# ---------------------------------------------------------------- 8. Desktop shortcut
try {
  $desktop = [Environment]::GetFolderPath('Desktop')
  # The product was renamed from Suraasa CRM to Rev Hub: replace the old shortcut instead of leaving two.
  $old = Join-Path $desktop 'Suraasa CRM.lnk'
  if (Test-Path $old) { Remove-Item $old -Force }
  $lnk = Join-Path $desktop 'Rev Hub.lnk'
  $shell = New-Object -ComObject WScript.Shell
  $s = $shell.CreateShortcut($lnk)
  $s.TargetPath = Join-Path $AppDir 'Start CRM.bat'
  $s.WorkingDirectory = $AppDir
  $s.Description = 'Start Rev Hub'
  $s.Save()
  Say "OK: desktop shortcut 'Rev Hub' (use it to start the CRM next time)" 'Green'
} catch { Say 'Could not create the desktop shortcut; use Start CRM.bat in the CRM folder instead.' 'Yellow' }

try { Stop-Transcript | Out-Null } catch { }
if ($NoStart) { Pop-Location; Say 'Setup finished. Start it with the Rev Hub shortcut on the desktop.' 'Green'; exit 0 }

# ---------------------------------------------------------------- 9. Start
$code = Invoke-Native 'node' @('scripts\local\start.mjs')
Pop-Location
exit $code
