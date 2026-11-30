from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from typing import AsyncIterator, Dict

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import ensure_directories
from app.db.cache_db import init_cache_db
from app.indicators.registry import discover_custom_indicators
from app.routers import indicators as indicators_router
from app.routers import market as market_router

logger = logging.getLogger(__name__)

APP_VERSION = "1.0.0"


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """應用程式啟動與關閉生命週期管理。"""
    ensure_directories()
    init_cache_db()
    custom_plugins = discover_custom_indicators(force_reload=True)
    logger.info("StockPulse TW-US 後端已啟動，共載入 %d 個自訂技術指標外掛。", len(custom_plugins))
    yield


app = FastAPI(
    title="StockPulse TW-US 後端引擎",
    description="台美股本機專業看盤、技術指標、成交量分佈與 Google 雲端硬碟多機同步 API",
    version=APP_VERSION,
    lifespan=lifespan,
)

# 允許本機 Vite 開發伺服器存取
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health", tags=["system"], summary="健康檢查")
def health_check() -> Dict[str, str]:
    """回傳後端運作狀態與版本號，供前端確認本機連線是否就緒。"""
    return {"status": "ok", "version": APP_VERSION}


# 掛載市場資料與技術指標路由
app.include_router(market_router.router)
app.include_router(indicators_router.router)

# 安全掛載本機狀態與 Google Drive 同步路由（由同步模組提供，尚未就緒時僅記錄警告）
try:
    from app.routers import state as state_router

    app.include_router(state_router.router)
except ImportError as exc:
    logger.warning("尚未載入本機狀態路由（app.routers.state），稍待同步模組完成後將自動生效：%s", exc)

try:
    from app.routers import sync as sync_router

    app.include_router(sync_router.router)
except ImportError as exc:
    logger.warning("尚未載入 Google Drive 同步路由（app.routers.sync），稍待同步模組完成後將自動生效：%s", exc)
