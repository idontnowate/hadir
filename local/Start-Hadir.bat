@echo off
chcp 65001 >nul
title Hadir - Local Server
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (
  py -3 server.py %*
  goto end
)
where python >nul 2>nul
if %errorlevel%==0 (
  python server.py %*
  goto end
)
echo.
echo  Python is not installed on this PC.
echo  Install it from https://www.python.org/downloads/
echo  and tick "Add python.exe to PATH", then run this file again.
echo.
echo  Python غير مثبت على هذا الحاسوب. ثبته من الرابط أعلاه ثم أعد التشغيل.
echo.
:end
pause
