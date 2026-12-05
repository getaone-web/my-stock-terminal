import {
  authenticateGisDrive,
  getGisSyncStatus,
  markLocalStateDirty,
  pullGisDrive,
  pushGisDrive,
  resolveGisConflict,
} from '../services/googleDriveGis';
import {
  BUILTIN_AND_CUSTOM_INDICATORS,
  computeIndicatorsPure,
} from '../services/indicatorEngine';
import {
  getDrawingsLocal,
  getWatchlistLocal,
  saveDrawingsLocal,
  saveWatchlistLocal,
} from '../services/localState';
import {
  getFundamentalsPure,
  getNewsPure,
  getOHLCVPure,
  getQuotesPure,
} from '../services/marketData';
import { searchSymbolsPure } from '../services/symbolSearch';
import type {
  DrawingsSaveResponse,
  FundamentalData,
  IndicatorComputeResponse,
  IndicatorListResponse,
  IndicatorRequestItem,
  NewsResponse,
  OHLCVResponse,
  QuotesResponse,
  SearchResponse,
  SymbolDrawingsState,
  SyncActionResponse,
  SyncAuthResponse,
  SyncStatusResponse,
  TimeframeType,
  VolumeProfileData,
  WatchlistSaveResponse,
  WatchlistState,
} from '../types/market';
import { calculateVolumeProfile, calculateVolumeProfileByDates } from '../utils/volumeProfileCalc';

export const apiClient = {
  health: async () => ({ status: 'ok', version: '2.0.0-spa' }),

  searchSymbols: async (query: string): Promise<SearchResponse> => {
    const results = await searchSymbolsPure(query);
    return { results };
  },

  getQuotes: async (symbols: string[]): Promise<QuotesResponse> => {
    return getQuotesPure(symbols);
  },

  getOHLCV: async (
    symbol: string,
    timeframe: TimeframeType = '1d',
    period = '2y',
    options?: { forceRefresh?: boolean }
  ): Promise<OHLCVResponse> => {
    return getOHLCVPure(symbol, timeframe, period, options);
  },

  getFundamentals: async (
    symbol: string,
    options?: { forceRefresh?: boolean }
  ): Promise<FundamentalData> => {
    return getFundamentalsPure(symbol, options);
  },

  getNews: async (symbol: string): Promise<NewsResponse> => {
    return getNewsPure(symbol);
  },

  listIndicators: async (): Promise<IndicatorListResponse> => ({
    indicators: BUILTIN_AND_CUSTOM_INDICATORS,
  }),

  computeIndicatorsFromBars: (
    symbol: string,
    timeframe: TimeframeType,
    bars: import('../types/market').OHLCVBar[],
    indicators: IndicatorRequestItem[]
  ): IndicatorComputeResponse => {
    return computeIndicatorsPure(symbol, timeframe, bars, indicators);
  },

  computeIndicators: async (
    symbol: string,
    timeframe: TimeframeType,
    indicators: IndicatorRequestItem[],
    period = '2y'
  ): Promise<IndicatorComputeResponse> => {
    const ohlcv = await getOHLCVPure(symbol, timeframe, period);
    return computeIndicatorsPure(ohlcv.symbol, timeframe, ohlcv.bars, indicators);
  },

  computeVolumeProfile: async (payload: {
    symbol: string;
    timeframe: TimeframeType;
    period?: string;
    start_time?: string;
    end_time?: string;
    num_bins?: number;
  }): Promise<VolumeProfileData> => {
    const ohlcv = await getOHLCVPure(
      payload.symbol,
      payload.timeframe,
      payload.period ?? '2y'
    );
    if (payload.start_time && payload.end_time) {
      return calculateVolumeProfileByDates(
        ohlcv.bars,
        payload.start_time,
        payload.end_time,
        payload.num_bins ?? 48
      );
    }
    return calculateVolumeProfile(ohlcv.bars, undefined, undefined, payload.num_bins ?? 48);
  },

  getWatchlist: async (): Promise<WatchlistState> => {
    return getWatchlistLocal();
  },

  saveWatchlist: async (state: WatchlistState): Promise<WatchlistSaveResponse> => {
    const res = saveWatchlistLocal(state);
    markLocalStateDirty();
    if (getGisSyncStatus().authenticated) {
      try {
        const pushRes = await pushGisDrive();
        if (pushRes.conflicts.length > 0) {
          return { ...res, sync_triggered: false, conflict: pushRes.conflicts[0] };
        }
        return { ...res, sync_triggered: true, conflict: null };
      } catch {
        // 同步失敗不影響本機保存
      }
    }
    return res;
  },

  getDrawings: async (symbol: string): Promise<SymbolDrawingsState> => {
    return getDrawingsLocal(symbol);
  },

  saveDrawings: async (
    symbol: string,
    state: SymbolDrawingsState
  ): Promise<DrawingsSaveResponse> => {
    const res = saveDrawingsLocal(symbol, state);
    markLocalStateDirty();
    if (getGisSyncStatus().authenticated) {
      try {
        const pushRes = await pushGisDrive();
        if (pushRes.conflicts.length > 0) {
          return { ...res, sync_triggered: false, conflict: pushRes.conflicts[0] };
        }
        return { ...res, sync_triggered: true, conflict: null };
      } catch {
        // 同步失敗不影響本機保存
      }
    }
    return res;
  },

  getSyncStatus: async (): Promise<SyncStatusResponse> => {
    return getGisSyncStatus();
  },

  authenticateGoogleDrive: (): Promise<SyncAuthResponse> => {
    return authenticateGisDrive();
  },

  pullFromGoogleDrive: async (): Promise<SyncActionResponse> => {
    return pullGisDrive();
  },

  pushToGoogleDrive: async (): Promise<SyncActionResponse> => {
    return pushGisDrive();
  },

  resolveSyncConflict: async (payload: {
    target: 'watchlist' | 'drawings';
    symbol?: string | null;
    strategy: 'merge' | 'keep_local' | 'use_remote';
  }): Promise<{ resolved: boolean; status: SyncStatusResponse }> => {
    return resolveGisConflict(payload.strategy);
  },
};
