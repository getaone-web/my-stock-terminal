from __future__ import annotations

from fastapi import APIRouter, HTTPException

from app.models.schemas import (
    IndicatorComputeRequest,
    IndicatorComputeResponse,
    IndicatorListResponse,
    VolumeProfileRequest,
    VolumeProfileResponse,
)
from app.services.indicator_engine import compute_indicators, list_all_indicators
from app.services.ohlcv_service import get_ohlcv
from app.services.volume_profile import compute_volume_profile

router = APIRouter(prefix="/api", tags=["indicators"])


@router.get("/indicators/list", response_model=IndicatorListResponse, summary="列出可用技術指標（含自訂外掛）")
def api_list_indicators() -> IndicatorListResponse:
    """回傳內建 6 大指標與 `backend/custom_indicators/` 自動掃描到的自訂外掛指標清單。"""
    return IndicatorListResponse(indicators=list_all_indicators())


@router.post("/indicators/compute", response_model=IndicatorComputeResponse, summary="計算指定個股之技術指標")
def api_compute_indicators(req: IndicatorComputeRequest) -> IndicatorComputeResponse:
    """依據指定股票與 K 線週期，批次計算所選的內建及自訂技術指標。"""
    cleaned = req.symbol.strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="請提供有效的股票代碼。")

    ohlcv = get_ohlcv(cleaned, timeframe=req.timeframe, period=req.period)
    if not ohlcv.bars:
        return IndicatorComputeResponse(
            symbol=ohlcv.symbol,
            timeframe=req.timeframe,
            results=[],
        )

    results = compute_indicators(ohlcv.bars, req.indicators)
    return IndicatorComputeResponse(
        symbol=ohlcv.symbol,
        timeframe=req.timeframe,
        results=results,
    )


@router.post("/volume-profile", response_model=VolumeProfileResponse, summary="計算區間成交量分佈圖（FRVP / VRVP）")
def api_compute_volume_profile(req: VolumeProfileRequest) -> VolumeProfileResponse:
    """依據指定時間區間計算 48 價位分層成交量分佈、POC 與 70% 價值區間（VAH / VAL）。"""
    cleaned = req.symbol.strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="請提供有效的股票代碼。")

    ohlcv = get_ohlcv(cleaned, timeframe=req.timeframe, period=req.period)
    if not ohlcv.bars:
        return VolumeProfileResponse()

    return compute_volume_profile(
        ohlcv.bars,
        start_time=req.start_time,
        end_time=req.end_time,
        num_bins=req.num_bins,
    )
