import type {
  ExtendedSessionType,
  FundamentalData,
  MarketType,
  NewsItem,
  NewsResponse,
  OHLCVBar,
  OHLCVResponse,
  QuoteItem,
  QuotesResponse,
  TimeframeType,
} from '../types/market';
import { fetchJsonWithCorsFallback, fetchTextWithCorsFallback } from './corsProxy';
import { getLocalCache, removeLocalCache, setLocalCache } from './localCache';
import {
  detectMarket,
  getMarketStatusLabel,
  getMarketTodayDateStr,
  getUsExtendedSession,
  isMarketOpen,
  isMarketPostOpenSameDay,
  stripTwSuffix,
} from './marketHours';
import { lookupLocalSymbolInfo } from './symbolSearch';
import { getStoredWorkerUrl } from './workerConfig';

const TTL_QUOTE_OPEN_TW = 8;
const TTL_QUOTE_OPEN_US = 8;
const TTL_QUOTE_EXTENDED_US = 12;
const TTL_QUOTE_CLOSED = 900;
const TTL_LIVE_BAR_OPEN = 8;
const TTL_LIVE_BAR_POST_CLOSE = 300;
const TTL_HIST_DAILY_OPEN = 1800;
const TTL_HIST_DAILY_CLOSED = 43200;
const TTL_FUNDAMENTALS = 21600;
const TTL_FUNDAMENTALS_EMPTY = 120;
const TTL_NEWS = 900;

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: {
        symbol?: string;
        shortName?: string;
        longName?: string;
        currency?: string;
        regularMarketPrice?: number;
        regularMarketTime?: number;
        regularMarketDayHigh?: number;
        regularMarketDayLow?: number;
        regularMarketOpen?: number;
        chartPreviousClose?: number;
        previousClose?: number;
        regularMarketVolume?: number;
        fiftyTwoWeekHigh?: number;
        fiftyTwoWeekLow?: number;
      };
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>;
          high?: Array<number | null>;
          low?: Array<number | null>;
          close?: Array<number | null>;
          volume?: Array<number | null>;
        }>;
      };
    }>;
  };
}

interface FinMindResponse {
  status?: number;
  data?: Array<Record<string, unknown>>;
}

function toFinite(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'object' && val !== null && 'raw' in val) {
    return toFinite((val as { raw?: unknown }).raw);
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function formatDateFromUnix(sec: number, market: MarketType): string {
  const tz = market === 'TW' ? 'Asia/Taipei' : 'America/New_York';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(sec * 1000));
  const y = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

function sanitizeAndSortBars(bars: OHLCVBar[]): OHLCVBar[] {
  const byDate = new Map<string, OHLCVBar>();
  for (const b of bars) {
    const t = (b.time || '').trim().slice(0, 10);
    if (t.length !== 10) continue;
    if (
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.open <= 0 ||
      b.high <= 0 ||
      b.low <= 0 ||
      b.close <= 0
    ) {
      continue;
    }
    byDate.set(t, {
      time: t,
      open: Number(b.open.toFixed(4)),
      high: Number(Math.max(b.high, b.open, b.close).toFixed(4)),
      low: Number(Math.min(b.low, b.open, b.close).toFixed(4)),
      close: Number(b.close.toFixed(4)),
      volume: Math.max(0, Number.isFinite(b.volume) ? Math.round(b.volume) : 0),
    });
  }
  return Array.from(byDate.values()).sort((a, b) => a.time.localeCompare(b.time));
}

function getIsoWeekKey(dateStr: string): string {
  const dt = new Date(`${dateStr}T00:00:00Z`);
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((dt.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function resampleBars(dailyBars: OHLCVBar[], timeframe: TimeframeType): OHLCVBar[] {
  const cleaned = sanitizeAndSortBars(dailyBars);
  if (timeframe === '1d' || cleaned.length === 0) return cleaned;

  const buckets = new Map<string, OHLCVBar[]>();
  for (const bar of cleaned) {
    const key = timeframe === '1wk' ? getIsoWeekKey(bar.time) : bar.time.slice(0, 7);
    const arr = buckets.get(key);
    if (arr) arr.push(bar);
    else buckets.set(key, [bar]);
  }

  const resampled: OHLCVBar[] = [];
  for (const group of buckets.values()) {
    const first = group[0];
    const last = group[group.length - 1];
    let high = first.high;
    let low = first.low;
    let vol = 0;
    for (const item of group) {
      if (item.high > high) high = item.high;
      if (item.low < low) low = item.low;
      vol += item.volume;
    }
    resampled.push({
      time: last.time,
      open: first.open,
      high,
      low,
      close: last.close,
      volume: vol,
    });
  }
  return sanitizeAndSortBars(resampled);
}

async function fetchYahooChart(symbol: string, range: string, interval: string) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    symbol
  )}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}&includePrePost=false`;

  const { data } = await fetchJsonWithCorsFallback<YahooChartResponse>(url, {
    timeoutMs: 4500,
  });
  const result = data.chart?.result?.[0];
  if (!result) {
    throw new Error(`Yahoo Finance 查無 ${symbol} 資料`);
  }
  return result;
}

function periodStartDateStr(period: string): string {
  const daysMap: Record<string, number> = {
    '14d': 18,
    '1mo': 35,
    '3mo': 95,
    '6mo': 185,
    '1y': 370,
    '2y': 740,
    '5y': 1840,
    '10y': 3660,
  };
  const days = daysMap[period] ?? 740;
  const d = new Date(Date.now() - days * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

/** 直連 FinMind REST API v4 抓取台股日 K 線（原生支援 CORS，免 Proxy） */
async function fetchFinMindTwDailyBars(symbol: string, period: string): Promise<OHLCVBar[]> {
  const stockId = stripTwSuffix(symbol);
  const start = periodStartDateStr(period);
  const url = `https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockPrice&data_id=${encodeURIComponent(
    stockId
  )}&start_date=${encodeURIComponent(start)}`;

  const { data } = await fetchJsonWithCorsFallback<FinMindResponse>(url, {
    allowDirectFirst: true,
    timeoutMs: 7000,
  });
  if (data.status !== 200 || !Array.isArray(data.data)) {
    throw new Error('FinMind 回傳無效台股 K 線資料');
  }

  const bars: OHLCVBar[] = [];
  for (const row of data.data) {
    const t = String(row.date || '').slice(0, 10);
    const o = toFinite(row.open);
    const h = toFinite(row.max);
    const l = toFinite(row.min);
    const c = toFinite(row.close);
    const v = toFinite(row.Trading_Volume) ?? 0;
    if (t && o !== null && h !== null && l !== null && c !== null) {
      bars.push({ time: t, open: o, high: h, low: l, close: c, volume: v });
    }
  }
  return sanitizeAndSortBars(bars);
}

/** 直連 FinMind REST API v4 抓取美股日 K 線（原生支援 CORS，免 Proxy） */
async function fetchFinMindUsDailyBars(symbol: string, period: string): Promise<OHLCVBar[]> {
  const start = periodStartDateStr(period);
  const url = `https://api.finmindtrade.com/api/v4/data?dataset=USStockPrice&data_id=${encodeURIComponent(
    symbol.trim().toUpperCase()
  )}&start_date=${encodeURIComponent(start)}`;

  const { data } = await fetchJsonWithCorsFallback<FinMindResponse>(url, {
    allowDirectFirst: true,
    timeoutMs: 7000,
  });
  if (data.status !== 200 || !Array.isArray(data.data)) {
    throw new Error('FinMind 回傳無效美股 K 線資料');
  }

  const bars: OHLCVBar[] = [];
  for (const row of data.data) {
    const t = String(row.date || '').slice(0, 10);
    const o = toFinite(row.Open) ?? toFinite(row.open);
    const h = toFinite(row.High) ?? toFinite(row.high);
    const l = toFinite(row.Low) ?? toFinite(row.low);
    const c = toFinite(row.Close) ?? toFinite(row.close);
    const v = toFinite(row.Volume) ?? toFinite(row.volume) ?? 0;
    if (t && o !== null && h !== null && l !== null && c !== null) {
      bars.push({ time: t, open: o, high: h, low: l, close: c, volume: v });
    }
  }
  return sanitizeAndSortBars(bars);
}

// ========================
// 1. 報價輪詢（CNBC / TradingView 直連批次 + FinMind + Yahoo 互補 + 快取）
// ========================

export function parseFormattedNumber(val: unknown): number | null {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val !== 'string') return null;
  const cleaned = val.replace(/[,%+\s]/g, '').trim();
  if (!cleaned || cleaned === '—' || cleaned === '-' || cleaned.toUpperCase() === 'N/A') {
    return null;
  }
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function toCnbcSymbol(symbol: string, market: MarketType): string | null {
  const norm = symbol.trim().toUpperCase();
  if (market === 'TW') {
    if (norm.endsWith('.TWO')) return null;
    const stockId = stripTwSuffix(norm);
    return stockId ? `${stockId}-TW` : null;
  }
  // Yahoo 美股類別股常用連字號（如 BRK-B），CNBC 使用點號（BRK.B）
  if (/^[A-Z0-9]+-[A-Z]$/.test(norm)) {
    return norm.replace('-', '.');
  }
  return norm;
}

/**
 * 修正 Yahoo v8 `chart?range=5d&interval=1d` 昨收基準：
 * Yahoo 盤中常回傳 previousClose=null、chartPreviousClose=5天前收盤價，
 * 因此優先使用 previousClose，否則從日線陣列取真正的「前一個交易日收盤價」。
 */
export function extractYahooPrevClose(
  meta:
    | {
        previousClose?: number;
        chartPreviousClose?: number;
        regularMarketTime?: number;
      }
    | undefined,
  dailyBars: OHLCVBar[],
  market: MarketType
): number | null {
  const explicitPrev = toFinite(meta?.previousClose);
  if (explicitPrev !== null && explicitPrev > 0) {
    return explicitPrev;
  }

  if (dailyBars.length >= 2) {
    const metaTime = toFinite(meta?.regularMarketTime);
    const metaDate =
      metaTime !== null && metaTime > 0 ? formatDateFromUnix(metaTime, market) : null;
    const lastBar = dailyBars[dailyBars.length - 1];
    if (metaDate && lastBar.time < metaDate) {
      return lastBar.close;
    }
    return dailyBars[dailyBars.length - 2].close;
  }

  const chartPrev = toFinite(meta?.chartPreviousClose);
  return chartPrev !== null && chartPrev > 0 ? chartPrev : null;
}

export function parseCnbcQuoteRow(
  row: Record<string, unknown>,
  origSymbol: string,
  market: MarketType,
  open: boolean
): { quote: QuoteItem; liveBar: OHLCVBar | null } | null {
  if (String(row.code ?? '') !== '0') return null;

  const last = parseFormattedNumber(row.last);
  if (last === null || last <= 0) return null;

  const prevCloseRaw = parseFormattedNumber(row.previous_day_closing);
  const openPx = parseFormattedNumber(row.open);
  const highPx = parseFormattedNumber(row.high);
  const lowPx = parseFormattedNumber(row.low);
  const volume = parseFormattedNumber(row.volume);
  const curStatus = String(row.curmktstatus || '').toUpperCase();
  const rawChange = parseFormattedNumber(row.change);
  const rawChangePct = parseFormattedNumber(row.change_pct);

  // 非正常盤時段（如盤前/盤後），CNBC 會把 previous_day_closing 重設為昨日收盤 last，但 change/change_pct 仍保留昨日收盤漲跌
  let prevClose = prevCloseRaw;
  let change: number | null = null;
  let changePct: number | null = null;
  if (
    prevCloseRaw !== null &&
    prevCloseRaw > 0 &&
    (curStatus === 'REG_MKT' || Math.abs(last - prevCloseRaw) > 1e-6)
  ) {
    change = Number((last - prevCloseRaw).toFixed(4));
    changePct = Number(((change / prevCloseRaw) * 100).toFixed(2));
  } else if (rawChange !== null) {
    change = Number(rawChange.toFixed(4));
    const derivedPrev = last - rawChange;
    if (derivedPrev > 0) {
      prevClose = derivedPrev;
      changePct =
        rawChangePct !== null
          ? Number(rawChangePct.toFixed(2))
          : Number(((rawChange / derivedPrev) * 100).toFixed(2));
    } else if (rawChangePct !== null) {
      changePct = Number(rawChangePct.toFixed(2));
    }
  } else if (prevCloseRaw !== null && prevCloseRaw > 0) {
    change = Number((last - prevCloseRaw).toFixed(4));
    changePct = Number(((change / prevCloseRaw) * 100).toFixed(2));
  }

  // 解析美股盤前／盤後延伸交易數據（僅於非正常交易時段附加，不汙染正常日 K 線）
  let extendedSession: ExtendedSessionType | null = null;
  let extendedPrice: number | null = null;
  let extendedChange: number | null = null;
  let extendedChangePct: number | null = null;
  let extendedTime: string | null = null;

  if (market === 'US' && !open && row.ExtendedMktQuote && typeof row.ExtendedMktQuote === 'object') {
    const ext = row.ExtendedMktQuote as Record<string, unknown>;
    const extLast = parseFormattedNumber(ext.last);
    const extTypeRaw = String(ext.type || curStatus || '').toUpperCase();
    if (
      extLast !== null &&
      extLast > 0 &&
      (extTypeRaw === 'PRE_MKT' || extTypeRaw === 'POST_MKT')
    ) {
      extendedSession = extTypeRaw as ExtendedSessionType;
      extendedPrice = Number(extLast.toFixed(4));
      const extChgRaw = parseFormattedNumber(ext.change);
      const extPctRaw = parseFormattedNumber(ext.change_pct);
      extendedChange =
        extChgRaw !== null
          ? Number(extChgRaw.toFixed(4))
          : Number((extLast - last).toFixed(4));
      extendedChangePct =
        extPctRaw !== null
          ? Number(extPctRaw.toFixed(2))
          : last > 0
            ? Number(((extendedChange / last) * 100).toFixed(2))
            : null;
      extendedTime = typeof ext.last_timedate === 'string' ? ext.last_timedate : null;
    }
  }

  const rawLastTime = typeof row.last_time === 'string' ? row.last_time.slice(0, 10) : '';
  const tradeDate = /^\d{4}-\d{2}-\d{2}$/.test(rawLastTime)
    ? rawLastTime
    : getMarketTodayDateStr(market);

  const localInfo = lookupLocalSymbolInfo(origSymbol);
  const name =
    localInfo.name !== origSymbol
      ? localInfo.name
      : String(row.name || row.shortName || origSymbol);
  const currency = String(row.currencyCode || (market === 'TW' ? 'TWD' : 'USD'));

  const quote: QuoteItem = {
    symbol: origSymbol,
    name,
    market,
    price: Number(last.toFixed(4)),
    previous_close: prevClose !== null && prevClose > 0 ? Number(prevClose.toFixed(4)) : null,
    change,
    change_percent: changePct,
    volume: volume !== null ? Math.max(0, Math.round(volume)) : null,
    open: openPx !== null && openPx > 0 ? Number(openPx.toFixed(4)) : null,
    high: highPx !== null && highPx > 0 ? Number(highPx.toFixed(4)) : null,
    low: lowPx !== null && lowPx > 0 ? Number(lowPx.toFixed(4)) : null,
    trade_date: tradeDate,
    extended_session: extendedSession,
    extended_price: extendedPrice,
    extended_change: extendedChange,
    extended_change_percent: extendedChangePct,
    extended_time: extendedTime,
    currency,
    market_open: open,
    market_status_label: getMarketStatusLabel(market),
    source: 'cnbc-live',
    stale: false,
    cached_at: null,
    updated_at: new Date().toISOString(),
  };

  const validOpen = openPx !== null && openPx > 0 ? openPx : last;
  const validHigh = highPx !== null && highPx > 0 ? Math.max(highPx, validOpen, last) : Math.max(validOpen, last);
  const validLow = lowPx !== null && lowPx > 0 ? Math.min(lowPx, validOpen, last) : Math.min(validOpen, last);

  const liveBar: OHLCVBar = {
    time: tradeDate,
    open: Number(validOpen.toFixed(4)),
    high: Number(validHigh.toFixed(4)),
    low: Number(validLow.toFixed(4)),
    close: Number(last.toFixed(4)),
    volume: volume !== null ? Math.max(0, Math.round(volume)) : 0,
  };

  return { quote, liveBar };
}

async function fetchCnbcBatchQuotes(
  symbols: string[]
): Promise<Map<string, { quote: QuoteItem; liveBar: OHLCVBar | null }>> {
  const resultMap = new Map<string, { quote: QuoteItem; liveBar: OHLCVBar | null }>();
  const cnbcToOrig = new Map<string, { orig: string; market: MarketType }>();
  const cnbcList: string[] = [];

  for (const rawSym of symbols) {
    const orig = rawSym.trim().toUpperCase();
    const market = detectMarket(orig);
    const cnbcSym = toCnbcSymbol(orig, market);
    if (!cnbcSym || cnbcToOrig.has(cnbcSym)) continue;
    cnbcToOrig.set(cnbcSym, { orig, market });
    cnbcList.push(cnbcSym);
  }

  if (cnbcList.length === 0) return resultMap;

  const url = `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${encodeURIComponent(
    cnbcList.join('|')
  )}&requestMethod=itv&noform=1&partnerId=2&fund=0&exthrs=1&output=json`;

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(new Error('CNBC 報價逾時')), 4500);
  try {
    // 不加任何自訂標頭，確保瀏覽器以標準簡單 GET 請求直連，無需 CORS preflight
    const resp = await fetch(url, { method: 'GET', signal: controller.signal });
    if (!resp.ok) return resultMap;

    const json = (await resp.json()) as {
      FormattedQuoteResult?: { FormattedQuote?: Record<string, unknown> | Array<Record<string, unknown>> };
    };
    const rawQuotes = json.FormattedQuoteResult?.FormattedQuote;
    const rows = Array.isArray(rawQuotes) ? rawQuotes : rawQuotes ? [rawQuotes] : [];

    for (const row of rows) {
      const cnbcSym = String(row.symbol || '').trim().toUpperCase();
      const target = cnbcToOrig.get(cnbcSym);
      if (!target) continue;

      const open = isMarketOpen(target.market);
      const parsed = parseCnbcQuoteRow(row, target.orig, target.market, open);
      if (!parsed) continue;

      const isUsExtended =
        target.market === 'US' &&
        !open &&
        (getUsExtendedSession() !== null || Boolean(parsed.quote.extended_session));

      const quoteTtl = open
        ? target.market === 'TW'
          ? TTL_QUOTE_OPEN_TW
          : TTL_QUOTE_OPEN_US
        : isUsExtended
          ? TTL_QUOTE_EXTENDED_US
          : TTL_QUOTE_CLOSED;
      setLocalCache(`quote:${target.orig}`, parsed.quote, quoteTtl);
      if (parsed.liveBar) {
        setLocalCache(
          `live_bar_direct:${target.orig}`,
          parsed.liveBar,
          open ? TTL_LIVE_BAR_OPEN : TTL_LIVE_BAR_POST_CLOSE
        );
      }
      resultMap.set(target.orig, parsed);
    }
  } catch {
    // 直連失敗時交由呼叫端退回既有備援來源
  } finally {
    window.clearTimeout(timer);
  }

  return resultMap;
}

async function fetchTradingViewTwBatchQuotes(
  symbols: string[]
): Promise<Map<string, { quote: QuoteItem; liveBar: OHLCVBar | null }>> {
  const resultMap = new Map<string, { quote: QuoteItem; liveBar: OHLCVBar | null }>();
  const tvToOrig = new Map<string, string>();
  const tickers: string[] = [];

  for (const rawSym of symbols) {
    const orig = rawSym.trim().toUpperCase();
    if (detectMarket(orig) !== 'TW') continue;
    const stockId = stripTwSuffix(orig);
    if (!stockId) continue;
    const tvTicker = orig.endsWith('.TWO') ? `TPEX:${stockId}` : `TWSE:${stockId}`;
    if (!tvToOrig.has(tvTicker)) {
      tvToOrig.set(tvTicker, orig);
      tickers.push(tvTicker);
    }
  }

  if (tickers.length === 0) return resultMap;

  const open = isMarketOpen('TW');
  const postOpenSameDay = isMarketPostOpenSameDay('TW');
  const todayStr = getMarketTodayDateStr('TW');

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(new Error('TradingView 台股報價逾時')), 4500);
  try {
    // 使用 text/plain;charset=UTF-8 作為 CORS Simple Request，避開 OPTIONS 預檢限制
    const resp = await fetch('https://scanner.tradingview.com/taiwan/scan', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'text/plain;charset=UTF-8',
      },
      body: JSON.stringify({
        symbols: { tickers },
        columns: ['name', 'close', 'open', 'high', 'low', 'volume', 'change', 'change_abs'],
      }),
    });
    if (!resp.ok) return resultMap;

    const json = (await resp.json()) as {
      data?: Array<{ s?: string; d?: Array<unknown> }>;
    };

    for (const entry of json.data ?? []) {
      const ticker = String(entry.s || '').toUpperCase();
      const orig = tvToOrig.get(ticker);
      const cols = entry.d;
      if (!orig || !Array.isArray(cols) || cols.length < 8) continue;

      const close = toFinite(cols[1]);
      if (close === null || close <= 0) continue;

      const openPx = toFinite(cols[2]);
      const highPx = toFinite(cols[3]);
      const lowPx = toFinite(cols[4]);
      const volume = toFinite(cols[5]);
      const changePctRaw = toFinite(cols[6]);
      const changeAbsRaw = toFinite(cols[7]);

      const prevClose =
        changeAbsRaw !== null && close - changeAbsRaw > 0
          ? Number((close - changeAbsRaw).toFixed(4))
          : null;
      const change =
        changeAbsRaw !== null ? Number(changeAbsRaw.toFixed(4)) : null;
      const changePct =
        changePctRaw !== null
          ? Number(changePctRaw.toFixed(2))
          : change !== null && prevClose !== null && prevClose > 0
            ? Number(((change / prevClose) * 100).toFixed(2))
            : null;

      const localInfo = lookupLocalSymbolInfo(orig);
      const quote: QuoteItem = {
        symbol: orig,
        name: localInfo.name,
        market: 'TW',
        price: Number(close.toFixed(4)),
        previous_close: prevClose,
        change,
        change_percent: changePct,
        volume: volume !== null ? Math.max(0, Math.round(volume)) : null,
        open: openPx !== null && openPx > 0 ? Number(openPx.toFixed(4)) : null,
        high: highPx !== null && highPx > 0 ? Number(highPx.toFixed(4)) : null,
        low: lowPx !== null && lowPx > 0 ? Number(lowPx.toFixed(4)) : null,
        trade_date: open || postOpenSameDay ? todayStr : null,
        currency: 'TWD',
        market_open: open,
        market_status_label: getMarketStatusLabel('TW'),
        source: 'tv-tw-live',
        stale: false,
        cached_at: null,
        updated_at: new Date().toISOString(),
      };

      let liveBar: OHLCVBar | null = null;
      if (open || postOpenSameDay) {
        const validOpen = openPx !== null && openPx > 0 ? openPx : close;
        const validHigh = highPx !== null && highPx > 0 ? Math.max(highPx, validOpen, close) : Math.max(validOpen, close);
        const validLow = lowPx !== null && lowPx > 0 ? Math.min(lowPx, validOpen, close) : Math.min(validOpen, close);
        liveBar = {
          time: todayStr,
          open: Number(validOpen.toFixed(4)),
          high: Number(validHigh.toFixed(4)),
          low: Number(validLow.toFixed(4)),
          close: Number(close.toFixed(4)),
          volume: volume !== null ? Math.max(0, Math.round(volume)) : 0,
        };
        setLocalCache(
          `live_bar_direct:${orig}`,
          liveBar,
          open ? TTL_LIVE_BAR_OPEN : TTL_LIVE_BAR_POST_CLOSE
        );
      }

      setLocalCache(`quote:${orig}`, quote, open ? TTL_QUOTE_OPEN_TW : TTL_QUOTE_CLOSED);
      resultMap.set(orig, { quote, liveBar });
    }
  } catch {
    // 失敗時由呼叫端退回 FinMind / Yahoo Proxy
  } finally {
    window.clearTimeout(timer);
  }

  return resultMap;
}

function parseFirstOrderBookPrice(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const first = raw.split('_')[0]?.trim();
  if (!first || first === '-') return null;
  const n = Number(first);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * 解析證交所／櫃買官方 MIS 回傳單筆報價：
 * - `z` 為盤中最新成交價；若為 `"-"`（例如集合競價或暫無成交）則依序退回五檔委買、委賣或昨收 `y`
 * - `v` 單位為「張」，乘以 1000 轉成股數以對齊 FinMind 成交量單位
 */
export function parseTwseMisRow(
  row: Record<string, unknown>,
  origSymbol: string,
  open: boolean
): { quote: QuoteItem; liveBar: OHLCVBar | null } | null {
  const prevClose = parseFormattedNumber(row.y);
  const tradePrice = parseFormattedNumber(row.z);
  const bestBid = parseFirstOrderBookPrice(row.b);
  const bestAsk = parseFirstOrderBookPrice(row.a);
  const price =
    tradePrice !== null && tradePrice > 0
      ? tradePrice
      : bestBid ?? bestAsk ?? (prevClose !== null && prevClose > 0 ? prevClose : null);

  if (price === null || price <= 0) return null;

  const openPx = parseFormattedNumber(row.o);
  const highPx = parseFormattedNumber(row.h);
  const lowPx = parseFormattedNumber(row.l);
  const lots = parseFormattedNumber(row.v);
  const volumeShares = lots !== null && lots >= 0 ? Math.round(lots * 1000) : null;

  const change =
    prevClose !== null && prevClose > 0 ? Number((price - prevClose).toFixed(4)) : null;
  const changePct =
    change !== null && prevClose !== null && prevClose > 0
      ? Number(((change / prevClose) * 100).toFixed(2))
      : null;

  const rawDate = String(row.d || '').replace(/\D/g, '');
  const tradeDate =
    rawDate.length === 8
      ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
      : getMarketTodayDateStr('TW');

  const localInfo = lookupLocalSymbolInfo(origSymbol);
  const name =
    localInfo.name !== origSymbol ? localInfo.name : String(row.n || row.nf || origSymbol);

  const quote: QuoteItem = {
    symbol: origSymbol,
    name,
    market: 'TW',
    price: Number(price.toFixed(4)),
    previous_close: prevClose !== null && prevClose > 0 ? Number(prevClose.toFixed(4)) : null,
    change,
    change_percent: changePct,
    volume: volumeShares,
    open: openPx !== null && openPx > 0 ? Number(openPx.toFixed(4)) : null,
    high: highPx !== null && highPx > 0 ? Number(highPx.toFixed(4)) : null,
    low: lowPx !== null && lowPx > 0 ? Number(lowPx.toFixed(4)) : null,
    trade_date: tradeDate,
    currency: 'TWD',
    market_open: open,
    market_status_label: getMarketStatusLabel('TW'),
    source: 'twse-mis-worker',
    stale: false,
    cached_at: null,
    updated_at: new Date().toISOString(),
  };

  let liveBar: OHLCVBar | null = null;
  if (open || isMarketPostOpenSameDay('TW')) {
    const validOpen = openPx !== null && openPx > 0 ? openPx : price;
    const validHigh =
      highPx !== null && highPx > 0 ? Math.max(highPx, validOpen, price) : Math.max(validOpen, price);
    const validLow =
      lowPx !== null && lowPx > 0 ? Math.min(lowPx, validOpen, price) : Math.min(validOpen, price);
    liveBar = {
      time: tradeDate,
      open: Number(validOpen.toFixed(4)),
      high: Number(validHigh.toFixed(4)),
      low: Number(validLow.toFixed(4)),
      close: Number(price.toFixed(4)),
      volume: volumeShares ?? 0,
    };
  }

  return { quote, liveBar };
}

async function fetchTwseMisViaWorker(
  symbols: string[]
): Promise<Map<string, { quote: QuoteItem; liveBar: OHLCVBar | null }>> {
  const resultMap = new Map<string, { quote: QuoteItem; liveBar: OHLCVBar | null }>();
  const workerUrl = getStoredWorkerUrl();
  if (!workerUrl) return resultMap;

  const chToOrig = new Map<string, string>();
  const channels: string[] = [];

  for (const rawSym of symbols) {
    const orig = rawSym.trim().toUpperCase();
    if (detectMarket(orig) !== 'TW') continue;
    const stockId = stripTwSuffix(orig);
    if (!stockId) continue;
    const prefix = orig.endsWith('.TWO') ? 'otc' : 'tse';
    const ch = `${prefix}_${stockId}.tw`;
    if (!chToOrig.has(ch)) {
      chToOrig.set(ch, orig);
      channels.push(ch);
    }
  }

  if (channels.length === 0) return resultMap;

  const open = isMarketOpen('TW');
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(new Error('TWSE Worker 逾時')), 4500);

  try {
    const resp = await fetch(
      `${workerUrl}/twse?ex_ch=${encodeURIComponent(channels.join('|'))}`,
      { method: 'GET', signal: controller.signal }
    );
    if (!resp.ok) return resultMap;

    const json = (await resp.json()) as { msgArray?: Array<Record<string, unknown>> };
    for (const row of json.msgArray ?? []) {
      const ex = String(row.ex || '').trim().toLowerCase();
      const ch = String(row.ch || '').trim().toLowerCase();
      const key = ex && ch ? `${ex}_${ch}` : '';
      const orig = key ? chToOrig.get(key) : undefined;
      if (!orig) continue;

      const parsed = parseTwseMisRow(row, orig, open);
      if (!parsed) continue;

      setLocalCache(`quote:${orig}`, parsed.quote, open ? TTL_QUOTE_OPEN_TW : TTL_QUOTE_CLOSED);
      if (parsed.liveBar) {
        setLocalCache(
          `live_bar_direct:${orig}`,
          parsed.liveBar,
          open ? TTL_LIVE_BAR_OPEN : TTL_LIVE_BAR_POST_CLOSE
        );
      }
      resultMap.set(orig, parsed);
    }
  } catch {
    // Worker 暫時失敗時由呼叫端退回 TradingView / FinMind
  } finally {
    window.clearTimeout(timer);
  }

  return resultMap;
}

async function fetchSingleQuote(symbol: string): Promise<QuoteItem> {
  const norm = symbol.trim().toUpperCase();
  const market = detectMarket(norm);
  const open = isMarketOpen(market);
  const ttl = open
    ? market === 'TW'
      ? TTL_QUOTE_OPEN_TW
      : TTL_QUOTE_OPEN_US
    : TTL_QUOTE_CLOSED;
  const cacheKey = `quote:${norm}`;

  const fresh = getLocalCache<QuoteItem>(cacheKey, false);
  if (fresh.data && fresh.data.price !== null) {
    return {
      ...fresh.data,
      market_open: open,
      market_status_label: getMarketStatusLabel(market),
      stale: false,
    };
  }

  const localInfo = lookupLocalSymbolInfo(norm);

  // 1. 盤中優先嘗試 Yahoo Finance v8（透過 CORS Proxy）取得即時價格
  if (open) {
    try {
      const result = await fetchYahooChart(norm, '5d', '1d');
      const meta = result.meta ?? {};
      const quoteArr = result.indicators?.quote?.[0];
      const closes = (quoteArr?.close ?? []).filter(
        (v): v is number => typeof v === 'number' && Number.isFinite(v)
      );
      const volumes = (quoteArr?.volume ?? []).filter(
        (v): v is number => typeof v === 'number' && Number.isFinite(v)
      );

      const price =
        toFinite(meta.regularMarketPrice) ?? (closes.length > 0 ? closes[closes.length - 1] : null);
      const recentDaily = parseYahooDailyBarsFromResult(result, market);
      const prevClose = extractYahooPrevClose(meta, recentDaily, market);

      if (price !== null) {
        // 順便將本次 Yahoo 5 日 K 線寫入共用快取，減少中欄圖表額外向 CORS Proxy 發送請求
        if (recentDaily.length > 0) {
          setLocalCache(`yahoo_live_5d:${norm}`, recentDaily, TTL_LIVE_BAR_OPEN);
        }

        const latestBar = recentDaily.length > 0 ? recentDaily[recentDaily.length - 1] : null;
        const change =
          prevClose !== null && prevClose > 0 ? Number((price - prevClose).toFixed(4)) : null;
        const changePct =
          change !== null && prevClose !== null && prevClose > 0
            ? Number(((change / prevClose) * 100).toFixed(2))
            : null;

        const item: QuoteItem = {
          symbol: norm,
          name:
            localInfo.name !== norm
              ? localInfo.name
              : String(meta.shortName || meta.longName || norm),
          market,
          price: Number(price.toFixed(4)),
          previous_close: prevClose !== null ? Number(prevClose.toFixed(4)) : null,
          change,
          change_percent: changePct,
          volume:
            toFinite(meta.regularMarketVolume) ??
            (volumes.length > 0 ? volumes[volumes.length - 1] : null),
          open: latestBar?.open ?? null,
          high: latestBar?.high ?? null,
          low: latestBar?.low ?? null,
          trade_date: latestBar?.time ?? getMarketTodayDateStr(market),
          currency: String(meta.currency || (market === 'TW' ? 'TWD' : 'USD')),
          market_open: open,
          market_status_label: getMarketStatusLabel(market),
          source: 'yahoo-cors-proxy',
          stale: false,
          cached_at: null,
          updated_at: new Date().toISOString(),
        };
        setLocalCache(cacheKey, item, ttl);
        return item;
      }
    } catch {
      // 盤中 Proxy 失敗則往下透過 FinMind 直連補齊
    }
  }

  // 2. 休市期間或 Proxy 失敗時：直連 FinMind（台股 TaiwanStockPrice / 美股 USStockPrice）取得最新收盤與漲跌幅
  try {
    const recentBars =
      market === 'TW'
        ? await fetchFinMindTwDailyBars(norm, '14d')
        : await fetchFinMindUsDailyBars(norm, '14d');

    if (recentBars.length > 0) {
      const latest = recentBars[recentBars.length - 1];
      const prev = recentBars.length >= 2 ? recentBars[recentBars.length - 2] : null;
      const change = prev ? Number((latest.close - prev.close).toFixed(4)) : null;
      const changePct =
        change !== null && prev && prev.close > 0
          ? Number(((change / prev.close) * 100).toFixed(2))
          : null;

      const item: QuoteItem = {
        symbol: norm,
        name: localInfo.name,
        market,
        price: latest.close,
        previous_close: prev ? prev.close : null,
        change,
        change_percent: changePct,
        volume: latest.volume,
        currency: market === 'TW' ? 'TWD' : 'USD',
        market_open: open,
        market_status_label: getMarketStatusLabel(market),
        source: 'finmind',
        stale: false,
        cached_at: null,
        updated_at: new Date().toISOString(),
      };
      setLocalCache(cacheKey, item, ttl);
      return item;
    }
  } catch {
    // FinMind 失敗，再試一次 Yahoo Finance
  }

  // 3. 最後再嘗試 Yahoo Finance v8（例如休市冷門股 FinMind 沒收錄時）
  if (!open) {
    try {
      const result = await fetchYahooChart(norm, '5d', '1d');
      const meta = result.meta ?? {};
      const quoteArr = result.indicators?.quote?.[0];
      const closes = (quoteArr?.close ?? []).filter(
        (v): v is number => typeof v === 'number' && Number.isFinite(v)
      );
      const price =
        toFinite(meta.regularMarketPrice) ?? (closes.length > 0 ? closes[closes.length - 1] : null);
      const recentDaily = parseYahooDailyBarsFromResult(result, market);
      const prevClose = extractYahooPrevClose(meta, recentDaily, market);
      if (price !== null) {
        // 順便將本次 Yahoo 5 日 K 線寫入共用快取，減少中欄圖表額外向 CORS Proxy 發送請求
        if (recentDaily.length > 0) {
          setLocalCache(`yahoo_live_5d:${norm}`, recentDaily, TTL_LIVE_BAR_OPEN);
        }

        const change =
          prevClose !== null && prevClose > 0 ? Number((price - prevClose).toFixed(4)) : null;
        const changePct =
          change !== null && prevClose !== null && prevClose > 0
            ? Number(((change / prevClose) * 100).toFixed(2))
            : null;
        const item: QuoteItem = {
          symbol: norm,
          name:
            localInfo.name !== norm
              ? localInfo.name
              : String(meta.shortName || meta.longName || norm),
          market,
          price: Number(price.toFixed(4)),
          previous_close: prevClose !== null ? Number(prevClose.toFixed(4)) : null,
          change,
          change_percent: changePct,
          volume: toFinite(meta.regularMarketVolume),
          currency: String(meta.currency || (market === 'TW' ? 'TWD' : 'USD')),
          market_open: open,
          market_status_label: getMarketStatusLabel(market),
          source: 'yahoo-cors-proxy',
          stale: false,
          cached_at: null,
          updated_at: new Date().toISOString(),
        };
        setLocalCache(cacheKey, item, ttl);
        return item;
      }
    } catch {
      // 忽略
    }
  }

  const stale = getLocalCache<QuoteItem>(cacheKey, true);
  if (stale.data) {
    return {
      ...stale.data,
      market_open: open,
      market_status_label: getMarketStatusLabel(market),
      stale: true,
      cached_at: stale.cachedAt,
    };
  }

  return {
    symbol: norm,
    name: localInfo.name,
    market,
    price: null,
    previous_close: null,
    change: null,
    change_percent: null,
    volume: null,
    currency: market === 'TW' ? 'TWD' : 'USD',
    market_open: open,
    market_status_label: getMarketStatusLabel(market),
    source: 'unavailable',
    stale: true,
    cached_at: null,
    updated_at: new Date().toISOString(),
  };
}

export async function getQuotesPure(symbols: string[]): Promise<QuotesResponse> {
  const unique = Array.from(new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean)));
  const resolved = new Map<string, QuoteItem>();
  const missingUs: string[] = [];
  const missingTw: string[] = [];

  for (const sym of unique) {
    const market = detectMarket(sym);
    const open = isMarketOpen(market);
    const fresh = getLocalCache<QuoteItem>(`quote:${sym}`, false);
    if (fresh.data && fresh.data.price !== null) {
      resolved.set(sym, {
        ...fresh.data,
        market_open: open,
        market_status_label: getMarketStatusLabel(market),
        stale: false,
      });
    } else if (market === 'US') {
      missingUs.push(sym);
    } else {
      missingTw.push(sym);
    }
  }

  const twOpen = isMarketOpen('TW');
  const usOpen = isMarketOpen('US');
  const usExtendedOpen = !usOpen && getUsExtendedSession() !== null;
  const twShouldUseDirect = twOpen || isMarketPostOpenSameDay('TW');
  const hasWorker = Boolean(getStoredWorkerUrl());

  // 平行批次直連：美股走 CNBC Batch Quote；台股有個人 Worker 時優先走官方 MIS（5 秒撮合），否則走 TradingView 掃描
  const [cnbcMap, twDirectMap] = await Promise.all([
    missingUs.length > 0 ? fetchCnbcBatchQuotes(missingUs) : Promise.resolve(new Map()),
    missingTw.length > 0 && twShouldUseDirect
      ? hasWorker
        ? fetchTwseMisViaWorker(missingTw)
        : fetchTradingViewTwBatchQuotes(missingTw)
      : Promise.resolve(new Map()),
  ]);

  for (const [sym, entry] of cnbcMap.entries()) {
    resolved.set(sym, entry.quote);
  }
  for (const [sym, entry] of twDirectMap.entries()) {
    resolved.set(sym, entry.quote);
  }

  // 若有設定 Worker 但部分冷門台股未命中官方 MIS，先以 TradingView 台股掃描補齊
  if (hasWorker && twShouldUseDirect && missingTw.length > 0) {
    const stillMissingTw = missingTw.filter((sym) => !resolved.has(sym));
    if (stillMissingTw.length > 0) {
      const tvFallbackMap = await fetchTradingViewTwBatchQuotes(stillMissingTw);
      for (const [sym, entry] of tvFallbackMap.entries()) {
        resolved.set(sym, entry.quote);
      }
    }
  }

  // 僅對批次直連未涵蓋或休市時段的標的，走單檔 FinMind / Yahoo 備援
  const remaining = unique.filter((sym) => !resolved.has(sym));
  if (remaining.length > 0) {
    const fallbackQuotes = await Promise.all(remaining.map((sym) => fetchSingleQuote(sym)));
    for (const q of fallbackQuotes) {
      resolved.set(q.symbol, q);
    }
  }

  const quotes = unique
    .map((sym) => resolved.get(sym))
    .filter((q): q is QuoteItem => Boolean(q));

  return {
    quotes,
    tw_market_open: twOpen,
    us_market_open: usOpen,
    us_extended_open: usExtendedOpen,
    any_market_open: twOpen || usOpen,
    server_time: new Date().toISOString(),
  };
}

// ========================
// 2. 歷史 K 線（FinMind 歷史日線 + Yahoo 盤中即時 K 棒雙層合成）
// ========================

type YahooChartResultItem = NonNullable<NonNullable<YahooChartResponse['chart']>['result']>[number];

export function parseYahooDailyBarsFromResult(
  result: YahooChartResultItem,
  market: MarketType
): OHLCVBar[] {
  const timestamps = result.timestamp ?? [];
  const q = result.indicators?.quote?.[0];
  const byDate = new Map<string, OHLCVBar>();

  if (q && timestamps.length > 0) {
    for (let i = 0; i < timestamps.length; i++) {
      const o = toFinite(q.open?.[i]);
      const h = toFinite(q.high?.[i]);
      const l = toFinite(q.low?.[i]);
      const c = toFinite(q.close?.[i]);
      const v = toFinite(q.volume?.[i]) ?? 0;
      if (o === null || h === null || l === null || c === null) continue;
      const dateStr = formatDateFromUnix(timestamps[i], market);
      byDate.set(dateStr, {
        time: dateStr,
        open: o,
        high: h,
        low: l,
        close: c,
        volume: v,
      });
    }
  }

  // 若 meta 帶有盤中最新價格與時間，將其折入或補建當日進行中的 K 棒
  const meta = result.meta;
  const metaTime = toFinite(meta?.regularMarketTime);
  const metaPrice = toFinite(meta?.regularMarketPrice);
  if (metaTime !== null && metaTime > 0 && metaPrice !== null && metaPrice > 0) {
    const metaDate = formatDateFromUnix(metaTime, market);
    const dayHigh = toFinite(meta?.regularMarketDayHigh);
    const dayLow = toFinite(meta?.regularMarketDayLow);
    const dayOpen = toFinite(meta?.regularMarketOpen);
    const metaVol = toFinite(meta?.regularMarketVolume);
    const existing = byDate.get(metaDate);

    if (existing) {
      byDate.set(metaDate, {
        time: metaDate,
        open: existing.open,
        high: Math.max(existing.high, dayHigh ?? metaPrice, metaPrice),
        low: Math.min(existing.low, dayLow ?? metaPrice, metaPrice),
        close: metaPrice,
        volume: Math.max(existing.volume, metaVol ?? 0),
      });
    } else {
      const openVal = dayOpen !== null && dayOpen > 0 ? dayOpen : metaPrice;
      byDate.set(metaDate, {
        time: metaDate,
        open: openVal,
        high: Math.max(dayHigh ?? metaPrice, openVal, metaPrice),
        low: Math.min(dayLow ?? metaPrice, openVal, metaPrice),
        close: metaPrice,
        volume: Math.max(0, metaVol ?? 0),
      });
    }
  }

  return sanitizeAndSortBars(Array.from(byDate.values()));
}

export function mergeDailyBars(
  histBars: OHLCVBar[],
  liveBars: OHLCVBar[],
  preferLiveDate?: string
): OHLCVBar[] {
  const byDate = new Map<string, OHLCVBar>();
  for (const hb of histBars) {
    byDate.set(hb.time, hb);
  }
  for (const lb of liveBars) {
    if (!byDate.has(lb.time) || (preferLiveDate && lb.time >= preferLiveDate)) {
      byDate.set(lb.time, lb);
    }
  }
  return sanitizeAndSortBars(Array.from(byDate.values()));
}

async function fetchDirectLiveDailyBar(
  norm: string,
  market: MarketType,
  forceRefresh = false
): Promise<{ bar: OHLCVBar; liveTag: string } | null> {
  const cacheKey = `live_bar_direct:${norm}`;
  const hasWorker = Boolean(getStoredWorkerUrl());
  if (!forceRefresh) {
    const cached = getLocalCache<OHLCVBar>(cacheKey, false);
    if (cached.data && cached.data.close > 0) {
      return {
        bar: cached.data,
        liveTag: market === 'US' ? 'cnbc-live' : hasWorker ? 'twse-worker' : 'tv-live',
      };
    }
  }

  if (market === 'US') {
    const batchMap = await fetchCnbcBatchQuotes([norm]);
    const bar = batchMap.get(norm)?.liveBar ?? null;
    return bar ? { bar, liveTag: 'cnbc-live' } : null;
  }

  if (hasWorker) {
    const misMap = await fetchTwseMisViaWorker([norm]);
    const misBar = misMap.get(norm)?.liveBar ?? null;
    if (misBar) {
      return { bar: misBar, liveTag: 'twse-worker' };
    }
  }

  const tvMap = await fetchTradingViewTwBatchQuotes([norm]);
  const tvBar = tvMap.get(norm)?.liveBar ?? null;
  return tvBar ? { bar: tvBar, liveTag: 'tv-live' } : null;
}

async function fetchYahooRecentDailyBars(
  symbol: string,
  market: MarketType,
  forceRefresh = false
): Promise<OHLCVBar[]> {
  const norm = symbol.trim().toUpperCase();
  const cacheKey = `yahoo_live_5d:${norm}`;
  if (!forceRefresh) {
    const cached = getLocalCache<OHLCVBar[]>(cacheKey, false);
    if (cached.data && cached.data.length > 0) {
      return cached.data;
    }
  }

  const result = await fetchYahooChart(norm, '5d', '1d');
  const bars = parseYahooDailyBarsFromResult(result, market);
  if (bars.length > 0) {
    const ttl = isMarketOpen(market) ? TTL_LIVE_BAR_OPEN : TTL_LIVE_BAR_POST_CLOSE;
    setLocalCache(cacheKey, bars, ttl);
  }
  return bars;
}

async function fetchYahooBars(
  symbol: string,
  market: MarketType,
  timeframe: TimeframeType,
  period: string
): Promise<OHLCVBar[]> {
  const effectiveRange =
    timeframe === '1wk' && period === '2y'
      ? '5y'
      : timeframe === '1mo' && (period === '2y' || period === '5y')
        ? '10y'
        : period;

  const result = await fetchYahooChart(symbol, effectiveRange, timeframe);
  if (timeframe === '1d') {
    return parseYahooDailyBarsFromResult(result, market);
  }

  const timestamps = result.timestamp ?? [];
  const q = result.indicators?.quote?.[0];
  if (!q || timestamps.length === 0) return [];

  const bars: OHLCVBar[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const o = toFinite(q.open?.[i]);
    const h = toFinite(q.high?.[i]);
    const l = toFinite(q.low?.[i]);
    const c = toFinite(q.close?.[i]);
    const v = toFinite(q.volume?.[i]) ?? 0;
    if (o === null || h === null || l === null || c === null) continue;
    bars.push({
      time: formatDateFromUnix(timestamps[i], market),
      open: o,
      high: h,
      low: l,
      close: c,
      volume: v,
    });
  }
  return sanitizeAndSortBars(bars);
}

export async function getOHLCVPure(
  symbol: string,
  timeframe: TimeframeType = '1d',
  period = '2y',
  options?: { forceRefresh?: boolean }
): Promise<OHLCVResponse> {
  const norm = symbol.trim().toUpperCase();
  const market = detectMarket(norm);
  const open = isMarketOpen(market);
  const postOpenSameDay = isMarketPostOpenSameDay(market);
  const forceRefresh = Boolean(options?.forceRefresh);
  const cacheKey = `ohlcv:${norm}:${timeframe}:${period}`;

  if (forceRefresh) {
    removeLocalCache(`quote:${norm}`);
    removeLocalCache(`live_bar_direct:${norm}`);
  } else {
    const fresh = getLocalCache<OHLCVResponse>(cacheKey, false);
    if (fresh.data && fresh.data.bars.length > 0) {
      return { ...fresh.data, stale: false };
    }
  }

  const localInfo = lookupLocalSymbolInfo(norm);
  const effectivePeriod =
    timeframe === '1wk' ? '5y' : timeframe === '1mo' ? '10y' : period;
  const histCacheKey = `hist_daily:${norm}:${effectivePeriod}`;

  let histDaily: OHLCVBar[] = [];
  let source = 'finmind';

  // 第一層：優先取得 FinMind 歷史日線（免 CORS Proxy、穩定快速，並長效快取）
  if (!forceRefresh) {
    const cachedHist = getLocalCache<OHLCVBar[]>(histCacheKey, false);
    if (cachedHist.data && cachedHist.data.length > 0) {
      histDaily = cachedHist.data;
    }
  }

  if (histDaily.length === 0) {
    try {
      const daily =
        market === 'TW'
          ? await fetchFinMindTwDailyBars(norm, effectivePeriod)
          : await fetchFinMindUsDailyBars(norm, effectivePeriod);
      if (daily.length > 0) {
        histDaily = daily;
        source = 'finmind';
        setLocalCache(
          histCacheKey,
          histDaily,
          open ? TTL_HIST_DAILY_OPEN : TTL_HIST_DAILY_CLOSED
        );
      }
    } catch {
      // FinMind 失敗則退回 Yahoo Finance
    }
  }

  // 若 FinMind 未收錄該標的，改由 Yahoo Finance 抓取完整歷史日線
  if (histDaily.length === 0) {
    try {
      histDaily = await fetchYahooBars(norm, market, '1d', effectivePeriod);
      source = 'yahoo-finance';
    } catch (err) {
      const stale = getLocalCache<OHLCVResponse>(cacheKey, true);
      if (stale.data && stale.data.bars.length > 0) {
        return { ...stale.data, stale: true, cached_at: stale.cachedAt };
      }
      throw err;
    }
  }

  // 第二層：盤中或剛收盤空窗期，優先透過 CNBC / TradingView 直連疊加當日即時 K 棒（免慢速 Proxy）
  const todayStr = getMarketTodayDateStr(market);
  const latestHistDate = histDaily[histDaily.length - 1]?.time ?? '';
  const needsLiveOverlay =
    open ||
    (postOpenSameDay && latestHistDate < todayStr) ||
    (forceRefresh && postOpenSameDay);

  let mergedDaily = histDaily;
  let isLive = false;

  if (needsLiveOverlay) {
    let overlaid = false;
    try {
      const directResult = await fetchDirectLiveDailyBar(norm, market, forceRefresh);
      if (directResult) {
        const merged = mergeDailyBars(histDaily, [directResult.bar], open ? todayStr : undefined);
        const latestMergedDate = merged[merged.length - 1]?.time ?? '';
        if (merged.length > histDaily.length || latestMergedDate >= todayStr) {
          source = source === 'finmind' ? `finmind+${directResult.liveTag}` : source;
          isLive = open && latestMergedDate === todayStr;
        }
        mergedDaily = merged;
        overlaid = true;
      }
    } catch {
      // 直連失敗則往下退回 Yahoo CORS Proxy
    }

    if (!overlaid) {
      try {
        const liveBars = await fetchYahooRecentDailyBars(norm, market, forceRefresh);
        if (liveBars.length > 0) {
          const merged = mergeDailyBars(histDaily, liveBars, open ? todayStr : undefined);
          const latestMergedDate = merged[merged.length - 1]?.time ?? '';
          if (merged.length > histDaily.length || latestMergedDate >= todayStr) {
            source = source === 'finmind' ? 'finmind+yahoo-live' : source;
            isLive = open && latestMergedDate === todayStr;
          }
          mergedDaily = merged;
        }
      } catch {
        // Yahoo 暫時失敗時仍保留既有歷史日線，不中斷看盤
      }
    }
  }

  const bars = resampleBars(mergedDaily, timeframe);
  const nowIso = new Date().toISOString();
  const payload: OHLCVResponse = {
    symbol: norm,
    name: localInfo.name,
    market,
    timeframe,
    bars,
    source,
    stale: false,
    cached_at: null,
    is_live: isLive,
    updated_at: nowIso,
  };

  if (bars.length > 0) {
    const latestBarDate = mergedDaily[mergedDaily.length - 1]?.time ?? '';
    const ttl = open
      ? TTL_LIVE_BAR_OPEN
      : postOpenSameDay && latestBarDate < todayStr
        ? TTL_LIVE_BAR_POST_CLOSE
        : TTL_HIST_DAILY_CLOSED;
    setLocalCache(cacheKey, payload, ttl);
  }
  return payload;
}

// ========================
// 3. 基本面數據（TradingView Scanner 直連主引擎 + FinMind 台股互補 + 52 週 K 線備援）
// ========================

const TV_FUNDAMENTAL_COLUMNS = [
  'name',
  'type',
  'price_earnings_ttm',
  'earnings_per_share_diluted_ttm',
  'earnings_per_share_basic_ttm',
  'earnings_per_share_forecast_next_fy',
  'market_cap_basic',
  'total_revenue_yoy_growth_ttm',
  'total_revenue_yoy_growth_fq',
  'dividends_yield_current',
  'price_52_week_high',
  'price_52_week_low',
  'sector',
  'industry',
  'currency',
  'close',
] as const;

export interface ParsedTvFundamentals {
  peRatio: number | null;
  forwardPe: number | null;
  eps: number | null;
  marketCap: number | null;
  revenueGrowth: number | null;
  dividendYield: number | null;
  high52: number | null;
  low52: number | null;
  sector: string | null;
  industry: string | null;
  currency: string;
}

export function parseTradingViewFundamentalsRow(
  cols: Array<unknown>,
  market: MarketType
): ParsedTvFundamentals {
  const peRaw = toFinite(cols[2]);
  const peRatio = peRaw !== null && peRaw > 0 ? peRaw : null;

  // 保留負數 EPS（虧損公司亦需真實呈現）
  const eps = toFinite(cols[3]) ?? toFinite(cols[4]);

  const epsFwd = toFinite(cols[5]);
  const closePx = toFinite(cols[15]);
  const forwardPe =
    epsFwd !== null && epsFwd > 0 && closePx !== null && closePx > 0
      ? Number((closePx / epsFwd).toFixed(2))
      : null;

  const capRaw = toFinite(cols[6]);
  const marketCap = capRaw !== null && capRaw > 0 ? capRaw : null;

  // TradingView 回傳百分比數值（例如 93.33 代表 +93.33%），需轉為小數供 formatPercent(isDecimal: true) 使用
  const revRaw = toFinite(cols[7]) ?? toFinite(cols[8]);
  const revenueGrowth = revRaw !== null ? Number((revRaw / 100).toFixed(4)) : null;

  const divRaw = toFinite(cols[9]);
  const dividendYield =
    divRaw !== null && divRaw >= 0 ? Number((divRaw / 100).toFixed(6)) : null;

  const high52Raw = toFinite(cols[10]);
  const low52Raw = toFinite(cols[11]);
  const high52 = high52Raw !== null && high52Raw > 0 ? high52Raw : null;
  const low52 = low52Raw !== null && low52Raw > 0 ? low52Raw : null;

  const sector = typeof cols[12] === 'string' && cols[12].trim() ? cols[12].trim() : null;
  const industry = typeof cols[13] === 'string' && cols[13].trim() ? cols[13].trim() : null;
  const currency =
    typeof cols[14] === 'string' && cols[14].trim()
      ? cols[14].trim().toUpperCase()
      : market === 'TW'
        ? 'TWD'
        : 'USD';

  return {
    peRatio,
    forwardPe,
    eps,
    marketCap,
    revenueGrowth,
    dividendYield,
    high52,
    low52,
    sector,
    industry,
    currency,
  };
}

async function fetchTradingViewFundamentals(
  symbol: string,
  market: MarketType
): Promise<ParsedTvFundamentals | null> {
  const norm = symbol.trim().toUpperCase();
  const controller = new AbortController();
  const timer = window.setTimeout(
    () => controller.abort(new Error('TradingView 基本面逾時')),
    4500
  );

  try {
    if (market === 'TW') {
      const stockId = stripTwSuffix(norm);
      if (!stockId) return null;
      const tickers = norm.endsWith('.TWO')
        ? [`TPEX:${stockId}`, `TWSE:${stockId}`]
        : [`TWSE:${stockId}`, `TPEX:${stockId}`];

      const resp = await fetch('https://scanner.tradingview.com/taiwan/scan', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'text/plain;charset=UTF-8',
        },
        body: JSON.stringify({
          symbols: { tickers },
          columns: TV_FUNDAMENTAL_COLUMNS,
        }),
      });
      if (!resp.ok) return null;
      const json = (await resp.json()) as {
        data?: Array<{ s?: string; d?: Array<unknown> }>;
      };
      const entries = json.data ?? [];
      if (entries.length === 0) return null;
      const preferredPrefix = norm.endsWith('.TWO') ? 'TPEX:' : 'TWSE:';
      const matched =
        entries.find((e) => String(e.s || '').toUpperCase().startsWith(preferredPrefix)) ??
        entries[0];
      if (!Array.isArray(matched?.d) || matched.d.length < TV_FUNDAMENTAL_COLUMNS.length) {
        return null;
      }
      return parseTradingViewFundamentalsRow(matched.d, market);
    }

    // 美股：Yahoo 連字號類別股（如 BRK-B）轉為 TradingView 點號（BRK.B）
    const tvName = /^[A-Z0-9]+-[A-Z]$/.test(norm) ? norm.replace('-', '.') : norm;
    const resp = await fetch('https://scanner.tradingview.com/america/scan', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'text/plain;charset=UTF-8',
      },
      body: JSON.stringify({
        filter: [{ left: 'name', operation: 'equal', right: tvName }],
        columns: TV_FUNDAMENTAL_COLUMNS,
        sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
        range: [0, 5],
      }),
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      data?: Array<{ s?: string; d?: Array<unknown> }>;
    };
    const entries = json.data ?? [];
    if (entries.length === 0) return null;

    const mainExchangeRe = /^(NASDAQ|NYSE|AMEX|ARCA):/;
    const matched =
      entries.find(
        (e) =>
          mainExchangeRe.test(String(e.s || '').toUpperCase()) &&
          String(e.d?.[0] || '').toUpperCase() === tvName
      ) ?? entries[0];
    if (!Array.isArray(matched?.d) || matched.d.length < TV_FUNDAMENTAL_COLUMNS.length) {
      return null;
    }
    return parseTradingViewFundamentalsRow(matched.d, market);
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchFinMindRevenueYoY(symbol: string): Promise<number | null> {
  try {
    const stockId = stripTwSuffix(symbol);
    const start = new Date(Date.now() - 520 * 86400 * 1000).toISOString().slice(0, 10);
    const url = `https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockMonthRevenue&data_id=${encodeURIComponent(
      stockId
    )}&start_date=${encodeURIComponent(start)}`;
    const { data } = await fetchJsonWithCorsFallback<FinMindResponse>(url, {
      allowDirectFirst: true,
      timeoutMs: 6000,
    });
    if (data.status !== 200 || !Array.isArray(data.data) || data.data.length === 0) {
      return null;
    }
    const byYm = new Map<string, number>();
    let maxYm = '';
    for (const row of data.data) {
      const yr = Number(row.revenue_year);
      const mo = Number(row.revenue_month);
      const rev = toFinite(row.revenue);
      if (!Number.isFinite(yr) || !Number.isFinite(mo) || rev === null || rev <= 0) continue;
      const key = `${yr}-${String(mo).padStart(2, '0')}`;
      byYm.set(key, rev);
      if (key > maxYm) maxYm = key;
    }
    if (!maxYm) return null;
    const [yrStr, moStr] = maxYm.split('-');
    const prevKey = `${Number(yrStr) - 1}-${moStr}`;
    const latest = byYm.get(maxYm);
    const prev = byYm.get(prevKey);
    if (latest && prev && prev > 0) {
      return Number(((latest - prev) / prev).toFixed(4));
    }
  } catch {
    // 忽略失敗
  }
  return null;
}

async function fetchFinMindPER(symbol: string): Promise<{ pe: number | null; divYield: number | null }> {
  try {
    const stockId = stripTwSuffix(symbol);
    const start = new Date(Date.now() - 20 * 86400 * 1000).toISOString().slice(0, 10);
    const url = `https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockPER&data_id=${encodeURIComponent(
      stockId
    )}&start_date=${encodeURIComponent(start)}`;
    const { data } = await fetchJsonWithCorsFallback<FinMindResponse>(url, {
      allowDirectFirst: true,
      timeoutMs: 6000,
    });
    if (data.status === 200 && Array.isArray(data.data) && data.data.length > 0) {
      const latest = data.data[data.data.length - 1];
      const pe = toFinite(latest.PER);
      const dy = toFinite(latest.dividend_yield);
      return {
        pe: pe !== null && pe > 0 ? pe : null,
        divYield: dy !== null && dy >= 0 ? Number((dy / 100).toFixed(6)) : null,
      };
    }
  } catch {
    // 忽略失敗
  }
  return { pe: null, divYield: null };
}

/** 從 FinMind 抓台股近 4 季 EPS 加總 */
async function fetchFinMindEps(symbol: string): Promise<number | null> {
  try {
    const stockId = stripTwSuffix(symbol);
    const start = new Date(Date.now() - 480 * 86400 * 1000).toISOString().slice(0, 10);
    const url = `https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockFinancialStatements&data_id=${encodeURIComponent(
      stockId
    )}&start_date=${encodeURIComponent(start)}`;
    const { data } = await fetchJsonWithCorsFallback<FinMindResponse>(url, {
      allowDirectFirst: true,
      timeoutMs: 6000,
    });
    if (data.status !== 200 || !Array.isArray(data.data)) return null;
    const epsByDate = new Map<string, number>();
    for (const row of data.data) {
      if (row.type === 'EPS') {
        const dt = String(row.date || '').slice(0, 10);
        const val = toFinite(row.value);
        if (dt && val !== null) epsByDate.set(dt, val);
      }
    }
    const sortedDates = Array.from(epsByDate.keys()).sort();
    const recent4 = sortedDates.slice(-4);
    if (recent4.length === 0) return null;
    const sum = recent4.reduce((acc, dt) => acc + (epsByDate.get(dt) ?? 0), 0);
    return Number(sum.toFixed(2));
  } catch {
    return null;
  }
}

export async function getFundamentalsPure(
  symbol: string,
  options?: { forceRefresh?: boolean }
): Promise<FundamentalData> {
  const norm = symbol.trim().toUpperCase();
  const market = detectMarket(norm);
  const cacheKey = `fundamentals_v2:${norm}`;
  const forceRefresh = Boolean(options?.forceRefresh);

  if (forceRefresh) {
    removeLocalCache(cacheKey);
  } else {
    const fresh = getLocalCache<FundamentalData>(cacheKey, false);
    if (fresh.data) {
      return { ...fresh.data, stale: false };
    }
  }

  const localInfo = lookupLocalSymbolInfo(norm);

  let peRatio: number | null = null;
  let forwardPe: number | null = null;
  let eps: number | null = null;
  let marketCap: number | null = null;
  let revenueGrowth: number | null = null;
  let dividendYield: number | null = null;
  let high52: number | null = null;
  let low52: number | null = null;
  let sector: string | null = null;
  let industry: string | null = null;
  let currency = market === 'TW' ? 'TWD' : 'USD';
  const name = localInfo.name;
  let source = market === 'TW' ? 'tradingview' : 'tradingview';
  let gotTv = false;
  let gotAnyRemote = false;

  // 1. 主引擎（台美股共用）：瀏覽器直連 TradingView Scanner API 一次補齊 10 項核心基本面
  const tvFund = await fetchTradingViewFundamentals(norm, market);
  if (tvFund) {
    gotTv = true;
    gotAnyRemote = true;
    peRatio = tvFund.peRatio;
    forwardPe = tvFund.forwardPe;
    eps = tvFund.eps;
    marketCap = tvFund.marketCap;
    revenueGrowth = tvFund.revenueGrowth;
    dividendYield = tvFund.dividendYield;
    high52 = tvFund.high52;
    low52 = tvFund.low52;
    sector = tvFund.sector;
    industry = tvFund.industry;
    currency = tvFund.currency;
  }

  // 2. 台股缺欄互補：僅當 TradingView 缺漏 PE / EPS / 營收 YoY / 殖利率時才向 FinMind 補齊
  if (market === 'TW') {
    const needRev = revenueGrowth === null;
    const needPer = peRatio === null || dividendYield === null;
    const needEps = eps === null;
    if (needRev || needPer || needEps) {
      const [fmRev, fmPer, fmEps] = await Promise.all([
        needRev ? fetchFinMindRevenueYoY(norm) : Promise.resolve(null),
        needPer ? fetchFinMindPER(norm) : Promise.resolve({ pe: null, divYield: null }),
        needEps ? fetchFinMindEps(norm) : Promise.resolve(null),
      ]);
      let filledByFinMind = false;
      if (fmRev !== null) {
        revenueGrowth = fmRev;
        filledByFinMind = true;
      }
      if (peRatio === null && fmPer.pe !== null) {
        peRatio = fmPer.pe;
        filledByFinMind = true;
      }
      if (dividendYield === null && fmPer.divYield !== null) {
        dividendYield = fmPer.divYield;
        filledByFinMind = true;
      }
      if (eps === null && fmEps !== null) {
        eps = fmEps;
        filledByFinMind = true;
      }
      if (filledByFinMind) {
        gotAnyRemote = true;
        source = gotTv ? 'tradingview+finmind' : 'finmind';
      }
    }
  }

  // 3. 52 週高低備援：僅在主引擎缺漏時由近 1 年 K 線補算
  if (high52 === null || low52 === null) {
    try {
      const oneYearRes = await getOHLCVPure(norm, '1d', '1y');
      const cutoff = new Date(Date.now() - 365 * 86400 * 1000).toISOString().slice(0, 10);
      const yearBars = oneYearRes.bars.filter((b) => b.time >= cutoff);
      if (yearBars.length > 0) {
        gotAnyRemote = true;
        high52 = high52 ?? Math.max(...yearBars.map((b) => b.high));
        low52 = low52 ?? Math.min(...yearBars.map((b) => b.low));
        if (!gotTv && source === 'tradingview') {
          source = 'kline';
        }
      }
    } catch {
      // 忽略
    }
  }

  // 4. 最後退路：僅當 4 大核心指標全部仍為 null 時，才嘗試 Yahoo quoteSummary
  const hasCoreMetrics =
    peRatio !== null || eps !== null || marketCap !== null || revenueGrowth !== null;
  if (!hasCoreMetrics) {
    try {
      const qsUrl = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
        norm
      )}?modules=summaryDetail,defaultKeyStatistics,financialData,price,assetProfile`;
      const { data } = await fetchJsonWithCorsFallback<{
        quoteSummary?: { result?: Array<Record<string, Record<string, unknown>>> };
      }>(qsUrl, { timeoutMs: 3500 });
      const res = data.quoteSummary?.result?.[0];
      if (res) {
        gotAnyRemote = true;
        source = market === 'TW' && gotTv ? 'tradingview+yahoo' : 'yahoo-finance';
        const sd = res.summaryDetail ?? {};
        const ks = res.defaultKeyStatistics ?? {};
        const fd = res.financialData ?? {};
        const pr = res.price ?? {};
        const ap = res.assetProfile ?? {};

        peRatio = peRatio ?? toFinite(sd.trailingPE);
        forwardPe = forwardPe ?? toFinite(sd.forwardPE) ?? toFinite(ks.forwardPE);
        eps = eps ?? toFinite(ks.trailingEps);
        marketCap = marketCap ?? toFinite(pr.marketCap) ?? toFinite(sd.marketCap);
        revenueGrowth = revenueGrowth ?? toFinite(fd.revenueGrowth);
        dividendYield =
          dividendYield ?? toFinite(sd.trailingAnnualDividendYield) ?? toFinite(sd.dividendYield);
        high52 = high52 ?? toFinite(sd.fiftyTwoWeekHigh);
        low52 = low52 ?? toFinite(sd.fiftyTwoWeekLow);
        sector = sector ?? (typeof ap.sector === 'string' ? ap.sector : null);
        industry = industry ?? (typeof ap.industry === 'string' ? ap.industry : null);
      }
    } catch {
      // Yahoo 失敗時仍保留既有保底資料
    }
  }

  if (!gotAnyRemote) {
    const stale = getLocalCache<FundamentalData>(cacheKey, true);
    if (stale.data) {
      return { ...stale.data, stale: true, cached_at: stale.cachedAt };
    }
  }

  const payload: FundamentalData = {
    symbol: norm,
    name,
    market,
    currency,
    pe_ratio: peRatio !== null ? Number(peRatio.toFixed(2)) : null,
    forward_pe: forwardPe !== null ? Number(forwardPe.toFixed(2)) : null,
    eps: eps !== null ? Number(eps.toFixed(2)) : null,
    market_cap: marketCap,
    revenue_growth: revenueGrowth,
    dividend_yield: dividendYield,
    fifty_two_week_high: high52 !== null ? Number(high52.toFixed(2)) : null,
    fifty_two_week_low: low52 !== null ? Number(low52.toFixed(2)) : null,
    sector,
    industry,
    source,
    stale: false,
    cached_at: null,
  };

  const finalHasCore =
    payload.pe_ratio !== null ||
    payload.eps !== null ||
    payload.market_cap !== null ||
    payload.revenue_growth !== null;

  if (finalHasCore) {
    setLocalCache(cacheKey, payload, TTL_FUNDAMENTALS);
  } else if (gotAnyRemote) {
    // 僅取得 52 週或 ETF 基礎資料時，僅短暫快取 2 分鐘，避免鎖死缺值畫面
    setLocalCache(cacheKey, payload, TTL_FUNDAMENTALS_EMPTY);
  }
  return payload;
}

// ========================
// 4. 財經新聞摘要（Google News RSS + Yahoo Finance RSS）
// ========================

function stripHtmlTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRssXml(xmlText: string, sourceTag: string): NewsItem[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'text/xml');
  const itemNodes = Array.from(doc.querySelectorAll('item'));
  const items: NewsItem[] = [];

  for (const node of itemNodes.slice(0, 10)) {
    const rawTitle = node.querySelector('title')?.textContent?.trim() ?? '';
    const link = node.querySelector('link')?.textContent?.trim() ?? '';
    const pubDateRaw = node.querySelector('pubDate')?.textContent?.trim() ?? '';
    const sourceNode = node.querySelector('source')?.textContent?.trim() ?? '';
    const descRaw = node.querySelector('description')?.textContent?.trim() ?? '';

    if (!rawTitle || !link) continue;

    let title = rawTitle;
    let publisher = sourceNode;
    if (!publisher && rawTitle.includes(' - ')) {
      const idx = rawTitle.lastIndexOf(' - ');
      title = rawTitle.slice(0, idx).trim();
      publisher = rawTitle.slice(idx + 3).trim();
    }

    const parsedDate = pubDateRaw ? new Date(pubDateRaw) : new Date();
    const publishedAt = Number.isNaN(parsedDate.getTime())
      ? new Date().toISOString()
      : parsedDate.toISOString();

    items.push({
      title,
      publisher: publisher || (sourceTag === 'yahoo_rss' ? 'Yahoo Finance' : '財經新聞'),
      link,
      published_at: publishedAt,
      summary: stripHtmlTags(descRaw).slice(0, 140),
      source: sourceTag,
    });
  }
  return items;
}

export async function getNewsPure(symbol: string): Promise<NewsResponse> {
  const norm = symbol.trim().toUpperCase();
  const market = detectMarket(norm);
  const cacheKey = `news:${norm}`;

  const fresh = getLocalCache<NewsResponse>(cacheKey, false);
  if (fresh.data && fresh.data.items.length > 0) {
    return { ...fresh.data, stale: false };
  }

  const localInfo = lookupLocalSymbolInfo(norm);
  const keyword =
    market === 'TW'
      ? `${localInfo.name !== norm ? localInfo.name : ''} ${stripTwSuffix(norm)} 股票`.trim()
      : `${norm} stock`;

  const rssUrl =
    market === 'TW'
      ? `https://news.google.com/rss/search?q=${encodeURIComponent(keyword)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`
      : `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(norm)}&region=US&lang=en-US`;

  try {
    const { text } = await fetchTextWithCorsFallback(rssUrl, { timeoutMs: 4500 });
    let items = parseRssXml(text, market === 'TW' ? 'google_rss' : 'yahoo_rss');

    if (items.length === 0 && market === 'US') {
      const fallbackUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(
        `${norm} stock`
      )}&hl=en-US&gl=US&ceid=US:en`;
      const fallback = await fetchTextWithCorsFallback(fallbackUrl, { timeoutMs: 4500 });
      items = parseRssXml(fallback.text, 'google_rss');
    }

    const payload: NewsResponse = {
      symbol: norm,
      items: items.slice(0, 10),
      stale: false,
      cached_at: null,
    };
    if (payload.items.length > 0) {
      setLocalCache(cacheKey, payload, TTL_NEWS);
    }
    return payload;
  } catch {
    const stale = getLocalCache<NewsResponse>(cacheKey, true);
    if (stale.data) {
      return { ...stale.data, stale: true, cached_at: stale.cachedAt };
    }
    return {
      symbol: norm,
      items: [],
      stale: true,
      cached_at: null,
    };
  }
}
