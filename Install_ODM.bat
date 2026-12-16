@echo off
rem HORUS - installs, repairs and tests OpenDroneMap (the 3D modelling engine) and connects it to HORUS.
rem Double-click it. No admin rights needed (Windows may ask once for the Microsoft C++ runtime).
rem You can also drag a downloaded ODM_Setup_x.y.z.exe onto this file to install from that file.
setlocal
cd /d "%~dp0"
title HORUS - OpenDroneMap setup
set "PS=powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\install_odm.ps1""

if /i "%~x1"==".exe" goto fromfile
if /i "%~1"=="/force" goto reinstall

echo.
echo  HORUS - OpenDroneMap setup
echo  ==========================
echo   1  Check, repair or install OpenDroneMap   [recommended]
echo   2  Reinstall from scratch
echo   3  Install for all users in C:\ODM          [needs admin rights]
echo.
choice /c 123 /n /t 30 /d 1 /m " Choose 1, 2 or 3 - 1 is chosen after 30 seconds: "
if errorlevel 3 goto allusers
if errorlevel 2 goto reinstall
%PS%
goto done

:reinstall
%PS% -Force
goto done

:allusers
%PS% -Force -AllUsers
goto done

:fromfile
echo  Installing OpenDroneMap from "%~nx1"
%PS% -Force -Installer "%~f1"
goto done

:done
set RC=%ERRORLEVEL%
echo.
if not "%RC%"=="0" goto failed
echo  Done. Start or restart HORUS now.
goto end

:failed
echo  Something went wrong. Please send these two files:
echo     "%~dp0tools\install_odm.log"
echo     "%~dp0tools\odm_setup.log"

:end
echo.
pause
exit /b %RC%
