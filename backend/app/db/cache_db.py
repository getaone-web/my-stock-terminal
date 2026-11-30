from __future__ import annotations

import json
import sqlite3
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional, Tuple

from app.config import CACHE_DB_PATH

_DB_LOCK = threading.RLock()
_INITIALIZED_PATHS: set[str] = set()


def _resolve_db_path(db_path: Optional[Path] = None) -> Path:
    return Path(db_path) if db_path is not None else CACHE_DB_PATH


def _connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=10.0, check_same_thread=False)
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    return conn


def init_cache_db(db_path: Optional[Path] = None) -> None:
    """初始化 SQLite WAL 模式快取資料庫與資料表結構。"""
    target = _resolve_db_path(db_path)
    key = str(target.resolve())
    with _DB_LOCK:
        conn = _connect(target)
        try:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS cache_entries (
                    cache_key TEXT PRIMARY KEY,
                    payload TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    expires_at REAL NOT NULL
                )
                """
            )
            conn.commit()
            _INITIALIZED_PATHS.add(key)
        finally:
            conn.close()


def _ensure_initialized(db_path: Path) -> None:
    key = str(db_path.resolve())
    if key not in _INITIALIZED_PATHS or not db_path.exists():
        init_cache_db(db_path)


def get_cache(
    key: str,
    allow_stale: bool = False,
    db_path: Optional[Path] = None,
) -> Tuple[Any, bool, Optional[str]]:
    """
    讀取指定快取鍵值。

    回傳值為 `(payload, is_stale, updated_at)`：
    - 查無資料或過期且 `allow_stale=False` 時，回傳 `(None, False, None)`。
    - 尚未過期時，回傳 `(payload, False, updated_at)`。
    - 已過期但 `allow_stale=True` 時，回傳 `(payload, True, updated_at)` 作為離線降級備援。
    """
    target = _resolve_db_path(db_path)
    with _DB_LOCK:
        _ensure_initialized(target)
        conn = _connect(target)
        try:
            row = conn.execute(
                "SELECT payload, updated_at, expires_at FROM cache_entries WHERE cache_key = ?",
                (key,),
            ).fetchone()
        finally:
            conn.close()

    if row is None:
        return None, False, None

    payload_text, updated_at, expires_at = row
    is_expired = time.time() > float(expires_at)
    if is_expired and not allow_stale:
        return None, False, None

    try:
        data = json.loads(payload_text)
    except json.JSONDecodeError:
        return None, False, None

    return data, is_expired, updated_at


def set_cache(
    key: str,
    payload: Any,
    ttl_seconds: float,
    db_path: Optional[Path] = None,
) -> str:
    """
    將資料寫入 SQLite 快取（支援任何可 JSON 序列化之物件）。

    回傳寫入時的 UTC ISO 時間字串 `updated_at`。
    """
    target = _resolve_db_path(db_path)
    updated_at = datetime.now(timezone.utc).isoformat()
    expires_at = time.time() + max(0.0, float(ttl_seconds))
    serialized = json.dumps(payload, ensure_ascii=False, default=str)

    with _DB_LOCK:
        _ensure_initialized(target)
        conn = _connect(target)
        try:
            conn.execute(
                """
                INSERT INTO cache_entries (cache_key, payload, updated_at, expires_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(cache_key) DO UPDATE SET
                    payload = excluded.payload,
                    updated_at = excluded.updated_at,
                    expires_at = excluded.expires_at
                """,
                (key, serialized, updated_at, expires_at),
            )
            conn.commit()
        finally:
            conn.close()

    return updated_at


def delete_cache(key: str, db_path: Optional[Path] = None) -> None:
    """刪除指定快取鍵值。"""
    target = _resolve_db_path(db_path)
    with _DB_LOCK:
        _ensure_initialized(target)
        conn = _connect(target)
        try:
            conn.execute("DELETE FROM cache_entries WHERE cache_key = ?", (key,))
            conn.commit()
        finally:
            conn.close()


def clear_expired(db_path: Optional[Path] = None) -> int:
    """清除所有已過期的快取紀錄，並回傳清除筆數。"""
    target = _resolve_db_path(db_path)
    now = time.time()
    with _DB_LOCK:
        _ensure_initialized(target)
        conn = _connect(target)
        try:
            cursor = conn.execute("DELETE FROM cache_entries WHERE expires_at < ?", (now,))
            conn.commit()
            return int(cursor.rowcount or 0)
        finally:
            conn.close()
