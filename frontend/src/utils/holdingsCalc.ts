import type {
  HoldingPosition,
  MarketType,
  QuoteItem,
  WatchlistItem,
} from '../types/market';
import { detectMarket } from '../services/marketHours';

export interface HoldingMetrics {
  totalCost: number;
  marketValue: number | null;
  unrealizedPnl: number | null;
  roiPercent: number | null;
}

export interface HoldingSummaryEntry {
  holding: HoldingPosition;
  market: MarketType;
  name: string;
  currentPrice: number | null;
  metrics: HoldingMetrics;
}

export interface MarketPortfolioSummary {
  market: MarketType;
  count: number;
  totalCost: number;
  marketValue: number | null;
  unrealizedPnl: number | null;
  roiPercent: number | null;
  entries: HoldingSummaryEntry[];
}

export interface PortfolioSummary {
  tw: MarketPortfolioSummary;
  us: MarketPortfolioSummary;
  totalCount: number;
}

export function computeHoldingMetrics(
  holding: HoldingPosition,
  currentPrice: number | null
): HoldingMetrics {
  const shares = Number.isFinite(holding.shares) && holding.shares > 0 ? holding.shares : 0;
  const avgCost = Number.isFinite(holding.avg_cost) && holding.avg_cost > 0 ? holding.avg_cost : 0;
  const totalCost = shares * avgCost;

  if (
    currentPrice === null ||
    !Number.isFinite(currentPrice) ||
    currentPrice <= 0 ||
    shares <= 0 ||
    avgCost <= 0
  ) {
    return {
      totalCost,
      marketValue: null,
      unrealizedPnl: null,
      roiPercent: null,
    };
  }

  const marketValue = shares * currentPrice;
  const unrealizedPnl = marketValue - totalCost;
  const roiPercent = totalCost > 0 ? (unrealizedPnl / totalCost) * 100 : null;

  return {
    totalCost,
    marketValue,
    unrealizedPnl,
    roiPercent,
  };
}

export function computePortfolioSummary(
  holdingsMap: Record<string, HoldingPosition> | undefined,
  watchlistItems: WatchlistItem[],
  quotesMap: Map<string, QuoteItem>
): PortfolioSummary {
  const itemMap = new Map<string, WatchlistItem>();
  for (const item of watchlistItems) {
    itemMap.set(item.symbol, item);
  }

  const buildBucket = (market: MarketType): MarketPortfolioSummary => ({
    market,
    count: 0,
    totalCost: 0,
    marketValue: 0,
    unrealizedPnl: 0,
    roiPercent: null,
    entries: [],
  });

  const tw = buildBucket('TW');
  const us = buildBucket('US');
  let twMissingPrice = false;
  let usMissingPrice = false;

  for (const [sym, holding] of Object.entries(holdingsMap ?? {})) {
    if (!holding || !Number.isFinite(holding.shares) || holding.shares <= 0) continue;
    const item = itemMap.get(sym);
    const quote = quotesMap.get(sym);
    const market = item?.market ?? quote?.market ?? detectMarket(sym);
    const currentPrice = quote?.price ?? null;
    const metrics = computeHoldingMetrics(holding, currentPrice);
    const name = quote?.name || item?.name || sym;

    const bucket = market === 'TW' ? tw : us;
    bucket.count += 1;
    bucket.totalCost += metrics.totalCost;
    if (metrics.marketValue !== null && metrics.unrealizedPnl !== null) {
      bucket.marketValue = (bucket.marketValue ?? 0) + metrics.marketValue;
      bucket.unrealizedPnl = (bucket.unrealizedPnl ?? 0) + metrics.unrealizedPnl;
    } else {
      if (market === 'TW') twMissingPrice = true;
      else usMissingPrice = true;
    }

    bucket.entries.push({
      holding,
      market,
      name,
      currentPrice,
      metrics,
    });
  }

  const finalizeBucket = (bucket: MarketPortfolioSummary, missingPrice: boolean) => {
    bucket.entries.sort((a, b) => a.holding.symbol.localeCompare(b.holding.symbol));
    if (bucket.count === 0) {
      bucket.marketValue = null;
      bucket.unrealizedPnl = null;
      bucket.roiPercent = null;
      return;
    }
    if (missingPrice && bucket.marketValue === 0) {
      bucket.marketValue = null;
      bucket.unrealizedPnl = null;
      bucket.roiPercent = null;
      return;
    }
    if (bucket.unrealizedPnl !== null && bucket.totalCost > 0) {
      bucket.roiPercent = (bucket.unrealizedPnl / bucket.totalCost) * 100;
    }
  };

  finalizeBucket(tw, twMissingPrice);
  finalizeBucket(us, usMissingPrice);

  return {
    tw,
    us,
    totalCount: tw.count + us.count,
  };
}

export function formatHoldingQuantity(shares: number, market: MarketType): string {
  if (!Number.isFinite(shares) || shares <= 0) return '0 股';
  if (market === 'TW') {
    if (shares >= 1000 && shares % 1000 === 0) {
      return `${(shares / 1000).toLocaleString('zh-TW')} 張`;
    }
    if (shares >= 1000) {
      const lots = Number((shares / 1000).toFixed(2));
      return `${lots} 張 (${Math.round(shares).toLocaleString('en-US')} 股)`;
    }
    return `${Math.round(shares).toLocaleString('en-US')} 股`;
  }
  const rounded = Number(shares.toFixed(4));
  return `${rounded.toLocaleString('en-US', { maximumFractionDigits: 4 })} 股`;
}

export function formatCurrencyAmount(
  amount: number | null | undefined,
  market: MarketType,
  signed = false
): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return '—';
  const sign = signed ? (amount > 0 ? '+' : amount < 0 ? '-' : '') : amount < 0 ? '-' : '';
  const abs = Math.abs(amount);
  const prefix = market === 'TW' ? 'NT$' : '$';
  if (market === 'TW') {
    return `${sign}${prefix}${Math.round(abs).toLocaleString('en-US')}`;
  }
  return `${sign}${prefix}${abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
