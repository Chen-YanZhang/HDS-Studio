@echo off
cd /d "%~dp0"
echo HDS Studio - Offline recording library. No device required.
".runtime-python\python.exe" -m hdsstudio.server --offline --browser
if errorlevel 1 (
  echo Startup or runtime error. Review the message above.
  pause
)
exit /b
