from __future__ import annotations

import os
from pathlib import Path
from dotenv import load_dotenv

# 專案根目錄（stockpulse-tw-us）
PROJECT_ROOT = Path(__file__).resolve().parents[2]
load_dotenv(PROJECT_ROOT / ".env")

SECRETS_DIR = PROJECT_ROOT / ".secrets"
DATA_DIR = PROJECT_ROOT / "data"
LOCAL_STATE_DIR = DATA_DIR / "local_state"
DRAWINGS_DIR = LOCAL_STATE_DIR / "drawings"
CACHE_DB_PATH = DATA_DIR / "market_cache.sqlite"
CUSTOM_INDICATORS_DIR = PROJECT_ROOT / "backend" / "custom_indicators"

CREDENTIALS_FILE = SECRETS_DIR / "credentials.json"
TOKEN_FILE = SECRETS_DIR / "token.json"

# Google 雲端硬碟同步路徑設定
GDRIVE_ROOT_FOLDER = os.getenv("GDRIVE_ROOT_FOLDER", "投資")
GDRIVE_SUB_FOLDER = os.getenv("GDRIVE_SUB_FOLDER", "股票市場")
GDRIVE_DRAWINGS_SUBFOLDER = "drawings"
GDRIVE_SCOPES = ["https://www.googleapis.com/auth/drive"]

# 選填 FinMind Token
FINMIND_TOKEN = os.getenv("FINMIND_TOKEN", "").strip()

# SQLite 快取效期設定（單位：秒）
TTL_QUOTE_OPEN_TW = 25
TTL_QUOTE_OPEN_US = 45
TTL_QUOTE_CLOSED = 900          # 15 分鐘
TTL_OHLCV_OPEN = 300            # 5 分鐘
TTL_OHLCV_CLOSED = 43200        # 12 小時
TTL_FUNDAMENTALS = 86400        # 24 小時
TTL_NEWS = 900                  # 15 分鐘
TTL_SYMBOL_CATALOG = 604800     # 7 天

# 預設自選股名單（初次啟動時顯示）
DEFAULT_WATCHLIST_ITEMS = [
    {"symbol": "2330.TW", "name": "台積電", "market": "TW"},
    {"symbol": "2317.TW", "name": "鴻海", "market": "TW"},
    {"symbol": "2454.TW", "name": "聯發科", "market": "TW"},
    {"symbol": "NVDA", "name": "NVIDIA", "market": "US"},
    {"symbol": "PLTR", "name": "Palantir", "market": "US"},
    {"symbol": "AAPL", "name": "Apple", "market": "US"},
]


def ensure_directories() -> None:
    """確保專案執行所需的本機資料夾都已建立。"""
    for directory in (SECRETS_DIR, DATA_DIR, LOCAL_STATE_DIR, DRAWINGS_DIR, CUSTOM_INDICATORS_DIR):
        directory.mkdir(parents=True, exist_ok=True)
