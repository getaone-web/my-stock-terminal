from __future__ import annotations

import json
import logging
import math
import urllib.parse
import urllib.request
from datetime import date, timedelta
from typing import Any, Dict, Optional

try:
    import httpx
except ImportError:  # pragma: no cover
    httpx = None  # type: ignore[assignment]

try:
    import yfinance as yf
except ImportError:  # pragma: no cover
    yf = None  # type: ignore[assignment]

from app.config import FINMIND_TOKEN, TTL_FUNDAMENTALS
from app.db.cache_db import get_cache, set_cache
from app.models.schemas import FundamentalData
from app.services.market_hours import detect_market, strip_tw_suffix
from app.services.symbol_search import lookup_symbol_info, resolve_symbol

logger = logging.getLogger(__name__)

FINMIND_API_URL = "https://api.finmindtrade.com/api/v4/data"


def _clean_float(value: Any) -> Optional[float]:
    if value is None:
        return None
    try:
        fval = float(value)
        return fval if math.isfinite(fval) else None
    except (TypeError, ValueError):
        return None


def _normalize_dividend_yield(info: Dict[str, Any]) -> Optional[float]:
    """
    正規化殖利率為小數比例（例如 0.025 代表 2.5%）。

    `yfinance` 不同版本的 `dividendYield` 有時回傳百分數（如 2.5），
    優先採用 `trailingAnnualDividendYield`（標準小數），再防禦性換算。
    """
    trailing = _clean_float(info.get("trailingAnnualDividendYield"))
    if trailing is not None and 0 <= trailing <= 0.5:
        return round(trailing, 6)

    raw_yield = _clean_float(info.get("dividendYield"))
    if raw_yield is None or raw_yield < 0:
        return trailing
    if raw_yield > 0.5:
        # 數值大於 0.5（50%）代表來源為百分比值（如 2.5 = 2.5%）
        return round(raw_yield / 100.0, 6)
    return round(raw_yield, 6)


def _fetch_finmind_revenue_yoy(symbol: str) -> Optional[float]:
    """
    從 FinMind 抓取台股近 16 個月月營收並計算最新月份營收年增率（YoY，小數比例）。

    抓不到或無同期對比資料時優雅回傳 None。
    """
    stock_id = strip_tw_suffix(symbol)
    start_date = (date.today() - timedelta(days=520)).strftime("%Y-%m-%d")
    params: Dict[str, str] = {
        "dataset": "TaiwanStockMonthRevenue",
        "data_id": stock_id,
        "start_date": start_date,
    }
    if FINMIND_TOKEN:
        params["token"] = FINMIND_TOKEN

    headers = {"User-Agent": "StockPulse-TW-US/1.0", "Accept": "application/json"}
    payload: Any = None
    try:
        if httpx is not None:
            with httpx.Client(timeout=6.0, headers=headers, follow_redirects=True) as client:
                resp = client.get(FINMIND_API_URL, params=params)
                resp.raise_for_status()
                payload = resp.json()
        else:
            full_url = f"{FINMIND_API_URL}?{urllib.parse.urlencode(params)}"
            req = urllib.request.Request(full_url, headers=headers)
            with urllib.request.urlopen(req, timeout=6.0) as resp:
                payload = json.loads(resp.read().decode("utf-8", errors="replace"))
    except Exception as exc:
        logger.debug("FinMind 抓取 %s 月營收失敗：%s", symbol, exc)
        return None

    if not isinstance(payload, dict) or payload.get("status") != 200:
        return None

    rows = payload.get("data")
    if not isinstance(rows, list) or not rows:
        return None

    # 建立 (revenue_year, revenue_month) -> revenue 對照表
    by_ym: Dict[tuple[int, int], float] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        yr = row.get("revenue_year")
        mo = row.get("revenue_month")
        rev = _clean_float(row.get("revenue"))
        if yr is None or mo is None or rev is None or rev <= 0:
            continue
        try:
            by_ym[(int(yr), int(mo))] = rev
        except (TypeError, ValueError):
            continue

    if not by_ym:
        return None

    latest_yr, latest_mo = max(by_ym.keys())
    prev_key = (latest_yr - 1, latest_mo)
    if prev_key not in by_ym or by_ym[prev_key] <= 0:
        return None

    yoy = (by_ym[(latest_yr, latest_mo)] - by_ym[prev_key]) / by_ym[prev_key]
    return round(yoy, 4) if math.isfinite(yoy) else None


def _fetch_yfinance_fundamentals(symbol: str) -> Optional[Dict[str, Any]]:
    """透過 yfinance 取得公司核心財務與估值欄位。"""
    if yf is None:
        return None

    try:
        ticker = yf.Ticker(symbol)
        info = ticker.info or {}
    except Exception as exc:
        logger.warning("yfinance 抓取 %s 基本面失敗：%s", symbol, exc)
        return None

    if not isinstance(info, dict) or not info:
        return None

    pe_ratio = _clean_float(info.get("trailingPE"))
    forward_pe = _clean_float(info.get("forwardPE"))
    eps = _clean_float(info.get("trailingEps"))
    market_cap = _clean_float(info.get("marketCap"))
    revenue_growth = _clean_float(info.get("revenueGrowth"))
    dividend_yield = _normalize_dividend_yield(info)
    high_52w = _clean_float(info.get("fiftyTwoWeekHigh"))
    low_52w = _clean_float(info.get("fiftyTwoWeekLow"))

    sector = info.get("sector")
    industry = info.get("industry")
    currency = info.get("currency")
    short_name = info.get("shortName") or info.get("longName")

    # 確認至少有一個有效數值或資訊，避免寫入空字典
    has_any = any(
        v is not None
        for v in (pe_ratio, forward_pe, eps, market_cap, revenue_growth, high_52w, low_52w, sector)
    )
    if not has_any:
        return None

    return {
        "short_name": str(short_name).strip() if short_name else None,
        "currency": str(currency).strip() if currency else None,
        "pe_ratio": round(pe_ratio, 2) if pe_ratio is not None else None,
        "forward_pe": round(forward_pe, 2) if forward_pe is not None else None,
        "eps": round(eps, 2) if eps is not None else None,
        "market_cap": market_cap,
        "revenue_growth": round(revenue_growth, 4) if revenue_growth is not None else None,
        "dividend_yield": dividend_yield,
        "fifty_two_week_high": round(high_52w, 4) if high_52w is not None else None,
        "fifty_two_week_low": round(low_52w, 4) if low_52w is not None else None,
        "sector": str(sector).strip() if sector else None,
        "industry": str(industry).strip() if industry else None,
    }


def get_fundamentals(symbol: str, force_refresh: bool = False) -> FundamentalData:
    """
    取得個股核心基本面資料（PE、Forward PE、EPS、總市值、營收年增率、殖利率、52 週高低點、產業別）。

    - 台股會整合 `yfinance` 與 FinMind 月營收 YoY 補齊。
    - 結果以 SQLite 快取 24 小時，抓取失敗時自動回傳過期快取（`stale=True`）。
    """
    normalized = resolve_symbol(symbol, allow_remote=False)
    market = detect_market(normalized)
    local_name, _, _ = lookup_symbol_info(normalized, allow_remote=False)
    cache_key = f"fundamentals:{normalized}"

    if not force_refresh:
        cached, is_stale, cached_at = get_cache(cache_key, allow_stale=False)
        if isinstance(cached, dict) and not is_stale:
            return FundamentalData(**cached, stale=False, cached_at=cached_at)

    yf_data = _fetch_yfinance_fundamentals(normalized)
    finmind_yoy: Optional[float] = None
    if market == "TW":
        finmind_yoy = _fetch_finmind_revenue_yoy(normalized)

    if yf_data is not None or finmind_yoy is not None:
        base = yf_data or {}
        # 台股保留中文名稱；美股優先用 yfinance 完整英文名
        display_name = local_name
        if market == "US" and base.get("short_name") and local_name == normalized:
            display_name = str(base["short_name"])

        # 台股優先採用 FinMind 最新月營收 YoY（若無法取得則保留 yfinance 的季營收年增率）
        rev_growth = finmind_yoy if finmind_yoy is not None else base.get("revenue_growth")
        source = "yfinance+finmind" if (yf_data is not None and finmind_yoy is not None) else (
            "finmind" if yf_data is None else "yfinance"
        )

        payload_dict: Dict[str, Any] = {
            "symbol": normalized,
            "name": display_name,
            "market": market,
            "currency": base.get("currency") or ("TWD" if market == "TW" else "USD"),
            "pe_ratio": base.get("pe_ratio"),
            "forward_pe": base.get("forward_pe"),
            "eps": base.get("eps"),
            "market_cap": base.get("market_cap"),
            "revenue_growth": rev_growth,
            "dividend_yield": base.get("dividend_yield"),
            "fifty_two_week_high": base.get("fifty_two_week_high"),
            "fifty_two_week_low": base.get("fifty_two_week_low"),
            "sector": base.get("sector"),
            "industry": base.get("industry"),
            "source": source,
        }
        cached_at = set_cache(cache_key, payload_dict, TTL_FUNDAMENTALS)
        return FundamentalData(**payload_dict, stale=False, cached_at=cached_at)

    # 失敗時降級回傳過期快取
    stale_data, _, cached_at = get_cache(cache_key, allow_stale=True)
    if isinstance(stale_data, dict):
        return FundamentalData(**stale_data, stale=True, cached_at=cached_at)

    return FundamentalData(
        symbol=normalized,
        name=local_name,
        market=market,
        currency="TWD" if market == "TW" else "USD",
        source="unavailable",
        stale=True,
        cached_at=None,
    )
