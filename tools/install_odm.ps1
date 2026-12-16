# Installs or repairs OpenDroneMap (ODM), the photogrammetry engine HORUS uses, for the current user.
# No admin rights needed for ODM itself. Steps:
#   1. find the newest Windows installer on GitHub (API, or the release page if the API is rate-limited)
#   2. download it (resumable, with retries)
#   3. install silently to %LOCALAPPDATA%\Programs\ODM (works on locked-down work laptops)
#   4. check that ODM really starts; if the Visual C++ runtime is missing, install it (asks for admin once)
# Called by setup.ps1, by Settings -> Photogrammetry -> "Install / repair ODM", or run it by hand:
#   powershell -ExecutionPolicy Bypass -File tools\install_odm.ps1 [-Force] [-Dir C:\ODM]
param([switch]$Force, [string]$Dir = "")
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"     # Invoke-WebRequest is 10x faster without the progress bar
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
try { [System.Net.WebRequest]::DefaultWebProxy.Credentials = [System.Net.CredentialCache]::DefaultNetworkCredentials } catch {}

$Root = Split-Path -Parent $PSScriptRoot
$Bin = Join-Path $PSScriptRoot "bin"
$Log = Join-Path $PSScriptRoot "install_odm.log"
New-Item -ItemType Directory -Force -Path $Bin | Out-Null
Start-Transcript -Path $Log -Force | Out-Null
function Step($msg) { Write-Host ""; Write-Host "==> $msg" -ForegroundColor Yellow }
function Fail($msg) { Write-Host "ERROR: $msg" -ForegroundColor Red; Stop-Transcript | Out-Null; exit 1 }

if ($Dir -eq "") { $Dir = Join-Path $env:LOCALAPPDATA "Programs\ODM" }
$known = @($Dir, "$env:LOCALAPPDATA\Programs\ODM", "$env:ProgramFiles\ODM", "$env:USERPROFILE\ODM", "C:\ODM")

function Test-Odm($path) {
  # ODM is usable if run.bat starts Python and prints its help text
  $rb = Join-Path $path "run.bat"
  if (-not (Test-Path $rb)) { return $false }
  $ErrorActionPreference = "Continue"      # stderr lines of a native program must not abort the check
  try { $out = & $rb --help 2>&1 | ForEach-Object { "$_" } } catch { return $false }
  return ($LASTEXITCODE -eq 0 -and ($out -join "`n") -match "project-path")
}

# 0. already installed and working?
if (-not $Force) {
  foreach ($p in $known) {
    if (Test-Path (Join-Path $p "run.bat")) {
      Step "Checking the existing OpenDroneMap in $p"
      if (Test-Odm $p) {
        Write-Host "OpenDroneMap works. Nothing to do (use -Force to reinstall)." -ForegroundColor Green
        Stop-Transcript | Out-Null; exit 0
      }
      Write-Host "OpenDroneMap in $p does not start; it will be repaired." -ForegroundColor Cyan
    }
  }
}

# 1. disk space: installer ~2 GB, installed ~5 GB
$drive = (Split-Path -Qualifier $Dir).TrimEnd(":")
$free = (Get-PSDrive $drive).Free / 1GB
if ($free -lt 8) { Fail ("Only {0:N1} GB free on drive {1}:. OpenDroneMap needs about 8 GB." -f $free, $drive) }

# 2. find the installer
Step "Looking up the latest OpenDroneMap release"
$url = $null; $name = $null; $size = 0
try {
  $rel = Invoke-RestMethod -UseBasicParsing "https://api.github.com/repos/OpenDroneMap/ODM/releases/latest" -Headers @{ "User-Agent" = "HORUS-setup" }
  $asset = $rel.assets | Where-Object { $_.name -match "(?i)^ODM_Setup.*\.exe$" } | Select-Object -First 1
  if ($asset) { $url = $asset.browser_download_url; $name = $asset.name; $size = $asset.size }
} catch { Write-Host "GitHub API not reachable ($($_.Exception.Message)), trying the release page." }
if (-not $url) {
  # the /releases/latest page redirects to /releases/tag/<tag>; the installer is ODM_Setup_<version>.exe
  $r = Invoke-WebRequest -UseBasicParsing "https://github.com/OpenDroneMap/ODM/releases/latest" -MaximumRedirection 5
  $tag = ($r.BaseResponse.ResponseUri.AbsoluteUri, $r.BaseResponse.RequestMessage.RequestUri.AbsoluteUri | Where-Object { $_ } | Select-Object -First 1).Split("/")[-1]
  $ver = $tag.TrimStart("v")
  $name = "ODM_Setup_$ver.exe"
  $url = "https://github.com/OpenDroneMap/ODM/releases/download/$tag/$name"
}
if (-not $url) { Fail "No Windows installer found. Download it from https://github.com/OpenDroneMap/ODM/releases and run it." }

# 3. download (resumable via BITS, else plain download; 3 attempts)
$exe = Join-Path $Bin $name
if (-not (Test-Path $exe) -or ($size -gt 0 -and (Get-Item $exe).Length -ne $size)) {
  Step ("Downloading {0} ({1:N0} MB). This can take a while." -f $name, ($size / 1MB))
  $ok = $false
  for ($i = 1; $i -le 3 -and -not $ok; $i++) {
    try {
      if (Get-Command Start-BitsTransfer -ErrorAction SilentlyContinue) {
        Start-BitsTransfer -Source $url -Destination $exe -DisplayName "OpenDroneMap" -ErrorAction Stop
      } else {
        Invoke-WebRequest -UseBasicParsing $url -OutFile $exe
      }
      $ok = (Test-Path $exe) -and ($size -eq 0 -or (Get-Item $exe).Length -eq $size)
    } catch {
      Write-Host "Download attempt $i failed: $($_.Exception.Message)"
      try { Invoke-WebRequest -UseBasicParsing $url -OutFile $exe; $ok = $true } catch { Start-Sleep -Seconds (5 * $i) }
    }
  }
  if (-not $ok) { Fail "Download failed. Check the internet connection or proxy and try again." }
}

# 4. silent install for the current user (no admin rights for ODM itself)
Step "Installing OpenDroneMap to $Dir (a few minutes, no clicks needed)"
$instLog = Join-Path $PSScriptRoot "odm_setup.log"
$p = Start-Process -FilePath $exe -Wait -PassThru -ArgumentList @(
  "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/SP-", "/CURRENTUSER", "/DIR=`"$Dir`"", "/LOG=`"$instLog`"")
if ($p.ExitCode -ne 0) {
  Write-Host "Silent installation returned $($p.ExitCode). Starting the normal installer - please click through it." -ForegroundColor Cyan
  Start-Process -FilePath $exe -Wait -ArgumentList @("/DIR=`"$Dir`"")
}

# 5. verify, repair the Visual C++ runtime if needed
Step "Checking that OpenDroneMap starts"
$target = $known | Where-Object { Test-Path (Join-Path $_ "run.bat") } | Select-Object -First 1
if (-not $target) { Fail "OpenDroneMap was not installed. See $instLog" }
if (-not (Test-Odm $target)) {
  Step "Installing the Microsoft Visual C++ runtime (Windows may ask for permission)"
  $vc = Join-Path $Bin "vc_redist.x64.exe"
  try {
    Invoke-WebRequest -UseBasicParsing "https://aka.ms/vs/17/release/vc_redist.x64.exe" -OutFile $vc
    Start-Process -FilePath $vc -ArgumentList "/install", "/quiet", "/norestart" -Verb RunAs -Wait
  } catch { Write-Host "Could not install the runtime: $($_.Exception.Message)" }
  if (-not (Test-Odm $target)) { Fail "OpenDroneMap is installed in $target but does not start. Send $Log to support." }
}
Remove-Item $exe -ErrorAction SilentlyContinue
Write-Host ""
Write-Host "OpenDroneMap is ready in $target" -ForegroundColor Green
Set-Content -Path (Join-Path $Bin "odm_ok.txt") -Value $target
Stop-Transcript | Out-Null
exit 0
