#!/usr/bin/env bash
set -u

# 切換至腳本所在的專案根目錄（確保在 Finder 雙擊時路徑正確）
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR" || exit 1

# 補齊常見 Homebrew 與 nvm 路徑（Finder 雙擊啟動 .command 時不一定會載入完整 PATH）
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1090
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true
fi

BACKEND_PID=""
FRONTEND_PID=""
LOG_DIR="$SCRIPT_DIR/data/logs"
mkdir -p "$LOG_DIR"

pause_on_error() {
  echo ""
  echo "按任意鍵關閉此視窗..."
  read -r -n 1 -s || true
}

cleanup() {
  local exit_code=$?
  echo ""
  echo "正在安全關閉 StockPulse 前後端服務..."
  if [ -n "$FRONTEND_PID" ] && kill -0 "$FRONTEND_PID" 2>/dev/null; then
    kill "$FRONTEND_PID" 2>/dev/null || true
    # 連同子程序一併清理
    pkill -P "$FRONTEND_PID" 2>/dev/null || true
  fi
  if [ -n "$BACKEND_PID" ] && kill -0 "$BACKEND_PID" 2>/dev/null; then
    kill "$BACKEND_PID" 2>/dev/null || true
    pkill -P "$BACKEND_PID" 2>/dev/null || true
  fi
  wait 2>/dev/null || true
  echo "StockPulse TW-US 已安全停止，感謝使用！"
  exit "$exit_code"
}

trap cleanup INT TERM EXIT

clear 2>/dev/null || true
echo "=========================================================="
echo "   StockPulse TW-US｜台美股個人看盤系統（Mac 一鍵啟動）"
echo "=========================================================="
echo ""

# 1. 檢查 Python 3
if ! command -v python3 >/dev/null 2>&1; then
  echo "[錯誤] 尚未安裝 Python 3。"
  echo "請前往 https://www.python.org/downloads/ 下載安裝 Python 3.10 以上版本，"
  echo "或使用 Homebrew 執行：brew install python"
  pause_on_error
  exit 1
fi

if ! python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)'; then
  echo "[錯誤] 目前 Python 版本過舊（需要 Python 3.9 以上）："
  python3 --version
  echo "請至 https://www.python.org/downloads/ 更新至 Python 3.10 以上版本。"
  pause_on_error
  exit 1
fi

# 2. 檢查 Node.js 與 npm
if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "[錯誤] 尚未安裝 Node.js（或 npm）。"
  echo "請前往 https://nodejs.org/ 下載安裝 LTS 長期支援版，"
  echo "或使用 Homebrew 執行：brew install node"
  pause_on_error
  exit 1
fi

echo "[1/4] 環境檢查通過：$(python3 --version) / Node $(node -v)"

# 3. 建立 Python 虛擬環境並安裝後端相依套件
VENV_DIR="$SCRIPT_DIR/backend/.venv"
REQ_FILE="$SCRIPT_DIR/backend/requirements.txt"
REQ_STAMP="$VENV_DIR/.req_hash"

if [ ! -d "$VENV_DIR" ]; then
  echo "[2/4] 初次啟動：正在建立 Python 虛擬環境（backend/.venv）..."
  if ! python3 -m venv "$VENV_DIR"; then
    echo "[錯誤] 建立 Python 虛擬環境失敗。"
    pause_on_error
    exit 1
  fi
fi

CURRENT_REQ_HASH="$(shasum -a 256 "$REQ_FILE" | awk '{print $1}')"
SAVED_REQ_HASH=""
if [ -f "$REQ_STAMP" ]; then
  SAVED_REQ_HASH="$(cat "$REQ_STAMP")"
fi

if [ "$CURRENT_REQ_HASH" != "$SAVED_REQ_HASH" ] || [ ! -x "$VENV_DIR/bin/uvicorn" ]; then
  echo "[2/4] 正在安裝／更新後端 Python 套件（初次可能需要 1–3 分鐘）..."
  "$VENV_DIR/bin/python" -m pip install --upgrade pip >/dev/null 2>&1 || true
  if ! "$VENV_DIR/bin/pip" install -r "$REQ_FILE"; then
    echo "[錯誤] 後端 Python 套件安裝失敗，請檢查網路連線後再試一次。"
    pause_on_error
    exit 1
  fi
  echo "$CURRENT_REQ_HASH" > "$REQ_STAMP"
else
  echo "[2/4] 後端 Python 套件已就緒，略過重複安裝。"
fi

# 4. 安裝前端相依套件
PKG_FILE="$SCRIPT_DIR/frontend/package.json"
PKG_STAMP="$SCRIPT_DIR/frontend/node_modules/.pkg_hash"
CURRENT_PKG_HASH="$(shasum -a 256 "$PKG_FILE" | awk '{print $1}')"
SAVED_PKG_HASH=""
if [ -f "$PKG_STAMP" ]; then
  SAVED_PKG_HASH="$(cat "$PKG_STAMP")"
fi

if [ ! -d "$SCRIPT_DIR/frontend/node_modules" ] || [ "$CURRENT_PKG_HASH" != "$SAVED_PKG_HASH" ]; then
  echo "[3/4] 正在安裝／更新前端套件（frontend/node_modules）..."
  if ! (cd "$SCRIPT_DIR/frontend" && npm install); then
    echo "[錯誤] 前端套件安裝失敗，請檢查網路連線後再試一次。"
    pause_on_error
    exit 1
  fi
  echo "$CURRENT_PKG_HASH" > "$PKG_STAMP"
else
  echo "[3/4] 前端套件已就緒，略過重複安裝。"
fi

# 5. 同時啟動 FastAPI 後端（:8000）與 Vite 前端（:5173）
echo "[4/4] 正在啟動本機後端（:8000）與前端看盤介面（:5173）..."

(
  cd "$SCRIPT_DIR/backend" || exit 1
  exec "$VENV_DIR/bin/uvicorn" app.main:app --host 127.0.0.1 --port 8000
) >"$LOG_DIR/backend.log" 2>&1 &
BACKEND_PID=$!

(
  cd "$SCRIPT_DIR/frontend" || exit 1
  exec npm run dev -- --host 127.0.0.1 --port 5173
) >"$LOG_DIR/frontend.log" 2>&1 &
FRONTEND_PID=$!

# 等待前後端就緒（最多約 35 秒）
BACKEND_READY=0
FRONTEND_READY=0
for _ in $(seq 1 35); do
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    echo ""
    echo "[錯誤] 後端服務意外中止，最近錯誤紀錄如下："
    tail -n 25 "$LOG_DIR/backend.log" 2>/dev/null || true
    pause_on_error
    exit 1
  fi
  if ! kill -0 "$FRONTEND_PID" 2>/dev/null; then
    echo ""
    echo "[錯誤] 前端服務意外中止，最近錯誤紀錄如下："
    tail -n 25 "$LOG_DIR/frontend.log" 2>/dev/null || true
    pause_on_error
    exit 1
  fi

  if [ "$BACKEND_READY" -eq 0 ] && curl -sf "http://127.0.0.1:8000/api/health" >/dev/null 2>&1; then
    BACKEND_READY=1
  fi
  if [ "$FRONTEND_READY" -eq 0 ] && curl -sf "http://127.0.0.1:5173" >/dev/null 2>&1; then
    FRONTEND_READY=1
  fi

  if [ "$BACKEND_READY" -eq 1 ] && [ "$FRONTEND_READY" -eq 1 ]; then
    break
  fi
  sleep 1
done

echo ""
echo "=========================================================="
echo "  StockPulse TW-US 已成功啟動！"
echo "  看盤網址：http://localhost:5173"
echo "  後端位址：http://127.0.0.1:8000"
echo "  執行日誌：data/logs/backend.log 與 data/logs/frontend.log"
echo ""
echo "  ※ 保持此視窗開啟即可持續使用；"
echo "  ※ 按下 Ctrl + C 或直接關閉此視窗即可安全停止所有服務。"
echo "=========================================================="

# 自動開啟預設瀏覽器
open "http://localhost:5173" >/dev/null 2>&1 || true

# 持續等待子程序，直到使用者關閉視窗或按下 Ctrl + C
wait "$BACKEND_PID" "$FRONTEND_PID"
