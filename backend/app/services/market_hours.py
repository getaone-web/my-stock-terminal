from __future__ import annotations

import re
from datetime import datetime, time, timedelta, timezone, tzinfo
from typing import Dict, Optional

try:
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
except ImportError:  # pragma: no cover - 僅在舊版或精簡環境觸發
    ZoneInfo = None  # type: ignore[assignment]
    ZoneInfoNotFoundError = Exception  # type: ignore[assignment,misc]

from app.models.schemas import MarketType

# 台股與美股交易時段常數
TW_OPEN_TIME = time(9, 0)
TW_CLOSE_TIME = time(13, 35)
US_OPEN_TIME = time(9, 30)
US_CLOSE_TIME = time(16, 5)

# 台股代碼特徵：4~6 碼數字，或數字後接 1~2 碼英文字母（如 00631L、00632R、2881A）
_TW_CODE_PATTERN = re.compile(r"^\d{4,6}[A-Z]{0,2}$")


class _FallbackUSNewYorkTZ(tzinfo):
    """當系統缺少 tzdata 時的美東（America/New_York）夏令／冬令時區備援實作。"""

    @staticmethod
    def _nth_sunday(year: int, month: int, nth: int) -> datetime:
        first_day = datetime(year, month, 1)
        offset = (6 - first_day.weekday()) % 7
        return first_day + timedelta(days=offset + (nth - 1) * 7)

    def _is_dst(self, dt: Optional[datetime]) -> bool:
        if dt is None:
            return False
        naive = dt.replace(tzinfo=None)
        # 美國夏令時間：3 月第 2 個週日 02:00 開始，至 11 月第 1 個週日 02:00 結束
        dst_start = self._nth_sunday(naive.year, 3, 2) + timedelta(hours=2)
        dst_end = self._nth_sunday(naive.year, 11, 1) + timedelta(hours=2)
        return dst_start <= naive < dst_end

    def utcoffset(self, dt: Optional[datetime]) -> timedelta:
        return timedelta(hours=-4 if self._is_dst(dt) else -5)

    def dst(self, dt: Optional[datetime]) -> timedelta:
        return timedelta(hours=1 if self._is_dst(dt) else 0)

    def tzname(self, dt: Optional[datetime]) -> str:
        return "EDT" if self._is_dst(dt) else "EST"


def get_taipei_tz() -> tzinfo:
    """取得台北時區（Asia/Taipei），若無 tzdata 則回退至 UTC+8。"""
    if ZoneInfo is not None:
        try:
            return ZoneInfo("Asia/Taipei")
        except (ZoneInfoNotFoundError, KeyError):
            pass
    return timezone(timedelta(hours=8), name="CST")


def get_new_york_tz() -> tzinfo:
    """取得紐約時區（America/New_York），自動支援夏令／冬令時間並附備援實作。"""
    if ZoneInfo is not None:
        try:
            return ZoneInfo("America/New_York")
        except (ZoneInfoNotFoundError, KeyError):
            pass
    return _FallbackUSNewYorkTZ()


def _ensure_aware_utc(now: Optional[datetime] = None) -> datetime:
    if now is None:
        return datetime.now(timezone.utc)
    if now.tzinfo is None:
        return now.replace(tzinfo=timezone.utc)
    return now.astimezone(timezone.utc)


def utc_now_iso() -> str:
    """回傳目前 UTC 時間的 ISO-8601 字串。"""
    return datetime.now(timezone.utc).isoformat()


def detect_market(symbol: str) -> MarketType:
    """
    依股票代碼判斷市場別（TW 或 US）。

    規則：
    - 結尾為 `.TW` 或 `.TWO` → 台股 (`"TW"`)
    - 符合台股純數字或 ETF 編碼（如 `2330`、`0050`、`8299`、`00631L`）→ 台股 (`"TW"`)
    - 其他英文字母代碼（如 `NVDA`、`PLTR`、`BRK-B`）→ 美股 (`"US"`)
    """
    cleaned = (symbol or "").strip().upper()
    if cleaned.endswith(".TW") or cleaned.endswith(".TWO"):
        return "TW"
    if _TW_CODE_PATTERN.match(cleaned):
        return "TW"
    return "US"


def strip_tw_suffix(symbol: str) -> str:
    """移除台股代碼尾端的 `.TW` 或 `.TWO` 後綴，回傳純代碼。"""
    cleaned = (symbol or "").strip().upper()
    if cleaned.endswith(".TWO"):
        return cleaned[:-4]
    if cleaned.endswith(".TW"):
        return cleaned[:-3]
    return cleaned


def is_tw_market_open(now: Optional[datetime] = None) -> bool:
    """判斷台股目前是否處於開盤時段（Asia/Taipei 週一至週五 09:00–13:35）。"""
    local_dt = _ensure_aware_utc(now).astimezone(get_taipei_tz())
    if local_dt.weekday() >= 5:
        return False
    current_t = local_dt.time()
    return TW_OPEN_TIME <= current_t <= TW_CLOSE_TIME


def is_us_market_open(now: Optional[datetime] = None) -> bool:
    """判斷美股目前是否處於開盤時段（America/New_York 週一至週五 09:30–16:05，自動處理夏令/冬令時間）。"""
    local_dt = _ensure_aware_utc(now).astimezone(get_new_york_tz())
    if local_dt.weekday() >= 5:
        return False
    current_t = local_dt.time()
    return US_OPEN_TIME <= current_t <= US_CLOSE_TIME


def is_market_open(market: MarketType, now: Optional[datetime] = None) -> bool:
    """依市場別判斷該市場目前是否開盤中。"""
    if market == "TW":
        return is_tw_market_open(now)
    return is_us_market_open(now)


def get_market_status_label(market: MarketType, now: Optional[datetime] = None) -> str:
    """取得指定市場的繁體中文狀態標籤（例如「台股盤中」、「美股盤中」、「休市中」）。"""
    if market == "TW":
        return "台股盤中" if is_tw_market_open(now) else "休市中"
    return "美股盤中" if is_us_market_open(now) else "休市中"


def get_all_market_status(now: Optional[datetime] = None) -> Dict[str, object]:
    """回傳台美股開休市整合狀態與伺服器時間。"""
    utc_dt = _ensure_aware_utc(now)
    tw_open = is_tw_market_open(utc_dt)
    us_open = is_us_market_open(utc_dt)
    return {
        "tw_market_open": tw_open,
        "us_market_open": us_open,
        "any_market_open": tw_open or us_open,
        "server_time": utc_dt.isoformat(),
    }
