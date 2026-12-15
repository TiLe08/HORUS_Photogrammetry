@echo off
rem HORUS - double-click to start. The first start installs everything it needs (internet required once).
setlocal
cd /d "%~dp0"
title HORUS
if not exist ".venv\Scripts\python.exe" goto setup
if not exist ".venv\horus_ok.txt" goto setup
goto run

:setup
echo.
echo  HORUS is being set up. This takes about 5 minutes and needs internet once.
echo  Your projects are kept in the "workspace" folder and are never uploaded anywhere.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\setup.ps1"
if errorlevel 1 (
  echo.
  echo  Setup failed. Details: tools\setup.log
  pause
  exit /b 1
)

:run
".venv\Scripts\python.exe" -m horus %*
if errorlevel 1 (
  echo.
  echo  HORUS stopped with an error. Please send a screenshot of this window.
  pause
)
