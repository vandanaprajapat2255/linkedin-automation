@echo off
cd /d "%~dp0"
echo Step 1 of 4: dashboard components
pushd backend
call npm install --no-audit --no-fund || goto :fail
popd
echo Step 2 of 4: n8n (large download, please wait)
if not exist "%LOCALAPPDATA%\linkedin-ai\n8n-runtime" mkdir "%LOCALAPPDATA%\linkedin-ai\n8n-runtime"
pushd "%LOCALAPPDATA%\linkedin-ai\n8n-runtime"
if not exist package.json call npm init -y >nul
call npm install n8n --no-audit --no-fund || goto :fail
popd
echo Step 3 of 4: private settings
node scripts\setup.mjs || goto :fail
echo Step 4 of 4: workflows
node scripts\n8n-import.mjs || goto :fail
echo.
echo Installed. Double-click START.bat to run.
pause
exit /b 0
:fail
echo Something went wrong. See docs\troubleshooting.md
pause
exit /b 1
