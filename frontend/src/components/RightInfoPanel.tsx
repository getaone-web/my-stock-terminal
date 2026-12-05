import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  BarChart3,
  Briefcase,
  Building2,
  Check,
  Clock,
  ExternalLink,
  Newspaper,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { MarketType, QuoteItem, UserPreferences } from '../types/market';
import {
  formatDateTime,
  formatMarketCap,
  formatMetricNumber,
  formatPercent,
  formatPrice,
  formatRelativeTime,
  getChangeColorClasses,
} from '../utils/formatters';
import {
  computeHoldingMetrics,
  computePortfolioSummary,
  formatCurrencyAmount,
  formatHoldingQuantity,
} from '../utils/holdingsCalc';

export interface RightInfoPanelProps {
  symbol: string;
  market: MarketType;
  quote?: QuoteItem | null;
  quotes?: QuoteItem[];
  isMobile?: boolean;
  mobileMode?: 'holdings' | 'info' | null;
  onSelectSymbolMobile?: (symbol: string) => void;
  onSaveHolding?: (
    symbol: string,
    payload: { shares: number; avg_cost: number; input_unit?: 'lots' | 'shares'; note?: string }
  ) => void;
  onRemoveHolding?: (symbol: string) => void;
  onPersistPreferences?: (patch: Partial<UserPreferences>) => void;
}

export function RightInfoPanel({
  symbol,
  market,
  quote,
  quotes = [],
  isMobile = false,
  mobileMode = null,
  onSelectSymbolMobile,
  onSaveHolding,
  onRemoveHolding,
  onPersistPreferences,
}: RightInfoPanelProps) {
  const rightPanelOpen = useAppStore((s) => s.rightPanelOpen);
  const activeRightTab = useAppStore((s) => s.activeRightTab);
  const setActiveRightTab = useAppStore((s) => s.setActiveRightTab);
  const setSelectedSymbol = useAppStore((s) => s.setSelectedSymbol);
  const watchlistState = useAppStore((s) => s.watchlistState);
  const showCostLine = useAppStore((s) => s.showCostLine);
  const setShowCostLine = useAppStore((s) => s.setShowCostLine);
  const isRedUp = useAppStore((s) => s.isRedUp);
  const redUp = isRedUp(market);

  const holdingsMap = useMemo(() => watchlistState?.holdings ?? {}, [watchlistState]);
  const currentHolding = holdingsMap[symbol] ?? null;

  const [qtyUnit, setQtyUnit] = useState<'lots' | 'shares'>(() =>
    market === 'TW' ? currentHolding?.input_unit ?? 'lots' : 'shares'
  );
  const [qtyInput, setQtyInput] = useState('');
  const [costInput, setCostInput] = useState('');
  const [noteInput, setNoteInput] = useState('');

  useEffect(() => {
    const existing = holdingsMap[symbol];
    const nextUnit: 'lots' | 'shares' =
      market === 'TW' ? existing?.input_unit ?? 'lots' : 'shares';
    setQtyUnit(nextUnit);
    if (existing && existing.shares > 0) {
      const displayQty =
        market === 'TW' && nextUnit === 'lots'
          ? Number((existing.shares / 1000).toFixed(4))
          : existing.shares;
      setQtyInput(String(displayQty));
      setCostInput(String(existing.avg_cost));
      setNoteInput(existing.note ?? '');
    } else {
      setQtyInput('');
      setCostInput(quote?.price && quote.price > 0 ? String(quote.price) : '');
      setNoteInput('');
    }
  }, [symbol, market, holdingsMap, quote?.price]);

  const quotesMap = useMemo(() => {
    const map = new Map<string, QuoteItem>();
    for (const q of quotes) {
      map.set(q.symbol, q);
    }
    return map;
  }, [quotes]);

  const portfolioSummary = useMemo(
    () => computePortfolioSummary(holdingsMap, watchlistState?.items ?? [], quotesMap),
    [holdingsMap, watchlistState?.items, quotesMap]
  );

  const parsedShares = useMemo(() => {
    const raw = Number(qtyInput);
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return market === 'TW' && qtyUnit === 'lots' ? raw * 1000 : raw;
  }, [qtyInput, market, qtyUnit]);

  const parsedCost = useMemo(() => {
    const raw = Number(costInput);
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  }, [costInput]);

  const draftPreview = useMemo(() => {
    if (parsedShares <= 0 || parsedCost <= 0) return null;
    return computeHoldingMetrics(
      {
        symbol,
        shares: parsedShares,
        avg_cost: parsedCost,
        updated_at: '',
      },
      quote?.price ?? null
    );
  }, [symbol, parsedShares, parsedCost, quote?.price]);

  const effectiveTab: 'fundamentals' | 'news' | 'holdings' =
    isMobile && mobileMode === 'holdings'
      ? 'holdings'
      : isMobile && mobileMode === 'info'
        ? activeRightTab === 'news'
          ? 'news'
          : 'fundamentals'
        : activeRightTab;

  const queryClient = useQueryClient();
  const [isManualRefreshing, setIsManualRefreshing] = useState(false);

  const isInfoEnabled = Boolean(symbol) && (isMobile ? mobileMode === 'info' : rightPanelOpen);

  const fundamentalsQuery = useQuery({
    queryKey: ['fundamentals', symbol],
    queryFn: () => apiClient.getFundamentals(symbol),
    enabled: isInfoEnabled,
    staleTime: 10 * 60 * 1000,
    retry: 1,
  });

  const newsQuery = useQuery({
    queryKey: ['news', symbol],
    queryFn: () => apiClient.getNews(symbol),
    enabled: isInfoEnabled,
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  const isRefreshing =
    effectiveTab === 'fundamentals'
      ? isManualRefreshing || fundamentalsQuery.isFetching
      : newsQuery.isFetching;

  const handleRefresh = async () => {
    if (effectiveTab === 'fundamentals') {
      if (!symbol) return;
      setIsManualRefreshing(true);
      try {
        const fresh = await apiClient.getFundamentals(symbol, { forceRefresh: true });
        queryClient.setQueryData(['fundamentals', symbol], fresh);
      } catch {
        await fundamentalsQuery.refetch();
      } finally {
        setIsManualRefreshing(false);
      }
    } else {
      void newsQuery.refetch();
    }
  };

  const f = fundamentalsQuery.data;
  const newsItems = newsQuery.data?.items.slice(0, 10) ?? [];

  // 計算 52 週區間位置百分比
  const low52 = f?.fifty_two_week_low ?? null;
  const high52 = f?.fifty_two_week_high ?? null;
  const currentPrice = quote?.price ?? null;
  let rangePercent: number | null = null;
  if (
    low52 !== null &&
    high52 !== null &&
    currentPrice !== null &&
    high52 > low52
  ) {
    rangePercent = Math.max(
      0,
      Math.min(100, ((currentPrice - low52) / (high52 - low52)) * 100)
    );
  }

  const revGrowthColors = getChangeColorClasses(f?.revenue_growth, redUp);
  const currencyPrefix =
    (f?.currency ?? (market === 'TW' ? 'TWD' : 'USD')) === 'TWD' ? 'NT$' : '$';

  const isHiddenMobile = isMobile && mobileMode === null;

  return (
    <aside
      aria-label="基本面與財經新聞面板"
      aria-hidden={isMobile ? isHiddenMobile : !rightPanelOpen}
      className={
        isMobile
          ? isHiddenMobile
            ? 'hidden'
            : 'flex w-full flex-1 flex-col overflow-hidden bg-white dark:bg-[#111827]'
          : `shrink-0 border-[#E2E8F0] bg-white transition-all duration-200 dark:border-[#263142] dark:bg-[#111827] ${
              rightPanelOpen
                ? 'flex w-[340px] flex-col border-l opacity-100'
                : 'w-0 overflow-hidden border-l-0 opacity-0 pointer-events-none'
            }`
      }
    >
      {/* 頂部分頁列 */}
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-[#E2E8F0] px-3 dark:border-[#263142]">
        {isMobile && mobileMode === 'holdings' ? (
          <div className="flex items-center gap-2">
            <Briefcase className="h-4 w-4 text-amber-500" />
            <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
              我的庫存管理
            </span>
            {portfolioSummary.totalCount > 0 && (
              <span className="font-num rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:bg-amber-400/20 dark:text-amber-300">
                {portfolioSummary.totalCount} 檔
              </span>
            )}
          </div>
        ) : (
          <div
            className="flex items-center gap-1 rounded-lg bg-[#F1F5F9] p-0.5 dark:bg-[#0B1120]"
            role="tablist"
            aria-label="右側資訊分頁"
          >
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === 'fundamentals'}
              onClick={() => setActiveRightTab('fundamentals')}
              className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
                effectiveTab === 'fundamentals'
                  ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#1E293B] dark:text-[#F8FAFC]'
                  : 'text-[#475569] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC]'
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5" />
              <span>基本面</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === 'news'}
              onClick={() => setActiveRightTab('news')}
              className={`flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
                effectiveTab === 'news'
                  ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#1E293B] dark:text-[#F8FAFC]'
                  : 'text-[#475569] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC]'
              }`}
            >
              <Newspaper className="h-3.5 w-3.5" />
              <span>新聞</span>
              {newsItems.length > 0 && (
                <span className="font-num rounded-full bg-[#2563EB]/12 px-1.5 py-[1px] text-[10px] font-semibold text-[#2563EB] dark:bg-[#38BDF8]/15 dark:text-[#38BDF8]">
                  {newsItems.length}
                </span>
              )}
            </button>

            {!isMobile && (
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTab === 'holdings'}
                onClick={() => setActiveRightTab('holdings')}
                className={`flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
                  effectiveTab === 'holdings'
                    ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#1E293B] dark:text-[#F8FAFC]'
                    : 'text-[#475569] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC]'
                }`}
              >
                <Briefcase className="h-3.5 w-3.5" />
                <span>庫存</span>
                {portfolioSummary.totalCount > 0 && (
                  <span className="font-num rounded-full bg-amber-500/15 px-1.5 py-[1px] text-[10px] font-semibold text-amber-700 dark:bg-amber-400/20 dark:text-amber-300">
                    {portfolioSummary.totalCount}
                  </span>
                )}
              </button>
            )}
          </div>
        )}

        {effectiveTab !== 'holdings' && (
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={effectiveTab === 'fundamentals' ? '重新整理基本面' : '重新整理新聞'}
            aria-label="重新整理目前分頁"
            className="cursor-pointer rounded-lg p-1.5 text-[#475569] transition-all duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-50 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC] dark:focus-visible:ring-[#38BDF8]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          </button>
        )}
      </div>

      {/* 內容捲動區 */}
      <div className="flex-1 overflow-y-auto p-3.5">
        {effectiveTab === 'holdings' ? (
          /* ================= 我的庫存分頁 ================= */
          <div className="space-y-3.5">
            {/* 1. 目前選中標的庫存設定卡 */}
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 dark:border-[#263142] dark:bg-[#0B1120]">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="font-num text-xs font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                      {symbol}
                    </span>
                    <span className="truncate text-[11px] text-[#475569] dark:text-[#94A3B8]">
                      {quote?.name || symbol}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                    目前市價：
                    <span className="font-num font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                      {formatPrice(quote?.price, market, quote?.currency)}
                    </span>
                  </div>
                </div>
                {currentHolding && (
                  <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-400/20 dark:text-amber-300">
                    已持股
                  </span>
                )}
              </div>

              {/* 持有數量（台股支援張/股切換） */}
              <div className="mt-3 grid grid-cols-2 gap-2.5">
                <div>
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="holding-qty-input"
                      className="text-[11px] font-medium text-[#475569] dark:text-[#94A3B8]"
                    >
                      持有數量
                    </label>
                    {market === 'TW' && (
                      <div className="flex items-center rounded border border-[#E2E8F0] bg-white p-0.5 text-[10px] dark:border-[#263142] dark:bg-[#111827]">
                        <button
                          type="button"
                          onClick={() => setQtyUnit('lots')}
                          className={`cursor-pointer rounded px-1.5 py-0.5 font-medium transition-colors ${
                            qtyUnit === 'lots'
                              ? 'bg-[#2563EB] text-white dark:bg-[#38BDF8] dark:text-[#0B1120]'
                              : 'text-[#64748B] dark:text-[#94A3B8]'
                          }`}
                        >
                          張
                        </button>
                        <button
                          type="button"
                          onClick={() => setQtyUnit('shares')}
                          className={`cursor-pointer rounded px-1.5 py-0.5 font-medium transition-colors ${
                            qtyUnit === 'shares'
                              ? 'bg-[#2563EB] text-white dark:bg-[#38BDF8] dark:text-[#0B1120]'
                              : 'text-[#64748B] dark:text-[#94A3B8]'
                          }`}
                        >
                          股
                        </button>
                      </div>
                    )}
                  </div>
                  <input
                    id="holding-qty-input"
                    type="number"
                    min="0"
                    step={market === 'TW' && qtyUnit === 'shares' ? '1' : '0.01'}
                    value={qtyInput}
                    onChange={(e) => setQtyInput(e.target.value)}
                    placeholder={market === 'TW' && qtyUnit === 'lots' ? '例：2' : '例：10'}
                    className="font-num mt-1 w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-right text-xs text-[#0F172A] placeholder:text-[#94A3B8] transition-all duration-200 focus:border-[#2563EB] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 dark:border-[#263142] dark:bg-[#111827] dark:text-[#F8FAFC] dark:placeholder:text-[#64748B] dark:focus:border-[#38BDF8] dark:focus:bg-[#0B1120] dark:focus:ring-[#38BDF8]/25"
                  />
                </div>

                <div>
                  <label
                    htmlFor="holding-cost-input"
                    className="block text-[11px] font-medium text-[#475569] dark:text-[#94A3B8]"
                  >
                    買進均價（{market === 'TW' ? 'TWD' : 'USD'}）
                  </label>
                  <input
                    id="holding-cost-input"
                    type="number"
                    min="0"
                    step="0.01"
                    value={costInput}
                    onChange={(e) => setCostInput(e.target.value)}
                    placeholder="買進成本價"
                    className="font-num mt-1.5 w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-right text-xs text-[#0F172A] placeholder:text-[#94A3B8] transition-all duration-200 focus:border-[#2563EB] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 dark:border-[#263142] dark:bg-[#111827] dark:text-[#F8FAFC] dark:placeholder:text-[#64748B] dark:focus:border-[#38BDF8] dark:focus:bg-[#0B1120] dark:focus:ring-[#38BDF8]/25"
                  />
                </div>
              </div>

              {/* 備註 */}
              <div className="mt-2.5">
                <label
                  htmlFor="holding-note-input"
                  className="block text-[11px] font-medium text-[#475569] dark:text-[#94A3B8]"
                >
                  備註（選填）
                </label>
                <input
                  id="holding-note-input"
                  type="text"
                  value={noteInput}
                  onChange={(e) => setNoteInput(e.target.value)}
                  placeholder="例如：長期存股、波段停利 10%"
                  className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs text-[#0F172A] placeholder:text-[#94A3B8] transition-all duration-200 focus:border-[#2563EB] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 dark:border-[#263142] dark:bg-[#111827] dark:text-[#F8FAFC] dark:placeholder:text-[#64748B] dark:focus:border-[#38BDF8] dark:focus:bg-[#0B1120] dark:focus:ring-[#38BDF8]/25"
                />
              </div>

              {/* 即時試算預覽 */}
              {draftPreview && (
                <div className="mt-2.5 space-y-1 rounded-lg border border-[#E2E8F0]/80 bg-white px-2.5 py-2 text-[11px] dark:border-[#263142] dark:bg-[#111827]">
                  <div className="flex items-center justify-between">
                    <span className="text-[#64748B] dark:text-[#94A3B8]">預估總成本</span>
                    <span className="font-num font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                      {formatCurrencyAmount(draftPreview.totalCost, market)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#64748B] dark:text-[#94A3B8]">預估未實現損益</span>
                    <span
                      className={`font-num font-semibold ${
                        getChangeColorClasses(draftPreview.unrealizedPnl, redUp).text
                      }`}
                    >
                      {formatCurrencyAmount(draftPreview.unrealizedPnl, market, true)} (
                      {formatPercent(draftPreview.roiPercent)})
                    </span>
                  </div>
                </div>
              )}

              {/* 操作按鈕 */}
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  disabled={parsedShares <= 0 || parsedCost <= 0}
                  onClick={() => {
                    onSaveHolding?.(symbol, {
                      shares: parsedShares,
                      avg_cost: parsedCost,
                      input_unit: market === 'TW' ? qtyUnit : 'shares',
                      note: noteInput,
                    });
                  }}
                  className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-2 text-xs font-semibold text-white transition-all duration-200 hover:bg-[#1D4ED8] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-[#38BDF8] dark:text-[#0B1120] dark:hover:bg-[#7DD3FC]"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>儲存庫存</span>
                </button>

                {currentHolding && (
                  <button
                    type="button"
                    onClick={() => onRemoveHolding?.(symbol)}
                    title={`清除 ${symbol} 庫存`}
                    className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-xs font-medium text-rose-600 transition-all duration-200 hover:bg-rose-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>清除持股</span>
                  </button>
                )}
              </div>

              {/* K 線顯示成本線開關 */}
              <label className="mt-3 flex cursor-pointer items-center justify-between border-t border-[#E2E8F0] pt-2.5 text-[11px] text-[#475569] select-none dark:border-[#263142] dark:text-[#94A3B8]">
                <span>於 K 線圖顯示我的成本均價線</span>
                <input
                  type="checkbox"
                  checked={showCostLine}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setShowCostLine(next);
                    onPersistPreferences?.({ show_cost_line: next });
                  }}
                  className="h-4 w-4 cursor-pointer rounded border-slate-300 text-amber-500 accent-amber-500 focus:ring-amber-500 dark:border-slate-600"
                />
              </label>
            </div>

            {/* 2. 分幣別總庫存資產總覽 */}
            {[portfolioSummary.tw, portfolioSummary.us]
              .filter((bucket) => bucket.count > 0)
              .map((bucket) => {
                const bucketColors = getChangeColorClasses(bucket.unrealizedPnl, isRedUp(bucket.market));
                return (
                  <div
                    key={bucket.market}
                    className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 dark:border-[#263142] dark:bg-[#0B1120]"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                        {bucket.market === 'TW' ? '台股庫存總計（TWD）' : '美股庫存總計（USD）'}
                      </span>
                      <span className="font-num rounded bg-[#E2E8F0]/70 px-1.5 py-0.5 text-[10px] font-semibold text-[#475569] dark:bg-[#1E293B] dark:text-[#94A3B8]">
                        {bucket.count} 檔
                      </span>
                    </div>

                    <div className="mt-2.5 grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded-lg border border-[#E2E8F0]/70 bg-white p-2 dark:border-[#263142] dark:bg-[#111827]">
                        <div className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">總市值</div>
                        <div className="font-num mt-0.5 text-right text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                          {formatCurrencyAmount(bucket.marketValue, bucket.market)}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#E2E8F0]/70 bg-white p-2 dark:border-[#263142] dark:bg-[#111827]">
                        <div className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">總投入成本</div>
                        <div className="font-num mt-0.5 text-right text-sm font-semibold text-[#475569] dark:text-[#CBD5E1]">
                          {formatCurrencyAmount(bucket.totalCost, bucket.market)}
                        </div>
                      </div>
                    </div>

                    <div className="mt-2 flex items-center justify-between rounded-lg border border-[#E2E8F0]/70 bg-white px-2.5 py-2 text-xs dark:border-[#263142] dark:bg-[#111827]">
                      <span className="text-[#475569] dark:text-[#94A3B8]">未實現損益</span>
                      <span className={`font-num font-bold ${bucketColors.text}`}>
                        {formatCurrencyAmount(bucket.unrealizedPnl, bucket.market, true)} (
                        {formatPercent(bucket.roiPercent)})
                      </span>
                    </div>
                  </div>
                );
              })}

            {/* 3. 全部庫存股清單 */}
            {portfolioSummary.totalCount > 0 ? (
              <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 dark:border-[#263142] dark:bg-[#0B1120]">
                <h3 className="text-xs font-semibold text-[#475569] dark:text-[#94A3B8]">
                  全部庫存明細（點擊切換圖表）
                </h3>
                <div className="mt-2 space-y-1.5">
                  {[...portfolioSummary.tw.entries, ...portfolioSummary.us.entries].map((entry) => {
                    const entryColors = getChangeColorClasses(
                      entry.metrics.unrealizedPnl,
                      isRedUp(entry.market)
                    );
                    const isCurrent = entry.holding.symbol === symbol;
                    return (
                      <button
                        key={entry.holding.symbol}
                        type="button"
                        onClick={() => {
                          setSelectedSymbol(entry.holding.symbol);
                          if (isMobile) {
                            onSelectSymbolMobile?.(entry.holding.symbol);
                          }
                        }}
                        className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border p-2 text-left transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
                          isCurrent
                            ? 'border-[#2563EB]/40 bg-[#2563EB]/8 dark:border-[#38BDF8]/40 dark:bg-[#38BDF8]/10'
                            : 'border-[#E2E8F0]/80 bg-white hover:border-[#CBD5E1] dark:border-[#263142] dark:bg-[#111827] dark:hover:border-[#334155]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-num text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                              {entry.holding.symbol}
                            </span>
                            <span className="truncate text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                              {entry.name}
                            </span>
                          </div>
                          <div className="font-num mt-0.5 text-[10px] text-[#475569] dark:text-[#94A3B8]">
                            {formatHoldingQuantity(entry.holding.shares, entry.market)} · 均價{' '}
                            {formatPrice(entry.holding.avg_cost, entry.market)}
                            {entry.currentPrice !== null
                              ? ` → ${formatPrice(entry.currentPrice, entry.market)}`
                              : ''}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className={`font-num text-xs font-semibold ${entryColors.text}`}>
                            {formatCurrencyAmount(entry.metrics.unrealizedPnl, entry.market, true)}
                          </div>
                          <div className={`font-num text-[10px] font-semibold ${entryColors.text}`}>
                            {formatPercent(entry.metrics.roiPercent)}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-4 py-6 text-center text-xs text-[#64748B] dark:border-[#334155] dark:bg-[#0B1120] dark:text-[#94A3B8]">
                尚未設定任何庫存股，請於上方輸入目前標的之持有數量與買進均價。
              </div>
            )}
          </div>
        ) : effectiveTab === 'fundamentals' ? (
          /* ================= 基本面分頁 ================= */
          fundamentalsQuery.isLoading ? (
            <div className="space-y-3" aria-label="載入基本面中">
              <div className="grid grid-cols-2 gap-2.5">
                {[0, 1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-[78px] animate-pulse rounded-xl border border-[#E2E8F0] bg-[#F1F5F9] dark:border-[#263142] dark:bg-[#1E293B]/60"
                  />
                ))}
              </div>
              <div className="h-40 animate-pulse rounded-xl border border-[#E2E8F0] bg-[#F1F5F9] dark:border-[#263142] dark:bg-[#1E293B]/60" />
              <div className="h-24 animate-pulse rounded-xl border border-[#E2E8F0] bg-[#F1F5F9] dark:border-[#263142] dark:bg-[#1E293B]/60" />
            </div>
          ) : fundamentalsQuery.isError ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-10 text-center dark:border-[#263142] dark:bg-[#0B1120]">
              <AlertCircle className="h-8 w-8 text-rose-500" />
              <p className="mt-2.5 text-sm font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                無法載入基本面資料
              </p>
              <p className="mt-1 text-xs text-[#475569] dark:text-[#94A3B8]">
                {fundamentalsQuery.error instanceof Error
                  ? fundamentalsQuery.error.message
                  : '請確認網路連線或後端服務狀態後重試。'}
              </p>
              <button
                type="button"
                onClick={() => void fundamentalsQuery.refetch()}
                className="mt-4 cursor-pointer rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-medium text-white transition-all duration-200 hover:bg-[#1D4ED8] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:bg-[#38BDF8] dark:text-[#0B1120] dark:hover:bg-[#7DD3FC]"
              >
                重新載入
              </button>
            </div>
          ) : (
            <div className="space-y-3.5">
              {/* 2x2 核心 KPI 卡片 */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 transition-all duration-200 hover:border-[#CBD5E1] dark:border-[#263142] dark:bg-[#0B1120] dark:hover:border-[#334155]">
                  <div className="text-[11px] font-medium text-[#475569] dark:text-[#94A3B8]">
                    本益比 (PE)
                  </div>
                  <div className="font-num mt-1.5 text-right text-lg font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                    {formatMetricNumber(f?.pe_ratio, 2)}
                  </div>
                </div>

                <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 transition-all duration-200 hover:border-[#CBD5E1] dark:border-[#263142] dark:bg-[#0B1120] dark:hover:border-[#334155]">
                  <div className="text-[11px] font-medium text-[#475569] dark:text-[#94A3B8]">
                    每股盈餘 (EPS)
                  </div>
                  <div className="font-num mt-1.5 text-right text-lg font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                    {f?.eps !== null && f?.eps !== undefined
                      ? f.eps < 0
                        ? `-${currencyPrefix}${formatMetricNumber(Math.abs(f.eps), 2)}`
                        : formatMetricNumber(f.eps, 2, `${currencyPrefix} `)
                      : '—'}
                  </div>
                </div>

                <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 transition-all duration-200 hover:border-[#CBD5E1] dark:border-[#263142] dark:bg-[#0B1120] dark:hover:border-[#334155]">
                  <div className="text-[11px] font-medium text-[#475569] dark:text-[#94A3B8]">
                    總市值
                  </div>
                  <div className="font-num mt-1.5 text-right text-lg font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                    {formatMarketCap(f?.market_cap, f?.market ?? market, f?.currency)}
                  </div>
                </div>

                <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 transition-all duration-200 hover:border-[#CBD5E1] dark:border-[#263142] dark:bg-[#0B1120] dark:hover:border-[#334155]">
                  <div className="text-[11px] font-medium text-[#475569] dark:text-[#94A3B8]">
                    營收年增率 (YoY)
                  </div>
                  <div
                    className={`font-num mt-1.5 text-right text-lg font-semibold ${revGrowthColors.text}`}
                  >
                    {formatPercent(f?.revenue_growth, {
                      isDecimal: true,
                      signed: true,
                      decimals: 1,
                    })}
                  </div>
                </div>
              </div>

              {/* 進階指標清單 */}
              <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 dark:border-[#263142] dark:bg-[#0B1120]">
                <h3 className="text-xs font-semibold tracking-wide text-[#475569] dark:text-[#94A3B8]">
                  關鍵估值與區間指標
                </h3>

                <div className="mt-3 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between border-b border-[#E2E8F0]/70 pb-2 dark:border-[#263142]/70">
                    <span className="text-[#475569] dark:text-[#94A3B8]">
                      預估本益比 (Forward PE)
                    </span>
                    <span className="font-num text-right font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                      {formatMetricNumber(f?.forward_pe, 2)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between border-b border-[#E2E8F0]/70 pb-2 dark:border-[#263142]/70">
                    <span className="text-[#475569] dark:text-[#94A3B8]">現金殖利率</span>
                    <span className="font-num text-right font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                      {formatPercent(f?.dividend_yield, {
                        isDecimal: true,
                        signed: false,
                        decimals: 2,
                      })}
                    </span>
                  </div>

                  {/* 52 週最高 / 最低進度條 */}
                  <div className="pt-0.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[#475569] dark:text-[#94A3B8]">
                        52 週股價區間
                      </span>
                      {rangePercent !== null && (
                        <span className="font-num text-[11px] font-medium text-[#2563EB] dark:text-[#38BDF8]">
                          位階 {rangePercent.toFixed(0)}%
                        </span>
                      )}
                    </div>

                    <div className="relative mt-2 h-2 w-full overflow-hidden rounded-full bg-[#E2E8F0] dark:bg-[#1E293B]">
                      {rangePercent !== null && (
                        <>
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-[#2563EB]/60 to-[#2563EB] dark:from-[#38BDF8]/50 dark:to-[#38BDF8]"
                            style={{ width: `${rangePercent}%` }}
                          />
                          <div
                            className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[#2563EB] shadow-sm dark:border-[#0B1120] dark:bg-[#38BDF8]"
                            style={{ left: `${rangePercent}%` }}
                          />
                        </>
                      )}
                    </div>

                    <div className="mt-1.5 flex items-center justify-between text-[11px]">
                      <div>
                        <span className="text-[#64748B] dark:text-[#94A3B8]">低 </span>
                        <span className="font-num font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                          {formatPrice(low52, f?.market ?? market, f?.currency)}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-[#64748B] dark:text-[#94A3B8]">高 </span>
                        <span className="font-num font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                          {formatPrice(high52, f?.market ?? market, f?.currency)}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* 產業與類股分類 */}
              <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 dark:border-[#263142] dark:bg-[#0B1120]">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#475569] dark:text-[#94A3B8]">
                  <Building2 className="h-3.5 w-3.5" />
                  <span>產業與類股分類</span>
                </div>
                <div className="mt-2.5 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-3">
                    <span className="shrink-0 text-[#475569] dark:text-[#94A3B8]">
                      所屬類股
                    </span>
                    <span className="truncate text-right font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                      {f?.sector || '—'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="shrink-0 text-[#475569] dark:text-[#94A3B8]">
                      細分產業
                    </span>
                    <span className="truncate text-right font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                      {f?.industry || '—'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="shrink-0 text-[#475569] dark:text-[#94A3B8]">
                      計價幣別
                    </span>
                    <span className="font-num text-right font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                      {f?.currency || (market === 'TW' ? 'TWD' : 'USD')}
                    </span>
                  </div>
                </div>
              </div>

              {/* 資料來源與快取時間 */}
              <div className="flex items-center justify-between px-1 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                <span>來源：{f?.source || '—'}</span>
                <span
                  className="inline-flex items-center gap-1"
                  title={formatDateTime(f?.cached_at)}
                >
                  <Clock className="h-3 w-3" />
                  {f?.stale ? '快取資料 · ' : ''}
                  {f?.cached_at ? formatRelativeTime(f.cached_at) : '即時更新'}
                </span>
              </div>
            </div>
          )
        ) : (
          /* ================= 財經新聞分頁 ================= */
          newsQuery.isLoading ? (
            <div className="space-y-2.5" aria-label="載入財經新聞中">
              {[0, 1, 2, 3, 4].map((i) => (
                <div
                  key={i}
                  className="h-24 animate-pulse rounded-xl border border-[#E2E8F0] bg-[#F1F5F9] dark:border-[#263142] dark:bg-[#1E293B]/60"
                />
              ))}
            </div>
          ) : newsQuery.isError ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-10 text-center dark:border-[#263142] dark:bg-[#0B1120]">
              <AlertCircle className="h-8 w-8 text-rose-500" />
              <p className="mt-2.5 text-sm font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                財經新聞抓取失敗
              </p>
              <p className="mt-1 text-xs text-[#475569] dark:text-[#94A3B8]">
                {newsQuery.error instanceof Error
                  ? newsQuery.error.message
                  : '目前無法連線至新聞來源，請稍後再試。'}
              </p>
              <button
                type="button"
                onClick={() => void newsQuery.refetch()}
                className="mt-4 cursor-pointer rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-medium text-white transition-all duration-200 hover:bg-[#1D4ED8] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:bg-[#38BDF8] dark:text-[#0B1120] dark:hover:bg-[#7DD3FC]"
              >
                重新嘗試
              </button>
            </div>
          ) : newsItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-10 text-center dark:border-[#263142] dark:bg-[#0B1120]">
              <Newspaper className="h-8 w-8 text-[#94A3B8]" />
              <p className="mt-2.5 text-sm font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                目前尚無相關財經新聞
              </p>
              <p className="mt-1 text-xs text-[#475569] dark:text-[#94A3B8]">
                稍後可點擊下方按鈕再次檢查最新動態。
              </p>
              <button
                type="button"
                onClick={() => void newsQuery.refetch()}
                className="mt-4 cursor-pointer rounded-lg border border-[#E2E8F0] bg-white px-3.5 py-1.5 text-xs font-medium text-[#0F172A] transition-all duration-200 hover:bg-[#F1F5F9] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:border-[#263142] dark:bg-[#1E293B] dark:text-[#F8FAFC] dark:hover:bg-[#334155]"
              >
                重新整理
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {newsItems.map((item, idx) => (
                <a
                  key={`${item.link}-${idx}`}
                  href={item.link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group block cursor-pointer rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 transition-all duration-200 hover:border-[#2563EB]/40 hover:bg-white hover:shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:border-[#263142] dark:bg-[#0B1120] dark:hover:border-[#38BDF8]/40 dark:hover:bg-[#1E293B]/60 dark:focus-visible:ring-[#38BDF8]"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="max-w-[170px] truncate rounded-md bg-[#E2E8F0]/70 px-1.5 py-0.5 font-medium text-[#334155] dark:bg-[#1E293B] dark:text-[#CBD5E1]">
                      {item.publisher || '財經快訊'}
                    </span>
                    <div className="flex shrink-0 items-center gap-1 text-[#64748B] dark:text-[#94A3B8]">
                      <span title={formatDateTime(item.published_at)}>
                        {formatRelativeTime(item.published_at)}
                      </span>
                      <ExternalLink className="h-3 w-3 opacity-0 transition-opacity duration-200 group-hover:opacity-100" />
                    </div>
                  </div>

                  <h4 className="mt-1.5 line-clamp-2 text-[13px] font-medium leading-snug text-[#0F172A] transition-colors duration-200 group-hover:text-[#2563EB] dark:text-[#F8FAFC] dark:group-hover:text-[#38BDF8]">
                    {item.title}
                  </h4>

                  {item.summary && (
                    <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[#475569] dark:text-[#94A3B8]">
                      {item.summary}
                    </p>
                  )}
                </a>
              ))}

              {/* 新聞快取時間尾標 */}
              <div className="flex items-center justify-between px-1 pt-1 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                <span>共顯示最新 {newsItems.length} 則新聞</span>
                <span
                  className="inline-flex items-center gap-1"
                  title={formatDateTime(newsQuery.data?.cached_at)}
                >
                  <Clock className="h-3 w-3" />
                  {newsQuery.data?.stale ? '快取 · ' : ''}
                  {newsQuery.data?.cached_at
                    ? formatRelativeTime(newsQuery.data.cached_at)
                    : '已更新'}
                </span>
              </div>
            </div>
          )
        )}
      </div>
    </aside>
  );
}
