import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
} from 'lucide-react';
import { apiClient } from './api/client';
import { AiSettingsModal } from './components/AiSettingsModal';
import { ChartWorkspace } from './components/ChartWorkspace';
import { MobileBottomNav } from './components/MobileBottomNav';
import { RightInfoPanel } from './components/RightInfoPanel';
import {
  SyncConflictModal,
  type ConflictStrategy,
} from './components/SyncConflictModal';
import { TopBar } from './components/TopBar';
import { WatchlistSidebar } from './components/WatchlistSidebar';
import { useIsMobile } from './hooks/useIsMobile';
import { useAppStore } from './store/useAppStore';
import type {
  HoldingPosition,
  MarketType,
  QuoteItem,
  QuotesResponse,
  SearchResultItem,
  SyncConflictInfo,
  UserPreferences,
  WatchlistItem,
  WatchlistState,
} from './types/market';

type ToastVariant = 'success' | 'info' | 'warning' | 'error';

interface ToastItem {
  id: string;
  message: string;
  variant: ToastVariant;
}

function inferMarketFromSymbol(symbol: string): MarketType {
  const upper = symbol.toUpperCase();
  if (upper.endsWith('.TW') || upper.endsWith('.TWO')) {
    return 'TW';
  }
  return 'US';
}

export default function App() {
  const queryClient = useQueryClient();

  const watchlistState = useAppStore((s) => s.watchlistState);
  const setWatchlistState = useAppStore((s) => s.setWatchlistState);
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const setSelectedSymbol = useAppStore((s) => s.setSelectedSymbol);
  const setTimeframe = useAppStore((s) => s.setTimeframe);
  const setSyncStatus = useAppStore((s) => s.setSyncStatus);
  const activeConflict = useAppStore((s) => s.activeConflict);
  const setActiveConflict = useAppStore((s) => s.setActiveConflict);
  const mobileTab = useAppStore((s) => s.mobileTab);
  const setMobileTab = useAppStore((s) => s.setMobileTab);
  const isMobile = useIsMobile();

  const [quotesResponse, setQuotesResponse] = useState<QuotesResponse | undefined>(
    undefined
  );
  const [isQuotesLoading, setIsQuotesLoading] = useState(false);
  const [isSyncBusy, setIsSyncBusy] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const hasInitializedTimeframeRef = useRef(false);
  const hasAutoPulledRef = useRef(false);
  const saveSeqRef = useRef(0);

  const pushToast = useCallback(
    (message: string, variant: ToastVariant = 'info') => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setToasts((prev) => [...prev.slice(-3), { id, message, variant }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3800);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // 啟動時載入自選股與偏好設定
  const watchlistQuery = useQuery({
    queryKey: ['watchlist'],
    queryFn: () => apiClient.getWatchlist(),
    staleTime: 60_000,
    retry: 1,
  });

  // 啟動時檢查 Google 雲端硬碟同步狀態
  const syncStatusQuery = useQuery({
    queryKey: ['sync-status'],
    queryFn: () => apiClient.getSyncStatus(),
    staleTime: 30_000,
    retry: 1,
  });

  useEffect(() => {
    if (watchlistQuery.data) {
      setWatchlistState(watchlistQuery.data);
      if (
        !hasInitializedTimeframeRef.current &&
        watchlistQuery.data.preferences?.default_timeframe
      ) {
        hasInitializedTimeframeRef.current = true;
        setTimeframe(watchlistQuery.data.preferences.default_timeframe);
      }
    }
  }, [watchlistQuery.data, setWatchlistState, setTimeframe]);

  useEffect(() => {
    if (syncStatusQuery.data) {
      setSyncStatus(syncStatusQuery.data);
    }
  }, [syncStatusQuery.data, setSyncStatus]);

  const invalidateDrawingsQueries = useCallback(async () => {
    await queryClient.invalidateQueries({
      predicate: (query) =>
        query.queryKey.some(
          (part) =>
            typeof part === 'string' && part.toLowerCase().includes('drawing')
        ),
    });
  }, [queryClient]);

  // 若已登入 Google 雲端硬碟，啟動時於背景自動執行一次 pull 同步最新清單與畫線
  useEffect(() => {
    const status = syncStatusQuery.data;
    if (
      !status ||
      !status.authenticated ||
      status.sync_state === 'auth_expired' ||
      hasAutoPulledRef.current
    ) {
      return;
    }

    hasAutoPulledRef.current = true;
    let cancelled = false;

    const runInitialPull = async () => {
      setIsSyncBusy(true);
      try {
        const res = await apiClient.pullFromGoogleDrive();
        if (cancelled) return;

        setSyncStatus(res.status);
        if (res.conflicts.length > 0) {
          setActiveConflict(res.conflicts[0]);
          pushToast('偵測到多台電腦同步衝突，請選擇合併方式', 'warning');
        } else if (res.synced_files.length > 0) {
          const latestWatchlist = await apiClient.getWatchlist();
          if (!cancelled) {
            setWatchlistState(latestWatchlist);
            await queryClient.invalidateQueries({ queryKey: ['watchlist'] });
            await invalidateDrawingsQueries();
            pushToast(
              `已從 Google 雲端硬碟自動同步（${res.synced_files.length} 個檔案）`,
              'success'
            );
          }
        }
      } catch {
        // 背景自動拉取失敗不打斷本機看盤流程
      } finally {
        if (!cancelled) {
          setIsSyncBusy(false);
        }
      }
    };

    void runInitialPull();
    return () => {
      cancelled = true;
    };
  }, [
    syncStatusQuery.data,
    setSyncStatus,
    setActiveConflict,
    setWatchlistState,
    queryClient,
    invalidateDrawingsQueries,
    pushToast,
  ]);

  const handleQuotesUpdate = useCallback(
    (data: QuotesResponse | undefined, isLoading: boolean) => {
      setQuotesResponse(data);
      setIsQuotesLoading(isLoading);
    },
    []
  );

  // 統一保存自選股與偏好變更並處理雲端同步回應
  const persistWatchlist = useCallback(
    async (
      updater: (prev: WatchlistState) => WatchlistState,
      options?: { successToast?: string; syncToast?: string }
    ) => {
      const current = useAppStore.getState().watchlistState;
      if (!current) return;

      const updated: WatchlistState = {
        ...updater(current),
        version: current.version + 1,
        updated_at: new Date().toISOString(),
      };

      const seq = ++saveSeqRef.current;

      // 樂觀更新本地畫面
      setWatchlistState(updated);

      try {
        const response = await apiClient.saveWatchlist(updated);

        // 僅套用最新一次儲存回應，避免快速連續點擊造成舊回應覆蓋新狀態
        if (seq === saveSeqRef.current) {
          setWatchlistState(response.state);
          queryClient.setQueryData(['watchlist'], response.state);
        }

        if (response.conflict) {
          setActiveConflict(response.conflict);
          await queryClient.invalidateQueries({ queryKey: ['sync-status'] });
          pushToast('偵測到自選股多機同步衝突，請選擇合併方式', 'warning');
          return;
        }

        if (response.sync_triggered) {
          void queryClient.invalidateQueries({ queryKey: ['sync-status'] });
          if (options?.syncToast) {
            pushToast(options.syncToast, 'success');
          } else if (options?.successToast) {
            pushToast(`${options.successToast}，已同步至 Google 雲端硬碟`, 'success');
          }
        } else if (options?.successToast) {
          pushToast(options.successToast, 'success');
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : '儲存自選股設定失敗，請稍後再試';
        pushToast(msg, 'error');
        if (seq === saveSeqRef.current) {
          void queryClient.invalidateQueries({ queryKey: ['watchlist'] });
        }
      }
    },
    [setWatchlistState, queryClient, setActiveConflict, pushToast]
  );

  const handleAddSymbol = useCallback(
    (item: SearchResultItem) => {
      const current = useAppStore.getState().watchlistState;
      if (!current) return;

      if (current.items.some((existing) => existing.symbol === item.symbol)) {
        setSelectedSymbol(item.symbol);
        return;
      }

      const nowIso = new Date().toISOString();
      setSelectedSymbol(item.symbol);

      void persistWatchlist(
        (prev) => {
          const nextDeleted = { ...prev.deleted_symbols };
          delete nextDeleted[item.symbol];

          const sortedPrev = [...prev.items].sort((a, b) => a.sort_order - b.sort_order);
          const newItem: WatchlistItem = {
            symbol: item.symbol,
            name: item.name,
            market: item.market,
            added_at: nowIso,
            sort_order: sortedPrev.length,
          };

          // 若清單已有同市場標的，優先插入該市場區塊末端並重編 sort_order，維持市場分區整潔
          let insertIdx = sortedPrev.length;
          for (let i = sortedPrev.length - 1; i >= 0; i--) {
            if (sortedPrev[i].market === item.market) {
              insertIdx = i + 1;
              break;
            }
          }
          const nextItems = [
            ...sortedPrev.slice(0, insertIdx),
            newItem,
            ...sortedPrev.slice(insertIdx),
          ].map((entry, idx) => ({ ...entry, sort_order: idx }));

          return {
            ...prev,
            deleted_symbols: nextDeleted,
            items: nextItems,
          };
        },
        {
          successToast: `已新增 ${item.symbol}（${item.name}）至自選股`,
        }
      );
    },
    [persistWatchlist, setSelectedSymbol]
  );

  const handleRemoveSymbol = useCallback(
    (symbol: string) => {
      const nowIso = new Date().toISOString();
      void persistWatchlist(
        (prev) => ({
          ...prev,
          deleted_symbols: {
            ...prev.deleted_symbols,
            [symbol]: nowIso,
          },
          items: prev.items.filter((i) => i.symbol !== symbol),
        }),
        {
          successToast: `已從自選股移除 ${symbol}`,
        }
      );
    },
    [persistWatchlist]
  );

  const handlePersistPreferences = useCallback(
    (patch: Partial<UserPreferences>) => {
      void persistWatchlist((prev) => ({
        ...prev,
        preferences: {
          ...prev.preferences,
          ...patch,
        },
      }));
    },
    [persistWatchlist]
  );

  const handleReorderWatchlist = useCallback(
    (
      nextItems: WatchlistItem[],
      options?: { preferencesPatch?: Partial<UserPreferences>; successToast?: string }
    ) => {
      const normalized = nextItems.map((item, idx) => ({
        ...item,
        sort_order: idx,
      }));
      void persistWatchlist(
        (prev) => ({
          ...prev,
          items: normalized,
          preferences: options?.preferencesPatch
            ? { ...prev.preferences, ...options.preferencesPatch }
            : prev.preferences,
        }),
        options?.successToast ? { successToast: options.successToast } : undefined
      );
    },
    [persistWatchlist]
  );

  const handleSaveHolding = useCallback(
    (
      symbol: string,
      payload: { shares: number; avg_cost: number; input_unit?: 'lots' | 'shares'; note?: string }
    ) => {
      const norm = symbol.trim().toUpperCase();
      if (!norm || payload.shares <= 0 || payload.avg_cost <= 0) return;
      const nowIso = new Date().toISOString();
      void persistWatchlist(
        (prev) => {
          const nextHoldings = { ...(prev.holdings ?? {}) };
          nextHoldings[norm] = {
            symbol: norm,
            shares: Number(payload.shares.toFixed(4)),
            avg_cost: Number(payload.avg_cost.toFixed(4)),
            input_unit: payload.input_unit,
            note: payload.note?.trim() || undefined,
            updated_at: nowIso,
          };
          const nextDeletedHoldings = { ...(prev.deleted_holdings ?? {}) };
          delete nextDeletedHoldings[norm];
          return {
            ...prev,
            holdings: nextHoldings,
            deleted_holdings: nextDeletedHoldings,
          };
        },
        {
          successToast: `已更新 ${norm} 庫存設定`,
        }
      );
    },
    [persistWatchlist]
  );

  const handleRemoveHolding = useCallback(
    (symbol: string) => {
      const norm = symbol.trim().toUpperCase();
      if (!norm) return;
      const nowIso = new Date().toISOString();
      void persistWatchlist(
        (prev) => {
          const nextHoldings = { ...(prev.holdings ?? {}) };
          delete nextHoldings[norm];
          const nextDeletedHoldings = {
            ...(prev.deleted_holdings ?? {}),
            [norm]: nowIso,
          };
          return {
            ...prev,
            holdings: nextHoldings,
            deleted_holdings: nextDeletedHoldings,
          };
        },
        {
          successToast: `已清除 ${norm} 庫存紀錄`,
        }
      );
    },
    [persistWatchlist]
  );

  const handleSyncNow = useCallback(async () => {
    setIsSyncBusy(true);
    try {
      const pullRes = await apiClient.pullFromGoogleDrive();
      setSyncStatus(pullRes.status);

      if (pullRes.conflicts.length > 0) {
        setActiveConflict(pullRes.conflicts[0]);
        pushToast('偵測到多機同步衝突，請在視窗中選擇處理方式', 'warning');
        return;
      }

      const pushRes = await apiClient.pushToGoogleDrive();
      setSyncStatus(pushRes.status);

      if (pushRes.conflicts.length > 0) {
        setActiveConflict(pushRes.conflicts[0]);
        pushToast('偵測到雲端有較新修改，請選擇合併方式', 'warning');
        return;
      }

      const latestWatchlist = await apiClient.getWatchlist();
      setWatchlistState(latestWatchlist);
      await queryClient.invalidateQueries({ queryKey: ['watchlist'] });
      await invalidateDrawingsQueries();
      await queryClient.invalidateQueries({ queryKey: ['sync-status'] });

      const totalFiles =
        pullRes.synced_files.length + pushRes.synced_files.length;
      pushToast(
        totalFiles > 0
          ? `已完成 Google 雲端硬碟雙向同步（更新 ${totalFiles} 個檔案）`
          : 'Google 雲端硬碟與本機資料皆為最新狀態',
        'success'
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Google 雲端硬碟同步失敗';
      pushToast(msg, 'error');
      await queryClient.invalidateQueries({ queryKey: ['sync-status'] });
    } finally {
      setIsSyncBusy(false);
    }
  }, [
    setSyncStatus,
    setActiveConflict,
    setWatchlistState,
    queryClient,
    invalidateDrawingsQueries,
    pushToast,
  ]);

  const handleAuthenticateDrive = useCallback(async () => {
    setIsSyncBusy(true);
    pushToast('正在開啟 Google 授權視窗，請於瀏覽器完成登入...', 'info');
    try {
      const authRes = await apiClient.authenticateGoogleDrive();
      setSyncStatus(authRes.status);

      if (authRes.authenticated) {
        pushToast(authRes.message || '已成功連結 Google 雲端硬碟', 'success');
        // 剛連結完成後立即執行一次雙向同步
        const pullRes = await apiClient.pullFromGoogleDrive();
        setSyncStatus(pullRes.status);
        if (pullRes.conflicts.length > 0) {
          setActiveConflict(pullRes.conflicts[0]);
        } else if (pullRes.synced_files.length > 0) {
          const latestWatchlist = await apiClient.getWatchlist();
          setWatchlistState(latestWatchlist);
          await queryClient.invalidateQueries({ queryKey: ['watchlist'] });
          await invalidateDrawingsQueries();
        }
      } else {
        pushToast(authRes.message || '尚未完成 Google 雲端硬碟授權', 'warning');
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Google 雲端硬碟授權失敗';
      pushToast(msg, 'error');
    } finally {
      setIsSyncBusy(false);
      await queryClient.invalidateQueries({ queryKey: ['sync-status'] });
    }
  }, [
    setSyncStatus,
    setActiveConflict,
    setWatchlistState,
    queryClient,
    invalidateDrawingsQueries,
    pushToast,
  ]);

  const handleRefreshSyncStatus = useCallback(async () => {
    try {
      const status = await apiClient.getSyncStatus();
      setSyncStatus(status);
      queryClient.setQueryData(['sync-status'], status);
    } catch {
      // 靜默更新同步狀態
    }
  }, [setSyncStatus, queryClient]);

  const handleDrawingsSyncConflict = useCallback(
    (conflict: SyncConflictInfo) => {
      setActiveConflict(conflict);
      void queryClient.invalidateQueries({ queryKey: ['sync-status'] });
      pushToast(
        `偵測到 ${conflict.symbol ?? '畫線'} 多機同步衝突，請選擇處理方式`,
        'warning'
      );
    },
    [setActiveConflict, queryClient, pushToast]
  );

  const handleConflictResolved = useCallback(
    (strategy: ConflictStrategy, conflict: SyncConflictInfo) => {
      const strategyLabel =
        strategy === 'merge'
          ? '已自動合併雙方版本'
          : strategy === 'keep_local'
            ? '已以目前電腦版本覆蓋雲端'
            : '已套用 Google 雲端最新版本';
      const targetLabel =
        conflict.target === 'watchlist'
          ? '自選股清單'
          : `${conflict.symbol ?? ''} 畫線設定`;
      pushToast(`${targetLabel}${strategyLabel}`, 'success');
    },
    [pushToast]
  );

  // 計算目前選中標的之市場別、中文/英文名稱與最新報價
  const selectedItem = useMemo(
    () => watchlistState?.items.find((i) => i.symbol === selectedSymbol) ?? null,
    [watchlistState, selectedSymbol]
  );

  const selectedQuote: QuoteItem | null = useMemo(
    () =>
      quotesResponse?.quotes.find((q) => q.symbol === selectedSymbol) ?? null,
    [quotesResponse, selectedSymbol]
  );

  const selectedMarket: MarketType =
    selectedItem?.market ??
    selectedQuote?.market ??
    inferMarketFromSymbol(selectedSymbol);

  const selectedSymbolName: string =
    selectedQuote?.name || selectedItem?.name || selectedSymbol;

  const selectedHolding: HoldingPosition | null =
    watchlistState?.holdings?.[selectedSymbol] ?? null;

  const handleOpenConflictModal = useCallback(() => {
    const conflicts = useAppStore.getState().syncStatus?.pending_conflicts ?? [];
    if (conflicts.length > 0) {
      setActiveConflict(conflicts[0]);
    }
  }, [setActiveConflict]);

  const handleWorkerUrlChanged = useCallback(
    (workerUrl: string) => {
      void queryClient.invalidateQueries({ queryKey: ['quotes'] });
      void queryClient.invalidateQueries({ queryKey: ['ohlcv'] });
      pushToast(
        workerUrl
          ? '已啟用個人 Cloudflare 官方即時通道，台股報價與 K 線已同步刷新'
          : '已清除 Cloudflare Worker 設定，改回預設即時來源',
        'info'
      );
    },
    [queryClient, pushToast]
  );

  const handleSelectSymbolMobile = useCallback(
    (symbol: string) => {
      setSelectedSymbol(symbol);
      if (isMobile) {
        setMobileTab('chart');
      }
    },
    [isMobile, setSelectedSymbol, setMobileTab]
  );

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-[#F8FAFC] text-[#0F172A] dark:bg-[#0B1120] dark:text-[#F8FAFC]">
      {/* 頂部導覽列（高 56px） */}
      <TopBar
        selectedSymbol={selectedSymbol}
        symbolName={selectedSymbolName}
        market={selectedMarket}
        quote={selectedQuote}
        isQuotesLoading={isQuotesLoading}
        isSyncBusy={isSyncBusy}
        isMobile={isMobile}
        onOpenWatchlistTab={() => setMobileTab('watchlist')}
        onPersistPreferences={handlePersistPreferences}
        onSyncNow={() => void handleSyncNow()}
        onAuthenticateDrive={() => void handleAuthenticateDrive()}
        onRefreshSyncStatus={() => void handleRefreshSyncStatus()}
        onOpenConflictModal={handleOpenConflictModal}
        onWorkerUrlChanged={handleWorkerUrlChanged}
      />

      {/* 桌機三欄式工作台 / 手機單欄專注切換 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左欄：Google 財經極簡自選股面板（桌機 280px，手機全寬分頁） */}
        <WatchlistSidebar
          isWatchlistLoading={watchlistQuery.isLoading}
          isMobile={isMobile}
          isVisibleOnMobile={mobileTab === 'watchlist'}
          onSelectSymbolMobile={handleSelectSymbolMobile}
          onAddSymbol={handleAddSymbol}
          onRemoveSymbol={handleRemoveSymbol}
          onQuotesUpdate={handleQuotesUpdate}
          onPersistPreferences={handlePersistPreferences}
          onReorderWatchlist={handleReorderWatchlist}
        />

        {/* 中欄：TradingView 互動 K 線與繪圖工作區 */}
        <main
          className={
            isMobile
              ? mobileTab === 'chart'
                ? 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#F8FAFC] dark:bg-[#0B1120]'
                : 'hidden'
              : 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#F8FAFC] dark:bg-[#0B1120]'
          }
        >
          <ChartWorkspace
            symbol={selectedSymbol}
            market={selectedMarket}
            symbolName={selectedSymbolName}
            quote={selectedQuote}
            holding={selectedHolding}
            isMobile={isMobile}
            isVisibleOnMobile={mobileTab === 'chart'}
            onPersistPreferences={handlePersistPreferences}
            onDrawingsSyncConflict={handleDrawingsSyncConflict}
          />
        </main>

        {/* 右欄：基本面、財經新聞與庫存管理面板（桌機 340px 可收合，手機分為庫存與資訊分頁） */}
        <RightInfoPanel
          symbol={selectedSymbol}
          market={selectedMarket}
          quote={selectedQuote}
          quotes={quotesResponse?.quotes}
          isMobile={isMobile}
          mobileMode={
            mobileTab === 'holdings' ? 'holdings' : mobileTab === 'info' ? 'info' : null
          }
          onSelectSymbolMobile={handleSelectSymbolMobile}
          onSaveHolding={handleSaveHolding}
          onRemoveHolding={handleRemoveHolding}
          onPersistPreferences={handlePersistPreferences}
        />
      </div>

      {/* 手機底部拇指導覽列（僅於 < 768px 顯示） */}
      <MobileBottomNav
        activeTab={mobileTab}
        onChangeTab={setMobileTab}
        holdingsCount={Object.keys(watchlistState?.holdings ?? {}).length}
        watchlistCount={watchlistState?.items.length ?? 0}
      />

      {/* 多機同步衝突解決對話框 */}
      <SyncConflictModal
        conflict={activeConflict}
        onClose={() => setActiveConflict(null)}
        onResolved={handleConflictResolved}
      />

      {/* Gemini AI 設定彈窗 */}
      <AiSettingsModal onToast={pushToast} />

      {/* 低調 Toast 通知條（手機避開底部導覽列） */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed right-3 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] left-3 z-50 flex flex-col gap-2 md:right-4 md:bottom-4 md:left-auto md:max-w-sm"
        >
          {toasts.map((toast) => {
            const icon =
              toast.variant === 'success' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
              ) : toast.variant === 'warning' ? (
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
              ) : toast.variant === 'error' ? (
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-500" />
              ) : (
                <Info className="h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#38BDF8]" />
              );

            return (
              <div
                key={toast.id}
                className="pointer-events-auto flex items-center gap-2.5 rounded-xl border border-[#E2E8F0] bg-white/95 px-3.5 py-2.5 text-xs font-medium text-[#0F172A] shadow-lg backdrop-blur-sm transition-all duration-200 dark:border-[#263142] dark:bg-[#111827]/95 dark:text-[#F8FAFC]"
              >
                {icon}
                <span className="leading-snug">{toast.message}</span>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  aria-label="關閉通知"
                  className="ml-1 cursor-pointer rounded p-0.5 text-[#94A3B8] transition-colors duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
