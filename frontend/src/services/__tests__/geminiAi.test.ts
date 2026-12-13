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

// 1. 測試 buildStockDiagnosisPrompt 正確帶入代號、名稱、報價、VCP 均線、Rule #1 4M 與強制輸出格式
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
      updated_at: '2026-12-13T06:00:00Z',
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
      latestDate: '2026-12-13',
      close: 1050,
      change5dPct: 2.4,
      change20dPct: 5.8,
      change60dPct: 12.3,
      high20d: 1060,
      low20d: 990,
      volRatio20d: 1.18,
      sma20: 1018.2,
      sma50: 995.5,
      sma150: 930.0,
      sma200: 890.0,
      volatilityContractionRatio: 0.72,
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
  assertTrue(prompt.includes('50MA=995.5'), 'prompt includes 50MA');
  assertTrue(prompt.includes('150MA=930'), 'prompt includes 150MA');
  assertTrue(prompt.includes('200MA=890'), 'prompt includes 200MA');
  assertTrue(prompt.includes('0.72'), 'prompt includes volatility contraction ratio');
  assertTrue(prompt.includes('技術面趨勢觀察與 VCP 型態診斷'), 'prompt includes technical + VCP heading');
  assertTrue(prompt.includes('基本面、護城河與 Rule #1 4M 快篩'), 'prompt includes fundamental + 4M heading');
  assertTrue(prompt.includes('風險與交易紀律觀察重點'), 'prompt includes risk + discipline heading');
}

// 2. 測試 extractInteractionText
{
  assertEqual(
    extractInteractionText({ output_text: '  直接輸出內容  ' }),
    '直接輸出內容',
    'extract output_text'
  );
  assertEqual(
    extractInteractionText({
      steps: [
        { type: 'thought', content: [{ type: 'text', text: '思考過程' }] },
        {
          type: 'model_output',
          content: [{ type: 'text', text: '### 綜合評級：🟢 綠燈' }],
        },
      ],
    }),
    '### 綜合評級：🟢 綠燈',
    'extract steps model_output'
  );
}

// 3. 測試 parseDiagnosisSections 忽略分隔線 --- 並切分 4 個章節
{
  const md = [
    '### 綜合評級：🟢 綠燈（符合買點）',
    '* **一句話結論**：基本面強勁且均線多頭收斂。',
    '',
    '---',
    '',
    '### 一、Rule #1 4M 基本面快篩（8/10 分）',
    '* **Meaning（商業模式）**：晶圓代工龍頭。',
    '* **Moat（護城河與 Big Five）**：先進製程技術護城河 [需核對最新財報]。',
    '',
    '---',
    '',
    '### 二、VCP 型態與技術面診斷（9/10 分）',
    '* **趨勢位階（Stage 2 檢核）**：站上 50/150/200MA。',
    '',
    '---',
    '',
    '### 三、交易紀律與關鍵價位',
    '* **關鍵觀察點（Pivot）**：1,060。',
  ].join('\n');

  const sections = parseDiagnosisSections(md);
  assertEqual(sections.length, 4, 'sections count without ---');
  assertTrue(sections[0].title.includes('綜合評級'), 'rating section');
  assertEqual(sections[1].bullets.length, 2, '4M bullets');
  assertEqual(sections[2].bullets.length, 1, 'VCP bullets');
  assertEqual(sections[3].bullets.length, 1, 'discipline bullets');
}

console.log('geminiAi.test.ts: ALL PASSED');
