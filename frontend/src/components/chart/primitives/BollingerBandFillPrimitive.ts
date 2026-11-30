import type {
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  Logical,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import type { ThemeType } from '../../../types/market';

type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0];

export interface BollingerFillPoint {
  index: number;
  upper: number;
  lower: number;
}

interface ScreenFillPoint {
  x: number;
  yUpper: number;
  yLower: number;
}

class BollingerFillRenderer implements IPrimitivePaneRenderer {
  private readonly _points: ScreenFillPoint[];
  private readonly _theme: ThemeType;

  constructor(points: ScreenFillPoint[], theme: ThemeType) {
    this._points = points;
    this._theme = theme;
  }

  public draw(target: DrawTarget): void {
    if (this._points.length < 2) return;

    target.useMediaCoordinateSpace(({ context: ctx }) => {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(this._points[0].x, this._points[0].yUpper);
      for (let i = 1; i < this._points.length; i++) {
        ctx.lineTo(this._points[i].x, this._points[i].yUpper);
      }
      for (let i = this._points.length - 1; i >= 0; i--) {
        ctx.lineTo(this._points[i].x, this._points[i].yLower);
      }
      ctx.closePath();

      ctx.fillStyle =
        this._theme === 'dark' ? 'rgba(59, 130, 246, 0.08)' : 'rgba(59, 130, 246, 0.09)';
      ctx.fill();
      ctx.restore();
    });
  }
}

class BollingerFillPaneView implements IPrimitivePaneView {
  private readonly _primitive: BollingerBandFillPrimitive;
  private _points: ScreenFillPoint[] = [];

  constructor(primitive: BollingerBandFillPrimitive) {
    this._primitive = primitive;
  }

  public update(): void {
    this._points = this._primitive.resolveScreenPoints();
  }

  public zOrder(): PrimitivePaneViewZOrder {
    return 'bottom';
  }

  public renderer(): IPrimitivePaneRenderer {
    return new BollingerFillRenderer(this._points, this._primitive.getTheme());
  }
}

/**
 * TradingView Lightweight Charts v5 布林帶通道柔和填色外掛（ISeriesPrimitive）
 * 繪製於 K 棒與線條底層，隨縮放與主題即時更新，無資料時自動清空。
 */
export class BollingerBandFillPrimitive implements ISeriesPrimitive<Time> {
  private _chart: IChartApiBase<Time> | null = null;
  private _series: ISeriesApi<SeriesType, Time> | null = null;
  private _requestUpdate: (() => void) | null = null;
  private readonly _paneView: BollingerFillPaneView;

  private _points: BollingerFillPoint[] = [];
  private _theme: ThemeType = 'dark';

  constructor() {
    this._paneView = new BollingerFillPaneView(this);
  }

  public attached(param: SeriesAttachedParameter<Time>): void {
    this._chart = param.chart;
    this._series = param.series;
    this._requestUpdate = param.requestUpdate;
  }

  public detached(): void {
    this._chart = null;
    this._series = null;
    this._requestUpdate = null;
  }

  public paneViews(): readonly IPrimitivePaneView[] {
    return [this._paneView];
  }

  public updateAllViews(): void {
    this._paneView.update();
  }

  public setData(points: BollingerFillPoint[], theme?: ThemeType): void {
    this._points = points;
    if (theme) {
      this._theme = theme;
    }
    this._requestUpdate?.();
  }

  public setTheme(theme: ThemeType): void {
    if (this._theme === theme) return;
    this._theme = theme;
    this._requestUpdate?.();
  }

  public getTheme(): ThemeType {
    return this._theme;
  }

  public resolveScreenPoints(): ScreenFillPoint[] {
    if (!this._chart || !this._series || this._points.length < 2) return [];

    const timeScale = this._chart.timeScale();
    const visibleRange = timeScale.getVisibleLogicalRange();
    const minIdx = visibleRange ? Math.floor(visibleRange.from) - 2 : -Infinity;
    const maxIdx = visibleRange ? Math.ceil(visibleRange.to) + 2 : Infinity;

    const resolved: ScreenFillPoint[] = [];
    for (const pt of this._points) {
      if (pt.index < minIdx || pt.index > maxIdx) continue;
      const x = timeScale.logicalToCoordinate(pt.index as Logical);
      const yUpper = this._series.priceToCoordinate(pt.upper);
      const yLower = this._series.priceToCoordinate(pt.lower);
      if (
        x === null ||
        yUpper === null ||
        yLower === null ||
        !Number.isFinite(x) ||
        !Number.isFinite(yUpper) ||
        !Number.isFinite(yLower)
      ) {
        continue;
      }
      resolved.push({ x, yUpper, yLower });
    }
    return resolved;
  }
}
