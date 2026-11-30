from __future__ import annotations

from fastapi import APIRouter, HTTPException

from app.models.schemas import (
    DrawingsSaveResponse,
    SymbolDrawingsState,
    WatchlistSaveResponse,
    WatchlistState,
)
from app.services.gdrive_sync import get_sync_service

router = APIRouter(prefix="/api", tags=["state"])


@router.get("/watchlist", response_model=WatchlistState)
def get_watchlist() -> WatchlistState:
    """讀取本機自選股與偏好設定（若尚未建立則自動依預設清單初始化）。"""
    sync_service = get_sync_service()
    return sync_service.state_store.load_watchlist()


@router.put("/watchlist", response_model=WatchlistSaveResponse)
def save_watchlist(payload: WatchlistState) -> WatchlistSaveResponse:
    """立即寫入本機自選股清單，並於已連結 Google 雲端硬碟時嘗試自動推送同步。"""
    sync_service = get_sync_service()
    try:
        saved = sync_service.state_store.save_watchlist(payload, mark_dirty=True)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    sync_triggered, conflict = sync_service.try_auto_push("watchlist")
    return WatchlistSaveResponse(
        state=saved,
        sync_triggered=sync_triggered,
        conflict=conflict,
    )


@router.get("/drawings/{symbol}", response_model=SymbolDrawingsState)
def get_drawings(symbol: str) -> SymbolDrawingsState:
    """讀取指定股票代碼的本機畫線設定（趨勢線、斐波那契、FRVP）。"""
    sync_service = get_sync_service()
    try:
        return sync_service.state_store.load_drawings(symbol)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.put("/drawings/{symbol}", response_model=DrawingsSaveResponse)
def save_drawings(symbol: str, payload: SymbolDrawingsState) -> DrawingsSaveResponse:
    """立即寫入指定股票的畫線資料至本機，並於已連結 Google 雲端硬碟時嘗試自動推送同步。"""
    sync_service = get_sync_service()
    try:
        saved = sync_service.state_store.save_drawings(symbol, payload, mark_dirty=True)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    sync_triggered, conflict = sync_service.try_auto_push(
        "drawings", symbol=saved.symbol
    )
    return DrawingsSaveResponse(
        state=saved,
        sync_triggered=sync_triggered,
        conflict=conflict,
    )
