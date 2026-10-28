@echo off
chcp 65001 >nul
echo ============================================
echo   CLI-Manager 本机更新（E:\CLI-Manager）
echo ============================================
echo.
echo 本脚本会：
echo   1. 检查应用是否已退出（未退出会提示你先退出，不会强杀）
echo   2. 备份当前的 exe 与 dist
echo   3. 用最新构建产物替换
echo   4. 启动新版
echo.
pause
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update-local.ps1"
echo.
pause
