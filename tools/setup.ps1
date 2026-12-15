# HORUS setup for Windows: Python environment (via uv, no admin rights needed), dependencies,
# optional OpenDroneMap install, desktop shortcut. Called by HORUS.bat on first start and by Update.bat.
param([switch]$DepsOnly)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Bin = Join-Path $PSScriptRoot "bin"
$Log = Join-Path $PSScriptRoot "setup.log"
Start-Transcript -Path $Log -Force | Out-Null
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
# corporate networks: use the Windows certificate store and the system proxy
$env:UV_NATIVE_TLS = "1"
[System.Net.WebRequest]::DefaultWebProxy.Credentials = [System.Net.CredentialCache]::DefaultNetworkCredentials

function Step($msg) { Write-Host ""; Write-Host "==> $msg" -ForegroundColor Yellow }

try {
  New-Item -ItemType Directory -Force -Path $Bin | Out-Null
  # 1. uv (fast Python installer, single exe)
  $uv = Join-Path $Bin "uv.exe"
  if (-not (Test-Path $uv)) {
    Step "Downloading uv (Python installer)"
    $zip = Join-Path $Bin "uv.zip"
    Invoke-WebRequest -UseBasicParsing "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip" -OutFile $zip
    Expand-Archive $zip -DestinationPath $Bin -Force
    Remove-Item $zip
    $found = Get-ChildItem $Bin -Recurse -Filter uv.exe | Select-Object -First 1
    if ($found.FullName -ne $uv) { Move-Item $found.FullName $uv -Force }
  }
  # 2. Python 3.12 environment + packages
  $py = Join-Path $Root ".venv\Scripts\python.exe"
  if (-not (Test-Path $py)) {
    Step "Creating the Python environment (downloads Python 3.12 if needed)"
    & $uv venv (Join-Path $Root ".venv") --python 3.12
    if ($LASTEXITCODE -ne 0) { throw "uv venv failed" }
  }
  Step "Installing HORUS components"
  & $uv pip install --python $py -r (Join-Path $Root "requirements.txt")
  if ($LASTEXITCODE -ne 0) { throw "package installation failed" }
  & $py -c "import fastapi, rasterio, pyproj, shapely, reportlab, fast_simplification; print('components ok')"
  if ($LASTEXITCODE -ne 0) { throw "component check failed" }
  Set-Content -Path (Join-Path $Root ".venv\horus_ok.txt") -Value (Get-Date -Format s)

  if (-not $DepsOnly) {
    # 3. OpenDroneMap (photogrammetry engine)
    $odmPaths = @("$env:ProgramFiles\ODM", "$env:LOCALAPPDATA\Programs\ODM", "$env:USERPROFILE\ODM", "C:\ODM")
    $hasOdm = $odmPaths | Where-Object { Test-Path (Join-Path $_ "run.bat") }
    $hasDocker = $null -ne (Get-Command docker -ErrorAction SilentlyContinue)
    if (-not $hasOdm -and -not $hasDocker) {
      Write-Host ""
      Write-Host "OpenDroneMap computes the 3D model from drone photos (about 2 GB)." -ForegroundColor Cyan
      Write-Host "Without it you can still plan on satellite images or import existing models." -ForegroundColor Cyan
      $a = Read-Host "Install OpenDroneMap now? [Y/n]"
      if ($a -eq "" -or $a -match "^[yYjJ]") {
        Step "Looking up the latest OpenDroneMap release"
        $rel = Invoke-RestMethod -UseBasicParsing "https://api.github.com/repos/OpenDroneMap/ODM/releases/latest" -Headers @{ "User-Agent" = "HORUS-setup" }
        $asset = $rel.assets | Where-Object { $_.name -match "(?i)setup.*\.exe$" } | Select-Object -First 1
        if ($null -eq $asset) {
          Write-Host "No Windows installer found in release $($rel.tag_name). Download it manually from https://github.com/OpenDroneMap/ODM/releases" -ForegroundColor Red
        } else {
          $exe = Join-Path $Bin $asset.name
          Step "Downloading $($asset.name) ($([math]::Round($asset.size / 1MB)) MB)"
          Invoke-WebRequest -UseBasicParsing $asset.browser_download_url -OutFile $exe
          Step "Starting the OpenDroneMap installer - please click through it"
          Start-Process -FilePath $exe -Wait
          Remove-Item $exe -ErrorAction SilentlyContinue
          Write-Host "If OpenDroneMap was installed to another folder, set it in HORUS: Settings -> Photogrammetry." -ForegroundColor Cyan
        }
      }
    }
    # 4. desktop shortcut
    try {
      $desk = [Environment]::GetFolderPath("Desktop")
      $sh = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $desk "HORUS.lnk"))
      $sh.TargetPath = Join-Path $Root "HORUS.bat"
      $sh.WorkingDirectory = $Root
      $sh.IconLocation = Join-Path $Root "web\horus.ico"
      $sh.Description = "HORUS photogrammetry and PV planning"
      $sh.Save()
      Write-Host "Desktop shortcut created."
    } catch { Write-Host "Could not create a desktop shortcut: $_" }
  }
  Write-Host ""
  Write-Host "Setup finished." -ForegroundColor Green
  Stop-Transcript | Out-Null
  exit 0
} catch {
  Write-Host "ERROR: $_" -ForegroundColor Red
  Stop-Transcript | Out-Null
  exit 1
}
