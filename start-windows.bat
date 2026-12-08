@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org then run this file again.
  pause
  exit /b 1
)
if not exist admin-token.txt (
  powershell -NoProfile -Command "[guid]::NewGuid().ToString('N')" > admin-token.txt
)
set /p ADMIN_TOKEN=<admin-token.txt
set DATA_DIR=%~dp0data
set PORT=3000
echo.
echo ===================================================
echo  CareRide 24 server
echo  App:            http://localhost:%PORT%
echo  Dispatcher PIN: %ADMIN_TOKEN%
echo  (also saved in admin-token.txt)
echo  User data is stored in: %DATA_DIR%\db.json
echo ===================================================
echo.
node server\server.js
pause
