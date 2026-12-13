@echo off
cd /d "%~dp0"
echo HDS Studio - SIMULATOR mode (no hardware needed).
echo Browser opens at http://127.0.0.1:8642/  -  close this window to stop the backend.
".runtime-python\python.exe" -m hdsstudio.server --sim --browser
if errorlevel 1 (
  echo Startup or runtime error. Review the message above.
  pause
)
exit /b
