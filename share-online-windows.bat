@echo off
chcp 65001 >nul
where cloudflared >nul 2>nul
if errorlevel 1 (
  echo cloudflared is not installed. Run this in a terminal first:
  echo     winget install Cloudflare.cloudflared
  echo then close and reopen this window and run this file again.
  pause
  exit /b 1
)
echo Start start-windows.bat first, in another window. Then keep this window open.
echo Your public https link appears below (look for trycloudflare.com).
echo.
cloudflared tunnel --url http://localhost:3000
pause
