@echo off
rem Suraasa CRM: double-click to set up (the first time) and start the CRM. Safe to run again at any time.
title Suraasa CRM
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\setup-crm.ps1" %*
set CRM_EXIT=%ERRORLEVEL%
if not "%CRM_EXIT%"=="0" (
  echo.
  echo The CRM is not running. Read the message above, then press any key to close this window.
  if not defined CI pause >nul
)
exit /b %CRM_EXIT%
