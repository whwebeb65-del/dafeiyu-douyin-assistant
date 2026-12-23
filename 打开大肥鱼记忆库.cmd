@echo off
setlocal
powershell.exe -NoLogo -NoProfile -STA -WindowStyle Hidden -File "%~dp0memory-bank\view.ps1"
endlocal
