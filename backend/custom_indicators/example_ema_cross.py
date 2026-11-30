from __future__ import annotations

"""
====================================================================
StockPulse TW-US 自訂技術指標外掛範例（從 TradingView Pine Script 轉譯）
====================================================================

本檔案示範如何將一段常見的 TradingView Pine Script v5 指標，轉譯為本軟體可直接
自動載入的 Python 外掛。只要將新的 `.py` 檔案放進 `backend/custom_indicators/`
資料夾，後端就會自動掃描並出現在前端「技術指標 → 自訂指標」選單中！

【原始 TradingView Pine Script v5 對照範例】
```pinescript
//@version=5
indicator("雙均線交叉訊號", overlay=true)
fastLen = input.int(9, "快線週期")
slowLen = input.int(21, "慢線週期")
fastEma = ta.ema(close, fastLen)
slowEma = ta.ema(close, slowLen)
plot(fastEma, "快線 EMA", color=color.aqua)
plot(slowEma, "慢線 EMA", color=color.orange)
goldenCross = ta.crossover(fastEma, slowEma)
deathCross  = ta.crossunder(fastEma, slowEma)
plotshape(goldenCross, title="黃金交叉", location=location.belowbar, color=color.green, style=shape.triangleup, text="買")
plotshape(deathCross,  title="死亡交叉", location=location.abovebar, color=color.red,   style=shape.triangledown, text="賣")
```

【快速改寫其他 Pine Script 的步驟】
1. 複製本檔案並另存新檔（例如 `my_strategy.py`，檔名勿以底線 `_` 開頭）。
2. 修改類別內的 `id`（唯一英文識別碼）、`name`（前端顯示中文名稱）、`description`、
   `overlay`（True 表示畫在 K 線主圖，False 表示獨立開下方副圖）與 `default_params`。
3. 在 `compute(self, df, params)` 中使用 `pandas` / `numpy` 計算數值：
   - `df["time"]`：交易日期（YYYY-MM-DD）
   - `df["open"]`, `df["high"]`, `df["low"]`, `df["close"]`, `df["volume"]`：價格與量能
   - 常見 Pine Script 對應寫法：
     - `ta.sma(close, n)`       -> `close.rolling(n).mean()`
     - `ta.ema(close, n)`       -> `close.ewm(span=n, adjust=False).mean()`
     - `ta.crossover(a, b)`     -> `(a > b) & (a.shift(1) <= b.shift(1))`
     - `ta.crossunder(a, b)`    -> `(a < b) & (a.shift(1) >= b.shift(1))`
4. 回傳 `IndicatorResult`，其中的 `series` 繪製折線／柱狀圖，`markers` 繪製 K 棒買賣箭頭。
"""

from typing import Any, Dict, List, Optional

from app.indicators.base import BaseIndicator
from app.models.schemas import (
    IndicatorMarker,
    IndicatorResult,
    IndicatorSeriesOutput,
)


class ExampleEmaCrossIndicator(BaseIndicator):
    """雙均線黃金／死亡交叉訊號（由 TradingView Pine Script 轉譯示範）。"""

    id = "ema_cross_signal"
    name = "雙均線交叉訊號（範例）"
    description = "從 Pine Script 轉譯的快慢 EMA 交叉指標，於主圖疊加雙均線並標註黃金／死亡交叉箭頭。"
    category = "custom"
    overlay = True
    pane_group = None
    default_params = {"fast": 9, "slow": 21}

    def compute(
        self,
        df: Any,
        params: Optional[Dict[str, Any]] = None,
    ) -> IndicatorResult:
        cfg = self.merge_params(params)
        fast_len = max(2, int(cfg.get("fast", 9)))
        slow_len = max(fast_len + 1, int(cfg.get("slow", 21)))

        times: List[str] = [str(t) for t in df["time"].tolist()]
        close = df["close"].astype(float)

        # 對應 Pine Script：ta.ema(close, fastLen) 與 ta.ema(close, slowLen)
        fast_ema = close.ewm(span=fast_len, adjust=False).mean()
        slow_ema = close.ewm(span=slow_len, adjust=False).mean()

        # 暖機期前段設為 None，避免早期尚未收斂造成假交叉
        fast_values: List[Optional[float]] = [
            None if idx < fast_len - 1 else float(val)
            for idx, val in enumerate(fast_ema.tolist())
        ]
        slow_values: List[Optional[float]] = [
            None if idx < slow_len - 1 else float(val)
            for idx, val in enumerate(slow_ema.tolist())
        ]

        # 對應 Pine Script：ta.crossover / ta.crossunder 偵測黃金／死亡交叉
        markers: List[IndicatorMarker] = []
        for idx in range(1, len(times)):
            prev_f, curr_f = fast_values[idx - 1], fast_values[idx]
            prev_s, curr_s = slow_values[idx - 1], slow_values[idx]
            if prev_f is None or curr_f is None or prev_s is None or curr_s is None:
                continue

            if prev_f <= prev_s and curr_f > curr_s:
                markers.append(
                    IndicatorMarker(
                        time=times[idx],
                        position="belowBar",
                        color="#10B981",
                        shape="arrowUp",
                        text="黃金交叉",
                    )
                )
            elif prev_f >= prev_s and curr_f < curr_s:
                markers.append(
                    IndicatorMarker(
                        time=times[idx],
                        position="aboveBar",
                        color="#F43F5E",
                        shape="arrowDown",
                        text="死亡交叉",
                    )
                )

        return IndicatorResult(
            id=self.id,
            name=f"雙均線交叉 ({fast_len}/{slow_len})",
            overlay=True,
            pane_group=None,
            series=[
                IndicatorSeriesOutput(
                    key="ema_cross_fast",
                    label=f"快線 EMA({fast_len})",
                    series_type="line",
                    color="#38BDF8",
                    line_width=2,
                    line_style="solid",
                    data=self.build_line_points(times, fast_values),
                ),
                IndicatorSeriesOutput(
                    key="ema_cross_slow",
                    label=f"慢線 EMA({slow_len})",
                    series_type="line",
                    color="#F59E0B",
                    line_width=2,
                    line_style="solid",
                    data=self.build_line_points(times, slow_values),
                ),
            ],
            markers=markers,
            reference_lines=[],
        )
