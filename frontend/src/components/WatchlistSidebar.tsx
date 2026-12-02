import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  GripVertical,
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
  WatchlistItem,
} from '../types/market';
import {
  formatPercent,
  formatPrice,
  formatRelativeTime,
  getChangeColorClasses,
} from '../utils/formatters';
import {
  computeHoldingMetrics,
  formatHoldingQuantity,
} from '../utils/holdingsCalc';
import {
  moveWatchlistItem,
  organizeByChangePercent,
  organizeByMarket,
  organizeByMarketAndSymbol,
  reorderWatchlistByDrag,
  type WatchlistMarketOrder,
} from '../utils/watchlistOrganize';

export interface WatchlistSidebarProps {
  isWatchlistLoading?: boolean;
  isMobile?: boolean;
  isVisibleOnMobile?: boolean;
  onSelectSymbolMobile?: (symbol: string) => void;
  onAddSymbol: (item: SearchResultItem) => void;
  onRemoveSymbol: (symbol: string) => void;
  onQuotesUpdate?: (data: QuotesResponse | undefined, isLoading: boolean) => void;
  onPersistPreferences?: (patch: Partial<UserPreferences>) => void;
  onReorderWatchlist?: (
    nextItems: WatchlistItem[],
    options?: { preferencesPatch?: Partial<UserPreferences>; successToast?: string }
  ) => void;
}

const MARKET_FILTER_OPTIONS: { value: 'ALL' | 'HOLDINGS' | MarketType; label: string }[] = [
  { value: 'ALL', label: '全部' },
  { value: 'HOLDINGS', label: '庫存' },
  { value: 'TW', label: '台股' },
  { value: 'US', label: '美股' },
];

export function WatchlistSidebar({
  isWatchlistLoading = false,
  isMobile = false,
  isVisibleOnMobile = true,
  onSelectSymbolMobile,
  onAddSymbol,
  onRemoveSymbol,
  onQuotesUpdate,
  onPersistPreferences,
  onReorderWatchlist,
}: WatchlistSidebarProps) {
  const watchlistState = useAppStore((s) => s.watchlistState);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const setSelectedSymbol = useAppStore((s) => s.setSelectedSymbol);
  const marketFilter = useAppStore((s) => s.marketFilter);
  const setMarketFilter = useAppStore((s) => s.setMarketFilter);
  const leftPanelCompact = useAppStore((s) => s.leftPanelCompact);
  const setLeftPanelCompact = useAppStore((s) => s.setLeftPanelCompact);
  const watchlistGroupByMarket = useAppStore((s) => s.watchlistGroupByMarket);
  const setWatchlistGroupByMarket = useAppStore((s) => s.setWatchlistGroupByMarket);
  const watchlistMarketOrder = useAppStore((s) => s.watchlistMarketOrder);
  const setWatchlistMarketOrder = useAppStore((s) => s.setWatchlistMarketOrder);
  const isRedUp = useAppStore((s) => s.isRedUp);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [organizeOpen, setOrganizeOpen] = useState(false);
  const [isReorderMode, setIsReorderMode] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<MarketType, boolean>>({
    TW: false,
    US: false,
  });
  const [draggingSymbol, setDraggingSymbol] = useState<string | null>(null);
  const [dragOverSymbol, setDragOverSymbol] = useState<string | null>(null);

  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const organizeRef = useRef<HTMLDivElement | null>(null);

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

  // 點擊外部或按 Escape 關閉自動補完清單與整理選單
  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(event.target as Node)
      ) {
        setDropdownOpen(false);
      }
      if (
        organizeRef.current &&
        !organizeRef.current.contains(event.target as Node)
      ) {
        setOrganizeOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOrganizeOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape);
    };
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

  const holdingsMap = useMemo(() => watchlistState?.holdings ?? {}, [watchlistState]);

  // 彙整需要輪詢的代碼（含目前選中標的與所有庫存股，確保 TopBar 與總損益同步）
  const symbolsToPoll = useMemo(() => {
    const set = new Set<string>(items.map((i) => i.symbol));
    for (const hSym of Object.keys(holdingsMap)) {
      if ((holdingsMap[hSym]?.shares ?? 0) > 0) {
        set.add(hSym);
      }
    }
    if (selectedSymbol) {
      set.add(selectedSymbol);
    }
    return Array.from(set).sort();
  }, [items, holdingsMap, selectedSymbol]);

  const pollingIntervalSec =
    watchlistState?.preferences.polling_interval_sec ?? 10;
  const effectivePollingSec = Math.max(5, Math.min(pollingIntervalSec, 10));

  // 盤中智慧自動輪詢：正常盤每 10 秒同步，美股盤前／盤後每 15 秒同步
  const quotesQuery = useQuery({
    queryKey: ['quotes', symbolsToPoll.join(',')],
    queryFn: () => apiClient.getQuotes(symbolsToPoll),
    enabled: !isWatchlistLoading && symbolsToPoll.length > 0,
    staleTime: 6_000,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data?.any_market_open) {
        return effectivePollingSec * 1000;
      }
      if (data?.us_extended_open) {
        return 15_000;
      }
      return false;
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
    if (marketFilter === 'HOLDINGS') {
      return items.filter((item) => (holdingsMap[item.symbol]?.shares ?? 0) > 0);
    }
    return items.filter((item) => item.market === marketFilter);
  }, [items, marketFilter, holdingsMap]);

  const counts = useMemo(() => {
    let tw = 0;
    let us = 0;
    let holdings = 0;
    for (const item of items) {
      if (item.market === 'TW') tw += 1;
      else us += 1;
      if ((holdingsMap[item.symbol]?.shares ?? 0) > 0) holdings += 1;
    }
    return { ALL: items.length, HOLDINGS: holdings, TW: tw, US: us };
  }, [items, holdingsMap]);

  const handleSelectSearchResult = (result: SearchResultItem) => {
    if (existingSymbolSet.has(result.symbol)) {
      setSelectedSymbol(result.symbol);
    } else {
      onAddSymbol(result);
    }
    if (isMobile) {
      onSelectSymbolMobile?.(result.symbol);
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
  const usExtendedOpen = quotesQuery.data?.us_extended_open ?? false;
  const shouldGroupByMarket =
    (marketFilter === 'ALL' || marketFilter === 'HOLDINGS') && watchlistGroupByMarket;

  const groupedSections = useMemo(() => {
    if (!shouldGroupByMarket) return [];
    const orderList: MarketType[] =
      watchlistMarketOrder === 'US_FIRST' ? ['US', 'TW'] : ['TW', 'US'];
    return orderList
      .map((mkt) => ({
        market: mkt,
        label: mkt === 'TW' ? '台股自選' : '美股自選',
        shortLabel: mkt === 'TW' ? '台股' : '美股',
        items: filteredItems.filter((item) => item.market === mkt),
      }))
      .filter((sec) => sec.items.length > 0);
  }, [shouldGroupByMarket, watchlistMarketOrder, filteredItems]);

  const toggleGroupCollapsed = (mkt: MarketType) => {
    setCollapsedGroups((prev) => ({ ...prev, [mkt]: !prev[mkt] }));
  };

  const handleToggleGroupByMarket = () => {
    const next = !watchlistGroupByMarket;
    setWatchlistGroupByMarket(next);
    onPersistPreferences?.({ watchlist_group_by_market: next });
  };

  const handleOrganizeMarketOrder = (order: WatchlistMarketOrder) => {
    setWatchlistMarketOrder(order);
    if (!watchlistGroupByMarket) {
      setWatchlistGroupByMarket(true);
    }
    const nextItems = organizeByMarket(items, order);
    onReorderWatchlist?.(nextItems, {
      preferencesPatch: {
        watchlist_group_by_market: true,
        watchlist_market_order: order,
      },
      successToast:
        order === 'TW_FIRST' ? '已將台股、美股整理歸類（台股在前）' : '已將美股、台股整理歸類（美股在前）',
    });
    setOrganizeOpen(false);
  };

  const handleOrganizeBySymbol = () => {
    const nextItems = organizeByMarketAndSymbol(items, watchlistMarketOrder);
    onReorderWatchlist?.(nextItems, {
      successToast: '已依市場與代碼由小到大完成整理',
    });
    setOrganizeOpen(false);
  };

  const handleOrganizeByChangePercent = () => {
    const nextItems = organizeByChangePercent(
      items,
      quotesMap,
      watchlistGroupByMarket,
      watchlistMarketOrder
    );
    onReorderWatchlist?.(nextItems, {
      successToast: watchlistGroupByMarket
        ? '已於台美股分區內依漲跌幅由強到弱排序'
        : '已依今日漲跌幅由強到弱排序',
    });
    setOrganizeOpen(false);
  };

  const handleMoveItem = (symbol: string, direction: 'up' | 'down') => {
    const nextItems = moveWatchlistItem(items, symbol, direction, shouldGroupByMarket);
    onReorderWatchlist?.(nextItems);
  };

  const handleDropOnItem = (targetSymbol: string) => {
    if (!draggingSymbol || draggingSymbol === targetSymbol) {
      setDraggingSymbol(null);
      setDragOverSymbol(null);
      return;
    }
    const nextItems = reorderWatchlistByDrag(
      items,
      draggingSymbol,
      targetSymbol,
      shouldGroupByMarket
    );
    onReorderWatchlist?.(nextItems);
    setDraggingSymbol(null);
    setDragOverSymbol(null);
  };

  const handleToggleCompact = (nextCompact: boolean) => {
    if (nextCompact) {
      setIsReorderMode(false);
      setOrganizeOpen(false);
    }
    setLeftPanelCompact(nextCompact);
    onPersistPreferences?.({ left_panel_compact: nextCompact });
  };

  const handleExpandAndSearch = () => {
    handleToggleCompact(false);
    window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 60);
  };

  if (leftPanelCompact && !isMobile) {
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
          ) : shouldGroupByMarket ? (
            <div>
              {groupedSections.map((sec) => {
                const isCollapsed = collapsedGroups[sec.market];
                return (
                  <div key={sec.market} className="border-b border-[#E2E8F0]/70 last:border-b-0 dark:border-[#263142]/60">
                    <button
                      type="button"
                      onClick={() => toggleGroupCollapsed(sec.market)}
                      title={`${isCollapsed ? '展開' : '收合'}${sec.label}`}
                      className="flex w-full cursor-pointer items-center justify-between bg-[#F8FAFC] px-2 py-1.5 text-[10px] font-semibold text-[#475569] transition-colors duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2563EB] dark:bg-[#0B1120]/70 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]"
                    >
                      <span className="flex items-center gap-1">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            sec.market === 'TW' ? 'bg-sky-500' : 'bg-indigo-500'
                          }`}
                        />
                        <span>{sec.shortLabel}</span>
                        <span className="font-num opacity-75">{sec.items.length}</span>
                      </span>
                      {isCollapsed ? (
                        <ChevronRight className="h-3 w-3 opacity-70" />
                      ) : (
                        <ChevronDown className="h-3 w-3 opacity-70" />
                      )}
                    </button>
                    {!isCollapsed && (
                      <ul className="divide-y divide-[#E2E8F0]/70 dark:divide-[#263142]/60">
                        {sec.items.map((item) => {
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
                );
              })}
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
                      {!quote?.market_open &&
                        quote?.extended_session &&
                        quote.extended_price !== null &&
                        quote.extended_price !== undefined && (
                          <div className="font-num truncate text-[9.5px] font-medium text-amber-700 dark:text-amber-300">
                            {quote.extended_session === 'PRE_MKT' ? '前' : '後'}{' '}
                            {formatPrice(quote.extended_price, item.market, quote.currency)}
                          </div>
                        )}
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
      className={
        isMobile
          ? isVisibleOnMobile
            ? 'flex w-full flex-1 flex-col bg-white dark:bg-[#111827]'
            : 'hidden'
          : 'flex w-[280px] shrink-0 flex-col border-r border-[#E2E8F0] bg-white transition-all duration-200 dark:border-[#263142] dark:bg-[#111827]'
      }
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
            className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] py-2 pr-8 pl-8 text-sm text-[#0F172A] placeholder:text-[#94A3B8] transition-all duration-200 focus:border-[#2563EB] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 md:py-1.5 md:text-xs dark:border-[#263142] dark:bg-[#0B1120] dark:text-[#F8FAFC] dark:placeholder:text-[#64748B] dark:focus:border-[#38BDF8] dark:focus:bg-[#0B1120] dark:focus:ring-[#38BDF8]/25"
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

      {/* 市場篩選標籤（獨立一列 4 等寬）+ 輪詢狀態與整理操作列 */}
      <div className="border-b border-[#E2E8F0] px-3 py-2.5 dark:border-[#263142]">
        <div
          className="grid grid-cols-4 gap-1 rounded-lg bg-[#F1F5F9] p-0.5 dark:bg-[#0B1120]"
          role="tablist"
          aria-label="自選股市場與庫存篩選"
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
                className={`flex cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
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

        <div className="mt-2 flex items-center justify-between gap-2">
          {/* 智慧輪詢狀態小字 */}
          <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                anyMarketOpen
                  ? 'animate-pulse bg-emerald-500'
                  : usExtendedOpen
                    ? 'animate-pulse bg-amber-500'
                    : 'bg-[#94A3B8]'
              }`}
            />
            <span className="truncate">
              {anyMarketOpen
                ? `每 ${effectivePollingSec} 秒即時同步`
                : usExtendedOpen
                  ? '美股盤前／盤後每 15 秒同步'
                  : '目前休市，已暫停輪詢'}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {/* 整理選單按鈕與下拉面板 */}
            <div ref={organizeRef} className="relative">
              <button
                type="button"
                onClick={() => setOrganizeOpen((prev) => !prev)}
                aria-expanded={organizeOpen}
                aria-haspopup="menu"
                title="整理與排序自選股"
                aria-label="整理與排序自選股"
                className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition-all duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
                  organizeOpen || isReorderMode
                    ? 'bg-[#2563EB]/12 text-[#2563EB] dark:bg-[#38BDF8]/15 dark:text-[#38BDF8]'
                    : 'text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]'
                }`}
              >
                <ArrowUpDown className="h-3.5 w-3.5" />
              </button>

              {organizeOpen && (
                <div
                  role="menu"
                  aria-label="自選股整理選單"
                  className="absolute right-0 z-40 mt-1.5 w-60 overflow-hidden rounded-xl border border-[#E2E8F0] bg-white p-1.5 shadow-2xl dark:border-[#263142] dark:bg-[#0F172A]"
                >
                  <div className="px-2 py-1 text-[10px] font-semibold tracking-wide text-[#64748B] dark:text-[#94A3B8]">
                    顯示方式
                  </div>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={watchlistGroupByMarket}
                    onClick={handleToggleGroupByMarket}
                    className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs font-medium text-[#0F172A] transition-colors duration-150 hover:bg-[#F1F5F9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:text-[#F8FAFC] dark:hover:bg-[#1E293B] dark:focus-visible:ring-[#38BDF8]"
                  >
                    <span>依市場分組顯示（台／美股）</span>
                    <span
                      className={`flex h-4 w-4 items-center justify-center rounded border ${
                        watchlistGroupByMarket
                          ? 'border-[#2563EB] bg-[#2563EB] text-white dark:border-[#38BDF8] dark:bg-[#38BDF8] dark:text-[#0B1120]'
                          : 'border-[#CBD5E1] dark:border-[#475569]'
                      }`}
                    >
                      {watchlistGroupByMarket && <Check className="h-3 w-3" />}
                    </span>
                  </button>

                  <div className="my-1.5 border-t border-[#E2E8F0] dark:border-[#263142]" />

                  <div className="px-2 py-1 text-[10px] font-semibold tracking-wide text-[#64748B] dark:text-[#94A3B8]">
                    一鍵整理順序
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleOrganizeMarketOrder('TW_FIRST')}
                    className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs text-[#0F172A] transition-colors duration-150 hover:bg-[#F1F5F9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:text-[#F8FAFC] dark:hover:bg-[#1E293B] dark:focus-visible:ring-[#38BDF8]"
                  >
                    <span>台股歸一起（台股在前）</span>
                    {watchlistGroupByMarket && watchlistMarketOrder === 'TW_FIRST' && (
                      <Check className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#38BDF8]" />
                    )}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleOrganizeMarketOrder('US_FIRST')}
                    className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs text-[#0F172A] transition-colors duration-150 hover:bg-[#F1F5F9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:text-[#F8FAFC] dark:hover:bg-[#1E293B] dark:focus-visible:ring-[#38BDF8]"
                  >
                    <span>美股歸一起（美股在前）</span>
                    {watchlistGroupByMarket && watchlistMarketOrder === 'US_FIRST' && (
                      <Check className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#38BDF8]" />
                    )}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleOrganizeBySymbol}
                    className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs text-[#0F172A] transition-colors duration-150 hover:bg-[#F1F5F9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:text-[#F8FAFC] dark:hover:bg-[#1E293B] dark:focus-visible:ring-[#38BDF8]"
                  >
                    <span>依市場＋代碼由小到大</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleOrganizeByChangePercent}
                    className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs text-[#0F172A] transition-colors duration-150 hover:bg-[#F1F5F9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:text-[#F8FAFC] dark:hover:bg-[#1E293B] dark:focus-visible:ring-[#38BDF8]"
                  >
                    <span>依今日漲跌幅由強到弱</span>
                  </button>

                  <div className="my-1.5 border-t border-[#E2E8F0] dark:border-[#263142]" />

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsReorderMode((prev) => !prev);
                      setOrganizeOpen(false);
                    }}
                    className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs font-medium text-[#2563EB] transition-colors duration-150 hover:bg-[#2563EB]/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:text-[#38BDF8] dark:hover:bg-[#38BDF8]/12 dark:focus-visible:ring-[#38BDF8]"
                  >
                    <span>{isReorderMode ? '結束手動調整順序' : '手動調整順序（拖曳／上下移）'}</span>
                  </button>
                </div>
              )}
            </div>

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
              className="hidden h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[#475569] transition-all duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] md:flex dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC] dark:focus-visible:ring-[#38BDF8]"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* 手動調整順序提示列 */}
      {isReorderMode && filteredItems.length > 0 && (
        <div className="flex items-center justify-between border-b border-sky-500/20 bg-sky-500/[0.07] px-3 py-1.5 text-[11px] dark:border-sky-400/20 dark:bg-sky-400/10">
          <span className="font-medium text-sky-700 dark:text-sky-300">
            調整順序中（可拖曳或點箭頭）
          </span>
          <button
            type="button"
            onClick={() => setIsReorderMode(false)}
            className="cursor-pointer rounded-md bg-sky-500 px-2 py-0.5 text-[11px] font-semibold text-white transition-all duration-200 hover:bg-sky-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
          >
            完成
          </button>
        </div>
      )}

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
                : marketFilter === 'HOLDINGS'
                  ? '目前尚未設定任何庫存股'
                  : `目前沒有${marketFilter === 'TW' ? '台股' : '美股'}自選標的`}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-[#64748B] dark:text-[#94A3B8]">
              {marketFilter === 'HOLDINGS'
                ? '請於右側「庫存」分頁輸入買進均價與持有股數，即可開始追蹤未實現損益。'
                : '使用上方搜尋框輸入代碼或中文名稱即可立即加入追蹤。'}
            </p>
          </div>
        ) : (() => {
          const renderItemRow = (
            item: WatchlistItem,
            idxInSection: number,
            sectionLength: number
          ) => {
            const quote = quotesMap.get(item.symbol);
            const isSelected = selectedSymbol === item.symbol;
            const redUp = isRedUp(item.market);
            const changeColors = getChangeColorClasses(
              quote?.change_percent ?? quote?.change,
              redUp
            );
            const isDragTarget =
              dragOverSymbol === item.symbol && draggingSymbol !== item.symbol;

            return (
              <li
                key={item.symbol}
                draggable={isReorderMode}
                onDragStart={(e) => {
                  if (!isReorderMode) return;
                  setDraggingSymbol(item.symbol);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', item.symbol);
                }}
                onDragOver={(e) => {
                  if (!isReorderMode) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverSymbol !== item.symbol) {
                    setDragOverSymbol(item.symbol);
                  }
                }}
                onDrop={(e) => {
                  if (!isReorderMode) return;
                  e.preventDefault();
                  handleDropOnItem(item.symbol);
                }}
                onDragEnd={() => {
                  setDraggingSymbol(null);
                  setDragOverSymbol(null);
                }}
                className={`group relative ${
                  draggingSymbol === item.symbol ? 'opacity-45' : ''
                } ${
                  isDragTarget
                    ? 'border-t-2 border-t-[#2563EB] bg-[#2563EB]/5 dark:border-t-[#38BDF8] dark:bg-[#38BDF8]/8'
                    : ''
                }`}
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (!isReorderMode) {
                      setSelectedSymbol(item.symbol);
                      if (isMobile) {
                        onSelectSymbolMobile?.(item.symbol);
                      }
                    }
                  }}
                  onKeyDown={(e) => {
                    if (!isReorderMode && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      setSelectedSymbol(item.symbol);
                      if (isMobile) {
                        onSelectSymbolMobile?.(item.symbol);
                      }
                    }
                  }}
                  className={`relative flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-3 transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2563EB] md:py-2.5 dark:focus-visible:ring-[#38BDF8] ${
                    isReorderMode || isMobile ? 'pr-3' : 'pr-8'
                  } ${
                    isSelected && !isReorderMode
                      ? 'bg-[#2563EB]/8 dark:bg-[#38BDF8]/10'
                      : 'hover:bg-[#F8FAFC] active:bg-[#F1F5F9] dark:hover:bg-[#1E293B]/55 dark:active:bg-[#1E293B]'
                  }`}
                >
                  {/* 選中指示條 */}
                  {isSelected && !isReorderMode && (
                    <span className="absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-r-full bg-[#2563EB] dark:bg-[#38BDF8]" />
                  )}

                  {/* 左側：拖曳手把（排序模式）+ 代碼、市場徽章與名稱 */}
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    {isReorderMode && (
                      <GripVertical
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0 cursor-grab text-[#94A3B8] active:cursor-grabbing dark:text-[#64748B]"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`font-num truncate text-[13px] font-semibold ${
                            isSelected && !isReorderMode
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
                        {(holdingsMap[item.symbol]?.shares ?? 0) > 0 && (
                          <span
                            title="庫存持股標的"
                            className="shrink-0 rounded bg-amber-500/15 px-1 py-[1px] text-[9px] font-semibold text-amber-700 dark:bg-amber-400/20 dark:text-amber-300"
                          >
                            持
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-[#475569] dark:text-[#94A3B8]">
                        {quote?.name || item.name}
                      </div>
                      {(() => {
                        const hold = holdingsMap[item.symbol];
                        const hasHold = Boolean(hold && hold.shares > 0);
                        const hasExt =
                          !quote?.market_open &&
                          Boolean(
                            quote?.extended_session &&
                              quote.extended_price !== null &&
                              quote.extended_price !== undefined
                          );
                        if (!hasHold && !hasExt) return null;

                        const holdMetrics = hasHold
                          ? computeHoldingMetrics(hold, quote?.price ?? null)
                          : null;
                        const holdRoiColors = getChangeColorClasses(
                          holdMetrics?.roiPercent ?? null,
                          redUp
                        );
                        const extColors = getChangeColorClasses(
                          quote?.extended_change_percent ?? quote?.extended_change,
                          redUp
                        );

                        return (
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px]">
                            {hasExt && quote?.extended_price != null && (
                              <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 px-1 py-[0.5px] dark:bg-amber-500/15">
                                <span className="font-semibold text-amber-700 dark:text-amber-300">
                                  {quote.extended_session === 'PRE_MKT' ? '盤前' : '盤後'}
                                </span>
                                <span className="font-num font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                                  {formatPrice(quote.extended_price, item.market, quote.currency)}
                                </span>
                                <span className={`font-num font-semibold ${extColors.text}`}>
                                  {formatPercent(quote.extended_change_percent)}
                                </span>
                              </span>
                            )}
                            {hasHold && hold && (
                              <span className="inline-flex items-center gap-1 text-[#475569] dark:text-[#94A3B8]">
                                <span className="font-num">
                                  {formatHoldingQuantity(hold.shares, item.market)}
                                </span>
                                {holdMetrics?.roiPercent !== null &&
                                  holdMetrics?.roiPercent !== undefined && (
                                    <span className={`font-num font-semibold ${holdRoiColors.text}`}>
                                      {formatPercent(holdMetrics.roiPercent)}
                                    </span>
                                  )}
                              </span>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </div>

                  {/* 右側：排序模式顯示上下移按鈕；一般模式顯示最新價與漲跌幅 */}
                  {isReorderMode ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={idxInSection === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleMoveItem(item.symbol, 'up');
                        }}
                        title={`將 ${item.symbol} 上移`}
                        aria-label={`將 ${item.symbol} 上移`}
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[#E2E8F0] bg-white text-[#475569] transition-all duration-150 hover:bg-[#F1F5F9] hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-35 dark:border-[#263142] dark:bg-[#0B1120] dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]"
                      >
                        <ChevronUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idxInSection === sectionLength - 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleMoveItem(item.symbol, 'down');
                        }}
                        title={`將 ${item.symbol} 下移`}
                        aria-label={`將 ${item.symbol} 下移`}
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[#E2E8F0] bg-white text-[#475569] transition-all duration-150 hover:bg-[#F1F5F9] hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-35 dark:border-[#263142] dark:bg-[#0B1120] dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]"
                      >
                        <ChevronDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveSymbol(item.symbol);
                        }}
                        title={`從自選股移除 ${item.symbol}`}
                        aria-label={`從自選股移除 ${item.symbol}`}
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-rose-500/30 bg-rose-500/10 text-rose-600 transition-all duration-150 hover:bg-rose-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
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
                  )}
                </div>

                {/* 一般模式：滑鼠移過或鍵盤聚焦時浮現的低調刪除按鈕 */}
                {!isReorderMode && (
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
                )}
              </li>
            );
          };

          if (shouldGroupByMarket) {
            return (
              <div>
                {groupedSections.map((sec) => {
                  const isCollapsed = collapsedGroups[sec.market];
                  return (
                    <div
                      key={sec.market}
                      className="border-b border-[#E2E8F0] last:border-b-0 dark:border-[#263142]"
                    >
                      <button
                        type="button"
                        onClick={() => toggleGroupCollapsed(sec.market)}
                        aria-expanded={!isCollapsed}
                        className="flex w-full cursor-pointer items-center justify-between bg-[#F8FAFC] px-3 py-1.5 text-[11px] font-semibold text-[#475569] transition-colors duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2563EB] dark:bg-[#0B1120]/70 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]"
                      >
                        <span className="flex items-center gap-1.5">
                          {isCollapsed ? (
                            <ChevronRight className="h-3.5 w-3.5 opacity-75" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 opacity-75" />
                          )}
                          <span
                            className={`h-2 w-2 rounded-full ${
                              sec.market === 'TW' ? 'bg-sky-500' : 'bg-indigo-500'
                            }`}
                          />
                          <span>{sec.label}</span>
                        </span>
                        <span className="font-num text-[10px] font-medium text-[#64748B] dark:text-[#94A3B8]">
                          {sec.items.length} 檔
                        </span>
                      </button>

                      {!isCollapsed && (
                        <ul className="divide-y divide-[#E2E8F0]/70 dark:divide-[#263142]/60">
                          {sec.items.map((item, idx) =>
                            renderItemRow(item, idx, sec.items.length)
                          )}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          }

          return (
            <ul className="divide-y divide-[#E2E8F0]/70 dark:divide-[#263142]/60">
              {filteredItems.map((item, idx) =>
                renderItemRow(item, idx, filteredItems.length)
              )}
            </ul>
          );
        })()}
      </div>
    </aside>
  );
}
