/**
 * 多節點備援 CORS Proxy 輪詢機制（含併發節流與快速失敗切換）
 * 依序嘗試公開免費代理，解決純前端瀏覽器直接呼叫 Yahoo Finance / RSS 的 CORS 阻擋。
 */

interface ProxyNode {
  name: string;
  buildUrl: (targetUrl: string) => string;
  parseWrapper?: (text: string) => string;
}

const PROXY_NODES: ProxyNode[] = [
  {
    name: 'allorigins-raw',
    buildUrl: (url) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
  },
  {
    name: 'codetabs',
    buildUrl: (url) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}`,
  },
  {
    name: 'cors.lol',
    buildUrl: (url) => `https://api.cors.lol/?url=${encodeURIComponent(url)}`,
  },
  {
    name: 'allorigins-json',
    buildUrl: (url) => `https://api.allorigins.win/get?url=${encodeURIComponent(url)}`,
    parseWrapper: (text: string) => {
      const parsed = JSON.parse(text) as { contents?: string };
      if (typeof parsed.contents !== 'string') {
        throw new Error('allorigins 回應格式無效');
      }
      return parsed.contents;
    },
  },
];

let lastHealthyProxyIndex = 0;

// 限制同時透過公開 CORS Proxy 發出的連線數，避免瞬間併發觸發 429 限流
const MAX_PROXY_CONCURRENCY = 3;
let activeProxyCount = 0;
const waitQueue: Array<() => void> = [];

async function acquireProxySlot(): Promise<void> {
  if (activeProxyCount < MAX_PROXY_CONCURRENCY) {
    activeProxyCount += 1;
    return;
  }
  await new Promise<void>((resolve) => {
    waitQueue.push(resolve);
  });
  activeProxyCount += 1;
}

function releaseProxySlot(): void {
  activeProxyCount = Math.max(0, activeProxyCount - 1);
  const next = waitQueue.shift();
  if (next) next();
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(new Error('請求逾時')), timeoutMs);
  try {
    return await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json, text/plain, application/xml, text/xml, */*',
      },
    });
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * 透過多節點 CORS Proxy 輪詢抓取純文字（JSON 字串或 XML 字串）。
 * 若 allowDirectFirst 為 true（僅限 FinMind 等確定支援 CORS 的 API），會先嘗試直連。
 */
import { getStoredWorkerUrl } from './workerConfig';

export async function fetchTextWithCorsFallback(
  targetUrl: string,
  options?: { allowDirectFirst?: boolean; timeoutMs?: number }
): Promise<{ text: string; via: string }> {
  const timeoutMs = options?.timeoutMs ?? 3000;
  const errors: string[] = [];

  if (options?.allowDirectFirst) {
    try {
      const resp = await fetchWithTimeout(targetUrl, Math.max(timeoutMs, 7000));
      if (resp.ok) {
        const text = await resp.text();
        if (text && text.trim().length > 0) {
          return { text, via: 'direct' };
        }
      }
      errors.push(`direct: HTTP ${resp.status}`);
    } catch (err) {
      errors.push(`direct: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  // 優先透過個人 Cloudflare Worker 轉發（專屬免費通道，無公開代理限流問題）
  const workerUrl = getStoredWorkerUrl();
  if (workerUrl) {
    try {
      const resp = await fetchWithTimeout(
        `${workerUrl}/proxy?url=${encodeURIComponent(targetUrl)}`,
        Math.max(timeoutMs, 5000)
      );
      if (resp.ok) {
        const text = await resp.text();
        if (text && text.trim().length > 0) {
          const head = text.trimStart().slice(0, 80).toLowerCase();
          if (!head.startsWith('<!doctype html') && !head.startsWith('<html')) {
            return { text, via: 'cloudflare-worker' };
          }
        }
      }
      errors.push(`cloudflare-worker: HTTP ${resp.status}`);
    } catch (err) {
      errors.push(`cloudflare-worker: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  await acquireProxySlot();
  try {
    const total = PROXY_NODES.length;
    for (let offset = 0; offset < total; offset++) {
      const idx = (lastHealthyProxyIndex + offset) % total;
      const node = PROXY_NODES[idx];
      const proxiedUrl = node.buildUrl(targetUrl);

      try {
        const resp = await fetchWithTimeout(proxiedUrl, timeoutMs);
        if (!resp.ok) {
          errors.push(`${node.name}: HTTP ${resp.status}`);
          continue;
        }
        const rawText = await resp.text();
        const text = node.parseWrapper ? node.parseWrapper(rawText) : rawText;
        if (!text || text.trim().length === 0) {
          errors.push(`${node.name}: empty`);
          continue;
        }
        const head = text.trimStart().slice(0, 80).toLowerCase();
        if (head.startsWith('<!doctype html') || head.startsWith('<html')) {
          errors.push(`${node.name}: HTML error`);
          continue;
        }
        lastHealthyProxyIndex = idx;
        return { text, via: node.name };
      } catch (err) {
        errors.push(`${node.name}: ${err instanceof Error ? err.message : 'timeout'}`);
      }
    }
  } finally {
    releaseProxySlot();
  }

  throw new Error(`所有資料來源代理節點皆無法連線（${errors.slice(0, 3).join('；')}）`);
}

export async function fetchJsonWithCorsFallback<T>(
  targetUrl: string,
  options?: { allowDirectFirst?: boolean; timeoutMs?: number }
): Promise<{ data: T; via: string }> {
  const { text, via } = await fetchTextWithCorsFallback(targetUrl, options);
  try {
    return { data: JSON.parse(text) as T, via };
  } catch {
    throw new Error(`JSON 解析失敗（來源：${via}）`);
  }
}
