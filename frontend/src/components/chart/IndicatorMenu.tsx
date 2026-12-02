import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronRight,
  Code2,
  FolderCode,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { apiClient } from '../../api/client';
import { useAppStore } from '../../store/useAppStore';
import type { IndicatorMetadata } from '../../types/market';

/** 內建技術指標預設清單（即使後端暫未回應，依然確保介面功能完整） */
const BUILTIN_FALLBACK_INDICATORS: IndicatorMetadata[] = [
  {
    id: 'sma',
    name: 'SMA 簡單移動平均線',
    description: '於主圖疊加四條簡單移動平均線，掌握短中長期與年線趨勢',
    category: 'builtin',
    overlay: true,
    default_params: { p1: 5, p2: 20, p3: 60, p4: 200 },
  },
  {
    id: 'ema',
    name: 'EMA 指數移動平均線',
    description: '賦予近期價格較高權重，對趨勢轉折反應更靈敏',
    category: 'builtin',
    overlay: true,
    default_params: { p1: 12, p2: 26 },
  },
  {
    id: 'bollinger',
    name: 'Bollinger Bands 布林帶',
    description: '於主圖顯示中軌均線與上下標準差通道，辨識波動收斂與突破',
    category: 'builtin',
    overlay: true,
    default_params: { length: 20, std_dev: 2.0 },
  },
  {
    id: 'supertrend',
    name: 'Supertrend 超級趨勢',
    description: '結合 ATR 波動度判斷多空趨勢切換與進出訊號',
    category: 'builtin',
    overlay: true,
    default_params: { period: 10, multiplier: 3 },
  },
  {
    id: 'macd',
    name: 'MACD 指數平滑異同移動平均線',
    description: '副圖顯示 DIF、DEA 與柱狀體，掌握動能強弱變化',
    category: 'builtin',
    overlay: false,
    default_params: { fast: 12, slow: 26, signal: 9 },
  },
  {
    id: 'rsi',
    name: 'RSI 相對強弱指標',
    description: '副圖衡量買賣超力道，附 70 / 30 參考水平線',
    category: 'builtin',
    overlay: false,
    default_params: { period: 14 },
  },
  {
    id: 'kd',
    name: 'KD 隨機指標',
    description: '副圖呈現 K 值與 D 值交叉變化，附 80 / 20 超買超賣線',
    category: 'builtin',
    overlay: false,
    default_params: { period: 9, k_smooth: 3, d_smooth: 3 },
  },
];

const PARAM_LABELS_ZH: Record<string, string> = {
  p1: '均線 1',
  p2: '均線 2',
  p3: '均線 3',
  p4: '均線 4',
  period: '週期',
  multiplier: 'ATR 倍數',
  fast: '快線週期',
  slow: '慢線週期',
  signal: '訊號週期',
  k_smooth: 'K 值平滑',
  d_smooth: 'D 值平滑',
  short_period: '短均線',
  long_period: '長均線',
  fast_period: '快線',
  slow_period: '慢線',
  length: '週期長度',
  std_dev: '標準差倍數',
  atrPeriod1: '線1 ATR週期',
  factor1: '線1 乘數',
  atrPeriod2: '線2 ATR週期',
  factor2: '線2 乘數',
  atrPeriod3: '線3 ATR週期',
  factor3: '線3 乘數',
};

function getParamLabel(key: string): string {
  return PARAM_LABELS_ZH[key] ?? key;
}

function getParamStep(key: string): number {
  if (key.startsWith('factor') || key === 'std_dev') return 0.1;
  if (key === 'multiplier') return 0.5;
  return 1;
}

function getParamMin(key: string): number {
  if (key.startsWith('factor') || key === 'std_dev') return 0.1;
  if (key === 'multiplier') return 0.5;
  if (key === 'length') return 2;
  return 1;
}

export function IndicatorMenu() {
  const [open, setOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const enabledIndicators = useAppStore((s) => s.enabledIndicators);
  const toggleIndicator = useAppStore((s) => s.toggleIndicator);
  const updateIndicatorParams = useAppStore((s) => s.updateIndicatorParams);

  const {
    data: indicatorListRes,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ['indicators-list'],
    queryFn: () => apiClient.listIndicators(),
    staleTime: 60_000,
    retry: 1,
  });

  // 點擊選單外區域或按 Escape 關閉
  useEffect(() => {
    if (!open) return;

    const handleMouseDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  // 整合後端指標清單與內建預設清單
  const { builtinOverlays, builtinOscillators, customIndicators } = useMemo(() => {
    const map = new Map<string, IndicatorMetadata>();
    for (const item of BUILTIN_FALLBACK_INDICATORS) {
      map.set(item.id, item);
    }
    for (const remote of indicatorListRes?.indicators ?? []) {
      map.set(remote.id, remote);
    }

    const all = Array.from(map.values());
    return {
      builtinOverlays: all.filter((i) => i.category === 'builtin' && i.overlay),
      builtinOscillators: all.filter((i) => i.category === 'builtin' && !i.overlay),
      customIndicators: all.filter((i) => i.category === 'custom'),
    };
  }, [indicatorListRes]);

  const activeCount = useMemo(
    () => Object.values(enabledIndicators).filter((cfg) => cfg.enabled).length,
    [enabledIndicators]
  );

  const handleParamChange = (
    meta: IndicatorMetadata,
    paramKey: string,
    rawValue: string
  ) => {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed) || parsed <= 0) return;

    const currentParams = {
      ...meta.default_params,
      ...(enabledIndicators[meta.id]?.params ?? {}),
    };
    updateIndicatorParams(meta.id, {
      ...currentParams,
      [paramKey]: parsed,
    });
  };

  const handleResetParams = (meta: IndicatorMetadata) => {
    updateIndicatorParams(meta.id, { ...meta.default_params });
  };

  const renderIndicatorRow = (meta: IndicatorMetadata) => {
    const cfg = enabledIndicators[meta.id];
    const isEnabled = Boolean(cfg?.enabled);
    const params = cfg?.params ?? meta.default_params;
    const paramEntries = Object.entries(meta.default_params);
    const hasParams = paramEntries.length > 0;
    const isExpanded = expandedId === meta.id;

    return (
      <div
        key={meta.id}
        className={`rounded-lg border transition-colors ${
          isEnabled
            ? 'border-sky-500/35 bg-sky-500/[0.06] dark:border-sky-400/30 dark:bg-sky-400/[0.07]'
            : 'border-slate-200/80 bg-white/60 hover:border-slate-300 dark:border-slate-800/90 dark:bg-slate-900/50 dark:hover:border-slate-700'
        }`}
      >
        <div className="flex items-start justify-between gap-2 px-3 py-2">
          <label className="flex flex-1 cursor-pointer items-start gap-2.5 select-none">
            <input
              type="checkbox"
              checked={isEnabled}
              onChange={() => toggleIndicator(meta.id, meta.default_params)}
              className="mt-0.5 h-4 w-4 cursor-pointer rounded border-slate-300 text-sky-500 accent-sky-500 focus:ring-sky-500 dark:border-slate-600 dark:bg-slate-800"
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                  {meta.name}
                </span>
                <span className="shrink-0 rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                  {meta.overlay ? '主圖' : '副圖'}
                </span>
              </div>
              {meta.description && (
                <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                  {meta.description}
                </p>
              )}
            </div>
          </label>

          {hasParams && (
            <button
              type="button"
              title="展開或收合參數設定"
              aria-label={`調整 ${meta.name} 參數`}
              aria-expanded={isExpanded}
              onClick={() => setExpandedId(isExpanded ? null : meta.id)}
              className="mt-0.5 flex shrink-0 cursor-pointer items-center gap-0.5 rounded-md px-1.5 py-1 text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            >
              <span>參數</span>
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>

        {hasParams && isExpanded && (
          <div className="border-t border-slate-200/70 bg-slate-50/70 px-3 py-2.5 dark:border-slate-800/80 dark:bg-slate-950/50">
            <div
              className={`grid gap-2 ${
                paramEntries.length === 2 || paramEntries.length === 4 ? 'grid-cols-2' : 'grid-cols-3'
              }`}
            >
              {paramEntries.map(([paramKey, defaultVal]) => {
                const value = params[paramKey] ?? defaultVal;
                return (
                  <label key={paramKey} className="flex flex-col gap-1">
                    <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                      {getParamLabel(paramKey)}
                    </span>
                    <input
                      type="number"
                      min={getParamMin(paramKey)}
                      max={500}
                      step={getParamStep(paramKey)}
                      value={value}
                      onChange={(e) => handleParamChange(meta, paramKey, e.target.value)}
                      className="font-num w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900 outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </label>
                );
              })}
            </div>
            <div className="mt-2 flex justify-end">
              <button
                type="button"
                onClick={() => handleResetParams(meta)}
                className="flex cursor-pointer items-center gap-1 text-[11px] font-medium text-slate-500 transition-colors hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-400"
              >
                <RotateCcw className="h-3 w-3" />
                <span>重設預設值</span>
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="開啟技術指標與自訂外掛設定"
        className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
          open || activeCount > 0
            ? 'border-sky-500/40 bg-sky-500/12 text-sky-600 hover:bg-sky-500/18 dark:border-sky-400/40 dark:bg-sky-400/15 dark:text-sky-300 dark:hover:bg-sky-400/20'
            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-300 dark:hover:bg-slate-800'
        }`}
      >
        <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
        <span className="hidden sm:inline">技術指標</span>
        <span className="sm:hidden">指標</span>
        {activeCount > 0 && (
          <span className="font-num rounded-full bg-sky-500 px-1.5 py-0.5 text-[10px] leading-none font-bold text-white dark:text-slate-950">
            {activeCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="技術指標設定選單"
          className="absolute right-0 z-50 mt-2 flex w-[min(360px,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl md:z-40 dark:border-slate-700/90 dark:bg-[#0F172A]"
        >
          {/* 標題列 */}
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-sky-500" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                技術指標設定
              </h3>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="重新掃描後端自訂指標外掛"
                aria-label="重新掃描自訂指標外掛"
                onClick={() => refetch()}
                className="flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              >
                <RefreshCw className={`h-3 w-3 ${isFetching ? 'animate-spin' : ''}`} />
                <span>重新掃描</span>
              </button>
              <button
                type="button"
                title="關閉選單"
                aria-label="關閉技術指標設定"
                onClick={() => setOpen(false)}
                className="cursor-pointer rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* 指標清單內容（可捲動） */}
          <div className="max-h-[62dvh] flex-1 space-y-4 overflow-y-auto p-3.5 md:max-h-[70vh]">
            {/* 區塊一：內建技術指標 — 主圖疊加 */}
            <section className="space-y-2">
              <div className="flex items-center justify-between px-0.5">
                <h4 className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400">
                  內建技術指標 · 主圖疊加
                </h4>
                <span className="text-[10px] text-slate-400 dark:text-slate-500">
                  疊加於 K 線主圖
                </span>
              </div>
              <div className="space-y-1.5">{builtinOverlays.map(renderIndicatorRow)}</div>
            </section>

            {/* 區塊二：內建技術指標 — 副圖震盪／動能 */}
            <section className="space-y-2">
              <div className="flex items-center justify-between px-0.5">
                <h4 className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400">
                  內建技術指標 · 獨立副圖
                </h4>
                <span className="text-[10px] text-slate-400 dark:text-slate-500">
                  自動建立下方副圖面板
                </span>
              </div>
              <div className="space-y-1.5">{builtinOscillators.map(renderIndicatorRow)}</div>
            </section>

            {/* 區塊三：自訂指標（Pine Script 轉譯外掛） */}
            <section className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800">
              <div className="flex items-center justify-between px-0.5">
                <div className="flex items-center gap-1.5">
                  <Code2 className="h-3.5 w-3.5 text-violet-500" />
                  <h4 className="text-[11px] font-semibold tracking-wider text-slate-600 dark:text-slate-300">
                    自訂指標（Pine Script 轉譯外掛）
                  </h4>
                </div>
                <span className="font-num rounded bg-violet-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-violet-600 dark:text-violet-300">
                  {customIndicators.length} 個外掛
                </span>
              </div>

              {customIndicators.length > 0 ? (
                <div className="space-y-1.5">{customIndicators.map(renderIndicatorRow)}</div>
              ) : (
                <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50/80 px-3 py-2.5 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-900/50 dark:text-slate-400">
                  目前尚未偵測到自訂外掛指標。
                </div>
              )}

              {/* Pine Script 轉譯擴充說明提示 */}
              <div className="flex items-start gap-2 rounded-lg border border-violet-500/20 bg-violet-500/[0.06] p-2.5 text-[11px] leading-relaxed text-slate-600 dark:border-violet-400/20 dark:bg-violet-500/10 dark:text-slate-300">
                <FolderCode className="mt-0.5 h-4 w-4 shrink-0 text-violet-500 dark:text-violet-400" />
                <div>
                  未來只要將 TradingView Pine Script 轉譯後的{' '}
                  <code className="font-num rounded bg-slate-200/80 px-1 py-0.5 text-[10px] text-slate-800 dark:bg-slate-800 dark:text-violet-200">
                    .py
                  </code>{' '}
                  外掛檔放入{' '}
                  <code className="font-num rounded bg-slate-200/80 px-1 py-0.5 text-[10px] text-slate-800 dark:bg-slate-800 dark:text-violet-200">
                    backend/custom_indicators/
                  </code>{' '}
                  資料夾，點擊上方「重新掃描」即可自動偵測並套用至圖表。
                </div>
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
