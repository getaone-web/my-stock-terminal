import { Fragment, useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  KeyRound,
  RefreshCw,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import {
  GeminiDiagnosisError,
  runStockAiDiagnosis,
  type StockDiagnosisContext,
  type StockDiagnosisResult,
} from '../services/geminiAi';
import { useAppStore } from '../store/useAppStore';
import {
  formatMarketCap,
  formatPercent,
  formatPrice,
  getChangeColorClasses,
} from '../utils/formatters';

export interface AiDiagnosisModalProps {
  open: boolean;
  onClose: () => void;
  context: StockDiagnosisContext | null;
  isPreparingData?: boolean;
}

/** 將單行文字內的 **粗體** 標記安全轉為 React 節點 */
function renderInlineBold(text: string) {
  const segments = text.split(/(\*\*[^*]+\*\*)/g);
  return segments.map((seg, idx) => {
    if (seg.startsWith('**') && seg.endsWith('**') && seg.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
          {seg.slice(2, -2)}
        </strong>
      );
    }
    return <Fragment key={idx}>{seg}</Fragment>;
  });
}

export function AiDiagnosisModal({
  open,
  onClose,
  context,
  isPreparingData = false,
}: AiDiagnosisModalProps) {
  const hasGeminiApiKey = useAppStore((s) => s.hasGeminiApiKey);
  const geminiModel = useAppStore((s) => s.geminiModel);
  const setAiSettingsModalOpen = useAppStore((s) => s.setAiSettingsModalOpen);
  const isRedUp = useAppStore((s) => s.isRedUp);

  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<StockDiagnosisResult | null>(null);
  const [errorInfo, setErrorInfo] = useState<{
    message: string;
    isKeyIssue: boolean;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const symbol = context?.symbol ?? '';

  // 切換股票時清空前檔診斷結果
  useEffect(() => {
    setResult(null);
    setErrorInfo(null);
  }, [symbol]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  const executeDiagnosis = useCallback(
    async (forceRefresh = false) => {
      if (!context) return;
      setIsLoading(true);
      setErrorInfo(null);
      try {
        const res = await runStockAiDiagnosis(context, {
          modelOverride: geminiModel,
          forceRefresh,
        });
        setResult(res);
      } catch (err) {
        const isKeyIssue =
          err instanceof GeminiDiagnosisError &&
          (err.code === 'MISSING_API_KEY' || err.code === 'INVALID_API_KEY');
        const message =
          err instanceof Error ? err.message : 'Gemini AI 診斷失敗，請稍後再試。';
        setErrorInfo({ message, isKeyIssue });
      } finally {
        setIsLoading(false);
      }
    },
    [context, geminiModel]
  );

  // 開啟視窗且資料備齊、已設定 API Key、尚無結果時自動執行診斷
  useEffect(() => {
    if (
      open &&
      context &&
      !isPreparingData &&
      hasGeminiApiKey &&
      !result &&
      !isLoading &&
      !errorInfo
    ) {
      void executeDiagnosis();
    }
  }, [
    open,
    context,
    isPreparingData,
    hasGeminiApiKey,
    result,
    isLoading,
    errorInfo,
    executeDiagnosis,
  ]);

  if (!open || !context) return null;

  const redUp = isRedUp(context.market);
  const quote = context.quote;
  const f = context.fundamentals;
  const changeColors = getChangeColorClasses(quote?.change ?? quote?.change_percent, redUp);
  const currency = f?.currency ?? quote?.currency ?? (context.market === 'TW' ? 'TWD' : 'USD');

  const handleCopySummary = async () => {
    if (!result?.rawText) return;
    try {
      await navigator.clipboard.writeText(
        `【${context.symbol} ${context.symbolName} — Gemini AI 診斷】\n\n${result.rawText}`
      );
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // 忽略瀏覽器剪貼簿限制
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${context.symbol} Gemini AI 股票診斷`}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-[2px] md:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-2xl dark:border-[#263142] dark:bg-[#111827]"
      >
        {/* 頂部標的與 AI 模型標題列 */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#E2E8F0] px-4 py-3.5 md:px-5 dark:border-[#263142]">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-violet-500/12 text-violet-600 dark:bg-violet-400/15 dark:text-violet-300">
                <Sparkles className="h-4 w-4" />
              </div>
              <span className="font-num text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                {context.symbol}
              </span>
              <span className="max-w-[160px] truncate text-xs font-medium text-[#475569] dark:text-[#94A3B8]">
                {context.symbolName}
              </span>
              <span className="rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[10px] font-semibold text-violet-700 dark:border-violet-400/30 dark:bg-violet-400/15 dark:text-violet-300">
                {result?.model ?? geminiModel}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {quote && quote.price !== null && (
              <div className="hidden items-center gap-1.5 sm:flex">
                <span className="font-num text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                  {formatPrice(quote.price, context.market, currency)}
                </span>
                <span
                  className={`font-num rounded px-1.5 py-0.5 text-[11px] font-semibold ${changeColors.badge}`}
                >
                  {formatPercent(quote.change_percent)}
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="關閉 AI 診斷視窗"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 傳給 AI 的即時數據快照膠囊列 */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-2 text-[11px] md:px-5 dark:border-[#263142] dark:bg-[#0B1120]">
          <span className="font-medium text-[#64748B] dark:text-[#94A3B8]">參考數據：</span>
          {quote?.price !== null && quote?.price !== undefined && (
            <span className="font-num rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[#0F172A] dark:border-[#263142] dark:bg-[#111827] dark:text-[#F8FAFC]">
              現價 {formatPrice(quote.price, context.market, currency)}
            </span>
          )}
          <span className="font-num rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[#475569] dark:border-[#263142] dark:bg-[#111827] dark:text-[#CBD5E1]">
            PE {f?.pe_ratio !== null && f?.pe_ratio !== undefined ? f.pe_ratio.toFixed(2) : '—'}
          </span>
          <span className="font-num rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[#475569] dark:border-[#263142] dark:bg-[#111827] dark:text-[#CBD5E1]">
            EPS {f?.eps !== null && f?.eps !== undefined ? f.eps.toFixed(2) : '—'}
          </span>
          <span className="font-num rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[#475569] dark:border-[#263142] dark:bg-[#111827] dark:text-[#CBD5E1]">
            市值 {formatMarketCap(f?.market_cap, context.market, currency)}
          </span>
          <span className="font-num rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[#475569] dark:border-[#263142] dark:bg-[#111827] dark:text-[#CBD5E1]">
            營收 YoY{' '}
            {formatPercent(f?.revenue_growth, { isDecimal: true, signed: true, decimals: 1 })}
          </span>
          {(context.indicators?.length ?? 0) > 0 && (
            <span className="font-num rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[#475569] dark:border-[#263142] dark:bg-[#111827] dark:text-[#CBD5E1]">
              指標 {context.indicators?.length} 項
            </span>
          )}
        </div>

        {/* 主內容區 */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-5">
          {!hasGeminiApiKey ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-5 py-10 text-center dark:border-[#334155] dark:bg-[#0B1120]">
              <div className="flex h-11 w-11 items-center justify-center rounded-full bg-violet-500/12 text-violet-600 dark:bg-violet-400/15 dark:text-violet-300">
                <KeyRound className="h-5 w-5" />
              </div>
              <h3 className="mt-3 text-sm font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                尚未設定 Gemini API Key
              </h3>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#475569] dark:text-[#94A3B8]">
                請先輸入您的個人 Google Gemini API Key（僅安全儲存於本機瀏覽器），即可即時針對{' '}
                <strong className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                  {context.symbol}
                </strong>{' '}
                進行技術面趨勢與基本面護城河摘要分析。
              </p>
              <button
                type="button"
                onClick={() => setAiSettingsModalOpen(true)}
                className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2 text-xs font-semibold text-white transition-all duration-200 hover:bg-violet-700 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 dark:bg-violet-400 dark:text-[#0B1120] dark:hover:bg-violet-300"
              >
                <Settings className="h-3.5 w-3.5" />
                <span>前往「AI 設定」輸入 Key</span>
              </button>
            </div>
          ) : isPreparingData || isLoading ? (
            <div className="space-y-3 py-4" aria-label="AI 正在診斷分析中">
              <div className="flex items-center gap-2.5 text-xs font-medium text-violet-600 dark:text-violet-300">
                <RefreshCw className="h-4 w-4 animate-spin" />
                <span>
                  {isPreparingData
                    ? `正在整理 ${context.symbol} 即時盤勢與基本面數據…`
                    : `Gemini (${geminiModel}) 正在撰寫 ${context.symbol} 技術面與基本面診斷摘要…`}
                </span>
              </div>
              <div className="space-y-2.5">
                <div className="h-24 animate-pulse rounded-xl border border-[#E2E8F0] bg-[#F1F5F9] dark:border-[#263142] dark:bg-[#1E293B]/60" />
                <div className="h-24 animate-pulse rounded-xl border border-[#E2E8F0] bg-[#F1F5F9] dark:border-[#263142] dark:bg-[#1E293B]/60" />
                <div className="h-16 animate-pulse rounded-xl border border-[#E2E8F0] bg-[#F1F5F9] dark:border-[#263142] dark:bg-[#1E293B]/60" />
              </div>
            </div>
          ) : errorInfo ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-rose-500/30 bg-rose-500/[0.05] px-5 py-8 text-center dark:border-rose-400/30 dark:bg-rose-500/10">
              <AlertCircle className="h-8 w-8 text-rose-500" />
              <h3 className="mt-2.5 text-sm font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                AI 診斷無法完成
              </h3>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#475569] dark:text-[#CBD5E1]">
                {errorInfo.message}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                {errorInfo.isKeyIssue && (
                  <button
                    type="button"
                    onClick={() => setAiSettingsModalOpen(true)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3.5 py-2 text-xs font-medium text-[#0F172A] transition-colors hover:bg-[#F1F5F9] dark:border-[#263142] dark:bg-[#1E293B] dark:text-[#F8FAFC]"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    <span>檢查 AI 設定</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void executeDiagnosis()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white transition-all duration-200 hover:bg-violet-700 dark:bg-violet-400 dark:text-[#0B1120]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>重新嘗試</span>
                </button>
              </div>
            </div>
          ) : result ? (
            <div className="space-y-3">
              {(result.fromCache || result.fallbackFrom) && (
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  {result.fromCache && (
                    <span className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-[#475569] dark:border-[#263142] dark:bg-[#0B1120] dark:text-[#94A3B8]">
                      已套用 15 分鐘內快取（省免費額度；點右下角「重新診斷」可強制更新）
                    </span>
                  )}
                  {result.fallbackFrom && (
                    <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-amber-700 dark:border-amber-400/30 dark:bg-amber-500/12 dark:text-amber-300">
                      {result.fallbackFrom} 免費額度達上限，已自動切換為 {result.model} 完成分析
                    </span>
                  )}
                </div>
              )}

              {result.sections.map((section, idx) => {
                const isRating = section.title.includes('綜合評級');
                const ratingStyle = isRating
                  ? section.title.includes('🟢') || section.title.includes('綠燈')
                    ? 'border-emerald-500/40 bg-emerald-500/[0.07] dark:border-emerald-400/35 dark:bg-emerald-500/10'
                    : section.title.includes('🔴') || section.title.includes('紅燈')
                      ? 'border-rose-500/40 bg-rose-500/[0.07] dark:border-rose-400/35 dark:bg-rose-500/10'
                      : 'border-amber-500/40 bg-amber-500/[0.07] dark:border-amber-400/35 dark:bg-amber-500/10'
                  : 'border-[#E2E8F0] bg-[#F8FAFC] dark:border-[#263142] dark:bg-[#0B1120]';

                return (
                  <section
                    key={`${section.title}-${idx}`}
                    className={`rounded-xl border p-3.5 ${ratingStyle}`}
                  >
                    <h3 className="flex items-center gap-2 text-xs font-bold tracking-wide text-[#0F172A] dark:text-[#F8FAFC]">
                      {!isRating && (
                        <span className="h-2 w-2 rounded-full bg-violet-500 dark:bg-violet-400" />
                      )}
                      <span>{section.title}</span>
                    </h3>

                    {section.bullets.length > 0 && (
                      <ul className="mt-2.5 space-y-2 text-xs leading-relaxed text-[#334155] dark:text-[#CBD5E1]">
                        {section.bullets.map((bullet, bIdx) => (
                          <li key={bIdx} className="flex items-start gap-2">
                            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#94A3B8] dark:bg-[#64748B]" />
                            <span>{renderInlineBold(bullet)}</span>
                          </li>
                        ))}
                      </ul>
                    )}

                    {section.paragraphs.length > 0 && (
                      <div className="mt-2 space-y-1.5 text-xs leading-relaxed text-[#334155] dark:text-[#CBD5E1]">
                        {section.paragraphs.map((p, pIdx) => (
                          <p key={pIdx}>{renderInlineBold(p)}</p>
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center py-8 text-center">
              <button
                type="button"
                onClick={() => void executeDiagnosis()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-violet-600 px-4 py-2 text-xs font-semibold text-white transition-all duration-200 hover:bg-violet-700 dark:bg-violet-400 dark:text-[#0B1120]"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>開始 AI 診斷</span>
              </button>
            </div>
          )}
        </div>

        {/* 底部操作列與免責聲明 */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] bg-[#F8FAFC] px-4 py-2.5 md:px-5 dark:border-[#263142] dark:bg-[#0B1120]/70">
          <span className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">
            AI 摘要僅供盤勢與研究輔助，不構成投資建議
          </span>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setAiSettingsModalOpen(true)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#475569] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A] dark:border-[#263142] dark:bg-[#111827] dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]"
            >
              <Settings className="h-3 w-3" />
              <span>AI 設定</span>
            </button>

            {result && (
              <button
                type="button"
                onClick={() => void handleCopySummary()}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#475569] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A] dark:border-[#263142] dark:bg-[#111827] dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]"
              >
                {copied ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-500" />
                    <span className="text-emerald-600 dark:text-emerald-400">已複製</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span>複製摘要</span>
                  </>
                )}
              </button>
            )}

            {hasGeminiApiKey && !isLoading && (
              <button
                type="button"
                onClick={() => void executeDiagnosis(true)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-violet-600 px-3 py-1.5 text-[11px] font-semibold text-white transition-all duration-200 hover:bg-violet-700 active:scale-[0.98] dark:bg-violet-400 dark:text-[#0B1120] dark:hover:bg-violet-300"
              >
                <RefreshCw className="h-3 w-3" />
                <span>重新診斷</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
