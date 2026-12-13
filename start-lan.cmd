@echo off
cd /d "%~dp0"
echo HDS Studio - LAN mode. Edit the IP below if your scope is not 192.168.1.72.
echo Browser opens at http://127.0.0.1:8642/  -  close this window to stop the backend.
".runtime-python\python.exe" -m hdsstudio.server --lan 192.168.1.72:3000 --browser
if errorlevel 1 (
  echo Startup or runtime error. Review the message above.
  pause
)
exit /b
