import type { MarketType } from '../types/market';

export interface ChangeColorClasses {
  direction: 'up' | 'down' | 'flat';
  text: string;
  badge: string;
  dot: string;
}

/**
 * 依據漲跌數值與「是否上漲為紅色」設定，回傳符合 UI/UX Pro Max 規範的配色 class。
 */
export function getChangeColorClasses(
  value: number | null | undefined,
  redUp: boolean
): ChangeColorClasses {
  if (value === null || value === undefined || Number.isNaN(value) || value === 0) {
    return {
      direction: 'flat',
      text: 'text-[#64748B] dark:text-[#94A3B8]',
      badge:
        'bg-[#94A3B8]/15 text-[#475569] dark:text-[#94A3B8] border border-[#94A3B8]/25',
      dot: 'bg-[#94A3B8]',
    };
  }

  const isUp = value > 0;
  const useRed = (isUp && redUp) || (!isUp && !redUp);

  if (useRed) {
    return {
      direction: isUp ? 'up' : 'down',
      text: 'text-[#DC2626] dark:text-[#EF4444]',
      badge:
        'bg-[#DC2626]/10 text-[#DC2626] dark:bg-[#EF4444]/15 dark:text-[#EF4444] border border-[#DC2626]/20 dark:border-[#EF4444]/25',
      dot: 'bg-[#DC2626] dark:bg-[#EF4444]',
    };
  }

  return {
    direction: isUp ? 'up' : 'down',
    text: 'text-[#16A34A] dark:text-[#22C55E]',
    badge:
      'bg-[#16A34A]/10 text-[#16A34A] dark:bg-[#22C55E]/15 dark:text-[#22C55E] border border-[#16A34A]/20 dark:border-[#22C55E]/25',
    dot: 'bg-[#16A34A] dark:bg-[#22C55E]',
  };
}

/**
 * 格式化台股與美股價格，依價位級距自動採用合理小數位數。
 */
export function formatPrice(
  price: number | null | undefined,
  market: MarketType = 'TW',
  currency?: string
): string {
  if (price === null || price === undefined || Number.isNaN(price)) {
    return '—';
  }

  const isTW = market === 'TW' || currency === 'TWD';
  const abs = Math.abs(price);

  let minDecimals = 2;
  let maxDecimals = 2;

  if (isTW) {
    if (abs >= 500) {
      minDecimals = Number.isInteger(price) ? 0 : 1;
      maxDecimals = 1;
    } else if (abs >= 100) {
      minDecimals = 1;
      maxDecimals = 2;
    } else {
      minDecimals = 2;
      maxDecimals = 2;
    }
  } else {
    if (abs > 0 && abs < 1) {
      minDecimals = 4;
      maxDecimals = 4;
    } else {
      minDecimals = 2;
      maxDecimals = 2;
    }
  }

  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: minDecimals,
    maximumFractionDigits: maxDecimals,
  }).format(price);
}

/**
 * 格式化帶正負號的漲跌金額（例如 +15.0、-2.35）。
 */
export function formatSignedChange(
  change: number | null | undefined,
  market: MarketType = 'TW'
): string {
  if (change === null || change === undefined || Number.isNaN(change)) {
    return '—';
  }
  if (change === 0) {
    return market === 'TW' ? '0.00' : '0.00';
  }

  const abs = Math.abs(change);
  const sign = change > 0 ? '+' : '-';

  let minDecimals = 2;
  let maxDecimals = 2;

  if (market === 'TW') {
    if (Number.isInteger(abs) && abs >= 5) {
      minDecimals = 0;
      maxDecimals = 0;
    } else if (Math.abs(abs * 10 - Math.round(abs * 10)) < 1e-6 && abs >= 5) {
      minDecimals = 1;
      maxDecimals = 1;
    } else {
      minDecimals = 2;
      maxDecimals = 2;
    }
  } else if (abs < 0.01) {
    minDecimals = 4;
    maxDecimals = 4;
  }

  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: minDecimals,
    maximumFractionDigits: maxDecimals,
  }).format(abs);

  return `${sign}${formatted}`;
}

export interface FormatPercentOptions {
  /** 傳入值是否為小數比例（例如 0.342 代表 34.2%）；預設 false（已為百分比） */
  isDecimal?: boolean;
  /** 是否在正數前加上 + 號；預設 true */
  signed?: boolean;
  /** 小數位數；預設 2 */
  decimals?: number;
}

/**
 * 格式化漲跌幅或財務百分比（例如 +2.45%、-1.10%、2.50%）。
 */
export function formatPercent(
  value: number | null | undefined,
  options: FormatPercentOptions = {}
): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return '—';
  }

  const { isDecimal = false, signed = true, decimals = 2 } = options;
  const pct = isDecimal ? value * 100 : value;
  const abs = Math.abs(pct);
  const sign = pct > 0 ? (signed ? '+' : '') : pct < 0 ? '-' : '';

  return `${sign}${abs.toFixed(decimals)}%`;
}

/**
 * 格式化總市值：台股採台灣慣用「兆／億」，美股採「$T / $B / $M」。
 */
export function formatMarketCap(
  value: number | null | undefined,
  market: MarketType = 'TW',
  currency?: string
): string {
  if (value === null || value === undefined || Number.isNaN(value) || value <= 0) {
    return '—';
  }

  const isTW = market === 'TW' || currency === 'TWD';

  if (isTW) {
    if (value >= 1e12) {
      return `${(value / 1e12).toFixed(2)} 兆`;
    }
    if (value >= 1e8) {
      const yi = value / 1e8;
      const formatted = new Intl.NumberFormat('en-US', {
        minimumFractionDigits: yi >= 1000 ? 0 : 1,
        maximumFractionDigits: yi >= 1000 ? 0 : 1,
      }).format(yi);
      return `${formatted} 億`;
    }
    if (value >= 1e4) {
      return `${Math.round(value / 1e4).toLocaleString('en-US')} 萬`;
    }
    return Math.round(value).toLocaleString('en-US');
  }

  if (value >= 1e12) {
    return `$${(value / 1e12).toFixed(2)}T`;
  }
  if (value >= 1e9) {
    return `$${(value / 1e9).toFixed(2)}B`;
  }
  if (value >= 1e6) {
    return `$${(value / 1e6).toFixed(1)}M`;
  }
  return `$${Math.round(value).toLocaleString('en-US')}`;
}

/**
 * 格式化成交量，兼顧台美股閱讀習慣。
 */
export function formatVolume(
  volume: number | null | undefined,
  market: MarketType = 'TW'
): string {
  if (volume === null || volume === undefined || Number.isNaN(volume)) {
    return '—';
  }
  if (volume === 0) {
    return '0';
  }

  if (market === 'TW') {
    if (volume >= 1e8) {
      return `${(volume / 1e8).toFixed(2)} 億`;
    }
    if (volume >= 1e4) {
      return `${(volume / 1e4).toFixed(1)} 萬`;
    }
    return Math.round(volume).toLocaleString('en-US');
  }

  if (volume >= 1e9) {
    return `${(volume / 1e9).toFixed(2)}B`;
  }
  if (volume >= 1e6) {
    return `${(volume / 1e6).toFixed(2)}M`;
  }
  if (volume >= 1e3) {
    return `${(volume / 1e3).toFixed(1)}K`;
  }
  return Math.round(volume).toLocaleString('en-US');
}

/**
 * 格式化一般財務比率或 EPS 數值（缺值顯示 —）。
 */
export function formatMetricNumber(
  value: number | null | undefined,
  decimals = 2,
  prefix = '',
  suffix = ''
): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return '—';
  }
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
  return `${prefix}${formatted}${suffix}`;
}

/**
 * 將 ISO 時間字串轉為繁體中文相對時間（例如「剛剛」、「15 分鐘前」、「3 小時前」）。
 */
export function formatRelativeTime(isoString: string | null | undefined): string {
  if (!isoString) {
    return '—';
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }

  const diffMs = Date.now() - date.getTime();
  if (diffMs < 0) {
    return '剛剛';
  }

  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) {
    return '剛剛';
  }

  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin} 分鐘前`;
  }

  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return `${diffHours} 小時前`;
  }

  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) {
    return `${diffDays} 天前`;
  }

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}/${month}/${day}`;
}

/**
 * 格式化完整本地日期與時間（台灣慣用 YYYY/MM/DD HH:mm）。
 */
export function formatDateTime(isoString: string | null | undefined): string {
  if (!isoString) {
    return '—';
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${year}/${month}/${day} ${hours}:${minutes}`;
}
