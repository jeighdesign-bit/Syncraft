@echo off
setlocal
title Syncraft localhost
set "projectDir=%~dp0"
if not exist "%projectDir%node_modules\next\dist\bin\next" set "projectDir=%USERPROFILE%\.gemini\antigravity-ide\scratch\Syncraft\"
if not exist "%projectDir%node_modules\next\dist\bin\next" (
    echo Could not find Syncraft. Put this launcher in your Syncraft project folder and open it again.
    pause
    exit /b 1
)
cd /d "%projectDir%" || exit /b 1
echo When you see Ready, open http://localhost:3000/workspace
echo Keep this window open while you use Syncraft.
call npm.cmd run dev -- --webpack --hostname 127.0.0.1 --port 3000
if errorlevel 1 (
    pause
    exit /b 1
)
