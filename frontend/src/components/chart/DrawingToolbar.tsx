import { useEffect, useState } from 'react';
import {
  AlignRight,
  BarChartHorizontal,
  Check,
  Eraser,
  Layers,
  MousePointer2,
  MoveRight,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { DrawingObject, DrawingToolMode } from '../../types/market';

export const DRAWING_COLOR_PRESETS = [
  { hex: '#38BDF8', label: '天藍' },
  { hex: '#F59E0B', label: '琥珀' },
  { hex: '#A855F7', label: '紫羅蘭' },
  { hex: '#F43F5E', label: '玫瑰紅' },
  { hex: '#10B981', label: '翠綠' },
] as const;

export interface DrawingToolbarProps {
  selectedDrawing: DrawingObject | null;
  drawingsCount: number;
  isSaving?: boolean;
  onDeleteSelected: () => void;
  onClearAll: () => void;
  onChangeSelectedColor?: (color: string) => void;
  onToggleExtendRight?: () => void;
}

interface ToolButtonDef {
  id: DrawingToolMode;
  label: string;
  tooltip: string;
  icon: typeof MousePointer2;
}

const TOOL_BUTTONS: ToolButtonDef[] = [
  {
    id: 'select',
    label: '選取',
    tooltip: '游標選取與拖曳調整端點（Esc）',
    icon: MousePointer2,
  },
  {
    id: 'trendline',
    label: '趨勢線',
    tooltip: '趨勢線：依序點擊兩點繪製',
    icon: TrendingUp,
  },
  {
    id: 'fibonacci',
    label: '斐波那契',
    tooltip: '斐波那契回撤線：依序點擊波段高低兩點',
    icon: Layers,
  },
  {
    id: 'frvp',
    label: 'FRVP',
    tooltip: '固定範圍成交量分佈圖（FRVP）：依序點擊區間起訖兩點',
    icon: BarChartHorizontal,
  },
];

export function DrawingToolbar({
  selectedDrawing,
  drawingsCount,
  isSaving = false,
  onDeleteSelected,
  onClearAll,
  onChangeSelectedColor,
  onToggleExtendRight,
}: DrawingToolbarProps) {
  const activeDrawingTool = useAppStore((s) => s.activeDrawingTool);
  const setActiveDrawingTool = useAppStore((s) => s.setActiveDrawingTool);
  const activeDrawingColor = useAppStore((s) => s.activeDrawingColor);
  const setActiveDrawingColor = useAppStore((s) => s.setActiveDrawingColor);
  const vrvpEnabled = useAppStore((s) => s.vrvpEnabled);
  const toggleVrvp = useAppStore((s) => s.toggleVrvp);

  const [confirmClearAll, setConfirmClearAll] = useState(false);

  // 若切換標的或畫線數歸零，重設清除確認狀態
  useEffect(() => {
    if (drawingsCount === 0) {
      setConfirmClearAll(false);
    }
  }, [drawingsCount]);

  // 二次確認 5 秒後自動復原，避免誤觸殘留
  useEffect(() => {
    if (!confirmClearAll) return;
    const timer = window.setTimeout(() => setConfirmClearAll(false), 5000);
    return () => window.clearTimeout(timer);
  }, [confirmClearAll]);

  const currentColor = selectedDrawing?.color ?? activeDrawingColor;
  const canToggleExtend =
    selectedDrawing !== null &&
    (selectedDrawing.type === 'trendline' || selectedDrawing.type === 'fibonacci');

  const handleSelectColor = (hex: string) => {
    setActiveDrawingColor(hex);
    if (selectedDrawing && onChangeSelectedColor) {
      onChangeSelectedColor(hex);
    }
  };

  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      role="toolbar"
      aria-label="圖表繪圖工具列"
    >
      {/* 繪圖模式切換按鈕群 */}
      <div className="flex items-center rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 dark:border-slate-800 dark:bg-slate-900/90">
        {TOOL_BUTTONS.map((tool) => {
          const Icon = tool.icon;
          const active = activeDrawingTool === tool.id;
          return (
            <button
              key={tool.id}
              type="button"
              title={tool.tooltip}
              aria-label={tool.tooltip}
              aria-pressed={active}
              onClick={() => setActiveDrawingTool(tool.id)}
              className={`flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                active
                  ? 'bg-sky-500 text-white shadow-xs dark:bg-sky-500 dark:text-slate-950'
                  : 'text-slate-600 hover:bg-white hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden xl:inline">{tool.label}</span>
            </button>
          );
        })}
      </div>

      {/* VRVP 一鍵開關 */}
      <button
        type="button"
        title="切換可視範圍成交量分佈圖（VRVP）"
        aria-label="切換可視範圍成交量分佈圖（VRVP）"
        aria-pressed={vrvpEnabled}
        onClick={toggleVrvp}
        className={`flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
          vrvpEnabled
            ? 'border-amber-500/50 bg-amber-500/15 text-amber-600 dark:border-amber-400/40 dark:bg-amber-400/15 dark:text-amber-300'
            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200'
        }`}
      >
        <AlignRight className="h-3.5 w-3.5 shrink-0" />
        <span>VRVP</span>
      </button>

      {/* 分隔線 */}
      <span className="mx-0.5 h-4 w-px bg-slate-200 dark:bg-slate-800" aria-hidden="true" />

      {/* 5 色快速顏色選擇器 */}
      <div
        className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white/80 px-2 py-1 dark:border-slate-800 dark:bg-slate-900/80"
        role="group"
        aria-label="畫線顏色選擇"
      >
        {DRAWING_COLOR_PRESETS.map((preset) => {
          const selected = currentColor.toLowerCase() === preset.hex.toLowerCase();
          return (
            <button
              key={preset.hex}
              type="button"
              title={`畫線顏色：${preset.label}`}
              aria-label={`設定畫線顏色為${preset.label}`}
              aria-pressed={selected}
              onClick={() => handleSelectColor(preset.hex)}
              className={`relative flex h-4 w-4 cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-110 ${
                selected
                  ? 'ring-2 ring-slate-900 ring-offset-1 ring-offset-white dark:ring-white dark:ring-offset-slate-900'
                  : 'opacity-85 hover:opacity-100'
              }`}
              style={{ backgroundColor: preset.hex }}
            >
              {selected && <span className="h-1.5 w-1.5 rounded-full bg-white shadow-xs" />}
            </button>
          );
        })}
      </div>

      {/* 選中畫線專屬操作（向右延伸、刪除） */}
      {selectedDrawing && (
        <>
          <span className="mx-0.5 h-4 w-px bg-slate-200 dark:bg-slate-800" aria-hidden="true" />
          {canToggleExtend && onToggleExtendRight && (
            <button
              type="button"
              title={selectedDrawing.extend_right ? '取消向右延伸' : '向右延伸線條'}
              aria-label="切換向右延伸"
              aria-pressed={Boolean(selectedDrawing.extend_right)}
              onClick={onToggleExtendRight}
              className={`flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition-colors ${
                selectedDrawing.extend_right
                  ? 'border-sky-500/50 bg-sky-500/15 text-sky-600 dark:border-sky-400/40 dark:bg-sky-400/15 dark:text-sky-300'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <MoveRight className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden 2xl:inline">向右延伸</span>
            </button>
          )}
          <button
            type="button"
            title="刪除選中畫線（Delete）"
            aria-label="刪除選中畫線"
            onClick={onDeleteSelected}
            className="flex cursor-pointer items-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-500/20 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300 dark:hover:bg-rose-500/25"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden lg:inline">刪除畫線</span>
          </button>
        </>
      )}

      {/* 清除本檔全部畫線（含二次確認防誤刪） */}
      {drawingsCount > 0 && (
        <div className="flex items-center gap-1">
          {!confirmClearAll ? (
            <button
              type="button"
              title={`清除本檔全部 ${drawingsCount} 筆畫線`}
              aria-label="清除本檔全部畫線"
              onClick={() => setConfirmClearAll(true)}
              className="flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600 transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-400 dark:hover:border-rose-500/40 dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
            >
              <Eraser className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden 2xl:inline">清除全部</span>
            </button>
          ) : (
            <div className="flex items-center gap-1 rounded-lg border border-rose-500/50 bg-rose-500/15 px-1.5 py-0.5 text-xs">
              <span className="px-1 font-medium text-rose-600 dark:text-rose-300">
                清除 {drawingsCount} 筆？
              </span>
              <button
                type="button"
                title="確認清除全部畫線"
                aria-label="確認清除全部畫線"
                onClick={() => {
                  setConfirmClearAll(false);
                  onClearAll();
                }}
                className="flex cursor-pointer items-center rounded bg-rose-600 px-1.5 py-0.5 font-semibold text-white transition-colors hover:bg-rose-700"
              >
                <Check className="h-3 w-3" />
              </button>
              <button
                type="button"
                title="取消清除"
                aria-label="取消清除"
                onClick={() => setConfirmClearAll(false)}
                className="flex cursor-pointer items-center rounded bg-slate-200 px-1.5 py-0.5 text-slate-700 transition-colors hover:bg-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* 自動存檔微提示 */}
      {isSaving && (
        <span className="ml-1 text-[11px] font-medium text-sky-500 dark:text-sky-400">
          儲存中…
        </span>
      )}
    </div>
  );
}
