import type { MarketType } from '../types/market';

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

export function getMarketStatusLabel(market: MarketType, now = new Date()): string {
  const open = isMarketOpen(market, now);
  if (market === 'TW') {
    return open ? '台股盤中' : '台股休市中';
  }
  return open ? '美股盤中' : '美股休市中';
}
