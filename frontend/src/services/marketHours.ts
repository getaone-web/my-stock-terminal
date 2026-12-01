import type { ExtendedSessionType, MarketType } from '../types/market';

export function detectMarket(symbol: string): MarketType {
  const upper = symbol.trim().toUpperCase();
  if (upper.endsWith('.TW') || upper.endsWith('.TWO')) return 'TW';
  if (/^\d{4,6}[A-Z]?$/.test(upper)) return 'TW';
  return 'US';
}

export function stripTwSuffix(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  if (upper.endsWith('.TWO')) return upper.slice(0, -4);
  if (upper.endsWith('.TW')) return upper.slice(0, -3);
  return upper;
}

function getZonedClock(timeZone: string, now = new Date()): {
  weekday: string;
  minutes: number;
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  let weekday = 'Mon';
  let hour = 0;
  let minute = 0;
  for (const p of parts) {
    if (p.type === 'weekday') weekday = p.value;
    if (p.type === 'hour') hour = Number(p.value) % 24;
    if (p.type === 'minute') minute = Number(p.value);
  }
  return { weekday, minutes: hour * 60 + minute };
}

export function isMarketOpen(market: MarketType, now = new Date()): boolean {
  if (market === 'TW') {
    const { weekday, minutes } = getZonedClock('Asia/Taipei', now);
    if (weekday === 'Sat' || weekday === 'Sun') return false;
    // 09:00 ~ 13:35
    return minutes >= 9 * 60 && minutes <= 13 * 60 + 35;
  }

  const { weekday, minutes } = getZonedClock('America/New_York', now);
  if (weekday === 'Sat' || weekday === 'Sun') return false;
  // 09:30 ~ 16:05（含盤後延遲緩衝）
  return minutes >= 9 * 60 + 30 && minutes <= 16 * 60 + 5;
}

/** 判斷目前是否處於美股盤前（04:00~09:30 NY）或盤後（16:05~20:00 NY）交易時段 */
export function getUsExtendedSession(now = new Date()): ExtendedSessionType | null {
  const { weekday, minutes } = getZonedClock('America/New_York', now);
  if (weekday === 'Sat' || weekday === 'Sun') return null;
  if (minutes >= 4 * 60 && minutes < 9 * 60 + 30) {
    return 'PRE_MKT';
  }
  if (minutes > 16 * 60 + 5 && minutes <= 20 * 60) {
    return 'POST_MKT';
  }
  return null;
}

export function getMarketStatusLabel(market: MarketType, now = new Date()): string {
  const open = isMarketOpen(market, now);
  if (market === 'TW') {
    return open ? '台股盤中' : '台股休市中';
  }
  if (open) return '美股盤中';
  const ext = getUsExtendedSession(now);
  if (ext === 'PRE_MKT') return '美股盤前';
  if (ext === 'POST_MKT') return '美股盤後';
  return '美股休市中';
}

export function getMarketTodayDateStr(market: MarketType, now = new Date()): string {
  const tz = market === 'TW' ? 'Asia/Taipei' : 'America/New_York';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const y = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

/** 判斷是否為該市場週一至週五且已過當日開盤時間（涵蓋盤中與剛收盤但盤後資料庫尚未更新的空窗期） */
export function isMarketPostOpenSameDay(market: MarketType, now = new Date()): boolean {
  const tz = market === 'TW' ? 'Asia/Taipei' : 'America/New_York';
  const { weekday, minutes } = getZonedClock(tz, now);
  if (weekday === 'Sat' || weekday === 'Sun') return false;
  if (market === 'TW') {
    return minutes >= 9 * 60;
  }
  return minutes >= 9 * 60 + 30;
}
