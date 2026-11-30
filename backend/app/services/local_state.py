from __future__ import annotations

import json
import os
import platform
import re
import tempfile
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

from app.config import (
    DEFAULT_WATCHLIST_ITEMS,
    DRAWINGS_DIR,
    LOCAL_STATE_DIR,
    ensure_directories,
)
from app.models.schemas import (
    DrawingObject,
    SymbolDrawingsState,
    SyncConflictInfo,
    UserPreferences,
    WatchlistItem,
    WatchlistState,
)

# 允許的股票代碼字元：英數字、點號、減號、底線、^（指數用）
_VALID_SYMBOL_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._^-]{0,31}$")
# 用於相容 Python 3.9 fromisoformat 的小數秒數正規化
_FRACTIONAL_SECONDS_PATTERN = re.compile(r"(\.\d+)")


def utc_now_iso() -> str:
    """回傳目前 UTC 時間的 ISO-8601 字串（含 Z 結尾）。"""
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def parse_iso_datetime(value: Optional[str]) -> datetime:
    """
    安全解析 ISO-8601 時間字串（相容 Python 3.9–3.12 與 Google Drive modifiedTime）。
    無法解析或空值時回傳 UTC 最小時間，避免比較時拋出例外。
    """
    if not value or not isinstance(value, str):
        return datetime.min.replace(tzinfo=timezone.utc)

    raw = value.strip()
    if not raw:
        return datetime.min.replace(tzinfo=timezone.utc)

    if raw.endswith("Z") or raw.endswith("z"):
        raw = raw[:-1] + "+00:00"

    # Python 3.9 的 fromisoformat 僅接受 3 或 6 位小數秒數，統一補齊或截斷為 6 位
    def _normalize_fraction(match: re.Match[str]) -> str:
        digits = match.group(1)[1:]
        if len(digits) < 6:
            digits = digits.ljust(6, "0")
        elif len(digits) > 6:
            digits = digits[:6]
        return "." + digits

    normalized = _FRACTIONAL_SECONDS_PATTERN.sub(_normalize_fraction, raw, count=1)

    try:
        dt = datetime.fromisoformat(normalized)
    except ValueError:
        return datetime.min.replace(tzinfo=timezone.utc)

    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _latest_iso_with_now(*timestamps: Optional[str]) -> str:
    """回傳指定時間戳與現在 UTC 時間中最新的一個，避免跨機時鐘偏移造成時間倒退。"""
    now_iso = utc_now_iso()
    best_iso = now_iso
    best_dt = parse_iso_datetime(now_iso)

    for ts in timestamps:
        if not ts:
            continue
        dt = parse_iso_datetime(ts)
        if dt > best_dt:
            best_dt = dt
            best_iso = ts
    return best_iso


def sanitize_symbol(symbol: str) -> str:
    """
    將股票代碼正規化並防止路徑穿越攻擊（如 ../、/、\\）。
    例如 ' 2330.tw ' -> '2330.TW'、'nvda' -> 'NVDA'。
    """
    if not isinstance(symbol, str):
        raise ValueError("股票代碼必須為字串。")

    cleaned = symbol.strip().upper()
    if not cleaned:
        raise ValueError("股票代碼不可為空白。")

    if ".." in cleaned or "/" in cleaned or "\\" in cleaned or "\x00" in cleaned:
        raise ValueError(f"無效的股票代碼格式（包含禁止字元）：{symbol!r}")

    if not _VALID_SYMBOL_PATTERN.match(cleaned):
        raise ValueError(f"無效的股票代碼格式：{symbol!r}")

    return cleaned


def drawing_filename(symbol: str) -> str:
    """回傳指定股票代碼對應的畫線檔案名稱（如 '2330.TW.json'）。"""
    safe = sanitize_symbol(symbol)
    return f"{safe}.json"


def atomic_write_json(path: Path, data: Any) -> None:
    """
    以原子方式寫入 JSON 檔案（先寫入同目錄暫存檔並 fsync，再以 os.replace 取代），
    防止寫入中途斷電、程式中斷或併發讀取導致 JSON 損毀。
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Optional[Path] = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=str(path.parent),
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp_file:
            tmp_path = Path(tmp_file.name)
            json.dump(data, tmp_file, ensure_ascii=False, indent=2)
            tmp_file.write("\n")
            tmp_file.flush()
            os.fsync(tmp_file.fileno())
        os.replace(str(tmp_path), str(path))
    except Exception:
        if tmp_path is not None and tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise


def _read_json_file(path: Path) -> Any:
    """讀取 UTF-8 JSON 檔案。"""
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def _generate_device_id() -> str:
    """產生這台電腦專屬且可讀的裝置識別碼。"""
    sys_name = platform.system().lower() or "device"
    if sys_name == "darwin":
        prefix = "mac"
    elif sys_name == "windows":
        prefix = "win"
    else:
        prefix = re.sub(r"[^a-z0-9]", "", sys_name)[:8] or "dev"
    return f"{prefix}-{uuid.uuid4().hex[:10]}"


def merge_watchlist_states(
    local: WatchlistState,
    remote: WatchlistState,
) -> WatchlistState:
    """
    確定性智慧合併兩份自選股狀態（LWW-Element-Set 概念）：
    1. 以 symbol 為主鍵，完整保留兩台電腦各自新增的股票。
    2. 結合雙方的 deleted_symbols（刪除墓碑與時間戳）與各股票的 added_at：
       - 若刪除時間 >= 加入時間，則視為已刪除（不復活）並保留刪除紀錄。
       - 若加入時間 > 刪除時間，則視為刪除後重新加入，予以保留。
    3. preferences 取整體 updated_at 較新的一側。
    """
    local_state_dt = parse_iso_datetime(local.updated_at)
    remote_state_dt = parse_iso_datetime(remote.updated_at)

    # 1. 合併雙方刪除墓碑（同一代碼保留較新的刪除時間）
    merged_deleted: Dict[str, str] = {}
    for source_deleted in (local.deleted_symbols, remote.deleted_symbols):
        for raw_sym, del_ts in source_deleted.items():
            try:
                sym = sanitize_symbol(raw_sym)
            except ValueError:
                continue
            existing_ts = merged_deleted.get(sym)
            if existing_ts is None or parse_iso_datetime(del_ts) > parse_iso_datetime(existing_ts):
                merged_deleted[sym] = del_ts

    # 2. 合併雙方股票項目（同一代碼保留較新的 added_at，若相等則取整體較新的狀態）
    candidates: Dict[str, WatchlistItem] = {}

    def _consider_item(item: WatchlistItem, from_remote: bool) -> None:
        try:
            sym = sanitize_symbol(item.symbol)
        except ValueError:
            return
        normalized_item = item.model_copy(update={"symbol": sym})
        current = candidates.get(sym)
        if current is None:
            candidates[sym] = normalized_item
            return

        cur_dt = parse_iso_datetime(current.added_at)
        new_dt = parse_iso_datetime(normalized_item.added_at)
        if new_dt > cur_dt:
            candidates[sym] = normalized_item
        elif new_dt == cur_dt:
            # 時間相同時，以整體 updated_at 較新者為主；若仍相同則優先保留本機
            if from_remote and remote_state_dt > local_state_dt:
                candidates[sym] = normalized_item
            elif not normalized_item.name and current.name:
                pass
            elif not current.name and normalized_item.name:
                candidates[sym] = normalized_item

    for item in local.items:
        _consider_item(item, from_remote=False)
    for item in remote.items:
        _consider_item(item, from_remote=True)

    # 3. 套用刪除墓碑判定保留或移除
    surviving_items: List[WatchlistItem] = []
    for sym, item in candidates.items():
        del_ts = merged_deleted.get(sym)
        if del_ts is not None:
            del_dt = parse_iso_datetime(del_ts)
            add_dt = parse_iso_datetime(item.added_at)
            if del_dt >= add_dt:
                # 刪除時間晚於或等於加入時間 -> 確認刪除
                continue
            # 加入時間晚於刪除時間 -> 使用者刪除後又重新加入，清除舊墓碑
            merged_deleted.pop(sym, None)
        surviving_items.append(item)

    # 4. 確定性排序並重新整理 sort_order
    surviving_items.sort(
        key=lambda it: (
            it.sort_order,
            parse_iso_datetime(it.added_at),
            it.symbol,
        )
    )
    final_items = [
        item.model_copy(update={"sort_order": idx})
        for idx, item in enumerate(surviving_items)
    ]

    # 5. preferences 取 updated_at 較新的一側
    if remote_state_dt > local_state_dt:
        merged_prefs = remote.preferences.model_copy(deep=True)
    else:
        merged_prefs = local.preferences.model_copy(deep=True)

    return WatchlistState(
        version=max(1, local.version, remote.version),
        updated_at=_latest_iso_with_now(local.updated_at, remote.updated_at),
        device_id=local.device_id or remote.device_id,
        items=final_items,
        deleted_symbols=dict(sorted(merged_deleted.items())),
        preferences=merged_prefs,
    )


def merge_drawings_states(
    local: SymbolDrawingsState,
    remote: SymbolDrawingsState,
) -> SymbolDrawingsState:
    """
    確定性智慧合併同一檔股票的兩份畫線狀態：
    1. 以每條畫線的獨立 id 為主鍵，完整保留兩台電腦各自新增的趨勢線、斐波那契與 FRVP。
    2. 同一條畫線若兩端皆有修改，保留 updated_at 較新的版本。
    3. 結合雙方的 deleted_ids（刪除時間戳）與畫線的 updated_at：
       - 若刪除時間 >= 畫線更新時間，則確認移除並保留刪除墓碑。
       - 若畫線更新時間 > 刪除時間，則保留畫線並移除舊墓碑。
    """
    local_state_dt = parse_iso_datetime(local.updated_at)
    remote_state_dt = parse_iso_datetime(remote.updated_at)

    # 1. 合併雙方刪除墓碑（同一畫線 id 保留較新的刪除時間）
    merged_deleted: Dict[str, str] = {}
    for source_deleted in (local.deleted_ids, remote.deleted_ids):
        for drawing_id, del_ts in source_deleted.items():
            if not drawing_id:
                continue
            existing_ts = merged_deleted.get(drawing_id)
            if existing_ts is None or parse_iso_datetime(del_ts) > parse_iso_datetime(existing_ts):
                merged_deleted[drawing_id] = del_ts

    # 2. 合併雙方畫線（同一 id 保留 updated_at 較新者）
    candidates: Dict[str, DrawingObject] = {}

    def _consider_drawing(drawing: DrawingObject, from_remote: bool) -> None:
        if not drawing.id:
            return
        copied = drawing.model_copy(deep=True)
        current = candidates.get(copied.id)
        if current is None:
            candidates[copied.id] = copied
            return

        cur_dt = parse_iso_datetime(current.updated_at)
        new_dt = parse_iso_datetime(copied.updated_at)
        if new_dt > cur_dt:
            candidates[copied.id] = copied
        elif new_dt == cur_dt and from_remote and remote_state_dt > local_state_dt:
            candidates[copied.id] = copied

    for drawing in local.drawings:
        _consider_drawing(drawing, from_remote=False)
    for drawing in remote.drawings:
        _consider_drawing(drawing, from_remote=True)

    # 3. 套用刪除墓碑判定保留或移除
    surviving_drawings: List[DrawingObject] = []
    for drawing_id, drawing in candidates.items():
        del_ts = merged_deleted.get(drawing_id)
        if del_ts is not None:
            del_dt = parse_iso_datetime(del_ts)
            upd_dt = parse_iso_datetime(drawing.updated_at)
            if del_dt >= upd_dt:
                continue
            merged_deleted.pop(drawing_id, None)
        surviving_drawings.append(drawing)

    # 4. 依建立時間與 ID 做確定性排序
    surviving_drawings.sort(
        key=lambda d: (parse_iso_datetime(d.created_at), d.id)
    )

    symbol = sanitize_symbol(local.symbol or remote.symbol)

    return SymbolDrawingsState(
        symbol=symbol,
        version=max(1, local.version, remote.version),
        updated_at=_latest_iso_with_now(local.updated_at, remote.updated_at),
        device_id=local.device_id or remote.device_id,
        drawings=surviving_drawings,
        deleted_ids=dict(sorted(merged_deleted.items())),
    )


class LocalStateStore:
    """
    管理本機自選股（watchlist.json）、各檔股票畫線（drawings/{SYMBOL}.json）
    與同步中繼資料（sync_meta.json），所有寫入皆採執行緒安全與原子替換。
    """

    def __init__(
        self,
        local_state_dir: Optional[Path] = None,
        drawings_dir: Optional[Path] = None,
    ) -> None:
        if local_state_dir is None:
            ensure_directories()
            self.local_state_dir = LOCAL_STATE_DIR
            self.drawings_dir = drawings_dir or DRAWINGS_DIR
        else:
            self.local_state_dir = Path(local_state_dir)
            self.drawings_dir = Path(drawings_dir) if drawings_dir else (self.local_state_dir / "drawings")
            self.local_state_dir.mkdir(parents=True, exist_ok=True)
            self.drawings_dir.mkdir(parents=True, exist_ok=True)

        self.watchlist_path = self.local_state_dir / "watchlist.json"
        self.sync_meta_path = self.local_state_dir / "sync_meta.json"
        self._lock = threading.RLock()

    # ------------------------
    # 同步中繼資料（sync_meta.json）
    # ------------------------

    def _default_sync_meta(self) -> Dict[str, Any]:
        return {
            "device_id": _generate_device_id(),
            "last_synced_at": None,
            "folder_ids": {},
            "files": {},
            "pending_conflicts": [],
        }

    def load_sync_meta(self) -> Dict[str, Any]:
        """讀取 sync_meta.json；若不存在或損毀則自動初始化。"""
        with self._lock:
            if self.sync_meta_path.exists():
                try:
                    raw = _read_json_file(self.sync_meta_path)
                    if isinstance(raw, dict):
                        meta = self._default_sync_meta()
                        meta.update(raw)
                        if not meta.get("device_id"):
                            meta["device_id"] = _generate_device_id()
                            atomic_write_json(self.sync_meta_path, meta)
                        if not isinstance(meta.get("folder_ids"), dict):
                            meta["folder_ids"] = {}
                        if not isinstance(meta.get("files"), dict):
                            meta["files"] = {}
                        if not isinstance(meta.get("pending_conflicts"), list):
                            meta["pending_conflicts"] = []
                        return meta
                except (OSError, json.JSONDecodeError):
                    pass

            meta = self._default_sync_meta()
            atomic_write_json(self.sync_meta_path, meta)
            return meta

    def save_sync_meta(self, meta: Dict[str, Any]) -> None:
        """原子寫入 sync_meta.json。"""
        with self._lock:
            atomic_write_json(self.sync_meta_path, meta)

    def get_device_id(self) -> str:
        """取得本機穩定的裝置識別碼。"""
        return str(self.load_sync_meta()["device_id"])

    @staticmethod
    def file_key(
        target: Literal["watchlist", "drawings"],
        symbol: Optional[str] = None,
    ) -> str:
        """產生 sync_meta.json 中對應檔案的唯一鍵名。"""
        if target == "watchlist":
            return "watchlist"
        if not symbol:
            raise ValueError("畫線目標必須提供股票代碼（symbol）。")
        return f"drawings:{sanitize_symbol(symbol)}"

    def get_file_meta(
        self,
        target: Literal["watchlist", "drawings"],
        symbol: Optional[str] = None,
    ) -> Dict[str, Any]:
        """取得單一檔案的同步紀錄（file_id、remote_modified_time、local_dirty 等）。"""
        with self._lock:
            meta = self.load_sync_meta()
            key = self.file_key(target, symbol)
            entry = meta["files"].get(key, {})
            return dict(entry) if isinstance(entry, dict) else {}

    def update_file_meta(
        self,
        target: Literal["watchlist", "drawings"],
        symbol: Optional[str] = None,
        **updates: Any,
    ) -> Dict[str, Any]:
        """更新單一檔案的同步紀錄並寫回 sync_meta.json。"""
        with self._lock:
            meta = self.load_sync_meta()
            key = self.file_key(target, symbol)
            entry = dict(meta["files"].get(key, {}))
            entry.update(updates)
            meta["files"][key] = entry
            self.save_sync_meta(meta)
            return entry

    def get_folder_ids(self) -> Dict[str, str]:
        """讀取快取的 Google Drive 資料夾 IDs。"""
        with self._lock:
            meta = self.load_sync_meta()
            folder_ids = meta.get("folder_ids", {})
            return dict(folder_ids) if isinstance(folder_ids, dict) else {}

    def set_folder_ids(self, folder_ids: Dict[str, str]) -> None:
        """更新並保存快取的 Google Drive 資料夾 IDs。"""
        with self._lock:
            meta = self.load_sync_meta()
            meta["folder_ids"] = dict(folder_ids)
            self.save_sync_meta(meta)

    def set_last_synced_at(self, timestamp: Optional[str]) -> None:
        """更新最近一次同步時間。"""
        with self._lock:
            meta = self.load_sync_meta()
            meta["last_synced_at"] = timestamp
            self.save_sync_meta(meta)

    def get_pending_conflicts(self) -> List[SyncConflictInfo]:
        """讀取尚未解決的同步衝突清單。"""
        with self._lock:
            meta = self.load_sync_meta()
            conflicts: List[SyncConflictInfo] = []
            for raw in meta.get("pending_conflicts", []):
                try:
                    conflicts.append(SyncConflictInfo.model_validate(raw))
                except Exception:
                    continue
            return conflicts

    def set_pending_conflicts(self, conflicts: List[SyncConflictInfo]) -> None:
        """整批更新尚未解決的同步衝突清單。"""
        with self._lock:
            meta = self.load_sync_meta()
            meta["pending_conflicts"] = [c.model_dump() for c in conflicts]
            self.save_sync_meta(meta)

    def upsert_conflict(self, conflict: SyncConflictInfo) -> List[SyncConflictInfo]:
        """新增或覆蓋同一個目標檔案的衝突紀錄。"""
        with self._lock:
            normalized_symbol = (
                sanitize_symbol(conflict.symbol) if conflict.symbol else None
            )
            normalized_conflict = conflict.model_copy(update={"symbol": normalized_symbol})
            existing = self.get_pending_conflicts()
            updated: List[SyncConflictInfo] = []
            replaced = False
            for item in existing:
                item_sym = sanitize_symbol(item.symbol) if item.symbol else None
                if item.target == normalized_conflict.target and item_sym == normalized_symbol:
                    updated.append(normalized_conflict)
                    replaced = True
                else:
                    updated.append(item)
            if not replaced:
                updated.append(normalized_conflict)
            self.set_pending_conflicts(updated)
            return updated

    def remove_conflict(
        self,
        target: Literal["watchlist", "drawings"],
        symbol: Optional[str] = None,
    ) -> List[SyncConflictInfo]:
        """移除已解決的特定衝突紀錄。"""
        with self._lock:
            target_sym = sanitize_symbol(symbol) if symbol else None
            existing = self.get_pending_conflicts()
            remaining = [
                item
                for item in existing
                if not (
                    item.target == target
                    and (sanitize_symbol(item.symbol) if item.symbol else None) == target_sym
                )
            ]
            if len(remaining) != len(existing):
                self.set_pending_conflicts(remaining)
            return remaining

    # ------------------------
    # 自選股狀態（watchlist.json）
    # ------------------------

    def has_local_watchlist(self) -> bool:
        """檢查本機是否已存在 watchlist.json。"""
        return self.watchlist_path.exists()

    def _build_default_watchlist(self) -> WatchlistState:
        now = utc_now_iso()
        items = [
            WatchlistItem(
                symbol=sanitize_symbol(entry["symbol"]),
                name=entry["name"],
                market=entry["market"],
                added_at=now,
                sort_order=idx,
            )
            for idx, entry in enumerate(DEFAULT_WATCHLIST_ITEMS)
        ]
        return WatchlistState(
            version=1,
            updated_at=now,
            device_id=self.get_device_id(),
            items=items,
            deleted_symbols={},
            preferences=UserPreferences(),
        )

    def load_watchlist(self) -> WatchlistState:
        """
        讀取本機自選股清單；若檔案尚未建立，依 DEFAULT_WATCHLIST_ITEMS 自動初始化並存檔。
        注意：初次自動建立預設清單時不標記 local_dirty，避免新電腦首次從雲端拉取時誤判衝突。
        """
        with self._lock:
            if self.watchlist_path.exists():
                try:
                    raw = _read_json_file(self.watchlist_path)
                    return WatchlistState.model_validate(raw)
                except Exception:
                    # 檔案損毀時備份並重新初始化，確保系統不崩潰
                    backup_path = self.watchlist_path.with_suffix(".corrupted.json")
                    try:
                        os.replace(str(self.watchlist_path), str(backup_path))
                    except OSError:
                        pass

            default_state = self._build_default_watchlist()
            atomic_write_json(self.watchlist_path, default_state.model_dump())
            return default_state

    def save_watchlist(
        self,
        state: WatchlistState,
        mark_dirty: bool = True,
    ) -> WatchlistState:
        """正規化並原子寫入本機自選股狀態，同時更新 sync_meta.json。"""
        with self._lock:
            device_id = (state.device_id or "").strip() or self.get_device_id()
            updated_at = (state.updated_at or "").strip() or utc_now_iso()

            # 去除重複股票並正規化代碼
            seen: Dict[str, WatchlistItem] = {}
            ordered_symbols: List[str] = []
            for idx, item in enumerate(state.items):
                sym = sanitize_symbol(item.symbol)
                normalized = item.model_copy(
                    update={
                        "symbol": sym,
                        "added_at": (item.added_at or "").strip() or updated_at,
                        "sort_order": item.sort_order if item.sort_order >= 0 else idx,
                    }
                )
                if sym not in seen:
                    ordered_symbols.append(sym)
                seen[sym] = normalized

            normalized_items = [
                seen[sym].model_copy(update={"sort_order": idx})
                for idx, sym in enumerate(ordered_symbols)
            ]

            normalized_deleted: Dict[str, str] = {}
            for raw_sym, ts in state.deleted_symbols.items():
                try:
                    sym = sanitize_symbol(raw_sym)
                except ValueError:
                    continue
                normalized_deleted[sym] = ts

            normalized_state = WatchlistState(
                version=max(1, state.version),
                updated_at=updated_at,
                device_id=device_id,
                items=normalized_items,
                deleted_symbols=normalized_deleted,
                preferences=state.preferences.model_copy(deep=True),
            )

            atomic_write_json(self.watchlist_path, normalized_state.model_dump())
            updates: Dict[str, Any] = {"local_updated_at": normalized_state.updated_at}
            if mark_dirty:
                updates["local_dirty"] = True
            self.update_file_meta("watchlist", **updates)
            return normalized_state

    # ------------------------
    # 單檔畫線狀態（drawings/{SYMBOL}.json）
    # ------------------------

    def drawing_file_path(self, symbol: str) -> Path:
        """取得經過安全檢查的畫線檔案完整路徑，防止路徑穿越。"""
        filename = drawing_filename(symbol)
        candidate = (self.drawings_dir / filename).resolve()
        expected_parent = self.drawings_dir.resolve()
        if candidate.parent != expected_parent:
            raise ValueError(f"非法的畫線檔案路徑：{symbol!r}")
        return candidate

    def has_local_drawings(self, symbol: str) -> bool:
        """檢查指定股票是否已在本機儲存畫線檔案。"""
        return self.drawing_file_path(symbol).exists()

    def list_local_drawing_symbols(self) -> List[str]:
        """列出本機 drawings 目錄下所有合法的股票代碼。"""
        with self._lock:
            if not self.drawings_dir.exists():
                return []
            symbols: List[str] = []
            for entry in sorted(self.drawings_dir.iterdir()):
                if not entry.is_file() or entry.suffix.lower() != ".json":
                    continue
                if entry.name.startswith(".") or entry.name.endswith(".corrupted.json"):
                    continue
                try:
                    symbols.append(sanitize_symbol(entry.stem))
                except ValueError:
                    continue
            return symbols

    def load_drawings(self, symbol: str) -> SymbolDrawingsState:
        """讀取指定股票的畫線資料；若尚無檔案則回傳空的預設狀態（不寫入空檔）。"""
        with self._lock:
            safe_symbol = sanitize_symbol(symbol)
            path = self.drawing_file_path(safe_symbol)
            if path.exists():
                try:
                    raw = _read_json_file(path)
                    loaded = SymbolDrawingsState.model_validate(raw)
                    if loaded.symbol != safe_symbol:
                        loaded = loaded.model_copy(update={"symbol": safe_symbol})
                    return loaded
                except Exception:
                    backup_path = path.with_suffix(".corrupted.json")
                    try:
                        os.replace(str(path), str(backup_path))
                    except OSError:
                        pass

            return SymbolDrawingsState(
                symbol=safe_symbol,
                version=1,
                updated_at=utc_now_iso(),
                device_id=self.get_device_id(),
                drawings=[],
                deleted_ids={},
            )

    def save_drawings(
        self,
        symbol: str,
        state: SymbolDrawingsState,
        mark_dirty: bool = True,
    ) -> SymbolDrawingsState:
        """正規化並原子寫入指定股票的畫線資料，同時更新 sync_meta.json。"""
        with self._lock:
            safe_symbol = sanitize_symbol(symbol)
            path = self.drawing_file_path(safe_symbol)
            device_id = (state.device_id or "").strip() or self.get_device_id()
            updated_at = (state.updated_at or "").strip() or utc_now_iso()

            # 確保每條畫線皆具備 id、created_at 與 updated_at，並依 id 去重
            deduped: Dict[str, DrawingObject] = {}
            ordered_ids: List[str] = []
            for drawing in state.drawings:
                d_id = (drawing.id or "").strip() or f"draw-{uuid.uuid4().hex[:12]}"
                d_created = (drawing.created_at or "").strip() or updated_at
                d_updated = (drawing.updated_at or "").strip() or d_created
                normalized = drawing.model_copy(
                    deep=True,
                    update={
                        "id": d_id,
                        "created_at": d_created,
                        "updated_at": d_updated,
                    },
                )
                if d_id not in deduped:
                    ordered_ids.append(d_id)
                deduped[d_id] = normalized

            normalized_state = SymbolDrawingsState(
                symbol=safe_symbol,
                version=max(1, state.version),
                updated_at=updated_at,
                device_id=device_id,
                drawings=[deduped[d_id] for d_id in ordered_ids],
                deleted_ids={k: v for k, v in state.deleted_ids.items() if k},
            )

            atomic_write_json(path, normalized_state.model_dump())
            updates: Dict[str, Any] = {"local_updated_at": normalized_state.updated_at}
            if mark_dirty:
                updates["local_dirty"] = True
            self.update_file_meta("drawings", safe_symbol, **updates)
            return normalized_state


# 預設全域單例
_default_store: Optional[LocalStateStore] = None
_default_store_lock = threading.Lock()


def get_local_state_store() -> LocalStateStore:
    """取得預設的本機狀態管理單例。"""
    global _default_store
    with _default_store_lock:
        if _default_store is None:
            _default_store = LocalStateStore()
        return _default_store
