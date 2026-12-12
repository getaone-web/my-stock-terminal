import { create } from 'zustand';
import {
  getStoredGeminiApiKey,
  getStoredGeminiModel,
  type GeminiModelId,
} from '../services/geminiAi';
import { markLocalStateDirty } from '../services/googleDriveGis';
import { getIndicatorsLocal, saveIndicatorsLocal } from '../services/localState';
import { getStoredWorkerUrl, saveStoredWorkerUrl } from '../services/workerConfig';
import type {
  ColorModeType,
  DrawingToolMode,
  MarketType,
  SyncConflictInfo,
  SyncStatusResponse,
  ThemeType,
  TimeframeType,
  WatchlistItem,
  WatchlistState,
} from '../types/market';

export type MobileTabType = 'watchlist' | 'chart' | 'holdings' | 'info';

export interface ActiveIndicatorConfig {
  id: string;
  enabled: boolean;
  params: Record<string, number>;
}

interface AppStore {
  // 介面偏好設定
  theme: ThemeType;
  colorMode: ColorModeType;
  leftPanelCompact: boolean;
  rightPanelOpen: boolean;
  activeRightTab: 'fundamentals' | 'news' | 'holdings';
  watchlistGroupByMarket: boolean;
  watchlistMarketOrder: 'TW_FIRST' | 'US_FIRST';
  proxyWorkerUrl: string;
  showCostLine: boolean;

  // 自選股與目前選中標的
  watchlistState: WatchlistState | null;
  selectedSymbol: string;
  marketFilter: 'ALL' | MarketType | 'HOLDINGS';

  // 圖表週期、指標與繪圖工具
  timeframe: TimeframeType;
  vrvpEnabled: boolean;
  activeDrawingTool: DrawingToolMode;
  activeDrawingColor: string;
  selectedDrawingId: string | null;
  enabledIndicators: Record<string, ActiveIndicatorConfig>;

  // Google Drive 同步狀態
  syncStatus: SyncStatusResponse | null;
  activeConflict: SyncConflictInfo | null;

  // 行動端分頁狀態（預設開啟自選股清單）
  mobileTab: MobileTabType;
  setMobileTab: (tab: MobileTabType) => void;

  // Gemini AI 診斷設定狀態（僅存於本機 localStorage，不同步至雲端）
  hasGeminiApiKey: boolean;
  geminiModel: GeminiModelId;
  aiSettingsModalOpen: boolean;
  setHasGeminiApiKey: (has: boolean) => void;
  setGeminiModel: (model: GeminiModelId) => void;
  setAiSettingsModalOpen: (open: boolean) => void;

  // Actions
  setTheme: (theme: ThemeType) => void;
  toggleTheme: () => void;
  setColorMode: (mode: ColorModeType) => void;
  setLeftPanelCompact: (compact: boolean) => void;
  toggleLeftPanelCompact: () => void;
  setRightPanelOpen: (open: boolean) => void;
  toggleRightPanel: () => void;
  setActiveRightTab: (tab: 'fundamentals' | 'news' | 'holdings') => void;
  setWatchlistGroupByMarket: (grouped: boolean) => void;
  setWatchlistMarketOrder: (order: 'TW_FIRST' | 'US_FIRST') => void;
  setProxyWorkerUrl: (url: string) => void;
  setShowCostLine: (show: boolean) => void;

  setWatchlistState: (state: WatchlistState) => void;
  setSelectedSymbol: (symbol: string) => void;
  setMarketFilter: (filter: 'ALL' | MarketType | 'HOLDINGS') => void;

  setTimeframe: (tf: TimeframeType) => void;
  setVrvpEnabled: (enabled: boolean) => void;
  toggleVrvp: () => void;
  setActiveDrawingTool: (tool: DrawingToolMode) => void;
  setActiveDrawingColor: (color: string) => void;
  setSelectedDrawingId: (id: string | null) => void;
  toggleIndicator: (id: string, defaultParams?: Record<string, number>) => void;
  updateIndicatorParams: (id: string, params: Record<string, number>) => void;

  setSyncStatus: (status: SyncStatusResponse) => void;
  setActiveConflict: (conflict: SyncConflictInfo | null) => void;

  /** 依目前顏色模式與市場別，回傳上漲是否顯示紅色（台灣習慣） */
  isRedUp: (market: MarketType) => boolean;
}

const DEFAULT_ENABLED_INDICATORS: Record<string, ActiveIndicatorConfig> = {
  sma: { id: 'sma', enabled: true, params: { p1: 5, p2: 20, p3: 60, p4: 200 } },
  ema: { id: 'ema', enabled: false, params: { p1: 12, p2: 26 } },
  bollinger: { id: 'bollinger', enabled: false, params: { length: 20, std_dev: 2 } },
  supertrend: { id: 'supertrend', enabled: false, params: { period: 10, multiplier: 3 } },
  macd: { id: 'macd', enabled: true, params: { fast: 12, slow: 26, signal: 9 } },
  rsi: { id: 'rsi', enabled: false, params: { period: 14 } },
  kd: { id: 'kd', enabled: false, params: { period: 9, k_smooth: 3, d_smooth: 3 } },
};

function syncThemeColorMeta(theme: ThemeType): void {
  if (typeof document === 'undefined') return;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', theme === 'dark' ? '#111827' : '#FFFFFF');
}

export const useAppStore = create<AppStore>((set, get) => ({
  theme: 'dark',
  colorMode: 'by_market',
  leftPanelCompact: false,
  rightPanelOpen: true,
  activeRightTab: 'fundamentals',
  watchlistGroupByMarket: true,
  watchlistMarketOrder: 'TW_FIRST',
  proxyWorkerUrl: getStoredWorkerUrl(),
  showCostLine: true,

  watchlistState: null,
  selectedSymbol: '2330.TW',
  marketFilter: 'ALL',

  timeframe: '1d',
  vrvpEnabled: true,
  activeDrawingTool: 'select',
  activeDrawingColor: '#38BDF8',
  selectedDrawingId: null,
  enabledIndicators: getIndicatorsLocal() ?? DEFAULT_ENABLED_INDICATORS,

  syncStatus: null,
  activeConflict: null,
  mobileTab: 'watchlist',
  setMobileTab: (mobileTab) => set({ mobileTab }),
  hasGeminiApiKey: Boolean(getStoredGeminiApiKey()),
  geminiModel: getStoredGeminiModel(),
  aiSettingsModalOpen: false,
  setHasGeminiApiKey: (hasGeminiApiKey) => set({ hasGeminiApiKey }),
  setGeminiModel: (geminiModel) => set({ geminiModel }),
  setAiSettingsModalOpen: (aiSettingsModalOpen) => set({ aiSettingsModalOpen }),

  setTheme: (theme) => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', theme === 'dark');
      syncThemeColorMeta(theme);
    }
    set({ theme });
  },
  toggleTheme: () => {
    const next = get().theme === 'dark' ? 'light' : 'dark';
    get().setTheme(next);
  },
  setColorMode: (colorMode) => set({ colorMode }),
  setLeftPanelCompact: (leftPanelCompact) => set({ leftPanelCompact }),
  toggleLeftPanelCompact: () => set((s) => ({ leftPanelCompact: !s.leftPanelCompact })),
  setRightPanelOpen: (rightPanelOpen) => set({ rightPanelOpen }),
  toggleRightPanel: () => set((s) => ({ rightPanelOpen: !s.rightPanelOpen })),
  setActiveRightTab: (activeRightTab) => set({ activeRightTab }),
  setWatchlistGroupByMarket: (watchlistGroupByMarket) => set({ watchlistGroupByMarket }),
  setWatchlistMarketOrder: (watchlistMarketOrder) => set({ watchlistMarketOrder }),
  setProxyWorkerUrl: (rawUrl) => {
    const normalized = saveStoredWorkerUrl(rawUrl);
    set({ proxyWorkerUrl: normalized });
  },
  setShowCostLine: (showCostLine) => set({ showCostLine }),

  setWatchlistState: (watchlistState) => {
    const prefs = watchlistState.preferences;
    if (prefs) {
      if (typeof document !== 'undefined') {
        document.documentElement.classList.toggle('dark', prefs.theme === 'dark');
        syncThemeColorMeta(prefs.theme);
      }
      if (prefs.proxy_worker_url !== undefined) {
        saveStoredWorkerUrl(prefs.proxy_worker_url);
      }
    }
    set((s) => {
      const hasSelected = watchlistState.items.some((i: WatchlistItem) => i.symbol === s.selectedSymbol);
      const fallbackSymbol = watchlistState.items[0]?.symbol ?? s.selectedSymbol;
      return {
        watchlistState,
        theme: prefs?.theme ?? s.theme,
        colorMode: prefs?.color_mode ?? s.colorMode,
        leftPanelCompact: prefs?.left_panel_compact ?? s.leftPanelCompact,
        rightPanelOpen: prefs?.right_panel_open ?? s.rightPanelOpen,
        watchlistGroupByMarket: prefs?.watchlist_group_by_market ?? s.watchlistGroupByMarket,
        watchlistMarketOrder: prefs?.watchlist_market_order ?? s.watchlistMarketOrder,
        showCostLine: prefs?.show_cost_line ?? s.showCostLine,
        proxyWorkerUrl:
          prefs?.proxy_worker_url !== undefined
            ? saveStoredWorkerUrl(prefs.proxy_worker_url)
            : s.proxyWorkerUrl,
        selectedSymbol: hasSelected ? s.selectedSymbol : fallbackSymbol,
        enabledIndicators: watchlistState.indicators ?? s.enabledIndicators,
      };
    });
  },

  setSelectedSymbol: (selectedSymbol) =>
    set({ selectedSymbol, selectedDrawingId: null, activeDrawingTool: 'select' }),
  setMarketFilter: (marketFilter) => set({ marketFilter }),

  setTimeframe: (timeframe) => set({ timeframe }),
  setVrvpEnabled: (vrvpEnabled) => set({ vrvpEnabled }),
  toggleVrvp: () => set((s) => ({ vrvpEnabled: !s.vrvpEnabled })),
  setActiveDrawingTool: (activeDrawingTool) => set({ activeDrawingTool }),
  setActiveDrawingColor: (activeDrawingColor) => set({ activeDrawingColor }),
  setSelectedDrawingId: (selectedDrawingId) => set({ selectedDrawingId }),

  toggleIndicator: (id, defaultParams = {}) =>
    set((s) => {
      const prev = s.enabledIndicators[id];
      const nextEnabled = prev ? !prev.enabled : true;
      const nextMap = {
        ...s.enabledIndicators,
        [id]: {
          id,
          enabled: nextEnabled,
          params: prev?.params ?? defaultParams,
        },
      };
      saveIndicatorsLocal(nextMap);
      markLocalStateDirty();
      return { enabledIndicators: nextMap };
    }),

  updateIndicatorParams: (id, params) =>
    set((s) => {
      const prev = s.enabledIndicators[id] ?? { id, enabled: true, params };
      const nextMap = {
        ...s.enabledIndicators,
        [id]: { ...prev, params },
      };
      saveIndicatorsLocal(nextMap);
      markLocalStateDirty();
      return { enabledIndicators: nextMap };
    }),

  setSyncStatus: (syncStatus) =>
    set((s) => ({
      syncStatus,
      activeConflict:
        s.activeConflict ?? (syncStatus.pending_conflicts.length > 0 ? syncStatus.pending_conflicts[0] : null),
    })),

  setActiveConflict: (activeConflict) => set({ activeConflict }),

  isRedUp: (market) => {
    const mode = get().colorMode;
    if (mode === 'tw_red_up') return true;
    if (mode === 'us_green_up') return false;
    return market === 'TW';
  },
}));
