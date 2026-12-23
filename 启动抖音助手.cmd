@echo off
setlocal
if /i "%__COMPAT_LAYER%"=="DetectorsAppHealth" set "__COMPAT_LAYER="
if /i "%~1"=="--check" if /i "%__COMPAT_LAYER%"=="DetectorsAppHealth" exit /b 3
set "DAFEIYU_APP=%~dp0Dafeiyu-Douyin-API-1.5.0-win-x64.exe"
set "DFY_NODE=%~dp0Dafeiyu-local\resources\runtime\node\node.exe"
set "DFY_BUILD=%~dp0comment-fix\build.mjs"
set "DFY_PATCH=%~dp0comment-fix\patch.mjs"
set "NODE_OPTIONS="
set "NODE_PATH="
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; function Get-DafeiyuFileDigest($p){$s=[IO.File]::OpenRead($p); $sha=[Security.Cryptography.SHA256]::Create(); try {return [BitConverter]::ToString($sha.ComputeHash($s)).Replace('-','')} finally {$sha.Dispose();$s.Dispose()} }; if ((Get-DafeiyuFileDigest $env:DAFEIYU_APP) -ne 'bf38a5d2c20129823201a3f9c153fbe63c0979036ab4ab4daf6cc9fd2b75675a') {exit 1}"
if errorlevel 1 goto failed
if /i "%~1"=="--original" (
  start "" /d "%~dp0." "%DAFEIYU_APP%"
  exit /b 0
)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; function Get-DafeiyuFileDigest($p){$s=[IO.File]::OpenRead($p); $sha=[Security.Cryptography.SHA256]::Create(); try {return [BitConverter]::ToString($sha.ComputeHash($s)).Replace('-','')} finally {$sha.Dispose();$s.Dispose()} }; if ((Get-DafeiyuFileDigest $env:DFY_NODE) -ne 'c6335d08331c23d68b9f2b18adb102002d76ef150b47248e954c507e0d033664' -or (Get-DafeiyuFileDigest $env:DFY_BUILD) -ne 'fc0b0caddc34db44eab81b4593aad71bfd5532e2dd2c70a88ef48113b8e4d612' -or (Get-DafeiyuFileDigest $env:DFY_PATCH) -ne '38481263aac36ea0d2ccce59851d7b379dd1f031a7272db7a571cf48f9c2671f') {exit 1}"
if errorlevel 1 goto failed
"%DFY_NODE%" "%DFY_BUILD%" --verify 2a06c136fbe6474385163178adc4abf09e4cf2c185cd4f02159073e3da731671
if errorlevel 1 goto failed
if /i "%~1"=="--check" exit /b 0
start "" /d "%~dp0Dafeiyu-local" "%~dp0Dafeiyu-local\Dafeiyu.exe"
exit /b 0
:failed
echo Dafeiyu files missing or SHA-256 verification failed. Launch cancelled.
if /i not "%~1"=="--check" pause
exit /b 1
