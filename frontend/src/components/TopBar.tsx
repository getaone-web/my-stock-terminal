import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpDown,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Cloud,
  CloudOff,
  Copy,
  ExternalLink,
  FolderOpen,
  KeyRound,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Radio,
  RefreshCw,
  Settings,
  Smartphone,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import { CLOUDFLARE_WORKER_SOURCE } from '../constants/cloudflareWorkerTemplate';
import {
  getStoredGoogleClientId,
  isIosStandalonePwa,
  saveStoredGoogleClientId,
} from '../services/googleDriveGis';
import { normalizeWorkerUrl, testWorkerHealth } from '../services/workerConfig';
import { useAppStore } from '../store/useAppStore';
import type {
  ColorModeType,
  MarketType,
  QuoteItem,
  SyncStateType,
  TimeframeType,
  UserPreferences,
} from '../types/market';
import {
  formatDateTime,
  formatPercent,
  formatPrice,
  formatRelativeTime,
  formatSignedChange,
  getChangeColorClasses,
} from '../utils/formatters';

export interface TopBarProps {
  selectedSymbol: string;
  symbolName: string;
  market: MarketType;
  quote?: QuoteItem | null;
  isQuotesLoading?: boolean;
  isSyncBusy?: boolean;
  isMobile?: boolean;
  onOpenWatchlistTab?: () => void;
  onPersistPreferences: (patch: Partial<UserPreferences>) => void;
  onSyncNow: () => void;
  onAuthenticateDrive: () => void;
  onRefreshSyncStatus: () => void;
  onOpenConflictModal: () => void;
  onWorkerUrlChanged?: (workerUrl: string) => void;
}

const TIMEFRAME_OPTIONS: { value: TimeframeType; label: string }[] = [
  { value: '1d', label: '日線' },
  { value: '1wk', label: '週線' },
  { value: '1mo', label: '月線' },
];

const COLOR_MODE_OPTIONS: {
  value: ColorModeType;
  shortLabel: string;
  title: string;
  description: string;
}[] = [
  {
    value: 'by_market',
    shortLabel: '依市場',
    title: '依市場習慣',
    description: '台股紅漲綠跌、美股綠漲紅跌',
  },
  {
    value: 'tw_red_up',
    shortLabel: '統一紅漲',
    title: '統一紅漲綠跌',
    description: '台美股皆以紅色代表上漲',
  },
  {
    value: 'us_green_up',
    shortLabel: '統一綠漲',
    title: '統一綠漲紅跌',
    description: '台美股皆以綠色代表上漲',
  },
];

interface SyncVisualConfig {
  label: string;
  badgeClass: string;
  dotClass: string;
}

function getSyncVisualConfig(
  state: SyncStateType | undefined,
  isBusy: boolean
): SyncVisualConfig {
  if (isBusy || state === 'syncing') {
    return {
      label: '同步中',
      badgeClass:
        'border-[#2563EB]/30 bg-[#2563EB]/10 text-[#2563EB] dark:border-[#38BDF8]/30 dark:bg-[#38BDF8]/10 dark:text-[#38BDF8]',
      dotClass: 'bg-[#2563EB] dark:bg-[#38BDF8]',
    };
  }

  switch (state) {
    case 'synced':
    case 'idle':
      return {
        label: '已同步',
        badgeClass:
          'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400',
        dotClass: 'bg-emerald-500',
      };
    case 'conflict':
      return {
        label: '發現衝突',
        badgeClass:
          'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:border-amber-400/40 dark:bg-amber-500/15 dark:text-amber-300',
        dotClass: 'bg-amber-500',
      };
    case 'auth_expired':
      return {
        label: '授權過期',
        badgeClass:
          'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-300',
        dotClass: 'bg-amber-500',
      };
    case 'offline':
      return {
        label: '離線模式',
        badgeClass:
          'border-slate-400/35 bg-slate-500/10 text-slate-600 dark:border-slate-500/35 dark:bg-slate-500/15 dark:text-slate-300',
        dotClass: 'bg-slate-400',
      };
    case 'error':
      return {
        label: '同步異常',
        badgeClass:
          'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:border-rose-400/35 dark:bg-rose-500/15 dark:text-rose-300',
        dotClass: 'bg-rose-500',
      };
    case 'unconfigured':
    default:
      return {
        label: '連結 Google 雲端硬碟',
        badgeClass:
          'border-[#CBD5E1] bg-[#F1F5F9] text-[#475569] dark:border-[#334155] dark:bg-[#1E293B] dark:text-[#94A3B8]',
        dotClass: 'bg-[#94A3B8]',
      };
  }
}

export function TopBar({
  selectedSymbol,
  symbolName,
  market,
  quote,
  isQuotesLoading = false,
  isSyncBusy = false,
  isMobile = false,
  onOpenWatchlistTab,
  onPersistPreferences,
  onSyncNow,
  onAuthenticateDrive,
  onRefreshSyncStatus,
  onOpenConflictModal,
  onWorkerUrlChanged,
}: TopBarProps) {
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const colorMode = useAppStore((s) => s.colorMode);
  const setColorMode = useAppStore((s) => s.setColorMode);
  const timeframe = useAppStore((s) => s.timeframe);
  const setTimeframe = useAppStore((s) => s.setTimeframe);
  const leftPanelCompact = useAppStore((s) => s.leftPanelCompact);
  const toggleLeftPanelCompact = useAppStore((s) => s.toggleLeftPanelCompact);
  const rightPanelOpen = useAppStore((s) => s.rightPanelOpen);
  const toggleRightPanel = useAppStore((s) => s.toggleRightPanel);
  const syncStatus = useAppStore((s) => s.syncStatus);
  const isRedUp = useAppStore((s) => s.isRedUp);
  const proxyWorkerUrl = useAppStore((s) => s.proxyWorkerUrl);
  const setProxyWorkerUrl = useAppStore((s) => s.setProxyWorkerUrl);
  const hasGeminiApiKey = useAppStore((s) => s.hasGeminiApiKey);
  const geminiModel = useAppStore((s) => s.geminiModel);
  const setAiSettingsModalOpen = useAppStore((s) => s.setAiSettingsModalOpen);

  const [colorMenuOpen, setColorMenuOpen] = useState(false);
  const [syncMenuOpen, setSyncMenuOpen] = useState(false);
  const [workerMenuOpen, setWorkerMenuOpen] = useState(false);
  const [mobileSettingsOpen, setMobileSettingsOpen] = useState(false);
  const [clientIdInput, setClientIdInput] = useState(() => getStoredGoogleClientId());
  const [workerUrlInput, setWorkerUrlInput] = useState(() => proxyWorkerUrl);
  const [isTestingWorker, setIsTestingWorker] = useState(false);
  const [workerFeedback, setWorkerFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedWorkerCode, setCopiedWorkerCode] = useState(false);

  const colorMenuRef = useRef<HTMLDivElement | null>(null);
  const syncMenuRef = useRef<HTMLDivElement | null>(null);
  const workerMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setWorkerUrlInput(proxyWorkerUrl);
  }, [proxyWorkerUrl]);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (colorMenuRef.current && !colorMenuRef.current.contains(target)) {
        setColorMenuOpen(false);
      }
      if (syncMenuRef.current && !syncMenuRef.current.contains(target)) {
        setSyncMenuOpen(false);
      }
      if (workerMenuRef.current && !workerMenuRef.current.contains(target)) {
        setWorkerMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setColorMenuOpen(false);
        setSyncMenuOpen(false);
        setWorkerMenuOpen(false);
        setMobileSettingsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const redUp = isRedUp(market);
  const changeColors = getChangeColorClasses(quote?.change ?? quote?.change_percent, redUp);
  const extChangeColors = getChangeColorClasses(
    quote?.extended_change_percent ?? quote?.extended_change,
    redUp
  );
  const isUsExtended =
    !quote?.market_open &&
    Boolean(quote?.extended_session && quote?.extended_price !== null && quote?.extended_price !== undefined);
  const isExtendedStatusLabel =
    quote?.market_status_label === '美股盤前' || quote?.market_status_label === '美股盤後';
  const activeColorOption =
    COLOR_MODE_OPTIONS.find((opt) => opt.value === colorMode) ?? COLOR_MODE_OPTIONS[0];

  const effectiveSyncState: SyncStateType =
    syncStatus?.sync_state ?? 'unconfigured';
  const syncVisual = getSyncVisualConfig(effectiveSyncState, isSyncBusy);
  const pendingConflictsCount = syncStatus?.pending_conflicts.length ?? 0;

  const handleSelectTimeframe = (tf: TimeframeType) => {
    setTimeframe(tf);
    onPersistPreferences({ default_timeframe: tf });
  };

  const handleSelectColorMode = (mode: ColorModeType) => {
    setColorMode(mode);
    setColorMenuOpen(false);
    onPersistPreferences({ color_mode: mode });
  };

  const handleToggleTheme = () => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    toggleTheme();
    onPersistPreferences({ theme: nextTheme });
  };

  const handleToggleLeftPanelCompact = () => {
    const nextCompact = !leftPanelCompact;
    toggleLeftPanelCompact();
    onPersistPreferences({ left_panel_compact: nextCompact });
  };

  const handleToggleRightPanel = () => {
    const nextOpen = !rightPanelOpen;
    toggleRightPanel();
    onPersistPreferences({ right_panel_open: nextOpen });
  };

  const handleTestAndSaveWorker = async () => {
    const normalized = normalizeWorkerUrl(workerUrlInput);
    if (!normalized) {
      setWorkerFeedback({
        ok: false,
        text: '網址格式無效，請輸入以 https:// 開頭的 Cloudflare Worker 網址。',
      });
      return;
    }
    setIsTestingWorker(true);
    setWorkerFeedback(null);
    const res = await testWorkerHealth(normalized);
    setIsTestingWorker(false);
    setWorkerFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setWorkerUrlInput(res.normalizedUrl);
      setProxyWorkerUrl(res.normalizedUrl);
      onPersistPreferences({ proxy_worker_url: res.normalizedUrl });
      onWorkerUrlChanged?.(res.normalizedUrl);
    }
  };

  const handleClearWorker = () => {
    setWorkerUrlInput('');
    setProxyWorkerUrl('');
    setWorkerFeedback({
      ok: true,
      text: '已清除 Worker 設定，改回預設免費即時來源。',
    });
    onPersistPreferences({ proxy_worker_url: '' });
    onWorkerUrlChanged?.('');
  };

  const handleCopyWorkerSource = async () => {
    try {
      await navigator.clipboard.writeText(CLOUDFLARE_WORKER_SOURCE);
      setCopiedWorkerCode(true);
      window.setTimeout(() => setCopiedWorkerCode(false), 2000);
    } catch {
      setWorkerFeedback({
        ok: false,
        text: '瀏覽器未允許自動複製，請從專案 worker/cloudflare-worker.js 複製。',
      });
    }
  };

  const renderSyncIcon = () => {
    if (isSyncBusy || effectiveSyncState === 'syncing') {
      return <RefreshCw className="h-3.5 w-3.5 animate-spin" />;
    }
    if (effectiveSyncState === 'conflict') {
      return <AlertTriangle className="h-3.5 w-3.5" />;
    }
    if (effectiveSyncState === 'auth_expired') {
      return <KeyRound className="h-3.5 w-3.5" />;
    }
    if (effectiveSyncState === 'offline' || effectiveSyncState === 'unconfigured') {
      return <CloudOff className="h-3.5 w-3.5" />;
    }
    if (effectiveSyncState === 'synced' || effectiveSyncState === 'idle') {
      return <CheckCircle2 className="h-3.5 w-3.5" />;
    }
    return <Cloud className="h-3.5 w-3.5" />;
  };

  if (isMobile) {
    const iosStandalone = isIosStandalonePwa();

    return (
      <>
        <header className="relative z-40 shrink-0 border-b border-[#E2E8F0] bg-white pt-[env(safe-area-inset-top)] dark:border-[#263142] dark:bg-[#111827]">
          <div className="flex h-14 items-center justify-between gap-2 px-3">
            {/* 左側：目前標的膠囊按鈕（點擊快速回自選切換標的） */}
          <button
            type="button"
            onClick={() => onOpenWatchlistTab?.()}
            title="回到自選股清單切換標的"
            className="flex min-w-0 cursor-pointer items-center gap-2 rounded-lg py-1 pr-2 text-left transition-colors duration-200 hover:bg-[#F1F5F9] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:hover:bg-[#1E293B] dark:focus-visible:ring-[#38BDF8]"
          >
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#2563EB]/10 text-[#2563EB] dark:bg-[#38BDF8]/15 dark:text-[#38BDF8]">
              <Activity className="h-4 w-4 stroke-[2.25]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-num truncate text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                  {selectedSymbol}
                </span>
                <span
                  className={`shrink-0 rounded px-1 py-[1px] text-[9px] font-semibold ${
                    market === 'TW'
                      ? 'bg-sky-500/12 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300'
                      : 'bg-indigo-500/12 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
                  }`}
                >
                  {market === 'TW' ? '台' : '美'}
                </span>
              </div>
              <div className="max-w-[125px] truncate text-[11px] leading-tight text-[#475569] dark:text-[#94A3B8]">
                {quote?.name || symbolName}
              </div>
            </div>
          </button>

          {/* 右側：即時報價摘要 ＋ 單顆設定按鈕 */}
          <div className="flex shrink-0 items-center gap-2">
            {isQuotesLoading && !quote ? (
              <div className="flex items-center gap-1.5">
                <div className="h-5 w-14 animate-pulse rounded bg-[#F1F5F9] dark:bg-[#1E293B]" />
                <div className="h-5 w-12 animate-pulse rounded bg-[#F1F5F9] dark:bg-[#1E293B]" />
              </div>
            ) : (
              <div className="flex flex-col items-end">
                <div className="flex items-center gap-1.5">
                  <span className="font-num text-right text-base font-bold tracking-tight text-[#0F172A] dark:text-[#F8FAFC]">
                    {formatPrice(quote?.price, market, quote?.currency)}
                  </span>
                  <span
                    className={`font-num inline-flex items-center rounded-md px-1.5 py-0.5 text-right text-[11px] font-semibold ${changeColors.badge}`}
                  >
                    {formatPercent(quote?.change_percent)}
                  </span>
                </div>

                {isUsExtended &&
                  quote?.extended_price !== undefined &&
                  quote?.extended_price !== null && (
                    <div className="font-num mt-0.5 flex items-center gap-1 text-[10px] leading-none">
                      <span className="font-semibold text-amber-600 dark:text-amber-300">
                        {quote.extended_session === 'PRE_MKT' ? '盤前' : '盤後'}
                      </span>
                      <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                        {formatPrice(quote.extended_price, market, quote.currency)}
                      </span>
                      <span className={`font-semibold ${extChangeColors.text}`}>
                        ({formatPercent(quote.extended_change_percent)})
                      </span>
                    </div>
                  )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setMobileSettingsOpen(true)}
              aria-label="開啟設定與同步選單"
              aria-expanded={mobileSettingsOpen}
              className="relative flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] transition-all duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:border-[#263142] dark:bg-[#1E293B]/70 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC] dark:focus-visible:ring-[#38BDF8]"
            >
              <Settings className="h-4.5 w-4.5" />
              {pendingConflictsCount > 0 ? (
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-white dark:ring-[#111827]"
                />
              ) : proxyWorkerUrl ? (
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-[#111827]"
                />
              ) : null}
            </button>
          </div>
          </div>
        </header>

        {/* 手機版「設定與同步」底部滑出面板 */}
        {mobileSettingsOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="設定與同步選單"
            onClick={() => setMobileSettingsOpen(false)}
            className="fixed inset-0 z-50 flex flex-col justify-end bg-slate-950/55 backdrop-blur-[2px]"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="max-h-[86dvh] w-full overflow-y-auto rounded-t-2xl border-t border-[#E2E8F0] bg-white px-4 pt-2.5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl dark:border-[#263142] dark:bg-[#111827]"
            >
              {/* 頂部拖曳條與標題 */}
              <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-[#CBD5E1] dark:bg-[#334155]" />
              <div className="mb-3.5 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Settings className="h-4 w-4 text-[#2563EB] dark:text-[#38BDF8]" />
                  <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                    設定與同步
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileSettingsOpen(false)}
                  aria-label="關閉設定選單"
                  className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]"
                >
                  <X className="h-4.5 w-4.5" />
                </button>
              </div>

              <div className="space-y-3.5">
                {/* 1. 外觀主題與漲跌顏色 */}
                <section className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 dark:border-[#263142] dark:bg-[#0B1120]">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                        外觀主題
                      </div>
                      <div className="mt-0.5 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                        目前使用{theme === 'dark' ? '深色模式' : '淺色模式'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleToggleTheme}
                      className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-medium text-[#0F172A] transition-all duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:border-[#263142] dark:bg-[#111827] dark:text-[#F8FAFC]"
                    >
                      {theme === 'dark' ? (
                        <>
                          <Sun className="h-3.5 w-3.5 text-amber-400" />
                          <span>切換淺色</span>
                        </>
                      ) : (
                        <>
                          <Moon className="h-3.5 w-3.5 text-[#2563EB]" />
                          <span>切換深色</span>
                        </>
                      )}
                    </button>
                  </div>

                  <div className="mt-3 border-t border-[#E2E8F0] pt-3 dark:border-[#263142]">
                    <div className="mb-2 text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                      漲跌顏色慣例
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {COLOR_MODE_OPTIONS.map((opt) => {
                        const selected = colorMode === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => handleSelectColorMode(opt.value)}
                            className={`cursor-pointer rounded-lg border px-2 py-2 text-center text-xs font-medium transition-all duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] ${
                              selected
                                ? 'border-[#2563EB] bg-[#2563EB]/10 text-[#2563EB] dark:border-[#38BDF8] dark:bg-[#38BDF8]/15 dark:text-[#38BDF8]'
                                : 'border-[#E2E8F0] bg-white text-[#475569] dark:border-[#263142] dark:bg-[#111827] dark:text-[#94A3B8]'
                            }`}
                          >
                            {opt.shortLabel}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </section>

                {/* 2. Google 雲端硬碟同步 */}
                <section className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 dark:border-[#263142] dark:bg-[#0B1120]">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Cloud className="h-4 w-4 text-[#2563EB] dark:text-[#38BDF8]" />
                      <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                        Google 雲端硬碟同步
                      </span>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${syncVisual.badgeClass}`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${syncVisual.dotClass}`} />
                      {syncVisual.label}
                    </span>
                  </div>

                  <p className="mt-2 text-[11px] leading-relaxed text-[#475569] dark:text-[#94A3B8]">
                    {syncStatus?.message ||
                      '尚未設定 Google 雲端硬碟憑證，目前以純本機模式運作。'}
                  </p>

                  <div className="mt-2.5 space-y-1.5 rounded-lg border border-[#E2E8F0] bg-white p-2.5 text-[11px] dark:border-[#263142] dark:bg-[#111827]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[#475569] dark:text-[#94A3B8]">
                        <FolderOpen className="h-3.5 w-3.5" />
                        雲端資料夾
                      </span>
                      <span className="truncate font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                        {syncStatus?.folder_path || '投資 / 股票市場'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[#475569] dark:text-[#94A3B8]">
                        <Clock className="h-3.5 w-3.5" />
                        上次同步
                      </span>
                      <span className="font-num text-right text-[#0F172A] dark:text-[#F8FAFC]">
                        {syncStatus?.last_synced_at
                          ? formatRelativeTime(syncStatus.last_synced_at)
                          : '尚未同步'}
                      </span>
                    </div>
                  </div>

                  <div className="mt-2.5">
                    <label
                      htmlFor="mobile-gdrive-client-id-input"
                      className="block text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8]"
                    >
                      Google OAuth Client ID
                    </label>
                    <input
                      id="mobile-gdrive-client-id-input"
                      type="text"
                      value={clientIdInput}
                      onChange={(e) => {
                        const val = e.target.value;
                        setClientIdInput(val);
                        saveStoredGoogleClientId(val);
                        onRefreshSyncStatus();
                      }}
                      placeholder="貼上 xxxx.apps.googleusercontent.com"
                      className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-2 font-mono text-xs text-[#0F172A] placeholder:text-[#94A3B8] transition-all duration-200 focus:border-[#2563EB] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 dark:border-[#263142] dark:bg-[#111827] dark:text-[#F8FAFC] dark:placeholder:text-[#64748B] dark:focus:border-[#38BDF8] dark:focus:bg-[#0B1120] dark:focus:ring-[#38BDF8]/25"
                    />
                  </div>

                  {pendingConflictsCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileSettingsOpen(false);
                        onOpenConflictModal();
                      }}
                      className="mt-2.5 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-3 py-2.5 text-xs font-semibold text-white transition-all duration-200 active:scale-[0.98] dark:text-[#0B1120]"
                    >
                      <AlertTriangle className="h-3.5 w-3.5" />
                      <span>檢視並解決同步衝突（{pendingConflictsCount} 筆）</span>
                    </button>
                  )}

                  {iosStandalone && (
                    <div className="mt-2.5 rounded-lg border border-amber-500/40 bg-amber-500/12 p-2.5 text-[11px] leading-relaxed text-amber-800 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-200">
                      <div className="font-semibold">
                        偵測到舊版 iPhone 獨立桌面模式
                      </div>
                      <p className="mt-0.5">
                        iOS 會封鎖此模式的 Google 登入與雲端硬碟權限。請長按刪除桌面舊圖示，再用 Safari 重新點「分享 → 加入主畫面」，新版捷徑即可正常登入。
                      </p>
                      <a
                        href={typeof window !== 'undefined' ? window.location.href : './'}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-2 inline-flex items-center gap-1 rounded-md bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-amber-600 dark:text-[#0B1120]"
                      >
                        <ExternalLink className="h-3 w-3" />
                        <span>改在 Safari 開啟並登入</span>
                      </a>
                    </div>
                  )}

                  <div className="mt-2.5">
                    {syncStatus?.authenticated && effectiveSyncState !== 'auth_expired' ? (
                      <button
                        type="button"
                        disabled={isSyncBusy}
                        onClick={() => onSyncNow()}
                        className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-2.5 text-xs font-semibold text-white transition-all duration-200 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 dark:bg-[#38BDF8] dark:text-[#0B1120]"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${isSyncBusy ? 'animate-spin' : ''}`}
                        />
                        <span>{isSyncBusy ? '正在雙向同步...' : '立即雙向同步'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isSyncBusy || !clientIdInput.trim()}
                        onClick={() => {
                          setMobileSettingsOpen(false);
                          onAuthenticateDrive();
                        }}
                        className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-2.5 text-xs font-semibold text-white transition-all duration-200 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 dark:bg-[#38BDF8] dark:text-[#0B1120]"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        <span>
                          {effectiveSyncState === 'auth_expired'
                            ? '重新連結 Google 雲端硬碟'
                            : '連結 Google 雲端硬碟'}
                        </span>
                      </button>
                    )}
                  </div>
                </section>

                {/* 3. 官方即時通道（Cloudflare Worker） */}
                <section className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 dark:border-[#263142] dark:bg-[#0B1120]">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Radio className="h-4 w-4 text-emerald-500" />
                      <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                        台股官方即時通道（Cloudflare）
                      </span>
                    </div>
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        proxyWorkerUrl
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/12 dark:text-emerald-300'
                          : 'border-[#CBD5E1] bg-white text-[#475569] dark:border-[#334155] dark:bg-[#111827] dark:text-[#94A3B8]'
                      }`}
                    >
                      {proxyWorkerUrl ? '已啟用' : '未設定'}
                    </span>
                  </div>

                  <div className="mt-2.5">
                    <label
                      htmlFor="mobile-cf-worker-url-input"
                      className="block text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8]"
                    >
                      Worker 專屬網址
                    </label>
                    <input
                      id="mobile-cf-worker-url-input"
                      type="url"
                      value={workerUrlInput}
                      onChange={(e) => {
                        setWorkerUrlInput(e.target.value);
                        if (workerFeedback) setWorkerFeedback(null);
                      }}
                      placeholder="https://stockpulse-proxy.你的帳號.workers.dev"
                      className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-2 font-mono text-xs text-[#0F172A] placeholder:text-[#94A3B8] transition-all duration-200 focus:border-[#2563EB] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 dark:border-[#263142] dark:bg-[#111827] dark:text-[#F8FAFC] dark:placeholder:text-[#64748B] dark:focus:border-[#38BDF8] dark:focus:bg-[#0B1120] dark:focus:ring-[#38BDF8]/25"
                    />
                  </div>

                  {workerFeedback && (
                    <div
                      className={`mt-2 rounded-lg border px-2.5 py-2 text-[11px] leading-snug ${
                        workerFeedback.ok
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/12 dark:text-emerald-300'
                          : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:border-rose-400/30 dark:bg-rose-500/12 dark:text-rose-300'
                      }`}
                    >
                      {workerFeedback.text}
                    </div>
                  )}

                  <div className="mt-2.5 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isTestingWorker}
                      onClick={() => void handleTestAndSaveWorker()}
                      className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-2.5 text-xs font-semibold text-white transition-all duration-200 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 dark:bg-[#38BDF8] dark:text-[#0B1120]"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${isTestingWorker ? 'animate-spin' : ''}`}
                      />
                      <span>{isTestingWorker ? '正在測試連線...' : '儲存並測試連線'}</span>
                    </button>

                    {proxyWorkerUrl && (
                      <button
                        type="button"
                        disabled={isTestingWorker}
                        onClick={handleClearWorker}
                        className="cursor-pointer rounded-lg border border-[#E2E8F0] bg-white px-3 py-2.5 text-xs font-medium text-[#475569] transition-all duration-200 dark:border-[#263142] dark:bg-[#111827] dark:text-[#94A3B8]"
                      >
                        清除
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleCopyWorkerSource()}
                    className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-2 text-[11px] font-semibold text-[#0F172A] transition-all duration-200 dark:border-[#334155] dark:bg-[#1E293B] dark:text-[#F8FAFC]"
                  >
                    {copiedWorkerCode ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                        <span className="text-emerald-600 dark:text-emerald-400">已複製程式碼！</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>一鍵複製 Worker 程式碼</span>
                      </>
                    )}
                  </button>
                </section>

                {/* 4. Gemini AI 診斷設定 */}
                <section className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 dark:border-[#263142] dark:bg-[#0B1120]">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-violet-500 dark:text-violet-400" />
                      <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                        Gemini AI 股票診斷設定
                      </span>
                    </div>
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        hasGeminiApiKey
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/12 dark:text-emerald-300'
                          : 'border-[#CBD5E1] bg-white text-[#475569] dark:border-[#334155] dark:bg-[#111827] dark:text-[#94A3B8]'
                      }`}
                    >
                      {hasGeminiApiKey ? '已設定' : '未設定'}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[#475569] dark:text-[#94A3B8]">
                    金鑰僅存於本機瀏覽器，目前模型：<span className="font-mono font-medium">{geminiModel}</span>
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileSettingsOpen(false);
                      setAiSettingsModalOpen(true);
                    }}
                    className="mt-2.5 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-violet-600 px-3 py-2 text-xs font-semibold text-white transition-all duration-200 active:scale-[0.98] dark:bg-violet-400 dark:text-[#0B1120]"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>{hasGeminiApiKey ? '管理 Gemini API Key' : '設定 Gemini API Key'}</span>
                  </button>
                </section>

                {/* 5. 加入主畫面使用提示 */}
                <section className="flex items-start gap-2.5 rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC]/80 p-3 text-[11px] leading-relaxed text-[#475569] dark:border-[#334155] dark:bg-[#0B1120]/60 dark:text-[#94A3B8]">
                  <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#38BDF8]" />
                  <div>
                    <div className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                      加入手機主畫面（一鍵快速看盤）
                    </div>
                    <p className="mt-0.5">
                      iPhone Safari 點下方「分享 → 加入主畫面」可建立桌面捷徑，點擊將直接以 Safari 開啟，完整支援 Google 雲端硬碟同步且不遮擋動態島。
                    </p>
                  </div>
                </section>
              </div>
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <header className="relative z-40 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[#E2E8F0] bg-white px-4 dark:border-[#263142] dark:bg-[#111827]">
      {/* 左側：左側欄縮小鈕 + 品牌標誌 + 目前選中標的即時報價列 */}
      <div className="flex min-w-0 items-center gap-3.5">
        <button
          type="button"
          onClick={handleToggleLeftPanelCompact}
          title={leftPanelCompact ? '展開左側自選股欄' : '縮小左側自選股欄'}
          aria-label={leftPanelCompact ? '展開左側自選股欄' : '縮小左側自選股欄'}
          aria-pressed={leftPanelCompact}
          className={`flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition-all duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
            leftPanelCompact
              ? 'border-[#2563EB]/30 bg-[#2563EB]/10 text-[#2563EB] hover:bg-[#2563EB]/15 dark:border-[#38BDF8]/30 dark:bg-[#38BDF8]/10 dark:text-[#38BDF8] dark:hover:bg-[#38BDF8]/15'
              : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A] dark:border-[#263142] dark:bg-[#1E293B]/60 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]'
          }`}
        >
          {leftPanelCompact ? (
            <PanelLeftOpen className="h-4 w-4" />
          ) : (
            <PanelLeftClose className="h-4 w-4" />
          )}
        </button>

        {/* StockPulse 品牌標誌 */}
        <div className="flex shrink-0 items-center gap-2 select-none">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#2563EB]/10 text-[#2563EB] dark:bg-[#38BDF8]/15 dark:text-[#38BDF8]">
            <Activity className="h-4.5 w-4.5 stroke-[2.25]" />
          </div>
          <div className="leading-none">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-bold tracking-tight text-[#0F172A] dark:text-[#F8FAFC]">
                StockPulse
              </span>
              <span className="hidden rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-[#475569] xl:inline-block dark:bg-[#1E293B] dark:text-[#94A3B8]">
                TW·US
              </span>
            </div>
          </div>
        </div>

        <div className="h-6 w-px shrink-0 bg-[#E2E8F0] dark:bg-[#263142]" />

        {/* 目前選中股票報價摘要 */}
        <div className="flex min-w-0 items-center gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-num text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                {selectedSymbol}
              </span>
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                  market === 'TW'
                    ? 'bg-sky-500/12 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300'
                    : 'bg-indigo-500/12 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
                }`}
              >
                {market === 'TW' ? '台股' : '美股'}
              </span>
              <span className="max-w-[140px] truncate text-xs font-medium text-[#475569] sm:max-w-[190px] dark:text-[#94A3B8]">
                {quote?.name || symbolName}
              </span>
            </div>
          </div>

          {/* 大字報價 + 漲跌金額與百分比 Badge */}
          {isQuotesLoading && !quote ? (
            <div className="flex items-center gap-2">
              <div className="h-6 w-20 animate-pulse rounded bg-[#F1F5F9] dark:bg-[#1E293B]" />
              <div className="h-5 w-16 animate-pulse rounded bg-[#F1F5F9] dark:bg-[#1E293B]" />
            </div>
          ) : (
            <div className="flex items-center gap-2.5">
              <span className="font-num text-right text-lg font-bold tracking-tight text-[#0F172A] dark:text-[#F8FAFC]">
                {formatPrice(quote?.price, market, quote?.currency)}
              </span>

              <div className="flex items-center gap-1.5">
                <span
                  className={`font-num hidden text-right text-xs font-semibold sm:inline-block ${changeColors.text}`}
                >
                  {formatSignedChange(quote?.change, market)}
                </span>
                <span
                  className={`font-num inline-flex items-center rounded-md px-2 py-0.5 text-right text-xs font-semibold ${changeColors.badge}`}
                >
                  {formatPercent(quote?.change_percent)}
                </span>
              </div>

              {isUsExtended && quote?.extended_price !== undefined && quote?.extended_price !== null && (
                <div
                  title={`${quote.extended_session === 'PRE_MKT' ? '盤前' : '盤後'}成交 ${formatPrice(
                    quote.extended_price,
                    market,
                    quote.currency
                  )}（${formatSignedChange(quote.extended_change, market)} / ${formatPercent(
                    quote.extended_change_percent
                  )}）${quote.extended_time ? `｜${quote.extended_time}` : ''}`}
                  className="hidden items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/8 px-2 py-0.5 text-[11px] xl:inline-flex dark:border-amber-400/30 dark:bg-amber-500/12"
                >
                  <span className="font-semibold text-amber-700 dark:text-amber-300">
                    {quote.extended_session === 'PRE_MKT' ? '盤前' : '盤後'}
                  </span>
                  <span className="font-num font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                    {formatPrice(quote.extended_price, market, quote.currency)}
                  </span>
                  <span className={`font-num font-semibold ${extChangeColors.text}`}>
                    {formatPercent(quote.extended_change_percent)}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* 開休市狀態指示燈 + 快取提示 */}
          <div className="hidden items-center gap-2 lg:flex">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                quote?.market_open
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-400'
                  : isExtendedStatusLabel
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-500/12 dark:text-amber-300'
                    : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] dark:border-[#263142] dark:bg-[#0B1120] dark:text-[#94A3B8]'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  quote?.market_open
                    ? 'animate-pulse bg-emerald-500'
                    : isExtendedStatusLabel
                      ? 'animate-pulse bg-amber-500'
                      : 'bg-[#94A3B8]'
                }`}
              />
              <span>
                {quote?.market_status_label ||
                  (market === 'TW' ? '台股休市中' : '美股休市中')}
              </span>
            </span>

            {quote?.stale && (
              <span
                title={`快取時間：${formatDateTime(quote.cached_at)}`}
                className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:border-amber-400/30 dark:bg-amber-500/10 dark:text-amber-300"
              >
                <Clock className="h-3 w-3" />
                <span>快取 {formatRelativeTime(quote.cached_at)}</span>
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 中間／右側控制群組 */}
      <div className="flex shrink-0 items-center gap-2">
        {/* 時間週期切換：日線 / 週線 / 月線 */}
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
                onClick={() => handleSelectTimeframe(opt.value)}
                aria-pressed={active}
                className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-all duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
                  active
                    ? 'bg-white text-[#2563EB] shadow-xs dark:bg-[#1E293B] dark:text-[#38BDF8]'
                    : 'text-[#475569] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* 漲跌顏色切換下拉選單 */}
        <div className="relative" ref={colorMenuRef}>
          <button
            type="button"
            onClick={() => {
              setColorMenuOpen((prev) => !prev);
              setSyncMenuOpen(false);
            }}
            aria-expanded={colorMenuOpen}
            aria-haspopup="menu"
            title="切換台美股漲跌顏色規則"
            className="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 text-xs font-medium text-[#0F172A] transition-all duration-200 hover:bg-[#F1F5F9] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:border-[#263142] dark:bg-[#1E293B]/60 dark:text-[#F8FAFC] dark:hover:bg-[#1E293B] dark:focus-visible:ring-[#38BDF8]"
          >
            <ArrowUpDown className="h-3.5 w-3.5 text-[#475569] dark:text-[#94A3B8]" />
            <span className="hidden md:inline">{activeColorOption.shortLabel}</span>
            <ChevronDown className="h-3 w-3 text-[#64748B] dark:text-[#94A3B8]" />
          </button>

          {colorMenuOpen && (
            <div
              role="menu"
              className="absolute right-0 mt-2 w-60 rounded-xl border border-[#E2E8F0] bg-white p-1.5 shadow-xl dark:border-[#263142] dark:bg-[#111827]"
            >
              <div className="px-2.5 py-1.5 text-[11px] font-semibold text-[#64748B] dark:text-[#94A3B8]">
                漲跌顏色慣例
              </div>
              {COLOR_MODE_OPTIONS.map((opt) => {
                const selected = colorMode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    onClick={() => handleSelectColorMode(opt.value)}
                    className={`flex w-full cursor-pointer items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
                      selected
                        ? 'bg-[#2563EB]/10 text-[#2563EB] dark:bg-[#38BDF8]/15 dark:text-[#38BDF8]'
                        : 'text-[#0F172A] hover:bg-[#F1F5F9] dark:text-[#F8FAFC] dark:hover:bg-[#1E293B]'
                    }`}
                  >
                    <div>
                      <div className="text-xs font-medium">{opt.title}</div>
                      <div className="mt-0.5 text-[11px] text-[#475569] dark:text-[#94A3B8]">
                        {opt.description}
                      </div>
                    </div>
                    {selected && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* 深色／淺色主題切換鈕 */}
        <button
          type="button"
          onClick={handleToggleTheme}
          title={theme === 'dark' ? '切換為淺色模式' : '切換為深色模式'}
          aria-label={theme === 'dark' ? '切換為淺色模式' : '切換為深色模式'}
          className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] transition-all duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:border-[#263142] dark:bg-[#1E293B]/60 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC] dark:focus-visible:ring-[#38BDF8]"
        >
          {theme === 'dark' ? (
            <Sun className="h-4 w-4 text-amber-400" />
          ) : (
            <Moon className="h-4 w-4 text-[#2563EB]" />
          )}
        </button>

        {/* 官方即時通道（Cloudflare Worker）設定按鈕與彈窗 */}
        <div className="relative" ref={workerMenuRef}>
          <button
            type="button"
            onClick={() => {
              setWorkerMenuOpen((prev) => !prev);
              setColorMenuOpen(false);
              setSyncMenuOpen(false);
            }}
            aria-expanded={workerMenuOpen}
            aria-haspopup="dialog"
            title={
              proxyWorkerUrl
                ? '官方即時通道已啟用（點擊管理 Cloudflare Worker）'
                : '設定免費 Cloudflare Worker（啟用台股官方 5 秒即時撮合）'
            }
            aria-label="設定官方即時通道（Cloudflare Worker）"
            className={`relative flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border transition-all duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
              proxyWorkerUrl
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:border-emerald-400/35 dark:bg-emerald-500/12 dark:text-emerald-300 dark:hover:bg-emerald-500/20'
                : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A] dark:border-[#263142] dark:bg-[#1E293B]/60 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]'
            }`}
          >
            <Radio className="h-4 w-4" />
            {proxyWorkerUrl && (
              <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-emerald-500" />
            )}
          </button>

          {workerMenuOpen && (
            <div
              role="dialog"
              aria-label="官方即時通道（Cloudflare Worker）設定"
              className="absolute right-0 mt-2 w-[360px] max-w-[calc(100vw-2rem)] rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-2xl dark:border-[#263142] dark:bg-[#111827]"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Radio className="h-4 w-4 text-emerald-500" />
                  <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                    官方即時通道（Cloudflare Worker）
                  </span>
                </div>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    proxyWorkerUrl
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/12 dark:text-emerald-300'
                      : 'border-[#CBD5E1] bg-[#F1F5F9] text-[#475569] dark:border-[#334155] dark:bg-[#1E293B] dark:text-[#94A3B8]'
                  }`}
                >
                  {proxyWorkerUrl ? '已啟用' : '未設定'}
                </span>
              </div>

              <p className="mt-2 text-xs leading-relaxed text-[#475569] dark:text-[#94A3B8]">
                設定免費個人 Cloudflare Worker 後，台股上市／上櫃改走證交所官方 5 秒即時撮合，且 Yahoo／新聞不再受公開代理限流。
              </p>

              <div className="mt-3">
                <label
                  htmlFor="cf-worker-url-input"
                  className="block text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8]"
                >
                  Worker 專屬網址
                </label>
                <input
                  id="cf-worker-url-input"
                  type="url"
                  value={workerUrlInput}
                  onChange={(e) => {
                    setWorkerUrlInput(e.target.value);
                    if (workerFeedback) setWorkerFeedback(null);
                  }}
                  placeholder="https://stockpulse-proxy.你的帳號.workers.dev"
                  className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 font-mono text-[11px] text-[#0F172A] placeholder:text-[#94A3B8] transition-all duration-200 focus:border-[#2563EB] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 dark:border-[#263142] dark:bg-[#0B1120] dark:text-[#F8FAFC] dark:placeholder:text-[#64748B] dark:focus:border-[#38BDF8] dark:focus:bg-[#0B1120] dark:focus:ring-[#38BDF8]/25"
                />
              </div>

              {workerFeedback && (
                <div
                  className={`mt-2.5 rounded-lg border px-2.5 py-2 text-[11px] leading-snug ${
                    workerFeedback.ok
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/12 dark:text-emerald-300'
                      : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:border-rose-400/30 dark:bg-rose-500/12 dark:text-rose-300'
                  }`}
                >
                  {workerFeedback.text}
                </div>
              )}

              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  disabled={isTestingWorker}
                  onClick={async () => {
                    const normalized = normalizeWorkerUrl(workerUrlInput);
                    if (!normalized) {
                      setWorkerFeedback({
                        ok: false,
                        text: '網址格式無效，請輸入以 https:// 開頭的 Cloudflare Worker 網址。',
                      });
                      return;
                    }
                    setIsTestingWorker(true);
                    setWorkerFeedback(null);
                    const res = await testWorkerHealth(normalized);
                    setIsTestingWorker(false);
                    setWorkerFeedback({ ok: res.ok, text: res.message });
                    if (res.ok) {
                      setWorkerUrlInput(res.normalizedUrl);
                      setProxyWorkerUrl(res.normalizedUrl);
                      onPersistPreferences({ proxy_worker_url: res.normalizedUrl });
                      onWorkerUrlChanged?.(res.normalizedUrl);
                    }
                  }}
                  className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-2 text-xs font-semibold text-white transition-all duration-200 hover:bg-[#1D4ED8] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-60 dark:bg-[#38BDF8] dark:text-[#0B1120] dark:hover:bg-[#7DD3FC]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isTestingWorker ? 'animate-spin' : ''}`} />
                  <span>{isTestingWorker ? '正在測試連線...' : '儲存並測試連線'}</span>
                </button>

                {proxyWorkerUrl && (
                  <button
                    type="button"
                    disabled={isTestingWorker}
                    onClick={() => {
                      setWorkerUrlInput('');
                      setProxyWorkerUrl('');
                      setWorkerFeedback({
                        ok: true,
                        text: '已清除 Worker 設定，改回預設免費即時來源。',
                      });
                      onPersistPreferences({ proxy_worker_url: '' });
                      onWorkerUrlChanged?.('');
                    }}
                    className="cursor-pointer rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs font-medium text-[#475569] transition-all duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:border-[#263142] dark:bg-[#0B1120] dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]"
                  >
                    清除
                  </button>
                )}
              </div>

              {/* 3 分鐘免費設定教學與一鍵複製程式碼 */}
              <div className="mt-3.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 dark:border-[#263142] dark:bg-[#0B1120]">
                <div className="text-[11px] font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                  3 分鐘免費設定教學
                </div>
                <ol className="mt-1.5 list-inside list-decimal space-y-1 text-[11px] leading-relaxed text-[#475569] dark:text-[#94A3B8]">
                  <li>登入免費 Cloudflare 帳號（dash.cloudflare.com）</li>
                  <li>點左側「Workers 與 Pages（Workers &amp; Pages）」→「建立（Create）」</li>
                  <li>選擇「從 Hello World 開始」，部署後點「編輯程式碼（Edit code）」</li>
                  <li>點下方按鈕複製程式碼並全部覆蓋貼上、按右上角「部署（Deploy）」，再把網址貼回上方即可</li>
                </ol>

                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(CLOUDFLARE_WORKER_SOURCE);
                      setCopiedWorkerCode(true);
                      window.setTimeout(() => setCopiedWorkerCode(false), 2000);
                    } catch {
                      setWorkerFeedback({
                        ok: false,
                        text: '瀏覽器未允許自動複製，請從專案 worker/cloudflare-worker.js 複製。',
                      });
                    }
                  }}
                  className="mt-2.5 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#0F172A] transition-all duration-200 hover:bg-[#F1F5F9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:border-[#334155] dark:bg-[#1E293B] dark:text-[#F8FAFC] dark:hover:bg-[#334155]"
                >
                  {copiedWorkerCode ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                      <span className="text-emerald-600 dark:text-emerald-400">已複製程式碼！</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>一鍵複製 Worker 程式碼</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* AI 設定（Gemini API Key）按鈕 */}
        <button
          type="button"
          onClick={() => {
            setColorMenuOpen(false);
            setWorkerMenuOpen(false);
            setSyncMenuOpen(false);
            setAiSettingsModalOpen(true);
          }}
          title={
            hasGeminiApiKey
              ? `Gemini AI 設定（已設定金鑰 · 模型：${geminiModel}）`
              : '設定個人 Gemini API Key 以啟用 AI 股票診斷'
          }
          aria-label="AI 設定"
          className={`relative flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-all duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${
            hasGeminiApiKey
              ? 'border-violet-500/35 bg-violet-500/10 text-violet-700 hover:bg-violet-500/15 dark:border-violet-400/35 dark:bg-violet-500/12 dark:text-violet-300 dark:hover:bg-violet-500/20'
              : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A] dark:border-[#263142] dark:bg-[#1E293B]/60 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0" />
          <span className="hidden lg:inline">AI 設定</span>
          {hasGeminiApiKey && (
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
          )}
        </button>

        {/* Google 雲端硬碟同步狀態按鈕與下拉資訊卡 */}
        <div className="relative" ref={syncMenuRef}>
          <button
            type="button"
            onClick={() => {
              setSyncMenuOpen((prev) => !prev);
              setColorMenuOpen(false);
              setWorkerMenuOpen(false);
            }}
            aria-expanded={syncMenuOpen}
            aria-haspopup="dialog"
            title="檢視 Google 雲端硬碟同步狀態"
            className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-all duration-200 hover:brightness-95 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:hover:brightness-110 dark:focus-visible:ring-[#38BDF8] ${syncVisual.badgeClass}`}
          >
            {renderSyncIcon()}
            <span className="hidden sm:inline">{syncVisual.label}</span>
            {pendingConflictsCount > 0 && (
              <span className="font-num ml-0.5 rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-white dark:text-[#0B1120]">
                {pendingConflictsCount}
              </span>
            )}
          </button>

          {syncMenuOpen && (
            <div
              role="dialog"
              aria-label="Google 雲端硬碟同步狀態資訊"
              className="absolute right-0 mt-2 w-80 rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-2xl dark:border-[#263142] dark:bg-[#111827]"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Cloud className="h-4 w-4 text-[#2563EB] dark:text-[#38BDF8]" />
                  <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                    Google 雲端硬碟同步
                  </span>
                </div>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${syncVisual.badgeClass}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${syncVisual.dotClass}`} />
                  {syncVisual.label}
                </span>
              </div>

              <p className="mt-2.5 text-xs leading-relaxed text-[#475569] dark:text-[#94A3B8]">
                {syncStatus?.message ||
                  '尚未設定 Google 雲端硬碟憑證，目前以純本機模式運作。'}
              </p>

              {/* 雲端路徑與上次同步時間 */}
              <div className="mt-3 space-y-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 text-xs dark:border-[#263142] dark:bg-[#0B1120]">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[#475569] dark:text-[#94A3B8]">
                    <FolderOpen className="h-3.5 w-3.5" />
                    雲端資料夾
                  </span>
                  <span className="truncate font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                    {syncStatus?.folder_path || '投資 / 股票市場'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[#475569] dark:text-[#94A3B8]">
                    <Clock className="h-3.5 w-3.5" />
                    上次同步
                  </span>
                  <span
                    className="font-num text-right text-[#0F172A] dark:text-[#F8FAFC]"
                    title={formatDateTime(syncStatus?.last_synced_at)}
                  >
                    {syncStatus?.last_synced_at
                      ? formatRelativeTime(syncStatus.last_synced_at)
                      : '尚未同步'}
                  </span>
                </div>
              </div>

              {/* Google OAuth Client ID 輸入框（自動記憶在瀏覽器 localStorage 中） */}
              <div className="mt-3">
                <label
                  htmlFor="gdrive-client-id-input"
                  className="block text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8]"
                >
                  Google OAuth Client ID
                </label>
                <input
                  id="gdrive-client-id-input"
                  type="text"
                  value={clientIdInput}
                  onChange={(e) => {
                    const val = e.target.value;
                    setClientIdInput(val);
                    saveStoredGoogleClientId(val);
                    onRefreshSyncStatus();
                  }}
                  placeholder="貼上 xxxx.apps.googleusercontent.com"
                  className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 font-mono text-[11px] text-[#0F172A] placeholder:text-[#94A3B8] transition-all duration-200 focus:border-[#2563EB] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 dark:border-[#263142] dark:bg-[#0B1120] dark:text-[#F8FAFC] dark:placeholder:text-[#64748B] dark:focus:border-[#38BDF8] dark:focus:bg-[#0B1120] dark:focus:ring-[#38BDF8]/25"
                />
                <p className="mt-1 text-[10px] leading-normal text-[#64748B] dark:text-[#94A3B8]">
                  系統會自動記憶於此瀏覽器；授權後將自動讀寫 Google 雲端硬碟「投資 / 股票市場 / watchlist.json」。
                </p>
              </div>

              {/* 衝突提醒操作鈕 */}
              {pendingConflictsCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSyncMenuOpen(false);
                    onOpenConflictModal();
                  }}
                  className="mt-3 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-3 py-2 text-xs font-semibold text-white transition-all duration-200 hover:bg-amber-600 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 dark:text-[#0B1120]"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>檢視並解決同步衝突（{pendingConflictsCount} 筆）</span>
                </button>
              )}

              {/* 主要同步操作按鈕 */}
              <div className="mt-3 flex items-center gap-2">
                {syncStatus?.authenticated && effectiveSyncState !== 'auth_expired' ? (
                  <button
                    type="button"
                    disabled={isSyncBusy}
                    onClick={() => {
                      onSyncNow();
                    }}
                    className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-2 text-xs font-semibold text-white transition-all duration-200 hover:bg-[#1D4ED8] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-60 dark:bg-[#38BDF8] dark:text-[#0B1120] dark:hover:bg-[#7DD3FC]"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${isSyncBusy ? 'animate-spin' : ''}`}
                    />
                    <span>{isSyncBusy ? '正在雙向同步...' : '立即雙向同步'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isSyncBusy || !clientIdInput.trim()}
                    onClick={() => {
                      setSyncMenuOpen(false);
                      onAuthenticateDrive();
                    }}
                    className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-2 text-xs font-semibold text-white transition-all duration-200 hover:bg-[#1D4ED8] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-60 dark:bg-[#38BDF8] dark:text-[#0B1120] dark:hover:bg-[#7DD3FC]"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>
                      {effectiveSyncState === 'auth_expired'
                        ? '重新連結 Google 雲端硬碟'
                        : '連結 Google 雲端硬碟'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 右側基本面／新聞面板收合按鈕 */}
        <button
          type="button"
          onClick={handleToggleRightPanel}
          title={rightPanelOpen ? '收合基本面與新聞面板' : '展開基本面與新聞面板'}
          aria-label={rightPanelOpen ? '收合基本面與新聞面板' : '展開基本面與新聞面板'}
          aria-pressed={rightPanelOpen}
          className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border transition-all duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
            rightPanelOpen
              ? 'border-[#2563EB]/30 bg-[#2563EB]/10 text-[#2563EB] hover:bg-[#2563EB]/15 dark:border-[#38BDF8]/30 dark:bg-[#38BDF8]/10 dark:text-[#38BDF8] dark:hover:bg-[#38BDF8]/15'
              : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A] dark:border-[#263142] dark:bg-[#1E293B]/60 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]'
          }`}
        >
          {rightPanelOpen ? (
            <PanelRightClose className="h-4 w-4" />
          ) : (
            <PanelRightOpen className="h-4 w-4" />
          )}
        </button>
      </div>
    </header>
  );
}
