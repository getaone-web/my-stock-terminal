import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Cloud,
  GitMerge,
  Laptop,
  Loader2,
  X,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { SyncConflictInfo } from '../types/market';
import { formatDateTime, formatRelativeTime } from '../utils/formatters';

export type ConflictStrategy = 'merge' | 'keep_local' | 'use_remote';

export interface SyncConflictModalProps {
  conflict: SyncConflictInfo | null;
  onClose: () => void;
  onResolved?: (strategy: ConflictStrategy, conflict: SyncConflictInfo) => void;
}

export function SyncConflictModal({
  conflict,
  onClose,
  onResolved,
}: SyncConflictModalProps) {
  const queryClient = useQueryClient();
  const setSyncStatus = useAppStore((s) => s.setSyncStatus);
  const setWatchlistState = useAppStore((s) => s.setWatchlistState);
  const setActiveConflict = useAppStore((s) => s.setActiveConflict);

  const [submitting, setSubmitting] = useState<ConflictStrategy | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const mergeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!conflict) {
      setSubmitting(null);
      setErrorMessage(null);
      return;
    }

    // 對話框開啟時自動聚焦在推薦按鈕，提升無障礙體驗
    const focusTimer = window.setTimeout(() => {
      mergeButtonRef.current?.focus();
    }, 30);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        event.preventDefault();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [conflict, onClose, submitting]);

  if (!conflict) {
    return null;
  }

  const targetTitle =
    conflict.target === 'watchlist'
      ? '自選股清單與偏好設定'
      : `${conflict.symbol ?? '未知標的'} 畫線設定`;

  const itemUnit = conflict.target === 'watchlist' ? '檔標的' : '條畫線';

  const handleResolve = async (strategy: ConflictStrategy) => {
    setSubmitting(strategy);
    setErrorMessage(null);

    try {
      const response = await apiClient.resolveSyncConflict({
        target: conflict.target,
        symbol: conflict.symbol,
        strategy,
      });

      setSyncStatus(response.status);
      const nextConflict = response.status.pending_conflicts[0] ?? null;
      setActiveConflict(nextConflict);

      // 依衝突類型自動重新載入最新狀態與圖表快取
      if (conflict.target === 'watchlist') {
        const latestWatchlist = await apiClient.getWatchlist();
        setWatchlistState(latestWatchlist);
        await queryClient.invalidateQueries({ queryKey: ['watchlist'] });
        await queryClient.invalidateQueries({ queryKey: ['quotes'] });
      } else {
        await queryClient.invalidateQueries({
          predicate: (query) =>
            query.queryKey.some(
              (keyPart) =>
                typeof keyPart === 'string' &&
                keyPart.toLowerCase().includes('drawing')
            ),
        });
      }

      await queryClient.invalidateQueries({ queryKey: ['sync-status'] });
      onResolved?.(strategy, conflict);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : '解決衝突時發生未預期錯誤，請稍後再試。';
      setErrorMessage(message);
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 px-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sync-conflict-modal-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-lg rounded-2xl border border-[#E2E8F0] bg-white shadow-2xl dark:border-[#263142] dark:bg-[#111827]">
        {/* 頂部標題列 */}
        <div className="flex items-start justify-between gap-3 border-b border-[#E2E8F0] px-6 py-4 dark:border-[#263142]">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div>
              <h2
                id="sync-conflict-modal-title"
                className="text-base font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
              >
                偵測到多機同步衝突
              </h2>
              <p className="mt-0.5 text-xs text-[#475569] dark:text-[#94A3B8]">
                衝突對象：
                <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                  {targetTitle}
                </span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={submitting !== null}
            aria-label="關閉同步衝突視窗"
            className="cursor-pointer rounded-lg p-1.5 text-[#475569] transition-all duration-200 hover:bg-[#F1F5F9] hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-50 dark:text-[#94A3B8] dark:hover:bg-[#1E293B] dark:hover:text-[#F8FAFC] dark:focus-visible:ring-[#38BDF8]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 內文與版本比對 */}
        <div className="space-y-4 px-6 py-5">
          <p className="text-sm leading-relaxed text-[#475569] dark:text-[#94A3B8]">
            {conflict.message ||
              '系統偵測到這台電腦與 Google 雲端硬碟同時都有新的修改紀錄。為避免畫線或自選股遭到覆蓋，請選擇處理方式：'}
          </p>

          <div className="grid grid-cols-2 gap-3">
            {/* 本機版本卡片 */}
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 dark:border-[#263142] dark:bg-[#0B1120]">
              <div className="flex items-center gap-2 text-xs font-medium text-[#475569] dark:text-[#94A3B8]">
                <Laptop className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#38BDF8]" />
                <span>目前電腦（本機）</span>
              </div>
              <div className="mt-2.5 flex items-baseline justify-between">
                <span className="text-xs text-[#475569] dark:text-[#94A3B8]">項目數量</span>
                <span className="font-num text-sm font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                  {conflict.local_count} {itemUnit}
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <span className="text-xs text-[#475569] dark:text-[#94A3B8]">最後修改</span>
                <span
                  className="font-num text-right text-xs text-[#0F172A] dark:text-[#F8FAFC]"
                  title={formatDateTime(conflict.local_updated_at)}
                >
                  {formatRelativeTime(conflict.local_updated_at)}
                </span>
              </div>
              <div className="font-num mt-0.5 text-right text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                {formatDateTime(conflict.local_updated_at)}
              </div>
            </div>

            {/* Google 雲端版本卡片 */}
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 dark:border-[#263142] dark:bg-[#0B1120]">
              <div className="flex items-center gap-2 text-xs font-medium text-[#475569] dark:text-[#94A3B8]">
                <Cloud className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Google 雲端版本</span>
              </div>
              <div className="mt-2.5 flex items-baseline justify-between">
                <span className="text-xs text-[#475569] dark:text-[#94A3B8]">項目數量</span>
                <span className="font-num text-sm font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                  {conflict.remote_count} {itemUnit}
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <span className="text-xs text-[#475569] dark:text-[#94A3B8]">最後修改</span>
                <span
                  className="font-num text-right text-xs text-[#0F172A] dark:text-[#F8FAFC]"
                  title={formatDateTime(conflict.remote_updated_at)}
                >
                  {formatRelativeTime(conflict.remote_updated_at)}
                </span>
              </div>
              <div className="font-num mt-0.5 text-right text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                {formatDateTime(conflict.remote_updated_at)}
              </div>
            </div>
          </div>

          {errorMessage && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-400">
              {errorMessage}
            </div>
          )}

          {/* 三個明確策略按鈕 */}
          <div className="space-y-2.5 pt-1">
            <button
              ref={mergeButtonRef}
              type="button"
              disabled={submitting !== null}
              onClick={() => handleResolve('merge')}
              className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl bg-[#2563EB] px-4 py-3 text-left text-white shadow-sm transition-all duration-200 hover:bg-[#1D4ED8] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-[#38BDF8] dark:text-[#0B1120] dark:hover:bg-[#7DD3FC] dark:focus-visible:ring-[#38BDF8] dark:focus-visible:ring-offset-[#111827]"
            >
              <div className="flex items-center gap-3">
                {submitting === 'merge' ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                ) : (
                  <GitMerge className="h-4 w-4 shrink-0" />
                )}
                <div>
                  <div className="text-sm font-semibold">自動合併（推薦）</div>
                  <div className="text-xs opacity-85">
                    完整保留兩台電腦各自新增的畫線與股票，相同項目取最新修改
                  </div>
                </div>
              </div>
            </button>

            <button
              type="button"
              disabled={submitting !== null}
              onClick={() => handleResolve('keep_local')}
              className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-2.5 text-left transition-all duration-200 hover:bg-[#F1F5F9] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-60 dark:border-[#263142] dark:bg-[#1E293B]/60 dark:hover:bg-[#1E293B] dark:focus-visible:ring-[#38BDF8]"
            >
              <div className="flex items-center gap-3">
                {submitting === 'keep_local' ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#2563EB] dark:text-[#38BDF8]" />
                ) : (
                  <Laptop className="h-4 w-4 shrink-0 text-[#475569] dark:text-[#94A3B8]" />
                )}
                <div>
                  <div className="text-sm font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                    以目前電腦為準
                  </div>
                  <div className="text-xs text-[#475569] dark:text-[#94A3B8]">
                    將這台電腦的版本直接覆蓋至 Google 雲端硬碟
                  </div>
                </div>
              </div>
            </button>

            <button
              type="button"
              disabled={submitting !== null}
              onClick={() => handleResolve('use_remote')}
              className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-2.5 text-left transition-all duration-200 hover:bg-[#F1F5F9] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-60 dark:border-[#263142] dark:bg-[#1E293B]/60 dark:hover:bg-[#1E293B] dark:focus-visible:ring-[#38BDF8]"
            >
              <div className="flex items-center gap-3">
                {submitting === 'use_remote' ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#2563EB] dark:text-[#38BDF8]" />
                ) : (
                  <Cloud className="h-4 w-4 shrink-0 text-[#475569] dark:text-[#94A3B8]" />
                )}
                <div>
                  <div className="text-sm font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                    套用 Google 雲端版本
                  </div>
                  <div className="text-xs text-[#475569] dark:text-[#94A3B8]">
                    放棄本機尚未同步的變更，立即載入雲端最新版本
                  </div>
                </div>
              </div>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
