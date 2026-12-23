@echo off
chcp 936 >nul
title 允许手机访问记账页面
net session >nul 2>&1
if %errorLevel% neq 0 (
  echo.
  echo   需要管理员权限。
  echo   请关掉这个窗口，右键本文件 -^> 以管理员身份运行。
  echo.
  pause
  exit /b 1
)
echo.
echo   正在放行 8848 端口...
netsh advfirewall firewall delete rule name="记账页面 8848" >nul 2>&1
netsh advfirewall firewall add rule name="记账页面 8848" dir=in action=allow protocol=TCP localport=8848 profile=any >nul
if %errorLevel% equ 0 (
  echo   完成。手机连同一个 WiFi，打开 http://172.25.67.82:8848 就能进。
) else (
  echo   失败了，可能是安全软件拦住了。
)
echo.
pause
