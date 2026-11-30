from __future__ import annotations

import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.db import cache_db  # noqa: E402
from app.models.schemas import OHLCVBar  # noqa: E402
from app.services import quote_service  # noqa: E402
from app.services.ohlcv_service import resample_ohlcv_bars  # noqa: E402
from app.services.symbol_search import resolve_symbol, search_symbols  # noqa: E402


def test_symbol_search_and_8299_otc_resolution() -> None:
    # 驗證 8299（群聯）自動判定為上櫃 .TWO，2330（台積電）為上市 .TW
    assert resolve_symbol("8299", allow_remote=False) == "8299.TWO"
    assert resolve_symbol("6488", allow_remote=False) == "6488.TWO"
    assert resolve_symbol("3293", allow_remote=False) == "3293.TWO"
    assert resolve_symbol("2330", allow_remote=False) == "2330.TW"
    assert resolve_symbol("nvda", allow_remote=False) == "NVDA"

    # 搜尋自動補完（關閉遠端網路確保離線測試）
    res_8299 = search_symbols("8299", enable_remote=False)
    assert res_8299[0].symbol == "8299.TWO"
    assert "群聯" in res_8299[0].name

    res_phison = search_symbols("群聯", enable_remote=False)
    assert any(r.symbol == "8299.TWO" for r in res_phison)

    res_tsmc = search_symbols("台積", enable_remote=False)
    assert any(r.symbol == "2330.TW" for r in res_tsmc)

    res_pltr = search_symbols("Palantir", enable_remote=False)
    assert any(r.symbol == "PLTR" and r.market == "US" for r in res_pltr)

    # 驗證 TWSE MIS 查詢通道前綴正確區分 tse_ 與 otc_
    ex_ch = quote_service._build_twse_ex_ch(["2330.TW", "8299.TWO"])
    assert ex_ch == "tse_2330.tw|otc_8299.tw"


def test_quote_fallback_twse_to_yfinance_to_stale_sqlite(tmp_path: Path) -> None:
    temp_db = tmp_path / "test_cache.sqlite"
    cache_db.init_cache_db(temp_db)

    # 台北週三 10:30（台股盤中）
    tw_open_dt = datetime(2026, 6, 10, 2, 30, tzinfo=timezone.utc)

    with patch.object(cache_db, "CACHE_DB_PATH", temp_db):
        # 情境 1：TWSE MIS 失敗（回傳空），自動降級至 yfinance 並成功回傳 8299.TWO
        mock_yf_payload = {
            "8299.TWO": {
                "symbol": "8299.TWO",
                "name": "群聯",
                "market": "TW",
                "price": 568.0,
                "previous_close": 550.0,
                "change": 18.0,
                "change_percent": 3.27,
                "volume": 3250000.0,
                "currency": "TWD",
                "source": "yfinance",
            },
            "NVDA": {
                "symbol": "NVDA",
                "name": "NVIDIA",
                "market": "US",
                "price": 135.5,
                "previous_close": 132.0,
                "change": 3.5,
                "change_percent": 2.65,
                "volume": 48000000.0,
                "currency": "USD",
                "source": "yfinance",
            },
        }

        with (
            patch.object(quote_service, "_fetch_twse_mis_batch", return_value={}) as mock_mis,
            patch.object(quote_service, "_fetch_yfinance_quotes_batch", return_value=mock_yf_payload) as mock_yf,
        ):
            resp = quote_service.get_quotes(["8299", "NVDA"], now=tw_open_dt)
            assert mock_mis.called
            assert mock_yf.called
            assert resp.tw_market_open is True
            assert resp.any_market_open is True
            assert len(resp.quotes) == 2

            q_tw = resp.quotes[0]
            assert q_tw.symbol == "8299.TWO"
            assert q_tw.price == 568.0
            assert q_tw.source == "yfinance"
            assert q_tw.stale is False
            assert q_tw.market_status_label == "台股盤中"

            q_us = resp.quotes[1]
            assert q_us.symbol == "NVDA"
            assert q_us.price == 135.5
            assert q_us.stale is False

        # 情境 2：讓快取過期，並模擬 TWSE MIS 與 yfinance 同時失敗 -> 降級讀取 SQLite 舊快取（stale=True）
        cache_db.set_cache(
            "quote:8299.TWO",
            mock_yf_payload["8299.TWO"],
            ttl_seconds=0.0,
            db_path=temp_db,
        )
        cache_db.set_cache(
            "quote:NVDA",
            mock_yf_payload["NVDA"],
            ttl_seconds=0.0,
            db_path=temp_db,
        )
        time.sleep(0.02)

        with (
            patch.object(quote_service, "_fetch_twse_mis_batch", return_value={}),
            patch.object(quote_service, "_fetch_yfinance_quotes_batch", return_value={}),
        ):
            stale_resp = quote_service.get_quotes(["8299", "NVDA"], now=tw_open_dt)
            assert len(stale_resp.quotes) == 2
            assert stale_resp.quotes[0].symbol == "8299.TWO"
            assert stale_resp.quotes[0].price == 568.0
            assert stale_resp.quotes[0].stale is True
            assert stale_resp.quotes[0].cached_at is not None

            assert stale_resp.quotes[1].symbol == "NVDA"
            assert stale_resp.quotes[1].price == 135.5
            assert stale_resp.quotes[1].stale is True


def test_resample_daily_to_weekly_and_monthly() -> None:
    daily = [
        # 第一週（2026-01-05 週一 ~ 2026-01-09 週五）
        OHLCVBar(time="2026-01-05", open=100.0, high=105.0, low=99.0, close=104.0, volume=1000.0),
        OHLCVBar(time="2026-01-07", open=104.0, high=110.0, low=102.0, close=108.0, volume=1500.0),
        # 第二週（2026-01-12 週一 ~ 2026-01-16 週五）
        OHLCVBar(time="2026-01-12", open=108.0, high=112.0, low=106.0, close=111.0, volume=2000.0),
        # 二月（2026-02-02 週一）
        OHLCVBar(time="2026-02-02", open=111.0, high=115.0, low=110.0, close=114.0, volume=1800.0),
    ]

    weekly = resample_ohlcv_bars(daily, "1wk")
    assert len(weekly) == 3
    assert weekly[0].time == "2026-01-07"
    assert weekly[0].open == 100.0
    assert weekly[0].high == 110.0
    assert weekly[0].low == 99.0
    assert weekly[0].close == 108.0
    assert weekly[0].volume == 2500.0
    assert [b.time for b in weekly] == sorted(b.time for b in weekly)

    monthly = resample_ohlcv_bars(daily, "1mo")
    assert len(monthly) == 2
    assert monthly[0].time == "2026-01-12"
    assert monthly[0].open == 100.0
    assert monthly[0].high == 112.0
    assert monthly[0].low == 99.0
    assert monthly[0].close == 111.0
    assert monthly[0].volume == 4500.0
    assert monthly[1].time == "2026-02-02"
