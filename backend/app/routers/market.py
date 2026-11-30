from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from app.models.schemas import (
    FundamentalData,
    NewsResponse,
    OHLCVResponse,
    QuotesResponse,
    SearchResponse,
    TimeframeType,
)
from app.services.fundamental_service import get_fundamentals
from app.services.news_service import get_news
from app.services.ohlcv_service import get_ohlcv
from app.services.quote_service import get_quotes
from app.services.symbol_search import search_symbols

router = APIRouter(prefix="/api", tags=["market"])


@router.get("/search", response_model=SearchResponse, summary="台美股股票搜尋自動補完")
def api_search_symbols(
    q: str = Query(default="", description="股票代碼或中英文名稱關鍵字"),
    limit: int = Query(default=15, ge=1, le=50, description="最多回傳筆數"),
) -> SearchResponse:
    """依輸入關鍵字搜尋台股（上市／上櫃自動判定）與美股代碼。"""
    results = search_symbols(query=q, limit=limit)
    return SearchResponse(results=results)


@router.get("/quotes", response_model=QuotesResponse, summary="批次查詢台美股最新報價")
def api_get_quotes(
    symbols: str = Query(default="", description="以逗號分隔的股票代碼清單，例如 2330.TW,8299.TWO,NVDA"),
    force_refresh: bool = Query(default=False, description="是否忽略有效快取強制重新抓取"),
) -> QuotesResponse:
    """批次取得台美股報價與即時開休市狀態，具備自動降級與 SQLite 離線快取保護。"""
    symbol_list = [s.strip() for s in symbols.split(",") if s.strip()]
    return get_quotes(symbol_list, force_refresh=force_refresh)


@router.get("/ohlcv/{symbol}", response_model=OHLCVResponse, summary="查詢歷史 K 線（日／週／月）")
def api_get_ohlcv(
    symbol: str,
    timeframe: TimeframeType = Query(default="1d", description="K 線週期：1d（日）、1wk（週）、1mo（月）"),
    period: str = Query(default="2y", description="抓取時間範圍，例如 6mo、1y、2y、5y、max"),
    force_refresh: bool = Query(default=False, description="是否忽略快取強制重新抓取"),
) -> OHLCVResponse:
    """取得指定個股歷史 K 線資料，確保日期嚴格遞增且不重複。"""
    cleaned = symbol.strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="請提供有效的股票代碼。")
    return get_ohlcv(cleaned, timeframe=timeframe, period=period, force_refresh=force_refresh)


@router.get("/fundamentals/{symbol}", response_model=FundamentalData, summary="查詢個股核心基本面")
def api_get_fundamentals(
    symbol: str,
    force_refresh: bool = Query(default=False, description="是否忽略快取強制重新抓取"),
) -> FundamentalData:
    """取得 PE、Forward PE、EPS、總市值、營收年增率、殖利率、52 週高低點與產業別。"""
    cleaned = symbol.strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="請提供有效的股票代碼。")
    return get_fundamentals(cleaned, force_refresh=force_refresh)


@router.get("/news/{symbol}", response_model=NewsResponse, summary="查詢個股最新財經新聞")
def api_get_news(
    symbol: str,
    limit: int = Query(default=10, ge=1, le=20, description="最多回傳新聞則數"),
    force_refresh: bool = Query(default=False, description="是否忽略快取強制重新抓取"),
) -> NewsResponse:
    """聚合 Google News 繁體中文 RSS 與 Yahoo Finance 財經新聞摘要。"""
    cleaned = symbol.strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="請提供有效的股票代碼。")
    return get_news(cleaned, limit=limit, force_refresh=force_refresh)
