import { GoogleGenAI } from '@google/genai';
import type {
  FundamentalData,
  HoldingPosition,
  MarketType,
  QuoteItem,
  TimeframeType,
} from '../types/market';
import {
  formatMarketCap,
  formatPercent,
  formatPrice,
  formatSignedChange,
} from '../utils/formatters';
import { computeHoldingMetrics, formatHoldingQuantity } from '../utils/holdingsCalc';

export const GEMINI_API_KEY_STORAGE_KEY = 'stockpulse_gemini_api_key_v1';
export const GEMINI_MODEL_STORAGE_KEY = 'stockpulse_gemini_model_v1';

export type GeminiModelId =
  | 'gemini-4-hydrogen'
  | 'gemini-3.5-flash-lite'
  | 'gemini-4-neon';

export const DEFAULT_GEMINI_MODEL: GeminiModelId = 'gemini-4-hydrogen';

export const GEMINI_MODEL_OPTIONS: Array<{
  id: GeminiModelId;
  label: string;
  badge: string;
  description: string;
}> = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    badge: '預設推薦',
    description: '兼顧速度與推理品質的現代主力模型（已自動取代舊版 2.5 Flash）',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    badge: '極速省額度',
    description: '超低延遲與最低 Token 消耗，適合高頻快速瀏覽',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    badge: '深度分析',
    description: '更高階的綜合推論能力，適合深入拆解基本面與護城河',
  },
];

export interface RecentBarStats {
  latestDate: string;
  close: number;
  change5dPct: number | null;
  change20dPct: number | null;
  change60dPct: number | null;
  high20d: number | null;
  low20d: number | null;
  volRatio20d: number | null;
}

export interface StockDiagnosisContext {
  symbol: string;
  symbolName: string;
  market: MarketType;
  timeframe: TimeframeType;
  quote?: QuoteItem | null;
  fundamentals?: FundamentalData | null;
  holding?: HoldingPosition | null;
  recentStats?: RecentBarStats | null;
  indicators?: Array<{ label: string; value: number }>;
  vrvpPoc?: number | null;
}

export interface ParsedDiagnosisSection {
  title: string;
  bullets: string[];
  paragraphs: string[];
}

export interface StockDiagnosisResult {
  symbol: string;
  model: GeminiModelId;
  rawText: string;
  sections: ParsedDiagnosisSection[];
  generatedAt: string;
}

export class GeminiDiagnosisError extends Error {
  code: 'MISSING_API_KEY' | 'INVALID_API_KEY' | 'RATE_LIMIT' | 'NETWORK' | 'API_ERROR';

  constructor(
    message: string,
    code: 'MISSING_API_KEY' | 'INVALID_API_KEY' | 'RATE_LIMIT' | 'NETWORK' | 'API_ERROR'
  ) {
    super(message);
    this.name = 'GeminiDiagnosisError';
    this.code = code;
  }
}

export function getStoredGeminiApiKey(): string {
  if (typeof window === 'undefined' || !window.localStorage) return '';
  try {
    return (window.localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY) ?? '').trim();
  } catch {
    return '';
  }
}

export function saveStoredGeminiApiKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (typeof window !== 'undefined' && window.localStorage) {
    if (trimmed) {
      window.localStorage.setItem(GEMINI_API_KEY_STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(GEMINI_API_KEY_STORAGE_KEY);
    }
  }
  return trimmed;
}

export function clearStoredGeminiApiKey(): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(GEMINI_API_KEY_STORAGE_KEY);
  }
}

export function getStoredGeminiModel(): GeminiModelId {
  if (typeof window === 'undefined' || !window.localStorage) {
    return DEFAULT_GEMINI_MODEL;
  }
  try {
    const raw = window.localStorage.getItem(GEMINI_MODEL_STORAGE_KEY)?.trim();
    if (
      raw === 'gemini-4-hydrogen' ||
      raw === 'gemini-3.5-flash-lite' ||
      raw === 'gemini-4-neon'
    ) {
      return raw;
    }
  } catch {
    // 忽略儲存讀取錯誤
  }
  return DEFAULT_GEMINI_MODEL;
}

export function saveStoredGeminiModel(model: GeminiModelId): GeminiModelId {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(GEMINI_MODEL_STORAGE_KEY, model);
  }
  return model;
}

const SYSTEM_INSTRUCTION = [
  '你是一位熟悉台灣股市與美國股市的專業股票研究分析師，擅長將量價技術結構與企業基本面／產業護城河濃縮成精簡、客觀的研判摘要。',
  '請一律使用「台灣繁體中文（zh-TW）」與台灣金融慣用語（例如：本益比、每股盈餘、殖利率、營收年增率、均線、支撐／壓力、護城河），避免中國大陸用語。',
  '請嚴格依據提供的數據分析，不可編造未提供之財務數字；若部分欄位缺值（顯示為「無資料」），請誠實註明並專注於已有數據。',
  '這僅供投資人研究參考，請保持客觀中性，不給出保證獲利或強制買賣指令。',
].join('\n');

function timeframeLabel(tf: TimeframeType): string {
  if (tf === '1wk') return '週線';
  if (tf === '1mo') return '月線';
  return '日線';
}

export function buildStockDiagnosisPrompt(ctx: StockDiagnosisContext): string {
  const { symbol, symbolName, market, timeframe, quote, fundamentals, holding, recentStats, indicators, vrvpPoc } =
    ctx;
  const marketLabel = market === 'TW' ? '台股' : '美股';
  const currency = fundamentals?.currency ?? quote?.currency ?? (market === 'TW' ? 'TWD' : 'USD');

  const lines: string[] = [
    `請針對以下標的進行精簡診斷：`,
    `- 股票代號：${symbol}`,
    `- 股票名稱：${symbolName}`,
    `- 市場與幣別：${marketLabel}（${currency}）`,
    `- 目前看盤週期：${timeframeLabel(timeframe)}`,
    '',
    '【即時報價與盤勢】',
  ];

  if (quote && quote.price !== null) {
    lines.push(
      `- 最新價格：${formatPrice(quote.price, market, currency)}（漲跌 ${formatSignedChange(quote.change, market)} / ${formatPercent(quote.change_percent)}）`
    );
    if (quote.open !== null && quote.high !== null && quote.low !== null) {
      lines.push(
        `- 當日開高低：開 ${formatPrice(quote.open, market, currency)} / 高 ${formatPrice(quote.high, market, currency)} / 低 ${formatPrice(quote.low, market, currency)}`
      );
    }
    if (
      !quote.market_open &&
      quote.extended_session &&
      quote.extended_price !== null &&
      quote.extended_price !== undefined
    ) {
      const extLabel = quote.extended_session === 'PRE_MKT' ? '盤前' : '盤後';
      lines.push(
        `- 延伸交易（${extLabel}）：${formatPrice(quote.extended_price, market, currency)}（${formatPercent(quote.extended_change_percent)}）`
      );
    }
  } else if (recentStats) {
    lines.push(`- 最新收盤價（${recentStats.latestDate}）：${formatPrice(recentStats.close, market, currency)}`);
  } else {
    lines.push('- 即時報價：無資料');
  }

  lines.push('', '【技術面統計與畫面上已啟用指標】');
  if (recentStats) {
    const pctFmt = (v: number | null) =>
      v === null ? '無資料' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
    lines.push(
      `- 近期區間報酬（依目前 ${timeframeLabel(timeframe)} K 棒）：近 5 根 ${pctFmt(recentStats.change5dPct)}｜近 20 根 ${pctFmt(recentStats.change20dPct)}｜近 60 根 ${pctFmt(recentStats.change60dPct)}`
    );
    if (recentStats.high20d !== null && recentStats.low20d !== null) {
      lines.push(
        `- 近 20 根價格區間：低點 ${formatPrice(recentStats.low20d, market, currency)} ～ 高點 ${formatPrice(recentStats.high20d, market, currency)}`
      );
    }
    if (recentStats.volRatio20d !== null) {
      lines.push(`- 最新成交量相較 20 根均量倍數：${recentStats.volRatio20d.toFixed(2)}x`);
    }
  }

  if (indicators && indicators.length > 0) {
    const indStr = indicators
      .slice(0, 14)
      .map((ind) => `${ind.label}=${ind.value.toFixed(2)}`)
      .join('、');
    lines.push(`- 目前指標數值：${indStr}`);
  } else {
    lines.push('- 目前指標數值：無啟用或尚無計算數值');
  }

  if (vrvpPoc !== null && vrvpPoc !== undefined) {
    lines.push(`- 可視範圍成交量密集區 (VRVP POC)：${formatPrice(vrvpPoc, market, currency)}`);
  }

  lines.push('', '【基本面與產業資料】');
  if (fundamentals) {
    const peStr = fundamentals.pe_ratio !== null ? fundamentals.pe_ratio.toFixed(2) : '無資料';
    const fwdPeStr =
      fundamentals.forward_pe !== null ? fundamentals.forward_pe.toFixed(2) : '無資料';
    const epsStr =
      fundamentals.eps !== null ? `${currency} ${fundamentals.eps.toFixed(2)}` : '無資料';
    const mcapStr =
      fundamentals.market_cap !== null
        ? formatMarketCap(fundamentals.market_cap, market, currency)
        : '無資料';
    const yoyStr =
      fundamentals.revenue_growth !== null
        ? formatPercent(fundamentals.revenue_growth, { isDecimal: true, signed: true, decimals: 1 })
        : '無資料';
    const divStr =
      fundamentals.dividend_yield !== null
        ? formatPercent(fundamentals.dividend_yield, { isDecimal: true, signed: false, decimals: 2 })
        : '無資料';
    const rangeStr =
      fundamentals.fifty_two_week_low !== null && fundamentals.fifty_two_week_high !== null
        ? `${formatPrice(fundamentals.fifty_two_week_low, market, currency)} ～ ${formatPrice(fundamentals.fifty_two_week_high, market, currency)}`
        : '無資料';

    lines.push(`- 本益比 (PE)：${peStr}｜預估本益比 (Forward PE)：${fwdPeStr}`);
    lines.push(`- 每股盈餘 (EPS)：${epsStr}｜總市值：${mcapStr}`);
    lines.push(`- 營收年增率 (YoY)：${yoyStr}｜現金殖利率：${divStr}`);
    lines.push(`- 52 週股價區間：${rangeStr}`);
    lines.push(
      `- 所屬類股／細分產業：${fundamentals.sector || '無資料'} / ${fundamentals.industry || '無資料'}`
    );
  } else {
    lines.push('- 基本面數據：目前畫面尚未載入完整基本面，請依公司屬性與產業定位做初步評估');
  }

  if (holding && holding.shares > 0) {
    const refPx = quote?.price ?? recentStats?.close ?? null;
    const metrics = computeHoldingMetrics(holding, refPx);
    const roiStr =
      metrics.roiPercent !== null
        ? `${metrics.roiPercent >= 0 ? '+' : ''}${metrics.roiPercent.toFixed(2)}%`
        : '無資料';
    lines.push(
      '',
      '【使用者目前持股成本（供風險檢視參考）】',
      `- 持有數量：${formatHoldingQuantity(holding.shares, market)}｜平均成本：${formatPrice(holding.avg_cost, market, currency)}｜未實現報酬率：${roiStr}`
    );
  }

  lines.push(
    '',
    '請嚴格依照以下三個 Markdown 二級標題與條列格式輸出簡短精準的摘要（總字數控制在 350～500 字內，每點不超過兩句話）：',
    '## 技術面趨勢觀察',
    '- （列出 3 點：短中長均線／結構強弱、量能與 VRVP／支撐壓力位階觀察）',
    '## 基本面與護城河初步評估',
    '- （列出 3 點：估值水位與成長性解讀、產業地位／商業模式護城河與競爭優勢）',
    '## 風險與後續觀察重點',
    '- （列出 2 點：主要潛在風險與關鍵觀察指標／財報或價位催化劑）'
  );

  return lines.join('\n');
}

export function extractInteractionText(interaction: unknown): string {
  if (!interaction || typeof interaction !== 'object') return '';
  const obj = interaction as {
    output_text?: unknown;
    steps?: Array<{
      type?: unknown;
      content?: Array<{ type?: unknown; text?: unknown }>;
    }>;
  };

  if (typeof obj.output_text === 'string' && obj.output_text.trim()) {
    return obj.output_text.trim();
  }

  if (Array.isArray(obj.steps)) {
    const parts: string[] = [];
    for (const step of obj.steps) {
      if (step?.type === 'model_output' && Array.isArray(step.content)) {
        for (const item of step.content) {
          if (item?.type === 'text' && typeof item.text === 'string' && item.text.trim()) {
            parts.push(item.text.trim());
          }
        }
      }
    }
    if (parts.length > 0) {
      return parts.join('\n\n').trim();
    }
  }

  return '';
}

export function parseDiagnosisSections(markdown: string): ParsedDiagnosisSection[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const sections: ParsedDiagnosisSection[] = [];
  let current: ParsedDiagnosisSection | null = null;

  const ensureSection = (fallbackTitle: string): ParsedDiagnosisSection => {
    if (!current) {
      current = { title: fallbackTitle, bullets: [], paragraphs: [] };
      sections.push(current);
    }
    return current;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const headingMatch = trimmed.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      current = {
        title: headingMatch[1].trim(),
        bullets: [],
        paragraphs: [],
      };
      sections.push(current);
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/) ?? trimmed.match(/^\d+\.\s+(.+)$/);
    if (bulletMatch) {
      const target = ensureSection('綜合診斷摘要');
      target.bullets.push(bulletMatch[1].trim());
      continue;
    }

    const target = ensureSection('綜合診斷摘要');
    target.paragraphs.push(trimmed);
  }

  return sections.filter((s) => s.bullets.length > 0 || s.paragraphs.length > 0);
}

function classifyGeminiError(err: unknown): GeminiDiagnosisError {
  if (err instanceof GeminiDiagnosisError) return err;
  const rawMsg = err instanceof Error ? err.message : String(err ?? '');
  const lower = rawMsg.toLowerCase();

  if (
    lower.includes('api key') ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthenticated') ||
    lower.includes('401') ||
    lower.includes('403')
  ) {
    return new GeminiDiagnosisError(
      'Gemini API Key 無效、權限不足或尚未啟用，請於右上角「AI 設定」確認金鑰是否正確。',
      'INVALID_API_KEY'
    );
  }

  if (
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit')
  ) {
    return new GeminiDiagnosisError(
      '已達 Gemini API 目前使用額度或頻率上限，請稍候再試，或於「AI 設定」切換為 Gemini 3.5 Flash-Lite。',
      'RATE_LIMIT'
    );
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('timeout') ||
    lower.includes('abort')
  ) {
    return new GeminiDiagnosisError(
      '無法連線至 Google Gemini API 伺服器，請確認網路連線後重試。',
      'NETWORK'
    );
  }

  return new GeminiDiagnosisError(
    rawMsg ? `Gemini AI 診斷失敗：${rawMsg}` : 'Gemini AI 診斷發生未知錯誤，請稍後再試。',
    'API_ERROR'
  );
}

export async function runStockAiDiagnosis(
  ctx: StockDiagnosisContext,
  modelOverride?: GeminiModelId
): Promise<StockDiagnosisResult> {
  const apiKey = getStoredGeminiApiKey();
  if (!apiKey) {
    throw new GeminiDiagnosisError(
      '尚未設定 Gemini API Key，請先點擊右上角「AI 設定」輸入您的個人金鑰。',
      'MISSING_API_KEY'
    );
  }

  const model = modelOverride ?? getStoredGeminiModel();
  const prompt = buildStockDiagnosisPrompt(ctx);

  try {
    const ai = new GoogleGenAI({ apiKey });
    const interaction = await ai.interactions.create({
      model,
      input: prompt,
      system_instruction: SYSTEM_INSTRUCTION,
      store: false,
      generation_config: {
        thinking_level: 'low',
        max_output_tokens: 1400,
      },
    });

    const rawText = extractInteractionText(interaction);
    if (!rawText) {
      throw new GeminiDiagnosisError(
        'Gemini 未回傳任何診斷文字，請重新嘗試一次。',
        'API_ERROR'
      );
    }

    const sections = parseDiagnosisSections(rawText);
    return {
      symbol: ctx.symbol,
      model,
      rawText,
      sections:
        sections.length > 0
          ? sections
          : [{ title: 'AI 診斷摘要', bullets: [], paragraphs: [rawText] }],
      generatedAt: new Date().toISOString(),
    };
  } catch (err) {
    throw classifyGeminiError(err);
  }
}
