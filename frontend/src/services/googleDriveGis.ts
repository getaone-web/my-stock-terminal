import type {
  SyncActionResponse,
  SyncAuthResponse,
  SyncConflictInfo,
  SyncStatusResponse,
  WatchlistState,
} from '../types/market';
import {
  applyFullWatchlistPayload,
  buildFullWatchlistPayload,
  mergeFullWatchlistPayloads,
} from './localState';

const CLIENT_ID_KEY = 'stockpulse_gdrive_client_id';
const TOKEN_KEY = 'stockpulse_gdrive_token_v1';
const META_KEY = 'stockpulse_gdrive_meta_v1';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';

interface StoredToken {
  accessToken: string;
  expiresAt: number;
}

interface SyncMeta {
  folderId: string | null;
  fileId: string | null;
  remoteModifiedTime: string | null;
  lastSyncedAt: string | null;
  localDirty: boolean;
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (resp: GoogleTokenResponse) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => GoogleTokenClient;
        };
      };
    };
  }
}

let pendingConflictRemoteCache: WatchlistState | null = null;
let pendingConflicts: SyncConflictInfo[] = [];

export function getStoredGoogleClientId(): string {
  if (typeof window === 'undefined' || !window.localStorage) return '';
  return window.localStorage.getItem(CLIENT_ID_KEY) ?? '';
}

export function saveStoredGoogleClientId(clientId: string): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const trimmed = clientId.trim();
  if (trimmed) {
    window.localStorage.setItem(CLIENT_ID_KEY, trimmed);
  } else {
    window.localStorage.removeItem(CLIENT_ID_KEY);
  }
}

function getStoredToken(): StoredToken | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(TOKEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredToken;
    if (!parsed.accessToken) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveStoredToken(token: StoredToken | null): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  if (!token) {
    window.localStorage.removeItem(TOKEN_KEY);
  } else {
    window.localStorage.setItem(TOKEN_KEY, JSON.stringify(token));
  }
}

function getMeta(): SyncMeta {
  if (typeof window === 'undefined' || !window.localStorage) {
    return {
      folderId: null,
      fileId: null,
      remoteModifiedTime: null,
      lastSyncedAt: null,
      localDirty: false,
    };
  }
  try {
    const raw = window.localStorage.getItem(META_KEY);
    if (raw) return JSON.parse(raw) as SyncMeta;
  } catch {
    // 忽略
  }
  return {
    folderId: null,
    fileId: null,
    remoteModifiedTime: null,
    lastSyncedAt: null,
    localDirty: false,
  };
}

function saveMeta(patch: Partial<SyncMeta>): SyncMeta {
  const next = { ...getMeta(), ...patch };
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(META_KEY, JSON.stringify(next));
  }
  return next;
}

export function markLocalStateDirty(): void {
  saveMeta({ localDirty: true });
}

function hasValidToken(): boolean {
  const tok = getStoredToken();
  return tok !== null && Date.now() < tok.expiresAt - 60_000;
}

export function getGisSyncStatus(): SyncStatusResponse {
  const clientId = getStoredGoogleClientId();
  const tok = getStoredToken();
  const meta = getMeta();
  const valid = hasValidToken();

  if (!clientId) {
    return {
      credentials_exists: false,
      authenticated: false,
      sync_state: 'unconfigured',
      folder_path: '投資 / 股票市場',
      folder_id: meta.folderId,
      last_synced_at: meta.lastSyncedAt,
      pending_conflicts: pendingConflicts,
      message: '請貼上您的 Google OAuth Client ID，即可一鍵連結雲端硬碟同步自選股與畫線。',
    };
  }

  if (tok && !valid) {
    return {
      credentials_exists: true,
      authenticated: false,
      sync_state: 'auth_expired',
      folder_path: '投資 / 股票市場',
      folder_id: meta.folderId,
      last_synced_at: meta.lastSyncedAt,
      pending_conflicts: pendingConflicts,
      message: 'Google 授權已過期，請點擊「重新連結 Google 雲端硬碟」恢復同步。',
    };
  }

  if (!valid) {
    return {
      credentials_exists: true,
      authenticated: false,
      sync_state: 'unconfigured',
      folder_path: '投資 / 股票市場',
      folder_id: meta.folderId,
      last_synced_at: meta.lastSyncedAt,
      pending_conflicts: pendingConflicts,
      message: '已儲存 Client ID，請點擊「連結 Google 雲端硬碟」完成授權登入。',
    };
  }

  if (pendingConflicts.length > 0) {
    return {
      credentials_exists: true,
      authenticated: true,
      sync_state: 'conflict',
      folder_path: '投資 / 股票市場',
      folder_id: meta.folderId,
      last_synced_at: meta.lastSyncedAt,
      pending_conflicts: pendingConflicts,
      message: '偵測到雲端與本機同時有修改，請選擇合併方式。',
    };
  }

  return {
    credentials_exists: true,
    authenticated: true,
    sync_state: 'synced',
    folder_path: '投資 / 股票市場',
    folder_id: meta.folderId,
    last_synced_at: meta.lastSyncedAt,
    pending_conflicts: [],
    message: '已透過 Google Identity Services 連結您的「投資 / 股票市場」資料夾。',
  };
}

async function ensureGisLoaded(): Promise<void> {
  if (window.google?.accounts?.oauth2) return;

  await new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src*="accounts.google.com/gsi/client"]'
    );
    const start = Date.now();
    const checkTimer = window.setInterval(() => {
      if (window.google?.accounts?.oauth2) {
        window.clearInterval(checkTimer);
        resolve();
      } else if (Date.now() - start > 8000) {
        window.clearInterval(checkTimer);
        reject(new Error('無法載入 Google Identity Services 腳本，請檢查網路連線或廣告攔截器。'));
      }
    }, 100);

    if (!existing) {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }
  });
}

export function isIosStandalonePwa(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIosDevice =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIosDevice) return false;

  const navStandalone = Boolean(
    (navigator as Navigator & { standalone?: boolean }).standalone
  );
  const displayStandalone =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  return navStandalone || displayStandalone;
}

function saveGisTokenResult(tokenResp: GoogleTokenResponse): SyncAuthResponse {
  if (!tokenResp.access_token) {
    throw new Error('未取得 Google 存取權杖。');
  }

  const expiresInSec = Number(tokenResp.expires_in ?? 3500);
  saveStoredToken({
    accessToken: tokenResp.access_token,
    expiresAt: Date.now() + expiresInSec * 1000,
  });

  return {
    authenticated: true,
    message: '已成功連結 Google 雲端硬碟！',
    status: getGisSyncStatus(),
  };
}

function requestGisTokenInteractive(clientId: string): Promise<SyncAuthResponse> {
  return new Promise<SyncAuthResponse>((resolve, reject) => {
    const oauth2 = window.google?.accounts?.oauth2;
    if (!oauth2) {
      reject(new Error('Google OAuth2 用戶端尚未就緒，請稍後再試。'));
      return;
    }

    const tokenClient = oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: (resp) => {
        if (resp.error) {
          reject(new Error(resp.error_description || resp.error));
          return;
        }
        try {
          resolve(saveGisTokenResult(resp));
        } catch (err) {
          reject(err instanceof Error ? err : new Error('儲存 Google 授權失敗。'));
        }
      },
      error_callback: (err) => {
        if (err.type === 'popup_failed_to_open') {
          reject(
            new Error(
              '瀏覽器封鎖了 Google 登入彈窗，請在 Safari 設定允許「彈出式視窗」後再試一次。'
            )
          );
          return;
        }
        if (err.type === 'popup_closed') {
          reject(new Error('已關閉 Google 登入視窗，尚未完成授權。'));
          return;
        }
        reject(new Error(err.message || err.type || '使用者取消了 Google 登入授權。'));
      },
    });

    tokenClient.requestAccessToken({ prompt: 'consent' });
  });
}

export function authenticateGisDrive(clientIdOverride?: string): Promise<SyncAuthResponse> {
  if (clientIdOverride !== undefined) {
    saveStoredGoogleClientId(clientIdOverride);
  }

  if (isIosStandalonePwa()) {
    return Promise.reject(
      new Error(
        '偵測到目前以舊版 iPhone 獨立桌面模式開啟，iOS 系統會封鎖此模式的 Google 登入授權。請刪除此桌面捷徑後，從 Safari 重新點「分享 → 加入主畫面」即可正常登入。'
      )
    );
  }

  const clientId = getStoredGoogleClientId();
  if (!clientId) {
    return Promise.reject(new Error('請先輸入您的 Google OAuth Client ID。'));
  }

  // 若 GIS 腳本已載入，直接於同步點擊事件堆疊中呼出授權彈窗，避免被 Mobile Safari 擋下
  if (window.google?.accounts?.oauth2) {
    return requestGisTokenInteractive(clientId);
  }

  return ensureGisLoaded().then(() => requestGisTokenInteractive(clientId));
}

async function driveFetch(pathOrUrl: string, init?: RequestInit): Promise<Response> {
  const tok = getStoredToken();
  if (!tok || !hasValidToken()) {
    saveStoredToken(null);
    throw new Error('Google 登入授權已過期，請重新連結。');
  }

  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${DRIVE_API_BASE}${pathOrUrl}`;
  const resp = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${tok.accessToken}`,
      ...(init?.headers ?? {}),
    },
  });

  if (resp.status === 401) {
    saveStoredToken({ accessToken: tok.accessToken, expiresAt: 0 });
    throw new Error('Google 授權已失效（401），請點擊重新連結。');
  }
  return resp;
}

async function findOrCreateFolder(name: string, parentId: string): Promise<string> {
  const q = `name = '${name.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.folder' and '${parentId}' in parents and trashed = false`;
  const listResp = await driveFetch(
    `/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive`
  );
  if (!listResp.ok) {
    throw new Error(`查詢資料夾「${name}」失敗（HTTP ${listResp.status}）`);
  }
  const listJson = (await listResp.json()) as { files?: Array<{ id: string }> };
  if (listJson.files && listJson.files.length > 0) {
    return listJson.files[0].id;
  }

  const createResp = await driveFetch('/files', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentId],
    }),
  });
  if (!createResp.ok) {
    throw new Error(`建立資料夾「${name}」失敗（HTTP ${createResp.status}）`);
  }
  const created = (await createResp.json()) as { id: string };
  return created.id;
}

async function ensureStockMarketFolderId(): Promise<string> {
  const meta = getMeta();
  if (meta.folderId) {
    const check = await driveFetch(`/files/${meta.folderId}?fields=id,trashed`);
    if (check.ok) {
      const body = (await check.json()) as { trashed?: boolean };
      if (!body.trashed) return meta.folderId;
    }
  }
  const rootId = await findOrCreateFolder('投資', 'root');
  const subId = await findOrCreateFolder('股票市場', rootId);
  saveMeta({ folderId: subId });
  return subId;
}

async function findWatchlistFile(
  folderId: string
): Promise<{ id: string; modifiedTime: string } | null> {
  const q = `name = 'watchlist.json' and '${folderId}' in parents and trashed = false`;
  const resp = await driveFetch(
    `/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime)&spaces=drive`
  );
  if (!resp.ok) {
    throw new Error(`查詢 watchlist.json 失敗（HTTP ${resp.status}）`);
  }
  const json = (await resp.json()) as {
    files?: Array<{ id: string; modifiedTime: string }>;
  };
  return json.files && json.files.length > 0 ? json.files[0] : null;
}

async function downloadWatchlistFile(fileId: string): Promise<WatchlistState> {
  const resp = await driveFetch(`/files/${fileId}?alt=media`);
  if (!resp.ok) {
    throw new Error(`讀取雲端 watchlist.json 失敗（HTTP ${resp.status}）`);
  }
  return (await resp.json()) as WatchlistState;
}

async function uploadWatchlistFile(
  folderId: string,
  existingFileId: string | null,
  payload: WatchlistState
): Promise<{ id: string; modifiedTime: string }> {
  const boundary = `-------stockpulse${Date.now()}`;
  const metadata = existingFileId
    ? { name: 'watchlist.json', mimeType: 'application/json' }
    : { name: 'watchlist.json', parents: [folderId], mimeType: 'application/json' };

  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json\r\n\r\n` +
    `${JSON.stringify(payload, null, 2)}\r\n` +
    `--${boundary}--`;

  const uploadUrl = existingFileId
    ? `${DRIVE_UPLOAD_BASE}/files/${existingFileId}?uploadType=multipart&fields=id,modifiedTime`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,modifiedTime`;

  const resp = await driveFetch(uploadUrl, {
    method: existingFileId ? 'PATCH' : 'POST',
    headers: {
      'Content-Type': `multipart/related; boundary="${boundary}"`,
    },
    body,
  });

  if (!resp.ok) {
    throw new Error(`上傳 watchlist.json 失敗（HTTP ${resp.status}）`);
  }
  return (await resp.json()) as { id: string; modifiedTime: string };
}

export async function pullGisDrive(): Promise<SyncActionResponse> {
  if (!hasValidToken()) {
    return { synced_files: [], conflicts: [], status: getGisSyncStatus() };
  }

  const folderId = await ensureStockMarketFolderId();
  const remoteFile = await findWatchlistFile(folderId);
  const meta = getMeta();
  const syncedFiles: string[] = [];
  pendingConflicts = [];
  pendingConflictRemoteCache = null;

  if (remoteFile) {
    const remoteChanged =
      !meta.remoteModifiedTime || remoteFile.modifiedTime !== meta.remoteModifiedTime;

    if (remoteChanged) {
      const remoteData = await downloadWatchlistFile(remoteFile.id);
      const localData = buildFullWatchlistPayload();

      if (meta.localDirty && meta.remoteModifiedTime) {
        const conflict: SyncConflictInfo = {
          target: 'watchlist',
          symbol: null,
          local_updated_at: localData.updated_at,
          remote_updated_at: remoteData.updated_at || remoteFile.modifiedTime,
          local_count: localData.items.length,
          remote_count: remoteData.items.length,
          message: '另一台電腦與本機同時修改了看盤設定（自選股、指標或畫線），請選擇處理方式。',
        };
        pendingConflicts = [conflict];
        pendingConflictRemoteCache = remoteData;
        saveMeta({ fileId: remoteFile.id });
        return {
          synced_files: [],
          conflicts: pendingConflicts,
          status: getGisSyncStatus(),
        };
      }

      applyFullWatchlistPayload(remoteData);
      saveMeta({
        fileId: remoteFile.id,
        remoteModifiedTime: remoteFile.modifiedTime,
        lastSyncedAt: new Date().toISOString(),
        localDirty: false,
      });
      syncedFiles.push('watchlist.json');
    }
  } else {
    // 雲端尚未建立 watchlist.json，自動將本機資料初始化上傳
    const payload = buildFullWatchlistPayload();
    const uploaded = await uploadWatchlistFile(folderId, null, payload);
    saveMeta({
      fileId: uploaded.id,
      remoteModifiedTime: uploaded.modifiedTime,
      lastSyncedAt: new Date().toISOString(),
      localDirty: false,
    });
    syncedFiles.push('watchlist.json');
  }

  return {
    synced_files: syncedFiles,
    conflicts: [],
    status: getGisSyncStatus(),
  };
}

export async function pushGisDrive(): Promise<SyncActionResponse> {
  if (!hasValidToken()) {
    return { synced_files: [], conflicts: [], status: getGisSyncStatus() };
  }

  const folderId = await ensureStockMarketFolderId();
  const remoteFile = await findWatchlistFile(folderId);
  const meta = getMeta();
  const localData = buildFullWatchlistPayload();

  if (
    remoteFile &&
    meta.remoteModifiedTime &&
    remoteFile.modifiedTime !== meta.remoteModifiedTime
  ) {
    const remoteData = await downloadWatchlistFile(remoteFile.id);
    const conflict: SyncConflictInfo = {
      target: 'watchlist',
      symbol: null,
      local_updated_at: localData.updated_at,
      remote_updated_at: remoteData.updated_at || remoteFile.modifiedTime,
      local_count: localData.items.length,
      remote_count: remoteData.items.length,
      message: '上傳前偵測到雲端 watchlist.json 已被其他裝置更新，為防止覆蓋已暫停寫入。',
    };
    pendingConflicts = [conflict];
    pendingConflictRemoteCache = remoteData;
    saveMeta({ fileId: remoteFile.id });
    return {
      synced_files: [],
      conflicts: pendingConflicts,
      status: getGisSyncStatus(),
    };
  }

  const uploaded = await uploadWatchlistFile(
    folderId,
    remoteFile?.id ?? meta.fileId,
    localData
  );
  saveMeta({
    fileId: uploaded.id,
    remoteModifiedTime: uploaded.modifiedTime,
    lastSyncedAt: new Date().toISOString(),
    localDirty: false,
  });

  return {
    synced_files: ['watchlist.json'],
    conflicts: [],
    status: getGisSyncStatus(),
  };
}

export async function resolveGisConflict(
  strategy: 'merge' | 'keep_local' | 'use_remote'
): Promise<{ resolved: boolean; status: SyncStatusResponse }> {
  const folderId = await ensureStockMarketFolderId();
  const remoteFile = await findWatchlistFile(folderId);
  const meta = getMeta();
  const localData = buildFullWatchlistPayload();
  const remoteData =
    pendingConflictRemoteCache ??
    (remoteFile ? await downloadWatchlistFile(remoteFile.id) : null);

  if (strategy === 'use_remote' && remoteData) {
    applyFullWatchlistPayload(remoteData);
    saveMeta({
      fileId: remoteFile?.id ?? meta.fileId,
      remoteModifiedTime: remoteFile?.modifiedTime ?? meta.remoteModifiedTime,
      lastSyncedAt: new Date().toISOString(),
      localDirty: false,
    });
  } else {
    const finalPayload =
      strategy === 'merge' && remoteData
        ? mergeFullWatchlistPayloads(localData, remoteData)
        : localData;
    applyFullWatchlistPayload(finalPayload);
    const uploaded = await uploadWatchlistFile(
      folderId,
      remoteFile?.id ?? meta.fileId,
      finalPayload
    );
    saveMeta({
      fileId: uploaded.id,
      remoteModifiedTime: uploaded.modifiedTime,
      lastSyncedAt: new Date().toISOString(),
      localDirty: false,
    });
  }

  pendingConflicts = [];
  pendingConflictRemoteCache = null;

  return {
    resolved: true,
    status: getGisSyncStatus(),
  };
}
