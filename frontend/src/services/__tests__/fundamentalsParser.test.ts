import { parseTradingViewFundamentalsRow } from '../marketData';

function assertEqual(actual: unknown, expected: unknown, label: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${label}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

// 1. 美股獲利股（NVDA 實測回傳格式）
{
  const parsed = parseTradingViewFundamentalsRow(
    [
      'NVDA',
      'stock',
      14.9142,
      9.3072,
      9.3448,
      9.625376,
      3345321162727,
      93.3328,
      103.2136,
      0.345354,
      243.37,
      124.5,
      'Electronic Technology',
      'Semiconductors',
      'USD',
      138.81,
    ],
    'US'
  );
  assertEqual(parsed.peRatio, 14.9142, 'NVDA peRatio');
  assertEqual(parsed.eps, 9.3072, 'NVDA eps');
  assertEqual(parsed.forwardPe, Number((138.81 / 9.625376).toFixed(2)), 'NVDA forwardPe');
  assertEqual(parsed.marketCap, 3345321162727, 'NVDA marketCap');
  assertEqual(parsed.revenueGrowth, 0.9333, 'NVDA revenueGrowth');
  assertEqual(parsed.dividendYield, 0.003454, 'NVDA dividendYield');
  assertEqual(parsed.high52, 243.37, 'NVDA high52');
  assertEqual(parsed.low52, 124.5, 'NVDA low52');
  assertEqual(parsed.sector, 'Electronic Technology', 'NVDA sector');
  assertEqual(parsed.industry, 'Semiconductors', 'NVDA industry');
  assertEqual(parsed.currency, 'USD', 'NVDA currency');
}

// 2. 美股虧損股（負數 EPS 保留，PE 為 null）
{
  const parsed = parseTradingViewFundamentalsRow(
    [
      'RCAT',
      'stock',
      null,
      -0.9066,
      -0.9066,
      -0.215714,
      360978405,
      643.1964,
      22.0041,
      0,
      18.78,
      1.56,
      'Technology Services',
      'Packaged Software',
      'USD',
      2.36,
    ],
    'US'
  );
  assertEqual(parsed.peRatio, null, 'RCAT peRatio');
  assertEqual(parsed.eps, -0.9066, 'RCAT eps');
  assertEqual(parsed.forwardPe, null, 'RCAT forwardPe');
  assertEqual(parsed.marketCap, 360978405, 'RCAT marketCap');
  assertEqual(parsed.revenueGrowth, 6.432, 'RCAT revenueGrowth');
  assertEqual(parsed.dividendYield, 0, 'RCAT dividendYield');
}

// 3. 台股上櫃（3491.TWO 實測格式）
{
  const parsed = parseTradingViewFundamentalsRow(
    [
      '3491',
      'stock',
      108.6694,
      14.9076,
      14.9634,
      null,
      123630844116,
      null,
      74.1933,
      0.37883,
      2200,
      543,
      'Electronic Technology',
      'Electronic Production Equipment',
      'TWD',
      1620,
    ],
    'TW'
  );
  assertEqual(parsed.peRatio, 108.6694, '3491 peRatio');
  assertEqual(parsed.eps, 14.9076, '3491 eps');
  assertEqual(parsed.forwardPe, null, '3491 forwardPe');
  assertEqual(parsed.marketCap, 123630844116, '3491 marketCap');
  assertEqual(parsed.revenueGrowth, 0.7419, '3491 revenueGrowth');
  assertEqual(parsed.dividendYield, 0.003788, '3491 dividendYield');
  assertEqual(parsed.currency, 'TWD', '3491 currency');
}

// 4. ETF（SPY 實測格式）
{
  const parsed = parseTradingViewFundamentalsRow(
    [
      'SPY',
      'fund',
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      781.62,
      629.28,
      'Miscellaneous',
      'Investment Trusts/Mutual Funds',
      'USD',
      728.08,
    ],
    'US'
  );
  assertEqual(parsed.peRatio, null, 'SPY peRatio');
  assertEqual(parsed.eps, null, 'SPY eps');
  assertEqual(parsed.marketCap, null, 'SPY marketCap');
  assertEqual(parsed.high52, 781.62, 'SPY high52');
  assertEqual(parsed.low52, 629.28, 'SPY low52');
}

console.log('fundamentalsParser.test.ts: ALL PASSED');
