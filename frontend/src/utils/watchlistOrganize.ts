import type { MarketType, QuoteItem, WatchlistItem } from '../types/market';

export type WatchlistMarketOrder = 'TW_FIRST' | 'US_FIRST';

function normalizeSortOrder(items: WatchlistItem[]): WatchlistItem[] {
  return items.map((item, idx) => ({
    ...item,
    sort_order: idx,
  }));
}

function getSortedItems(items: WatchlistItem[]): WatchlistItem[] {
  return [...items].sort((a, b) => a.sort_order - b.sort_order);
}

/** 依市場別把台股與美股各自歸在一起，並保留各市場內部原本相對順序 */
export function organizeByMarket(
  items: WatchlistItem[],
  order: WatchlistMarketOrder = 'TW_FIRST'
): WatchlistItem[] {
  const sorted = getSortedItems(items);
  const firstMarket: MarketType = order === 'TW_FIRST' ? 'TW' : 'US';
  const primary = sorted.filter((i) => i.market === firstMarket);
  const secondary = sorted.filter((i) => i.market !== firstMarket);
  return normalizeSortOrder([...primary, ...secondary]);
}

/** 依市場分組後，在各市場內部依股票代碼由小到大排序（支援數字自然排序） */
export function organizeByMarketAndSymbol(
  items: WatchlistItem[],
  order: WatchlistMarketOrder = 'TW_FIRST'
): WatchlistItem[] {
  const sorted = getSortedItems(items);
  const firstMarket: MarketType = order === 'TW_FIRST' ? 'TW' : 'US';
  const compareSymbol = (a: WatchlistItem, b: WatchlistItem) =>
    a.symbol.localeCompare(b.symbol, undefined, { numeric: true, sensitivity: 'base' });

  const primary = sorted.filter((i) => i.market === firstMarket).sort(compareSymbol);
  const secondary = sorted.filter((i) => i.market !== firstMarket).sort(compareSymbol);
  return normalizeSortOrder([...primary, ...secondary]);
}

/** 依今日漲跌幅由高到低排序（無報價者排於最後）；若啟用市場分組則在台美股各自組內排序 */
export function organizeByChangePercent(
  items: WatchlistItem[],
  quotesMap: Map<string, QuoteItem>,
  groupByMarket: boolean,
  order: WatchlistMarketOrder = 'TW_FIRST'
): WatchlistItem[] {
  const sorted = getSortedItems(items);
  const comparePct = (a: WatchlistItem, b: WatchlistItem) => {
    const qa = quotesMap.get(a.symbol)?.change_percent;
    const qb = quotesMap.get(b.symbol)?.change_percent;
    const va = typeof qa === 'number' && Number.isFinite(qa) ? qa : -Infinity;
    const vb = typeof qb === 'number' && Number.isFinite(qb) ? qb : -Infinity;
    if (vb !== va) return vb - va;
    return a.sort_order - b.sort_order;
  };

  if (!groupByMarket) {
    return normalizeSortOrder([...sorted].sort(comparePct));
  }

  const firstMarket: MarketType = order === 'TW_FIRST' ? 'TW' : 'US';
  const primary = sorted.filter((i) => i.market === firstMarket).sort(comparePct);
  const secondary = sorted.filter((i) => i.market !== firstMarket).sort(comparePct);
  return normalizeSortOrder([...primary, ...secondary]);
}

/** 將指定標的向上或向下移動 1 格；restrictSameMarket=true 時僅於同市場群組內移動 */
export function moveWatchlistItem(
  items: WatchlistItem[],
  symbol: string,
  direction: 'up' | 'down',
  restrictSameMarket: boolean
): WatchlistItem[] {
  const sorted = getSortedItems(items);
  const currentIdx = sorted.findIndex((i) => i.symbol === symbol);
  if (currentIdx === -1) return sorted;

  const targetMarket = sorted[currentIdx].market;
  const step = direction === 'up' ? -1 : 1;
  let swapIdx = currentIdx + step;

  if (restrictSameMarket) {
    while (swapIdx >= 0 && swapIdx < sorted.length && sorted[swapIdx].market !== targetMarket) {
      swapIdx += step;
    }
  }

  if (swapIdx < 0 || swapIdx >= sorted.length) {
    return sorted;
  }

  const next = [...sorted];
  const [moved] = next.splice(currentIdx, 1);
  next.splice(swapIdx, 0, moved);
  return normalizeSortOrder(next);
}

/** 拖曳調整順序；restrictSameMarket=true 且跨市場時維持原狀，確保分區整潔 */
export function reorderWatchlistByDrag(
  items: WatchlistItem[],
  sourceSymbol: string,
  targetSymbol: string,
  restrictSameMarket: boolean
): WatchlistItem[] {
  if (sourceSymbol === targetSymbol) return getSortedItems(items);
  const sorted = getSortedItems(items);
  const sourceIdx = sorted.findIndex((i) => i.symbol === sourceSymbol);
  const targetIdx = sorted.findIndex((i) => i.symbol === targetSymbol);
  if (sourceIdx === -1 || targetIdx === -1) return sorted;

  if (restrictSameMarket && sorted[sourceIdx].market !== sorted[targetIdx].market) {
    return sorted;
  }

  const next = [...sorted];
  const [moved] = next.splice(sourceIdx, 1);
  next.splice(targetIdx, 0, moved);
  return normalizeSortOrder(next);
}
