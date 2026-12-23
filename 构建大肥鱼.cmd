@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_PATH="
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -File "%~dp0tools\build.ps1"
set "DFY_RESULT=%ERRORLEVEL%"
if /i not "%~1"=="--no-pause" pause
exit /b %DFY_RESULT%
