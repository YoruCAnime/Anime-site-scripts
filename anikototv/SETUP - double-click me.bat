@echo off
rem Sets up the Anime Capture helper. The steps are in setup-steps.ps1.
title Anime Capture setup
if not exist "%~dp0setup-steps.ps1" goto zipped
if not exist "%~dp0helper.py" goto zipped
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-steps.ps1"
echo.
pause
exit /b

:zipped
echo.
echo   The download is still zipped.
echo   Right-click the ZIP file, choose "Extract All", then open the
echo   anikototv folder that makes and double-click SETUP there.
echo.
pause
