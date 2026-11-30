from __future__ import annotations

import json
import logging
import math
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

try:
    import httpx
except ImportError:  # pragma: no cover
    httpx = None  # type: ignore[assignment]

try:
    import yfinance as yf
except ImportError:  # pragma: no cover
    yf = None  # type: ignore[assignment]

from app.config import TTL_QUOTE_CLOSED, TTL_QUOTE_OPEN_TW, TTL_QUOTE_OPEN_US
from app.db.cache_db import get_cache, set_cache
from app.models.schemas import MarketType, QuoteItem, QuotesResponse
from app.services.market_hours import (
    detect_market,
    get_all_market_status,
    get_market_status_label,
    is_market_open,
    strip_tw_suffix,
)
from app.services.symbol_search import lookup_symbol_info, resolve_symbol

logger = logging.getLogger(__name__)

TWSE_MIS_URL = "https://mis.twse.com.tw/stock/api/getStockInfo.jsp"
TWSE_MIS_TIMEOUT_SEC = 5.0


def _parse_float(value: Any) -> Optional[float]:
    """安全轉換為有限浮點數，無法解析或為 NaN/Inf 時回傳 None。"""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        fval = float(value)
        return fval if math.isfinite(fval) else None
    text = str(value).strip().replace(",", "")
    if not text or text in {"-", "--", "N/A", "nan", "NaN", "None"}:
        return None
    # TWSE 買賣五檔常為 "1050.00_1045.00_..."，取第一檔
    if "_" in text:
        parts = [p for p in text.split("_") if p and p != "-"]
        if not parts:
            return None
        text = parts[0]
    try:
        fval = float(text)
        return fval if math.isfinite(fval) else None
    except ValueError:
        return None


def _compute_change(
    price: Optional[float],
    previous_close: Optional[float],
) -> tuple[Optional[float], Optional[float]]:
    if price is None or previous_close is None or previous_close <= 0:
        return None, None
    diff = round(price - previous_close, 4)
    pct = round((diff / previous_close) * 100.0, 2)
    return diff, pct


def _quote_cache_key(symbol: str) -> str:
    return f"quote:{symbol.upper()}"


def _quote_ttl(market: MarketType, market_open: bool) -> int:
    if not market_open:
        return TTL_QUOTE_CLOSED
    return TTL_QUOTE_OPEN_TW if market == "TW" else TTL_QUOTE_OPEN_US


def _build_twse_ex_ch(symbols: List[str]) -> str:
    """組合證交所／櫃買中心 MIS 批次查詢參數（自動區分 tse_ 與 otc_）。"""
    channels: List[str] = []
    for sym in symbols:
        code = strip_tw_suffix(sym)
        prefix = "otc" if sym.upper().endswith(".TWO") else "tse"
        channels.append(f"{prefix}_{code}.tw")
    return "|".join(channels)


def _fetch_twse_mis_batch(symbols: List[str]) -> Dict[str, Dict[str, Any]]:
    """
    批次呼叫證交所／櫃買中心公開即時介面（逾時 5 秒）。

    回傳字典 key 為標準化後的股票代碼（例如 `2330.TW`、`8299.TWO`）。
    若查詢逾時、HTTP 錯誤或無法解析，回傳空字典以便上層降級。
    """
    if not symbols:
        return {}

    ex_ch = _build_twse_ex_ch(symbols)
    params = {"ex_ch": ex_ch, "json": "1", "delay": "0"}
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        ),
        "Referer": "https://mis.twse.com.tw/stock/fibest.jsp",
        "Accept": "application/json, text/javascript, */*; q=0.01",
    }

    payload: Any = None
    try:
        if httpx is not None:
            with httpx.Client(timeout=TWSE_MIS_TIMEOUT_SEC, headers=headers, follow_redirects=True) as client:
                # 先取得證交所 MIS Session Cookie，避免直接呼叫回傳空白頁
                client.get("https://mis.twse.com.tw/stock/index.jsp")
                resp = client.get(TWSE_MIS_URL, params=params)
                resp.raise_for_status()
                payload = resp.json()
        else:
            full_url = f"{TWSE_MIS_URL}?{urllib.parse.urlencode(params)}"
            req = urllib.request.Request(full_url, headers=headers)
            with urllib.request.urlopen(req, timeout=TWSE_MIS_TIMEOUT_SEC) as resp:
                payload = json.loads(resp.read().decode("utf-8", errors="replace"))
    except Exception as exc:
        logger.warning("證交所／櫃買 MIS 即時報價呼叫失敗（將自動降級）：%s", exc)
        return {}

    msg_array = payload.get("msgArray") if isinstance(payload, dict) else None
    if not isinstance(msg_array, list):
        return {}

    # 建立 (純代碼 -> 標準化完整代碼) 對照表，保留原要求清單的 .TW/.TWO
    requested_by_code = {strip_tw_suffix(s): s for s in symbols}
    results: Dict[str, Dict[str, Any]] = {}

    for row in msg_array:
        if not isinstance(row, dict):
            continue
        code = str(row.get("c") or "").strip().upper()
        if not code:
            continue
        ex = str(row.get("ex") or "").strip().lower()
        if code in requested_by_code:
            norm_symbol = requested_by_code[code]
        else:
            norm_symbol = f"{code}.TWO" if ex == "otc" else f"{code}.TW"

        # 優先取即時成交價 z；若盤中試撮或尚未成交，可試取買賣一檔；全無有效價時留待 yfinance 降級
        price = _parse_float(row.get("z"))
        if price is None or price <= 0:
            price = _parse_float(row.get("b")) or _parse_float(row.get("a"))
        previous_close = _parse_float(row.get("y"))

        if price is None or price <= 0:
            continue

        # TWSE MIS 的 v 單位為「張」（1 張 = 1000 股），換算成股數以與美股及歷史 K 線一致
        vol_lots = _parse_float(row.get("v"))
        volume = round(vol_lots * 1000.0, 2) if vol_lots is not None else None

        name = str(row.get("n") or "").strip()
        if not name:
            name, _, _ = lookup_symbol_info(norm_symbol, allow_remote=False)

        change, change_pct = _compute_change(price, previous_close)
        results[norm_symbol] = {
            "symbol": norm_symbol,
            "name": name,
            "market": "TW",
            "price": round(price, 4),
            "previous_close": round(previous_close, 4) if previous_close is not None else None,
            "change": change,
            "change_percent": change_pct,
            "volume": volume,
            "currency": "TWD",
            "source": "twse_mis",
        }

    return results


def _extract_series_df(df: Any, symbol: str, multi: bool) -> Any:
    """從 yfinance.download 的結果取出單一股票的 DataFrame。"""
    if df is None or getattr(df, "empty", True):
        return None
    if multi:
        try:
            if hasattr(df.columns, "levels") and symbol in df.columns.get_level_values(0):
                sub = df[symbol]
                return sub if not sub.empty else None
        except Exception:
            return None
        return None
    return df


def _fetch_yfinance_quotes_batch(symbols: List[str]) -> Dict[str, Dict[str, Any]]:
    """
    透過 yfinance 批次抓取台美股報價（用於美股主來源與台股降級來源）。

    回傳字典 key 為標準化後的股票代碼。失敗時回傳已成功的部分或空字典。
    """
    if not symbols or yf is None:
        return {}

    results: Dict[str, Dict[str, Any]] = {}
    unique_syms = list(dict.fromkeys(symbols))

    # 1. 先嘗試單次批次下載最近 5 個交易日日線（速度快且可一次抓多檔）
    try:
        download_df = yf.download(
            tickers=unique_syms if len(unique_syms) > 1 else unique_syms[0],
            period="5d",
            interval="1d",
            group_by="ticker",
            auto_adjust=False,
            progress=False,
            threads=True,
        )
        is_multi = len(unique_syms) > 1
        for sym in unique_syms:
            sub = _extract_series_df(download_df, sym, is_multi)
            if sub is None or "Close" not in sub:
                continue
            closes = sub["Close"].dropna()
            if closes.empty:
                continue
            last_price = _parse_float(closes.iloc[-1])
            prev_close = _parse_float(closes.iloc[-2]) if len(closes) >= 2 else None
            volume = None
            if "Volume" in sub:
                vols = sub["Volume"].dropna()
                if not vols.empty:
                    volume = _parse_float(vols.iloc[-1])

            if last_price is None:
                continue

            market = detect_market(sym)
            name, _, _ = lookup_symbol_info(sym, allow_remote=False)
            change, change_pct = _compute_change(last_price, prev_close)
            results[sym] = {
                "symbol": sym,
                "name": name,
                "market": market,
                "price": round(last_price, 4),
                "previous_close": round(prev_close, 4) if prev_close is not None else None,
                "change": change,
                "change_percent": change_pct,
                "volume": volume,
                "currency": "TWD" if market == "TW" else "USD",
                "source": "yfinance",
            }
    except Exception as exc:
        logger.warning("yfinance 批次下載報價失敗，將嘗試逐檔 fast_info 補抓：%s", exc)

    # 2. 對未抓到或缺少即時價格的標的，使用 Ticker.fast_info 補齊（亦能取得盤中最新價）
    for sym in unique_syms:
        if sym in results and results[sym].get("price") is not None and results[sym].get("previous_close") is not None:
            # 盤中時可嘗試以 fast_info 取得更即時的價位，失敗則保留日線收盤價
            market = detect_market(sym)
            if not is_market_open(market):
                continue
        try:
            ticker = yf.Ticker(sym)
            fast = getattr(ticker, "fast_info", None)
            if fast is None:
                continue
            last_price = _parse_float(fast.get("lastPrice") if hasattr(fast, "get") else getattr(fast, "last_price", None))
            prev_close = _parse_float(
                fast.get("previousClose") if hasattr(fast, "get") else getattr(fast, "previous_close", None)
            )
            volume = _parse_float(fast.get("lastVolume") if hasattr(fast, "get") else getattr(fast, "last_volume", None))
            currency = (
                fast.get("currency") if hasattr(fast, "get") else getattr(fast, "currency", None)
            )
            if last_price is None:
                continue
            market = detect_market(sym)
            name, _, _ = lookup_symbol_info(sym, allow_remote=False)
            if prev_close is None and sym in results:
                prev_close = results[sym].get("previous_close")
            change, change_pct = _compute_change(last_price, prev_close)
            results[sym] = {
                "symbol": sym,
                "name": name,
                "market": market,
                "price": round(last_price, 4),
                "previous_close": round(prev_close, 4) if prev_close is not None else None,
                "change": change,
                "change_percent": change_pct,
                "volume": volume if volume is not None else results.get(sym, {}).get("volume"),
                "currency": str(currency or ("TWD" if market == "TW" else "USD")),
                "source": "yfinance",
            }
        except Exception as exc:
            logger.debug("yfinance fast_info 取得 %s 失敗：%s", sym, exc)

    return results


def _build_quote_item(
    raw: Dict[str, Any],
    *,
    market_open: bool,
    status_label: str,
    stale: bool,
    cached_at: Optional[str],
    updated_at: str,
) -> QuoteItem:
    return QuoteItem(
        symbol=str(raw["symbol"]),
        name=str(raw.get("name") or raw["symbol"]),
        market=raw["market"],
        price=raw.get("price"),
        previous_close=raw.get("previous_close"),
        change=raw.get("change"),
        change_percent=raw.get("change_percent"),
        volume=raw.get("volume"),
        currency=str(raw.get("currency") or ("TWD" if raw["market"] == "TW" else "USD")),
        market_open=market_open,
        market_status_label=status_label,
        source=str(raw.get("source") or "cache"),
        stale=stale,
        cached_at=cached_at,
        updated_at=updated_at,
    )


def get_quotes(
    symbols: List[str],
    now: Optional[datetime] = None,
    force_refresh: bool = False,
) -> QuotesResponse:
    """
    批次取得台美股即時／最新報價。

    降級保護順序：
    1. 未過期 SQLite 快取（除非 `force_refresh=True`）
    2. 台股：優先證交所／櫃買公開即時接口（TWSE MIS，5 秒逾時），失敗或休市時降級 `yfinance`
    3. 美股：`yfinance` 批次抓取
    4. 所有外部來源皆失敗時，回傳 SQLite 過期舊快取（`stale=True`），絕不造成整個頁面崩潰
    """
    status = get_all_market_status(now)
    tw_open = bool(status["tw_market_open"])
    us_open = bool(status["us_market_open"])
    server_time = str(status["server_time"])

    # 正規化並保留輸入順序（去重）
    normalized_symbols: List[str] = []
    seen: set[str] = set()
    for raw_sym in symbols:
        norm = resolve_symbol(raw_sym, allow_remote=False)
        if norm and norm not in seen:
            seen.add(norm)
            normalized_symbols.append(norm)

    if not normalized_symbols:
        return QuotesResponse(
            quotes=[],
            tw_market_open=tw_open,
            us_market_open=us_open,
            any_market_open=bool(status["any_market_open"]),
            server_time=server_time,
        )

    resolved_items: Dict[str, QuoteItem] = {}
    pending_tw: List[str] = []
    pending_us: List[str] = []

    # 1. 先檢查有效 SQLite 快取
    for sym in normalized_symbols:
        market = detect_market(sym)
        m_open = tw_open if market == "TW" else us_open
        label = get_market_status_label(market, now)

        if not force_refresh:
            cached, is_stale, cached_at = get_cache(_quote_cache_key(sym), allow_stale=False)
            if isinstance(cached, dict) and not is_stale and cached.get("price") is not None:
                resolved_items[sym] = _build_quote_item(
                    cached,
                    market_open=m_open,
                    status_label=label,
                    stale=False,
                    cached_at=cached_at,
                    updated_at=cached_at or server_time,
                )
                continue

        if market == "TW":
            pending_tw.append(sym)
        else:
            pending_us.append(sym)

    # 2. 台股優先呼叫 TWSE / TPEx MIS（僅在盤中優先或先試打，休市若無有效價自動降級 yfinance）
    tw_need_fallback: List[str] = []
    if pending_tw:
        if tw_open:
            mis_data = _fetch_twse_mis_batch(pending_tw)
            for sym in pending_tw:
                if sym in mis_data:
                    entry = mis_data[sym]
                    cached_at = set_cache(_quote_cache_key(sym), entry, _quote_ttl("TW", True))
                    resolved_items[sym] = _build_quote_item(
                        entry,
                        market_open=True,
                        status_label=get_market_status_label("TW", now),
                        stale=False,
                        cached_at=cached_at,
                        updated_at=cached_at,
                    )
                else:
                    tw_need_fallback.append(sym)
        else:
            # 休市時直接進入 yfinance（避免 MIS 回傳 "-" 浪費一次往返）
            tw_need_fallback.extend(pending_tw)

    # 3. 美股與需要降級的台股批次透過 yfinance 抓取
    yf_targets = pending_us + tw_need_fallback
    if yf_targets:
        yf_data = _fetch_yfinance_quotes_batch(yf_targets)
        for sym in yf_targets:
            if sym in yf_data:
                entry = yf_data[sym]
                market = entry["market"]
                m_open = tw_open if market == "TW" else us_open
                cached_at = set_cache(_quote_cache_key(sym), entry, _quote_ttl(market, m_open))
                resolved_items[sym] = _build_quote_item(
                    entry,
                    market_open=m_open,
                    status_label=get_market_status_label(market, now),
                    stale=False,
                    cached_at=cached_at,
                    updated_at=cached_at,
                )

    # 4. 針對依然抓取失敗的股票，降級讀取 SQLite 過期快取（stale=True）；再無則回傳空價位物件
    final_quotes: List[QuoteItem] = []
    for sym in normalized_symbols:
        if sym in resolved_items:
            final_quotes.append(resolved_items[sym])
            continue

        market = detect_market(sym)
        m_open = tw_open if market == "TW" else us_open
        label = get_market_status_label(market, now)

        stale_payload, _, cached_at = get_cache(_quote_cache_key(sym), allow_stale=True)
        if isinstance(stale_payload, dict):
            final_quotes.append(
                _build_quote_item(
                    stale_payload,
                    market_open=m_open,
                    status_label=label,
                    stale=True,
                    cached_at=cached_at,
                    updated_at=cached_at or server_time,
                )
            )
        else:
            name, _, _ = lookup_symbol_info(sym, allow_remote=False)
            final_quotes.append(
                QuoteItem(
                    symbol=sym,
                    name=name,
                    market=market,
                    price=None,
                    previous_close=None,
                    change=None,
                    change_percent=None,
                    volume=None,
                    currency="TWD" if market == "TW" else "USD",
                    market_open=m_open,
                    market_status_label=label,
                    source="unavailable",
                    stale=True,
                    cached_at=None,
                    updated_at=server_time,
                )
            )

    return QuotesResponse(
        quotes=final_quotes,
        tw_market_open=tw_open,
        us_market_open=us_open,
        any_market_open=bool(status["any_market_open"]),
        server_time=server_time,
    )
