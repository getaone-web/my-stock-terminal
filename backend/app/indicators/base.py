from __future__ import annotations

import math
from abc import ABC, abstractmethod
from typing import Any, Dict, Iterable, List, Literal, Optional, Sequence

from app.models.schemas import (
    IndicatorLinePoint,
    IndicatorMetadata,
    IndicatorResult,
)


class BaseIndicator(ABC):
    """
    技術指標與自訂 Pine Script 轉譯外掛的標準抽象基底類別。

    所有放置於 `backend/custom_indicators/*.py` 的自訂指標，
    只需繼承本類別並設定類別屬性與實作 `compute(df, params)`，
    系統便會自動掃描註冊並呈現在前端「自訂指標」選單中。
    """

    id: str = ""
    name: str = ""
    description: str = ""
    category: Literal["builtin", "custom"] = "custom"
    overlay: bool = True
    pane_group: Optional[str] = None
    default_params: Dict[str, Any] = {}

    def get_metadata(self) -> IndicatorMetadata:
        """回傳指標中繼資料，供前端渲染設定面板與參數輸入框。"""
        return IndicatorMetadata(
            id=self.id,
            name=self.name,
            description=self.description,
            category=self.category,
            overlay=self.overlay,
            default_params=dict(self.default_params),
        )

    def merge_params(self, params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """將前端傳入的參數與預設參數合併，忽略空值。"""
        merged: Dict[str, Any] = dict(self.default_params)
        if params:
            for k, v in params.items():
                if v is not None:
                    merged[k] = v
        return merged

    @staticmethod
    def build_line_points(
        times: Sequence[str],
        values: Iterable[Any],
        digits: int = 4,
    ) -> List[IndicatorLinePoint]:
        """將時間序列與數值序列安全轉為 IndicatorLinePoint 清單（NaN/Inf 轉為 None）。"""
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

    @abstractmethod
    def compute(
        self,
        df: Any,
        params: Optional[Dict[str, Any]] = None,
    ) -> IndicatorResult:
        """
        依據歷史 K 線 DataFrame 計算指標輸出。

        傳入 `df` 固定包含欄位：`time`, `open`, `high`, `low`, `close`, `volume`
        （按日期由舊到新嚴格遞增排列）。
        """
        raise NotImplementedError
