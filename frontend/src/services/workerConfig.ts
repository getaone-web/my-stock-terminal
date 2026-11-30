export const WORKER_URL_STORAGE_KEY = 'stockpulse_proxy_worker_url_v1';

/** 正規化並驗證 Cloudflare Worker 網址（僅允許 https:// 或本機測試 http://127.0.0.1 / localhost） */
export function normalizeWorkerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const isHttps = parsed.protocol === 'https:';
    const isLocalHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
    if (!isHttps && !isLocalHttp) {
      return '';
    }
    return `${parsed.origin}${parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

export function getStoredWorkerUrl(): string {
  if (typeof window === 'undefined' || !window.localStorage) return '';
  try {
    const raw = window.localStorage.getItem(WORKER_URL_STORAGE_KEY) || '';
    return normalizeWorkerUrl(raw);
  } catch {
    return '';
  }
}

export function saveStoredWorkerUrl(raw: string): string {
  const normalized = normalizeWorkerUrl(raw);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      if (normalized) {
        window.localStorage.setItem(WORKER_URL_STORAGE_KEY, normalized);
      } else {
        window.localStorage.removeItem(WORKER_URL_STORAGE_KEY);
      }
    } catch {
      // 忽略瀏覽器儲存限制
    }
  }
  return normalized;
}

export interface WorkerHealthResult {
  ok: boolean;
  normalizedUrl: string;
  latencyMs: number;
  message: string;
}

export async function testWorkerHealth(rawUrl: string): Promise<WorkerHealthResult> {
  const normalizedUrl = normalizeWorkerUrl(rawUrl);
  if (!normalizedUrl) {
    return {
      ok: false,
      normalizedUrl: '',
      latencyMs: 0,
      message: '網址格式無效，請輸入以 https:// 開頭的 Cloudflare Worker 網址。',
    };
  }

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(new Error('連線逾時')), 5000);

  try {
    const resp = await fetch(`${normalizedUrl}/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    const elapsed = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt)
    );

    if (!resp.ok) {
      return {
        ok: false,
        normalizedUrl,
        latencyMs: elapsed,
        message: `Worker 回應異常（HTTP ${resp.status}），請確認已正確部署最新程式碼。`,
      };
    }

    const json = (await resp.json()) as { ok?: boolean; service?: string };
    if (json.ok !== true || json.service !== 'stockpulse-proxy') {
      return {
        ok: false,
        normalizedUrl,
        latencyMs: elapsed,
        message: '此網址不是 StockPulse 官方即時通道 Worker，請確認貼入的是本專案程式碼。',
      };
    }

    return {
      ok: true,
      normalizedUrl,
      latencyMs: elapsed,
      message: `連線成功（延遲 ${elapsed} ms），台股已切換為證交所／櫃買官方即時通道！`,
    };
  } catch (err) {
    const elapsed = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt)
    );
    const reason = err instanceof Error ? err.message : '無法連線';
    return {
      ok: false,
      normalizedUrl,
      latencyMs: elapsed,
      message: `無法連線至 Worker（${reason}），請檢查網址是否正確或是否已完成部署。`,
    };
  } finally {
    window.clearTimeout(timer);
  }
}
