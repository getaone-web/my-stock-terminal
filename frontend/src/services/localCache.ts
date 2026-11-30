/**
 * 前端 localStorage TTL 快取管理（支援 stale 過期降級與配額自動清理）
 */

const CACHE_PREFIX = 'sp_cache_v3:';

interface CacheEnvelope<T> {
  payload: T;
  updatedAt: string;
  expiresAt: number;
}

export interface CacheReadResult<T> {
  data: T | null;
  stale: boolean;
  cachedAt: string | null;
}

export function getLocalCache<T>(key: string, allowStale = false): CacheReadResult<T> {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { data: null, stale: false, cachedAt: null };
  }

  try {
    const raw = window.localStorage.getItem(`${CACHE_PREFIX}${key}`);
    if (!raw) {
      return { data: null, stale: false, cachedAt: null };
    }
    const parsed = JSON.parse(raw) as CacheEnvelope<T>;
    const isExpired = Date.now() > parsed.expiresAt;
    if (isExpired && !allowStale) {
      return { data: null, stale: true, cachedAt: parsed.updatedAt };
    }
    return {
      data: parsed.payload,
      stale: isExpired,
      cachedAt: parsed.updatedAt,
    };
  } catch {
    return { data: null, stale: false, cachedAt: null };
  }
}

export function setLocalCache<T>(key: string, payload: T, ttlSeconds: number): void {
  if (typeof window === 'undefined' || !window.localStorage) return;

  const envelope: CacheEnvelope<T> = {
    payload,
    updatedAt: new Date().toISOString(),
    expiresAt: Date.now() + Math.max(1, ttlSeconds) * 1000,
  };
  const serialized = JSON.stringify(envelope);
  const fullKey = `${CACHE_PREFIX}${key}`;

  try {
    window.localStorage.setItem(fullKey, serialized);
  } catch {
    // 若 localStorage 空間不足，清除最舊的一半快取後重試
    pruneOldestCaches();
    try {
      window.localStorage.setItem(fullKey, serialized);
    } catch {
      // 忽略極端容量不足錯誤
    }
  }
}

export function removeLocalCache(key: string): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.removeItem(`${CACHE_PREFIX}${key}`);
  } catch {
    // 忽略移除錯誤
  }
}

function pruneOldestCaches(): void {
  try {
    const entries: Array<{ key: string; updatedAt: string }> = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k || !k.startsWith(CACHE_PREFIX)) continue;
      try {
        const parsed = JSON.parse(window.localStorage.getItem(k) || '{}') as {
          updatedAt?: string;
        };
        entries.push({ key: k, updatedAt: parsed.updatedAt || '' });
      } catch {
        entries.push({ key: k, updatedAt: '' });
      }
    }
    entries.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    const removeCount = Math.max(1, Math.ceil(entries.length / 2));
    for (let i = 0; i < removeCount; i++) {
      window.localStorage.removeItem(entries[i].key);
    }
  } catch {
    // 忽略清理錯誤
  }
}
