import { useEffect, useState } from 'react';
import {
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  clearStoredGeminiApiKey,
  GEMINI_MODEL_OPTIONS,
  getStoredGeminiApiKey,
  getStoredGeminiModel,
  saveStoredGeminiApiKey,
  saveStoredGeminiModel,
  type GeminiModelId,
} from '../services/geminiAi';
import { useAppStore } from '../store/useAppStore';

export interface AiSettingsModalProps {
  onToast?: (message: string, variant?: 'success' | 'info' | 'warning' | 'error') => void;
}

export function AiSettingsModal({ onToast }: AiSettingsModalProps) {
  const open = useAppStore((s) => s.aiSettingsModalOpen);
  const setOpen = useAppStore((s) => s.setAiSettingsModalOpen);
  const hasGeminiApiKey = useAppStore((s) => s.hasGeminiApiKey);
  const setHasGeminiApiKey = useAppStore((s) => s.setHasGeminiApiKey);
  const geminiModel = useAppStore((s) => s.geminiModel);
  const setGeminiModel = useAppStore((s) => s.setGeminiModel);

  const [apiKeyInput, setApiKeyInput] = useState('');
  const [selectedModel, setSelectedModel] = useState<GeminiModelId>(geminiModel);
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    if (open) {
      setApiKeyInput(getStoredGeminiApiKey());
      setSelectedModel(getStoredGeminiModel());
      setShowKey(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, setOpen]);

  if (!open) return null;

  const handleSave = () => {
    const savedKey = saveStoredGeminiApiKey(apiKeyInput);
    saveStoredGeminiModel(selectedModel);
    setHasGeminiApiKey(Boolean(savedKey));
    setGeminiModel(selectedModel);
    onToast?.(
      savedKey
        ? '已將 Gemini API Key 安全儲存於本機瀏覽器'
        : '已更新 AI 模型設定（目前未儲存 API Key）',
      savedKey ? 'success' : 'info'
    );
    setOpen(false);
  };

  const handleClearKey = () => {
    clearStoredGeminiApiKey();
    setApiKeyInput('');
    setHasGeminiApiKey(false);
    onToast?.('已清除本機儲存的 Gemini API Key', 'info');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="AI 設定（Google Gemini）"
      onClick={() => setOpen(false)}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-2xl dark:border-[#263142] dark:bg-[#111827]"
      >
        {/* 頂部標題列 */}
        <div className="flex items-center justify-between border-b border-[#E2E8F0] px-5 py-3.5 dark:border-[#263142]">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-500/12 text-violet-600 dark:bg-violet-400/15 dark:text-violet-300">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                AI 設定（Google Gemini）
              </h2>
              <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                設定個人金鑰以啟用個股即時診斷
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                hasGeminiApiKey
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/12 dark:text-emerald-300'
                  : 'border-[#CBD5E1] bg-[#F1F5F9] text-[#475569] dark:border-[#334155] dark:bg-[#1E293B] dark:text-[#94A3B8]'
              }`}
            >
              {hasGeminiApiKey ? '已設定' : '未設定'}
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="關閉 AI 設定視窗"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 內容表單 */}
        <div className="max-h-[75dvh] space-y-4 overflow-y-auto p-5">
          {/* 安全隱私提醒 */}
          <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-3 text-[11px] leading-relaxed text-[#334155] dark:border-emerald-400/25 dark:bg-emerald-500/10 dark:text-[#CBD5E1]">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <div>
              您的 Gemini API Key{' '}
              <strong className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                僅儲存於目前瀏覽器的 localStorage
              </strong>
              ，不會寫入網站原始碼、不經過第三方伺服器，也不會同步上傳至 Google 雲端硬碟。
            </div>
          </div>

          {/* API Key 輸入欄 */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="gemini-api-key-input"
                className="flex items-center gap-1.5 text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
              >
                <KeyRound className="h-3.5 w-3.5 text-violet-500 dark:text-violet-400" />
                <span>Gemini API Key</span>
              </label>
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2563EB] hover:underline dark:text-[#38BDF8]"
              >
                <span>前往 Google AI Studio 取得</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>

            <div className="relative mt-1.5 flex items-center">
              <input
                id="gemini-api-key-input"
                type={showKey ? 'text' : 'password'}
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="貼上您的 Google Gemini API Key"
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] py-2 pr-10 pl-3 font-mono text-xs text-[#0F172A] placeholder:text-[#94A3B8] transition-all duration-200 focus:border-violet-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-violet-500/25 dark:border-[#263142] dark:bg-[#0B1120] dark:text-[#F8FAFC] dark:placeholder:text-[#64748B] dark:focus:border-violet-400 dark:focus:bg-[#0B1120] dark:focus:ring-violet-400/25"
              />
              <button
                type="button"
                onClick={() => setShowKey((prev) => !prev)}
                title={showKey ? '隱藏金鑰' : '顯示金鑰'}
                aria-label={showKey ? '隱藏金鑰' : '顯示金鑰'}
                className="absolute right-2 cursor-pointer rounded-md p-1.5 text-[#64748B] transition-colors hover:bg-[#E2E8F0]/70 hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]"
              >
                {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          {/* 模型選擇 */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                診斷模型選擇
              </span>
              <span className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">
                已採用最新 Gemini 4 系列
              </span>
            </div>

            <div className="space-y-1.5">
              {GEMINI_MODEL_OPTIONS.map((opt) => {
                const selected = selectedModel === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setSelectedModel(opt.id)}
                    className={`flex w-full cursor-pointer items-start justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${
                      selected
                        ? 'border-violet-500/50 bg-violet-500/8 dark:border-violet-400/50 dark:bg-violet-500/12'
                        : 'border-[#E2E8F0] bg-[#F8FAFC] hover:border-[#CBD5E1] dark:border-[#263142] dark:bg-[#0B1120] dark:hover:border-[#334155]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                          {opt.label}
                        </span>
                        <span className="rounded bg-violet-500/12 px-1.5 py-[1px] text-[10px] font-semibold text-violet-700 dark:bg-violet-400/20 dark:text-violet-300">
                          {opt.badge}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] leading-snug text-[#475569] dark:text-[#94A3B8]">
                        {opt.description}
                      </p>
                    </div>
                    <span
                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                        selected
                          ? 'border-violet-600 bg-violet-600 text-white dark:border-violet-400 dark:bg-violet-400 dark:text-[#0B1120]'
                          : 'border-[#CBD5E1] dark:border-[#475569]'
                      }`}
                    >
                      {selected && <Check className="h-2.5 w-2.5" />}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* 底部操作列 */}
        <div className="flex items-center justify-between gap-2 border-t border-[#E2E8F0] bg-[#F8FAFC] px-5 py-3 dark:border-[#263142] dark:bg-[#0B1120]/70">
          {hasGeminiApiKey ? (
            <button
              type="button"
              onClick={handleClearKey}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-600 transition-all duration-200 hover:bg-rose-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:text-rose-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>清除 Key</span>
            </button>
          ) : (
            <span className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
              儲存後即可於看盤區點「AI 診斷」
            </span>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="cursor-pointer rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-medium text-[#475569] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A] dark:border-[#263142] dark:bg-[#111827] dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white transition-all duration-200 hover:bg-violet-700 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 dark:bg-violet-400 dark:text-[#0B1120] dark:hover:bg-violet-300"
            >
              <Check className="h-3.5 w-3.5" />
              <span>儲存設定</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
