# Installs, repairs and registers OpenDroneMap (ODM), the photogrammetry engine HORUS uses.
# Easiest: double-click Install_ODM.bat in the HORUS folder. Or by hand:
#   powershell -ExecutionPolicy Bypass -File tools\install_odm.ps1 [-Force] [-Dir D:\ODM] [-AllUsers] [-Installer C:\Downloads\ODM_Setup_3.6.2.exe]
# Steps:
#   1. look for a working ODM (checks files AND that its Python and libraries really start)
#   2. find the newest Windows installer on GitHub (API -> release page -> known version)
#   3. download it (curl.exe resumable -> BITS -> Invoke-WebRequest), check it is complete
#   4. install silently for the current user (no admin); if that fails, for all users with admin rights,
#      and as a last resort the normal installer window
#   5. test it; install the Visual C++ runtime if DLLs are missing
#   6. register the folder with HORUS (tools\bin\odm_ok.txt and workspace\settings.json)
# Everything is logged to tools\install_odm.log (send this file if something goes wrong).
param([switch]$Force, [string]$Dir = "", [switch]$AllUsers, [string]$Installer = "")
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"     # Invoke-WebRequest is 10x faster without the progress bar
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
try { [System.Net.WebRequest]::DefaultWebProxy.Credentials = [System.Net.CredentialCache]::DefaultNetworkCredentials } catch {}

$FallbackVersion = "3.6.2"                   # used only if GitHub cannot tell us the newest version
$Root = Split-Path -Parent $PSScriptRoot
$Bin = Join-Path $PSScriptRoot "bin"
$Log = Join-Path $PSScriptRoot "install_odm.log"
$InstLog = Join-Path $PSScriptRoot "odm_setup.log"
New-Item -ItemType Directory -Force -Path $Bin | Out-Null
try { Start-Transcript -Path $Log -Force | Out-Null } catch {}
$script:why = ""

function Step($msg) { Write-Host ""; Write-Host "==> $msg" -ForegroundColor Yellow }
function Info($msg) { Write-Host "    $msg" }
function Done($code) { try { Stop-Transcript | Out-Null } catch {}; exit $code }
function Fail($msg) {
  Write-Host ""
  Write-Host "ERROR: $msg" -ForegroundColor Red
  Write-Host "Log file: $Log" -ForegroundColor Red
  Done 1
}

Step "HORUS - OpenDroneMap setup"
Info ("Windows {0}, PowerShell {1}, user {2}" -f [Environment]::OSVersion.Version, $PSVersionTable.PSVersion, $env:USERNAME)
if (-not [Environment]::Is64BitOperatingSystem) { Fail "OpenDroneMap needs 64-bit Windows." }

if ($Dir -eq "") {
  $Dir = if ($AllUsers) { "C:\ODM" } else { Join-Path $env:LOCALAPPDATA "Programs\ODM" }
}
$known = @($Dir, "$env:LOCALAPPDATA\Programs\ODM", "C:\ODM", "$env:ProgramFiles\ODM", "$env:USERPROFILE\ODM") |
  Where-Object { $_ } | Select-Object -Unique
$prev = Join-Path $Bin "odm_ok.txt"
try { $p0 = "$(Get-Content $prev -TotalCount 1 -ErrorAction Stop)".Trim(); if ($p0) { $known = @($p0) + $known | Select-Object -Unique } } catch {}

function Run-Bat($bat, $argList, $timeoutSec) {
  # runs a .bat with output captured to a file; returns the text (exit codes of .bat files are unreliable)
  $out = Join-Path $env:TEMP ("horus_odm_" + [guid]::NewGuid().ToString("N") + ".txt")
  $err = "$out.err"
  $env:ODM_NONINTERACTIVE = "1"
  $sp = @{ FilePath = $bat; RedirectStandardOutput = $out; RedirectStandardError = $err; NoNewWindow = $true; PassThru = $true
           WorkingDirectory = (Split-Path -Parent $bat) }
  if ($argList) { $sp.ArgumentList = $argList }
  $p = Start-Process @sp
  if (-not $p.WaitForExit($timeoutSec * 1000)) {
    try { & taskkill.exe /T /F /PID $p.Id | Out-Null } catch {}
    $script:why = "no answer after $timeoutSec s"
  }
  $txt = ""
  foreach ($f in @($out, $err)) { if (Test-Path $f) { $txt += (Get-Content $f -Raw -ErrorAction SilentlyContinue); Remove-Item $f -ErrorAction SilentlyContinue } }
  return "$txt"
}

function Odm-Python($path) {
  # ODM 3.x ships a Python venv (venv\Scripts\python.exe); newer builds use a pixi environment
  foreach ($c in @("venv\Scripts\python.exe", ".pixi\envs\gpu-prod\python.exe", ".pixi\envs\prod\python.exe")) {
    if (Test-Path -LiteralPath (Join-Path $path $c)) { return $c }
  }
  return $null
}

function Repair-Odm($path) {
  # The installer runs winpostinstall.bat, which points venv\pyvenv.cfg and the OpenCV config at the install
  # folder. If that step failed (or the folder was copied/moved), Python looks for the ODM build machine's
  # Python and ODM cannot start. Re-running it is safe.
  $wp = Join-Path $path "winpostinstall.bat"
  $cfg = Join-Path $path "venv\pyvenv.cfg"
  if (-not (Test-Path -LiteralPath $wp) -or -not (Test-Path -LiteralPath (Join-Path $path "venv"))) { return }
  $home0 = ""
  if (Test-Path -LiteralPath $cfg) { $home0 = ((Get-Content -LiteralPath $cfg | Where-Object { $_ -match "^\s*home\s*=" }) -replace "^\s*home\s*=\s*", "") }
  $want = Join-Path $path "venv\Scripts"
  if ("$home0".Trim().TrimEnd("\") -ne $want.TrimEnd("\")) {
    Info "Fixing ODM's Python paths (post-install step) ..."
    [void](Run-Bat $wp $null 120)
  }
}

function Vc-Runtime {
  # version of the installed Microsoft Visual C++ 2015-2022 runtime (x64), or $null
  foreach ($k in @("HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64", "HKLM:\SOFTWARE\WOW6432Node\Microsoft\VisualStudio\14.0\VC\Runtimes\x64")) {
    try { $r = Get-ItemProperty -Path $k -ErrorAction Stop; if ($r.Installed -eq 1) { return [version]("{0}.{1}.{2}" -f $r.Major, $r.Minor, $r.Bld) } } catch {}
  }
  return $null
}

function Install-VcRuntime {
  Step "Installing the Microsoft Visual C++ runtime (Windows asks for permission once)"
  $vc = Join-Path $Bin "vc_redist.x64.exe"
  try {
    $curl = Join-Path $env:SystemRoot "System32\curl.exe"
    if (Test-Path $curl) { & $curl -L --fail --retry 3 -s -S -o $vc "https://aka.ms/vs/17/release/vc_redist.x64.exe" }
    else { Invoke-WebRequest -UseBasicParsing "https://aka.ms/vs/17/release/vc_redist.x64.exe" -OutFile $vc }
    $p = Start-Process -FilePath $vc -ArgumentList "/install", "/quiet", "/norestart" -Verb RunAs -Wait -PassThru
    Info "Visual C++ runtime installer finished: $($p.ExitCode) (0, 1638 and 3010 are fine; 3010 = restart Windows later)"
  } catch {
    Info "Could not install the runtime: $($_.Exception.Message)"
    Info "Ask IT to install 'Microsoft Visual C++ Redistributable 2015-2022 x64' (https://aka.ms/vs/17/release/vc_redist.x64.exe)."
  }
}

function Test-Odm($path) {
  # usable = core files exist, its Python loads the main libraries, a native ODM program starts,
  # and run.bat (what HORUS calls) prints its help
  $script:why = ""
  $pyRel = Odm-Python $path
  $need = @("run.bat", "win32env.bat", "run.py", "VERSION", "SuperBuild\install\bin")
  $miss = @($need | Where-Object { -not (Test-Path -LiteralPath (Join-Path $path $_)) })
  if (-not $pyRel) { $miss += "venv\Scripts\python.exe" }
  if ($miss.Count -gt 0) {
    $script:why = "missing files: " + ($miss -join ", ") + " (incomplete install, or removed by antivirus)"
    return $false
  }
  Repair-Odm $path
  $work = Join-Path $env:TEMP "horus_odm_check"
  New-Item -ItemType Directory -Force -Path $work | Out-Null
  $t = Join-Path $work "check.bat"
  $py = "import importlib`nfor m in ['numpy','cv2','rasterio','pyproj','scipy','shapely']:`n  try:`n    importlib.import_module(m); print('IMPORT_OK', m)`n  except Exception as e:`n    print('IMPORT_FAIL', m, repr(e))"
  Set-Content -Path "$t.py" -Value $py -Encoding ASCII
  $mvs = Join-Path $path "SuperBuild\install\bin\DensifyPointCloud.exe"
  $lines = @("@echo off", "cd /d `"$path`"", "call win32env.bat", "cd /d `"$work`"", "python -X utf8 `"$t.py`"")
  if (Test-Path -LiteralPath $mvs) { $lines += @("`"$mvs`" --help >nul 2>&1", "echo NATIVE_RC=%ERRORLEVEL%") }
  Set-Content -Path $t -Encoding ASCII -Value $lines
  $o1 = Run-Bat $t $null 300
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
  $bad = @([regex]::Matches($o1, "IMPORT_FAIL (\S+) (.*)") | ForEach-Object { $_.Groups[1].Value + ": " + $_.Groups[2].Value.Trim() })
  if ($o1 -notmatch "IMPORT_OK numpy") {
    $script:why = "ODM's Python does not start: " + (($o1.Trim() -split "`n" | Select-Object -Last 8) -join " | ")
    return $false
  }
  if ($bad.Count -gt 0) { $script:why = "libraries fail to load (Visual C++ runtime?): " + ($bad -join "; "); return $false }
  if ($o1 -match "NATIVE_RC=(-?\d+)") {
    $rc = [int64]$Matches[1]
    # 0xC0000135 DLL not found, 0xC0000139 entry point not found, 0xC0000409 crash (old C++ runtime)
    if ($rc -in @(-1073741515, -1073741511, -1073740791, 3221225781, 3221225785, 3221226505)) {
      $script:why = "ODM's programs cannot start (code $rc): the Microsoft Visual C++ runtime is missing or too old"
      return $false
    }
  }
  # the real entry point HORUS calls
  $o2 = Run-Bat (Join-Path $path "run.bat") @("--help") 300
  if ($o2 -notmatch "project-path") {
    $script:why = "run.bat --help failed: " + (($o2.Trim() -split "`n" | Select-Object -Last 8) -join " | ")
    return $false
  }
  return $true
}

function Register-Odm($path) {
  Set-Content -Path $prev -Value $path -Encoding UTF8
  # also store it in HORUS' settings so Settings -> Photogrammetry shows it (only if HORUS is set up already)
  $py = Join-Path $Root ".venv\Scripts\python.exe"
  if (Test-Path $py) {
    $code = "import sys; sys.path.insert(0, r'$Root'); from horus.config import save_settings; save_settings({'odm': {'native_path': sys.argv[1]}})"
    try { & $py -c $code $path 2>&1 | Out-Null } catch {}
  }
}

# ---- 0. already installed and working? ----
if (-not $Force) {
  foreach ($p in $known) {
    if (Test-Path -LiteralPath (Join-Path $p "run.bat")) {
      Step "Checking the existing OpenDroneMap in $p (the first check can take a minute)"
      if (Test-Odm $p) {
        Register-Odm $p
        Write-Host ""
        Write-Host "OpenDroneMap works and is registered with HORUS: $p" -ForegroundColor Green
        Info "Nothing else to do. To reinstall anyway, run Install_ODM.bat and choose 'reinstall'."
        Done 0
      }
      Info "Not usable: $($script:why)"
      if ($script:why -match "Visual C\+\+|libraries fail") {
        Install-VcRuntime
        if (Test-Odm $p) {
          Register-Odm $p
          Write-Host ""
          Write-Host "Repaired: OpenDroneMap works and is registered with HORUS: $p" -ForegroundColor Green
          Done 0
        }
      }
      Info "It will be reinstalled."
    }
  }
}

# ---- 1. disk space: installer ~250 MB, installed ~2 GB, plus room for work ----
$drive = (Split-Path -Qualifier $Dir).TrimEnd(":")
try { $free = (Get-PSDrive $drive).Free / 1GB } catch { $free = 999 }
Info ("Target folder: {0} ({1:N1} GB free on {2}:)" -f $Dir, $free, $drive)
if ($free -lt 4) { Fail ("Only {0:N1} GB free on drive {1}:. OpenDroneMap needs at least 4 GB. Free some space or use -Dir on another drive." -f $free, $drive) }
$tmpFree = 999
try { $tmpFree = (Get-PSDrive (Split-Path -Qualifier $Bin).TrimEnd(":")).Free / 1GB } catch {}
if ($tmpFree -lt 1) { Fail ("Only {0:N1} GB free for the download in {1}." -f $tmpFree, $Bin) }

# ---- 2. installer: given by the user, or find it on GitHub ----
$url = $null; $name = $null; $size = 0
if ($Installer) {
  if (-not (Test-Path $Installer)) { Fail "Installer not found: $Installer" }
  $exe = (Resolve-Path $Installer).Path
  Step "Using the installer $exe"
} else {
  Step "Looking up the latest OpenDroneMap release on GitHub"
  try {
    $rel = Invoke-RestMethod -UseBasicParsing "https://api.github.com/repos/OpenDroneMap/ODM/releases/latest" -Headers @{ "User-Agent" = "HORUS-setup" } -TimeoutSec 30
    $asset = $rel.assets | Where-Object { $_.name -match "(?i)^ODM_Setup.*\.exe$" } | Select-Object -First 1
    if ($asset) { $url = $asset.browser_download_url; $name = $asset.name; $size = [int64]$asset.size }
  } catch { Info "GitHub API not reachable ($($_.Exception.Message)), trying the release page." }
  if (-not $url) {
    try {
      # /releases/latest redirects to /releases/tag/<tag>; the installer is ODM_Setup_<version>.exe
      $req = [System.Net.HttpWebRequest]::Create("https://github.com/OpenDroneMap/ODM/releases/latest")
      $req.AllowAutoRedirect = $false; $req.UserAgent = "HORUS-setup"; $req.Timeout = 30000
      $resp = $req.GetResponse(); $loc = $resp.Headers["Location"]; $resp.Close()
      if ($loc -match "/tag/(v?[\d\.]+)$") {
        $tag = $Matches[1]; $name = "ODM_Setup_$($tag.TrimStart('v')).exe"
        $url = "https://github.com/OpenDroneMap/ODM/releases/download/$tag/$name"
      }
    } catch { Info "Release page not reachable ($($_.Exception.Message))." }
  }
  if (-not $url) {
    $name = "ODM_Setup_$FallbackVersion.exe"
    $url = "https://github.com/OpenDroneMap/ODM/releases/download/v$FallbackVersion/$name"
    Info "Using the known version $FallbackVersion."
  }
  Info "Installer: $url"

  # ---- 3. download: .part file, renamed only when complete ----
  $exe = Join-Path $Bin $name
  $part = "$exe.part"
  $complete = (Test-Path $exe) -and ((Get-Item $exe).Length -gt 100MB) -and ($size -eq 0 -or (Get-Item $exe).Length -eq $size)
  if (-not $complete) {
    Remove-Item $exe -ErrorAction SilentlyContinue
    if ($size -eq 0) {
      try {
        $h = [System.Net.HttpWebRequest]::Create($url); $h.Method = "HEAD"; $h.UserAgent = "HORUS-setup"; $h.Timeout = 30000
        $r = $h.GetResponse(); $size = [int64]$r.ContentLength; $r.Close()
      } catch { $size = 0 }
    }
    Step ("Downloading {0} ({1}). This can take a few minutes; it resumes if interrupted." -f $name, $(if ($size -gt 0) { "{0:N0} MB" -f ($size / 1MB) } else { "about 250 MB" }))
    $curl = Join-Path $env:SystemRoot "System32\curl.exe"
    $ok = $false; $got = $false
    for ($i = 1; $i -le 4 -and -not $ok; $i++) {
      try {
        if (Test-Path $curl) {
          # curl.exe ships with Windows 10/11: resumable (-C -), follows redirects, uses the system proxy settings
          & $curl -L --fail --retry 5 --retry-delay 5 --connect-timeout 30 -C - -o $part $url
          if ($LASTEXITCODE -eq 33) { Remove-Item $part -ErrorAction SilentlyContinue }   # server refused to resume
          if ($LASTEXITCODE -ne 0) { throw "curl exit code $LASTEXITCODE" }
          $got = $true
        } elseif (Get-Command Start-BitsTransfer -ErrorAction SilentlyContinue) {
          Start-BitsTransfer -Source $url -Destination $part -DisplayName "OpenDroneMap" -ErrorAction Stop; $got = $true
        } else {
          Invoke-WebRequest -UseBasicParsing $url -OutFile $part; $got = $true
        }
      } catch {
        Info "Download attempt $i failed: $($_.Exception.Message)"
        if ($i -ge 2) {      # second way round: BITS / plain download from scratch
          try {
            Remove-Item $part -ErrorAction SilentlyContinue
            if (Get-Command Start-BitsTransfer -ErrorAction SilentlyContinue) { Start-BitsTransfer -Source $url -Destination $part -ErrorAction Stop }
            else { Invoke-WebRequest -UseBasicParsing $url -OutFile $part }
            $got = $true
          } catch { Info "Fallback download failed: $($_.Exception.Message)"; Start-Sleep -Seconds (5 * $i) }
        }
      }
      if (Test-Path $part) {
        $len = (Get-Item $part).Length
        $ok = ($len -gt 100MB) -and $(if ($size -gt 0) { $len -eq $size } else { $got })
        if (-not $ok) { Info ("Downloaded {0:N0} of {1:N0} MB so far." -f ($len / 1MB), ($size / 1MB)) }
      }
    }
    if (-not $ok) {
      Fail ("Download failed. Check the internet connection or proxy. You can also download $name yourself from`n" +
            "       https://github.com/OpenDroneMap/ODM/releases and drag it onto Install_ODM.bat.")
    }
    Move-Item -Force $part $exe
  }
}
# sanity check: a Windows program starts with 'MZ' (an HTML error page would not)
$fs = [IO.File]::OpenRead($exe); $hdr = New-Object byte[] 2; [void]$fs.Read($hdr, 0, 2); $fs.Close()
if ($hdr[0] -ne 0x4D -or $hdr[1] -ne 0x5A) { Remove-Item $exe -ErrorAction SilentlyContinue; Fail "The downloaded file is not an installer (blocked by a proxy?). Run Install_ODM.bat again." }
try { Unblock-File -Path $exe -ErrorAction SilentlyContinue } catch {}

# ---- 4. install ----
# ODM must not be running while files are replaced
foreach ($proc in @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)) {
  if (-not $proc.ExecutablePath) { continue }
  foreach ($k in $known) {
    if ($k -and $k.Length -gt 3 -and $proc.ExecutablePath.StartsWith($k.TrimEnd("\") + "\", [StringComparison]::OrdinalIgnoreCase)) {
      Info "Stopping running ODM process $($proc.Name) ($($proc.ProcessId))"
      Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue; break
    }
  }
}

function Install-Odm($target, $scope, $elevate) {
  $a = @("/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/SP-", "/NOCANCEL", $scope, "/DIR=`"$target`"", "/LOG=`"$InstLog`"")
  $sp = @{ FilePath = $exe; ArgumentList = $a; Wait = $true; PassThru = $true }
  if ($elevate) { $sp.Verb = "RunAs" }
  try { $p = Start-Process @sp } catch { Info "Installer could not start: $($_.Exception.Message)"; return -1 }
  $codes = @{ 0 = "ok"; 1 = "setup failed to start"; 2 = "cancelled"; 3 = "fatal error before install"; 4 = "fatal error during install";
              5 = "cancelled by user"; 6 = "stopped by another program"; 7 = "preparing failed"; 8 = "preparing failed, restart Windows" }
  Info ("Installer finished: {0} ({1})" -f $p.ExitCode, $codes[[int]$p.ExitCode])
  return [int]$p.ExitCode
}

$vcv = Vc-Runtime
Info ("Microsoft Visual C++ runtime: {0}" -f $(if ($vcv) { $vcv } else { "not installed" }))
if (-not $vcv -or $vcv -lt [version]"14.40.0") { Install-VcRuntime }   # ODM 3.6 is built with VS 2022 17.1x
try { New-Item -ItemType Directory -Force -Path (Join-Path $env:ProgramData "ODM\pycache") | Out-Null } catch {}

Step "Installing OpenDroneMap to $Dir (5-15 minutes, no clicks needed)"
if ($AllUsers) { $rc = Install-Odm $Dir "/ALLUSERS" $true } else { $rc = Install-Odm $Dir "/CURRENTUSER" $false }
if ($rc -ne 0 -or -not (Test-Path (Join-Path $Dir "run.bat"))) {
  if (-not $AllUsers) {
    $Dir = "C:\ODM"
    Step "Trying again for all users in $Dir (Windows will ask for permission)"
    $rc = Install-Odm $Dir "/ALLUSERS" $true
  }
  if ($rc -ne 0 -or -not (Test-Path (Join-Path $Dir "run.bat"))) {
    Step "Starting the normal installer window - please click through it and keep the suggested folder"
    Start-Process -FilePath $exe -Wait -ArgumentList @("/DIR=`"$Dir`"")
  }
}

# ---- 5. verify; repair the Visual C++ runtime if needed ----
Step "Checking that OpenDroneMap starts (the first start takes 1-2 minutes)"
$target = @($Dir) + $known | Where-Object { Test-Path -LiteralPath (Join-Path $_ "run.bat") } | Select-Object -First 1
if (-not $target) { Fail "OpenDroneMap was not installed. Installer log: $InstLog" }
Info "Found in $target"
if (-not (Test-Odm $target)) {
  Info "Problem: $($script:why)"
  if ($script:why -match "missing files") {
    Info "Check Windows Security -> Protection history: if files of ODM were quarantined, allow them and run this again."
  }
  Install-VcRuntime
  if (-not (Test-Odm $target)) {
    Fail ("OpenDroneMap is installed in $target but does not start.`n       Reason: $($script:why)`n" +
          "       Send tools\install_odm.log and tools\odm_setup.log so it can be fixed.")
  }
}

# ---- 6. register with HORUS, clean up ----
Register-Odm $target
if (-not $Installer) { Remove-Item $exe -ErrorAction SilentlyContinue }
$ver = (Get-Content (Join-Path $target "VERSION") -TotalCount 1 -ErrorAction SilentlyContinue)
Write-Host ""
Write-Host "OpenDroneMap $ver is installed, tested and registered with HORUS:" -ForegroundColor Green
Write-Host "  $target" -ForegroundColor Green
Write-Host "Restart HORUS if it is open. Settings -> Photogrammetry -> 'Test engine' should now say OK."
Done 0
