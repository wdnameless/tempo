#Requires -Version 5.1
<#
.SYNOPSIS
  Pulls the latest Tempo release from GitHub into the nginx /dl directory.

  Pull, not push: the server only makes outbound HTTPS calls. No inbound
  ports, no new users, no SSH. The only credential is a fine-grained
  read-only token (Contents: read on wdnameless/tempo), stored with
  SYSTEM+Administrators-only ACLs.

  Run with -Install once, as Administrator, to register the 15-minute
  scheduled task; it pulls immediately so you see the result. Run without
  flags any time for a manual pull. Re-running -Install (e.g. with a fresh
  script copy or a rotated token) overwrites everything idempotently.

.EXAMPLE
  .\vps-pull.ps1 -Install -Token (Read-Host 'GitHub PAT' -AsSecureString)
  .\vps-pull.ps1 -Install -Token $t -DlPath 'D:\sites\get-tempo\dl'
  .\vps-pull.ps1
#>
[CmdletBinding()]
param(
  [switch]$Install,
  [SecureString]$Token,
  [string]$DlPath,
  [string]$DeployRoot = 'C:\tempo-deploy',
  [string]$TaskName = 'TempoReleasePull'
)
$ErrorActionPreference = 'Stop'

$Repo = 'wdnameless/tempo'
# The signing key the app trusts. A manifest signed by any other key is
# refused here, before it can reach a single client.
$PinnedKeyId = 'ABB80492DC7874CF'

function Log($m) {
  $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $m"
  Write-Host $line
  if (Test-Path $DeployRoot) { Add-Content -Path (Join-Path $DeployRoot 'pull.log') -Value $line }
}

function Find-DlDir {
  $dl = $null
  $nginx = Get-Process nginx -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($nginx) {
    $confDir = Join-Path (Split-Path $nginx.Path) 'conf'
    $conf = Join-Path $confDir 'nginx.conf'
    if (Test-Path $conf) {
      $text = Get-Content $conf -Raw
      foreach ($m in [regex]::Matches($text, '(?m)^\s*include\s+([^;]+);')) {
        $pat = $m.Groups[1].Value.Trim().Trim('"')
        if (-not [IO.Path]::IsPathRooted($pat)) { $pat = Join-Path $confDir $pat }
        foreach ($f in (Resolve-Path $pat -ErrorAction SilentlyContinue)) { $text += "`n" + (Get-Content $f.Path -Raw) }
      }
      foreach ($m in [regex]::Matches($text, '(?s)location\s+[=\^~]*\s*/dl/?\s*\{(.*?)\}')) {
        $am = [regex]::Match($m.Groups[1].Value, '(?m)^\s*(alias|root)\s+([^;]+);')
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
  if (-not $dl -or -not (Test-Path $dl)) {
    $suspects = @('C:\nginx\html', 'C:\inetpub\wwwroot', 'C:\www', 'C:\sites', 'D:\www', 'D:\sites')
    if ($nginx) { $suspects = @((Join-Path (Split-Path $nginx.Path) 'html')) + $suspects }
    foreach ($s in ($suspects | Select-Object -Unique)) {
      $hit = Get-ChildItem $s -Filter 'latest.json' -Recurse -Depth 4 -ErrorAction SilentlyContinue |
        Where-Object { (Get-Content $_.FullName -Raw -ErrorAction SilentlyContinue) -match '"portable"' } |
        Select-Object -First 1
      if ($hit) { $dl = $hit.DirectoryName; break }
    }
  }
  if (-not $dl -or -not (Test-Path $dl)) { throw 'could not locate the /dl directory — rerun with -DlPath <dir from nginx.conf>' }
  return $dl
}

function Get-LocalVersion($dl) {
  $lj = Join-Path $dl 'latest.json'
  if (-not (Test-Path $lj)) { return '0.0.0' }
  try {
    $v = (Get-Content $lj -Raw | ConvertFrom-Json).version
    if ($v -match '^\d+\.\d+\.\d+$') { return $v }
    Log "local latest.json has bad version '$v' — treating as 0.0.0"
  } catch {
    Log 'local latest.json unparseable — treating as 0.0.0'
  }
  return '0.0.0'
}

function Compare-NumVersion($a, $b) {
  $pa = @($a -split '\.' | ForEach-Object { [int]$_ })
  $pb = @($b -split '\.' | ForEach-Object { [int]$_ })
  $n = [Math]::Max($pa.Count, $pb.Count)
  for ($i = 0; $i -lt $n; $i++) {
    $x = if ($i -lt $pa.Count) { $pa[$i] } else { 0 }
    $y = if ($i -lt $pb.Count) { $pb[$i] } else { 0 }
    if ($x -ne $y) { return [Math]::Sign($x - $y) }
  }
  return 0
}

function Get-KeyId($sigB64) {
  $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($sigB64.Trim()))
  $payload = [Convert]::FromBase64String((($text -split '\r?\n')[1]).Trim())
  if ($payload.Length -ne 74) { throw "unexpected signature payload ($($payload.Length) bytes)" }
  [byte[]]$keynum = $payload[2..9]
  [Array]::Reverse($keynum)
  return (($keynum | ForEach-Object { $_.ToString('X2') }) -join '')
}

function Invoke-Pull {
  $dlPathFile = Join-Path $DeployRoot 'dlpath.txt'
  $dl = if (Test-Path $dlPathFile) { (Get-Content $dlPathFile -Raw).Trim() } else { Find-DlDir }
  if (-not (Test-Path $dl)) { throw "dl directory not found: $dl" }
  $tokenFile = Join-Path $DeployRoot 'token.txt'
  if (-not (Test-Path $tokenFile)) { throw 'no token stored — run with -Install -Token first' }
  $pat = (Get-Content $tokenFile -Raw).Trim()
  $api = @{ Authorization = "Bearer $pat"; 'User-Agent' = 'tempo-deploy-pull'; Accept = 'application/vnd.github+json' }
  $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers $api -TimeoutSec 30
  $remote = $rel.tag_name.TrimStart('v')
  $local = Get-LocalVersion $dl
  if ((Compare-NumVersion $remote $local) -le 0) { Log "PULL up-to-date (local $local, remote $remote)"; return }
  $want = @{}
  foreach ($a in $rel.assets) {
    if ($a.name -eq 'latest.json') { $want['manifest'] = $a }
    elseif ($a.name -like 'Tempo_*_x64-setup.exe') { $want['setup'] = $a }
    elseif ($a.name -like 'tempo-*-portable-windows.zip') { $want['zip'] = $a }
  }
  if ($want.Count -ne 3) { throw "release $($rel.tag_name) misses payload assets (have: $($want.Keys -join ','))" }
  # Stage outside the served tree; binaries land first, the manifest last, so
  # no client can ever read a manifest pointing at a missing file.
  $stage = Join-Path $DeployRoot '.stage'
  New-Item -ItemType Directory -Force -Path $stage | Out-Null
  try {
    $bin = @{ Authorization = "Bearer $pat"; 'User-Agent' = 'tempo-deploy-pull'; Accept = 'application/octet-stream' }
    $staged = @{}
    foreach ($k in $want.Keys) {
      $dest = Join-Path $stage $want[$k].name
      Invoke-WebRequest -Uri $want[$k].url -Headers $bin -OutFile $dest -TimeoutSec 600
      if ((Get-Item $dest).Length -eq 0) { throw "empty download: $($want[$k].name)" }
      $staged[$k] = $dest
    }
    $manifest = Get-Content $staged['manifest'] -Raw | ConvertFrom-Json
    if ($manifest.version -ne $remote) { throw "manifest says $($manifest.version), release is $remote" }
    foreach ($e in @($manifest.platforms.'windows-x86_64'.signature, $manifest.portable.'windows-x86_64'.signature)) {
      if (-not $e -or (Get-KeyId $e) -ne $PinnedKeyId) { throw 'foreign-key signature in manifest — refusing' }
    }
    $old = $null
    try { $old = Get-Content (Join-Path $dl 'latest.json') -Raw | ConvertFrom-Json } catch {}
    $swapped = @()
    foreach ($k in @('setup', 'zip', 'manifest')) {
      $leaf = Split-Path $staged[$k] -Leaf
      Move-Item -Force $staged[$k] (Join-Path $dl $leaf)
      $swapped += $leaf
    }
    if ($old) {
      foreach ($u in @($old.platforms.'windows-x86_64'.url, $old.portable.'windows-x86_64'.url)) {
        if (-not $u) { continue }
        $leaf = ($u -split '/')[-1]
        if ($leaf -in $swapped) { continue }
        # Only our own versioned filenames are ever deleted — nothing else.
        if ($leaf -like 'Tempo_*_x64-setup.exe' -or $leaf -like 'tempo-*-portable-windows.zip') {
          $victim = Join-Path $dl $leaf
          if (Test-Path $victim) { Remove-Item $victim -Force }
        }
      }
    }
    Log "PULL deployed $local -> $remote"
  } finally {
    Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
  }
  $log = Join-Path $DeployRoot 'pull.log'
  if ((Test-Path $log) -and (Get-Item $log).Length -gt 200KB) {
    Get-Content $log -Tail 300 | Set-Content $log
  }
}

if ($Install) {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole('Administrator')
  if (-not $isAdmin) { throw 'run -Install from an elevated PowerShell' }
  if (-not $Token) { throw "pass -Token (Read-Host 'GitHub PAT' -AsSecureString)" }
  if ($DlPath -and -not (Test-Path $DlPath)) { throw "no such -DlPath: $DlPath" }
  New-Item -ItemType Directory -Force -Path $DeployRoot | Out-Null
  Copy-Item -Path $PSCommandPath -Destination (Join-Path $DeployRoot 'vps-pull.ps1') -Force
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Token)
  try {
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    # A dead token must fail setup loudly, not as silent task failures later.
    $probe = @{ Authorization = "Bearer $plain"; 'User-Agent' = 'tempo-deploy-pull'; Accept = 'application/vnd.github+json' }
    try {
      [void](Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo" -Headers $probe -TimeoutSec 30)
    } catch {
      throw 'token rejected by GitHub — check it is a fine-grained PAT with Contents: read on wdnameless/tempo'
    }
    [IO.File]::WriteAllText((Join-Path $DeployRoot 'token.txt'), $plain)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
  }
  $dl = if ($DlPath) { $DlPath } else { Find-DlDir }
  Set-Content -Path (Join-Path $DeployRoot 'dlpath.txt') -Value $dl -NoNewline
  icacls $DeployRoot /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' /grant:r 'Administrators:(OI)(CI)F' | Out-Null
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $DeployRoot 'vps-pull.ps1')`""
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Minutes 15)
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Force | Out-Null
  Log "installed: task $TaskName every 15 min as SYSTEM, dl=$dl"
}

try {
  Invoke-Pull
} catch {
  Log "PULL failed: $($_.Exception.Message)"
  exit 1
}
