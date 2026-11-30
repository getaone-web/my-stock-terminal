@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

set "ROOT_DIR=%~dp0"
cd /d "%ROOT_DIR%"

echo ==========================================================
echo    StockPulse TW-US｜台美股個人看盤系統（Windows 一鍵啟動）
echo ==========================================================
echo.

REM 1. 檢查 Python 3
set "PY_CMD="
where python >nul 2>&1
if %errorlevel%==0 (
  python -c "import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>&1
  if !errorlevel!==0 set "PY_CMD=python"
)

if "%PY_CMD%"=="" (
  where py >nul 2>&1
  if %errorlevel%==0 (
    py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>&1
    if !errorlevel!==0 set "PY_CMD=py -3"
  )
)

if "%PY_CMD%"=="" (
  echo [錯誤] 找不到 Python 3.9 以上版本。
  echo 請前往 https://www.python.org/downloads/ 下載安裝 Python 3.10+，
  echo 安裝時請務必勾選「Add python.exe to PATH」！
  echo.
  pause
  exit /b 1
)

REM 2. 檢查 Node.js 與 npm
where node >nul 2>&1
if not %errorlevel%==0 (
  echo [錯誤] 找不到 Node.js。
  echo 請前往 https://nodejs.org/ 下載安裝 LTS 長期支援版後重新執行。
  echo.
  pause
  exit /b 1
)

where npm >nul 2>&1
if not %errorlevel%==0 (
  echo [錯誤] 找不到 npm，請重新安裝 Node.js LTS 版本。
  echo.
  pause
  exit /b 1
)

echo [1/4] 環境檢查通過，準備啟動本機看盤服務...

REM 3. 建立 Python 虛擬環境並安裝後端相依套件
if not exist "%ROOT_DIR%backend\.venv\Scripts\python.exe" (
  echo [2/4] 初次啟動：正在建立 Python 虛擬環境（backend\.venv）...
  %PY_CMD% -m venv "%ROOT_DIR%backend\.venv"
  if errorlevel 1 (
    echo [錯誤] 建立 Python 虛擬環境失敗。
    pause
    exit /b 1
  )
)

if not exist "%ROOT_DIR%backend\.venv\.deps_installed" (
  echo [2/4] 正在安裝後端 Python 套件（初次可能需要 1–3 分鐘）...
  "%ROOT_DIR%backend\.venv\Scripts\python.exe" -m pip install --upgrade pip >nul 2>&1
  "%ROOT_DIR%backend\.venv\Scripts\pip.exe" install -r "%ROOT_DIR%backend\requirements.txt"
  if errorlevel 1 (
    echo [錯誤] 後端 Python 套件安裝失敗，請檢查網路連線後重試。
    pause
    exit /b 1
  )
  echo installed > "%ROOT_DIR%backend\.venv\.deps_installed"
) else (
  echo [2/4] 後端 Python 套件已就緒，略過重複安裝。
)

REM 4. 安裝前端相依套件
if not exist "%ROOT_DIR%frontend\node_modules" (
  echo [3/4] 正在安裝前端套件（frontend\node_modules）...
  pushd "%ROOT_DIR%frontend"
  call npm install
  if errorlevel 1 (
    popd
    echo [錯誤] 前端套件安裝失敗，請檢查網路連線後重試。
    pause
    exit /b 1
  )
  popd
) else (
  echo [3/4] 前端套件已就緒，略過重複安裝。
)

REM 5. 啟動後端（:8000）與前端（:5173）
echo [4/4] 正在背景啟動後端 API（:8000）與前端看盤介面（:5173）...

start "StockPulse-Backend" /MIN cmd /c "cd /d ""%ROOT_DIR%backend"" && "".venv\Scripts\uvicorn.exe"" app.main:app --host 127.0.0.1 --port 8000"
start "StockPulse-Frontend" /MIN cmd /c "cd /d ""%ROOT_DIR%frontend"" && npm run dev -- --host 127.0.0.1 --port 5173"

REM 6. 等待服務就緒（最多約 30 秒）
echo 正在等待本機服務初始化...
set /a RETRY=0
:WAIT_LOOP
set /a RETRY+=1
powershell -NoProfile -Command "try { $r1 = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:8000/api/health; $r2 = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:5173; if ($r1.StatusCode -eq 200 -and $r2.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if %errorlevel%==0 goto READY
if !RETRY! geq 30 goto READY
timeout /t 1 /nobreak >nul
goto WAIT_LOOP

:READY
echo.
echo ==========================================================
echo   StockPulse TW-US 已成功啟動！
echo   看盤網址：http://localhost:5173
echo   後端位址：http://127.0.0.1:8000
echo.
echo   ※ 系統將自動開啟您的預設瀏覽器。
echo   ※ 看盤結束後，請回到此視窗按任意鍵即可安全關閉前後端服務。
echo ==========================================================
echo.

start "" "http://localhost:5173"

echo 按任意鍵安全停止 StockPulse 前後端服務...
pause >nul

echo.
echo 正在停止後端與前端服務...
taskkill /FI "WINDOWTITLE eq StockPulse-Backend*" /T /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq StockPulse-Frontend*" /T /F >nul 2>&1
echo StockPulse TW-US 已安全停止，感謝使用！
timeout /t 2 /nobreak >nul
endlocal
