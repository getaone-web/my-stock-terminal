import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
} from 'lightweight-charts';
import type {
  CandlestickData,
  HistogramData,
  IChartApi,
  IPriceLine,
  ISeriesApi,
  ISeriesMarkersPluginApi,
  LineData,
  LineWidth,
  SeriesMarker,
  SeriesType,
  Time,
  WhitespaceData,
} from 'lightweight-charts';
import { AlertCircle, ChevronDown, ChevronUp, Clock, Pencil, RefreshCw, Sparkles } from 'lucide-react';
import { apiClient } from '../api/client';
import type { RecentBarStats, StockDiagnosisContext } from '../services/geminiAi';
import { getMarketTodayDateStr, isMarketOpen } from '../services/marketHours';
import { useAppStore } from '../store/useAppStore';
import type {
  DrawingObject,
  DrawingPoint,
  DrawingToolMode,
  FundamentalData,
  HoldingPosition,
  IndicatorRequestItem,
  IndicatorResult,
  MarketType,
  OHLCVBar,
  QuoteItem,
  SymbolDrawingsState,
  SyncConflictInfo,
  ThemeType,
  TimeframeType,
  UserPreferences,
  VolumeProfileData,
} from '../types/market';
import { computeHoldingMetrics, formatHoldingQuantity } from '../utils/holdingsCalc';
import { calculateVolumeProfile } from '../utils/volumeProfileCalc';
import { DrawingToolbar } from './chart/DrawingToolbar';
import { IndicatorMenu } from './chart/IndicatorMenu';
import {
  BollingerBandFillPrimitive,
  type BollingerFillPoint,
} from './chart/primitives/BollingerBandFillPrimitive';
import { DEFAULT_FIB_LEVELS, FibonacciPrimitive } from './chart/primitives/FibonacciPrimitive';
import { TrendlinePrimitive } from './chart/primitives/TrendlinePrimitive';
import { VolumeProfilePrimitive } from './chart/primitives/VolumeProfilePrimitive';
import { AiDiagnosisModal } from './AiDiagnosisModal';

function computeSmaLast(bars: OHLCVBar[], period: number): number | null {
  if (bars.length < period) return null;
  let sum = 0;
  for (let i = bars.length - period; i < bars.length; i++) {
    sum += bars[i].close;
  }
  return Number((sum / period).toFixed(4));
}

function computeRecentBarStats(bars: OHLCVBar[]): RecentBarStats | null {
  if (bars.length === 0) return null;
  const latest = bars[bars.length - 1];
  const calcPct = (lookback: number): number | null => {
    if (bars.length <= lookback) return null;
    const base = bars[bars.length - 1 - lookback]?.close;
    if (!base || base <= 0) return null;
    return Number((((latest.close - base) / base) * 100).toFixed(2));
  };
  const recent20 = bars.slice(-20);
  const high20d = recent20.length > 0 ? Math.max(...recent20.map((b) => b.high)) : null;
  const low20d = recent20.length > 0 ? Math.min(...recent20.map((b) => b.low)) : null;
  const avgVol20 =
    recent20.length > 0
      ? recent20.reduce((sum, b) => sum + b.volume, 0) / recent20.length
      : 0;
  const volRatio20d = avgVol20 > 0 ? Number((latest.volume / avgVol20).toFixed(2)) : null;

  // 計算前 5 根與近 5 根平均單根震幅比值，輔助判斷 VCP 波動收斂
  let volatilityContractionRatio: number | null = null;
  if (bars.length >= 10) {
    const prev5 = bars.slice(-10, -5);
    const last5 = bars.slice(-5);
    const avgRangePct = (slice: OHLCVBar[]) => {
      const vals = slice
        .filter((b) => b.close > 0)
        .map((b) => ((b.high - b.low) / b.close) * 100);
      if (vals.length === 0) return 0;
      return vals.reduce((s, v) => s + v, 0) / vals.length;
    };
    const prevAvg = avgRangePct(prev5);
    const lastAvg = avgRangePct(last5);
    if (prevAvg > 0) {
      volatilityContractionRatio = Number((lastAvg / prevAvg).toFixed(2));
    }
  }

  return {
    latestDate: latest.time,
    close: latest.close,
    change5dPct: calcPct(5),
    change20dPct: calcPct(20),
    change60dPct: calcPct(60),
    high20d,
    low20d,
    volRatio20d,
    sma20: computeSmaLast(bars, 20),
    sma50: computeSmaLast(bars, 50),
    sma150: computeSmaLast(bars, 150),
    sma200: computeSmaLast(bars, 200),
    volatilityContractionRatio,
  };
}

export interface ChartWorkspaceProps {
  symbol: string;
  market: MarketType;
  symbolName: string;
  quote?: QuoteItem | null;
  holding?: HoldingPosition | null;
  isMobile?: boolean;
  isVisibleOnMobile?: boolean;
  onPersistPreferences?: (patch: Partial<UserPreferences>) => void;
  onDrawingsSyncConflict?: (conflict: SyncConflictInfo) => void;
}

interface IndicatorSeriesTracker {
  key: string;
  label: string;
  color: string;
  series: ISeriesApi<SeriesType, Time>;
  paneIndex: number;
  latestValue: number | null;
}

interface CrosshairReadout {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  prevClose: number | null;
  indicators: Array<{ key: string; label: string; color: string; value: number }>;
}

interface ActiveDragState {
  drawingId: string;
  pointIndex: 0 | 1;
}

const TIMEFRAME_OPTIONS: Array<{ value: TimeframeType; label: string; period: string }> = [
  { value: '1d', label: '日線', period: '2y' },
  { value: '1wk', label: '週線', period: '5y' },
  { value: '1mo', label: '月線', period: '10y' },
];

const SAVE_DEBOUNCE_MS = 1500;

function generateDrawingId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `drw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function getPeriodForTimeframe(tf: TimeframeType): string {
  return TIMEFRAME_OPTIONS.find((item) => item.value === tf)?.period ?? '2y';
}

function toLineWidth(width: number): LineWidth {
  if (width <= 1) return 1;
  if (width === 2) return 2;
  if (width === 3) return 3;
  return 4;
}

function formatPrice(value: number | null | undefined, market: MarketType): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 1000) return value.toFixed(1);
  if (market === 'TW' && Math.abs(value) >= 100) return value.toFixed(2);
  if (Math.abs(value) >= 1) return value.toFixed(2);
  return value.toFixed(4);
}

function formatVolume(vol: number | null | undefined): string {
  if (vol === null || vol === undefined || !Number.isFinite(vol)) return '—';
  if (vol >= 1_000_000_000) return `${(vol / 1_000_000_000).toFixed(2)}B`;
  if (vol >= 1_000_000) return `${(vol / 1_000_000).toFixed(2)}M`;
  if (vol >= 1_000) return `${(vol / 1_000).toFixed(1)}K`;
  return Math.round(vol).toLocaleString('en-US');
}

function formatCachedTime(iso: string | null): string {
  if (!iso) return '先前快取';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-TW', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function getChartPalette(theme: ThemeType, redUp: boolean) {
  const isDark = theme === 'dark';
  const upColor = redUp ? '#EF4444' : '#10B981';
  const downColor = redUp ? '#10B981' : '#EF4444';
  const upVolumeColor = redUp ? 'rgba(239, 68, 68, 0.34)' : 'rgba(16, 185, 129, 0.34)';
  const downVolumeColor = redUp ? 'rgba(16, 185, 129, 0.34)' : 'rgba(239, 68, 68, 0.34)';

  return {
    bg: isDark ? '#0B1120' : '#F8FAFC',
    text: isDark ? '#94A3B8' : '#475569',
    grid: isDark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(148, 163, 184, 0.22)',
    border: isDark ? '#1E293B' : '#E2E8F0',
    separator: isDark ? '#1E293B' : '#CBD5E1',
    separatorHover: isDark ? 'rgba(56, 189, 248, 0.45)' : 'rgba(14, 165, 233, 0.45)',
    crosshair: isDark ? 'rgba(148, 163, 184, 0.5)' : 'rgba(100, 116, 139, 0.55)',
    labelBg: isDark ? '#1E293B' : '#334155',
    upColor,
    downColor,
    upVolumeColor,
    downVolumeColor,
  };
}

function buildDrawingObject(
  tool: Exclude<DrawingToolMode, 'select'>,
  p0: DrawingPoint,
  p1: DrawingPoint,
  color: string,
  id?: string
): DrawingObject {
  const now = new Date().toISOString();
  return {
    id: id ?? generateDrawingId(),
    type: tool,
    points: [p0, p1],
    color,
    line_width: 2,
    extend_right: false,
    label: null,
    fib_levels: tool === 'fibonacci' ? [...DEFAULT_FIB_LEVELS] : undefined,
    num_bins: tool === 'frvp' ? 48 : undefined,
    created_at: now,
    updated_at: now,
  };
}

export function ChartWorkspace({
  symbol,
  market,
  symbolName,
  quote,
  holding,
  isMobile = false,
  isVisibleOnMobile = true,
  onPersistPreferences,
  onDrawingsSyncConflict,
}: ChartWorkspaceProps): JSX.Element {
  const queryClient = useQueryClient();

  // 全域狀態
  const theme = useAppStore((s) => s.theme);
  const colorMode = useAppStore((s) => s.colorMode);
  const isRedUpFn = useAppStore((s) => s.isRedUp);
  const timeframe = useAppStore((s) => s.timeframe);
  const setTimeframe = useAppStore((s) => s.setTimeframe);
  const vrvpEnabled = useAppStore((s) => s.vrvpEnabled);
  const activeDrawingTool = useAppStore((s) => s.activeDrawingTool);
  const setActiveDrawingTool = useAppStore((s) => s.setActiveDrawingTool);
  const activeDrawingColor = useAppStore((s) => s.activeDrawingColor);
  const selectedDrawingId = useAppStore((s) => s.selectedDrawingId);
  const setSelectedDrawingId = useAppStore((s) => s.setSelectedDrawingId);
  const enabledIndicators = useAppStore((s) => s.enabledIndicators);
  const proxyWorkerUrl = useAppStore((s) => s.proxyWorkerUrl);
  const showCostLine = useAppStore((s) => s.showCostLine);

  // 依據市場別與顏色模式動態計算紅漲綠跌（透過讀取 colorMode 確保切換時即時重渲染）
  const redUp = useMemo(() => {
    void colorMode;
    return isRedUpFn(market);
  }, [colorMode, isRedUpFn, market]);

  const period = getPeriodForTimeframe(timeframe);

  // 追蹤目前市場是否處於盤中，每 60 秒檢查一次以自動啟停 30 秒輪詢
  const [marketOpen, setMarketOpen] = useState<boolean>(() => isMarketOpen(market));
  const [isManualRefreshing, setIsManualRefreshing] = useState(false);
  const [mobileDrawingsOpen, setMobileDrawingsOpen] = useState(false);
  const [mobileLegendExpanded, setMobileLegendExpanded] = useState(false);
  const [aiDiagnosisOpen, setAiDiagnosisOpen] = useState(false);
  const [aiFundamentals, setAiFundamentals] = useState<FundamentalData | null>(null);
  const [isPreparingAiData, setIsPreparingAiData] = useState(false);

  useEffect(() => {
    setMarketOpen(isMarketOpen(market));
    const timer = window.setInterval(() => {
      setMarketOpen(isMarketOpen(market));
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [market]);

  // 整理已啟用的技術指標請求清單
  const activeIndicatorRequests = useMemo<IndicatorRequestItem[]>(() => {
    return Object.values(enabledIndicators)
      .filter((cfg) => cfg.enabled)
      .map((cfg) => ({
        id: cfg.id,
        params: cfg.params,
      }));
  }, [enabledIndicators]);

  // 1. 取得歷史 + 盤中即時 OHLCV K 線資料（盤中每 10 秒自動輪詢）
  const ohlcvQuery = useQuery({
    queryKey: ['ohlcv', symbol, timeframe, period],
    queryFn: () => apiClient.getOHLCV(symbol, timeframe, period),
    enabled: Boolean(symbol),
    staleTime: marketOpen ? 8_000 : 60_000,
    refetchInterval: marketOpen ? 10_000 : false,
    refetchIntervalInBackground: false,
    retry: 1,
  });

  // 將左欄盤中即時報價（含開/高/低/收/量）同步微調至最後一根 K 棒，確保股價跳動與 K 線一致
  const bars: OHLCVBar[] = useMemo(() => {
    const rawBars = ohlcvQuery.data?.bars ?? [];
    const isLiveSource =
      quote?.source === 'twse-mis-worker' ||
      quote?.source === 'cnbc-live' ||
      quote?.source === 'tv-tw-live' ||
      quote?.source === 'yahoo-cors-proxy';
    if (
      rawBars.length === 0 ||
      !quote ||
      !quote.market_open ||
      !isLiveSource ||
      quote.price === null ||
      !Number.isFinite(quote.price) ||
      quote.price <= 0
    ) {
      return rawBars;
    }

    const todayStr = quote.trade_date || getMarketTodayDateStr(market);
    const livePrice = quote.price;
    const liveOpen = quote.open !== null && quote.open !== undefined && quote.open > 0 ? quote.open : null;
    const liveHigh = quote.high !== null && quote.high !== undefined && quote.high > 0 ? quote.high : null;
    const liveLow = quote.low !== null && quote.low !== undefined && quote.low > 0 ? quote.low : null;
    const last = rawBars[rawBars.length - 1];

    if (timeframe === '1d') {
      if (last.time === todayStr) {
        const updatedLast: OHLCVBar = {
          ...last,
          open: Number((liveOpen ?? last.open).toFixed(4)),
          close: Number(livePrice.toFixed(4)),
          high: Number(Math.max(last.high, liveHigh ?? livePrice, livePrice).toFixed(4)),
          low: Number(Math.min(last.low, liveLow ?? livePrice, livePrice).toFixed(4)),
          volume:
            quote.volume !== null && Number.isFinite(quote.volume)
              ? Math.max(last.volume, Math.round(quote.volume))
              : last.volume,
        };
        return [...rawBars.slice(0, -1), updatedLast];
      }
      if (last.time < todayStr) {
        const openVal = liveOpen ?? livePrice;
        const syntheticToday: OHLCVBar = {
          time: todayStr,
          open: Number(openVal.toFixed(4)),
          high: Number(Math.max(liveHigh ?? livePrice, openVal, livePrice).toFixed(4)),
          low: Number(Math.min(liveLow ?? livePrice, openVal, livePrice).toFixed(4)),
          close: Number(livePrice.toFixed(4)),
          volume:
            quote.volume !== null && Number.isFinite(quote.volume)
              ? Math.max(0, Math.round(quote.volume))
              : 0,
        };
        return [...rawBars, syntheticToday];
      }
      return rawBars;
    }

    // 週線與月線：若最後一根屬於今日交易，微調最新收盤與高低價（不覆蓋累積成交量）
    if ((timeframe === '1wk' || timeframe === '1mo') && last.time === todayStr) {
      const updatedLast: OHLCVBar = {
        ...last,
        close: Number(livePrice.toFixed(4)),
        high: Number(Math.max(last.high, liveHigh ?? livePrice, livePrice).toFixed(4)),
        low: Number(Math.min(last.low, liveLow ?? livePrice, livePrice).toFixed(4)),
      };
      return [...rawBars.slice(0, -1), updatedLast];
    }

    return rawBars;
  }, [ohlcvQuery.data, quote, market, timeframe]);

  // 2. 依目前 K 線同步計算所有啟用中的技術指標（確保盤中 K 棒更新時，三線紅綠燈等指標零延遲同步）
  const indicatorComputeResult = useMemo(() => {
    if (!symbol || bars.length === 0 || activeIndicatorRequests.length === 0) {
      return null;
    }
    return apiClient.computeIndicatorsFromBars(symbol, timeframe, bars, activeIndicatorRequests);
  }, [symbol, timeframe, bars, activeIndicatorRequests]);

  const handleManualRefresh = useCallback(async () => {
    if (!symbol || isManualRefreshing) return;
    setIsManualRefreshing(true);
    try {
      const fresh = await apiClient.getOHLCV(symbol, timeframe, period, { forceRefresh: true });
      queryClient.setQueryData(['ohlcv', symbol, timeframe, period], fresh);
      void queryClient.invalidateQueries({ queryKey: ['quotes'] });
    } catch {
      void ohlcvQuery.refetch();
    } finally {
      setIsManualRefreshing(false);
    }
  }, [symbol, timeframe, period, isManualRefreshing, queryClient, ohlcvQuery]);

  // 3. 取得本檔專屬畫線存檔
  const drawingsQuery = useQuery({
    queryKey: ['drawings', symbol],
    queryFn: () => apiClient.getDrawings(symbol),
    enabled: Boolean(symbol),
    staleTime: 10_000,
    retry: 1,
  });

  // 本機畫線狀態與存檔防抖追蹤
  const [drawings, setDrawings] = useState<DrawingObject[]>([]);
  const [isSavingDrawings, setIsSavingDrawings] = useState(false);
  const [hasDraftStart, setHasDraftStart] = useState(false);
  const [crosshairReadout, setCrosshairReadout] = useState<CrosshairReadout | null>(null);
  const [vrvpSummary, setVrvpSummary] = useState<VolumeProfileData | null>(null);

  const handleOpenAiDiagnosis = useCallback(async () => {
    setAiDiagnosisOpen(true);
    const cached = queryClient.getQueryData<FundamentalData>(['fundamentals', symbol]);
    if (cached) {
      setAiFundamentals(cached);
      setIsPreparingAiData(false);
      return;
    }
    setAiFundamentals(null);
    setIsPreparingAiData(true);
    try {
      const fetched = await apiClient.getFundamentals(symbol);
      queryClient.setQueryData(['fundamentals', symbol], fetched);
      setAiFundamentals(fetched);
    } catch {
      // 基本面載入失敗時仍可憑即時報價與技術指標完成 AI 診斷
    } finally {
      setIsPreparingAiData(false);
    }
  }, [queryClient, symbol]);

  const aiDiagnosisContext = useMemo<StockDiagnosisContext>(
    () => ({
      symbol,
      symbolName,
      market,
      timeframe,
      quote,
      fundamentals:
        aiFundamentals ??
        queryClient.getQueryData<FundamentalData>(['fundamentals', symbol]) ??
        null,
      holding,
      recentStats: computeRecentBarStats(bars),
      indicators: (crosshairReadout?.indicators ?? []).map((ind) => ({
        label: ind.label,
        value: ind.value,
      })),
      vrvpPoc: vrvpEnabled ? (vrvpSummary?.poc_price ?? null) : null,
    }),
    [
      symbol,
      symbolName,
      market,
      timeframe,
      quote,
      aiFundamentals,
      queryClient,
      holding,
      bars,
      crosshairReadout?.indicators,
      vrvpEnabled,
      vrvpSummary?.poc_price,
    ]
  );

  // Lightweight Charts 實例與外掛 Refs
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick', Time> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram', Time> | null>(null);
  const markersApiRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const indicatorSeriesRef = useRef<IndicatorSeriesTracker[]>([]);

  const trendlinePrimitiveRef = useRef<TrendlinePrimitive | null>(null);
  const fibonacciPrimitiveRef = useRef<FibonacciPrimitive | null>(null);
  const volumeProfilePrimitiveRef = useRef<VolumeProfilePrimitive | null>(null);
  const bollingerFillPrimitiveRef = useRef<BollingerBandFillPrimitive | null>(null);
  const costPriceLineRef = useRef<IPriceLine | null>(null);

  // 互動狀態與即時參考 Refs（避免滑鼠事件重新綁定造成抖動）
  const barsRef = useRef<OHLCVBar[]>([]);
  const barIndexMapRef = useRef<Map<string, number>>(new Map());
  const lastViewportKeyRef = useRef<string>('');
  const prevBarsLengthRef = useRef<number>(0);
  const lastIndicatorLayoutRef = useRef<string>('');
  const drawingsRef = useRef<DrawingObject[]>([]);
  const drawingsMetaRef = useRef<{
    symbol: string;
    version: number;
    device_id: string;
    deleted_ids: Record<string, string>;
  }>({
    symbol,
    version: 1,
    device_id: 'local-browser',
    deleted_ids: {},
  });

  const activeToolRef = useRef<DrawingToolMode>(activeDrawingTool);
  const activeColorRef = useRef<string>(activeDrawingColor);
  const selectedIdRef = useRef<string | null>(selectedDrawingId);
  const hoveredIdRef = useRef<string | null>(null);
  const vrvpEnabledRef = useRef<boolean>(vrvpEnabled);
  const themeRef = useRef<ThemeType>(theme);
  const redUpRef = useRef<boolean>(redUp);
  const onConflictRef = useRef(onDrawingsSyncConflict);

  const draftStartRef = useRef<DrawingPoint | null>(null);
  const previewDrawingRef = useRef<DrawingObject | null>(null);
  const dragStateRef = useRef<ActiveDragState | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const pendingSavePayloadRef = useRef<{ symbol: string; state: SymbolDrawingsState } | null>(null);
  const vrvpRafRef = useRef<number | null>(null);

  // 同步最新 Refs
  activeToolRef.current = activeDrawingTool;
  activeColorRef.current = activeDrawingColor;
  selectedIdRef.current = selectedDrawingId;
  vrvpEnabledRef.current = vrvpEnabled;
  themeRef.current = theme;
  redUpRef.current = redUp;
  onConflictRef.current = onDrawingsSyncConflict;

  // 將最新畫線、預覽與外觀狀態同步至三個 Primitive
  const syncPrimitivesState = useCallback(
    (override?: {
      drawings?: DrawingObject[];
      previewDrawing?: DrawingObject | null;
      selectedId?: string | null;
      hoveredId?: string | null;
      bars?: OHLCVBar[];
    }) => {
      const nextDrawings = override?.drawings ?? drawingsRef.current;
      const nextPreview =
        override?.previewDrawing !== undefined
          ? override.previewDrawing
          : previewDrawingRef.current;
      const nextSelected =
        override?.selectedId !== undefined ? override.selectedId : selectedIdRef.current;
      const nextHovered =
        override?.hoveredId !== undefined ? override.hoveredId : hoveredIdRef.current;
      const nextBars = override?.bars ?? barsRef.current;

      trendlinePrimitiveRef.current?.setState({
        drawings: nextDrawings.filter((d) => d.type === 'trendline'),
        previewDrawing: nextPreview?.type === 'trendline' ? nextPreview : null,
        selectedId: nextSelected,
        hoveredId: nextHovered,
        bars: nextBars,
        theme: themeRef.current,
      });

      fibonacciPrimitiveRef.current?.setState({
        drawings: nextDrawings.filter((d) => d.type === 'fibonacci'),
        previewDrawing: nextPreview?.type === 'fibonacci' ? nextPreview : null,
        selectedId: nextSelected,
        hoveredId: nextHovered,
        bars: nextBars,
        theme: themeRef.current,
      });

      volumeProfilePrimitiveRef.current?.setState({
        vrvpEnabled: vrvpEnabledRef.current,
        drawings: nextDrawings.filter((d) => d.type === 'frvp'),
        previewDrawing: nextPreview?.type === 'frvp' ? nextPreview : null,
        selectedId: nextSelected,
        hoveredId: nextHovered,
        bars: nextBars,
        isRedUp: redUpRef.current,
        theme: themeRef.current,
      });
    },
    []
  );

  // 立刻送出尚未寫入後端的畫線變更
  const flushPendingSave = useCallback(async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingSavePayloadRef.current;
    if (!pending) return;
    pendingSavePayloadRef.current = null;

    setIsSavingDrawings(true);
    try {
      const res = await apiClient.saveDrawings(pending.symbol, pending.state);
      if (drawingsMetaRef.current.symbol === pending.symbol) {
        drawingsMetaRef.current = {
          symbol: res.state.symbol,
          version: res.state.version,
          device_id: res.state.device_id,
          deleted_ids: { ...res.state.deleted_ids },
        };
      }
      queryClient.setQueryData(['drawings', pending.symbol], res.state);
      if (res.conflict) {
        onConflictRef.current?.(res.conflict);
      }
    } catch {
      // 網路或後端暫時異常時不中斷使用者看盤，下次編輯時會一併重送
    } finally {
      setIsSavingDrawings(false);
    }
  }, [queryClient]);

  // 排程防抖 1.5 秒自動保存畫線
  const scheduleSaveDrawings = useCallback(
    (nextDrawings: DrawingObject[], deletedIdsMap?: Record<string, string>) => {
      const targetSymbol = drawingsMetaRef.current.symbol;
      if (!targetSymbol) return;

      const nextDeleted = deletedIdsMap ?? drawingsMetaRef.current.deleted_ids;
      drawingsMetaRef.current = {
        ...drawingsMetaRef.current,
        deleted_ids: nextDeleted,
      };

      const payload: SymbolDrawingsState = {
        symbol: targetSymbol,
        version: drawingsMetaRef.current.version,
        updated_at: new Date().toISOString(),
        device_id: drawingsMetaRef.current.device_id,
        drawings: nextDrawings,
        deleted_ids: nextDeleted,
      };

      pendingSavePayloadRef.current = { symbol: targetSymbol, state: payload };

      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        void flushPendingSave();
      }, SAVE_DEBOUNCE_MS);
    },
    [flushPendingSave]
  );

  // 重算可視範圍 VRVP（透過 requestAnimationFrame 節流）
  const scheduleVrvpRecalc = useCallback(() => {
    if (vrvpRafRef.current !== null) return;
    vrvpRafRef.current = window.requestAnimationFrame(() => {
      vrvpRafRef.current = null;
      const chart = chartRef.current;
      const currentBars = barsRef.current;
      const vpPrimitive = volumeProfilePrimitiveRef.current;
      if (!chart || !vpPrimitive) return;

      if (!vrvpEnabledRef.current || currentBars.length === 0) {
        vpPrimitive.setState({ vrvpEnabled: vrvpEnabledRef.current, vrvpData: null });
        setVrvpSummary(null);
        return;
      }

      const logicalRange = chart.timeScale().getVisibleLogicalRange();
      let startIdx = 0;
      let endIdx = currentBars.length - 1;
      if (logicalRange) {
        startIdx = Math.max(0, Math.floor(logicalRange.from));
        endIdx = Math.min(currentBars.length - 1, Math.ceil(logicalRange.to));
      }

      if (endIdx < startIdx) {
        vpPrimitive.setState({ vrvpEnabled: true, vrvpData: null });
        setVrvpSummary(null);
        return;
      }

      const data = calculateVolumeProfile(currentBars, startIdx, endIdx, 48);
      vpPrimitive.setState({ vrvpEnabled: true, vrvpData: data });
      setVrvpSummary(data.total_volume > 0 ? data : null);
    });
  }, []);

  // 切換標的時先將前檔待存變更送出，再重置暫存狀態
  useEffect(() => {
    void flushPendingSave();
    draftStartRef.current = null;
    previewDrawingRef.current = null;
    dragStateRef.current = null;
    hoveredIdRef.current = null;
    setHasDraftStart(false);
    setDrawings([]);
    drawingsRef.current = [];
    drawingsMetaRef.current = {
      symbol,
      version: 1,
      device_id: 'local-browser',
      deleted_ids: {},
    };
    syncPrimitivesState({ drawings: [], previewDrawing: null, selectedId: null, hoveredId: null });
  }, [symbol, flushPendingSave, syncPrimitivesState]);

  // 元件卸載前 flush 未存畫線並重置 rAF 追蹤值（避免 React StrictMode 雙重掛載鎖死 VRVP）
  useEffect(() => {
    return () => {
      void flushPendingSave();
      if (vrvpRafRef.current !== null) {
        window.cancelAnimationFrame(vrvpRafRef.current);
        vrvpRafRef.current = null;
      }
    };
  }, [flushPendingSave]);

  // 載入後端畫線存檔並同步進本地與 Primitive
  useEffect(() => {
    const remote = drawingsQuery.data;
    if (!remote || remote.symbol !== symbol) return;
    // 若使用者正在編輯且有待存變更，不以舊快取覆蓋本機未存修改
    if (pendingSavePayloadRef.current?.symbol === symbol) return;

    drawingsMetaRef.current = {
      symbol: remote.symbol,
      version: remote.version,
      device_id: remote.device_id || 'local-browser',
      deleted_ids: { ...(remote.deleted_ids ?? {}) },
    };
    drawingsRef.current = remote.drawings ?? [];
    setDrawings(remote.drawings ?? []);
    syncPrimitivesState({ drawings: remote.drawings ?? [] });
  }, [drawingsQuery.data, symbol, syncPrimitivesState]);

  // 切換繪圖工具時清除未完成的草稿起點
  useEffect(() => {
    draftStartRef.current = null;
    previewDrawingRef.current = null;
    setHasDraftStart(false);
    if (activeDrawingTool !== 'select') {
      setSelectedDrawingId(null);
    }
    syncPrimitivesState({ previewDrawing: null });
  }, [activeDrawingTool, setSelectedDrawingId, syncPrimitivesState]);

  // 選取狀態改變時更新 Primitive 高亮
  useEffect(() => {
    syncPrimitivesState({ selectedId: selectedDrawingId });
  }, [selectedDrawingId, syncPrimitivesState]);

  // 初始化 TradingView Lightweight Charts v5 主圖與事件監聽
  useEffect(() => {
    const container = chartContainerRef.current;
    if (!container) return;

    const palette = getChartPalette(themeRef.current, redUpRef.current);

    const chart = createChart(container, {
      width: Math.max(container.clientWidth, 320),
      height: Math.max(container.clientHeight, 260),
      layout: {
        background: { type: ColorType.Solid, color: palette.bg },
        textColor: palette.text,
        fontFamily: "'Inter', 'Noto Sans TC', system-ui, sans-serif",
        fontSize: 11,
        panes: {
          separatorColor: palette.separator,
          separatorHoverColor: palette.separatorHover,
          enableResize: true,
        },
      },
      grid: {
        vertLines: { color: palette.grid },
        horzLines: { color: palette.grid },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: palette.crosshair,
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: palette.labelBg,
        },
        horzLine: {
          color: palette.crosshair,
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: palette.labelBg,
        },
      },
      rightPriceScale: {
        borderColor: palette.border,
        scaleMargins: { top: 0.08, bottom: 0.24 },
      },
      timeScale: {
        borderColor: palette.border,
        timeVisible: false,
        rightOffset: 8,
        barSpacing: 8,
        minBarSpacing: 2,
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
      handleScale: {
        axisPressedMouseMove: true,
        mouseWheel: true,
        pinch: true,
      },
    });

    // 主圖 K 線（Pane 0）
    const candleSeries = chart.addSeries(
      CandlestickSeries,
      {
        upColor: palette.upColor,
        downColor: palette.downColor,
        wickUpColor: palette.upColor,
        wickDownColor: palette.downColor,
        borderVisible: false,
      },
      0
    );

    // 底部成交量柱狀體（Pane 0 獨立 priceScaleId，與 K 棒分層不遮擋）
    const volumeSeries = chart.addSeries(
      HistogramSeries,
      {
        priceFormat: { type: 'volume' },
        priceScaleId: 'volume',
        lastValueVisible: false,
        priceLineVisible: false,
      },
      0
    );
    chart.priceScale('volume').applyOptions({
      scaleMargins: { top: 0.8, bottom: 0 },
    });

    // 建立 v5 Markers 外掛與自訂 Canvas Primitives（布林帶填色置於最底層）
    const markersApi = createSeriesMarkers(candleSeries, []);
    const bbFillPrimitive = new BollingerBandFillPrimitive();
    const vpPrimitive = new VolumeProfilePrimitive();
    const fibPrimitive = new FibonacciPrimitive();
    const trendPrimitive = new TrendlinePrimitive();

    candleSeries.attachPrimitive(bbFillPrimitive);
    candleSeries.attachPrimitive(vpPrimitive);
    candleSeries.attachPrimitive(fibPrimitive);
    candleSeries.attachPrimitive(trendPrimitive);

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;
    markersApiRef.current = markersApi;
    bollingerFillPrimitiveRef.current = bbFillPrimitive;
    volumeProfilePrimitiveRef.current = vpPrimitive;
    fibonacciPrimitiveRef.current = fibPrimitive;
    trendlinePrimitiveRef.current = trendPrimitive;

    // 監聽可視範圍變化，即時 rAF 節流重算 VRVP
    chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
      scheduleVrvpRecalc();
    });

    // 監聽十字游標移動，即時更新左上角 OHLCV 與指標讀數列
    chart.subscribeCrosshairMove((param) => {
      const currentBars = barsRef.current;
      if (currentBars.length === 0) return;

      const updateFallbackLatest = () => {
        const latest = currentBars[currentBars.length - 1];
        const prev = currentBars.length > 1 ? currentBars[currentBars.length - 2] : null;
        const latestIndicators = indicatorSeriesRef.current
          .filter((t) => t.latestValue !== null && Number.isFinite(t.latestValue))
          .map((t) => ({
            key: t.key,
            label: t.label,
            color: t.color,
            value: t.latestValue as number,
          }));
        setCrosshairReadout({
          time: latest.time,
          open: latest.open,
          high: latest.high,
          low: latest.low,
          close: latest.close,
          volume: latest.volume,
          prevClose: prev?.close ?? null,
          indicators: latestIndicators,
        });
      };

      if (!param.time || !param.point) {
        updateFallbackLatest();
        return;
      }

      const timeStr = typeof param.time === 'string' ? param.time : String(param.time);
      const barIdx = barIndexMapRef.current.get(timeStr);
      const bar = barIdx !== undefined ? currentBars[barIdx] : undefined;
      if (!bar) {
        updateFallbackLatest();
        return;
      }

      const prevBar = barIdx !== undefined && barIdx > 0 ? currentBars[barIdx - 1] : null;
      const indicatorValues: Array<{ key: string; label: string; color: string; value: number }> =
        [];

      for (const tracker of indicatorSeriesRef.current) {
        const pt = param.seriesData.get(tracker.series);
        if (pt && 'value' in pt && typeof pt.value === 'number' && Number.isFinite(pt.value)) {
          indicatorValues.push({
            key: tracker.key,
            label: tracker.label,
            color: tracker.color,
            value: pt.value,
          });
        }
      }

      setCrosshairReadout({
        time: bar.time,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
        prevClose: prevBar?.close ?? null,
        indicators: indicatorValues,
      });
    });

    // ResizeObserver 無縫響應右側面板收合與視窗縮放
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          chart.resize(Math.floor(width), Math.floor(height));
          scheduleVrvpRecalc();
        }
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      indicatorSeriesRef.current = [];
      markersApiRef.current = null;
      costPriceLineRef.current = null;
      bollingerFillPrimitiveRef.current = null;
      volumeProfilePrimitiveRef.current = null;
      fibonacciPrimitiveRef.current = null;
      trendlinePrimitiveRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      chartRef.current = null;
      chart.remove();
    };
  }, [scheduleVrvpRecalc]);

  // 深淺色主題與台美股紅綠漲跌色即時同步
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    if (!chart || !candleSeries || !volumeSeries) return;

    const palette = getChartPalette(theme, redUp);

    chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: palette.bg },
        textColor: palette.text,
        panes: {
          separatorColor: palette.separator,
          separatorHoverColor: palette.separatorHover,
          enableResize: true,
        },
      },
      grid: {
        vertLines: { color: palette.grid },
        horzLines: { color: palette.grid },
      },
      crosshair: {
        vertLine: {
          color: palette.crosshair,
          labelBackgroundColor: palette.labelBg,
        },
        horzLine: {
          color: palette.crosshair,
          labelBackgroundColor: palette.labelBg,
        },
      },
      rightPriceScale: { borderColor: palette.border },
      timeScale: { borderColor: palette.border },
    });

    candleSeries.applyOptions({
      upColor: palette.upColor,
      downColor: palette.downColor,
      wickUpColor: palette.upColor,
      wickDownColor: palette.downColor,
      borderVisible: false,
    });

    // 重新套用底部成交量柱體顏色
    if (barsRef.current.length > 0) {
      const volData: HistogramData<Time>[] = barsRef.current.map((b) => ({
        time: b.time as Time,
        value: b.volume,
        color: b.close >= b.open ? palette.upVolumeColor : palette.downVolumeColor,
      }));
      volumeSeries.setData(volData);
    }

    bollingerFillPrimitiveRef.current?.setTheme(theme);
    syncPrimitivesState();
  }, [theme, redUp, syncPrimitivesState]);

  // 寫入 K 線與成交量資料
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    if (!chart || !candleSeries || !volumeSeries) return;

    barsRef.current = bars;
    const idxMap = new Map<string, number>();
    for (let i = 0; i < bars.length; i++) {
      idxMap.set(bars[i].time, i);
    }
    barIndexMapRef.current = idxMap;

    if (bars.length === 0) {
      lastViewportKeyRef.current = '';
      prevBarsLengthRef.current = 0;
      candleSeries.setData([]);
      volumeSeries.setData([]);
      setCrosshairReadout(null);
      setVrvpSummary(null);
      syncPrimitivesState({ bars: [] });
      return;
    }

    const viewportKey = `${symbol}:${timeframe}`;
    const isNewViewport = lastViewportKeyRef.current !== viewportKey;
    const prevRange = !isNewViewport ? chart.timeScale().getVisibleLogicalRange() : null;
    const prevLen = prevBarsLengthRef.current;

    const palette = getChartPalette(themeRef.current, redUpRef.current);

    const candleData: CandlestickData<Time>[] = bars.map((b) => ({
      time: b.time as Time,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
    }));

    const volumeData: HistogramData<Time>[] = bars.map((b) => ({
      time: b.time as Time,
      value: b.volume,
      color: b.close >= b.open ? palette.upVolumeColor : palette.downVolumeColor,
    }));

    candleSeries.setData(candleData);
    volumeSeries.setData(volumeData);

    if (isNewViewport) {
      lastViewportKeyRef.current = viewportKey;
      // 首次載入或切換股票／週期：手機寬度聚焦最近 65 根 K 棒、桌機聚焦約 125 根 K 棒
      const containerWidth = chartContainerRef.current?.clientWidth ?? 1000;
      const defaultVisibleBars = containerWidth < 640 ? 65 : 125;
      if (bars.length > defaultVisibleBars + 5) {
        chart.timeScale().setVisibleLogicalRange({
          from: bars.length - defaultVisibleBars,
          to: bars.length + 4,
        });
      } else {
        chart.timeScale().fitContent();
      }
    } else if (prevRange !== null) {
      // 同一檔股票盤中輪詢或手動刷新：保留使用者當下的縮放與拖曳位置
      const deltaBars = bars.length - prevLen;
      if (deltaBars > 0 && prevRange.to >= prevLen - 2) {
        chart.timeScale().setVisibleLogicalRange({
          from: prevRange.from + deltaBars,
          to: prevRange.to + deltaBars,
        });
      } else {
        chart.timeScale().setVisibleLogicalRange(prevRange);
      }
    }
    prevBarsLengthRef.current = bars.length;

    // 初始化左上角最新一根 K 棒讀數
    const latest = bars[bars.length - 1];
    const prev = bars.length > 1 ? bars[bars.length - 2] : null;
    setCrosshairReadout((prevReadout) => ({
      time: latest.time,
      open: latest.open,
      high: latest.high,
      low: latest.low,
      close: latest.close,
      volume: latest.volume,
      prevClose: prev?.close ?? null,
      indicators: prevReadout?.indicators ?? [],
    }));

    syncPrimitivesState({ bars });
    scheduleVrvpRecalc();
  }, [bars, symbol, timeframe, syncPrimitivesState, scheduleVrvpRecalc]);

  // 行動端切換回「圖表」分頁時，確保畫布正確取得顯示後尺寸並重算 VRVP
  useEffect(() => {
    if (!isMobile || !isVisibleOnMobile) return;
    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        const container = chartContainerRef.current;
        const chart = chartRef.current;
        if (!container || !chart) return;
        const rect = container.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          chart.resize(Math.floor(rect.width), Math.floor(rect.height));
          scheduleVrvpRecalc();
        }
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [isMobile, isVisibleOnMobile, scheduleVrvpRecalc]);

  // VRVP 開關變更時立刻重算或清空
  useEffect(() => {
    scheduleVrvpRecalc();
  }, [vrvpEnabled, scheduleVrvpRecalc]);

  // 繪製／更新「我的成本」水平虛線（依據庫存平均買進價與顯示開關）
  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    if (!candleSeries) return;

    if (costPriceLineRef.current) {
      try {
        candleSeries.removePriceLine(costPriceLineRef.current);
      } catch {
        // 忽略已移除之價格線
      }
      costPriceLineRef.current = null;
    }

    if (
      showCostLine &&
      holding &&
      holding.shares > 0 &&
      holding.avg_cost > 0 &&
      bars.length > 0
    ) {
      costPriceLineRef.current = candleSeries.createPriceLine({
        price: holding.avg_cost,
        color: '#F59E0B',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: '我的成本',
      });
    }
  }, [holding, showCostLine, bars.length]);

  // 動態渲染技術指標（主圖疊加 + 多副圖 Pane + 買賣訊號 Markers；盤中更新時原地刷新不重建 Pane）
  useEffect(() => {
    const chart = chartRef.current;
    const markersApi = markersApiRef.current;
    if (!chart) return;

    const syncBollingerFill = (indicatorList: IndicatorResult[]) => {
      const bb = indicatorList.find((ind) => ind.id === 'bollinger');
      if (!bb) {
        bollingerFillPrimitiveRef.current?.setData([], themeRef.current);
        return;
      }
      const upperSeries = bb.series.find((s) => s.key === 'bb_upper');
      const lowerSeries = bb.series.find((s) => s.key === 'bb_lower');
      if (!upperSeries || !lowerSeries) {
        bollingerFillPrimitiveRef.current?.setData([], themeRef.current);
        return;
      }
      const fillPoints: BollingerFillPoint[] = [];
      const count = Math.min(upperSeries.data.length, lowerSeries.data.length);
      for (let i = 0; i < count; i++) {
        const u = upperSeries.data[i]?.value;
        const l = lowerSeries.data[i]?.value;
        if (
          u !== null &&
          u !== undefined &&
          l !== null &&
          l !== undefined &&
          Number.isFinite(u) &&
          Number.isFinite(l)
        ) {
          fillPoints.push({ index: i, upper: u, lower: l });
        }
      }
      bollingerFillPrimitiveRef.current?.setData(fillPoints, themeRef.current);
    };

    const results = activeIndicatorRequests.length > 0 ? (indicatorComputeResult?.results ?? []) : [];
    if (results.length === 0 || bars.length === 0) {
      syncBollingerFill([]);
      for (const tracker of indicatorSeriesRef.current) {
        try {
          chart.removeSeries(tracker.series);
        } catch {
          // 忽略已移除之 series
        }
      }
      indicatorSeriesRef.current = [];
      lastIndicatorLayoutRef.current = '';

      const existingPanes = chart.panes();
      for (let i = existingPanes.length - 1; i >= 1; i--) {
        try {
          chart.removePane(i);
        } catch {
          // 忽略已移除之 pane
        }
      }

      markersApi?.setMarkers([]);
      const rootPane = chart.panes()[0];
      rootPane?.setStretchFactor(1);
      setCrosshairReadout((prev) => (prev ? { ...prev, indicators: [] } : prev));
      return;
    }

    const layoutSignature = JSON.stringify(
      results.map((ind) => ({
        id: ind.id,
        overlay: ind.overlay,
        pane_group: ind.pane_group ?? null,
        series: ind.series.map((s) => ({ key: s.key, type: s.series_type })),
      }))
    );

    const totalSeriesCount = results.reduce((sum, ind) => sum + ind.series.length, 0);
    const canUpdateInPlace =
      lastIndicatorLayoutRef.current === layoutSignature &&
      indicatorSeriesRef.current.length === totalSeriesCount;

    const allMarkers: SeriesMarker<Time>[] = [];
    for (const indicator of results) {
      for (const m of indicator.markers ?? []) {
        allMarkers.push({
          time: m.time as Time,
          position: m.position,
          color: m.color,
          shape: m.shape,
          text: m.text,
        });
      }
    }
    allMarkers.sort((a, b) => String(a.time).localeCompare(String(b.time)));

    if (canUpdateInPlace) {
      let trackerIdx = 0;
      const updatedTrackers: IndicatorSeriesTracker[] = [];
      for (const indicator of results) {
        for (const sOut of indicator.series) {
          const tracker = indicatorSeriesRef.current[trackerIdx++];
          if (sOut.series_type === 'histogram') {
            const histData: Array<HistogramData<Time> | WhitespaceData<Time>> = sOut.data.map((pt) =>
              pt.value === null || pt.value === undefined || !Number.isFinite(pt.value)
                ? { time: pt.time as Time }
                : { time: pt.time as Time, value: pt.value, color: pt.color ?? sOut.color }
            );
            (tracker.series as ISeriesApi<'Histogram', Time>).setData(histData);
          } else {
            const lineSeries = tracker.series as ISeriesApi<'Line', Time>;
            lineSeries.applyOptions({ color: sOut.color || '#38BDF8' });
            const lineData: Array<LineData<Time> | WhitespaceData<Time>> = sOut.data.map((pt) =>
              pt.value === null || pt.value === undefined || !Number.isFinite(pt.value)
                ? { time: pt.time as Time }
                : { time: pt.time as Time, value: pt.value, ...(pt.color ? { color: pt.color } : {}) }
            );
            lineSeries.setData(lineData);
          }

          let latestVal: number | null = null;
          for (let i = sOut.data.length - 1; i >= 0; i--) {
            const v = sOut.data[i].value;
            if (v !== null && v !== undefined && Number.isFinite(v)) {
              latestVal = v;
              break;
            }
          }
          updatedTrackers.push({
            ...tracker,
            label: sOut.label,
            color: sOut.color,
            latestValue: latestVal,
          });
        }
      }

      indicatorSeriesRef.current = updatedTrackers;
      markersApi?.setMarkers(allMarkers);
      syncBollingerFill(results);

      const latestIndicators = updatedTrackers
        .filter((t) => t.latestValue !== null && Number.isFinite(t.latestValue))
        .map((t) => ({
          key: t.key,
          label: t.label,
          color: t.color,
          value: t.latestValue as number,
        }));
      setCrosshairReadout((prev) => (prev ? { ...prev, indicators: latestIndicators } : prev));
      return;
    }

    // 結構變更時才清除並重建指標 series 與副圖面板，同時保留可視範圍
    const savedLogicalRange = chart.timeScale().getVisibleLogicalRange();

    for (const tracker of indicatorSeriesRef.current) {
      try {
        chart.removeSeries(tracker.series);
      } catch {
        // 若所屬 pane 已被移除則安全略過
      }
    }
    indicatorSeriesRef.current = [];

    const existingPanes = chart.panes();
    for (let i = existingPanes.length - 1; i >= 1; i--) {
      try {
        chart.removePane(i);
      } catch {
        // 忽略已移除之 pane
      }
    }

    const subPaneGroupMap = new Map<string, number>();
    let nextSubPaneIndex = 1;
    const trackers: IndicatorSeriesTracker[] = [];

    for (const indicator of results) {
      let targetPaneIndex = 0;
      if (!indicator.overlay) {
        const groupKey = indicator.pane_group || indicator.id;
        const existingIdx = subPaneGroupMap.get(groupKey);
        if (existingIdx !== undefined) {
          targetPaneIndex = existingIdx;
        } else {
          targetPaneIndex = nextSubPaneIndex;
          subPaneGroupMap.set(groupKey, targetPaneIndex);
          nextSubPaneIndex += 1;
        }
      }

      let refLinesAdded = false;

      for (const sOut of indicator.series) {
        const lineStyle = sOut.line_style === 'dashed' ? LineStyle.Dashed : LineStyle.Solid;
        const lineWidth = toLineWidth(sOut.line_width || 2);

        if (sOut.series_type === 'histogram') {
          const histSeries = chart.addSeries(
            HistogramSeries,
            {
              color: sOut.color || '#38BDF8',
              priceLineVisible: false,
              lastValueVisible: false,
            },
            targetPaneIndex
          );

          const histData: Array<HistogramData<Time> | WhitespaceData<Time>> = sOut.data.map(
            (pt) => {
              if (pt.value === null || pt.value === undefined || !Number.isFinite(pt.value)) {
                return { time: pt.time as Time };
              }
              return {
                time: pt.time as Time,
                value: pt.value,
                color: pt.color ?? sOut.color,
              };
            }
          );
          histSeries.setData(histData);

          let latestHistVal: number | null = null;
          for (let i = sOut.data.length - 1; i >= 0; i--) {
            const v = sOut.data[i].value;
            if (v !== null && v !== undefined && Number.isFinite(v)) {
              latestHistVal = v;
              break;
            }
          }

          trackers.push({
            key: `${indicator.id}:${sOut.key}`,
            label: sOut.label,
            color: sOut.color,
            series: histSeries,
            paneIndex: targetPaneIndex,
            latestValue: latestHistVal,
          });
        } else {
          const lineSeries = chart.addSeries(
            LineSeries,
            {
              color: sOut.color || '#38BDF8',
              lineWidth,
              lineStyle,
              crosshairMarkerVisible: true,
              crosshairMarkerRadius: 3,
              priceLineVisible: false,
              lastValueVisible: !indicator.overlay || indicator.id === 'triple_supertrend',
            },
            targetPaneIndex
          );

          const lineData: Array<LineData<Time> | WhitespaceData<Time>> = sOut.data.map((pt) => {
            if (pt.value === null || pt.value === undefined || !Number.isFinite(pt.value)) {
              return { time: pt.time as Time };
            }
            return {
              time: pt.time as Time,
              value: pt.value,
              ...(pt.color ? { color: pt.color } : {}),
            };
          });
          lineSeries.setData(lineData);

          // 若此副圖指標附帶水平參考線（例如 RSI 70/30、KD 80/20）則僅加入一次
          if (!indicator.overlay && !refLinesAdded && indicator.reference_lines.length > 0) {
            refLinesAdded = true;
            for (const level of indicator.reference_lines) {
              lineSeries.createPriceLine({
                price: level,
                color: 'rgba(148, 163, 184, 0.38)',
                lineWidth: 1,
                lineStyle: LineStyle.Dashed,
                axisLabelVisible: true,
                title: '',
              });
            }
          }

          let latestLineVal: number | null = null;
          for (let i = sOut.data.length - 1; i >= 0; i--) {
            const v = sOut.data[i].value;
            if (v !== null && v !== undefined && Number.isFinite(v)) {
              latestLineVal = v;
              break;
            }
          }

          trackers.push({
            key: `${indicator.id}:${sOut.key}`,
            label: sOut.label,
            color: sOut.color,
            series: lineSeries,
            paneIndex: targetPaneIndex,
            latestValue: latestLineVal,
          });
        }
      }
    }

    indicatorSeriesRef.current = trackers;
    lastIndicatorLayoutRef.current = layoutSignature;
    syncBollingerFill(results);

    // 同步將最新一期各指標讀數更新至左上角圖例
    const latestIndicators = trackers
      .filter((t) => t.latestValue !== null && Number.isFinite(t.latestValue))
      .map((t) => ({
        key: t.key,
        label: t.label,
        color: t.color,
        value: t.latestValue as number,
      }));
    setCrosshairReadout((prev) => (prev ? { ...prev, indicators: latestIndicators } : prev));

    markersApi?.setMarkers(allMarkers);

    // 調整主圖與各副圖的相對高度比例
    const updatedPanes = chart.panes();
    if (updatedPanes.length === 1) {
      updatedPanes[0].setStretchFactor(1);
    } else if (updatedPanes.length > 1) {
      const mainStretch = updatedPanes.length === 2 ? 3.2 : 2.8;
      updatedPanes[0].setStretchFactor(mainStretch);
      for (let i = 1; i < updatedPanes.length; i++) {
        updatedPanes[i].setStretchFactor(1);
      }
    }

    if (savedLogicalRange !== null) {
      chart.timeScale().setVisibleLogicalRange(savedLogicalRange);
    }
  }, [indicatorComputeResult, activeIndicatorRequests.length, bars.length]);

  // 輔助函式：將主圖容器座標 (x, y) 轉換成精準的 DrawingPoint
  const screenToDrawingPoint = useCallback((x: number, y: number): DrawingPoint | null => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const currentBars = barsRef.current;
    if (!chart || !candleSeries || currentBars.length === 0) return null;

    const plotWidth = chart.timeScale().width();
    const mainPaneHeight = chart.panes()[0]?.getHeight() ?? 0;
    if (x < 0 || x > plotWidth || y < 0 || (mainPaneHeight > 0 && y > mainPaneHeight)) {
      return null;
    }

    const logical = chart.timeScale().coordinateToLogical(x);
    if (logical === null || !Number.isFinite(logical)) return null;

    const clampedIdx = Math.max(0, Math.min(currentBars.length - 1, Math.round(logical)));
    const barTime = currentBars[clampedIdx]?.time;
    const price = candleSeries.coordinateToPrice(y);

    if (!barTime || price === null || !Number.isFinite(price)) return null;
    return {
      time: barTime,
      price: Number(price.toFixed(4)),
    };
  }, []);

  // 依 z-order 命中檢測所有畫線外掛（趨勢線 > 斐波那契 > FRVP）
  const hitTestAllDrawings = useCallback(
    (
      x: number,
      y: number
    ): { drawingId: string; part: 'point0' | 'point1' | 'body' } | null => {
      const trendHit = trendlinePrimitiveRef.current?.hitTestDetail(x, y);
      if (trendHit) {
        return {
          drawingId: trendHit.drawingId,
          part: trendHit.part === 'line' ? 'body' : trendHit.part,
        };
      }

      const fibHit = fibonacciPrimitiveRef.current?.hitTestDetail(x, y);
      if (fibHit) {
        return fibHit;
      }

      const frvpHit = volumeProfilePrimitiveRef.current?.hitTestDetail(x, y);
      if (frvpHit) {
        return frvpHit;
      }

      return null;
    },
    []
  );

  // 互動畫線、選取與端點拖曳滑鼠事件處理
  useEffect(() => {
    const container = chartContainerRef.current;
    if (!container) return;

    const getLocalCoords = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };
    };

    const handlePointerDown = (e: PointerEvent) => {
      // 僅處理滑鼠左鍵
      if (e.button !== 0) return;

      const chart = chartRef.current;
      if (!chart || barsRef.current.length === 0) return;

      const { x, y } = getLocalCoords(e);
      const plotWidth = chart.timeScale().width();
      const mainPaneHeight = chart.panes()[0]?.getHeight() ?? 0;

      // 忽略點擊價格軸、時間軸或副圖區域
      if (x < 0 || x > plotWidth || y < 0 || (mainPaneHeight > 0 && y > mainPaneHeight)) {
        return;
      }

      const tool = activeToolRef.current;

      // 模式 A：繪圖工具模式（點擊第 1 點 → 預覽 → 點擊第 2 點完成建立）
      if (tool !== 'select') {
        const point = screenToDrawingPoint(x, y);
        if (!point) return;

        e.stopPropagation();

        if (!draftStartRef.current) {
          // 落第 1 點
          draftStartRef.current = point;
          setHasDraftStart(true);
          const preview = buildDrawingObject(tool, point, point, activeColorRef.current, '__preview__');
          previewDrawingRef.current = preview;
          syncPrimitivesState({ previewDrawing: preview });
        } else {
          // 落第 2 點，正式建立畫線
          const startPoint = draftStartRef.current;
          const created = buildDrawingObject(tool, startPoint, point, activeColorRef.current);

          draftStartRef.current = null;
          previewDrawingRef.current = null;
          setHasDraftStart(false);

          const nextList = [...drawingsRef.current, created];
          drawingsRef.current = nextList;
          setDrawings(nextList);
          setSelectedDrawingId(created.id);
          setActiveDrawingTool('select');

          syncPrimitivesState({
            drawings: nextList,
            previewDrawing: null,
            selectedId: created.id,
          });
          scheduleSaveDrawings(nextList);
        }
        return;
      }

      // 模式 B：選取模式（點擊選中畫線或按住拖曳任一端點微調）
      const hit = hitTestAllDrawings(x, y);
      if (hit) {
        setSelectedDrawingId(hit.drawingId);
        syncPrimitivesState({ selectedId: hit.drawingId });

        if (hit.part === 'point0' || hit.part === 'point1') {
          dragStateRef.current = {
            drawingId: hit.drawingId,
            pointIndex: hit.part === 'point0' ? 0 : 1,
          };
          // 拖曳端點期間暫停圖表平移，避免畫面一起滑動
          chart.applyOptions({ handleScroll: { pressedMouseMove: false } });
          e.stopPropagation();
        }
      } else if (selectedIdRef.current !== null) {
        setSelectedDrawingId(null);
        syncPrimitivesState({ selectedId: null });
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      const chart = chartRef.current;
      if (!chart || barsRef.current.length === 0) return;

      const { x, y } = getLocalCoords(e);

      // 1. 正在拖曳既有畫線的某個端點
      if (dragStateRef.current) {
        const point = screenToDrawingPoint(x, y);
        if (!point) return;

        const { drawingId, pointIndex } = dragStateRef.current;
        const now = new Date().toISOString();
        const updated = drawingsRef.current.map((d) => {
          if (d.id !== drawingId || d.points.length < 2) return d;
          const nextPoints: DrawingPoint[] = [d.points[0], d.points[1]];
          nextPoints[pointIndex] = point;
          return { ...d, points: nextPoints, updated_at: now };
        });

        drawingsRef.current = updated;
        syncPrimitivesState({ drawings: updated });
        return;
      }

      // 2. 正在繪製新畫線（已落第 1 點，跟隨滑鼠即時預覽）
      if (activeToolRef.current !== 'select' && draftStartRef.current) {
        const point = screenToDrawingPoint(x, y);
        if (!point) return;

        const preview = buildDrawingObject(
          activeToolRef.current,
          draftStartRef.current,
          point,
          activeColorRef.current,
          '__preview__'
        );
        previewDrawingRef.current = preview;
        syncPrimitivesState({ previewDrawing: preview });
        return;
      }

      // 3. 選取模式下偵測懸停高亮
      if (activeToolRef.current === 'select') {
        const hit = hitTestAllDrawings(x, y);
        const nextHoverId = hit?.drawingId ?? null;
        if (nextHoverId !== hoveredIdRef.current) {
          hoveredIdRef.current = nextHoverId;
          syncPrimitivesState({ hoveredId: nextHoverId });
        }
      }
    };

    const handlePointerUp = () => {
      if (!dragStateRef.current) return;
      dragStateRef.current = null;
      chartRef.current?.applyOptions({ handleScroll: { pressedMouseMove: true } });

      // 提交最終位置並啟動防抖自動存檔
      const finalized = [...drawingsRef.current];
      setDrawings(finalized);
      scheduleSaveDrawings(finalized);
    };

    container.addEventListener('pointerdown', handlePointerDown, { capture: true });
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);

    return () => {
      container.removeEventListener('pointerdown', handlePointerDown, { capture: true });
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [
    hitTestAllDrawings,
    scheduleSaveDrawings,
    screenToDrawingPoint,
    setActiveDrawingTool,
    setSelectedDrawingId,
    syncPrimitivesState,
  ]);

  // 刪除目前選中的畫線
  const handleDeleteSelected = useCallback(() => {
    const targetId = selectedIdRef.current;
    if (!targetId) return;

    const now = new Date().toISOString();
    const nextList = drawingsRef.current.filter((d) => d.id !== targetId);
    const nextDeleted = {
      ...drawingsMetaRef.current.deleted_ids,
      [targetId]: now,
    };

    drawingsRef.current = nextList;
    setDrawings(nextList);
    setSelectedDrawingId(null);
    syncPrimitivesState({ drawings: nextList, selectedId: null });
    scheduleSaveDrawings(nextList, nextDeleted);
  }, [scheduleSaveDrawings, setSelectedDrawingId, syncPrimitivesState]);

  // 清除本檔全部畫線
  const handleClearAllDrawings = useCallback(() => {
    if (drawingsRef.current.length === 0) return;

    const now = new Date().toISOString();
    const nextDeleted = { ...drawingsMetaRef.current.deleted_ids };
    for (const d of drawingsRef.current) {
      nextDeleted[d.id] = now;
    }

    drawingsRef.current = [];
    setDrawings([]);
    setSelectedDrawingId(null);
    syncPrimitivesState({ drawings: [], selectedId: null });
    scheduleSaveDrawings([], nextDeleted);
  }, [scheduleSaveDrawings, setSelectedDrawingId, syncPrimitivesState]);

  // 修改選中畫線的顏色
  const handleChangeSelectedColor = useCallback(
    (color: string) => {
      const targetId = selectedIdRef.current;
      if (!targetId) return;
      const now = new Date().toISOString();
      const nextList = drawingsRef.current.map((d) =>
        d.id === targetId ? { ...d, color, updated_at: now } : d
      );
      drawingsRef.current = nextList;
      setDrawings(nextList);
      syncPrimitivesState({ drawings: nextList });
      scheduleSaveDrawings(nextList);
    },
    [scheduleSaveDrawings, syncPrimitivesState]
  );

  // 切換選中畫線的向右延伸選項
  const handleToggleExtendRight = useCallback(() => {
    const targetId = selectedIdRef.current;
    if (!targetId) return;
    const now = new Date().toISOString();
    const nextList = drawingsRef.current.map((d) =>
      d.id === targetId ? { ...d, extend_right: !d.extend_right, updated_at: now } : d
    );
    drawingsRef.current = nextList;
    setDrawings(nextList);
    syncPrimitivesState({ drawings: nextList });
    scheduleSaveDrawings(nextList);
  }, [scheduleSaveDrawings, syncPrimitivesState]);

  // 鍵盤快捷鍵：Delete / Backspace 刪除選中畫線、Escape 取消畫線或取消選取
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditingInput =
        target !== null &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        if (draftStartRef.current) {
          draftStartRef.current = null;
          previewDrawingRef.current = null;
          setHasDraftStart(false);
          syncPrimitivesState({ previewDrawing: null });
          return;
        }
        if (activeToolRef.current !== 'select') {
          setActiveDrawingTool('select');
          return;
        }
        if (selectedIdRef.current !== null) {
          setSelectedDrawingId(null);
          syncPrimitivesState({ selectedId: null });
        }
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && !isEditingInput) {
        if (selectedIdRef.current !== null) {
          e.preventDefault();
          handleDeleteSelected();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleDeleteSelected, setActiveDrawingTool, setSelectedDrawingId, syncPrimitivesState]);

  const selectedDrawing = useMemo(
    () => drawings.find((d) => d.id === selectedDrawingId) ?? null,
    [drawings, selectedDrawingId]
  );

  // 計算讀數列漲跌與配色
  const readoutDelta = useMemo(() => {
    if (!crosshairReadout) return null;
    const base = crosshairReadout.prevClose ?? crosshairReadout.open;
    const diff = crosshairReadout.close - base;
    const pct = base > 0 ? (diff / base) * 100 : 0;
    const isUp = diff > 0;
    const isDown = diff < 0;
    const colorClass = isUp
      ? redUp
        ? 'text-red-500 dark:text-red-400'
        : 'text-emerald-600 dark:text-emerald-400'
      : isDown
        ? redUp
          ? 'text-emerald-600 dark:text-emerald-400'
          : 'text-red-500 dark:text-red-400'
        : 'text-slate-500 dark:text-slate-400';

    return { diff, pct, colorClass };
  }, [crosshairReadout, redUp]);

  const drawingHintText = useMemo(() => {
    if (activeDrawingTool === 'select') return null;
    const labelMap: Record<Exclude<DrawingToolMode, 'select'>, string> = {
      trendline: '趨勢線',
      fibonacci: '斐波那契回撤線',
      frvp: '固定範圍成交量分佈圖（FRVP）',
    };
    const toolName = labelMap[activeDrawingTool];
    return hasDraftStart
      ? `繪製${toolName}中：請點擊第 2 點完成定位（按 Esc 取消）`
      : `${toolName}模式：請於主圖點擊第 1 個起點（按 Esc 返回游標）`;
  }, [activeDrawingTool, hasDraftStart]);

  const isLoading = ohlcvQuery.isLoading;
  const isError = ohlcvQuery.isError;
  const isEmpty = !isLoading && !isError && bars.length === 0;
  const staleCache = Boolean(ohlcvQuery.data?.stale);

  const showMobileDrawingsRow =
    isMobile &&
    (mobileDrawingsOpen || activeDrawingTool !== 'select' || selectedDrawing !== null);

  const hasExtraMobileReadout = Boolean(
    crosshairReadout &&
      (crosshairReadout.indicators.length > 0 ||
        (vrvpEnabled && vrvpSummary) ||
        (holding && holding.shares > 0))
  );

  return (
    <section className="relative flex h-full min-w-0 flex-1 flex-col bg-[#F8FAFC] dark:bg-[#0B1120]">
      {/* 頂部圖表控制列：手機精簡單列＋可摺疊繪圖列 / 桌機完整工具列 */}
      {isMobile ? (
        <div className="relative z-30 border-b border-slate-200 bg-white/90 px-2.5 py-1.5 backdrop-blur-xs dark:border-[#263142] dark:bg-[#0F172A]/95">
          <div className="flex items-center justify-between gap-1.5">
            {/* 週期分段切換：日 / 週 / 月 */}
            <div
              className="flex items-center rounded-lg border border-[#E2E8F0] bg-[#F1F5F9] p-0.5 dark:border-[#263142] dark:bg-[#0B1120]"
              role="group"
              aria-label="K 線時間週期"
            >
              {TIMEFRAME_OPTIONS.map((opt) => {
                const active = timeframe === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setTimeframe(opt.value);
                      onPersistPreferences?.({ default_timeframe: opt.value });
                    }}
                    aria-pressed={active}
                    className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-all duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
                      active
                        ? 'bg-white text-[#2563EB] shadow-xs dark:bg-[#1E293B] dark:text-[#38BDF8]'
                        : 'text-[#475569] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC]'
                    }`}
                  >
                    {opt.label.slice(0, 1)}
                  </button>
                );
              })}
            </div>

            {/* 右側精簡操作：繪圖摺疊鈕 + 刷新 + 指標 */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  if (showMobileDrawingsRow) {
                    setActiveDrawingTool('select');
                    setMobileDrawingsOpen(false);
                  } else {
                    setMobileDrawingsOpen(true);
                  }
                }}
                aria-expanded={showMobileDrawingsRow}
                title="展開或收合畫線與 VRVP 工具"
                className={`flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition-colors ${
                  showMobileDrawingsRow
                    ? 'border-sky-500/40 bg-sky-500/12 text-sky-600 dark:border-sky-400/40 dark:bg-sky-400/15 dark:text-sky-300'
                    : 'border-slate-200 bg-white text-slate-700 dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-300'
                }`}
              >
                <Pencil className="h-3.5 w-3.5 shrink-0" />
                <span>繪圖</span>
                {drawings.length > 0 && (
                  <span className="font-num rounded-full bg-slate-200/90 px-1 py-[1px] text-[10px] leading-none font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    {drawings.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleManualRefresh()}
                disabled={isManualRefreshing || ohlcvQuery.isFetching}
                title="立即刷新最新 K 線與技術指標"
                aria-label="立即刷新 K 線"
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition-all duration-200 active:scale-95 disabled:opacity-60 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    isManualRefreshing || ohlcvQuery.isFetching ? 'animate-spin text-sky-500' : ''
                  }`}
                />
              </button>

              <IndicatorMenu />

              <button
                type="button"
                onClick={() => void handleOpenAiDiagnosis()}
                title={`使用 Gemini AI 診斷 ${symbol}`}
                aria-label="AI 診斷"
                className="flex cursor-pointer items-center gap-1 rounded-lg border border-violet-500/35 bg-violet-500/10 px-2 py-1 text-xs font-semibold text-violet-700 transition-all duration-200 active:scale-95 dark:border-violet-400/35 dark:bg-violet-400/15 dark:text-violet-300"
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                <span>AI</span>
              </button>
            </div>
          </div>

          {showMobileDrawingsRow && (
            <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-slate-200/80 pt-1.5 dark:border-slate-800">
              <div className="min-w-0 flex-1 overflow-x-auto">
                <DrawingToolbar
                  selectedDrawing={selectedDrawing}
                  drawingsCount={drawings.length}
                  isSaving={isSavingDrawings}
                  onDeleteSelected={handleDeleteSelected}
                  onClearAll={handleClearAllDrawings}
                  onChangeSelectedColor={handleChangeSelectedColor}
                  onToggleExtendRight={handleToggleExtendRight}
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setActiveDrawingTool('select');
                  setMobileDrawingsOpen(false);
                }}
                className="shrink-0 cursor-pointer rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              >
                收合
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="relative z-30 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white/85 px-3 py-1.5 backdrop-blur-xs dark:border-[#263142] dark:bg-[#0F172A]/90">
          <div className="flex flex-wrap items-center gap-2">
            {/* 互動繪圖工具列 */}
            <DrawingToolbar
              selectedDrawing={selectedDrawing}
              drawingsCount={drawings.length}
              isSaving={isSavingDrawings}
              onDeleteSelected={handleDeleteSelected}
              onClearAll={handleClearAllDrawings}
              onChangeSelectedColor={handleChangeSelectedColor}
              onToggleExtendRight={handleToggleExtendRight}
            />
          </div>

          {/* 右側：即時狀態標籤、手動刷新按鈕與技術指標設定選單 */}
          <div className="flex items-center gap-2">
            <div
              title={
                marketOpen
                  ? market === 'TW'
                    ? proxyWorkerUrl
                      ? '已連線個人 Cloudflare 官方 5 秒即時通道，每 10 秒同步'
                      : '盤中每 10 秒同步（可於右上角設定免費 Cloudflare Worker 啟用台股官方 5 秒即時撮合）'
                    : '盤中每 10 秒自動更新今日即時 K 線與技術指標'
                  : '目前為休市時段，顯示最新完整日線資料'
              }
              className="hidden items-center gap-1.5 rounded-lg border border-slate-200/80 bg-slate-50/90 px-2.5 py-1 text-[11px] font-medium text-slate-600 sm:inline-flex dark:border-slate-700/80 dark:bg-slate-900/80 dark:text-slate-300"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  marketOpen
                    ? 'animate-pulse bg-emerald-500'
                    : 'bg-slate-400 dark:bg-slate-500'
                }`}
              />
              <span>{marketOpen ? '盤中每 10 秒同步' : '已收盤'}</span>
              {(ohlcvQuery.data?.updated_at || ohlcvQuery.dataUpdatedAt > 0) && (
                <span className="font-num text-slate-400 dark:text-slate-500">
                  {new Date(
                    ohlcvQuery.data?.updated_at ?? ohlcvQuery.dataUpdatedAt
                  ).toLocaleTimeString('zh-TW', {
                    hour: '2-digit',
                    minute: '2-digit',
                    ...(marketOpen ? { second: '2-digit' } : {}),
                    hour12: false,
                  })}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => void handleManualRefresh()}
              disabled={isManualRefreshing || ohlcvQuery.isFetching}
              title="立即刷新最新 K 線與技術指標"
              aria-label="立即刷新 K 線"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-all duration-200 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  isManualRefreshing || ohlcvQuery.isFetching ? 'animate-spin text-sky-500' : ''
                }`}
              />
              <span className="hidden md:inline">刷新</span>
            </button>

            <IndicatorMenu />

            <button
              type="button"
              onClick={() => void handleOpenAiDiagnosis()}
              title={`使用 Gemini AI 診斷 ${symbol} 的技術面與基本面`}
              aria-label="AI 診斷"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/12 px-2.5 py-1.5 text-xs font-semibold text-violet-700 transition-all duration-200 hover:border-violet-500/60 hover:bg-violet-500/20 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 dark:border-violet-400/40 dark:bg-violet-400/15 dark:text-violet-300 dark:hover:bg-violet-400/25"
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span>AI 診斷</span>
            </button>
          </div>
        </div>
      )}

      {/* 主圖表畫布容器 */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {/* Lightweight Charts 畫布掛載點 */}
        <div
          ref={chartContainerRef}
          className={`h-full w-full ${
            activeDrawingTool !== 'select' ? 'cursor-crosshair' : ''
          }`}
        />

        {/* 左上角即時 OHLCV 與指標十字游標讀數列（手機預設精簡單行不遮擋 K 線） */}
        {!isLoading && !isError && crosshairReadout && (
          isMobile && !mobileLegendExpanded ? (
            <div className="pointer-events-none absolute top-2 left-2.5 z-10 flex max-w-[calc(100%-4.5rem)] items-center gap-1.5">
              <div className="flex items-center gap-2 rounded-lg border border-slate-200/80 bg-white/85 px-2 py-1 text-[11px] backdrop-blur-xs dark:border-slate-800/80 dark:bg-[#0B1120]/85">
                <span className="font-num font-semibold text-slate-600 dark:text-slate-300">
                  {crosshairReadout.time.slice(5)}
                </span>
                <span className="text-slate-400 dark:text-slate-500">
                  收{' '}
                  <strong className={`font-num font-semibold ${readoutDelta?.colorClass ?? ''}`}>
                    {formatPrice(crosshairReadout.close, market)}
                  </strong>
                </span>
                {readoutDelta && (
                  <span className={`font-num font-semibold ${readoutDelta.colorClass}`}>
                    {readoutDelta.pct >= 0 ? '+' : ''}
                    {readoutDelta.pct.toFixed(2)}%
                  </span>
                )}
              </div>
              {hasExtraMobileReadout && (
                <button
                  type="button"
                  onClick={() => setMobileLegendExpanded(true)}
                  aria-expanded={false}
                  className="pointer-events-auto inline-flex cursor-pointer items-center gap-0.5 rounded-lg border border-slate-200/80 bg-white/90 px-2 py-1 text-[11px] font-medium text-slate-700 shadow-xs backdrop-blur-xs dark:border-slate-700/80 dark:bg-[#0F172A]/90 dark:text-slate-200"
                >
                  <span>指標</span>
                  <ChevronDown className="h-3 w-3" />
                </button>
              )}
            </div>
          ) : (
            <div className="pointer-events-none absolute top-2.5 left-3 z-10 flex max-w-[calc(100%-5.5rem)] flex-col gap-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-lg border border-slate-200/80 bg-white/80 px-2.5 py-1 text-[11px] backdrop-blur-xs dark:border-slate-800/80 dark:bg-[#0B1120]/80">
                <span className="font-num font-semibold text-slate-600 dark:text-slate-300">
                  {crosshairReadout.time}
                </span>
                <span className="text-slate-400 dark:text-slate-500">
                  開{' '}
                  <strong className="font-num font-semibold text-slate-800 dark:text-slate-100">
                    {formatPrice(crosshairReadout.open, market)}
                  </strong>
                </span>
                <span className="text-slate-400 dark:text-slate-500">
                  高{' '}
                  <strong className="font-num font-semibold text-slate-800 dark:text-slate-100">
                    {formatPrice(crosshairReadout.high, market)}
                  </strong>
                </span>
                <span className="text-slate-400 dark:text-slate-500">
                  低{' '}
                  <strong className="font-num font-semibold text-slate-800 dark:text-slate-100">
                    {formatPrice(crosshairReadout.low, market)}
                  </strong>
                </span>
                <span className="text-slate-400 dark:text-slate-500">
                  收{' '}
                  <strong className={`font-num font-semibold ${readoutDelta?.colorClass ?? ''}`}>
                    {formatPrice(crosshairReadout.close, market)}
                  </strong>
                </span>
                {readoutDelta && (
                  <span className={`font-num font-semibold ${readoutDelta.colorClass}`}>
                    {readoutDelta.diff >= 0 ? '+' : ''}
                    {formatPrice(readoutDelta.diff, market)} ({readoutDelta.pct >= 0 ? '+' : ''}
                    {readoutDelta.pct.toFixed(2)}%)
                  </span>
                )}
                <span className="text-slate-400 dark:text-slate-500">
                  量{' '}
                  <strong className="font-num font-semibold text-slate-700 dark:text-slate-200">
                    {formatVolume(crosshairReadout.volume)}
                  </strong>
                </span>
                {isMobile && (
                  <button
                    type="button"
                    onClick={() => setMobileLegendExpanded(false)}
                    aria-expanded={true}
                    className="pointer-events-auto ml-auto inline-flex cursor-pointer items-center gap-0.5 rounded bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <span>收合</span>
                    <ChevronUp className="h-3 w-3" />
                  </button>
                )}
              </div>

              {/* 啟用中的指標即時數值、VRVP POC 與持股成本摘要 */}
              {(crosshairReadout.indicators.length > 0 ||
                (vrvpEnabled && vrvpSummary) ||
                (holding && holding.shares > 0)) && (
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 px-1 text-[11px]">
                  {crosshairReadout.indicators.map((ind) => (
                    <span
                      key={ind.key}
                      className="inline-flex items-center gap-1 rounded bg-white/75 px-1.5 py-0.5 dark:bg-[#0B1120]/75"
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: ind.color }}
                      />
                      <span className="text-slate-500 dark:text-slate-400">{ind.label}</span>
                      <span className="font-num font-semibold text-slate-800 dark:text-slate-100">
                        {ind.value.toFixed(2)}
                      </span>
                    </span>
                  ))}
                  {vrvpEnabled && vrvpSummary && (
                    <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300">
                      <span className="h-1.5 w-1.5 rounded-full bg-orange-500" />
                      <span>VRVP POC</span>
                      <span className="font-num font-semibold">
                        {formatPrice(vrvpSummary.poc_price, market)}
                      </span>
                    </span>
                  )}
                  {holding && holding.shares > 0 && (() => {
                    const holdMetrics = computeHoldingMetrics(
                      holding,
                      quote?.price ?? crosshairReadout.close
                    );
                    return (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/12 px-1.5 py-0.5 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                        <span>持股 {formatHoldingQuantity(holding.shares, market)}</span>
                        <span className="font-num">· 均價 {formatPrice(holding.avg_cost, market)}</span>
                        {holdMetrics.roiPercent !== null && (
                          <span className="font-num font-semibold">
                            · 未實現 {holdMetrics.roiPercent >= 0 ? '+' : ''}
                            {holdMetrics.roiPercent.toFixed(2)}%
                          </span>
                        )}
                      </span>
                    );
                  })()}
                </div>
              )}
            </div>
          )
        )}

        {/* 繪圖操作引導浮動條 */}
        {drawingHintText && !isLoading && !isError && (
          <div className="pointer-events-none absolute bottom-10 left-1/2 z-20 -translate-x-1/2 rounded-full border border-sky-500/40 bg-slate-900/90 px-4 py-1.5 text-xs font-medium text-sky-200 shadow-lg backdrop-blur-xs">
            {drawingHintText}
          </div>
        )}

        {/* 離線快取低調角落提示 */}
        {staleCache && !isLoading && !isError && (
          <div
            title="目前無法即時連線至行情來源，暫時顯示本機快取 K 線資料"
            className="absolute bottom-9 left-3 z-10 flex items-center gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-700 backdrop-blur-xs dark:border-amber-400/25 dark:bg-amber-500/12 dark:text-amber-300"
          >
            <Clock className="h-3.5 w-3.5 shrink-0" />
            <span>
              快取資料（更新於 {formatCachedTime(ohlcvQuery.data?.cached_at ?? null)}）
            </span>
          </div>
        )}

        {/* 載入中骨架畫面 */}
        {isLoading && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-[#F8FAFC]/90 backdrop-blur-[2px] dark:bg-[#0B1120]/90">
            <div className="flex items-end gap-2.5 opacity-60">
              {[42, 68, 52, 86, 60, 96, 74, 58, 82].map((h, idx) => (
                <div
                  key={idx}
                  className="w-2.5 animate-pulse rounded-xs bg-slate-300 dark:bg-slate-700"
                  style={{ height: `${h}px`, animationDelay: `${idx * 70}ms` }}
                />
              ))}
            </div>
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              正在載入 {symbol} 歷史 K 線與技術指標…
            </div>
          </div>
        )}

        {/* 錯誤重試覆蓋層 */}
        {isError && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[#F8FAFC]/95 p-6 text-center dark:bg-[#0B1120]/95">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-rose-500/12 text-rose-500">
              <AlertCircle className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                無法載入 {symbol} 的 K 線資料
              </h3>
              <p className="max-w-md text-xs text-slate-500 dark:text-slate-400">
                {ohlcvQuery.error instanceof Error
                  ? ohlcvQuery.error.message
                  : '行情服務暫時無回應，請確認後端服務已啟動或稍後再試。'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                void ohlcvQuery.refetch();
              }}
              className="mt-1 inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-sky-600 dark:text-slate-950 dark:hover:bg-sky-400"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>重新載入圖表</span>
            </button>
          </div>
        )}

        {/* 無歷史資料覆蓋層 */}
        {isEmpty && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-[#F8FAFC]/95 p-6 text-center dark:bg-[#0B1120]/95">
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
              查無 {symbol} 的歷史 K 線資料
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              請確認股票代碼是否正確，或嘗試切換其他時間週期。
            </p>
            <button
              type="button"
              onClick={() => {
                void ohlcvQuery.refetch();
              }}
              className="mt-1 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>重新整理</span>
            </button>
          </div>
        )}
      </div>

      {/* Gemini AI 個股診斷報告彈窗 */}
      <AiDiagnosisModal
        open={aiDiagnosisOpen}
        onClose={() => setAiDiagnosisOpen(false)}
        context={aiDiagnosisContext}
        isPreparingData={isPreparingAiData}
      />
    </section>
  );
}
