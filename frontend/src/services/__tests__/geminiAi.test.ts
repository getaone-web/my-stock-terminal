import {
  buildStockDiagnosisPrompt,
  extractInteractionText,
  parseDiagnosisSections,
  type StockDiagnosisContext,
} from '../geminiAi';

function assertTrue(cond: boolean, label: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${label}`);
  }
}

function assertEqual(actual: unknown, expected: unknown, label: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${label}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

// 1. 測試 buildStockDiagnosisPrompt 正確帶入代號、名稱、報價、指標、基本面與格式指令
{
  const ctx: StockDiagnosisContext = {
    symbol: '2330.TW',
    symbolName: '台積電',
    market: 'TW',
    timeframe: '1d',
    quote: {
      symbol: '2330.TW',
      name: '台積電',
      market: 'TW',
      price: 1050,
      previous_close: 1035,
      change: 15,
      change_percent: 1.45,
      volume: 32000000,
      open: 1040,
      high: 1055,
      low: 1038,
      currency: 'TWD',
      market_open: false,
      market_status_label: '已收盤',
      source: 'tv-tw-live',
      stale: false,
      cached_at: null,
      updated_at: '2026-12-12T06:00:00Z',
    },
    fundamentals: {
      symbol: '2330.TW',
      name: '台積電',
      market: 'TW',
      currency: 'TWD',
      pe_ratio: 23.1,
      forward_pe: 19.8,
      eps: 45.45,
      market_cap: 27_200_000_000_000,
      revenue_growth: 0.362,
      dividend_yield: 0.0152,
      fifty_two_week_high: 1100,
      fifty_two_week_low: 780,
      sector: 'Electronic Technology',
      industry: 'Semiconductors',
      source: 'tradingview',
      stale: false,
      cached_at: null,
    },
    recentStats: {
      latestDate: '2026-12-12',
      close: 1050,
      change5dPct: 2.4,
      change20dPct: 5.8,
      change60dPct: 12.3,
      high20d: 1060,
      low20d: 990,
      volRatio20d: 1.18,
    },
    indicators: [
      { label: 'MA5', value: 1042.5 },
      { label: 'MA20', value: 1018.2 },
    ],
    vrvpPoc: 1025,
  };

  const prompt = buildStockDiagnosisPrompt(ctx);
  assertTrue(prompt.includes('2330.TW'), 'prompt includes symbol');
  assertTrue(prompt.includes('台積電'), 'prompt includes symbolName');
  assertTrue(prompt.includes('23.10'), 'prompt includes PE');
  assertTrue(prompt.includes('45.45'), 'prompt includes EPS');
  assertTrue(prompt.includes('MA5=1042.50'), 'prompt includes MA5');
  assertTrue(prompt.includes('## 技術面趨勢觀察'), 'prompt includes technical heading');
  assertTrue(prompt.includes('## 基本面與護城河初步評估'), 'prompt includes fundamental heading');
}

// 2. 測試 extractInteractionText 同時支援 output_text 與 steps[].content
{
  assertEqual(
    extractInteractionText({ output_text: '  直接輸出內容  ' }),
    '直接輸出內容',
    'extract output_text'
  );

  assertEqual(
    extractInteractionText({
      steps: [
        { type: 'thought', content: [{ type: 'text', text: '思考過程不應輸出' }] },
        {
          type: 'model_output',
          content: [{ type: 'text', text: '## 技術面趨勢觀察\n- 站上月線' }],
        },
      ],
    }),
    '## 技術面趨勢觀察\n- 站上月線',
    'extract steps model_output'
  );
}

// 3. 測試 parseDiagnosisSections 切分結構化章節與條列
{
  const md = [
    '## 技術面趨勢觀察',
    '- 均線呈多頭排列，短線支撐穩固。',
    '- 成交量溫和放大至 1.2x。',
    '',
    '## 基本面與護城河初步評估',
    '- 先進製程市占領先，護城河深厚。',
    '1. 本益比約 23 倍，處合理區間。',
  ].join('\n');

  const sections = parseDiagnosisSections(md);
  assertEqual(sections.length, 2, 'sections count');
  assertEqual(sections[0].title, '技術面趨勢觀察', 'first section title');
  assertEqual(sections[0].bullets.length, 2, 'first section bullets');
  assertEqual(sections[1].title, '基本面與護城河初步評估', 'second section title');
  assertEqual(sections[1].bullets.length, 2, 'second section bullets');
}

console.log('geminiAi.test.ts: ALL PASSED');
