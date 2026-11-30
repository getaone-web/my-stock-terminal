import type {
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  Logical,
  PrimitiveHoveredItem,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import type { DrawingObject, OHLCVBar, ThemeType } from '../../../types/market';
import { findNearestBarIndex, findNearestBarTime } from '../../../utils/volumeProfileCalc';

type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0];

export type TrendlineHitPart = 'point0' | 'point1' | 'line';

export interface TrendlineHitResult {
  drawingId: string;
  part: TrendlineHitPart;
}

export interface TrendlinePrimitiveState {
  drawings: DrawingObject[];
  previewDrawing: DrawingObject | null;
  selectedId: string | null;
  hoveredId: string | null;
  bars: OHLCVBar[];
  theme: ThemeType;
}

interface ScreenPoint {
  x: number;
  y: number;
}

interface ResolvedTrendline {
  drawing: DrawingObject;
  p0: ScreenPoint;
  p1: ScreenPoint;
  isPreview: boolean;
  isSelected: boolean;
  isHovered: boolean;
}

const ENDPOINT_HIT_RADIUS = 10;
const LINE_HIT_DISTANCE = 7;

/** 計算點 (px, py) 到線段 (x1, y1)-(x2, y2) 的最短歐氏距離 */
function distanceToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    return Math.hypot(px - x1, py - y1);
  }
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

/** 若啟用向右延伸，回傳延伸至目標右側邊界寬度的終點座標 */
function computeExtendedEndpoint(
  p0: ScreenPoint,
  p1: ScreenPoint,
  canvasWidth: number
): { start: ScreenPoint; end: ScreenPoint } {
  const left = p0.x <= p1.x ? p0 : p1;
  const right = p0.x <= p1.x ? p1 : p0;
  const dx = right.x - left.x;
  if (Math.abs(dx) < 0.5) {
    return { start: left, end: right };
  }
  const targetX = Math.max(right.x, canvasWidth + 20);
  const slope = (right.y - left.y) / dx;
  const targetY = left.y + slope * (targetX - left.x);
  return { start: left, end: { x: targetX, y: targetY } };
}

class TrendlinePaneRenderer implements IPrimitivePaneRenderer {
  private readonly _items: ResolvedTrendline[];
  private readonly _theme: ThemeType;

  constructor(items: ResolvedTrendline[], theme: ThemeType) {
    this._items = items;
    this._theme = theme;
  }

  public draw(target: DrawTarget): void {
    if (this._items.length === 0) return;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const handleStroke = this._theme === 'dark' ? '#0B1120' : '#FFFFFF';
      const badgeBg = this._theme === 'dark' ? 'rgba(15, 23, 42, 0.90)' : 'rgba(255, 255, 255, 0.94)';
      const badgeText = this._theme === 'dark' ? '#F8FAFC' : '#0F172A';

      for (const item of this._items) {
        const { drawing, p0, p1, isPreview, isSelected, isHovered } = item;
        const baseColor = drawing.color || '#38BDF8';
        const baseWidth = Math.max(1, Math.min(5, drawing.line_width || 2));

        let drawStart = p0;
        let drawEnd = p1;
        if (drawing.extend_right) {
          const ext = computeExtendedEndpoint(p0, p1, mediaSize.width);
          drawStart = ext.start;
          drawEnd = ext.end;
        }

        // 選中或懸停時繪製柔和外光暈
        if (isSelected || isHovered) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(drawStart.x, drawStart.y);
          ctx.lineTo(drawEnd.x, drawEnd.y);
          ctx.strokeStyle = baseColor;
          ctx.globalAlpha = isSelected ? 0.28 : 0.16;
          ctx.lineWidth = baseWidth + 6;
          ctx.stroke();
          ctx.restore();
        }

        // 主線段（預覽狀態採虛線）
        ctx.save();
        ctx.beginPath();
        if (isPreview) {
          ctx.setLineDash([6, 4]);
          ctx.globalAlpha = 0.88;
        }
        ctx.moveTo(drawStart.x, drawStart.y);
        ctx.lineTo(drawEnd.x, drawEnd.y);
        ctx.strokeStyle = baseColor;
        ctx.lineWidth = isSelected ? baseWidth + 0.5 : baseWidth;
        ctx.stroke();
        ctx.restore();

        // 若有向右延伸，在原本第二點位置也保留清晰視覺標記
        if (isSelected || isHovered || isPreview) {
          const radius = isSelected ? 5.5 : isPreview ? 4.5 : 4;
          for (const pt of [p0, p1]) {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
            ctx.fillStyle = isSelected ? '#FFFFFF' : baseColor;
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = isSelected ? baseColor : handleStroke;
            ctx.stroke();
          }
        }

        // 預覽或選中時在終點旁顯示斜率漲跌幅提示
        if ((isPreview || isSelected) && drawing.points.length >= 2) {
          const price0 = drawing.points[0].price;
          const price1 = drawing.points[1].price;
          if (price0 > 0) {
            const pct = ((price1 - price0) / price0) * 100;
            const sign = pct >= 0 ? '+' : '';
            const text = `${sign}${pct.toFixed(2)}%`;

            ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
            const textWidth = ctx.measureText(text).width;
            const padX = 6;
            const boxW = textWidth + padX * 2;
            const boxH = 20;
            const boxX = Math.min(
              Math.max(6, p1.x + 10),
              Math.max(6, mediaSize.width - boxW - 6)
            );
            const boxY = Math.min(
              Math.max(6, p1.y - boxH - 8),
              Math.max(6, mediaSize.height - boxH - 6)
            );

            ctx.save();
            ctx.fillStyle = badgeBg;
            ctx.strokeStyle = baseColor;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(boxX, boxY, boxW, boxH, 4);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = badgeText;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(text, boxX + padX, boxY + boxH / 2 + 0.5);
            ctx.restore();
          }
        }
      }

      ctx.restore();
    });
  }
}

class TrendlinePaneView implements IPrimitivePaneView {
  private readonly _primitive: TrendlinePrimitive;
  private _items: ResolvedTrendline[] = [];

  constructor(primitive: TrendlinePrimitive) {
    this._primitive = primitive;
  }

  public update(): void {
    this._items = this._primitive.resolveTrendlines();
  }

  public zOrder(): PrimitivePaneViewZOrder {
    return 'top';
  }

  public renderer(): IPrimitivePaneRenderer {
    return new TrendlinePaneRenderer(this._items, this._primitive.getTheme());
  }
}

/**
 * TradingView Lightweight Charts v5 自訂趨勢線繪圖外掛（ISeriesPrimitive）
 * 支援一般趨勢線、向右延伸、繪製即時預覽、點擊選取高亮與端點拖曳微調。
 */
export class TrendlinePrimitive implements ISeriesPrimitive<Time> {
  private _chart: IChartApiBase<Time> | null = null;
  private _series: ISeriesApi<SeriesType, Time> | null = null;
  private _requestUpdate: (() => void) | null = null;
  private readonly _paneView: TrendlinePaneView;

  private _state: TrendlinePrimitiveState = {
    drawings: [],
    previewDrawing: null,
    selectedId: null,
    hoveredId: null,
    bars: [],
    theme: 'dark',
  };

  constructor() {
    this._paneView = new TrendlinePaneView(this);
  }

  public attached(param: SeriesAttachedParameter<Time>): void {
    this._chart = param.chart;
    this._series = param.series;
    this._requestUpdate = param.requestUpdate;
    this._paneView.update();
  }

  public detached(): void {
    this._chart = null;
    this._series = null;
    this._requestUpdate = null;
  }

  public updateAllViews(): void {
    this._paneView.update();
  }

  public paneViews(): readonly IPrimitivePaneView[] {
    return [this._paneView];
  }

  public getTheme(): ThemeType {
    return this._state.theme;
  }

  public setState(next: Partial<TrendlinePrimitiveState>): void {
    this._state = { ...this._state, ...next };
    this._paneView.update();
    this._requestUpdate?.();
  }

  /** 將畫線資料點轉換為目前主圖畫布的邏輯像素座標（自動跨週期對齊最近交易日） */
  private _toScreenPoint(timeStr: string, price: number): ScreenPoint | null {
    if (!this._chart || !this._series || this._state.bars.length === 0) return null;

    const timeScale = this._chart.timeScale();
    const alignedTime = findNearestBarTime(this._state.bars, timeStr);
    if (!alignedTime) return null;

    let x = timeScale.timeToCoordinate(alignedTime as Time);
    if (x === null) {
      const idx = findNearestBarIndex(this._state.bars, timeStr);
      if (idx >= 0) {
        x = timeScale.logicalToCoordinate(idx as Logical);
      }
    }

    const y = this._series.priceToCoordinate(price);
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) {
      return null;
    }

    return { x, y };
  }

  /** 解析目前所有趨勢線與預覽線的螢幕座標 */
  public resolveTrendlines(): ResolvedTrendline[] {
    const resolved: ResolvedTrendline[] = [];

    for (const drawing of this._state.drawings) {
      if (drawing.type !== 'trendline' || drawing.points.length < 2) continue;
      const p0 = this._toScreenPoint(drawing.points[0].time, drawing.points[0].price);
      const p1 = this._toScreenPoint(drawing.points[1].time, drawing.points[1].price);
      if (!p0 || !p1) continue;

      resolved.push({
        drawing,
        p0,
        p1,
        isPreview: false,
        isSelected: drawing.id === this._state.selectedId,
        isHovered: drawing.id === this._state.hoveredId,
      });
    }

    const preview = this._state.previewDrawing;
    if (preview && preview.type === 'trendline' && preview.points.length >= 2) {
      const p0 = this._toScreenPoint(preview.points[0].time, preview.points[0].price);
      const p1 = this._toScreenPoint(preview.points[1].time, preview.points[1].price);
      if (p0 && p1) {
        resolved.push({
          drawing: preview,
          p0,
          p1,
          isPreview: true,
          isSelected: false,
          isHovered: false,
        });
      }
    }

    return resolved;
  }

  /**
   * 細粒度命中測試：優先判定已選取線條端點、其次其他線條端點，最後判定線段本身（含向右延伸射線）
   */
  public hitTestDetail(x: number, y: number): TrendlineHitResult | null {
    if (!this._chart) return null;
    const items = this.resolveTrendlines().filter((it) => !it.isPreview);
    if (items.length === 0) return null;

    // 讓目前選中的趨勢線排在最前，方便優先拖曳其端點
    const ordered = [...items].sort((a, b) => Number(b.isSelected) - Number(a.isSelected));

    // 1. 端點命中檢測
    for (const item of ordered) {
      if (Math.hypot(x - item.p0.x, y - item.p0.y) <= ENDPOINT_HIT_RADIUS) {
        return { drawingId: item.drawing.id, part: 'point0' };
      }
      if (Math.hypot(x - item.p1.x, y - item.p1.y) <= ENDPOINT_HIT_RADIUS) {
        return { drawingId: item.drawing.id, part: 'point1' };
      }
    }

    // 2. 線段（含向右延伸）命中檢測
    const canvasWidth = this._chart.timeScale().width() || 2000;
    for (const item of ordered) {
      let start = item.p0;
      let end = item.p1;
      if (item.drawing.extend_right) {
        const ext = computeExtendedEndpoint(item.p0, item.p1, canvasWidth);
        start = ext.start;
        end = ext.end;
      }
      const dist = distanceToSegment(x, y, start.x, start.y, end.x, end.y);
      if (dist <= LINE_HIT_DISTANCE) {
        return { drawingId: item.drawing.id, part: 'line' };
      }
    }

    return null;
  }

  /**
   * Lightweight Charts v5 原生 hitTest 介面：
   * 滑鼠游標移過趨勢線或端點時自動切換游標樣式並回報命中物件識別碼。
   */
  public hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const hit = this.hitTestDetail(x, y);
    if (!hit) return null;
    return {
      externalId: `trendline:${hit.drawingId}:${hit.part}`,
      cursorStyle: hit.part === 'line' ? 'pointer' : 'grab',
      zOrder: 'top',
    };
  }
}
