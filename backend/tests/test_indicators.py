from __future__ import annotations

import math
import sys
from datetime import date, timedelta
from pathlib import Path
from typing import List

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.indicators.registry import discover_custom_indicators  # noqa: E402
from app.models.schemas import IndicatorRequestItem, OHLCVBar  # noqa: E402
from app.services.indicator_engine import (  # noqa: E402
    compute_indicators,
    list_all_indicators,
)


def _generate_synthetic_bars(count: int = 120) -> List[OHLCVBar]:
    """產生具明顯多空波段的模擬日線 K 棒，確保 Supertrend 與均線交叉均會觸發訊號。"""
    bars: List[OHLCVBar] = []
    start = date(2025, 1, 2)
    cur = start
    price = 100.0

    for i in range(count):
        # 跳過週末
        while cur.weekday() >= 5:
            cur += timedelta(days=1)

        # 前 35 根上漲、中 40 根回跌、後 45 根反彈創新高
        if i < 35:
            drift = 1.1 + 0.6 * math.sin(i * 0.4)
        elif i < 75:
            drift = -1.3 + 0.5 * math.cos(i * 0.35)
        else:
            drift = 1.5 + 0.7 * math.sin(i * 0.3)

        open_p = price
        close_p = max(20.0, price + drift)
        high_p = max(open_p, close_p) + 1.8
        low_p = max(10.0, min(open_p, close_p) - 1.6)
        vol = 100000.0 + (i % 10) * 15000.0

        bars.append(
            OHLCVBar(
                time=cur.strftime("%Y-%m-%d"),
                open=round(open_p, 2),
                high=round(high_p, 2),
                low=round(low_p, 2),
                close=round(close_p, 2),
                volume=vol,
            )
        )
        price = close_p
        cur += timedelta(days=1)

    return bars


def test_list_all_indicators_includes_builtins_and_custom() -> None:
    items = list_all_indicators()
    ids = {item.id for item in items}

    # 6 大內建指標皆須存在
    for expected in ("sma", "ema", "supertrend", "macd", "rsi", "kd"):
        assert expected in ids

    # 預設範例自訂外掛（雙均線交叉）應被自動掃描載入
    assert "ema_cross_signal" in ids
    custom_item = next(item for item in items if item.id == "ema_cross_signal")
    assert custom_item.category == "custom"
    assert custom_item.overlay is True


def test_compute_all_six_builtin_indicators() -> None:
    bars = _generate_synthetic_bars(120)
    reqs = [
        IndicatorRequestItem(id="sma", params={"p1": 5, "p2": 20, "p3": 60}),
        IndicatorRequestItem(id="ema", params={"p1": 12, "p2": 26}),
        IndicatorRequestItem(id="supertrend", params={"period": 10, "multiplier": 3}),
        IndicatorRequestItem(id="macd", params={"fast": 12, "slow": 26, "signal": 9}),
        IndicatorRequestItem(id="rsi", params={"period": 14}),
        IndicatorRequestItem(id="kd", params={"period": 9, "k_smooth": 3, "d_smooth": 3}),
    ]

    results = compute_indicators(bars, reqs)
    by_id = {res.id: res for res in results}
    assert set(by_id.keys()) == {"sma", "ema", "supertrend", "macd", "rsi", "kd"}

    # 1. SMA：主圖疊加、3 條線、最後一點等於手動平均
    sma = by_id["sma"]
    assert sma.overlay is True
    assert len(sma.series) == 3
    sma5 = sma.series[0].data
    assert sma5[0].value is None
    assert sma5[3].value is None
    expected_sma5_last = sum(b.close for b in bars[-5:]) / 5.0
    assert sma5[-1].value is not None
    assert abs(sma5[-1].value - expected_sma5_last) < 1e-3

    # 2. EMA：主圖疊加、2 條線
    ema = by_id["ema"]
    assert ema.overlay is True
    assert len(ema.series) == 2
    assert ema.series[0].data[-1].value is not None
    assert ema.series[1].data[-1].value is not None

    # 3. Supertrend：多空線互斥、波段反轉會產生 markers
    st = by_id["supertrend"]
    assert st.overlay is True
    assert len(st.series) == 2
    up_data = st.series[0].data
    down_data = st.series[1].data
    for u, d in zip(up_data, down_data):
        assert not (u.value is not None and d.value is not None)
    assert len(st.markers) >= 1

    # 4. MACD：副圖 macd、含 histogram 與 DIF/DEA
    macd = by_id["macd"]
    assert macd.overlay is False
    assert macd.pane_group == "macd"
    assert len(macd.series) == 3
    assert macd.series[0].series_type == "histogram"
    assert macd.series[1].key == "macd_dif"
    assert macd.series[2].key == "macd_dea"
    valid_hist = [pt for pt in macd.series[0].data if pt.value is not None]
    assert len(valid_hist) > 50
    assert valid_hist[-1].color is not None

    # 5. RSI：副圖 rsi、70/30 參考線、數值介於 0..100
    rsi = by_id["rsi"]
    assert rsi.overlay is False
    assert rsi.pane_group == "rsi"
    assert rsi.reference_lines == [70.0, 30.0]
    rsi_vals = [pt.value for pt in rsi.series[0].data if pt.value is not None]
    assert len(rsi_vals) > 80
    assert all(0.0 <= v <= 100.0 for v in rsi_vals)

    # 6. KD：副圖 kd、80/20 參考線、K/D 數值介於 0..100
    kd = by_id["kd"]
    assert kd.overlay is False
    assert kd.pane_group == "kd"
    assert kd.reference_lines == [80.0, 20.0]
    assert len(kd.series) == 2
    k_vals = [pt.value for pt in kd.series[0].data if pt.value is not None]
    d_vals = [pt.value for pt in kd.series[1].data if pt.value is not None]
    assert len(k_vals) > 80
    assert all(0.0 <= v <= 100.0 for v in k_vals)
    assert all(0.0 <= v <= 100.0 for v in d_vals)


def test_custom_indicator_plugin_execution_and_fault_isolation(tmp_path: Path) -> None:
    bars = _generate_synthetic_bars(120)

    # 驗證內附範例 Pine Script 轉譯外掛可計算出均線與交叉 markers
    results = compute_indicators(
        bars,
        [IndicatorRequestItem(id="ema_cross_signal", params={"fast": 5, "slow": 15})],
    )
    assert len(results) == 1
    plugin_res = results[0]
    assert plugin_res.id == "ema_cross_signal"
    assert plugin_res.overlay is True
    assert len(plugin_res.series) == 2
    assert len(plugin_res.markers) >= 1

    # 驗證含有語法錯誤的外掛不會弄壞註冊機制
    bad_file = tmp_path / "broken_plugin.py"
    bad_file.write_text("def invalid syntax here !!!", encoding="utf-8")

    good_file = tmp_path / "simple_mid.py"
    good_file.write_text(
        """from __future__ import annotations
from app.indicators.base import BaseIndicator
from app.models.schemas import IndicatorResult, IndicatorSeriesOutput

class SimpleMidIndicator(BaseIndicator):
    id = "simple_mid"
    name = "中價線測試"
    description = "測試自訂外掛載入"
    overlay = True
    default_params = {}

    def compute(self, df, params=None):
        times = [str(t) for t in df["time"].tolist()]
        mid = ((df["high"] + df["low"]) / 2.0).tolist()
        return IndicatorResult(
            id=self.id,
            name=self.name,
            overlay=True,
            series=[
                IndicatorSeriesOutput(
                    key="mid",
                    label="中價",
                    series_type="line",
                    color="#38BDF8",
                    data=self.build_line_points(times, mid),
                )
            ],
        )
""",
        encoding="utf-8",
    )

    discovered = discover_custom_indicators(custom_dir=tmp_path)
    assert "simple_mid" in discovered
    custom_out = compute_indicators(
        bars[:20],
        [IndicatorRequestItem(id="simple_mid")],
        custom_dir=tmp_path,
    )
    assert len(custom_out) == 1
    assert custom_out[0].id == "simple_mid"
    assert len(custom_out[0].series[0].data) == 20
