@echo off
chcp 65001 >nul
title Perfect Pixel
cd /d "%~dp0"
echo.
echo  ✨ Perfect Pixel — 正在启动...
echo.

:: 检查虚拟环境是否存在
if not exist ".venv\Scripts\activate.bat" (
    echo  📦 首次运行，正在创建虚拟环境...
    python -m venv .venv
    call .venv\Scripts\activate.bat
    echo  📥 正在安装依赖...
    pip install -r requirements.txt
) else (
    call .venv\Scripts\activate.bat
)

echo.
echo  浏览器将自动打开，请稍候。
echo  关闭此窗口即可停止服务。
echo.
python app.py
pause
