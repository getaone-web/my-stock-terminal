from __future__ import annotations

import sys
from datetime import datetime, timezone
from pathlib import Path

# 確保從專案根目錄或 backend/ 目錄皆可直接執行測試
BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.services.market_hours import (  # noqa: E402
    _FallbackUSNewYorkTZ,
    detect_market,
    get_all_market_status,
    get_market_status_label,
    is_tw_market_open,
    is_us_market_open,
    strip_tw_suffix,
)


def test_detect_market_tw_and_us() -> None:
    assert detect_market("2330.TW") == "TW"
    assert detect_market("8299.TWO") == "TW"
    assert detect_market("2330") == "TW"
    assert detect_market("8299") == "TW"
    assert detect_market("0050") == "TW"
    assert detect_market("00631L") == "TW"
    assert detect_market("00679B.TWO") == "TW"

    assert detect_market("NVDA") == "US"
    assert detect_market("pltr") == "US"
    assert detect_market("AAPL") == "US"
    assert detect_market("BRK-B") == "US"


def test_strip_tw_suffix() -> None:
    assert strip_tw_suffix("2330.TW") == "2330"
    assert strip_tw_suffix("8299.TWO") == "8299"
    assert strip_tw_suffix("  0050.tw ") == "0050"
    assert strip_tw_suffix("NVDA") == "NVDA"


def test_tw_market_hours_open_close_and_weekend() -> None:
    # 台北時間 2026-06-10（週三）09:00 = UTC 01:00 -> 開盤邊界
    assert is_tw_market_open(datetime(2026, 6, 10, 1, 0, tzinfo=timezone.utc)) is True
    assert get_market_status_label("TW", datetime(2026, 6, 10, 1, 0, tzinfo=timezone.utc)) == "台股盤中"

    # 台北時間 2026-06-10（週三）13:35 = UTC 05:35 -> 收盤緩衝邊界
    assert is_tw_market_open(datetime(2026, 6, 10, 5, 35, tzinfo=timezone.utc)) is True

    # 台北時間 08:59（未開盤）與 13:36（已收盤）
    assert is_tw_market_open(datetime(2026, 6, 10, 0, 59, tzinfo=timezone.utc)) is False
    assert is_tw_market_open(datetime(2026, 6, 10, 5, 36, tzinfo=timezone.utc)) is False
    assert get_market_status_label("TW", datetime(2026, 6, 10, 5, 36, tzinfo=timezone.utc)) == "休市中"

    # 台北時間 2026-06-13（週六）10:30 = UTC 02:30 -> 週末休市
    assert is_tw_market_open(datetime(2026, 6, 13, 2, 30, tzinfo=timezone.utc)) is False


def test_us_market_hours_dst_summer_and_winter() -> None:
    # 夏令時間（EDT = UTC-4）：2026-07-15（週三）
    # 美東 09:29 = UTC 13:29（未開盤）
    assert is_us_market_open(datetime(2026, 7, 15, 13, 29, tzinfo=timezone.utc)) is False
    # 美東 09:30 = UTC 13:30（開盤）
    assert is_us_market_open(datetime(2026, 7, 15, 13, 30, tzinfo=timezone.utc)) is True
    assert get_market_status_label("US", datetime(2026, 7, 15, 13, 30, tzinfo=timezone.utc)) == "美股盤中"
    # 美東 16:05 = UTC 20:05（收盤緩衝邊界）
    assert is_us_market_open(datetime(2026, 7, 15, 20, 5, tzinfo=timezone.utc)) is True
    # 美東 16:06 = UTC 20:06（休市）
    assert is_us_market_open(datetime(2026, 7, 15, 20, 6, tzinfo=timezone.utc)) is False

    # 冬令時間（EST = UTC-5）：2026-01-14（週三）
    # 美東 09:29 = UTC 14:29（未開盤）
    assert is_us_market_open(datetime(2026, 1, 14, 14, 29, tzinfo=timezone.utc)) is False
    # 美東 09:30 = UTC 14:30（開盤）
    assert is_us_market_open(datetime(2026, 1, 14, 14, 30, tzinfo=timezone.utc)) is True
    # 美東 16:05 = UTC 21:05（收盤緩衝邊界）
    assert is_us_market_open(datetime(2026, 1, 14, 21, 5, tzinfo=timezone.utc)) is True
    # 美東 16:06 = UTC 21:06（休市）
    assert is_us_market_open(datetime(2026, 1, 14, 21, 6, tzinfo=timezone.utc)) is False

    # 週末休市（2026-01-17 週六美東 11:00 = UTC 16:00）
    assert is_us_market_open(datetime(2026, 1, 17, 16, 0, tzinfo=timezone.utc)) is False


def test_all_market_status_and_fallback_tz() -> None:
    # 台北週三 10:00（台股盤中、美股休市）
    st_tw = get_all_market_status(datetime(2026, 6, 10, 2, 0, tzinfo=timezone.utc))
    assert st_tw["tw_market_open"] is True
    assert st_tw["us_market_open"] is False
    assert st_tw["any_market_open"] is True

    # 週日全休市
    st_closed = get_all_market_status(datetime(2026, 6, 14, 12, 0, tzinfo=timezone.utc))
    assert st_closed["tw_market_open"] is False
    assert st_closed["us_market_open"] is False
    assert st_closed["any_market_open"] is False

    # 驗證無 tzdata 時的美東備援時區夏令／冬令偏移
    fb_tz = _FallbackUSNewYorkTZ()
    summer = datetime(2026, 7, 15, 12, 0, tzinfo=fb_tz)
    winter = datetime(2026, 1, 15, 12, 0, tzinfo=fb_tz)
    assert summer.tzname() == "EDT"
    assert summer.utcoffset().total_seconds() == -4 * 3600
    assert winter.tzname() == "EST"
    assert winter.utcoffset().total_seconds() == -5 * 3600
