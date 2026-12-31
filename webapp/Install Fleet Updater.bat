@echo off
rem Double-click to add Fleet Updater to the desktop and Start menu.
cd /d "%~dp0.."
where node >nul 2>nul
if errorlevel 1 goto nonode
node -e "process.exit(process.versions.node.split(String.fromCharCode(46))[0] >= 22 ? 0 : 1)"
if errorlevel 1 goto nonode
node webapp\install.js install
pause
exit /b
:nonode
echo Fleet Updater needs Node.js 22 or newer. Get it from https://nodejs.org, then start again.
pause
