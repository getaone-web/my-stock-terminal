import type { MarketType, SearchResultItem } from '../types/market';
import { fetchJsonWithCorsFallback } from './corsProxy';
import { getLocalCache, setLocalCache } from './localCache';
import { detectMarket, stripTwSuffix } from './marketHours';

const BUILTIN_CATALOG: SearchResultItem[] = [
  // 台股上市熱門
  { symbol: '2330.TW', name: '台積電', market: 'TW', exchange: 'TWSE' },
  { symbol: '2317.TW', name: '鴻海', market: 'TW', exchange: 'TWSE' },
  { symbol: '2454.TW', name: '聯發科', market: 'TW', exchange: 'TWSE' },
  { symbol: '2308.TW', name: '台達電', market: 'TW', exchange: 'TWSE' },
  { symbol: '2382.TW', name: '廣達', market: 'TW', exchange: 'TWSE' },
  { symbol: '3231.TW', name: '緯創', market: 'TW', exchange: 'TWSE' },
  { symbol: '2357.TW', name: '華碩', market: 'TW', exchange: 'TWSE' },
  { symbol: '2881.TW', name: '富邦金', market: 'TW', exchange: 'TWSE' },
  { symbol: '2882.TW', name: '國泰金', market: 'TW', exchange: 'TWSE' },
  { symbol: '2891.TW', name: '中信金', market: 'TW', exchange: 'TWSE' },
  { symbol: '0050.TW', name: '元大台灣50', market: 'TW', exchange: 'TWSE' },
  { symbol: '0056.TW', name: '元大高股息', market: 'TW', exchange: 'TWSE' },
  { symbol: '00878.TW', name: '國泰永續高股息', market: 'TW', exchange: 'TWSE' },
  { symbol: '00919.TW', name: '群益台灣精選高息', market: 'TW', exchange: 'TWSE' },
  { symbol: '2603.TW', name: '長榮', market: 'TW', exchange: 'TWSE' },
  { symbol: '3008.TW', name: '大立光', market: 'TW', exchange: 'TWSE' },
  { symbol: '3711.TW', name: '日月光投控', market: 'TW', exchange: 'TWSE' },
  // 台股上櫃熱門 (.TWO)
  { symbol: '8299.TWO', name: '群聯', market: 'TW', exchange: 'TPEx' },
  { symbol: '6488.TWO', name: '環球晶', market: 'TW', exchange: 'TPEx' },
  { symbol: '3293.TWO', name: '鈊象', market: 'TW', exchange: 'TPEx' },
  { symbol: '5274.TWO', name: '信驊', market: 'TW', exchange: 'TPEx' },
  { symbol: '8069.TWO', name: '元太', market: 'TW', exchange: 'TPEx' },
  { symbol: '3529.TWO', name: '力旺', market: 'TW', exchange: 'TPEx' },
  // 美股熱門
  { symbol: 'NVDA', name: 'NVIDIA', market: 'US', exchange: 'NASDAQ' },
  { symbol: 'PLTR', name: 'Palantir', market: 'US', exchange: 'NASDAQ' },
  { symbol: 'ONDS', name: 'Ondas Holdings', market: 'US', exchange: 'NASDAQ' },
  { symbol: 'AAPL', name: 'Apple', market: 'US', exchange: 'NASDAQ' },
  { symbol: 'MSFT', name: 'Microsoft', market: 'US', exchange: 'NASDAQ' },
  { symbol: 'TSLA', name: 'Tesla', market: 'US', exchange: 'NASDAQ' },
  { symbol: 'AMZN', name: 'Amazon', market: 'US', exchange: 'NASDAQ' },
  { symbol: 'GOOGL', name: 'Alphabet', market: 'US', exchange: 'NASDAQ' },
  { symbol: 'META', name: 'Meta Platforms', market: 'US', exchange: 'NASDAQ' },
  { symbol: 'TSM', name: '台積電 ADR', market: 'US', exchange: 'NYSE' },
  { symbol: 'AMD', name: 'AMD', market: 'US', exchange: 'NASDAQ' },
  { symbol: 'AVGO', name: 'Broadcom', market: 'US', exchange: 'NASDAQ' },
  { symbol: 'SPY', name: 'SPDR S&P 500 ETF', market: 'US', exchange: 'NYSE' },
  { symbol: 'QQQ', name: 'Invesco QQQ ETF', market: 'US', exchange: 'NASDAQ' },
];

const CATALOG_CACHE_KEY = 'symbol_catalog_twse_v1';
const CATALOG_TTL_SEC = 7 * 24 * 3600;

let catalogLoadPromise: Promise<SearchResultItem[]> | null = null;

async function getExtendedTwCatalog(): Promise<SearchResultItem[]> {
  const cached = getLocalCache<SearchResultItem[]>(CATALOG_CACHE_KEY, true);
  if (cached.data && !cached.stale) {
    return cached.data;
  }

  if (!catalogLoadPromise) {
    catalogLoadPromise = (async () => {
      try {
        const { data } = await fetchJsonWithCorsFallback<Array<{ Code?: string; Name?: string }>>(
          'https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL',
          { allowDirectFirst: false, timeoutMs: 5000 }
        );
        if (Array.isArray(data) && data.length > 0) {
          const items: SearchResultItem[] = [];
          for (const row of data) {
            const code = String(row.Code || '').trim().toUpperCase();
            const name = String(row.Name || '').trim();
            if (code && name) {
              items.push({ symbol: `${code}.TW`, name, market: 'TW', exchange: 'TWSE' });
            }
          }
          if (items.length > 100) {
            setLocalCache(CATALOG_CACHE_KEY, items, CATALOG_TTL_SEC);
            return items;
          }
        }
      } catch {
        // 忽略遠端名錄失敗，退回內建與舊快取
      }
      return cached.data ?? [];
    })().finally(() => {
      catalogLoadPromise = null;
    });
  }

  return catalogLoadPromise;
}

export function lookupLocalSymbolInfo(symbol: string): {
  name: string;
  market: MarketType;
  exchange: string;
} {
  const norm = symbol.trim().toUpperCase();
  const cachedTw = getLocalCache<SearchResultItem[]>(CATALOG_CACHE_KEY, true).data ?? [];
  const all = [...BUILTIN_CATALOG, ...cachedTw];
  const found = all.find((item) => item.symbol.toUpperCase() === norm);
  if (found) {
    return { name: found.name, market: found.market, exchange: found.exchange };
  }
  const market = detectMarket(norm);
  return { name: norm, market, exchange: market === 'TW' ? 'TWSE/TPEx' : 'US' };
}

interface YahooSearchQuote {
  symbol?: string;
  shortname?: string;
  longname?: string;
  exchDisp?: string;
  quoteType?: string;
}

export async function searchSymbolsPure(query: string): Promise<SearchResultItem[]> {
  const q = query.trim();
  if (!q) return [];
  const qUpper = q.toUpperCase();
  const qNoSuffix = stripTwSuffix(qUpper);

  const remoteTw = await getExtendedTwCatalog();
  const mergedMap = new Map<string, SearchResultItem>();
  for (const item of [...BUILTIN_CATALOG, ...remoteTw]) {
    mergedMap.set(item.symbol.toUpperCase(), item);
  }

  const localMatches: SearchResultItem[] = [];
  for (const item of mergedMap.values()) {
    const symUpper = item.symbol.toUpperCase();
    const code = stripTwSuffix(symUpper);
    if (
      symUpper.includes(qUpper) ||
      code.startsWith(qNoSuffix) ||
      item.name.toUpperCase().includes(qUpper)
    ) {
      localMatches.push(item);
    }
  }

  // 排序：精確開頭匹配優先
  localMatches.sort((a, b) => {
    const aExact = stripTwSuffix(a.symbol) === qNoSuffix ? 0 : a.symbol.startsWith(qUpper) ? 1 : 2;
    const bExact = stripTwSuffix(b.symbol) === qNoSuffix ? 0 : b.symbol.startsWith(qUpper) ? 1 : 2;
    return aExact - bExact || a.symbol.localeCompare(b.symbol);
  });

  if (localMatches.length >= 6) {
    return localMatches.slice(0, 12);
  }

  // 若本地匹配不足，向 Yahoo Finance Search API 補完
  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(
      q
    )}&quotesCount=8&newsCount=0`;
    const { data } = await fetchJsonWithCorsFallback<{ quotes?: YahooSearchQuote[] }>(url, {
      timeoutMs: 6000,
    });

    for (const row of data.quotes ?? []) {
      const sym = String(row.symbol || '').trim().toUpperCase();
      if (!sym) continue;
      if (row.quoteType && !['EQUITY', 'ETF', 'INDEX'].includes(row.quoteType)) continue;
      const market: MarketType = sym.endsWith('.TW') || sym.endsWith('.TWO') ? 'TW' : 'US';
      const name = String(row.shortname || row.longname || sym).trim();
      const exchange = String(row.exchDisp || (market === 'TW' ? 'TWSE' : 'US')).trim();
      if (!mergedMap.has(sym)) {
        localMatches.push({ symbol: sym, name, market, exchange });
        mergedMap.set(sym, { symbol: sym, name, market, exchange });
      }
    }
  } catch {
    // 網路補完失敗時退回直接推測代碼
  }

  if (localMatches.length === 0) {
    if (/^\d{4,6}[A-Z]?$/.test(qUpper)) {
      localMatches.push({ symbol: `${qUpper}.TW`, name: `${qUpper}.TW`, market: 'TW', exchange: 'TWSE' });
      localMatches.push({ symbol: `${qUpper}.TWO`, name: `${qUpper}.TWO`, market: 'TW', exchange: 'TPEx' });
    } else if (/^[A-Z0-9.\-]{1,10}$/.test(qUpper)) {
      const mkt = detectMarket(qUpper);
      localMatches.push({
        symbol: qUpper,
        name: qUpper,
        market: mkt,
        exchange: mkt === 'TW' ? 'TWSE' : 'US',
      });
    }
  }

  return localMatches.slice(0, 12);
}
