#Requires -RunAsAdministrator
<#
.SYNOPSIS
  One-shot setup so this PC can publish Tempo releases to get-tempo.space/dl.
  Run once, as Administrator, in an elevated PowerShell on the VPS.

.EXAMPLE
  .\vps-setup.ps1
  # paste the CONNECTION block it prints back to the developer
#>
[CmdletBinding()]
param(
  [string]$DeployUser = 'tempo-deploy',
  # Public half only — safe to ship in the script. The private half never
  # leaves the release PC.
  [string]$PubKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBL9kjYj5hevFgkB0q6J9QJLicXt+H112GtRgs1KNz1Z tempo-deploy-vps'
)
$ErrorActionPreference = 'Stop'

function Step($m) { Write-Host "`n== $m" -ForegroundColor Cyan }

# 1. OpenSSH Server must exist and run (deploy arrives over scp).
Step '1/6 OpenSSH Server'
$cap = Get-WindowsCapability -Online | Where-Object { $_.Name -like 'OpenSSH.Server*' }
if ($cap.State -ne 'Installed') {
  Write-Host 'installing OpenSSH.Server capability…'
  Add-WindowsCapability -Online -Name $cap.Name | Out-Null
}
Set-Service sshd -StartupType Automatic
Start-Service sshd
Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue |
  Enable-NetFirewallRule
Write-Host 'sshd running:' ((Get-Service sshd).Status)

# 2. Least-privilege deploy user (key-only; the password is random and unused).
Step '2/6 deploy user'
try {
  $u = Get-LocalUser -Name $DeployUser -ErrorAction Stop
  Write-Host "user $DeployUser already exists"
} catch {
  $pw = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
  $sec = ConvertTo-SecureString $pw -AsPlainText -Force
  $u = New-LocalUser -Name $DeployUser -Password $sec -Description 'Tempo release deploy (SSH key only)' `
    -PasswordNeverExpires -UserMayNotChangePassword
  Write-Host "created user $DeployUser"
}

# 3. Authorized key. Windows OpenSSH is strict about ACLs: anything looser
# and sshd silently ignores the file, which looks exactly like "wrong key".
Step '3/6 authorized key'
$profile = (Get-CimInstance Win32_UserProfile |
  Where-Object { $_.SID -eq $u.SID.Value -and -not $_.Special }).LocalPath
if (-not $profile) {
  # The profile does not exist until first logon; create the skeleton path.
  $profile = Join-Path $env:SystemDrive "Users\$DeployUser"
  New-Item -ItemType Directory -Force -Path $profile | Out-Null
}
$sshDir = Join-Path $profile '.ssh'
$authKeys = Join-Path $sshDir 'authorized_keys'
New-Item -ItemType Directory -Force -Path $sshDir | Out-Null
if (-not (Test-Path $authKeys) -or -not (Select-String -Path $authKeys -Pattern 'tempo-deploy-vps' -SimpleMatch -Quiet)) {
  Add-Content -Path $authKeys -Value $PubKey
  Write-Host 'deploy public key installed'
} else {
  Write-Host 'deploy public key already present'
}
icacls $sshDir /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' /grant:r 'Administrators:(OI)(CI)F' "/grant:r ${DeployUser}:(OI)(CI)F" | Out-Null
icacls $authKeys /inheritance:r /grant:r 'SYSTEM:F' /grant:r 'Administrators:F' "/grant:r ${DeployUser}:R" | Out-Null
Write-Host 'ACLs tightened'

# 4. Find the directory nginx serves as /dl/.
Step '4/6 locating the /dl directory'
$dl = $null
$nginx = Get-Process nginx -ErrorAction SilentlyContinue | Select-Object -First 1
$roots = @()
if ($nginx) {
  $confDir = Join-Path (Split-Path $nginx.Path) 'conf'
  $roots += $confDir
  $conf = Join-Path $confDir 'nginx.conf'
  if (Test-Path $conf) {
    $text = Get-Content $conf -Raw
    # include directives may hold the server block
    foreach ($m in [regex]::Matches($text, '(?m)^\s*include\s+([^;]+);')) {
      $pat = $m.Groups[1].Value.Trim().Trim('"')
      if (-not [IO.Path]::IsPathRooted($pat)) { $pat = Join-Path $confDir $pat }
      foreach ($f in (Resolve-Path $pat -ErrorAction SilentlyContinue)) { $text += "`n" + (Get-Content $f.Path -Raw) }
    }
    foreach ($m in [regex]::Matches($text, '(?s)location\s+[=\^~]*\s*/dl/?\s*\{(.*?)\}')) {
      $block = $m.Groups[1].Value
      $am = [regex]::Match($block, '(?m)^\s*(alias|root)\s+([^;]+);')
      if ($am.Success) {
        $p = $am.Groups[2].Value.Trim().Trim('"').Replace('/', '\')
        $dl = if ($am.Groups[1].Value -eq 'alias') { $p } else { Join-Path $p 'dl' }
        break
      }
    }
    if (-not $dl) {
      $rm = [regex]::Match($text, '(?m)^\s*root\s+([^;]+);')
      if ($rm.Success) { $dl = Join-Path $rm.Groups[1].Value.Trim().Trim('"').Replace('/', '\') 'dl' }
    }
  }
}
if ((-not $dl -or -not (Test-Path $dl))) {
  # Fallback: hunt for the served latest.json under the usual suspects.
  $suspects = @('C:\nginx\html', 'C:\inetpub\wwwroot', 'C:\www', 'C:\sites', 'D:\www', 'D:\sites')
  if ($nginx) { $suspects = @((Join-Path (Split-Path $nginx.Path) 'html')) + $suspects }
  foreach ($s in ($suspects | Select-Object -Unique)) {
    $hit = Get-ChildItem $s -Filter 'latest.json' -Recurse -Depth 4 -ErrorAction SilentlyContinue |
      Where-Object { (Get-Content $_.FullName -Raw -ErrorAction SilentlyContinue) -match '"portable"' } |
      Select-Object -First 1
    if ($hit) { $dl = $hit.DirectoryName; break }
  }
}
if (-not $dl -or -not (Test-Path $dl)) { throw 'could not locate the /dl directory — paste nginx.conf server block to the developer' }
Write-Host "dl directory: $dl"

# 5. Deploy user needs write access to that directory only.
Step '5/6 directory permission'
icacls $dl "/grant:r ${DeployUser}:(OI)(CI)M" | Out-Null
Write-Host "$DeployUser can write to $dl"

# 6. Handoff block.
Step '6/6 done — paste everything below back to the developer'
$scpPath = $dl.Replace('\', '/')
@"

----- CONNECTION (paste to developer) -----
vps-host: 88.99.90.19
vps-user: $DeployUser
dl-path:  $scpPath
latest.json now: $((Get-Content (Join-Path $dl 'latest.json') -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json -ErrorAction SilentlyContinue).version)
-------------------------------------------
deploy command (release PC):
  node tools/release.mjs deploy --version <X.Y.Z> --vps-host 88.99.90.19 --vps-user $DeployUser --dl-path $scpPath --vps-key ~\.tempo-keys\vps-deploy
"@
