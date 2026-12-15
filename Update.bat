@echo off
rem Updates the HORUS program from GitHub. Only downloads; nothing is ever uploaded.
rem Your projects (workspace folder) and settings are not touched.
setlocal
cd /d "%~dp0"
title HORUS update
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\update.ps1"
echo.
pause
