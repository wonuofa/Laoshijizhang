@echo off
chcp 65001 >nul
cd /d "%~dp0ledger"
title 记账服务

rem ---- 挑一个真正装了 flask + pywin32 的 python ----
set "PYEXE="
for %%P in (
  "%USERPROFILE%\.workbuddy\binaries\python\versions\3.13.12\python.exe"
  "%LOCALAPPDATA%\Programs\Python\Python313\python.exe"
  "%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
  "%LOCALAPPDATA%\Programs\Python\Python311\python.exe"
  "%LOCALAPPDATA%\Programs\Python\Python310\python.exe"
) do (
  if not defined PYEXE if exist %%P (
    %%P -c "import flask,win32com.client,openpyxl" >nul 2>nul && set "PYEXE=%%~P"
  )
)

if not defined PYEXE (
  for /f "delims=" %%P in ('where python 2^>nul') do (
    if not defined PYEXE (
      "%%P" -c "import flask,win32com.client,openpyxl" >nul 2>nul && set "PYEXE=%%P"
    )
  )
)

if not defined PYEXE (
  echo.
  echo   没有找到装好依赖的 Python。请在命令行执行：
  echo     pip install flask pywin32 openpyxl
  echo.
  pause
  exit /b 1
)

echo   使用解释器：%PYEXE%
"%PYEXE%" server.py %*
echo.
echo   服务已停止。
pause
