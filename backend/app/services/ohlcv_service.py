from __future__ import annotations

import json
import logging
import math
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

try:
    import httpx
except ImportError:  # pragma: no cover
    httpx = None  # type: ignore[assignment]

try:
    import yfinance as yf
except ImportError:  # pragma: no cover
    yf = None  # type: ignore[assignment]

from app.config import FINMIND_TOKEN, TTL_OHLCV_CLOSED, TTL_OHLCV_OPEN
from app.db.cache_db import get_cache, set_cache
from app.models.schemas import MarketType, OHLCVBar, OHLCVResponse, TimeframeType
from app.services.market_hours import detect_market, is_market_open, strip_tw_suffix
from app.services.symbol_search import lookup_symbol_info, resolve_symbol

logger = logging.getLogger(__name__)

FINMIND_API_URL = "https://api.finmindtrade.com/api/v4/data"

_PERIOD_DAYS: Dict[str, int] = {
    "1mo": 35,
    "3mo": 95,
    "6mo": 185,
    "1y": 370,
    "2y": 740,
    "3y": 1105,
    "5y": 1840,
    "10y": 3660,
    "max": 7300,
}


def _effective_period(timeframe: TimeframeType, requested_period: str) -> str:
    """依週期調整抓取區間，確保週線與月線有足夠根數計算長天期均線。"""
    period = (requested_period or "2y").strip().lower()
    if period not in _PERIOD_DAYS:
        period = "2y"
    if timeframe == "1wk" and _PERIOD_DAYS[period] < _PERIOD_DAYS["5y"]:
        return "5y"
    if timeframe == "1mo" and _PERIOD_DAYS[period] < _PERIOD_DAYS["10y"]:
        return "10y"
    return period


def _period_start_date(period: str) -> str:
    days = _PERIOD_DAYS.get(period, 740)
    start_dt = date.today() - timedelta(days=days)
    return start_dt.strftime("%Y-%m-%d")


def _safe_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    try:
        fval = float(val)
        return fval if math.isfinite(fval) else None
    except (TypeError, ValueError):
        return None


def sanitize_ohlcv_bars(bars: List[OHLCVBar]) -> List[OHLCVBar]:
    """
    清洗並驗證 K 線資料：
    - 過濾無效或非正數價格
    - 修正 high / low 邊界確保包覆 open / close
    - 依日期（YYYY-MM-DD）嚴格遞增排序且去重（Lightweight Charts 必要條件）
    """
    dedup: Dict[str, OHLCVBar] = {}
    for bar in bars:
        t = (bar.time or "").strip()[:10]
        if len(t) != 10:
            continue
        o = _safe_float(bar.open)
        h = _safe_float(bar.high)
        l = _safe_float(bar.low)
        c = _safe_float(bar.close)
        v = _safe_float(bar.volume)
        if o is None or h is None or l is None or c is None:
            continue
        if o <= 0 or h <= 0 or l <= 0 or c <= 0:
            continue
        fixed_high = max(h, o, c)
        fixed_low = min(l, o, c)
        fixed_vol = max(0.0, v if v is not None else 0.0)
        dedup[t] = OHLCVBar(
            time=t,
            open=round(o, 4),
            high=round(fixed_high, 4),
            low=round(fixed_low, 4),
            close=round(c, 4),
            volume=round(fixed_vol, 2),
        )

    return [dedup[k] for k in sorted(dedup.keys())]


def resample_ohlcv_bars(daily_bars: List[OHLCVBar], timeframe: TimeframeType) -> List[OHLCVBar]:
    """
    由日線精準重採樣為日線（1d）／週線（1wk）／月線（1mo）。

    - `1d`：清洗後直接回傳。
    - `1wk`：依 ISO 週 `(iso_year, iso_week)` 彙整，時間標記採用該週最後一個交易日。
    - `1mo`：依自然月 `(year, month)` 彙整，時間標記採用該月最後一個交易日。
    """
    cleaned = sanitize_ohlcv_bars(daily_bars)
    if timeframe == "1d" or not cleaned:
        return cleaned

    buckets: Dict[Tuple[int, int], List[OHLCVBar]] = {}
    bucket_order: List[Tuple[int, int]] = []

    for bar in cleaned:
        try:
            dt = datetime.strptime(bar.time, "%Y-%m-%d").date()
        except ValueError:
            continue

        if timeframe == "1wk":
            iso = dt.isocalendar()
            key = (int(iso[0]), int(iso[1]))
        else:  # 1mo
            key = (dt.year, dt.month)

        if key not in buckets:
            buckets[key] = []
            bucket_order.append(key)
        buckets[key].append(bar)

    resampled: List[OHLCVBar] = []
    for key in bucket_order:
        group = buckets[key]
        resampled.append(
            OHLCVBar(
                time=group[-1].time,
                open=group[0].open,
                high=round(max(b.high for b in group), 4),
                low=round(min(b.low for b in group), 4),
                close=group[-1].close,
                volume=round(sum(b.volume for b in group), 2),
            )
        )

    return sanitize_ohlcv_bars(resampled)


def _fetch_finmind_daily(symbol: str, start_date: str) -> List[OHLCVBar]:
    """從 FinMind 公開資料介面抓取台股歷史日線（有設定 FINMIND_TOKEN 時自動帶入）。"""
    stock_id = strip_tw_suffix(symbol)
    params: Dict[str, str] = {
        "dataset": "TaiwanStockPrice",
        "data_id": stock_id,
        "start_date": start_date,
    }
    if FINMIND_TOKEN:
        params["token"] = FINMIND_TOKEN

    headers = {
        "User-Agent": "StockPulse-TW-US/1.0",
        "Accept": "application/json",
    }

    payload: Any = None
    try:
        if httpx is not None:
            with httpx.Client(timeout=7.0, headers=headers, follow_redirects=True) as client:
                resp = client.get(FINMIND_API_URL, params=params)
                resp.raise_for_status()
                payload = resp.json()
        else:
            full_url = f"{FINMIND_API_URL}?{urllib.parse.urlencode(params)}"
            req = urllib.request.Request(full_url, headers=headers)
            with urllib.request.urlopen(req, timeout=7.0) as resp:
                payload = json.loads(resp.read().decode("utf-8", errors="replace"))
    except Exception as exc:
        logger.debug("FinMind 抓取 %s 日線失敗（將改用 yfinance）：%s", symbol, exc)
        return []

    if not isinstance(payload, dict) or payload.get("status") != 200:
        return []

    rows = payload.get("data")
    if not isinstance(rows, list) or not rows:
        return []

    bars: List[OHLCVBar] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        t = str(row.get("date") or "").strip()[:10]
        o = _safe_float(row.get("open"))
        h = _safe_float(row.get("max"))
        l = _safe_float(row.get("min"))
        c = _safe_float(row.get("close"))
        v = _safe_float(row.get("Trading_Volume")) or 0.0
        if not t or o is None or h is None or l is None or c is None:
            continue
        bars.append(OHLCVBar(time=t, open=o, high=h, low=l, close=c, volume=v))

    return sanitize_ohlcv_bars(bars)


def _fetch_yfinance_daily(symbol: str, period: str) -> List[OHLCVBar]:
    """從 yfinance 抓取台美股歷史日線。"""
    if yf is None:
        return []

    try:
        ticker = yf.Ticker(symbol)
        df = ticker.history(period=period, interval="1d", auto_adjust=False)
    except Exception as exc:
        logger.warning("yfinance 抓取 %s 歷史 K 線失敗：%s", symbol, exc)
        return []

    if df is None or getattr(df, "empty", True):
        return []

    bars: List[OHLCVBar] = []
    for idx, row in df.iterrows():
        try:
            date_str = idx.strftime("%Y-%m-%d")
        except AttributeError:
            date_str = str(idx)[:10]

        o = _safe_float(row.get("Open"))
        h = _safe_float(row.get("High"))
        l = _safe_float(row.get("Low"))
        c = _safe_float(row.get("Close"))
        v = _safe_float(row.get("Volume")) or 0.0
        if o is None or h is None or l is None or c is None:
            continue
        bars.append(OHLCVBar(time=date_str, open=o, high=h, low=l, close=c, volume=v))

    return sanitize_ohlcv_bars(bars)


def _fetch_daily_bars_with_fallback(
    symbol: str,
    market: MarketType,
    period: str,
) -> Tuple[List[OHLCVBar], str]:
    """依市場別自動選擇資料來源並執行互補降級。"""
    if market == "TW":
        start_date = _period_start_date(period)
        # 優先嘗試 FinMind（台股還原/原始成交量精確且不區分 .TW/.TWO）
        fm_bars = _fetch_finmind_daily(symbol, start_date)
        if fm_bars:
            return fm_bars, "finmind"

        # 降級至 yfinance（若 .TW 抓不到也嘗試 .TWO 互補）
        yf_bars = _fetch_yfinance_daily(symbol, period)
        if yf_bars:
            return yf_bars, "yfinance"

        alt_symbol = (
            f"{strip_tw_suffix(symbol)}.TW"
            if symbol.endswith(".TWO")
            else f"{strip_tw_suffix(symbol)}.TWO"
        )
        alt_bars = _fetch_yfinance_daily(alt_symbol, period)
        if alt_bars:
            return alt_bars, "yfinance"
        return [], "unavailable"

    # 美股使用 yfinance
    yf_bars = _fetch_yfinance_daily(symbol, period)
    if yf_bars:
        return yf_bars, "yfinance"
    return [], "unavailable"


def get_ohlcv(
    symbol: str,
    timeframe: TimeframeType = "1d",
    period: str = "2y",
    force_refresh: bool = False,
) -> OHLCVResponse:
    """
    取得指定股票的日／週／月歷史 K 線資料。

    具備 SQLite 快取（盤中 5 分鐘、休市 12 小時）與過期快取降級（`stale=True`）。
    """
    normalized = resolve_symbol(symbol, allow_remote=False)
    market = detect_market(normalized)
    name, _, _ = lookup_symbol_info(normalized, allow_remote=False)
    eff_period = _effective_period(timeframe, period)
    cache_key = f"ohlcv:{normalized}:{timeframe}:{eff_period}"

    # 1. 檢查有效快取
    if not force_refresh:
        cached, is_stale, cached_at = get_cache(cache_key, allow_stale=False)
        if isinstance(cached, dict) and not is_stale and cached.get("bars"):
            bars = [OHLCVBar(**b) for b in cached["bars"]]
            return OHLCVResponse(
                symbol=normalized,
                name=str(cached.get("name") or name),
                market=market,
                timeframe=timeframe,
                bars=bars,
                source=str(cached.get("source") or "cache"),
                stale=False,
                cached_at=cached_at,
            )

    # 2. 抓取日線並重採樣（同步複用日線快取避免重複向外部請求）
    daily_cache_key = f"ohlcv:{normalized}:1d:{eff_period}"
    daily_bars: List[OHLCVBar] = []
    source = "yfinance"

    if timeframe != "1d" and not force_refresh:
        cached_daily, is_daily_stale, _ = get_cache(daily_cache_key, allow_stale=False)
        if isinstance(cached_daily, dict) and not is_daily_stale and cached_daily.get("bars"):
            daily_bars = [OHLCVBar(**b) for b in cached_daily["bars"]]
            source = str(cached_daily.get("source") or "cache")

    if not daily_bars:
        daily_bars, source = _fetch_daily_bars_with_fallback(normalized, market, eff_period)
        if daily_bars:
            ttl = TTL_OHLCV_OPEN if is_market_open(market) else TTL_OHLCV_CLOSED
            set_cache(
                daily_cache_key,
                {
                    "name": name,
                    "source": source,
                    "bars": [b.model_dump() for b in daily_bars],
                },
                ttl,
            )

    if daily_bars:
        final_bars = resample_ohlcv_bars(daily_bars, timeframe)
        ttl = TTL_OHLCV_OPEN if is_market_open(market) else TTL_OHLCV_CLOSED
        cached_at = set_cache(
            cache_key,
            {
                "name": name,
                "source": source,
                "bars": [b.model_dump() for b in final_bars],
            },
            ttl,
        )
        return OHLCVResponse(
            symbol=normalized,
            name=name,
            market=market,
            timeframe=timeframe,
            bars=final_bars,
            source=source,
            stale=False,
            cached_at=cached_at,
        )

    # 3. 外部抓不到資料時，降級讀取過期快取（stale=True）
    stale_data, _, cached_at = get_cache(cache_key, allow_stale=True)
    if isinstance(stale_data, dict) and stale_data.get("bars"):
        bars = [OHLCVBar(**b) for b in stale_data["bars"]]
        return OHLCVResponse(
            symbol=normalized,
            name=str(stale_data.get("name") or name),
            market=market,
            timeframe=timeframe,
            bars=bars,
            source=str(stale_data.get("source") or "cache"),
            stale=True,
            cached_at=cached_at,
        )

    return OHLCVResponse(
        symbol=normalized,
        name=name,
        market=market,
        timeframe=timeframe,
        bars=[],
        source="unavailable",
        stale=True,
        cached_at=None,
    )
