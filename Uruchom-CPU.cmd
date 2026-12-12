@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Zainstaluj Node.js 24 lub nowszy, a potem uruchom ten plik ponownie.
  pause
  exit /b 1
)
if not exist node_modules\qrcode\package.json (
  call npm.cmd install --no-audit --no-fund
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
call npm.cmd run start:lan
pause
