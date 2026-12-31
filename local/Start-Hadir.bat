@echo off
chcp 65001 >nul
title Hadir - Local Server
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (
  py -3 server.py %*
  goto end
)
rem Windows has a "python" of its own that only points to the Store, so try it instead of looking for it.
python -c "" >nul 2>nul
if %errorlevel%==0 (
  python server.py %*
  goto end
)
echo.
echo  Python is not installed on this PC.
echo  Install "Python Install Manager" from the Microsoft Store or from
echo  https://www.python.org/downloads/ and run this file again.
echo.
echo  Python غير مثبت على هذا الحاسوب. ثبت Python Install Manager من متجر Microsoft
echo  أو من الرابط أعلاه، ثم شغل هذا الملف مرة أخرى.
echo.
:end
pause
