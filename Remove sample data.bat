@echo off
rem Removes the made-up sample records (marked "Sample data") and sample users. Your own records are not touched.
title Suraasa CRM - remove sample data
cd /d "%~dp0"
if not exist ".env" (
  echo The CRM has not been set up on this computer yet. Run "Start CRM.bat" first.
  pause >nul
  exit /b 1
)
node --env-file=.env packages\db\dist\sample-data.js --remove
if errorlevel 1 (
  echo.
  echo Could not remove the sample data. Make sure the CRM was set up, then try again.
) else (
  echo.
  echo Done. The sample records are gone and will not be added again.
)
echo Press any key to close this window.
pause >nul
