from __future__ import annotations

import sys
from pathlib import Path
from typing import List

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.models.schemas import OHLCVBar  # noqa: E402
from app.services.volume_profile import compute_volume_profile  # noqa: E402


def _sample_bars() -> List[OHLCVBar]:
    """建立在 100~110 區間高度換手的測試 K 棒資料。"""
    return [
        # 區間較低價位，少量成交（下跌 K）
        OHLCVBar(time="2026-01-02", open=96.0, high=98.0, low=90.0, close=92.0, volume=1000.0),
        # 集中大量區（102~106），上漲 K
        OHLCVBar(time="2026-01-03", open=102.0, high=106.0, low=102.0, close=105.0, volume=8000.0),
        # 集中大量區（103~105），下跌 K
        OHLCVBar(time="2026-01-04", open=105.0, high=105.0, low=103.0, close=103.5, volume=6000.0),
        # 集中大量區（102~107），上漲 K
        OHLCVBar(time="2026-01-05", open=103.0, high=107.0, low=102.0, close=106.5, volume=9000.0),
        # 區間高價位，少量成交（上漲 K）
        OHLCVBar(time="2026-01-06", open=112.0, high=120.0, low=110.0, close=118.0, volume=1000.0),
    ]


def test_volume_profile_conservation_poc_and_value_area() -> None:
    bars = _sample_bars()
    vp = compute_volume_profile(bars, num_bins=48)

    assert len(vp.bins) == 48

    expected_total = sum(b.volume for b in bars)
    expected_up = sum(b.volume for b in bars if b.close >= b.open)
    expected_down = sum(b.volume for b in bars if b.close < b.open)

    actual_total = sum(b.total_volume for b in vp.bins)
    actual_up = sum(b.up_volume for b in vp.bins)
    actual_down = sum(b.down_volume for b in vp.bins)

    # 驗證所有分層成交量總和、上漲量與下跌量皆嚴格守恆
    assert abs(vp.total_volume - expected_total) < 1e-2
    assert abs(actual_total - expected_total) < 1e-2
    assert abs(actual_up - expected_up) < 1e-2
    assert abs(actual_down - expected_down) < 1e-2

    # POC 應落在大量密集區 102~107 之間
    assert 102.0 <= vp.poc_price <= 107.0
    assert vp.max_volume == max(b.total_volume for b in vp.bins)

    # VAH / VAL 應包覆 POC，且該區間內分層成交量 >= 70% 總量
    assert vp.val_price <= vp.poc_price <= vp.vah_price
    va_volume = sum(
        b.total_volume
        for b in vp.bins
        if b.price_low >= vp.val_price - 1e-4 and b.price_high <= vp.vah_price + 1e-4
    )
    assert va_volume >= vp.total_volume * 0.70 - 1e-2


def test_volume_profile_date_range_and_reversed_bounds() -> None:
    bars = _sample_bars()

    vp_forward = compute_volume_profile(
        bars,
        start_time="2026-01-03",
        end_time="2026-01-05",
        num_bins=24,
    )
    # 使用者由右往左拖曳選取區間時，應自動交換並得出完全一致結果
    vp_reversed = compute_volume_profile(
        bars,
        start_time="2026-01-05",
        end_time="2026-01-03",
        num_bins=24,
    )

    assert len(vp_forward.bins) == 24
    assert abs(vp_forward.total_volume - (8000.0 + 6000.0 + 9000.0)) < 1e-2
    assert vp_forward.poc_price == vp_reversed.poc_price
    assert vp_forward.vah_price == vp_reversed.vah_price
    assert vp_forward.val_price == vp_reversed.val_price


def test_volume_profile_edge_cases() -> None:
    # 空清單應安全回傳空結果
    empty = compute_volume_profile([])
    assert empty.bins == []
    assert empty.total_volume == 0.0

    # 一字鎖漲停（high == low）不應除以零，且成交量守恆
    flat_bars = [
        OHLCVBar(time="2026-01-02", open=100.0, high=100.0, low=100.0, close=100.0, volume=5000.0),
    ]
    vp_flat = compute_volume_profile(flat_bars, num_bins=20)
    assert len(vp_flat.bins) == 20
    assert abs(vp_flat.total_volume - 5000.0) < 1e-2
    assert vp_flat.val_price <= vp_flat.poc_price <= vp_flat.vah_price
