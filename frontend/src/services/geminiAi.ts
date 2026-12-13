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
    description: '兼顧速度與推理品質（免費版額度滿時會自動備援切換 Flash-Lite）',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    badge: '極速省額度',
    description: '最高免費額度與超低延遲，適合連續高頻看多檔個股',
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
  sma20?: number | null;
  sma50?: number | null;
  sma150?: number | null;
  sma200?: number | null;
  /** 近 5 根平均單根振幅 (%) 與前 5 根平均單根振幅 (%) 比值，小於 1 代表波動收斂 */
  volatilityContractionRatio?: number | null;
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
  fallbackFrom?: GeminiModelId;
  fromCache?: boolean;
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

const DIAGNOSIS_CACHE_TTL_MS = 15 * 60 * 1000;
const diagnosisMemoryCache = new Map<
  string,
  { expiresAt: number; result: StockDiagnosisResult }
>();

export function clearDiagnosisCache(): void {
  diagnosisMemoryCache.clear();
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
  '你是一位熟悉台灣股市與美國股市的專業股票研究分析師，並精通「Phil Town Rule #1 價值投資（4M 原則）」與「Mark Minervini VCP（波動收斂型態）動能交易」。',
  '你的任務是根據前端網頁傳入的個股代號、價格與技術/基本面數據，產出極度精簡、結構化、可直接輔助決策的台灣繁體中文（zh-TW）個股診斷報告。',
  '',
  '【最高指導原則：嚴禁編造數據】',
  '1. 只能依據使用者傳入的即時數據，以及你對該公司商業模式的既有認知進行分析。',
  '2. 若傳入的數據中缺乏精確財報數字（如 10 年 ROIC、自由現金流、PE），請明確標註「[需核對最新財報]」，絕對禁止憑空捏造精確百分比或財報金額。',
  '3. 語氣客觀冷靜、直指核心，不說廢話與免責聲明，總字數控制在 550 字以內，確保適合在網頁彈窗與側邊欄閱讀。',
].join('\n');

function timeframeLabel(tf: TimeframeType): string {
  if (tf === '1wk') return '週線';
  if (tf === '1mo') return '月線';
  return '日線';
}

export function buildStockDiagnosisPrompt(ctx: StockDiagnosisContext): string {
  const {
    symbol,
    symbolName,
    market,
    timeframe,
    quote,
    fundamentals,
    holding,
    recentStats,
    indicators,
    vrvpPoc,
  } = ctx;
  const marketLabel = market === 'TW' ? '台股' : '美股';
  const currency =
    fundamentals?.currency ?? quote?.currency ?? (market === 'TW' ? 'TWD' : 'USD');

  const lines: string[] = [
    '請根據以下個股即時數據產出結構化診斷報告：',
    `- 股票代號：${symbol}｜名稱：${symbolName}｜市場：${marketLabel}（${currency}）｜看盤週期：${timeframeLabel(timeframe)}`,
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
    lines.push(
      `- 最新收盤價（${recentStats.latestDate}）：${formatPrice(recentStats.close, market, currency)}`
    );
  } else {
    lines.push('- 即時報價：無資料');
  }

  lines.push('', '【VCP 與技術面統計】');
  if (recentStats) {
    const pctFmt = (v: number | null) =>
      v === null ? '無資料' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
    lines.push(
      `- 近期區間報酬（${timeframeLabel(timeframe)}）：近 5 根 ${pctFmt(recentStats.change5dPct)}｜近 20 根 ${pctFmt(recentStats.change20dPct)}｜近 60 根 ${pctFmt(recentStats.change60dPct)}`
    );
    if (recentStats.high20d !== null && recentStats.low20d !== null) {
      lines.push(
        `- 近 20 根價格區間：低點 ${formatPrice(recentStats.low20d, market, currency)} ～ 高點 ${formatPrice(recentStats.high20d, market, currency)}`
      );
    }
    const maParts: string[] = [];
    if (recentStats.sma20 !== null && recentStats.sma20 !== undefined) {
      maParts.push(`20MA=${formatPrice(recentStats.sma20, market, currency)}`);
    }
    if (recentStats.sma50 !== null && recentStats.sma50 !== undefined) {
      maParts.push(`50MA=${formatPrice(recentStats.sma50, market, currency)}`);
    }
    if (recentStats.sma150 !== null && recentStats.sma150 !== undefined) {
      maParts.push(`150MA=${formatPrice(recentStats.sma150, market, currency)}`);
    }
    if (recentStats.sma200 !== null && recentStats.sma200 !== undefined) {
      maParts.push(`200MA=${formatPrice(recentStats.sma200, market, currency)}`);
    }
    if (maParts.length > 0) {
      lines.push(`- 關鍵趨勢均線（Stage 2 檢核用）：${maParts.join('｜')}`);
    }
    if (recentStats.volRatio20d !== null) {
      lines.push(`- 最新成交量相較 20 根均量倍數：${recentStats.volRatio20d.toFixed(2)}x`);
    }
    if (
      recentStats.volatilityContractionRatio !== null &&
      recentStats.volatilityContractionRatio !== undefined
    ) {
      lines.push(
        `- 近 5 根 / 前 5 根平均震幅比值：${recentStats.volatilityContractionRatio.toFixed(2)}（<1.0 代表波動收斂，>1.0 代表波動放大）`
      );
    }
  }

  if (indicators && indicators.length > 0) {
    const indStr = indicators
      .slice(0, 14)
      .map((ind) => `${ind.label}=${ind.value.toFixed(2)}`)
      .join('、');
    lines.push(`- 畫面上啟用指標：${indStr}`);
  }

  if (vrvpPoc !== null && vrvpPoc !== undefined) {
    lines.push(`- 可視範圍成交量密集區 (VRVP POC)：${formatPrice(vrvpPoc, market, currency)}`);
  }

  lines.push('', '【Rule #1 4M 基本面數據】');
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
        ? formatPercent(fundamentals.revenue_growth, {
            isDecimal: true,
            signed: true,
            decimals: 1,
          })
        : '無資料';
    const divStr =
      fundamentals.dividend_yield !== null
        ? formatPercent(fundamentals.dividend_yield, {
            isDecimal: true,
            signed: false,
            decimals: 2,
          })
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
    lines.push('- 10 年 ROIC 與自由現金流 (FCF)：無資料（請標註 [需核對最新財報]）');
  } else {
    lines.push('- 基本面數據：目前畫面尚未載入完整基本面，缺項請明確標註 [需核對最新財報]');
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
      '【使用者目前持股成本（供停損與風險評估參考）】',
      `- 持有數量：${formatHoldingQuantity(holding.shares, market)}｜平均成本：${formatPrice(holding.avg_cost, market, currency)}｜未實現報酬率：${roiStr}`
    );
  }

  lines.push(
    '',
    '【強制輸出格式（嚴格遵守以下標題與條列項目，總字數控制在 550 字以內，每點不超過兩句話，不說廢話與免責聲明）】',
    '',
    '### 綜合評級：[🟢 綠燈（符合買點） / 🟡 黃燈（列入觀察） / 🔴 紅燈（避開或等待）]',
    '* **一句話結論**：用 30 字以內總結目前該股的「基本面體質」與「技術面位階」。',
    '',
    '---',
    '',
    '### 一、技術面趨勢觀察與 VCP 型態診斷（滿分 10 分，請給分）',
    '* **均線結構與趨勢位階（Stage 2 檢核）**：觀察短中長均線與現價相對 50MA/150MA/200MA 排列強弱；若處於均線下方的超跌區，請特別標記為「左側超跌觀察」。',
    '* **VCP 波動收斂與量價結構**：根據傳入的價格區間、震幅比、VRVP POC 與支撐壓力位階，評估回檔幅度是否由大變小收斂，以及是否出現「量縮窒息（Volume Dry-up）」或「帶量突破」。',
    '* **技術動能指標判讀**：簡短總結畫面上已啟用指標（如 MACD/RSI/KD/布林帶/三線紅綠燈）的動能方向。',
    '',
    '---',
    '',
    '### 二、基本面、護城河與 Rule #1 4M 快篩（滿分 10 分，請給分）',
    '* **Meaning（商業模式）**：簡述核心獲利來源與產業定位。',
    '* **Moat（護城河與 Big Five 成長性）**：點出護城河類型（品牌/轉換成本/規模/專利/收費站）與競爭優勢，並檢核營收、EPS、ROIC/FCF 成長性；若屬高資本支出產業（如 AI 基礎設施），須註記資本支出對短期 FCF 的影響。',
    '* **Management（管理層）**：評估資本配置能力與誠信（若無異狀可簡述）。',
    '* **Margin of Safety（估值與安全邊際）**：依 PE/Forward PE/52 週位階評估估值偏貴、合理或折價（缺精確估值數據請標註需自行核對 Sticker Price 與 50% MOS）。',
    '',
    '---',
    '',
    '### 三、風險與交易紀律觀察重點',
    '* **關鍵觀察點（Pivot）**：指出突破轉強價位，或左側支撐觀察區。',
    '* **防守停損（Stop-Loss）**：給出明確的技術面破線防守位置（例如跌破近期收斂低點或 20MA/50MA）。',
    '* **最大風險與後續催化劑**：點出 1 個最可能讓看多邏輯失效的致命風險，以及後續財報或量價觀察重點。'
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
    if (!trimmed || /^-{3,}$/.test(trimmed)) continue;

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
      const target = ensureSection('綜合評級');
      target.bullets.push(bulletMatch[1].trim());
      continue;
    }

    const target = ensureSection('綜合評級');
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
      '已達免費版 Gemini API 的每分鐘或每日額度上限（429），請稍候約 1 分鐘再試，或於「AI 設定」切換為 Gemini 3.5 Flash-Lite。',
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

async function callInteractionsModel(
  ai: GoogleGenAI,
  model: GeminiModelId,
  prompt: string
): Promise<string> {
  const thinkingLevel = model === 'gemini-3.5-flash-lite' ? 'minimal' : 'low';
  const interaction = await ai.interactions.create({
    model,
    input: prompt,
    system_instruction: SYSTEM_INSTRUCTION,
    store: false,
    generation_config: {
      thinking_level: thinkingLevel,
      max_output_tokens: 1800,
    },
  });
  return extractInteractionText(interaction);
}

export async function runStockAiDiagnosis(
  ctx: StockDiagnosisContext,
  options?: { modelOverride?: GeminiModelId; forceRefresh?: boolean }
): Promise<StockDiagnosisResult> {
  const apiKey = getStoredGeminiApiKey();
  if (!apiKey) {
    throw new GeminiDiagnosisError(
      '尚未設定 Gemini API Key，請先點擊右上角「AI 設定」輸入您的個人金鑰。',
      'MISSING_API_KEY'
    );
  }

  const requestedModel = options?.modelOverride ?? getStoredGeminiModel();
  const cacheKey = `${ctx.symbol}:${ctx.timeframe}:${requestedModel}`;

  if (!options?.forceRefresh) {
    const cached = diagnosisMemoryCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.result, fromCache: true };
    }
  }

  const prompt = buildStockDiagnosisPrompt(ctx);
  const ai = new GoogleGenAI({ apiKey });

  let actualModel: GeminiModelId = requestedModel;
  let fallbackFrom: GeminiModelId | undefined;
  let rawText = '';

  try {
    rawText = await callInteractionsModel(ai, requestedModel, prompt);
  } catch (err) {
    const classified = classifyGeminiError(err);
    // 免費版 Key 使用 Hydrogen / Neon 撞到 429 速率/配額限制時，自動降級備援切換為 Flash-Lite 重試一次
    if (classified.code === 'RATE_LIMIT' && requestedModel !== 'gemini-3.5-flash-lite') {
      try {
        actualModel = 'gemini-3.5-flash-lite';
        fallbackFrom = requestedModel;
        rawText = await callInteractionsModel(ai, 'gemini-3.5-flash-lite', prompt);
      } catch (fallbackErr) {
        throw classifyGeminiError(fallbackErr);
      }
    } else {
      throw classified;
    }
  }

  if (!rawText) {
    throw new GeminiDiagnosisError(
      'Gemini 未回傳任何診斷文字，請重新嘗試一次。',
      'API_ERROR'
    );
  }

  const sections = parseDiagnosisSections(rawText);
  const result: StockDiagnosisResult = {
    symbol: ctx.symbol,
    model: actualModel,
    fallbackFrom,
    fromCache: false,
    rawText,
    sections:
      sections.length > 0
        ? sections
        : [{ title: 'AI 診斷摘要', bullets: [], paragraphs: [rawText] }],
    generatedAt: new Date().toISOString(),
  };

  diagnosisMemoryCache.set(cacheKey, {
    expiresAt: Date.now() + DIAGNOSIS_CACHE_TTL_MS,
    result,
  });

  return result;
}
