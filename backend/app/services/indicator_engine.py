from __future__ import annotations

import logging
import math
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence

try:
    import numpy as np
except ImportError:  # pragma: no cover
    np = None  # type: ignore[assignment]

try:
    import pandas as pd
except ImportError:  # pragma: no cover
    pd = None  # type: ignore[assignment]

from app.indicators.registry import (
    discover_custom_indicators,
    get_custom_indicator,
    list_custom_indicator_metadata,
)
from app.models.schemas import (
    IndicatorHistogramPoint,
    IndicatorLinePoint,
    IndicatorMarker,
    IndicatorMetadata,
    IndicatorRequestItem,
    IndicatorResult,
    IndicatorSeriesOutput,
    OHLCVBar,
)

logger = logging.getLogger(__name__)

# 內建 6 大技術指標中繼資料（參數鍵名與前端 useAppStore 完全對齊）
BUILTIN_INDICATORS_META: List[IndicatorMetadata] = [
    IndicatorMetadata(
        id="sma",
        name="簡單移動平均線 (SMA)",
        description="於主圖疊加 3 條不同週期的簡單移動平均線，觀察短中長期趨勢。",
        category="builtin",
        overlay=True,
        default_params={"p1": 5, "p2": 20, "p3": 60},
    ),
    IndicatorMetadata(
        id="ema",
        name="指數移動平均線 (EMA)",
        description="對近期價格給予較高權重的指數移動平均線，反應轉折更靈敏。",
        category="builtin",
        overlay=True,
        default_params={"p1": 12, "p2": 26},
    ),
    IndicatorMetadata(
        id="supertrend",
        name="超級趨勢線 (Supertrend)",
        description="結合 ATR 波動率的趨勢追蹤指標，自動切換多頭綠線／空頭紅線並標示買賣轉折訊號。",
        category="builtin",
        overlay=True,
        default_params={"period": 10, "multiplier": 3},
    ),
    IndicatorMetadata(
        id="macd",
        name="平滑異同移動平均線 (MACD)",
        description="於副圖繪製 DIF 快線、DEA 訊號線與正負動能柱狀體，研判趨勢動能強弱。",
        category="builtin",
        overlay=False,
        default_params={"fast": 12, "slow": 26, "signal": 9},
    ),
    IndicatorMetadata(
        id="rsi",
        name="相對強弱指標 (RSI)",
        description="衡量價格漲跌動能強弱（0–100），搭配 70 超買與 30 超賣參考線。",
        category="builtin",
        overlay=False,
        default_params={"period": 14},
    ),
    IndicatorMetadata(
        id="kd",
        name="隨機指標 (KD)",
        description="台股最常用的短中期轉折指標，計算 K 值與 D 值（預設 9, 3, 3）並附 80／20 參考線。",
        category="builtin",
        overlay=False,
        default_params={"period": 9, "k_smooth": 3, "d_smooth": 3},
    ),
]

_SMA_COLORS = ["#F59E0B", "#38BDF8", "#A855F7", "#10B981", "#F43F5E"]
_EMA_COLORS = ["#22D3EE", "#FB923C", "#C084FC", "#4ADE80"]


def bars_to_dataframe(bars: Sequence[OHLCVBar]) -> Any:
    """將 OHLCVBar 序列轉換為標準 pandas DataFrame（依時間排序）。"""
    if pd is None:
        raise RuntimeError("系統尚未安裝 pandas，無法執行技術指標計算。請先執行 pip install -r backend/requirements.txt。")

    if not bars:
        return pd.DataFrame(columns=["time", "open", "high", "low", "close", "volume"])

    records = [
        {
            "time": str(b.time),
            "open": float(b.open),
            "high": float(b.high),
            "low": float(b.low),
            "close": float(b.close),
            "volume": float(b.volume),
        }
        for b in bars
    ]
    df = pd.DataFrame(records)
    return df.reset_index(drop=True)


def _to_line_points(
    times: Sequence[str],
    values: Sequence[Any],
    digits: int = 4,
) -> List[IndicatorLinePoint]:
    points: List[IndicatorLinePoint] = []
    for t, raw in zip(times, values):
        val: Optional[float] = None
        if raw is not None:
            try:
                fval = float(raw)
                if math.isfinite(fval):
                    val = round(fval, digits)
            except (TypeError, ValueError):
                val = None
        points.append(IndicatorLinePoint(time=str(t), value=val))
    return points


def _extract_periods(params: Dict[str, Any], defaults: Sequence[int]) -> List[int]:
    """同時相容 `{p1, p2, p3}` 與 `{periods: [...]}` 兩種參數格式。"""
    if isinstance(params.get("periods"), (list, tuple)):
        extracted = [int(p) for p in params["periods"] if int(p) > 0]
        if extracted:
            return extracted

    periods: List[int] = []
    for idx, default_val in enumerate(defaults, start=1):
        key = f"p{idx}"
        raw = params.get(key, default_val)
        try:
            pval = int(raw)
        except (TypeError, ValueError):
            pval = int(default_val)
        if pval > 0:
            periods.append(pval)

    return periods or list(defaults)


def _ema_series(series: Any, span: int) -> Any:
    """計算標準指數移動平均（EMA），暖機不足週期設為 NaN。"""
    span = max(1, int(span))
    ema = series.ewm(span=span, adjust=False).mean()
    if len(ema) > 0 and span > 1:
        ema = ema.copy()
        ema.iloc[: span - 1] = np.nan
    return ema


def _wilder_rma(values: Any, period: int) -> Any:
    """計算 TradingView 標準 Wilder RMA 平滑（前 period 筆以簡單平均起算）。"""
    period = max(1, int(period))
    arr = np.asarray(values, dtype=float)
    n = len(arr)
    out = np.full(n, np.nan, dtype=float)
    if n < period:
        return out

    # 找到第一段連續 period 筆非 NaN 的視窗做初始化
    start_idx = -1
    for i in range(period - 1, n):
        window = arr[i - period + 1 : i + 1]
        if np.all(np.isfinite(window)):
            out[i] = float(np.mean(window))
            start_idx = i
            break

    if start_idx == -1:
        return out

    alpha = 1.0 / float(period)
    for i in range(start_idx + 1, n):
        if np.isfinite(arr[i]):
            out[i] = (1.0 - alpha) * out[i - 1] + alpha * arr[i]
        else:
            out[i] = out[i - 1]
    return out


def compute_sma(df: Any, params: Optional[Dict[str, Any]] = None) -> IndicatorResult:
    """計算多組簡單移動平均線（SMA，預設 5 / 20 / 60）。"""
    cfg = params or {}
    periods = _extract_periods(cfg, defaults=(5, 20, 60))
    times = [str(t) for t in df["time"].tolist()]
    close = df["close"].astype(float)

    series_list: List[IndicatorSeriesOutput] = []
    for idx, period in enumerate(periods):
        sma = close.rolling(window=period, min_periods=period).mean()
        color = _SMA_COLORS[idx % len(_SMA_COLORS)]
        series_list.append(
            IndicatorSeriesOutput(
                key=f"sma_{period}",
                label=f"MA{period}",
                series_type="line",
                color=color,
                line_width=2,
                line_style="solid",
                data=_to_line_points(times, sma.tolist()),
            )
        )

    return IndicatorResult(
        id="sma",
        name="SMA",
        overlay=True,
        pane_group=None,
        series=series_list,
        markers=[],
        reference_lines=[],
    )


def compute_ema(df: Any, params: Optional[Dict[str, Any]] = None) -> IndicatorResult:
    """計算多組指數移動平均線（EMA，預設 12 / 26）。"""
    cfg = params or {}
    periods = _extract_periods(cfg, defaults=(12, 26))
    times = [str(t) for t in df["time"].tolist()]
    close = df["close"].astype(float)

    series_list: List[IndicatorSeriesOutput] = []
    for idx, period in enumerate(periods):
        ema = _ema_series(close, period)
        color = _EMA_COLORS[idx % len(_EMA_COLORS)]
        series_list.append(
            IndicatorSeriesOutput(
                key=f"ema_{period}",
                label=f"EMA{period}",
                series_type="line",
                color=color,
                line_width=2,
                line_style="solid",
                data=_to_line_points(times, ema.tolist()),
            )
        )

    return IndicatorResult(
        id="ema",
        name="EMA",
        overlay=True,
        pane_group=None,
        series=series_list,
        markers=[],
        reference_lines=[],
    )


def compute_supertrend(df: Any, params: Optional[Dict[str, Any]] = None) -> IndicatorResult:
    """
    計算超級趨勢線（Supertrend，預設 period=10, multiplier=3）。

    於主圖輸出上升綠線（supertrend_up）、下降紅線（supertrend_down），
    並在趨勢翻轉當根 K 棒產生買進／賣出箭頭 markers。
    """
    cfg = params or {}
    period = max(2, int(cfg.get("period", 10)))
    multiplier = max(0.5, float(cfg.get("multiplier", 3.0)))

    times = [str(t) for t in df["time"].tolist()]
    high = df["high"].astype(float).to_numpy()
    low = df["low"].astype(float).to_numpy()
    close = df["close"].astype(float).to_numpy()
    n = len(times)

    if n == 0:
        return IndicatorResult(
            id="supertrend",
            name=f"Supertrend ({period}, {multiplier:g})",
            overlay=True,
            pane_group=None,
            series=[],
            markers=[],
            reference_lines=[],
        )

    prev_close = np.roll(close, 1)
    prev_close[0] = close[0]
    tr = np.maximum.reduce(
        [
            high - low,
            np.abs(high - prev_close),
            np.abs(low - prev_close),
        ]
    )
    atr = _wilder_rma(tr, period)
    hl2 = (high + low) / 2.0

    basic_upper = hl2 + multiplier * atr
    basic_lower = hl2 - multiplier * atr

    final_upper = np.full(n, np.nan, dtype=float)
    final_lower = np.full(n, np.nan, dtype=float)
    direction = np.zeros(n, dtype=int)  # 1 = 多頭上升，-1 = 空頭下降
    up_line = np.full(n, np.nan, dtype=float)
    down_line = np.full(n, np.nan, dtype=float)
    markers: List[IndicatorMarker] = []

    first_valid = -1
    for i in range(n):
        if np.isfinite(atr[i]):
            first_valid = i
            break

    if first_valid != -1:
        final_upper[first_valid] = basic_upper[first_valid]
        final_lower[first_valid] = basic_lower[first_valid]
        direction[first_valid] = 1 if close[first_valid] >= hl2[first_valid] else -1
        if direction[first_valid] == 1:
            up_line[first_valid] = final_lower[first_valid]
        else:
            down_line[first_valid] = final_upper[first_valid]

        for i in range(first_valid + 1, n):
            prev_fu = final_upper[i - 1]
            prev_fl = final_lower[i - 1]

            if basic_upper[i] < prev_fu or close[i - 1] > prev_fu:
                final_upper[i] = basic_upper[i]
            else:
                final_upper[i] = prev_fu

            if basic_lower[i] > prev_fl or close[i - 1] < prev_fl:
                final_lower[i] = basic_lower[i]
            else:
                final_lower[i] = prev_fl

            prev_dir = direction[i - 1]
            if prev_dir == 1:
                if close[i] < final_lower[i]:
                    direction[i] = -1
                else:
                    direction[i] = 1
            else:
                if close[i] > final_upper[i]:
                    direction[i] = 1
                else:
                    direction[i] = -1

            if direction[i] == 1:
                up_line[i] = final_lower[i]
                if prev_dir == -1:
                    markers.append(
                        IndicatorMarker(
                            time=times[i],
                            position="belowBar",
                            color="#10B981",
                            shape="arrowUp",
                            text="翻多",
                        )
                    )
            else:
                down_line[i] = final_upper[i]
                if prev_dir == 1:
                    markers.append(
                        IndicatorMarker(
                            time=times[i],
                            position="aboveBar",
                            color="#F43F5E",
                            shape="arrowDown",
                            text="翻空",
                        )
                    )

    return IndicatorResult(
        id="supertrend",
        name=f"Supertrend ({period}, {multiplier:g})",
        overlay=True,
        pane_group=None,
        series=[
            IndicatorSeriesOutput(
                key="supertrend_up",
                label="Supertrend 多頭",
                series_type="line",
                color="#10B981",
                line_width=2,
                line_style="solid",
                data=_to_line_points(times, up_line.tolist()),
            ),
            IndicatorSeriesOutput(
                key="supertrend_down",
                label="Supertrend 空頭",
                series_type="line",
                color="#F43F5E",
                line_width=2,
                line_style="solid",
                data=_to_line_points(times, down_line.tolist()),
            ),
        ],
        markers=markers,
        reference_lines=[],
    )


def compute_macd(df: Any, params: Optional[Dict[str, Any]] = None) -> IndicatorResult:
    """計算 MACD（副圖，預設 12 / 26 / 9，含 DIF、DEA 折線與正負配色柱狀體）。"""
    cfg = params or {}
    fast = max(2, int(cfg.get("fast", 12)))
    slow = max(fast + 1, int(cfg.get("slow", 26)))
    signal = max(2, int(cfg.get("signal", 9)))

    times = [str(t) for t in df["time"].tolist()]
    close = df["close"].astype(float)

    ema_fast = close.ewm(span=fast, adjust=False).mean()
    ema_slow = close.ewm(span=slow, adjust=False).mean()
    dif = ema_fast - ema_slow
    dea = dif.ewm(span=signal, adjust=False).mean()
    hist = dif - dea

    # 暖機期遮罩，確保數值收斂
    warmup = slow - 1
    dif_list = dif.tolist()
    dea_list = dea.tolist()
    hist_list = hist.tolist()

    hist_points: List[IndicatorHistogramPoint] = []
    prev_h: Optional[float] = None
    for idx, t in enumerate(times):
        if idx < warmup:
            dif_list[idx] = np.nan
            dea_list[idx] = np.nan
            hist_points.append(IndicatorHistogramPoint(time=t, value=None, color=None))
            continue

        raw_h = hist_list[idx]
        if raw_h is None or not math.isfinite(float(raw_h)):
            hist_points.append(IndicatorHistogramPoint(time=t, value=None, color=None))
            continue

        h_val = round(float(raw_h), 4)
        if h_val >= 0:
            color = "#10B981" if (prev_h is None or h_val >= prev_h) else "rgba(16, 185, 129, 0.45)"
        else:
            color = "#F43F5E" if (prev_h is None or h_val <= prev_h) else "rgba(244, 63, 94, 0.45)"
        hist_points.append(IndicatorHistogramPoint(time=t, value=h_val, color=color))
        prev_h = h_val

    return IndicatorResult(
        id="macd",
        name=f"MACD ({fast}, {slow}, {signal})",
        overlay=False,
        pane_group="macd",
        series=[
            IndicatorSeriesOutput(
                key="macd_hist",
                label="柱狀體",
                series_type="histogram",
                color="#10B981",
                line_width=1,
                line_style="solid",
                data=hist_points,
            ),
            IndicatorSeriesOutput(
                key="macd_dif",
                label="DIF",
                series_type="line",
                color="#38BDF8",
                line_width=2,
                line_style="solid",
                data=_to_line_points(times, dif_list),
            ),
            IndicatorSeriesOutput(
                key="macd_dea",
                label="DEA",
                series_type="line",
                color="#F59E0B",
                line_width=2,
                line_style="solid",
                data=_to_line_points(times, dea_list),
            ),
        ],
        markers=[],
        reference_lines=[0.0],
    )


def compute_rsi(df: Any, params: Optional[Dict[str, Any]] = None) -> IndicatorResult:
    """計算相對強弱指標 RSI（副圖，預設 14，採用 Wilder RMA 平滑，附 70／30 參考線）。"""
    cfg = params or {}
    period = max(2, int(cfg.get("period", 14)))

    times = [str(t) for t in df["time"].tolist()]
    close = df["close"].astype(float).to_numpy()
    n = len(close)
    rsi = np.full(n, np.nan, dtype=float)

    if n > period:
        delta = np.diff(close, prepend=np.nan)
        gains = np.where(np.isfinite(delta), np.maximum(delta, 0.0), np.nan)
        losses = np.where(np.isfinite(delta), np.maximum(-delta, 0.0), np.nan)

        avg_gain = _wilder_rma(gains, period)
        avg_loss = _wilder_rma(losses, period)

        for i in range(n):
            ag = avg_gain[i]
            al = avg_loss[i]
            if not (np.isfinite(ag) and np.isfinite(al)):
                continue
            if al == 0.0 and ag == 0.0:
                rsi[i] = 50.0
            elif al == 0.0:
                rsi[i] = 100.0
            else:
                rs = ag / al
                rsi[i] = 100.0 - (100.0 / (1.0 + rs))

    return IndicatorResult(
        id="rsi",
        name=f"RSI ({period})",
        overlay=False,
        pane_group="rsi",
        series=[
            IndicatorSeriesOutput(
                key=f"rsi_{period}",
                label=f"RSI({period})",
                series_type="line",
                color="#A855F7",
                line_width=2,
                line_style="solid",
                data=_to_line_points(times, rsi.tolist(), digits=2),
            )
        ],
        markers=[],
        reference_lines=[70.0, 30.0],
    )


def compute_kd(df: Any, params: Optional[Dict[str, Any]] = None) -> IndicatorResult:
    """計算隨機指標 KD（副圖，預設 period=9, k_smooth=3, d_smooth=3，附 80／20 參考線）。"""
    cfg = params or {}
    period = max(2, int(cfg.get("period", 9)))
    k_smooth = max(1, int(cfg.get("k_smooth", 3)))
    d_smooth = max(1, int(cfg.get("d_smooth", 3)))

    times = [str(t) for t in df["time"].tolist()]
    high = df["high"].astype(float)
    low = df["low"].astype(float)
    close = df["close"].astype(float)
    n = len(times)

    low_min = low.rolling(window=period, min_periods=period).min().to_numpy()
    high_max = high.rolling(window=period, min_periods=period).max().to_numpy()
    close_arr = close.to_numpy()

    k_vals = np.full(n, np.nan, dtype=float)
    d_vals = np.full(n, np.nan, dtype=float)

    prev_k = 50.0
    prev_d = 50.0
    k_weight = 1.0 / float(k_smooth)
    d_weight = 1.0 / float(d_smooth)

    for i in range(n):
        if not (np.isfinite(low_min[i]) and np.isfinite(high_max[i])):
            continue
        denom = high_max[i] - low_min[i]
        if denom <= 0:
            rsv = 50.0
        else:
            rsv = ((close_arr[i] - low_min[i]) / denom) * 100.0
            rsv = float(np.clip(rsv, 0.0, 100.0))

        curr_k = (1.0 - k_weight) * prev_k + k_weight * rsv
        curr_d = (1.0 - d_weight) * prev_d + d_weight * curr_k
        k_vals[i] = curr_k
        d_vals[i] = curr_d
        prev_k = curr_k
        prev_d = curr_d

    return IndicatorResult(
        id="kd",
        name=f"KD ({period}, {k_smooth}, {d_smooth})",
        overlay=False,
        pane_group="kd",
        series=[
            IndicatorSeriesOutput(
                key="kd_k",
                label=f"K({period})",
                series_type="line",
                color="#38BDF8",
                line_width=2,
                line_style="solid",
                data=_to_line_points(times, k_vals.tolist(), digits=2),
            ),
            IndicatorSeriesOutput(
                key="kd_d",
                label=f"D({period})",
                series_type="line",
                color="#F59E0B",
                line_width=2,
                line_style="solid",
                data=_to_line_points(times, d_vals.tolist(), digits=2),
            ),
        ],
        markers=[],
        reference_lines=[80.0, 20.0],
    )


_BUILTIN_HANDLERS: Dict[str, Callable[[Any, Optional[Dict[str, Any]]], IndicatorResult]] = {
    "sma": compute_sma,
    "ema": compute_ema,
    "supertrend": compute_supertrend,
    "macd": compute_macd,
    "rsi": compute_rsi,
    "kd": compute_kd,
}


def list_all_indicators(custom_dir: Optional[Path] = None) -> List[IndicatorMetadata]:
    """回傳所有內建 6 大指標與自動掃描到的自訂外掛指標中繼資料。"""
    custom_meta = list_custom_indicator_metadata(custom_dir=custom_dir)
    return list(BUILTIN_INDICATORS_META) + custom_meta


def compute_indicators(
    bars: Sequence[OHLCVBar],
    requests: Sequence[IndicatorRequestItem],
    custom_dir: Optional[Path] = None,
) -> List[IndicatorResult]:
    """
    批次計算所要求的內建與自訂技術指標。

    單一指標若找不到或計算例外，會紀錄警告並略過，不影響同批次其他指標回傳。
    """
    if not requests or not bars:
        return []

    df = bars_to_dataframe(bars)
    custom_plugins = discover_custom_indicators(custom_dir=custom_dir)
    results: List[IndicatorResult] = []

    for req in requests:
        ind_id = (req.id or "").strip().lower()
        params = req.params or {}

        if ind_id in _BUILTIN_HANDLERS:
            try:
                results.append(_BUILTIN_HANDLERS[ind_id](df, params))
            except Exception as exc:
                logger.warning("計算內建指標 %s 失敗：%s", ind_id, exc)
            continue

        # 查詢自訂外掛（相容原始大小寫或小寫）
        plugin = custom_plugins.get(req.id) or custom_plugins.get(ind_id) or get_custom_indicator(req.id, custom_dir)
        if plugin is not None:
            try:
                results.append(plugin.compute(df, params))
            except Exception as exc:
                logger.warning("計算自訂指標 %s 失敗：%s", req.id, exc)
        else:
            logger.debug("查無指標 ID：%s", req.id)

    return results
