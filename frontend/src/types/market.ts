export type MarketType = 'TW' | 'US';
export type ExtendedSessionType = 'PRE_MKT' | 'POST_MKT';
export type TimeframeType = '1d' | '1wk' | '1mo';
export type DrawingType = 'trendline' | 'fibonacci' | 'frvp';
export type DrawingToolMode = 'select' | DrawingType;
export type ThemeType = 'dark' | 'light';
export type ColorModeType = 'tw_red_up' | 'us_green_up' | 'by_market';
export type SyncStateType =
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'conflict'
  | 'offline'
  | 'unconfigured'
  | 'auth_expired'
  | 'error';

export interface SearchResultItem {
  symbol: string;
  name: string;
  market: MarketType;
  exchange: string;
}

export interface SearchResponse {
  results: SearchResultItem[];
}

export interface QuoteItem {
  symbol: string;
  name: string;
  market: MarketType;
  price: number | null;
  previous_close: number | null;
  change: number | null;
  change_percent: number | null;
  volume: number | null;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  trade_date?: string | null;
  extended_session?: ExtendedSessionType | null;
  extended_price?: number | null;
  extended_change?: number | null;
  extended_change_percent?: number | null;
  extended_time?: string | null;
  currency: string;
  market_open: boolean;
  market_status_label: string;
  source: string;
  stale: boolean;
  cached_at: string | null;
  updated_at: string;
}

export interface QuotesResponse {
  quotes: QuoteItem[];
  tw_market_open: boolean;
  us_market_open: boolean;
  us_extended_open?: boolean;
  any_market_open: boolean;
  server_time: string;
}

export interface OHLCVBar {
  time: string; // YYYY-MM-DD
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface OHLCVResponse {
  symbol: string;
  name: string;
  market: MarketType;
  timeframe: TimeframeType;
  bars: OHLCVBar[];
  source: string;
  stale: boolean;
  cached_at: string | null;
  is_live?: boolean;
  updated_at?: string | null;
}

export interface IndicatorMetadata {
  id: string;
  name: string;
  description: string;
  category: 'builtin' | 'custom';
  overlay: boolean;
  default_params: Record<string, number>;
}

export interface IndicatorListResponse {
  indicators: IndicatorMetadata[];
}

export interface IndicatorRequestItem {
  id: string;
  params?: Record<string, number>;
}

export interface IndicatorLinePoint {
  time: string;
  value: number | null;
  color?: string;
}

export interface IndicatorMarker {
  time: string;
  position: 'aboveBar' | 'belowBar';
  color: string;
  shape: 'arrowUp' | 'arrowDown' | 'circle';
  text: string;
}

export interface IndicatorSeriesOutput {
  key: string;
  label: string;
  series_type: 'line' | 'histogram';
  color: string;
  line_width: number;
  line_style: 'solid' | 'dashed';
  data: IndicatorLinePoint[];
}

export interface IndicatorResult {
  id: string;
  name: string;
  overlay: boolean;
  pane_group?: string | null;
  series: IndicatorSeriesOutput[];
  markers: IndicatorMarker[];
  reference_lines: number[];
}

export interface IndicatorComputeResponse {
  symbol: string;
  timeframe: TimeframeType;
  results: IndicatorResult[];
}

export interface VolumeProfileBin {
  price_low: number;
  price_high: number;
  price_mid: number;
  up_volume: number;
  down_volume: number;
  total_volume: number;
}

export interface VolumeProfileData {
  bins: VolumeProfileBin[];
  poc_price: number;
  vah_price: number;
  val_price: number;
  max_volume: number;
  total_volume: number;
}

export interface FundamentalData {
  symbol: string;
  name: string;
  market: MarketType;
  currency: string;
  pe_ratio: number | null;
  forward_pe: number | null;
  eps: number | null;
  market_cap: number | null;
  revenue_growth: number | null;
  dividend_yield: number | null;
  fifty_two_week_high: number | null;
  fifty_two_week_low: number | null;
  sector: string | null;
  industry: string | null;
  source: string;
  stale: boolean;
  cached_at: string | null;
}

export interface NewsItem {
  title: string;
  publisher: string;
  link: string;
  published_at: string;
  summary: string;
  source: string;
}

export interface NewsResponse {
  symbol: string;
  items: NewsItem[];
  stale: boolean;
  cached_at: string | null;
}

export interface WatchlistItem {
  symbol: string;
  name: string;
  market: MarketType;
  added_at: string;
  sort_order: number;
}

export interface UserPreferences {
  theme: ThemeType;
  color_mode: ColorModeType;
  polling_interval_sec: number;
  default_timeframe: TimeframeType;
  right_panel_open: boolean;
  left_panel_compact?: boolean;
  watchlist_group_by_market?: boolean;
  watchlist_market_order?: 'TW_FIRST' | 'US_FIRST';
  proxy_worker_url?: string;
  show_cost_line?: boolean;
}

export interface HoldingPosition {
  symbol: string;
  shares: number;
  avg_cost: number;
  input_unit?: 'lots' | 'shares';
  note?: string;
  updated_at: string;
}

export interface SavedIndicatorConfig {
  id: string;
  enabled: boolean;
  params: Record<string, number>;
}

export interface WatchlistState {
  version: number;
  updated_at: string;
  device_id: string;
  items: WatchlistItem[];
  deleted_symbols: Record<string, string>;
  preferences: UserPreferences;
  holdings?: Record<string, HoldingPosition>;
  deleted_holdings?: Record<string, string>;
  indicators?: Record<string, SavedIndicatorConfig>;
  drawings_by_symbol?: Record<string, SymbolDrawingsState>;
}

export interface DrawingPoint {
  time: string;
  price: number;
}

export interface DrawingObject {
  id: string;
  type: DrawingType;
  points: DrawingPoint[];
  color: string;
  line_width: number;
  extend_right?: boolean;
  label?: string | null;
  fib_levels?: number[];
  num_bins?: number;
  created_at: string;
  updated_at: string;
}

export interface SymbolDrawingsState {
  symbol: string;
  version: number;
  updated_at: string;
  device_id: string;
  drawings: DrawingObject[];
  deleted_ids: Record<string, string>;
}

export interface SyncConflictInfo {
  target: 'watchlist' | 'drawings';
  symbol: string | null;
  local_updated_at: string;
  remote_updated_at: string;
  local_count: number;
  remote_count: number;
  message: string;
}

export interface SyncStatusResponse {
  credentials_exists: boolean;
  authenticated: boolean;
  sync_state: SyncStateType;
  folder_path: string;
  folder_id: string | null;
  last_synced_at: string | null;
  pending_conflicts: SyncConflictInfo[];
  message: string;
}

export interface SyncActionResponse {
  synced_files: string[];
  conflicts: SyncConflictInfo[];
  status: SyncStatusResponse;
}

export interface SyncAuthResponse {
  authenticated: boolean;
  message: string;
  status: SyncStatusResponse;
}

export interface WatchlistSaveResponse {
  state: WatchlistState;
  sync_triggered: boolean;
  conflict?: SyncConflictInfo | null;
}

export interface DrawingsSaveResponse {
  state: SymbolDrawingsState;
  sync_triggered: boolean;
  conflict?: SyncConflictInfo | null;
}
