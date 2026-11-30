/**
 * 與根目錄 worker/cloudflare-worker.js 同步的單檔程式碼，供使用者於設定彈窗一鍵複製部署至 Cloudflare Worker。
 */
export const CLOUDFLARE_WORKER_SOURCE = `/**
 * StockPulse TW-US 個人專屬免費 Cloudflare Worker 代理與台股官方即時通道
 * 功能：
 * 1. GET /health        -> 健康檢查，供前端測試連線與計算延遲
 * 2. GET /twse?ex_ch=.. -> 轉發台灣證交所／櫃買官方 MIS 即時報價（5 秒撮合）
 * 3. GET /proxy?url=... -> 僅限白名單網域的 CORS 轉發通道（避免公開代理限流）
 */

const ALLOWED_HOSTS = new Set([
  'mis.twse.com.tw',
  'openapi.twse.com.tw',
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com',
  'news.google.com',
  'api.finmindtrade.com',
]);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    },
  });
}

async function fetchTwseMis(exCh) {
  const apiUrl = \`https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=\${encodeURIComponent(
    exCh
  )}&json=1&delay=0\`;
  const baseHeaders = {
    'User-Agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    Referer: 'https://mis.twse.com.tw/stock/fibest.jsp',
    Accept: 'application/json, text/plain, */*',
  };

  let resp = await fetch(apiUrl, { headers: baseHeaders });
  let text = resp.ok ? await resp.text() : '';

  // 若首次缺乏 session cookie 導致無 msgArray，先訪問首頁取得 Set-Cookie 後重試一次
  if (!resp.ok || !text.includes('msgArray')) {
    const initResp = await fetch('https://mis.twse.com.tw/stock/index.jsp', {
      headers: { 'User-Agent': baseHeaders['User-Agent'] },
    });
    const setCookie = initResp.headers.get('set-cookie');
    const cookieHeader = setCookie ? setCookie.split(';')[0] : '';
    resp = await fetch(apiUrl, {
      headers: cookieHeader ? { ...baseHeaders, Cookie: cookieHeader } : baseHeaders,
    });
    text = await resp.text();
  }

  return new Response(text, {
    status: resp.status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    },
  });
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method !== 'GET') {
      return jsonResponse({ ok: false, error: '僅允許 GET 與 OPTIONS 請求' }, 405);
    }

    const reqUrl = new URL(request.url);
    const path = reqUrl.pathname.replace(/\\/+$/, '') || '/';

    if (path === '/' || path === '/health') {
      return jsonResponse({
        ok: true,
        service: 'stockpulse-proxy',
        version: '1.0.0',
        timestamp: new Date().toISOString(),
      });
    }

    if (path === '/twse') {
      const exCh = (reqUrl.searchParams.get('ex_ch') || '').trim();
      if (!exCh || !/^[a-zA-Z0-9._|-]+$/.test(exCh)) {
        return jsonResponse({ ok: false, error: 'ex_ch 參數格式無效' }, 400);
      }
      try {
        return await fetchTwseMis(exCh);
      } catch (err) {
        return jsonResponse(
          { ok: false, error: err instanceof Error ? err.message : 'TWSE MIS 轉發失敗' },
          502
        );
      }
    }

    if (path === '/proxy') {
      const targetRaw = (reqUrl.searchParams.get('url') || '').trim();
      if (!targetRaw) {
        return jsonResponse({ ok: false, error: '缺少 url 參數' }, 400);
      }

      let targetUrl;
      try {
        targetUrl = new URL(targetRaw);
      } catch {
        return jsonResponse({ ok: false, error: '目標網址格式無效' }, 400);
      }

      if (targetUrl.protocol !== 'https:' || !ALLOWED_HOSTS.has(targetUrl.hostname.toLowerCase())) {
        return jsonResponse(
          { ok: false, error: \`拒絕未授權網域：\${targetUrl.hostname}\` },
          403
        );
      }

      try {
        const upstream = await fetch(targetUrl.toString(), {
          method: 'GET',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            Accept: 'application/json, text/plain, application/xml, text/xml, */*',
          },
        });
        const body = await upstream.text();
        const contentType =
          upstream.headers.get('content-type') || 'application/json; charset=utf-8';
        return new Response(body, {
          status: upstream.status,
          headers: {
            'Content-Type': contentType,
            'Cache-Control': 'no-store',
            ...CORS_HEADERS,
          },
        });
      } catch (err) {
        return jsonResponse(
          { ok: false, error: err instanceof Error ? err.message : '上游連線失敗' },
          502
        );
      }
    }

    return jsonResponse({ ok: false, error: '找不到指定路由' }, 404);
  },
};
`;
