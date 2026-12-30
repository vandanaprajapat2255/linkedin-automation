@echo off
cd /d "%~dp0"
node scripts\setup.mjs
start "" notepad "%LOCALAPPDATA%\linkedin-ai\.env"
