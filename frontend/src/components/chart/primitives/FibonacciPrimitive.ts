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

export type FibonacciHitPart = 'point0' | 'point1' | 'body';

export interface FibonacciHitResult {
  drawingId: string;
  part: FibonacciHitPart;
}

export interface FibonacciPrimitiveState {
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

interface ResolvedFibLevel {
  ratio: number;
  price: number;
  y: number;
  color: string;
}

interface ResolvedFibonacci {
  drawing: DrawingObject;
  p0: ScreenPoint;
  p1: ScreenPoint;
  leftX: number;
  rightX: number;
  levels: ResolvedFibLevel[];
  isPreview: boolean;
  isSelected: boolean;
  isHovered: boolean;
}

export const DEFAULT_FIB_LEVELS: readonly number[] = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

const ENDPOINT_HIT_RADIUS = 10;
const LEVEL_LINE_HIT_DISTANCE = 6;

/** 依比率提供具辨識度且低視覺噪音的專業配色 */
function getLevelColor(ratio: number, fallbackColor: string): string {
  const key = Math.round(ratio * 1000) / 1000;
  switch (key) {
    case 0:
      return fallbackColor || '#94A3B8';
    case 0.236:
      return '#F43F5E';
    case 0.382:
      return '#F59E0B';
    case 0.5:
      return '#10B981';
    case 0.618:
      return '#06B6D4';
    case 0.786:
      return '#8B5CF6';
    case 1:
      return fallbackColor || '#94A3B8';
    default:
      return fallbackColor || '#38BDF8';
  }
}

function formatPriceLabel(price: number): string {
  if (!Number.isFinite(price)) return '—';
  if (Math.abs(price) >= 1000) return price.toFixed(1);
  if (Math.abs(price) >= 10) return price.toFixed(2);
  return price.toFixed(3);
}

function formatRatioLabel(ratio: number): string {
  if (ratio === 0 || ratio === 1) return ratio.toString();
  return Number(ratio.toFixed(3)).toString();
}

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
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

class FibonacciPaneRenderer implements IPrimitivePaneRenderer {
  private readonly _items: ResolvedFibonacci[];
  private readonly _theme: ThemeType;

  constructor(items: ResolvedFibonacci[], theme: ThemeType) {
    this._items = items;
    this._theme = theme;
  }

  public draw(target: DrawTarget): void {
    if (this._items.length === 0) return;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();
      const isDark = this._theme === 'dark';
      const handleBorder = isDark ? '#0B1120' : '#FFFFFF';
      const labelBg = isDark ? 'rgba(11, 17, 32, 0.82)' : 'rgba(248, 250, 252, 0.90)';

      for (const item of this._items) {
        const { drawing, p0, p1, levels, isPreview, isSelected, isHovered } = item;
        if (levels.length === 0) continue;

        const baseColor = drawing.color || '#38BDF8';
        const leftX = item.leftX;
        const rightX = drawing.extend_right
          ? Math.max(item.rightX, mediaSize.width - 8)
          : Math.max(item.rightX, leftX + 64);

        const clampedLeft = Math.max(-20, leftX);
        const clampedRight = Math.min(mediaSize.width + 20, rightX);
        const bandWidth = Math.max(0, clampedRight - clampedLeft);

        // 1. 繪製相鄰回撤層級之間的半透明分層色帶
        const bandAlpha = isPreview ? 0.06 : isSelected ? 0.13 : isDark ? 0.08 : 0.1;
        for (let i = 0; i < levels.length - 1; i++) {
          const curr = levels[i];
          const next = levels[i + 1];
          const topY = Math.min(curr.y, next.y);
          const height = Math.abs(next.y - curr.y);
          if (height < 0.5 || bandWidth <= 0) continue;

          ctx.save();
          ctx.fillStyle = next.color;
          ctx.globalAlpha = bandAlpha;
          ctx.fillRect(clampedLeft, topY, bandWidth, height);
          ctx.restore();
        }

        // 2. 繪製起訖兩點間的對角參考虛線
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = isDark ? 'rgba(203, 213, 225, 0.55)' : 'rgba(71, 85, 105, 0.55)';
        ctx.lineWidth = isSelected ? 1.5 : 1;
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
        ctx.restore();

        // 3. 繪製各層級水平線與右側「比率 + 價格」文字標籤
        ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
        ctx.textBaseline = 'middle';

        for (const lv of levels) {
          const yCrisp = Math.floor(lv.y) + 0.5;
          const isKeyLevel = lv.ratio === 0 || lv.ratio === 0.5 || lv.ratio === 0.618 || lv.ratio === 1;

          ctx.save();
          ctx.beginPath();
          if (isPreview) {
            ctx.setLineDash([5, 3]);
            ctx.globalAlpha = 0.85;
          } else if (!isKeyLevel) {
            ctx.globalAlpha = 0.88;
          }
          ctx.strokeStyle = lv.color;
          ctx.lineWidth = isSelected
            ? isKeyLevel
              ? 1.75
              : 1.25
            : isHovered
              ? 1.5
              : isKeyLevel
                ? 1.35
                : 1;
          ctx.moveTo(leftX, yCrisp);
          ctx.lineTo(rightX, yCrisp);
          ctx.stroke();
          ctx.restore();

          // 右側比率 + 價格標籤（避開超出畫布右邊界）
          const text = `${formatRatioLabel(lv.ratio)} (${formatPriceLabel(lv.price)})`;
          const textWidth = ctx.measureText(text).width;
          const padX = 5;
          const pillW = textWidth + padX * 2;
          const pillH = 16;

          let labelX = rightX - pillW - 4;
          if (labelX + pillW > mediaSize.width - 4) {
            labelX = mediaSize.width - pillW - 4;
          }
          if (labelX < 4) labelX = 4;

          const labelY = lv.y - pillH / 2;

          ctx.save();
          ctx.fillStyle = labelBg;
          ctx.beginPath();
          ctx.roundRect(labelX, labelY, pillW, pillH, 3);
          ctx.fill();

          ctx.fillStyle = lv.color;
          ctx.textAlign = 'left';
          ctx.fillText(text, labelX + padX, lv.y + 0.5);
          ctx.restore();
        }

        // 4. 選中、懸停或預覽時顯示起訖點圓形拖曳把手
        if (isSelected || isHovered || isPreview) {
          const radius = isSelected ? 5.5 : 4;
          for (const pt of [p0, p1]) {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
            ctx.fillStyle = isSelected ? '#FFFFFF' : baseColor;
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = isSelected ? baseColor : handleBorder;
            ctx.stroke();
          }
        }
      }

      ctx.restore();
    });
  }
}

class FibonacciPaneView implements IPrimitivePaneView {
  private readonly _primitive: FibonacciPrimitive;
  private _items: ResolvedFibonacci[] = [];

  constructor(primitive: FibonacciPrimitive) {
    this._primitive = primitive;
  }

  public update(): void {
    this._items = this._primitive.resolveFibonaccis();
  }

  public zOrder(): PrimitivePaneViewZOrder {
    return 'normal';
  }

  public renderer(): IPrimitivePaneRenderer {
    return new FibonacciPaneRenderer(this._items, this._primitive.getTheme());
  }
}

/**
 * TradingView Lightweight Charts v5 互動式斐波那契回撤繪圖外掛（ISeriesPrimitive）
 * 繪製 0 / 0.236 / 0.382 / 0.5 / 0.618 / 0.786 / 1 水平線、半透明分層色帶、對角參考虛線與價位標籤。
 */
export class FibonacciPrimitive implements ISeriesPrimitive<Time> {
  private _chart: IChartApiBase<Time> | null = null;
  private _series: ISeriesApi<SeriesType, Time> | null = null;
  private _requestUpdate: (() => void) | null = null;
  private readonly _paneView: FibonacciPaneView;

  private _state: FibonacciPrimitiveState = {
    drawings: [],
    previewDrawing: null,
    selectedId: null,
    hoveredId: null,
    bars: [],
    theme: 'dark',
  };

  constructor() {
    this._paneView = new FibonacciPaneView(this);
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

  public setState(next: Partial<FibonacciPrimitiveState>): void {
    this._state = { ...this._state, ...next };
    this._paneView.update();
    this._requestUpdate?.();
  }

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

  private _resolveOne(
    drawing: DrawingObject,
    isPreview: boolean
  ): ResolvedFibonacci | null {
    if (!this._series || drawing.type !== 'fibonacci' || drawing.points.length < 2) return null;

    const pt0 = drawing.points[0];
    const pt1 = drawing.points[1];
    const p0 = this._toScreenPoint(pt0.time, pt0.price);
    const p1 = this._toScreenPoint(pt1.time, pt1.price);
    if (!p0 || !p1) return null;

    const rawLevels =
      drawing.fib_levels && drawing.fib_levels.length > 0
        ? drawing.fib_levels
        : DEFAULT_FIB_LEVELS;

    const sortedRatios = [...rawLevels].sort((a, b) => a - b);
    const diff = pt0.price - pt1.price;
    const baseColor = drawing.color || '#38BDF8';

    const levels: ResolvedFibLevel[] = [];
    for (const ratio of sortedRatios) {
      const price = pt1.price + diff * ratio;
      const y = this._series.priceToCoordinate(price);
      if (y === null || !Number.isFinite(y)) continue;
      levels.push({
        ratio,
        price,
        y,
        color: getLevelColor(ratio, baseColor),
      });
    }

    if (levels.length === 0) return null;

    const leftX = Math.min(p0.x, p1.x);
    const rightX = Math.max(p0.x, p1.x);

    return {
      drawing,
      p0,
      p1,
      leftX,
      rightX,
      levels,
      isPreview,
      isSelected: !isPreview && drawing.id === this._state.selectedId,
      isHovered: !isPreview && drawing.id === this._state.hoveredId,
    };
  }

  public resolveFibonaccis(): ResolvedFibonacci[] {
    const result: ResolvedFibonacci[] = [];
    for (const drawing of this._state.drawings) {
      const resolved = this._resolveOne(drawing, false);
      if (resolved) result.push(resolved);
    }
    if (this._state.previewDrawing) {
      const preview = this._resolveOne(this._state.previewDrawing, true);
      if (preview) result.push(preview);
    }
    return result;
  }

  /**
   * 細粒度命中測試：優先端點把手，再檢測各水平回撤線與對角虛線
   */
  public hitTestDetail(x: number, y: number): FibonacciHitResult | null {
    if (!this._chart) return null;
    const items = this.resolveFibonaccis().filter((it) => !it.isPreview);
    if (items.length === 0) return null;

    const ordered = [...items].sort((a, b) => Number(b.isSelected) - Number(a.isSelected));

    // 1. 端點把手
    for (const item of ordered) {
      if (Math.hypot(x - item.p0.x, y - item.p0.y) <= ENDPOINT_HIT_RADIUS) {
        return { drawingId: item.drawing.id, part: 'point0' };
      }
      if (Math.hypot(x - item.p1.x, y - item.p1.y) <= ENDPOINT_HIT_RADIUS) {
        return { drawingId: item.drawing.id, part: 'point1' };
      }
    }

    // 2. 各層級水平線與對角虛線
    const canvasWidth = this._chart.timeScale().width() || 2000;
    for (const item of ordered) {
      const rightX = item.drawing.extend_right
        ? Math.max(item.rightX, canvasWidth - 8)
        : Math.max(item.rightX, item.leftX + 64);

      if (x >= item.leftX - 4 && x <= rightX + 4) {
        for (const lv of item.levels) {
          if (Math.abs(y - lv.y) <= LEVEL_LINE_HIT_DISTANCE) {
            return { drawingId: item.drawing.id, part: 'body' };
          }
        }
      }

      if (
        distanceToSegment(x, y, item.p0.x, item.p0.y, item.p1.x, item.p1.y) <=
        LEVEL_LINE_HIT_DISTANCE + 1
      ) {
        return { drawingId: item.drawing.id, part: 'body' };
      }
    }

    return null;
  }

  public hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const hit = this.hitTestDetail(x, y);
    if (!hit) return null;
    return {
      externalId: `fibonacci:${hit.drawingId}:${hit.part}`,
      cursorStyle: hit.part === 'body' ? 'pointer' : 'grab',
      zOrder: 'normal',
    };
  }
}
