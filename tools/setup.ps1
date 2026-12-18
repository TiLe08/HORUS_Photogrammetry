# HORUS setup for Windows: Python environment (via uv, no admin rights needed), dependencies,
# optional OpenDroneMap install, desktop shortcut. Called by HORUS.bat on first start and by Update.bat.
param([switch]$DepsOnly)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Bin = Join-Path $PSScriptRoot "bin"
$Log = Join-Path $PSScriptRoot "setup.log"
Start-Transcript -Path $Log -Force | Out-Null
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
# corporate networks: use the system proxy (uv's certificate setting follows below, once uv exists)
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
  # corporate networks: let uv use the Windows certificate store. Newer uv calls this UV_SYSTEM_CERTS and warns
  # about the old UV_NATIVE_TLS name; an older uv.exe kept in tools\bin only knows the old name.
  try { $uvHelp = (& $uv pip install --help | Out-String) } catch { $uvHelp = "" }
  if ($uvHelp -match "UV_SYSTEM_CERTS") { $env:UV_SYSTEM_CERTS = "1"; Remove-Item Env:UV_NATIVE_TLS -ErrorAction SilentlyContinue }
  else { $env:UV_NATIVE_TLS = "1" }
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
  & $py -c "import fastapi, rasterio, pyproj, shapely, reportlab, fast_simplification, pyfqmr; print('components ok')"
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
        & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "install_odm.ps1")
        if ($LASTEXITCODE -ne 0) {
          Write-Host "OpenDroneMap could not be installed now. HORUS still starts; retry later under Settings -> Photogrammetry -> Install / repair." -ForegroundColor Cyan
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
