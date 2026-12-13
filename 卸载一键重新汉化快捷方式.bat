@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\one-click-relocalization\scripts\Install-AntigravityLocalizationShortcut.ps1" -Uninstall
exit /b %errorlevel%
