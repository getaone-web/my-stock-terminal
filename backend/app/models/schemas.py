from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional, Union
from pydantic import BaseModel, Field

MarketType = Literal["TW", "US"]
TimeframeType = Literal["1d", "1wk", "1mo"]
DrawingType = Literal["trendline", "fibonacci", "frvp"]
ThemeType = Literal["dark", "light"]
ColorModeType = Literal["tw_red_up", "us_green_up", "by_market"]
SyncStateType = Literal[
    "idle",
    "syncing",
    "synced",
    "conflict",
    "offline",
    "unconfigured",
    "auth_expired",
    "error",
]


# ========================
# 搜尋與報價
# ========================


class SearchResultItem(BaseModel):
    symbol: str
    name: str
    market: MarketType
    exchange: str = ""


class SearchResponse(BaseModel):
    results: List[SearchResultItem] = Field(default_factory=list)


class QuoteItem(BaseModel):
    symbol: str
    name: str
    market: MarketType
    price: Optional[float] = None
    previous_close: Optional[float] = None
    change: Optional[float] = None
    change_percent: Optional[float] = None
    volume: Optional[float] = None
    currency: str = "TWD"
    market_open: bool = False
    market_status_label: str = "休市中"
    source: str = "cache"
    stale: bool = False
    cached_at: Optional[str] = None
    updated_at: str


class QuotesResponse(BaseModel):
    quotes: List[QuoteItem] = Field(default_factory=list)
    tw_market_open: bool = False
    us_market_open: bool = False
    any_market_open: bool = False
    server_time: str


# ========================
# K 線、技術指標與成交量分佈圖
# ========================


class OHLCVBar(BaseModel):
    time: str  # YYYY-MM-DD
    open: float
    high: float
    low: float
    close: float
    volume: float


class OHLCVResponse(BaseModel):
    symbol: str
    name: str = ""
    market: MarketType
    timeframe: TimeframeType
    bars: List[OHLCVBar] = Field(default_factory=list)
    source: str = "yfinance"
    stale: bool = False
    cached_at: Optional[str] = None


class IndicatorMetadata(BaseModel):
    id: str
    name: str
    description: str
    category: Literal["builtin", "custom"]
    overlay: bool
    default_params: Dict[str, Any] = Field(default_factory=dict)


class IndicatorListResponse(BaseModel):
    indicators: List[IndicatorMetadata] = Field(default_factory=list)


class IndicatorRequestItem(BaseModel):
    id: str
    params: Dict[str, Any] = Field(default_factory=dict)


class IndicatorComputeRequest(BaseModel):
    symbol: str
    timeframe: TimeframeType = "1d"
    period: str = "2y"
    indicators: List[IndicatorRequestItem] = Field(default_factory=list)


class IndicatorLinePoint(BaseModel):
    time: str
    value: Optional[float] = None


class IndicatorHistogramPoint(BaseModel):
    time: str
    value: Optional[float] = None
    color: Optional[str] = None


class IndicatorMarker(BaseModel):
    time: str
    position: Literal["aboveBar", "belowBar"]
    color: str
    shape: Literal["arrowUp", "arrowDown", "circle"]
    text: str


class IndicatorSeriesOutput(BaseModel):
    key: str
    label: str
    series_type: Literal["line", "histogram"]
    color: str
    line_width: int = 2
    line_style: Literal["solid", "dashed"] = "solid"
    data: List[Union[IndicatorHistogramPoint, IndicatorLinePoint]] = Field(default_factory=list)


class IndicatorResult(BaseModel):
    id: str
    name: str
    overlay: bool
    pane_group: Optional[str] = None
    series: List[IndicatorSeriesOutput] = Field(default_factory=list)
    markers: List[IndicatorMarker] = Field(default_factory=list)
    reference_lines: List[float] = Field(default_factory=list)


class IndicatorComputeResponse(BaseModel):
    symbol: str
    timeframe: TimeframeType
    results: List[IndicatorResult] = Field(default_factory=list)


class VolumeProfileRequest(BaseModel):
    symbol: str
    timeframe: TimeframeType = "1d"
    period: str = "2y"
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    num_bins: int = Field(default=48, ge=10, le=120)


class VolumeProfileBin(BaseModel):
    price_low: float
    price_high: float
    price_mid: float
    up_volume: float
    down_volume: float
    total_volume: float


class VolumeProfileResponse(BaseModel):
    bins: List[VolumeProfileBin] = Field(default_factory=list)
    poc_price: float = 0.0
    vah_price: float = 0.0
    val_price: float = 0.0
    max_volume: float = 0.0
    total_volume: float = 0.0


# ========================
# 基本面與新聞
# ========================


class FundamentalData(BaseModel):
    symbol: str
    name: str
    market: MarketType
    currency: str = "TWD"
    pe_ratio: Optional[float] = None
    forward_pe: Optional[float] = None
    eps: Optional[float] = None
    market_cap: Optional[float] = None
    revenue_growth: Optional[float] = None  # 小數比例，例如 0.342 代表 +34.2%
    dividend_yield: Optional[float] = None  # 小數比例，例如 0.025 代表 2.5%
    fifty_two_week_high: Optional[float] = None
    fifty_two_week_low: Optional[float] = None
    sector: Optional[str] = None
    industry: Optional[str] = None
    source: str = "yfinance"
    stale: bool = False
    cached_at: Optional[str] = None


class NewsItem(BaseModel):
    title: str
    publisher: str
    link: str
    published_at: str
    summary: str = ""
    source: str = "rss"


class NewsResponse(BaseModel):
    symbol: str
    items: List[NewsItem] = Field(default_factory=list)
    stale: bool = False
    cached_at: Optional[str] = None


# ========================
# 自選股、畫線與 Google Drive 同步
# ========================


class WatchlistItem(BaseModel):
    symbol: str
    name: str
    market: MarketType
    added_at: str
    sort_order: int = 0


class UserPreferences(BaseModel):
    theme: ThemeType = "dark"
    color_mode: ColorModeType = "by_market"
    polling_interval_sec: int = 45
    default_timeframe: TimeframeType = "1d"
    right_panel_open: bool = True


class WatchlistState(BaseModel):
    version: int = 1
    updated_at: str
    device_id: str
    items: List[WatchlistItem] = Field(default_factory=list)
    deleted_symbols: Dict[str, str] = Field(default_factory=dict)
    preferences: UserPreferences = Field(default_factory=UserPreferences)


class WatchlistSaveResponse(BaseModel):
    state: WatchlistState
    sync_triggered: bool = False
    conflict: Optional["SyncConflictInfo"] = None


class DrawingPoint(BaseModel):
    time: str  # YYYY-MM-DD
    price: float


class DrawingObject(BaseModel):
    id: str
    type: DrawingType
    points: List[DrawingPoint] = Field(default_factory=list)
    color: str = "#38BDF8"
    line_width: int = 2
    extend_right: bool = False
    label: Optional[str] = None
    fib_levels: List[float] = Field(
        default_factory=lambda: [0.0, 0.236, 0.382, 0.5, 0.618, 0.786, 1.0]
    )
    num_bins: int = 48
    created_at: str
    updated_at: str


class SymbolDrawingsState(BaseModel):
    symbol: str
    version: int = 1
    updated_at: str
    device_id: str
    drawings: List[DrawingObject] = Field(default_factory=list)
    deleted_ids: Dict[str, str] = Field(default_factory=dict)


class DrawingsSaveResponse(BaseModel):
    state: SymbolDrawingsState
    sync_triggered: bool = False
    conflict: Optional["SyncConflictInfo"] = None


class SyncConflictInfo(BaseModel):
    target: Literal["watchlist", "drawings"]
    symbol: Optional[str] = None
    local_updated_at: str
    remote_updated_at: str
    local_count: int = 0
    remote_count: int = 0
    message: str


class SyncStatusResponse(BaseModel):
    credentials_exists: bool = False
    authenticated: bool = False
    sync_state: SyncStateType = "unconfigured"
    folder_path: str = "投資 / 股票市場"
    folder_id: Optional[str] = None
    last_synced_at: Optional[str] = None
    pending_conflicts: List[SyncConflictInfo] = Field(default_factory=list)
    message: str = "尚未設定 Google 雲端硬碟憑證，目前以純本機模式運作。"


class SyncActionResponse(BaseModel):
    synced_files: List[str] = Field(default_factory=list)
    conflicts: List[SyncConflictInfo] = Field(default_factory=list)
    status: SyncStatusResponse


class SyncAuthResponse(BaseModel):
    authenticated: bool
    message: str
    status: SyncStatusResponse


class SyncResolveRequest(BaseModel):
    target: Literal["watchlist", "drawings"]
    symbol: Optional[str] = None
    strategy: Literal["merge", "keep_local", "use_remote"] = "merge"


class SyncResolveResponse(BaseModel):
    resolved: bool
    status: SyncStatusResponse


WatchlistSaveResponse.model_rebuild()
DrawingsSaveResponse.model_rebuild()
