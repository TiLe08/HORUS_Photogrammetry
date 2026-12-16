# HORUS updater: downloads the newest program version from GitHub.
# It never uploads anything. The workspace folder (projects, images, reports, settings) is not part of the
# program and is never changed or deleted.
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Repo = "TiLe08/HORUS_Photogrammetry"
$Branch = "main"
Set-Location $Root
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Done($ok) {
  if ($ok) {
    Write-Host "Updating components..." -ForegroundColor Yellow
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "setup.ps1") -DepsOnly
    Write-Host ""; Write-Host ("HORUS is now version " + (Get-Content (Join-Path $Root "VERSION"))) -ForegroundColor Green
  }
  exit 0
}

$old = (Get-Content (Join-Path $Root "VERSION") -ErrorAction SilentlyContinue)
Write-Host "HORUS $old - checking GitHub for updates..."
$git = Get-Command git -ErrorAction SilentlyContinue
if ($git -and (Test-Path (Join-Path $Root ".git"))) {
  # safety: projects must never be tracked by git
  $tracked = & git ls-files workspace
  if ($tracked) { Write-Host "Refusing to update: files in 'workspace' are tracked by git." -ForegroundColor Red; exit 1 }
  & git fetch origin $Branch
  if ($LASTEXITCODE -ne 0) { Write-Host "GitHub not reachable." -ForegroundColor Red; exit 1 }
  $behind = & git rev-list --count "HEAD..origin/$Branch"
  if ($behind -eq "0") { Write-Host "Already up to date." -ForegroundColor Green; exit 0 }
  & git log --oneline "HEAD..origin/$Branch"
  & git merge --ff-only "origin/$Branch"
  if ($LASTEXITCODE -ne 0) {
    Write-Host ""
    Write-Host "Program files were changed on this computer, so the update cannot be applied automatically." -ForegroundColor Yellow
    $a = Read-Host "Replace the program files with the GitHub version? Projects are NOT affected. [y/N]"
    if ($a -match "^[yYjJ]") { & git reset --hard "origin/$Branch"; Done $true } else { exit 1 }
  }
  Done $true
}

# no git: download the program as a zip and copy it over (workspace and .venv are left alone)
$tmp = Join-Path $env:TEMP ("horus_update_" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  $zip = Join-Path $tmp "horus.zip"
  Invoke-WebRequest -UseBasicParsing "https://github.com/$Repo/archive/refs/heads/$Branch.zip" -OutFile $zip
  Expand-Archive $zip -DestinationPath $tmp -Force
  $src = Get-ChildItem $tmp -Directory | Select-Object -First 1
  $new = Get-Content (Join-Path $src.FullName "VERSION")
  # compare the files themselves, not only the version number: fixes between versions count too
  $changed = 0
  foreach ($f in Get-ChildItem $src.FullName -Recurse -File -Force) {
    $rel = $f.FullName.Substring($src.FullName.Length + 1)
    if ($rel -match '^(workspace|\.venv|\.git)[\\/]') { continue }
    $mine = Join-Path $Root $rel
    if (-not (Test-Path $mine) -or (Get-FileHash $mine -Algorithm SHA256).Hash -ne (Get-FileHash $f.FullName -Algorithm SHA256).Hash) {
      $changed++
    }
  }
  if ($changed -eq 0) { Write-Host "Already up to date ($old)." -ForegroundColor Green; exit 0 }
  Write-Host "$changed program files changed on GitHub."
  foreach ($item in Get-ChildItem $src.FullName -Force) {
    if ($item.Name -in @("workspace", ".venv", ".git")) { continue }
    $dst = Join-Path $Root $item.Name
    if ($item.PSIsContainer -and $item.Name -in @("horus", "web", "tools", "docs", "tests")) {
      # remove old program folders first so deleted files disappear (tools\bin is kept)
      if ($item.Name -eq "tools") { Get-ChildItem $dst -File -ErrorAction SilentlyContinue | Remove-Item -Force }
      else { Remove-Item $dst -Recurse -Force -ErrorAction SilentlyContinue }
    }
    Copy-Item $item.FullName -Destination $Root -Recurse -Force
  }
  Write-Host "Updated $old -> $new"
  Done $true
} catch {
  Write-Host "Update failed: $_" -ForegroundColor Red
  Write-Host "If the GitHub repository is private, install Git for Windows and clone it once, or ask for access." -ForegroundColor Yellow
  exit 1
} finally { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
