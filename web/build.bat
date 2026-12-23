@echo off
REM 一键构建网页版：先在 app\dist 生成目录版，再打成单文件
cd /d "%~dp0.."
python app\build_web.py || goto :err
python app\build_single.py || goto :err
echo.
echo 单文件已生成：记账-单文件版.html
pause
exit /b 0
:err
echo.
echo 构建失败，看上面的报错
pause
exit /b 1
