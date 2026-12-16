@echo off
setlocal
title jlc-eda-guard one-click check
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File "%~dp0scripts\one-click-check.ps1" %*
if errorlevel 1 exit /b %errorlevel%
