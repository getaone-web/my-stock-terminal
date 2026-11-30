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
import type {
  DrawingObject,
  OHLCVBar,
  ThemeType,
  VolumeProfileData,
} from '../../../types/market';
import {
  calculateVolumeProfileByDates,
  findNearestBarIndex,
  findNearestBarTime,
} from '../../../utils/volumeProfileCalc';

type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0];

export type FrvpHitPart = 'point0' | 'point1' | 'body';

export interface FrvpHitResult {
  drawingId: string;
  part: FrvpHitPart;
}

export interface VolumeProfilePrimitiveState {
  vrvpEnabled: boolean;
  vrvpData: VolumeProfileData | null;
  drawings: DrawingObject[];
  previewDrawing: DrawingObject | null;
  selectedId: string | null;
  hoveredId: string | null;
  bars: OHLCVBar[];
  isRedUp: boolean;
  theme: ThemeType;
}

interface ResolvedBinRect {
  yTop: number;
  height: number;
  upRatio: number;
  downRatio: number;
  inValueArea: boolean;
}

interface ResolvedVrvp {
  bins: ResolvedBinRect[];
  pocY: number | null;
  vahY: number | null;
  valY: number | null;
  pocPrice: number;
  vahPrice: number;
  valPrice: number;
}

interface ResolvedFrvp {
  drawing: DrawingObject;
  x0: number;
  x1: number;
  leftX: number;
  rightX: number;
  topY: number;
  bottomY: number;
  bins: ResolvedBinRect[];
  pocY: number | null;
  vahY: number | null;
  valY: number | null;
  pocPrice: number;
  isPreview: boolean;
  isSelected: boolean;
  isHovered: boolean;
}

interface FrvpCacheEntry {
  key: string;
  data: VolumeProfileData;
}

const POC_COLOR = '#F97316';
const HANDLE_HIT_RADIUS = 10;
const BORDER_HIT_DISTANCE = 7;

function formatCompactPrice(price: number): string {
  if (!Number.isFinite(price)) return '—';
  if (Math.abs(price) >= 1000) return price.toFixed(1);
  if (Math.abs(price) >= 10) return price.toFixed(2);
  return price.toFixed(3);
}

class VolumeProfilePaneRenderer implements IPrimitivePaneRenderer {
  private readonly _vrvp: ResolvedVrvp | null;
  private readonly _frvps: ResolvedFrvp[];
  private readonly _isRedUp: boolean;
  private readonly _theme: ThemeType;

  constructor(
    vrvp: ResolvedVrvp | null,
    frvps: ResolvedFrvp[],
    isRedUp: boolean,
    theme: ThemeType
  ) {
    this._vrvp = vrvp;
    this._frvps = frvps;
    this._isRedUp = isRedUp;
    this._theme = theme;
  }

  public draw(target: DrawTarget): void {
    if (!this._vrvp && this._frvps.length === 0) return;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();
      const isDark = this._theme === 'dark';
      const upColor = this._isRedUp ? '#EF4444' : '#10B981';
      const downColor = this._isRedUp ? '#10B981' : '#EF4444';
      const vaLineColor = isDark ? 'rgba(148, 163, 184, 0.50)' : 'rgba(71, 85, 105, 0.50)';
      const vaTagBg = isDark ? 'rgba(15, 23, 42, 0.85)' : 'rgba(241, 245, 249, 0.92)';
      const vaTagText = isDark ? '#CBD5E1' : '#334155';

      // ======================================================
      // 1. 繪製 VRVP（可視範圍成交量分佈圖，貼齊主圖右側）
      // ======================================================
      if (this._vrvp && this._vrvp.bins.length > 0) {
        const vrvp = this._vrvp;
        const maxBarWidth = Math.max(68, Math.min(185, mediaSize.width * 0.22));
        const rightEdge = mediaSize.width - 2;

        // 70% 價值區間微淡背景帶
        if (vrvp.vahY !== null && vrvp.valY !== null) {
          const bandTop = Math.min(vrvp.vahY, vrvp.valY);
          const bandHeight = Math.abs(vrvp.valY - vrvp.vahY);
          ctx.save();
          ctx.fillStyle = isDark ? 'rgba(56, 189, 248, 0.045)' : 'rgba(14, 165, 233, 0.05)';
          ctx.fillRect(rightEdge - maxBarWidth, bandTop, maxBarWidth, bandHeight);
          ctx.restore();
        }

        // 水平雙色量能柱（靠右向左延展）
        for (const bin of vrvp.bins) {
          const totalW = (bin.upRatio + bin.downRatio) * maxBarWidth;
          if (totalW < 0.8) continue;

          const upW = bin.upRatio * maxBarWidth;
          const downW = bin.downRatio * maxBarWidth;
          const alpha = bin.inValueArea ? (isDark ? 0.44 : 0.48) : isDark ? 0.17 : 0.2;

          ctx.save();
          ctx.globalAlpha = alpha;
          if (downW > 0.3) {
            ctx.fillStyle = downColor;
            ctx.fillRect(rightEdge - downW, bin.yTop, downW, bin.height);
          }
          if (upW > 0.3) {
            ctx.fillStyle = upColor;
            ctx.fillRect(rightEdge - downW - upW, bin.yTop, upW, bin.height);
          }
          ctx.restore();
        }

        // VAH / VAL 細虛線與小標籤
        ctx.font = '600 10px "JetBrains Mono", ui-monospace, monospace';
        ctx.textBaseline = 'middle';

        const drawVaLine = (y: number | null, label: string) => {
          if (y === null || y < 0 || y > mediaSize.height) return;
          const yCrisp = Math.floor(y) + 0.5;
          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = vaLineColor;
          ctx.lineWidth = 1;
          ctx.moveTo(rightEdge - maxBarWidth, yCrisp);
          ctx.lineTo(rightEdge, yCrisp);
          ctx.stroke();

          const tagW = ctx.measureText(label).width + 8;
          const tagX = rightEdge - tagW - 2;
          const tagY = yCrisp - 8;
          ctx.fillStyle = vaTagBg;
          ctx.beginPath();
          ctx.roundRect(tagX, tagY, tagW, 15, 3);
          ctx.fill();
          ctx.fillStyle = vaTagText;
          ctx.textAlign = 'left';
          ctx.fillText(label, tagX + 4, yCrisp);
          ctx.restore();
        };

        drawVaLine(vrvp.vahY, 'VAH');
        drawVaLine(vrvp.valY, 'VAL');

        // 橘色虛線 POC 與價格膠囊標籤
        if (vrvp.pocY !== null && vrvp.pocY >= -10 && vrvp.pocY <= mediaSize.height + 10) {
          const yCrisp = Math.floor(vrvp.pocY) + 0.5;
          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([6, 4]);
          ctx.strokeStyle = POC_COLOR;
          ctx.lineWidth = 1.6;
          ctx.moveTo(0, yCrisp);
          ctx.lineTo(rightEdge, yCrisp);
          ctx.stroke();

          const pocText = `POC ${formatCompactPrice(vrvp.pocPrice)}`;
          ctx.font = '700 10.5px "JetBrains Mono", ui-monospace, monospace';
          const textW = ctx.measureText(pocText).width;
          const pillW = textW + 10;
          const pillH = 18;
          const pillX = rightEdge - pillW - 2;
          const pillY = Math.max(4, Math.min(mediaSize.height - pillH - 4, yCrisp - pillH / 2));

          ctx.fillStyle = POC_COLOR;
          ctx.beginPath();
          ctx.roundRect(pillX, pillY, pillW, pillH, 4);
          ctx.fill();

          ctx.fillStyle = '#FFFFFF';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(pocText, pillX + 5, pillY + pillH / 2 + 0.5);
          ctx.restore();
        }
      }

      // ======================================================
      // 2. 繪製所有 FRVP（固定範圍成交量分佈圖）
      // ======================================================
      for (const frvp of this._frvps) {
        const rangeW = Math.max(4, frvp.rightX - frvp.leftX);
        const boxHeight = Math.max(12, frvp.bottomY - frvp.topY);
        const accent = frvp.drawing.color || '#F59E0B';

        // 區間淡底色與外框
        ctx.save();
        ctx.fillStyle = accent;
        ctx.globalAlpha = frvp.isSelected ? 0.09 : frvp.isPreview ? 0.07 : 0.045;
        ctx.fillRect(frvp.leftX, frvp.topY, rangeW, boxHeight);

        ctx.globalAlpha = frvp.isSelected ? 0.95 : frvp.isHovered ? 0.82 : 0.6;
        ctx.strokeStyle = accent;
        ctx.lineWidth = frvp.isSelected ? 1.8 : 1.1;
        ctx.setLineDash(frvp.isSelected ? [] : [4, 3]);
        ctx.strokeRect(
          Math.floor(frvp.leftX) + 0.5,
          Math.floor(frvp.topY) + 0.5,
          Math.max(1, Math.round(rangeW)),
          Math.max(1, Math.round(boxHeight))
        );
        ctx.restore();

        // 區間內水平雙色量能柱（自左邊界向右展開，最多佔區間寬度 68%）
        const maxProfileW = Math.max(18, Math.min(rangeW * 0.68, 220));
        for (const bin of frvp.bins) {
          const upW = bin.upRatio * maxProfileW;
          const downW = bin.downRatio * maxProfileW;
          if (upW + downW < 0.8) continue;

          const alpha = bin.inValueArea ? (isDark ? 0.5 : 0.52) : isDark ? 0.2 : 0.22;
          ctx.save();
          ctx.globalAlpha = alpha;
          if (upW > 0.3) {
            ctx.fillStyle = upColor;
            ctx.fillRect(frvp.leftX + 1, bin.yTop, upW, bin.height);
          }
          if (downW > 0.3) {
            ctx.fillStyle = downColor;
            ctx.fillRect(frvp.leftX + 1 + upW, bin.yTop, downW, bin.height);
          }
          ctx.restore();
        }

        // VAH / VAL 細參考線
        const drawFrvpVaLine = (y: number | null) => {
          if (y === null) return;
          const yCrisp = Math.floor(y) + 0.5;
          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([2, 3]);
          ctx.strokeStyle = vaLineColor;
          ctx.lineWidth = 1;
          ctx.moveTo(frvp.leftX, yCrisp);
          ctx.lineTo(frvp.rightX, yCrisp);
          ctx.stroke();
          ctx.restore();
        };
        drawFrvpVaLine(frvp.vahY);
        drawFrvpVaLine(frvp.valY);

        // 波段獨立 POC 橘色虛線
        if (frvp.pocY !== null) {
          const yCrisp = Math.floor(frvp.pocY) + 0.5;
          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([5, 3]);
          ctx.strokeStyle = POC_COLOR;
          ctx.lineWidth = frvp.isSelected ? 2 : 1.5;
          ctx.moveTo(frvp.leftX, yCrisp);
          ctx.lineTo(frvp.rightX, yCrisp);
          ctx.stroke();
          ctx.restore();
        }

        // 區間頂部標籤（顯示 FRVP 與 POC 價位）
        const headerText =
          frvp.pocPrice > 0
            ? `FRVP · POC ${formatCompactPrice(frvp.pocPrice)}`
            : 'FRVP 固定區間';
        ctx.save();
        ctx.font = '600 10.5px "JetBrains Mono", ui-monospace, monospace';
        const headerW = ctx.measureText(headerText).width + 12;
        const headerH = 18;
        const headerX = Math.max(4, Math.min(mediaSize.width - headerW - 4, frvp.leftX + 4));
        const headerY = Math.max(4, frvp.topY - headerH - 4);

        ctx.fillStyle = frvp.isSelected
          ? accent
          : isDark
            ? 'rgba(15, 23, 42, 0.88)'
            : 'rgba(255, 255, 255, 0.94)';
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(headerX, headerY, headerW, headerH, 4);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = frvp.isSelected ? '#0B1120' : isDark ? '#F8FAFC' : '#0F172A';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(headerText, headerX + 6, headerY + headerH / 2 + 0.5);
        ctx.restore();

        // 選中、懸停或預覽時在左右邊界中點顯示拖曳調整把手
        if (frvp.isSelected || frvp.isHovered || frvp.isPreview) {
          const midY = (frvp.topY + frvp.bottomY) * 0.5;
          const handleBorder = isDark ? '#0B1120' : '#FFFFFF';
          const radius = frvp.isSelected ? 5.5 : 4;
          for (const hx of [frvp.x0, frvp.x1]) {
            ctx.beginPath();
            ctx.arc(hx, midY, radius, 0, Math.PI * 2);
            ctx.fillStyle = frvp.isSelected ? '#FFFFFF' : accent;
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = frvp.isSelected ? accent : handleBorder;
            ctx.stroke();
          }
        }
      }

      ctx.restore();
    });
  }
}

class VolumeProfilePaneView implements IPrimitivePaneView {
  private readonly _primitive: VolumeProfilePrimitive;
  private _vrvp: ResolvedVrvp | null = null;
  private _frvps: ResolvedFrvp[] = [];

  constructor(primitive: VolumeProfilePrimitive) {
    this._primitive = primitive;
  }

  public update(): void {
    this._vrvp = this._primitive.resolveVrvp();
    this._frvps = this._primitive.resolveFrvps();
  }

  public zOrder(): PrimitivePaneViewZOrder {
    return 'bottom';
  }

  public renderer(): IPrimitivePaneRenderer {
    return new VolumeProfilePaneRenderer(
      this._vrvp,
      this._frvps,
      this._primitive.getIsRedUp(),
      this._primitive.getTheme()
    );
  }
}

/**
 * TradingView Lightweight Charts v5 雙模式成交量分佈圖外掛（ISeriesPrimitive）
 * - VRVP：可視範圍成交量分佈圖（靠主圖右側繪製雙色柱狀、橘色虛線 POC 與 70% 價值區間）
 * - FRVP：固定範圍成交量分佈圖（依畫線物件起訖時間繪製獨立波段分佈、外框與 POC，支援選取拖曳與刪除）
 */
export class VolumeProfilePrimitive implements ISeriesPrimitive<Time> {
  private _chart: IChartApiBase<Time> | null = null;
  private _series: ISeriesApi<SeriesType, Time> | null = null;
  private _requestUpdate: (() => void) | null = null;
  private readonly _paneView: VolumeProfilePaneView;
  private readonly _frvpCache = new Map<string, FrvpCacheEntry>();

  private _state: VolumeProfilePrimitiveState = {
    vrvpEnabled: true,
    vrvpData: null,
    drawings: [],
    previewDrawing: null,
    selectedId: null,
    hoveredId: null,
    bars: [],
    isRedUp: true,
    theme: 'dark',
  };

  constructor() {
    this._paneView = new VolumeProfilePaneView(this);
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
    this._frvpCache.clear();
  }

  public updateAllViews(): void {
    this._paneView.update();
  }

  public paneViews(): readonly IPrimitivePaneView[] {
    return [this._paneView];
  }

  public getIsRedUp(): boolean {
    return this._state.isRedUp;
  }

  public getTheme(): ThemeType {
    return this._state.theme;
  }

  public setState(next: Partial<VolumeProfilePrimitiveState>): void {
    const barsChanged = next.bars !== undefined && next.bars !== this._state.bars;
    this._state = { ...this._state, ...next };
    if (barsChanged) {
      this._frvpCache.clear();
    }
    this._paneView.update();
    this._requestUpdate?.();
  }

  private _resolveTimeX(timeStr: string): number | null {
    if (!this._chart || this._state.bars.length === 0) return null;
    const timeScale = this._chart.timeScale();
    const aligned = findNearestBarTime(this._state.bars, timeStr);
    if (!aligned) return null;

    let x = timeScale.timeToCoordinate(aligned as Time);
    if (x === null) {
      const idx = findNearestBarIndex(this._state.bars, timeStr);
      if (idx >= 0) {
        x = timeScale.logicalToCoordinate(idx as Logical);
      }
    }
    return x !== null && Number.isFinite(x) ? x : null;
  }

  private _resolveBins(data: VolumeProfileData): ResolvedBinRect[] {
    if (!this._series || data.max_volume <= 0 || data.bins.length === 0) return [];
    const result: ResolvedBinRect[] = [];

    for (const bin of data.bins) {
      const yHigh = this._series.priceToCoordinate(bin.price_high);
      const yLow = this._series.priceToCoordinate(bin.price_low);
      if (yHigh === null || yLow === null || !Number.isFinite(yHigh) || !Number.isFinite(yLow)) {
        continue;
      }
      const top = Math.min(yHigh, yLow);
      const rawH = Math.abs(yLow - yHigh);
      const height = Math.max(1.5, rawH - 1);

      result.push({
        yTop: top + 0.5,
        height,
        upRatio: bin.up_volume / data.max_volume,
        downRatio: bin.down_volume / data.max_volume,
        inValueArea: bin.price_mid >= data.val_price && bin.price_mid <= data.vah_price,
      });
    }

    return result;
  }

  public resolveVrvp(): ResolvedVrvp | null {
    if (!this._series || !this._state.vrvpEnabled || !this._state.vrvpData) return null;
    const data = this._state.vrvpData;
    if (data.bins.length === 0 || data.max_volume <= 0) return null;

    const bins = this._resolveBins(data);
    if (bins.length === 0) return null;

    return {
      bins,
      pocY: this._series.priceToCoordinate(data.poc_price),
      vahY: this._series.priceToCoordinate(data.vah_price),
      valY: this._series.priceToCoordinate(data.val_price),
      pocPrice: data.poc_price,
      vahPrice: data.vah_price,
      valPrice: data.val_price,
    };
  }

  private _getCachedFrvpData(drawing: DrawingObject): VolumeProfileData {
    const t0 = drawing.points[0]?.time ?? '';
    const t1 = drawing.points[1]?.time ?? '';
    const numBins = drawing.num_bins ?? 48;
    const barsLen = this._state.bars.length;
    const firstBar = barsLen > 0 ? this._state.bars[0].time : '';
    const lastBar = barsLen > 0 ? this._state.bars[barsLen - 1].time : '';
    const cacheKey = `${t0}|${t1}|${numBins}|${barsLen}|${firstBar}|${lastBar}`;

    const cached = this._frvpCache.get(drawing.id);
    if (cached && cached.key === cacheKey) {
      return cached.data;
    }

    const computed = calculateVolumeProfileByDates(this._state.bars, t0, t1, numBins);
    this._frvpCache.set(drawing.id, { key: cacheKey, data: computed });
    return computed;
  }

  private _resolveOneFrvp(drawing: DrawingObject, isPreview: boolean): ResolvedFrvp | null {
    if (!this._series || drawing.type !== 'frvp' || drawing.points.length < 2) return null;
    if (this._state.bars.length === 0) return null;

    const x0 = this._resolveTimeX(drawing.points[0].time);
    const x1 = this._resolveTimeX(drawing.points[1].time);
    if (x0 === null || x1 === null) return null;

    const data = this._getCachedFrvpData(drawing);
    const leftX = Math.min(x0, x1);
    const rightX = Math.max(x0, x1);

    let topY: number;
    let bottomY: number;
    let bins: ResolvedBinRect[] = [];

    if (data.bins.length > 0 && data.max_volume > 0) {
      bins = this._resolveBins(data);
      const minPrice = data.bins[0].price_low;
      const maxPrice = data.bins[data.bins.length - 1].price_high;
      const yMax = this._series.priceToCoordinate(maxPrice);
      const yMin = this._series.priceToCoordinate(minPrice);
      if (yMax === null || yMin === null) return null;
      topY = Math.min(yMax, yMin);
      bottomY = Math.max(yMax, yMin);
    } else {
      const y0 = this._series.priceToCoordinate(drawing.points[0].price);
      const y1 = this._series.priceToCoordinate(drawing.points[1].price);
      if (y0 === null || y1 === null) return null;
      topY = Math.min(y0, y1);
      bottomY = Math.max(y0, y1);
    }

    return {
      drawing,
      x0,
      x1,
      leftX,
      rightX,
      topY,
      bottomY,
      bins,
      pocY: data.poc_price > 0 ? this._series.priceToCoordinate(data.poc_price) : null,
      vahY: data.vah_price > 0 ? this._series.priceToCoordinate(data.vah_price) : null,
      valY: data.val_price > 0 ? this._series.priceToCoordinate(data.val_price) : null,
      pocPrice: data.poc_price,
      isPreview,
      isSelected: !isPreview && drawing.id === this._state.selectedId,
      isHovered: !isPreview && drawing.id === this._state.hoveredId,
    };
  }

  public resolveFrvps(): ResolvedFrvp[] {
    const list: ResolvedFrvp[] = [];
    for (const drawing of this._state.drawings) {
      const resolved = this._resolveOneFrvp(drawing, false);
      if (resolved) list.push(resolved);
    }
    if (this._state.previewDrawing && this._state.previewDrawing.type === 'frvp') {
      const preview = this._resolveOneFrvp(this._state.previewDrawing, true);
      if (preview) list.push(preview);
    }
    return list;
  }

  /**
   * 細粒度命中測試（針對 FRVP 固定區間物件）：
   * 優先檢測左右端點拖曳把手，再檢測頂部標籤、外框四邊與 POC 線
   */
  public hitTestDetail(x: number, y: number): FrvpHitResult | null {
    const items = this.resolveFrvps().filter((it) => !it.isPreview);
    if (items.length === 0) return null;

    const ordered = [...items].sort((a, b) => Number(b.isSelected) - Number(a.isSelected));

    // 1. 左右端點拖曳把手
    for (const item of ordered) {
      const midY = (item.topY + item.bottomY) * 0.5;
      if (Math.hypot(x - item.x0, y - midY) <= HANDLE_HIT_RADIUS) {
        return { drawingId: item.drawing.id, part: 'point0' };
      }
      if (Math.hypot(x - item.x1, y - midY) <= HANDLE_HIT_RADIUS) {
        return { drawingId: item.drawing.id, part: 'point1' };
      }
    }

    // 2. 頂部標題標籤、邊框四邊與 POC 線
    for (const item of ordered) {
      // 頂部標籤區
      const headerY = Math.max(4, item.topY - 22);
      if (
        x >= item.leftX - 2 &&
        x <= Math.max(item.rightX, item.leftX + 140) &&
        y >= headerY - 2 &&
        y <= headerY + 22
      ) {
        return { drawingId: item.drawing.id, part: 'body' };
      }

      // 左右邊框
      if (y >= item.topY - 4 && y <= item.bottomY + 4) {
        if (
          Math.abs(x - item.leftX) <= BORDER_HIT_DISTANCE ||
          Math.abs(x - item.rightX) <= BORDER_HIT_DISTANCE
        ) {
          return { drawingId: item.drawing.id, part: 'body' };
        }
      }

      // 上下邊框與 POC 線
      if (x >= item.leftX - 4 && x <= item.rightX + 4) {
        if (
          Math.abs(y - item.topY) <= BORDER_HIT_DISTANCE ||
          Math.abs(y - item.bottomY) <= BORDER_HIT_DISTANCE ||
          (item.pocY !== null && Math.abs(y - item.pocY) <= BORDER_HIT_DISTANCE)
        ) {
          return { drawingId: item.drawing.id, part: 'body' };
        }
      }
    }

    return null;
  }

  public hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const hit = this.hitTestDetail(x, y);
    if (!hit) return null;
    return {
      externalId: `frvp:${hit.drawingId}:${hit.part}`,
      cursorStyle: hit.part === 'body' ? 'pointer' : 'ew-resize',
      zOrder: 'bottom',
    };
  }
}
