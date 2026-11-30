import type {
  IndicatorComputeResponse,
  IndicatorLinePoint,
  IndicatorMarker,
  IndicatorMetadata,
  IndicatorRequestItem,
  IndicatorResult,
  OHLCVBar,
  TimeframeType,
} from '../types/market';

export const BUILTIN_AND_CUSTOM_INDICATORS: IndicatorMetadata[] = [
  {
    id: 'sma',
    name: 'SMA 簡單移動平均線',
    description: '於主圖疊加四條簡單移動平均線，掌握短中長期與年線趨勢',
    category: 'builtin',
    overlay: true,
    default_params: { p1: 5, p2: 20, p3: 60, p4: 200 },
  },
  {
    id: 'ema',
    name: 'EMA 指數移動平均線',
    description: '賦予近期價格較高權重，對趨勢轉折反應更靈敏',
    category: 'builtin',
    overlay: true,
    default_params: { p1: 12, p2: 26 },
  },
  {
    id: 'bollinger',
    name: 'Bollinger Bands 布林帶',
    description: '於主圖顯示中軌均線與上下標準差通道，辨識波動收斂與突破',
    category: 'builtin',
    overlay: true,
    default_params: { length: 20, std_dev: 2.0 },
  },
  {
    id: 'supertrend',
    name: 'Supertrend 超級趨勢',
    description: '結合 ATR 波動度判斷多空趨勢切換與進出訊號',
    category: 'builtin',
    overlay: true,
    default_params: { period: 10, multiplier: 3 },
  },
  {
    id: 'macd',
    name: 'MACD 指數平滑異同移動平均線',
    description: '副圖顯示 DIF、DEA 與柱狀體，掌握動能強弱變化',
    category: 'builtin',
    overlay: false,
    default_params: { fast: 12, slow: 26, signal: 9 },
  },
  {
    id: 'rsi',
    name: 'RSI 相對強弱指標',
    description: '副圖衡量買賣超力道，附 70 / 30 參考水平線',
    category: 'builtin',
    overlay: false,
    default_params: { period: 14 },
  },
  {
    id: 'kd',
    name: 'KD 隨機指標',
    description: '副圖呈現 K 值與 D 值交叉變化，附 80 / 20 超買超賣線',
    category: 'builtin',
    overlay: false,
    default_params: { period: 9, k_smooth: 3, d_smooth: 3 },
  },
  {
    id: 'ema_cross_signal',
    name: '雙均線黃金／死亡交叉訊號',
    description: '示範由 TradingView Pine Script 邏輯轉譯：EMA 快慢線與買賣箭頭訊號',
    category: 'custom',
    overlay: true,
    default_params: { fast_period: 9, slow_period: 21 },
  },
  {
    id: 'triple_supertrend',
    name: '三線紅綠燈 Supertrend',
    description: 'Pine Script v6 轉譯：三組乘數 Supertrend 紅綠燈共振，三線翻綠偏多／翻紅偏空',
    category: 'custom',
    overlay: true,
    default_params: {
      atrPeriod1: 10,
      factor1: 1.0,
      atrPeriod2: 10,
      factor2: 2.0,
      atrPeriod3: 10,
      factor3: 3.0,
    },
  },
];

function calcSma(values: number[], period: number): Array<number | null> {
  const p = Math.max(1, Math.round(period));
  const out: Array<number | null> = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= p) sum -= values[i - p];
    if (i >= p - 1) out[i] = Number((sum / p).toFixed(4));
  }
  return out;
}

function calcEma(values: number[], period: number): Array<number | null> {
  const p = Math.max(1, Math.round(period));
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length === 0) return out;
  const k = 2 / (p + 1);
  let ema = values[0];
  for (let i = 0; i < values.length; i++) {
    ema = i === 0 ? values[i] : values[i] * k + ema * (1 - k);
    if (i >= p - 1) out[i] = Number(ema.toFixed(4));
  }
  return out;
}

function toLinePoints(bars: OHLCVBar[], vals: Array<number | null>): IndicatorLinePoint[] {
  return bars.map((b, i) => ({ time: b.time, value: vals[i] ?? null }));
}

function computeSmaIndicator(bars: OHLCVBar[], params: Record<string, number>): IndicatorResult {
  const closes = bars.map((b) => b.close);
  const p1 = Math.max(1, Math.round(params.p1 ?? 5));
  const p2 = Math.max(1, Math.round(params.p2 ?? 20));
  const p3 = Math.max(1, Math.round(params.p3 ?? 60));
  const p4 = Math.max(1, Math.round(params.p4 ?? 200));
  return {
    id: 'sma',
    name: 'SMA 移動平均線',
    overlay: true,
    series: [
      { key: 'sma_1', label: `MA${p1}`, series_type: 'line', color: '#F59E0B', line_width: 2, line_style: 'solid', data: toLinePoints(bars, calcSma(closes, p1)) },
      { key: 'sma_2', label: `MA${p2}`, series_type: 'line', color: '#38BDF8', line_width: 2, line_style: 'solid', data: toLinePoints(bars, calcSma(closes, p2)) },
      { key: 'sma_3', label: `MA${p3}`, series_type: 'line', color: '#A855F7', line_width: 2, line_style: 'solid', data: toLinePoints(bars, calcSma(closes, p3)) },
      { key: 'sma_4', label: `MA${p4}`, series_type: 'line', color: '#EC4899', line_width: 2, line_style: 'solid', data: toLinePoints(bars, calcSma(closes, p4)) },
    ],
    markers: [],
    reference_lines: [],
  };
}

function computeEmaIndicator(bars: OHLCVBar[], params: Record<string, number>): IndicatorResult {
  const closes = bars.map((b) => b.close);
  const p1 = Math.max(1, Math.round(params.p1 ?? 12));
  const p2 = Math.max(1, Math.round(params.p2 ?? 26));
  return {
    id: 'ema',
    name: 'EMA 指數移動平均線',
    overlay: true,
    series: [
      { key: `ema${p1}`, label: `EMA${p1}`, series_type: 'line', color: '#22D3EE', line_width: 2, line_style: 'solid', data: toLinePoints(bars, calcEma(closes, p1)) },
      { key: `ema${p2}`, label: `EMA${p2}`, series_type: 'line', color: '#FB923C', line_width: 2, line_style: 'solid', data: toLinePoints(bars, calcEma(closes, p2)) },
    ],
    markers: [],
    reference_lines: [],
  };
}

/** 計算布林帶（Bollinger Bands）：中軌為 SMA，上下軌使用母體標準差（÷ N，與 TradingView ta.stdev 一致） */
function computeBollingerIndicator(
  bars: OHLCVBar[],
  params: Record<string, number>
): IndicatorResult {
  const length = Math.max(2, Math.round(params.length ?? 20));
  const stdDev = Number(params.std_dev) > 0 ? Number(params.std_dev) : 2.0;
  const n = bars.length;

  const upperArr: Array<number | null> = new Array(n).fill(null);
  const basisArr: Array<number | null> = new Array(n).fill(null);
  const lowerArr: Array<number | null> = new Array(n).fill(null);

  for (let i = length - 1; i < n; i++) {
    let sum = 0;
    for (let j = i - length + 1; j <= i; j++) {
      sum += bars[j].close;
    }
    const basis = sum / length;

    let sqSum = 0;
    for (let j = i - length + 1; j <= i; j++) {
      const diff = bars[j].close - basis;
      sqSum += diff * diff;
    }
    const sigma = Math.sqrt(sqSum / length);

    basisArr[i] = Number(basis.toFixed(4));
    upperArr[i] = Number((basis + stdDev * sigma).toFixed(4));
    lowerArr[i] = Number((basis - stdDev * sigma).toFixed(4));
  }

  return {
    id: 'bollinger',
    name: `布林帶(${length}, ${stdDev})`,
    overlay: true,
    series: [
      { key: 'bb_upper', label: 'BB上軌', series_type: 'line', color: '#3B82F6', line_width: 1, line_style: 'solid', data: toLinePoints(bars, upperArr) },
      { key: 'bb_basis', label: `BB中(${length})`, series_type: 'line', color: '#F97316', line_width: 1, line_style: 'dashed', data: toLinePoints(bars, basisArr) },
      { key: 'bb_lower', label: 'BB下軌', series_type: 'line', color: '#3B82F6', line_width: 1, line_style: 'solid', data: toLinePoints(bars, lowerArr) },
    ],
    markers: [],
    reference_lines: [],
  };
}

function computeSupertrendIndicator(bars: OHLCVBar[], params: Record<string, number>): IndicatorResult {
  const period = Math.max(1, Math.round(params.period ?? 10));
  const mult = Number(params.multiplier ?? 3) || 3;
  const n = bars.length;

  const tr = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    if (i === 0) {
      tr[i] = bars[i].high - bars[i].low;
    } else {
      tr[i] = Math.max(
        bars[i].high - bars[i].low,
        Math.abs(bars[i].high - bars[i - 1].close),
        Math.abs(bars[i].low - bars[i - 1].close)
      );
    }
  }

  const atr = new Array<number>(n).fill(0);
  let rma = 0;
  for (let i = 0; i < n; i++) {
    rma = i < period ? (rma * i + tr[i]) / (i + 1) : (rma * (period - 1) + tr[i]) / period;
    atr[i] = rma;
  }

  const finalUpper = new Array<number>(n).fill(0);
  const finalLower = new Array<number>(n).fill(0);
  const dir = new Array<number>(n).fill(1);
  const upPoints: IndicatorLinePoint[] = [];
  const downPoints: IndicatorLinePoint[] = [];
  const markers: IndicatorMarker[] = [];

  for (let i = 0; i < n; i++) {
    const hl2 = (bars[i].high + bars[i].low) / 2;
    const basicUpper = hl2 + mult * atr[i];
    const basicLower = hl2 - mult * atr[i];

    if (i === 0) {
      finalUpper[i] = basicUpper;
      finalLower[i] = basicLower;
      dir[i] = 1;
    } else {
      finalUpper[i] =
        basicUpper < finalUpper[i - 1] || bars[i - 1].close > finalUpper[i - 1]
          ? basicUpper
          : finalUpper[i - 1];
      finalLower[i] =
        basicLower > finalLower[i - 1] || bars[i - 1].close < finalLower[i - 1]
          ? basicLower
          : finalLower[i - 1];

      if (dir[i - 1] === 1) {
        dir[i] = bars[i].close < finalLower[i] ? -1 : 1;
      } else {
        dir[i] = bars[i].close > finalUpper[i] ? 1 : -1;
      }
    }

    if (i < period) {
      upPoints.push({ time: bars[i].time, value: null });
      downPoints.push({ time: bars[i].time, value: null });
      continue;
    }

    if (dir[i] === 1) {
      upPoints.push({ time: bars[i].time, value: Number(finalLower[i].toFixed(4)) });
      downPoints.push({ time: bars[i].time, value: null });
      if (i > period && dir[i - 1] === -1) {
        markers.push({ time: bars[i].time, position: 'belowBar', color: '#22C55E', shape: 'arrowUp', text: 'ST買' });
      }
    } else {
      upPoints.push({ time: bars[i].time, value: null });
      downPoints.push({ time: bars[i].time, value: Number(finalUpper[i].toFixed(4)) });
      if (i > period && dir[i - 1] === 1) {
        markers.push({ time: bars[i].time, position: 'aboveBar', color: '#EF4444', shape: 'arrowDown', text: 'ST賣' });
      }
    }
  }

  return {
    id: 'supertrend',
    name: 'Supertrend 超級趨勢',
    overlay: true,
    series: [
      { key: 'st_up', label: 'ST多', series_type: 'line', color: '#22C55E', line_width: 2, line_style: 'solid', data: upPoints },
      { key: 'st_down', label: 'ST空', series_type: 'line', color: '#EF4444', line_width: 2, line_style: 'solid', data: downPoints },
    ],
    markers,
    reference_lines: [],
  };
}

function computeMacdIndicator(bars: OHLCVBar[], params: Record<string, number>): IndicatorResult {
  const fast = Math.max(1, Math.round(params.fast ?? 12));
  const slow = Math.max(1, Math.round(params.slow ?? 26));
  const sig = Math.max(1, Math.round(params.signal ?? 9));
  const closes = bars.map((b) => b.close);

  const emaFast = calcEma(closes, fast);
  const emaSlow = calcEma(closes, slow);
  const difNums: number[] = [];
  const difOut: Array<number | null> = bars.map((_, i) => {
    const f = emaFast[i];
    const s = emaSlow[i];
    if (f === null || s === null) {
      difNums.push(0);
      return null;
    }
    const v = Number((f - s).toFixed(4));
    difNums.push(v);
    return v;
  });

  const deaRaw = calcEma(difNums, sig);
  const histData: IndicatorLinePoint[] = [];
  const difData: IndicatorLinePoint[] = [];
  const deaData: IndicatorLinePoint[] = [];

  for (let i = 0; i < bars.length; i++) {
    const d = difOut[i];
    const e = d !== null ? deaRaw[i] : null;
    const h = d !== null && e !== null ? Number((d - e).toFixed(4)) : null;
    difData.push({ time: bars[i].time, value: d });
    deaData.push({ time: bars[i].time, value: e });
    histData.push({
      time: bars[i].time,
      value: h,
      color: h === null ? undefined : h >= 0 ? 'rgba(34, 197, 94, 0.72)' : 'rgba(239, 68, 68, 0.72)',
    });
  }

  return {
    id: 'macd',
    name: 'MACD',
    overlay: false,
    pane_group: 'macd',
    series: [
      { key: 'hist', label: '柱狀體', series_type: 'histogram', color: '#22C55E', line_width: 2, line_style: 'solid', data: histData },
      { key: 'dif', label: 'DIF', series_type: 'line', color: '#38BDF8', line_width: 2, line_style: 'solid', data: difData },
      { key: 'dea', label: 'DEA', series_type: 'line', color: '#F59E0B', line_width: 2, line_style: 'solid', data: deaData },
    ],
    markers: [],
    reference_lines: [0],
  };
}

function computeRsiIndicator(bars: OHLCVBar[], params: Record<string, number>): IndicatorResult {
  const period = Math.max(2, Math.round(params.period ?? 14));
  const out: Array<number | null> = new Array(bars.length).fill(null);
  let avgGain = 0;
  let avgLoss = 0;

  for (let i = 1; i < bars.length; i++) {
    const diff = bars[i].close - bars[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    if (i <= period) {
      avgGain += gain / period;
      avgLoss += loss / period;
      if (i === period) {
        const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
        out[i] = Number((100 - 100 / (1 + rs)).toFixed(2));
      }
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
      out[i] = Number((100 - 100 / (1 + rs)).toFixed(2));
    }
  }

  return {
    id: 'rsi',
    name: `RSI(${period})`,
    overlay: false,
    pane_group: 'rsi',
    series: [
      { key: 'rsi', label: `RSI(${period})`, series_type: 'line', color: '#A855F7', line_width: 2, line_style: 'solid', data: toLinePoints(bars, out) },
    ],
    markers: [],
    reference_lines: [70, 30],
  };
}

function computeKdIndicator(bars: OHLCVBar[], params: Record<string, number>): IndicatorResult {
  const period = Math.max(2, Math.round(params.period ?? 9));
  const kSmooth = Math.max(1, Math.round(params.k_smooth ?? 3));
  const dSmooth = Math.max(1, Math.round(params.d_smooth ?? 3));

  const kOut: Array<number | null> = new Array(bars.length).fill(null);
  const dOut: Array<number | null> = new Array(bars.length).fill(null);
  let kVal = 50;
  let dVal = 50;

  for (let i = 0; i < bars.length; i++) {
    if (i < period - 1) continue;
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      if (bars[j].high > hi) hi = bars[j].high;
      if (bars[j].low < lo) lo = bars[j].low;
    }
    const rsv = hi > lo ? ((bars[i].close - lo) / (hi - lo)) * 100 : 50;
    kVal = ((kSmooth - 1) / kSmooth) * kVal + (1 / kSmooth) * rsv;
    dVal = ((dSmooth - 1) / dSmooth) * dVal + (1 / dSmooth) * kVal;
    kOut[i] = Number(kVal.toFixed(2));
    dOut[i] = Number(dVal.toFixed(2));
  }

  return {
    id: 'kd',
    name: 'KD 隨機指標',
    overlay: false,
    pane_group: 'kd',
    series: [
      { key: 'k', label: 'K', series_type: 'line', color: '#38BDF8', line_width: 2, line_style: 'solid', data: toLinePoints(bars, kOut) },
      { key: 'd', label: 'D', series_type: 'line', color: '#F59E0B', line_width: 2, line_style: 'dashed', data: toLinePoints(bars, dOut) },
    ],
    markers: [],
    reference_lines: [80, 20],
  };
}

function computeEmaCrossCustom(bars: OHLCVBar[], params: Record<string, number>): IndicatorResult {
  const fastP = Math.max(1, Math.round(params.fast_period ?? 9));
  const slowP = Math.max(1, Math.round(params.slow_period ?? 21));
  const closes = bars.map((b) => b.close);
  const fast = calcEma(closes, fastP);
  const slow = calcEma(closes, slowP);
  const markers: IndicatorMarker[] = [];

  for (let i = 1; i < bars.length; i++) {
    const pf = fast[i - 1];
    const ps = slow[i - 1];
    const cf = fast[i];
    const cs = slow[i];
    if (pf === null || ps === null || cf === null || cs === null) continue;
    if (pf <= ps && cf > cs) {
      markers.push({ time: bars[i].time, position: 'belowBar', color: '#22C55E', shape: 'arrowUp', text: '金叉' });
    } else if (pf >= ps && cf < cs) {
      markers.push({ time: bars[i].time, position: 'aboveBar', color: '#EF4444', shape: 'arrowDown', text: '死叉' });
    }
  }

  return {
    id: 'ema_cross_signal',
    name: '雙均線黃金／死亡交叉訊號',
    overlay: true,
    series: [
      { key: 'fast', label: `EMA${fastP}`, series_type: 'line', color: '#14B8A6', line_width: 2, line_style: 'solid', data: toLinePoints(bars, fast) },
      { key: 'slow', label: `EMA${slowP}`, series_type: 'line', color: '#F43F5E', line_width: 2, line_style: 'dashed', data: toLinePoints(bars, slow) },
    ],
    markers,
    reference_lines: [],
  };
}

/** 計算單條 Pine Script `ta.supertrend(factor, atrPeriod)`（dir = -1 多頭綠色、+1 空頭紅色） */
function calcSupertrendRaw(
  bars: OHLCVBar[],
  atrPeriod: number,
  factor: number
): { values: Array<number | null>; dirs: number[] } {
  const period = Math.max(1, Math.round(atrPeriod));
  const mult = Number(factor) > 0 ? Number(factor) : 1.0;
  const n = bars.length;

  const tr = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    tr[i] =
      i === 0
        ? bars[i].high - bars[i].low
        : Math.max(
            bars[i].high - bars[i].low,
            Math.abs(bars[i].high - bars[i - 1].close),
            Math.abs(bars[i].low - bars[i - 1].close)
          );
  }

  const atr = new Array<number>(n).fill(0);
  let rma = 0;
  for (let i = 0; i < n; i++) {
    rma = i < period ? (rma * i + tr[i]) / (i + 1) : (rma * (period - 1) + tr[i]) / period;
    atr[i] = rma;
  }

  const finalUpper = new Array<number>(n).fill(0);
  const finalLower = new Array<number>(n).fill(0);
  const dirs = new Array<number>(n).fill(-1);
  const values: Array<number | null> = new Array(n).fill(null);

  for (let i = 0; i < n; i++) {
    const hl2 = (bars[i].high + bars[i].low) / 2;
    const basicUpper = hl2 + mult * atr[i];
    const basicLower = hl2 - mult * atr[i];

    if (i === 0) {
      finalUpper[i] = basicUpper;
      finalLower[i] = basicLower;
      dirs[i] = -1;
    } else {
      finalUpper[i] =
        basicUpper < finalUpper[i - 1] || bars[i - 1].close > finalUpper[i - 1]
          ? basicUpper
          : finalUpper[i - 1];
      finalLower[i] =
        basicLower > finalLower[i - 1] || bars[i - 1].close < finalLower[i - 1]
          ? basicLower
          : finalLower[i - 1];

      if (dirs[i - 1] < 0) {
        dirs[i] = bars[i].close < finalLower[i] ? 1 : -1;
      } else {
        dirs[i] = bars[i].close > finalUpper[i] ? -1 : 1;
      }
    }

    if (i >= period) {
      values[i] = Number((dirs[i] < 0 ? finalLower[i] : finalUpper[i]).toFixed(4));
    }
  }

  return { values, dirs };
}

/** 轉譯 Pine Script v6：三線紅綠燈 Supertrend (整合版 v6) */
function computeTripleSupertrend(
  bars: OHLCVBar[],
  params: Record<string, number>
): IndicatorResult {
  const atrPeriod1 = Math.max(1, Math.round(params.atrPeriod1 ?? 10));
  const factor1 = Number(params.factor1 ?? 1.0) || 1.0;
  const atrPeriod2 = Math.max(1, Math.round(params.atrPeriod2 ?? 10));
  const factor2 = Number(params.factor2 ?? 2.0) || 2.0;
  const atrPeriod3 = Math.max(1, Math.round(params.atrPeriod3 ?? 10));
  const factor3 = Number(params.factor3 ?? 3.0) || 3.0;

  const r1 = calcSupertrendRaw(bars, atrPeriod1, factor1);
  const r2 = calcSupertrendRaw(bars, atrPeriod2, factor2);
  const r3 = calcSupertrendRaw(bars, atrPeriod3, factor3);

  // Lightweight Charts v5 的 walkLine() 畫 (i -> i+1) 線段時採用起點 items[i].color，
  // 而 TradingView Pine Script plot() 採用終點當日 color[i+1]。
  // 將第 i 點的 color 對齊為 dirs[i+1]（最後一點用 dirs[n-1]），即可與 TradingView 100% 一致且無錯色或斷口。
  const buildColoredLine = (raw: { values: Array<number | null>; dirs: number[] }): IndicatorLinePoint[] =>
    bars.map((b, i) => {
      const segDir = i < bars.length - 1 ? raw.dirs[i + 1] : raw.dirs[i];
      return {
        time: b.time,
        value: raw.values[i],
        color: segDir < 0 ? '#22C55E' : '#EF4444',
      };
    });

  const latestColor = (raw: { dirs: number[] }): string => {
    const lastDir = raw.dirs.length > 0 ? raw.dirs[raw.dirs.length - 1] : -1;
    return lastDir < 0 ? '#22C55E' : '#EF4444';
  };

  const warmup = Math.max(atrPeriod1, atrPeriod2, atrPeriod3);
  const markers: IndicatorMarker[] = [];

  for (let i = warmup + 1; i < bars.length; i++) {
    const allGreen = r1.dirs[i] < 0 && r2.dirs[i] < 0 && r3.dirs[i] < 0;
    const prevAllGreen = r1.dirs[i - 1] < 0 && r2.dirs[i - 1] < 0 && r3.dirs[i - 1] < 0;
    const allRed = r1.dirs[i] > 0 && r2.dirs[i] > 0 && r3.dirs[i] > 0;
    const prevAllRed = r1.dirs[i - 1] > 0 && r2.dirs[i - 1] > 0 && r3.dirs[i - 1] > 0;

    if (allGreen && !prevAllGreen) {
      markers.push({
        time: bars[i].time,
        position: 'belowBar',
        color: '#22C55E',
        shape: 'arrowUp',
        text: '',
      });
    } else if (allRed && !prevAllRed) {
      markers.push({
        time: bars[i].time,
        position: 'aboveBar',
        color: '#EF4444',
        shape: 'arrowDown',
        text: '',
      });
    }
  }

  return {
    id: 'triple_supertrend',
    name: '三線紅綠燈 Supertrend',
    overlay: true,
    series: [
      { key: 'st1', label: `ST1(${factor1})`, series_type: 'line', color: latestColor(r1), line_width: 2, line_style: 'solid', data: buildColoredLine(r1) },
      { key: 'st2', label: `ST2(${factor2})`, series_type: 'line', color: latestColor(r2), line_width: 2, line_style: 'solid', data: buildColoredLine(r2) },
      { key: 'st3', label: `ST3(${factor3})`, series_type: 'line', color: latestColor(r3), line_width: 2, line_style: 'solid', data: buildColoredLine(r3) },
    ],
    markers,
    reference_lines: [],
  };
}

export function computeIndicatorsPure(
  symbol: string,
  timeframe: TimeframeType,
  bars: OHLCVBar[],
  requests: IndicatorRequestItem[]
): IndicatorComputeResponse {
  const results: IndicatorResult[] = [];
  for (const req of requests) {
    const params = req.params ?? {};
    switch (req.id) {
      case 'sma':
        results.push(computeSmaIndicator(bars, params));
        break;
      case 'ema':
        results.push(computeEmaIndicator(bars, params));
        break;
      case 'bollinger':
        results.push(computeBollingerIndicator(bars, params));
        break;
      case 'supertrend':
        results.push(computeSupertrendIndicator(bars, params));
        break;
      case 'macd':
        results.push(computeMacdIndicator(bars, params));
        break;
      case 'rsi':
        results.push(computeRsiIndicator(bars, params));
        break;
      case 'kd':
        results.push(computeKdIndicator(bars, params));
        break;
      case 'ema_cross_signal':
        results.push(computeEmaCrossCustom(bars, params));
        break;
      case 'triple_supertrend':
        results.push(computeTripleSupertrend(bars, params));
        break;
      default:
        break;
    }
  }
  return { symbol, timeframe, results };
}
