from __future__ import annotations

from typing import Literal, Optional

from fastapi import APIRouter, HTTPException, Query

from app.models.schemas import (
    SyncActionResponse,
    SyncAuthResponse,
    SyncResolveRequest,
    SyncResolveResponse,
    SyncStatusResponse,
)
from app.services.gdrive_sync import get_sync_service

router = APIRouter(prefix="/api/sync", tags=["sync"])


@router.get("/status", response_model=SyncStatusResponse)
def get_sync_status() -> SyncStatusResponse:
    """查詢目前 Google 雲端硬碟憑證、授權、同步與未解決衝突狀態。"""
    return get_sync_service().get_status()


@router.post("/auth", response_model=SyncAuthResponse)
def authenticate_google_drive() -> SyncAuthResponse:
    """啟動本機 Google OAuth 桌面授權流程，登入完成後自動定位雲端同步資料夾。"""
    return get_sync_service().authenticate()


@router.post("/pull", response_model=SyncActionResponse)
def pull_from_google_drive() -> SyncActionResponse:
    """從 Google 雲端硬碟拉取最新版自選股與畫線；若兩端皆有修改則回報衝突不覆蓋。"""
    return get_sync_service().pull()


@router.post("/push", response_model=SyncActionResponse)
def push_to_google_drive(
    target: Optional[Literal["watchlist", "drawings"]] = Query(
        default=None,
        description="選填：僅推送 watchlist 或 drawings；省略則推送所有本機有變更的檔案。",
    ),
    symbol: Optional[str] = Query(
        default=None,
        description="選填：當 target=drawings 時可指定單一股票代碼（例如 2330.TW）。",
    ),
) -> SyncActionResponse:
    """將本機修改推送至 Google 雲端硬碟（上傳前執行樂觀鎖檢查，防止覆蓋其他電腦修改）。"""
    try:
        return get_sync_service().push(target=target, symbol=symbol)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/resolve", response_model=SyncResolveResponse)
def resolve_sync_conflict(payload: SyncResolveRequest) -> SyncResolveResponse:
    """依使用者選擇的策略（merge / keep_local / use_remote）解決同步衝突並完成雙向更新。"""
    try:
        return get_sync_service().resolve_conflict(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
