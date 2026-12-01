import type {
  DrawingObject,
  DrawingsSaveResponse,
  HoldingPosition,
  SavedIndicatorConfig,
  SymbolDrawingsState,
  WatchlistItem,
  WatchlistSaveResponse,
  WatchlistState,
} from '../types/market';
import { getStoredWorkerUrl } from './workerConfig';

const WATCHLIST_STORAGE_KEY = 'stockpulse_watchlist_v1';
const DRAWINGS_STORAGE_PREFIX = 'stockpulse_drawings_v1:';
const INDICATORS_STORAGE_KEY = 'stockpulse_indicators_v1';
const DEVICE_ID_KEY = 'stockpulse_device_id';

export function getDeviceId(): string {
  if (typeof window === 'undefined' || !window.localStorage) return 'web-browser';
  let id = window.localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = `web-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

function createDefaultWatchlist(): WatchlistState {
  const now = new Date().toISOString();
  return {
    version: 1,
    updated_at: now,
    device_id: getDeviceId(),
    items: [
      { symbol: '2330.TW', name: '台積電', market: 'TW', added_at: now, sort_order: 0 },
      { symbol: '2317.TW', name: '鴻海', market: 'TW', added_at: now, sort_order: 1 },
      { symbol: '2454.TW', name: '聯發科', market: 'TW', added_at: now, sort_order: 2 },
      { symbol: 'NVDA', name: 'NVIDIA', market: 'US', added_at: now, sort_order: 3 },
      { symbol: 'PLTR', name: 'Palantir', market: 'US', added_at: now, sort_order: 4 },
      { symbol: 'AAPL', name: 'Apple', market: 'US', added_at: now, sort_order: 5 },
    ],
    deleted_symbols: {},
    holdings: {},
    deleted_holdings: {},
    preferences: {
      theme: 'dark',
      color_mode: 'by_market',
      polling_interval_sec: 10,
      default_timeframe: '1d',
      right_panel_open: true,
      watchlist_group_by_market: true,
      watchlist_market_order: 'TW_FIRST',
      show_cost_line: true,
    },
  };
}

export function getIndicatorsLocal(): Record<string, SavedIndicatorConfig> | undefined {
  if (typeof window === 'undefined' || !window.localStorage) return undefined;
  try {
    const raw = window.localStorage.getItem(INDICATORS_STORAGE_KEY);
    if (!raw) return undefined;
    return JSON.parse(raw) as Record<string, SavedIndicatorConfig>;
  } catch {
    return undefined;
  }
}

export function saveIndicatorsLocal(indicators: Record<string, SavedIndicatorConfig>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(INDICATORS_STORAGE_KEY, JSON.stringify(indicators));
  } catch {
    // 忽略寫入失敗
  }
}

export function getAllDrawingsMapLocal(): Record<string, SymbolDrawingsState> {
  const map: Record<string, SymbolDrawingsState> = {};
  if (typeof window === 'undefined' || !window.localStorage) return map;
  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i);
    if (!key || !key.startsWith(DRAWINGS_STORAGE_PREFIX)) continue;
    const symbol = key.slice(DRAWINGS_STORAGE_PREFIX.length);
    try {
      const parsed = JSON.parse(window.localStorage.getItem(key) || '{}') as SymbolDrawingsState;
      if (parsed && parsed.symbol) {
        map[symbol] = parsed;
      }
    } catch {
      // 忽略損壞資料
    }
  }
  return map;
}

export function getWatchlistLocal(): WatchlistState {
  if (typeof window === 'undefined' || !window.localStorage) {
    return createDefaultWatchlist();
  }
  try {
    const raw = window.localStorage.getItem(WATCHLIST_STORAGE_KEY);
    if (!raw) {
      const def = createDefaultWatchlist();
      window.localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(def));
      return def;
    }
    const parsed = JSON.parse(raw) as WatchlistState;
    const savedIndicators = getIndicatorsLocal();
    if (savedIndicators && !parsed.indicators) {
      parsed.indicators = savedIndicators;
    }
    return parsed;
  } catch {
    return createDefaultWatchlist();
  }
}

/** 打包完整看盤設定（自選股 + 偏好 + 指標開關 + 全部畫線）供寫入 Google Drive watchlist.json */
export function buildFullWatchlistPayload(): WatchlistState {
  const base = getWatchlistLocal();
  const indicators = getIndicatorsLocal() ?? base.indicators;
  const drawingsBySymbol = getAllDrawingsMapLocal();
  const storedWorkerUrl = getStoredWorkerUrl();
  const preferences =
    base.preferences.proxy_worker_url === undefined && storedWorkerUrl
      ? { ...base.preferences, proxy_worker_url: storedWorkerUrl }
      : base.preferences;
  return {
    ...base,
    preferences,
    indicators,
    drawings_by_symbol: drawingsBySymbol,
  };
}

/** 將從雲端下載的完整 watchlist.json 還原寫入瀏覽器 localStorage */
export function applyFullWatchlistPayload(remote: WatchlistState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const { indicators, drawings_by_symbol, ...coreWatchlist } = remote;
  const cleanWatchlist: WatchlistState = {
    ...coreWatchlist,
    indicators,
  };
  window.localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(cleanWatchlist));

  if (indicators) {
    saveIndicatorsLocal(indicators);
  }
  if (drawings_by_symbol) {
    for (const [sym, drawState] of Object.entries(drawings_by_symbol)) {
      const norm = sym.trim().toUpperCase();
      window.localStorage.setItem(`${DRAWINGS_STORAGE_PREFIX}${norm}`, JSON.stringify(drawState));
    }
  }
}

export function saveWatchlistLocal(state: WatchlistState): WatchlistSaveResponse {
  const saved: WatchlistState = {
    ...state,
    device_id: state.device_id || getDeviceId(),
    updated_at: new Date().toISOString(),
  };
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(saved));
    if (saved.indicators) {
      saveIndicatorsLocal(saved.indicators);
    }
  }
  return {
    state: saved,
    sync_triggered: false,
    conflict: null,
  };
}

export function getDrawingsLocal(symbol: string): SymbolDrawingsState {
  const norm = symbol.trim().toUpperCase();
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(`${DRAWINGS_STORAGE_PREFIX}${norm}`);
      if (raw) {
        return JSON.parse(raw) as SymbolDrawingsState;
      }
    } catch {
      // 忽略解析失敗
    }
  }
  return {
    symbol: norm,
    version: 1,
    updated_at: new Date().toISOString(),
    device_id: getDeviceId(),
    drawings: [],
    deleted_ids: {},
  };
}

export function saveDrawingsLocal(
  symbol: string,
  state: SymbolDrawingsState
): DrawingsSaveResponse {
  const norm = symbol.trim().toUpperCase();
  const saved: SymbolDrawingsState = {
    ...state,
    symbol: norm,
    version: (state.version || 0) + 1,
    device_id: state.device_id || getDeviceId(),
    updated_at: new Date().toISOString(),
  };
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(`${DRAWINGS_STORAGE_PREFIX}${norm}`, JSON.stringify(saved));
  }
  return {
    state: saved,
    sync_triggered: false,
    conflict: null,
  };
}

function mergeSingleSymbolDrawings(
  local: SymbolDrawingsState,
  remote: SymbolDrawingsState
): SymbolDrawingsState {
  const mergedDeleted: Record<string, string> = { ...(remote.deleted_ids ?? {}) };
  for (const [id, ts] of Object.entries(local.deleted_ids ?? {})) {
    if (!mergedDeleted[id] || ts > mergedDeleted[id]) {
      mergedDeleted[id] = ts;
    }
  }

  const byId = new Map<string, DrawingObject>();
  for (const d of [...(remote.drawings ?? []), ...(local.drawings ?? [])]) {
    const delTs = mergedDeleted[d.id];
    if (delTs && delTs >= d.updated_at) continue;
    const prev = byId.get(d.id);
    if (!prev || d.updated_at > prev.updated_at) {
      byId.set(d.id, d);
    }
  }

  return {
    symbol: local.symbol || remote.symbol,
    version: Math.max(local.version || 1, remote.version || 1) + 1,
    updated_at: new Date().toISOString(),
    device_id: getDeviceId(),
    drawings: Array.from(byId.values()).sort((a, b) => a.created_at.localeCompare(b.created_at)),
    deleted_ids: mergedDeleted,
  };
}

/** 合併兩台裝置的完整 watchlist.json（包含自選股、偏好、指標設定與各標的畫線） */
export function mergeFullWatchlistPayloads(
  local: WatchlistState,
  remote: WatchlistState
): WatchlistState {
  const mergedDeleted: Record<string, string> = { ...(remote.deleted_symbols ?? {}) };
  for (const [sym, ts] of Object.entries(local.deleted_symbols ?? {})) {
    if (!mergedDeleted[sym] || ts > mergedDeleted[sym]) {
      mergedDeleted[sym] = ts;
    }
  }

  const bySym = new Map<string, WatchlistItem>();
  for (const item of [...(remote.items ?? []), ...(local.items ?? [])]) {
    const delTs = mergedDeleted[item.symbol];
    if (delTs && delTs >= item.added_at) continue;
    const prev = bySym.get(item.symbol);
    if (!prev || item.added_at > prev.added_at) {
      bySym.set(item.symbol, item);
    }
  }

  const items = Array.from(bySym.values())
    .sort((a, b) => a.sort_order - b.sort_order || a.added_at.localeCompare(b.added_at))
    .map((item, idx) => ({ ...item, sort_order: idx }));

  const localIsNewer = (local.updated_at || '') >= (remote.updated_at || '');
  const mergedDeletedHoldings: Record<string, string> = { ...(remote.deleted_holdings ?? {}) };
  for (const [sym, ts] of Object.entries(local.deleted_holdings ?? {})) {
    if (!mergedDeletedHoldings[sym] || ts > mergedDeletedHoldings[sym]) {
      mergedDeletedHoldings[sym] = ts;
    }
  }

  const mergedHoldings: Record<string, HoldingPosition> = {};
  const holdingSyms = new Set([
    ...Object.keys(remote.holdings ?? {}),
    ...Object.keys(local.holdings ?? {}),
  ]);
  for (const sym of holdingSyms) {
    const lHold = local.holdings?.[sym];
    const rHold = remote.holdings?.[sym];
    const delTs = mergedDeletedHoldings[sym];
    const candidate =
      lHold && rHold
        ? (lHold.updated_at || '') >= (rHold.updated_at || '')
          ? lHold
          : rHold
        : lHold ?? rHold;
    if (!candidate || candidate.shares <= 0) continue;
    if (delTs && delTs >= (candidate.updated_at || '')) continue;
    mergedHoldings[sym] = candidate;
  }

  const mergedDrawings: Record<string, SymbolDrawingsState> = {};
  const allSymbols = new Set([
    ...Object.keys(remote.drawings_by_symbol ?? {}),
    ...Object.keys(local.drawings_by_symbol ?? {}),
  ]);
  for (const sym of allSymbols) {
    const lDraw = local.drawings_by_symbol?.[sym];
    const rDraw = remote.drawings_by_symbol?.[sym];
    if (lDraw && rDraw) {
      mergedDrawings[sym] = mergeSingleSymbolDrawings(lDraw, rDraw);
    } else if (lDraw || rDraw) {
      mergedDrawings[sym] = (lDraw ?? rDraw) as SymbolDrawingsState;
    }
  }

  return {
    version: Math.max(local.version || 1, remote.version || 1) + 1,
    updated_at: new Date().toISOString(),
    device_id: getDeviceId(),
    items,
    deleted_symbols: mergedDeleted,
    holdings: mergedHoldings,
    deleted_holdings: mergedDeletedHoldings,
    preferences: localIsNewer ? local.preferences : remote.preferences,
    indicators: localIsNewer
      ? (local.indicators ?? remote.indicators)
      : (remote.indicators ?? local.indicators),
    drawings_by_symbol: mergedDrawings,
  };
}
