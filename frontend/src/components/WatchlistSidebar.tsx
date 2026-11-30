import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Check,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type {
  MarketType,
  QuoteItem,
  QuotesResponse,
  SearchResultItem,
  UserPreferences,
} from '../types/market';
import {
  formatPercent,
  formatPrice,
  formatRelativeTime,
  getChangeColorClasses,
} from '../utils/formatters';

export interface WatchlistSidebarProps {
  isWatchlistLoading?: boolean;
  onAddSymbol: (item: SearchResultItem) => void;
  onRemoveSymbol: (symbol: string) => void;
  onQuotesUpdate?: (data: QuotesResponse | undefined, isLoading: boolean) => void;
  onPersistPreferences?: (patch: Partial<UserPreferences>) => void;
}

const MARKET_FILTER_OPTIONS: { value: 'ALL' | MarketType; label: string }[] = [
  { value: 'ALL', label: '全部' },
  { value: 'TW', label: '台股' },
  { value: 'US', label: '美股' },
];

export function WatchlistSidebar({
  isWatchlistLoading = false,
  onAddSymbol,
  onRemoveSymbol,
  onQuotesUpdate,
  onPersistPreferences,
}: WatchlistSidebarProps) {
  const watchlistState = useAppStore((s) => s.watchlistState);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const setSelectedSymbol = useAppStore((s) => s.setSelectedSymbol);
  const marketFilter = useAppStore((s) => s.marketFilter);
  const setMarketFilter = useAppStore((s) => s.setMarketFilter);
  const leftPanelCompact = useAppStore((s) => s.leftPanelCompact);
  const setLeftPanelCompact = useAppStore((s) => s.setLeftPanelCompact);
  const isRedUp = useAppStore((s) => s.isRedUp);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);

  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // 250ms 防抖搜尋
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (!trimmed) {
      setDebouncedQuery('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // 點擊外部關閉自動補完清單
  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(event.target as Node)
      ) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const searchQuery = useQuery({
    queryKey: ['symbol-search', debouncedQuery],
    queryFn: () => apiClient.searchSymbols(debouncedQuery),
    enabled: debouncedQuery.length > 0,
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  const searchResults = searchQuery.data?.results ?? [];

  useEffect(() => {
    setHighlightedIdx(0);
  }, [debouncedQuery, searchResults.length]);

  const items = useMemo(() => {
    const raw = watchlistState?.items ?? [];
    return [...raw].sort((a, b) => a.sort_order - b.sort_order);
  }, [watchlistState]);

  const existingSymbolSet = useMemo(
    () => new Set(items.map((i) => i.symbol)),
    [items]
  );

  // 彙整需要輪詢的代碼（含目前選中標的，確保 TopBar 報價同步）
  const symbolsToPoll = useMemo(() => {
    const set = new Set<string>(items.map((i) => i.symbol));
    if (selectedSymbol) {
      set.add(selectedSymbol);
    }
    return Array.from(set).sort();
  }, [items, selectedSymbol]);

  const pollingIntervalSec =
    watchlistState?.preferences.polling_interval_sec ?? 45;

  // 盤中智慧自動輪詢：依後端 any_market_open 動態決定是否輪詢
  const quotesQuery = useQuery({
    queryKey: ['quotes', symbolsToPoll.join(',')],
    queryFn: () => apiClient.getQuotes(symbolsToPoll),
    enabled: !isWatchlistLoading && symbolsToPoll.length > 0,
    staleTime: 20_000,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data?.any_market_open) {
        return false;
      }
      return Math.max(15, pollingIntervalSec) * 1000;
    },
    refetchIntervalInBackground: false,
    retry: 1,
  });

  useEffect(() => {
    onQuotesUpdate?.(quotesQuery.data, quotesQuery.isLoading);
  }, [quotesQuery.data, quotesQuery.isLoading, onQuotesUpdate]);

  const quotesMap = useMemo(() => {
    const map = new Map<string, QuoteItem>();
    for (const q of quotesQuery.data?.quotes ?? []) {
      map.set(q.symbol, q);
    }
    return map;
  }, [quotesQuery.data]);

  const filteredItems = useMemo(() => {
    if (marketFilter === 'ALL') return items;
    return items.filter((item) => item.market === marketFilter);
  }, [items, marketFilter]);

  const counts = useMemo(() => {
    let tw = 0;
    let us = 0;
    for (const item of items) {
      if (item.market === 'TW') tw += 1;
      else us += 1;
    }
    return { ALL: items.length, TW: tw, US: us };
  }, [items]);

  const handleSelectSearchResult = (result: SearchResultItem) => {
    if (existingSymbolSet.has(result.symbol)) {
      setSelectedSymbol(result.symbol);
    } else {
      onAddSymbol(result);
    }
    setSearchInput('');
    setDebouncedQuery('');
    setDropdownOpen(false);
    searchInputRef.current?.blur();
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      setDropdownOpen(false);
      searchInputRef.current?.blur();
      return;
    }
    if (!dropdownOpen || searchResults.length === 0) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlightedIdx((prev) => (prev + 1) % searchResults.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlightedIdx(
        (prev) => (prev - 1 + searchResults.length) % searchResults.length
      );
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const chosen = searchResults[highlightedIdx];
      if (chosen) {
        handleSelectSearchResult(chosen);
      }
    }
  };

  const anyMarketOpen = quotesQuery.data?.any_market_open ?? false;

  const handleToggleCompact = (nextCompact: boolean) => {
    setLeftPanelCompact(nextCompact);
    onPersistPreferences?.({ left_panel_compact: nextCompact });
  };

  const handleExpandAndSearch = () => {
    handleToggleCompact(false);
    window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 60);
  };

  if (leftPanelCompact) {
    return (
      <aside
        aria-label="自選股極窄清單面板"
        className="flex w-[112px] shrink-0 flex-col border-r border-[#E2E8F0] bg-white transition-all duration-200 dark:border-[#263142] dark:bg-[#111827]"
      >
        {/* 極窄條頂部控制列 */}
        <div className="flex items-center justify-between border-b border-[#E2E8F0] px-2 py-2 dark:border-[#263142]">
          <button
            type="button"
            onClick={handleExpandAndSearch}
            title="展開並搜尋股票"
            aria-label="展開並搜尋股票"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[#475569] transition-all duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC] dark:focus-visible:ring-[#38BDF8]"
          >
            <Search className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => void quotesQuery.refetch()}
            disabled={quotesQuery.isFetching}
            title="重新整理報價"
            aria-label="重新整理報價"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[#475569] transition-all duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-50 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC] dark:focus-visible:ring-[#38BDF8]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${quotesQuery.isFetching ? 'animate-spin' : ''}`}
            />
          </button>

          <button
            type="button"
            onClick={() => handleToggleCompact(false)}
            title="展開左側自選股欄"
            aria-label="展開左側自選股欄"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[#475569] transition-all duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC] dark:focus-visible:ring-[#38BDF8]"
          >
            <PanelLeftOpen className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* 極窄條自選股清單：只顯示代碼、最新價與漲跌幅 */}
        <div className="flex-1 overflow-y-auto">
          {filteredItems.length === 0 ? (
            <div className="px-2 py-8 text-center text-[10px] text-[#64748B] dark:text-[#94A3B8]">
              無標的
            </div>
          ) : (
            <ul className="divide-y divide-[#E2E8F0]/70 dark:divide-[#263142]/60">
              {filteredItems.map((item) => {
                const quote = quotesMap.get(item.symbol);
                const isSelected = selectedSymbol === item.symbol;
                const redUp = isRedUp(item.market);
                const changeColors = getChangeColorClasses(
                  quote?.change_percent ?? quote?.change,
                  redUp
                );
                const priceText = formatPrice(quote?.price, item.market, quote?.currency);
                const pctText = formatPercent(quote?.change_percent);
                const displayName = quote?.name || item.name;

                return (
                  <li key={item.symbol}>
                    <button
                      type="button"
                      onClick={() => setSelectedSymbol(item.symbol)}
                      title={`${item.symbol} ${displayName}｜${priceText} (${pctText})`}
                      className={`relative flex w-full cursor-pointer flex-col gap-0.5 px-2 py-2 text-left transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
                        isSelected
                          ? 'bg-[#2563EB]/10 dark:bg-[#38BDF8]/12'
                          : 'hover:bg-[#F8FAFC] active:bg-[#F1F5F9] dark:hover:bg-[#1E293B]/55 dark:active:bg-[#1E293B]'
                      }`}
                    >
                      {isSelected && (
                        <span className="absolute top-1 bottom-1 left-0 w-[3px] rounded-r-full bg-[#2563EB] dark:bg-[#38BDF8]" />
                      )}
                      <span
                        className={`font-num truncate text-[11px] font-semibold ${
                          isSelected
                            ? 'text-[#2563EB] dark:text-[#38BDF8]'
                            : 'text-[#0F172A] dark:text-[#F8FAFC]'
                        }`}
                      >
                        {item.symbol}
                      </span>
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-num truncate text-[10px] font-medium text-[#475569] dark:text-[#94A3B8]">
                          {priceText}
                        </span>
                        <span
                          className={`font-num shrink-0 rounded px-1 py-[0.5px] text-[9.5px] font-semibold ${changeColors.badge}`}
                        >
                          {pctText}
                        </span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    );
  }

  return (
    <aside
      aria-label="自選股清單面板"
      className="flex w-[280px] shrink-0 flex-col border-r border-[#E2E8F0] bg-white transition-all duration-200 dark:border-[#263142] dark:bg-[#111827]"
    >
      {/* 頂部即時搜尋框 */}
      <div
        ref={searchContainerRef}
        className="relative border-b border-[#E2E8F0] p-3 dark:border-[#263142]"
      >
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 h-4 w-4 text-[#64748B] dark:text-[#94A3B8]" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchInput}
            onChange={(e) => {
              setSearchInput(e.target.value);
              setDropdownOpen(true);
            }}
            onFocus={() => {
              if (searchInput.trim().length > 0) {
                setDropdownOpen(true);
              }
            }}
            onKeyDown={handleSearchKeyDown}
            placeholder="搜尋 2330、台積、8299、NVDA..."
            aria-label="搜尋台美股代碼或名稱"
            className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] py-1.5 pr-8 pl-8 text-xs text-[#0F172A] placeholder:text-[#94A3B8] transition-all duration-200 focus:border-[#2563EB] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 dark:border-[#263142] dark:bg-[#0B1120] dark:text-[#F8FAFC] dark:placeholder:text-[#64748B] dark:focus:border-[#38BDF8] dark:focus:bg-[#0B1120] dark:focus:ring-[#38BDF8]/25"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => {
                setSearchInput('');
                setDebouncedQuery('');
                setDropdownOpen(false);
                searchInputRef.current?.focus();
              }}
              aria-label="清除搜尋字串"
              className="absolute right-2 cursor-pointer rounded p-0.5 text-[#64748B] transition-all duration-200 hover:bg-[#E2E8F0] hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* 自動補完下拉清單 */}
        {dropdownOpen && searchInput.trim().length > 0 && (
          <div
            role="listbox"
            aria-label="股票搜尋結果"
            className="absolute right-3 left-3 z-40 mt-1.5 max-h-72 overflow-y-auto rounded-xl border border-[#E2E8F0] bg-white p-1 shadow-2xl dark:border-[#263142] dark:bg-[#111827]"
          >
            {searchQuery.isFetching || searchInput.trim() !== debouncedQuery ? (
              <div className="flex items-center justify-center gap-2 py-5 text-xs text-[#475569] dark:text-[#94A3B8]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#2563EB] dark:text-[#38BDF8]" />
                <span>正在搜尋台美股標的...</span>
              </div>
            ) : searchQuery.isError ? (
              <div className="px-3 py-4 text-center text-xs text-rose-600 dark:text-rose-400">
                搜尋服務暫時無法使用，請確認後端連線。
              </div>
            ) : searchResults.length === 0 ? (
              <div className="px-3 py-5 text-center text-xs text-[#475569] dark:text-[#94A3B8]">
                查無符合「{debouncedQuery}」的台股或美股標的
              </div>
            ) : (
              searchResults.map((result, idx) => {
                const alreadyAdded = existingSymbolSet.has(result.symbol);
                const isHighlighted = idx === highlightedIdx;
                return (
                  <button
                    key={result.symbol}
                    type="button"
                    role="option"
                    aria-selected={isHighlighted}
                    onMouseEnter={() => setHighlightedIdx(idx)}
                    onClick={() => handleSelectSearchResult(result)}
                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
                      isHighlighted
                        ? 'bg-[#F1F5F9] dark:bg-[#1E293B]'
                        : 'hover:bg-[#F8FAFC] dark:hover:bg-[#1E293B]/60'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-num text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                          {result.symbol}
                        </span>
                        <span
                          className={`rounded px-1 py-[1px] text-[10px] font-semibold ${
                            result.market === 'TW'
                              ? 'bg-sky-500/12 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300'
                              : 'bg-indigo-500/12 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
                          }`}
                        >
                          {result.market === 'TW' ? '台股' : '美股'}
                        </span>
                        {result.exchange && (
                          <span className="truncate text-[10px] text-[#64748B] dark:text-[#94A3B8]">
                            {result.exchange}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-[#475569] dark:text-[#94A3B8]">
                        {result.name}
                      </div>
                    </div>

                    {alreadyAdded ? (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
                        <Check className="h-3 w-3" />
                        已加入
                      </span>
                    ) : (
                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-[#2563EB]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#2563EB] dark:bg-[#38BDF8]/15 dark:text-[#38BDF8]">
                        <Plus className="h-3 w-3" />
                        加入
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* 市場篩選標籤 + 手動重新整理與輪詢狀態 */}
      <div className="border-b border-[#E2E8F0] px-3 py-2.5 dark:border-[#263142]">
        <div className="flex items-center justify-between gap-2">
          <div
            className="flex items-center gap-1 rounded-lg bg-[#F1F5F9] p-0.5 dark:bg-[#0B1120]"
            role="tablist"
            aria-label="自選股市場篩選"
          >
            {MARKET_FILTER_OPTIONS.map((opt) => {
              const active = marketFilter === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setMarketFilter(opt.value)}
                  className={`flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
                    active
                      ? 'bg-white text-[#0F172A] shadow-xs dark:bg-[#1E293B] dark:text-[#F8FAFC]'
                      : 'text-[#475569] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC]'
                  }`}
                >
                  <span>{opt.label}</span>
                  <span className="font-num text-[10px] opacity-70">
                    {counts[opt.value]}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => void quotesQuery.refetch()}
              disabled={quotesQuery.isFetching}
              title="手動重新整理全部報價"
              aria-label="重新整理報價"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[#475569] transition-all duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-50 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC] dark:focus-visible:ring-[#38BDF8]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${quotesQuery.isFetching ? 'animate-spin' : ''}`}
              />
            </button>
            <button
              type="button"
              onClick={() => handleToggleCompact(true)}
              title="縮小為極窄自選股條"
              aria-label="縮小為極窄自選股條"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[#475569] transition-all duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC] dark:focus-visible:ring-[#38BDF8]"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* 智慧輪詢狀態小字 */}
        <div className="mt-2 flex items-center justify-between text-[11px] text-[#64748B] dark:text-[#94A3B8]">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                anyMarketOpen ? 'animate-pulse bg-emerald-500' : 'bg-[#94A3B8]'
              }`}
            />
            <span>
              {anyMarketOpen
                ? `每 ${pollingIntervalSec} 秒自動更新`
                : '目前休市，已暫停輪詢省額度'}
            </span>
          </span>
          {quotesQuery.data?.server_time && (
            <span className="font-num text-[10px] opacity-80">
              {formatRelativeTime(quotesQuery.data.server_time)}
            </span>
          )}
        </div>
      </div>

      {/* 自選股列表區 */}
      <div className="flex-1 overflow-y-auto">
        {isWatchlistLoading && items.length === 0 ? (
          <div className="space-y-1.5 p-2.5" aria-label="載入自選股清單中">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div
                key={i}
                className="h-14 animate-pulse rounded-xl bg-[#F1F5F9] dark:bg-[#1E293B]/50"
              />
            ))}
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-5 py-12 text-center">
            <p className="text-xs font-medium text-[#0F172A] dark:text-[#F8FAFC]">
              {marketFilter === 'ALL'
                ? '自選股清單目前為空'
                : `目前沒有${marketFilter === 'TW' ? '台股' : '美股'}自選標的`}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-[#64748B] dark:text-[#94A3B8]">
              使用上方搜尋框輸入代碼或中文名稱即可立即加入追蹤。
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-[#E2E8F0]/70 dark:divide-[#263142]/60">
            {filteredItems.map((item) => {
              const quote = quotesMap.get(item.symbol);
              const isSelected = selectedSymbol === item.symbol;
              const redUp = isRedUp(item.market);
              const changeColors = getChangeColorClasses(
                quote?.change_percent ?? quote?.change,
                redUp
              );

              return (
                <li key={item.symbol} className="group relative">
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedSymbol(item.symbol)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedSymbol(item.symbol);
                      }
                    }}
                    className={`relative flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2.5 pr-8 transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
                      isSelected
                        ? 'bg-[#2563EB]/8 dark:bg-[#38BDF8]/10'
                        : 'hover:bg-[#F8FAFC] active:bg-[#F1F5F9] dark:hover:bg-[#1E293B]/55 dark:active:bg-[#1E293B]'
                    }`}
                  >
                    {/* 選中指示條 */}
                    {isSelected && (
                      <span className="absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-r-full bg-[#2563EB] dark:bg-[#38BDF8]" />
                    )}

                    {/* 左側：代碼、市場徽章與名稱 */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`font-num truncate text-[13px] font-semibold ${
                            isSelected
                              ? 'text-[#2563EB] dark:text-[#38BDF8]'
                              : 'text-[#0F172A] dark:text-[#F8FAFC]'
                          }`}
                        >
                          {item.symbol}
                        </span>
                        <span
                          className={`shrink-0 rounded px-1 py-[1px] text-[9px] font-semibold ${
                            item.market === 'TW'
                              ? 'bg-sky-500/10 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300'
                              : 'bg-indigo-500/10 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
                          }`}
                        >
                          {item.market === 'TW' ? '台' : '美'}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-[#475569] dark:text-[#94A3B8]">
                        {quote?.name || item.name}
                      </div>
                    </div>

                    {/* 右側：最新價與漲跌幅 Badge（等寬右對齊） */}
                    <div className="shrink-0 text-right">
                      {quotesQuery.isLoading && !quote ? (
                        <div className="space-y-1">
                          <div className="ml-auto h-3.5 w-14 animate-pulse rounded bg-[#F1F5F9] dark:bg-[#1E293B]" />
                          <div className="ml-auto h-4 w-12 animate-pulse rounded bg-[#F1F5F9] dark:bg-[#1E293B]" />
                        </div>
                      ) : (
                        <>
                          <div className="font-num text-right text-[13px] font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                            {formatPrice(quote?.price, item.market, quote?.currency)}
                          </div>
                          <div className="mt-0.5 flex justify-end">
                            <span
                              className={`font-num inline-block rounded px-1.5 py-[1px] text-right text-[11px] font-semibold ${changeColors.badge}`}
                            >
                              {formatPercent(quote?.change_percent)}
                            </span>
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* 滑鼠移過或鍵盤聚焦時浮現的低調刪除按鈕 */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveSymbol(item.symbol);
                    }}
                    title={`從自選股移除 ${item.symbol}`}
                    aria-label={`從自選股移除 ${item.symbol}`}
                    className="absolute top-1/2 right-1.5 -translate-y-1/2 cursor-pointer rounded-md p-1 text-[#94A3B8] opacity-0 transition-all duration-200 hover:bg-rose-500/12 hover:text-rose-600 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 group-hover:opacity-100 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
