@echo off
cd /d "%~dp0"
start "" /b cmd /c "timeout /t 8 >nul & start http://localhost:4000"
node scripts\start.mjs
pause
