import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  BarChart3,
  Building2,
  Clock,
  ExternalLink,
  Newspaper,
  RefreshCw,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { MarketType, QuoteItem } from '../types/market';
import {
  formatDateTime,
  formatMarketCap,
  formatMetricNumber,
  formatPercent,
  formatPrice,
  formatRelativeTime,
  getChangeColorClasses,
} from '../utils/formatters';

export interface RightInfoPanelProps {
  symbol: string;
  market: MarketType;
  quote?: QuoteItem | null;
}

export function RightInfoPanel({ symbol, market, quote }: RightInfoPanelProps) {
  const rightPanelOpen = useAppStore((s) => s.rightPanelOpen);
  const activeRightTab = useAppStore((s) => s.activeRightTab);
  const setActiveRightTab = useAppStore((s) => s.setActiveRightTab);
  const isRedUp = useAppStore((s) => s.isRedUp);
  const redUp = isRedUp(market);

  const fundamentalsQuery = useQuery({
    queryKey: ['fundamentals', symbol],
    queryFn: () => apiClient.getFundamentals(symbol),
    enabled: Boolean(symbol) && rightPanelOpen,
    staleTime: 10 * 60 * 1000,
    retry: 1,
  });

  const newsQuery = useQuery({
    queryKey: ['news', symbol],
    queryFn: () => apiClient.getNews(symbol),
    enabled: Boolean(symbol) && rightPanelOpen,
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  const isRefreshing =
    activeRightTab === 'fundamentals'
      ? fundamentalsQuery.isFetching
      : newsQuery.isFetching;

  const handleRefresh = () => {
    if (activeRightTab === 'fundamentals') {
      void fundamentalsQuery.refetch();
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

  return (
    <aside
      aria-label="基本面與財經新聞面板"
      aria-hidden={!rightPanelOpen}
      className={`shrink-0 border-[#E2E8F0] bg-white transition-all duration-200 dark:border-[#263142] dark:bg-[#111827] ${
        rightPanelOpen
          ? 'flex w-[340px] flex-col border-l opacity-100'
          : 'w-0 overflow-hidden border-l-0 opacity-0 pointer-events-none'
      }`}
    >
      {/* 頂部分頁列 */}
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-[#E2E8F0] px-3 dark:border-[#263142]">
        <div
          className="flex items-center gap-1 rounded-lg bg-[#F1F5F9] p-0.5 dark:bg-[#0B1120]"
          role="tablist"
          aria-label="右側資訊分頁"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeRightTab === 'fundamentals'}
            onClick={() => setActiveRightTab('fundamentals')}
            className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
              activeRightTab === 'fundamentals'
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
            aria-selected={activeRightTab === 'news'}
            onClick={() => setActiveRightTab('news')}
            className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
              activeRightTab === 'news'
                ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#1E293B] dark:text-[#F8FAFC]'
                : 'text-[#475569] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC]'
            }`}
          >
            <Newspaper className="h-3.5 w-3.5" />
            <span>財經新聞</span>
            {newsItems.length > 0 && (
              <span className="font-num rounded-full bg-[#2563EB]/12 px-1.5 py-[1px] text-[10px] font-semibold text-[#2563EB] dark:bg-[#38BDF8]/15 dark:text-[#38BDF8]">
                {newsItems.length}
              </span>
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={isRefreshing}
          title={activeRightTab === 'fundamentals' ? '重新整理基本面' : '重新整理新聞'}
          aria-label="重新整理目前分頁"
          className="cursor-pointer rounded-lg p-1.5 text-[#475569] transition-all duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-50 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC] dark:focus-visible:ring-[#38BDF8]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* 內容捲動區 */}
      <div className="flex-1 overflow-y-auto p-3.5">
        {activeRightTab === 'fundamentals' ? (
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
                      ? formatMetricNumber(f.eps, 2, `${currencyPrefix} `)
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
