@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js nao encontrado. Instale o Node.js e tente de novo.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Instalando dependencias (primeira vez)...
  call npm.cmd install
  if errorlevel 1 (
    echo Falha ao instalar dependencias.
    pause
    exit /b 1
  )
)

echo Iniciando GD10 Card Manager...
echo Abra no navegador: http://localhost:5175/
start "" "http://localhost:5175/"
call npx.cmd vite --host 127.0.0.1 --port 5175 --strictPort
pause
