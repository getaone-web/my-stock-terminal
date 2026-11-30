import type { OHLCVBar, VolumeProfileBin, VolumeProfileData } from '../types/market';

const VALUE_AREA_RATIO = 0.7;

/**
 * 將 YYYY-MM-DD 日期字串解析為 UTC 毫秒數，避免本地時區造成跨日偏移
 */
function parseDateMs(dateStr: string): number {
  const ts = Date.parse(`${dateStr}T00:00:00Z`);
  return Number.isNaN(ts) ? 0 : ts;
}

/**
 * 在嚴格遞增的 K 棒序列中，尋找與目標日期最接近的 K 棒索引。
 * 若序列為空則回傳 -1。
 */
export function findNearestBarIndex(bars: OHLCVBar[], targetDate: string): number {
  const n = bars.length;
  if (n === 0 || !targetDate) return -1;

  // 邊界快速判斷
  if (targetDate <= bars[0].time) return 0;
  if (targetDate >= bars[n - 1].time) return n - 1;

  // 二分搜尋第一個 time >= targetDate 的位置
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid].time < targetDate) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  if (bars[lo].time === targetDate) return lo;

  const prevIdx = lo - 1;
  if (prevIdx < 0) return lo;

  const targetMs = parseDateMs(targetDate);
  const prevDiff = Math.abs(targetMs - parseDateMs(bars[prevIdx].time));
  const currDiff = Math.abs(parseDateMs(bars[lo].time) - targetMs);

  return prevDiff <= currDiff ? prevIdx : lo;
}

/**
 * 日期對齊工具：
 * 確保在日線（1d）建立的趨勢線、斐波那契回撤或 FRVP 畫線物件，
 * 切換至週線（1wk）或月線（1mo）時，依然自動貼齊最接近的交易日，
 * 避免因時間鍵不存在而導致畫線消失或座標偏移。
 */
export function findNearestBarTime(bars: OHLCVBar[], targetDate: string): string | null {
  const idx = findNearestBarIndex(bars, targetDate);
  if (idx < 0) return null;
  return bars[idx].time;
}

/**
 * 高效能前端成交量分佈（Volume Profile）演算法（與後端完全一致）：
 * - 依據指定 K 棒範圍 `[startIdx, endIdx]` 切分為 `numBins`（預設 48）個價位分層。
 * - 每根 K 棒依 `[low, high]` 價格覆蓋區間，按比例將成交量分配至重疊分層；
 *   收盤 >= 開盤歸入上漲量（up_volume），否則歸入下跌量（down_volume）。
 * - 計算最大成交量價位 POC（Point of Control）與 70% 價值區間 VAH / VAL。
 */
export function calculateVolumeProfile(
  bars: OHLCVBar[],
  startIdx?: number,
  endIdx?: number,
  numBins: number = 48
): VolumeProfileData {
  const emptyResult: VolumeProfileData = {
    bins: [],
    poc_price: 0,
    vah_price: 0,
    val_price: 0,
    max_volume: 0,
    total_volume: 0,
  };

  if (!bars || bars.length === 0) return emptyResult;

  const safeBins = Math.max(10, Math.min(120, Math.round(numBins || 48)));

  let sIdx = startIdx === undefined ? 0 : Math.floor(startIdx);
  let eIdx = endIdx === undefined ? bars.length - 1 : Math.ceil(endIdx);

  if (sIdx > eIdx) {
    const tmp = sIdx;
    sIdx = eIdx;
    eIdx = tmp;
  }

  sIdx = Math.max(0, Math.min(bars.length - 1, sIdx));
  eIdx = Math.max(0, Math.min(bars.length - 1, eIdx));

  if (eIdx < sIdx) return emptyResult;

  let minLow = Number.POSITIVE_INFINITY;
  let maxHigh = Number.NEGATIVE_INFINITY;
  let hasVolume = false;

  for (let i = sIdx; i <= eIdx; i++) {
    const bar = bars[i];
    if (!Number.isFinite(bar.low) || !Number.isFinite(bar.high)) continue;
    if (bar.low < minLow) minLow = bar.low;
    if (bar.high > maxHigh) maxHigh = bar.high;
    if (Number.isFinite(bar.volume) && bar.volume > 0) {
      hasVolume = true;
    }
  }

  if (!Number.isFinite(minLow) || !Number.isFinite(maxHigh) || !hasVolume) {
    return emptyResult;
  }

  // 防呆：當區間內所有 K 棒最高價等於最低價時，建立微幅價格區間避免除以零
  if (maxHigh <= minLow) {
    const pad = Math.max(Math.abs(minLow) * 0.002, 0.01);
    minLow -= pad;
    maxHigh += pad;
  }

  const priceRange = maxHigh - minLow;
  const binSize = priceRange / safeBins;

  const upVolumes = new Float64Array(safeBins);
  const downVolumes = new Float64Array(safeBins);

  for (let i = sIdx; i <= eIdx; i++) {
    const bar = bars[i];
    const vol = Number.isFinite(bar.volume) && bar.volume > 0 ? bar.volume : 0;
    if (vol <= 0) continue;

    const isUp = bar.close >= bar.open;
    const targetArr = isUp ? upVolumes : downVolumes;

    const barLow = Math.min(bar.low, bar.high);
    const barHigh = Math.max(bar.low, bar.high);
    const barSpan = barHigh - barLow;

    if (barSpan <= 1e-12) {
      let binIdx = Math.floor((barLow - minLow) / binSize);
      if (binIdx < 0) binIdx = 0;
      if (binIdx >= safeBins) binIdx = safeBins - 1;
      targetArr[binIdx] += vol;
      continue;
    }

    let firstBin = Math.floor((barLow - minLow) / binSize);
    let lastBin = Math.floor((barHigh - minLow) / binSize);
    if (firstBin < 0) firstBin = 0;
    if (lastBin >= safeBins) lastBin = safeBins - 1;

    for (let b = firstBin; b <= lastBin; b++) {
      const binLow = minLow + b * binSize;
      const binHigh = binLow + binSize;
      const overlap = Math.min(barHigh, binHigh) - Math.max(barLow, binLow);
      if (overlap > 0) {
        targetArr[b] += vol * (overlap / barSpan);
      }
    }
  }

  const bins: VolumeProfileBin[] = new Array(safeBins);
  let maxVolume = 0;
  let totalVolume = 0;
  let pocIdx = 0;

  for (let b = 0; b < safeBins; b++) {
    const priceLow = minLow + b * binSize;
    const priceHigh = priceLow + binSize;
    const priceMid = (priceLow + priceHigh) * 0.5;
    const upVol = upVolumes[b];
    const downVol = downVolumes[b];
    const binTotal = upVol + downVol;

    totalVolume += binTotal;
    if (binTotal > maxVolume) {
      maxVolume = binTotal;
      pocIdx = b;
    }

    bins[b] = {
      price_low: priceLow,
      price_high: priceHigh,
      price_mid: priceMid,
      up_volume: upVol,
      down_volume: downVol,
      total_volume: binTotal,
    };
  }

  if (totalVolume <= 0) return emptyResult;

  // 從 POC 往上下兩側貪婪擴展，累計達 70% 總成交量形成價值區間（VAH / VAL）
  const targetVaVolume = totalVolume * VALUE_AREA_RATIO;
  let vaVolume = bins[pocIdx].total_volume;
  let lowIdx = pocIdx;
  let highIdx = pocIdx;

  while (vaVolume < targetVaVolume && (lowIdx > 0 || highIdx < safeBins - 1)) {
    const nextUpVol = highIdx < safeBins - 1 ? bins[highIdx + 1].total_volume : -1;
    const nextDownVol = lowIdx > 0 ? bins[lowIdx - 1].total_volume : -1;

    if (nextUpVol < 0 && nextDownVol < 0) break;

    if (nextUpVol > nextDownVol) {
      highIdx += 1;
      vaVolume += nextUpVol;
    } else if (nextDownVol > nextUpVol) {
      lowIdx -= 1;
      vaVolume += nextDownVol;
    } else {
      // 上下相等時同時擴展
      if (highIdx < safeBins - 1) {
        highIdx += 1;
        vaVolume += bins[highIdx].total_volume;
      }
      if (vaVolume < targetVaVolume && lowIdx > 0) {
        lowIdx -= 1;
        vaVolume += bins[lowIdx].total_volume;
      }
    }
  }

  return {
    bins,
    poc_price: bins[pocIdx].price_mid,
    vah_price: bins[highIdx].price_high,
    val_price: bins[lowIdx].price_low,
    max_volume: maxVolume,
    total_volume: totalVolume,
  };
}

/**
 * 依據起訖日期字串（自動對齊最接近 K 棒）計算固定範圍成交量分佈（FRVP）
 */
export function calculateVolumeProfileByDates(
  bars: OHLCVBar[],
  startDate: string,
  endDate: string,
  numBins: number = 48
): VolumeProfileData {
  if (!bars || bars.length === 0) {
    return calculateVolumeProfile([], undefined, undefined, numBins);
  }
  const idx1 = findNearestBarIndex(bars, startDate);
  const idx2 = findNearestBarIndex(bars, endDate);
  if (idx1 < 0 || idx2 < 0) {
    return calculateVolumeProfile([], undefined, undefined, numBins);
  }
  return calculateVolumeProfile(bars, Math.min(idx1, idx2), Math.max(idx1, idx2), numBins);
}
