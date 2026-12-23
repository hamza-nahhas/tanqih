@echo off
rem Tanqih: the first run installs what it needs (uv, Python, the libraries), then it opens the interface.
rem Double-click this file. Keep this window open while you work.
setlocal
cd /d "%~dp0"
set PYTHONUTF8=1
set TANQIH_LAUNCHER=1
set "UV=uv"
where uv >nul 2>&1
if not errorlevel 1 goto run
set "UV=%USERPROFILE%\.local\bin\uv.exe"
if exist "%UV%" goto run
echo First run: installing uv (it brings Python and the libraries)...
rem Started from PowerShell 7, the older PowerShell here would look for its modules in the wrong place.
set PSModulePath=
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"
if exist "%UV%" goto run
echo Could not install uv. Check the internet connection and try again.
pause
exit /b 1
:run
echo Starting Tanqih (the first run downloads Python and the libraries; this takes a few minutes)...
rem An update replaces this file while it runs. cmd reads a block whole, so everything after the start is in one.
rem Exit code 75: updated, start again. A new version removes pending.json once it runs; if it is still there
rem afterwards, that version could not start: bring the old one back.
(
  "%UV%" run python -m tanqih
  if errorlevel 75 if not errorlevel 76 (
    cmd /c .\start-windows.bat
    exit /b
  )
  if exist .update\pending.json (
    echo The new version did not start. Bringing the old one back...
    "%UV%" run --no-project python .update\old\tanqih\update.py rollback
    if not exist .update\pending.json (
      cmd /c .\start-windows.bat
      exit /b
    )
    del .update\pending.json
    pause
    exit /b
  )
  if errorlevel 1 pause
  exit /b
)
