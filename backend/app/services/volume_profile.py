from __future__ import annotations

import math
from typing import List, Optional, Sequence

from app.models.schemas import OHLCVBar, VolumeProfileBin, VolumeProfileResponse


def compute_volume_profile(
    bars: Sequence[OHLCVBar],
    start_time: Optional[str] = None,
    end_time: Optional[str] = None,
    num_bins: int = 48,
) -> VolumeProfileResponse:
    """
    計算固定範圍（FRVP）或指定區間的成交量分佈（Volume Profile）。

    演算法規格：
    1. 依 `start_time` / `end_time`（YYYY-MM-DD）篩選區間內 K 棒（若起訖順序顛倒自動交換）。
    2. 將區間價格範圍 `[min(low), max(high)]` 等分為 `num_bins`（預設 48，範圍 10–120）個價位分層。
    3. 依每根 K 棒 `[low, high]` 與各分層的重疊比例，按比例將成交量分配至 `up_volume`（收 >= 開）
       或 `down_volume`（收 < 開），確保所有分層成交量總和嚴格等於區間總成交量。
    4. 計算最大成交量控制價位 `poc_price`（Point of Control），並從 POC 向兩側擴張至累積達 70%
       總成交量，求得價值區間上緣 `vah_price` 與下緣 `val_price`。
    """
    bins_count = max(10, min(120, int(num_bins)))
    if not bars:
        return VolumeProfileResponse()

    # 正規化起訖時間（支援使用者由右向左拖曳繪製 FRVP）
    s_time = start_time.strip()[:10] if start_time else None
    e_time = end_time.strip()[:10] if end_time else None
    if s_time and e_time and s_time > e_time:
        s_time, e_time = e_time, s_time

    scoped: List[OHLCVBar] = []
    for bar in bars:
        if s_time and bar.time < s_time:
            continue
        if e_time and bar.time > e_time:
            continue
        if bar.volume < 0 or not math.isfinite(bar.volume):
            continue
        scoped.append(bar)

    if not scoped:
        return VolumeProfileResponse()

    total_bar_volume = sum(float(b.volume) for b in scoped)
    if total_bar_volume <= 0:
        return VolumeProfileResponse()

    min_price = min(float(b.low) for b in scoped)
    max_price = max(float(b.high) for b in scoped)

    # 處理全區間價格完全一致（例如一字鎖漲停）的退化邊界
    if max_price <= min_price:
        pad = max(min_price * 0.001, 0.01)
        min_price = max(0.0, min_price - pad)
        max_price = max_price + pad

    price_span = max_price - min_price
    bin_size = price_span / float(bins_count)

    up_volumes = [0.0] * bins_count
    down_volumes = [0.0] * bins_count

    for bar in scoped:
        vol = float(bar.volume)
        if vol <= 0:
            continue

        is_up = float(bar.close) >= float(bar.open)
        b_low = float(bar.low)
        b_high = float(bar.high)

        if b_high <= b_low:
            # 一字線（high == low）全量歸入所屬單一分層
            idx = int((b_low - min_price) / bin_size)
            idx = max(0, min(bins_count - 1, idx))
            if is_up:
                up_volumes[idx] += vol
            else:
                down_volumes[idx] += vol
            continue

        bar_range = b_high - b_low
        start_idx = max(0, min(bins_count - 1, int(math.floor((b_low - min_price) / bin_size))))
        end_idx = max(0, min(bins_count - 1, int(math.floor((b_high - min_price) / bin_size))))

        allocated_ratio = 0.0
        for i in range(start_idx, end_idx + 1):
            bin_low = min_price + i * bin_size
            bin_high = max_price if i == bins_count - 1 else (min_price + (i + 1) * bin_size)
            overlap = max(0.0, min(b_high, bin_high) - max(b_low, bin_low))
            if overlap <= 0.0:
                continue
            ratio = overlap / bar_range
            allocated_ratio += ratio
            share = vol * ratio
            if is_up:
                up_volumes[i] += share
            else:
                down_volumes[i] += share

        # 極端浮點誤差補償（若完全落於邊界外）
        if allocated_ratio == 0.0:
            idx = max(0, min(bins_count - 1, start_idx))
            if is_up:
                up_volumes[idx] += vol
            else:
                down_volumes[idx] += vol

    bins: List[VolumeProfileBin] = []
    totals: List[float] = []
    for i in range(bins_count):
        bin_low = min_price + i * bin_size
        bin_high = max_price if i == bins_count - 1 else (min_price + (i + 1) * bin_size)
        bin_mid = (bin_low + bin_high) / 2.0
        up_v = up_volumes[i]
        down_v = down_volumes[i]
        tot_v = up_v + down_v
        totals.append(tot_v)
        bins.append(
            VolumeProfileBin(
                price_low=round(bin_low, 4),
                price_high=round(bin_high, 4),
                price_mid=round(bin_mid, 4),
                up_volume=round(up_v, 4),
                down_volume=round(down_v, 4),
                total_volume=round(tot_v, 4),
            )
        )

    total_volume = sum(totals)
    if total_volume <= 0:
        return VolumeProfileResponse()

    # 尋找最大成交量分層（POC）
    poc_idx = max(range(bins_count), key=lambda idx: totals[idx])
    poc_price = bins[poc_idx].price_mid
    max_volume = bins[poc_idx].total_volume

    # 計算 70% 價值區間（Value Area: VAH / VAL）
    target_volume = total_volume * 0.70
    va_low_idx = poc_idx
    va_high_idx = poc_idx
    accumulated = totals[poc_idx]

    while accumulated < target_volume and (va_low_idx > 0 or va_high_idx < bins_count - 1):
        can_go_up = va_high_idx + 1 < bins_count
        can_go_down = va_low_idx - 1 >= 0

        up_vol = totals[va_high_idx + 1] if can_go_up else -1.0
        down_vol = totals[va_low_idx - 1] if can_go_down else -1.0

        if can_go_up and up_vol >= down_vol:
            va_high_idx += 1
            accumulated += totals[va_high_idx]
        elif can_go_down:
            va_low_idx -= 1
            accumulated += totals[va_low_idx]
        else:  # pragma: no cover
            break

    val_price = bins[va_low_idx].price_low
    vah_price = bins[va_high_idx].price_high

    return VolumeProfileResponse(
        bins=bins,
        poc_price=round(poc_price, 4),
        vah_price=round(vah_price, 4),
        val_price=round(val_price, 4),
        max_volume=round(max_volume, 4),
        total_volume=round(total_volume, 4),
    )
