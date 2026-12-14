@echo off
setlocal
cd /d "%~dp0\.."

if not exist "hdsstudio\web\icon.ico" (
  if exist ".runtime-python\python.exe" (
    ".runtime-python\python.exe" "launcher\make_icon.py"
  ) else if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" "launcher\make_icon.py"
  ) else (
    python "launcher\make_icon.py"
  )
  if errorlevel 1 exit /b 1
)

set "CSC="
if exist "%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" set "CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not defined CSC if exist "%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe" set "CSC=%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not defined CSC (
  for %%I in (csc.exe) do if not "%%~$PATH:I"=="" set "CSC=%%~$PATH:I"
)

if not defined CSC (
  echo C# compiler csc.exe was not found. Ensure .NET Framework 4.x is installed.
  exit /b 1
)

"%CSC%" /nologo /target:winexe /optimize+ /win32icon:hdsstudio\web\icon.ico /reference:System.Windows.Forms.dll /out:HDS-Studio.exe launcher\HDS-Studio.cs
if errorlevel 1 exit /b 1

echo Built HDS-Studio.exe successfully.
exit /b 0
