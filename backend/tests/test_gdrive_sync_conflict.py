from __future__ import annotations

import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import pytest

# 確保不論從專案根目錄或 backend/ 執行 pytest 都能正確匯入 app.*
BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.models.schemas import (  # noqa: E402
    DrawingObject,
    DrawingPoint,
    SymbolDrawingsState,
    SyncResolveRequest,
    UserPreferences,
    WatchlistItem,
    WatchlistState,
)
from app.services.gdrive_sync import (  # noqa: E402
    FOLDER_MIME_TYPE,
    GoogleDriveSyncService,
)
from app.services.local_state import (  # noqa: E402
    LocalStateStore,
    merge_drawings_states,
    merge_watchlist_states,
    sanitize_symbol,
)


# ============================================================
# 離線模擬 Google Drive API v3 客戶端（忠實還原資料夾查詢、檔案讀寫與 modifiedTime）
# ============================================================


class _FakeExecute:
    def __init__(self, payload: Any) -> None:
        self._payload = payload

    def execute(self) -> Any:
        return self._payload


class _FakeHttpError(Exception):
    def __init__(self, status: int, message: str = "Simulated Drive HTTP error") -> None:
        super().__init__(message)
        self.resp = type("_Resp", (), {"status": status})()


def _extract_media_bytes(media_body: Any) -> bytes:
    """相容 googleapiclient.http.MediaInMemoryUpload 與 _FallbackMemoryUpload。"""
    if hasattr(media_body, "to_bytes"):
        return bytes(media_body.to_bytes())
    if hasattr(media_body, "getbytes") and hasattr(media_body, "size"):
        return bytes(media_body.getbytes(0, int(media_body.size())))
    if hasattr(media_body, "_body"):
        return bytes(media_body._body)
    raise TypeError(f"無法從模擬媒體物件讀取內容：{type(media_body)!r}")


class FakeGoogleDriveClient:
    """
    完全離線的 Google Drive API v3 記憶體模擬器：
    - 支援多台模擬電腦共用同一個雲端空間實例。
    - 支援 files().list(q=...), create(...), update(...), get(...), get_media(...)。
    - 每次建立或更新檔案皆會推進遞增的 modifiedTime，完整驗證樂觀鎖機制。
    """

    def __init__(self) -> None:
        self._seq = 0
        self._clock = datetime(2026, 11, 30, 8, 0, 0, tzinfo=timezone.utc)
        self.items: Dict[str, Dict[str, Any]] = {}
        self.contents: Dict[str, bytes] = {}
        self.fail_next_error: Optional[Exception] = None

    def _next_id(self, prefix: str) -> str:
        self._seq += 1
        return f"{prefix}-{self._seq}"

    def _tick_iso(self) -> str:
        self._clock += timedelta(seconds=5)
        return self._clock.isoformat().replace("+00:00", "Z")

    def seed_folder(self, name: str, parent_id: str = "root") -> str:
        """預先在模擬雲端硬碟建立既有資料夾（例如使用者的「投資 / 股票市場」）。"""
        folder_id = self._next_id("folder")
        self.items[folder_id] = {
            "id": folder_id,
            "name": name,
            "mimeType": FOLDER_MIME_TYPE,
            "parents": [parent_id],
            "trashed": False,
            "modifiedTime": self._tick_iso(),
        }
        return folder_id

    def read_cloud_json(self, file_id: str) -> Dict[str, Any]:
        return json.loads(self.contents[file_id].decode("utf-8"))

    def list_folders_by_name(self, name: str) -> List[Dict[str, Any]]:
        return [
            item
            for item in self.items.values()
            if item["mimeType"] == FOLDER_MIME_TYPE
            and item["name"] == name
            and not item["trashed"]
        ]

    def files(self) -> "_FakeFilesResource":
        return _FakeFilesResource(self)


class _FakeFilesResource:
    def __init__(self, client: FakeGoogleDriveClient) -> None:
        self._client = client

    def _check_injected_error(self) -> None:
        if self._client.fail_next_error is not None:
            err = self._client.fail_next_error
            self._client.fail_next_error = None
            raise err

    def list(self, q: str = "", **kwargs: Any) -> _FakeExecute:
        self._check_injected_error()
        name_match = re.search(r"name = '((?:\\'|[^'])*)'", q)
        parent_match = re.search(r"'((?:\\'|[^'])*)' in parents", q)
        mime_eq_match = re.search(r"mimeType = '([^']+)'", q)
        mime_ne_match = re.search(r"mimeType != '([^']+)'", q)
        require_not_trashed = "trashed = false" in q

        expected_name = name_match.group(1).replace("\\'", "'") if name_match else None
        expected_parent = parent_match.group(1).replace("\\'", "'") if parent_match else None
        expected_mime = mime_eq_match.group(1) if mime_eq_match else None
        excluded_mime = mime_ne_match.group(1) if mime_ne_match else None

        matched: List[Dict[str, Any]] = []
        for item in self._client.items.values():
            if require_not_trashed and item["trashed"]:
                continue
            if expected_name is not None and item["name"] != expected_name:
                continue
            if expected_parent is not None and expected_parent not in item["parents"]:
                continue
            if expected_mime is not None and item["mimeType"] != expected_mime:
                continue
            if excluded_mime is not None and item["mimeType"] == excluded_mime:
                continue
            matched.append(
                {
                    "id": item["id"],
                    "name": item["name"],
                    "modifiedTime": item["modifiedTime"],
                }
            )
        return _FakeExecute({"files": matched})

    def create(
        self,
        body: Dict[str, Any],
        media_body: Any = None,
        **kwargs: Any,
    ) -> _FakeExecute:
        self._check_injected_error()
        mime_type = body.get("mimeType", "application/json")
        is_folder = mime_type == FOLDER_MIME_TYPE
        file_id = self._client._next_id("folder" if is_folder else "file")
        parents = list(body.get("parents") or ["root"])
        mtime = self._client._tick_iso()
        record = {
            "id": file_id,
            "name": body["name"],
            "mimeType": mime_type,
            "parents": parents,
            "trashed": False,
            "modifiedTime": mtime,
        }
        self._client.items[file_id] = record
        if media_body is not None:
            self._client.contents[file_id] = _extract_media_bytes(media_body)
        return _FakeExecute(
            {"id": file_id, "name": record["name"], "modifiedTime": mtime}
        )

    def update(
        self,
        fileId: str,
        media_body: Any = None,
        **kwargs: Any,
    ) -> _FakeExecute:
        self._check_injected_error()
        if fileId not in self._client.items or self._client.items[fileId]["trashed"]:
            raise _FakeHttpError(404, f"File not found: {fileId}")
        mtime = self._client._tick_iso()
        self._client.items[fileId]["modifiedTime"] = mtime
        if media_body is not None:
            self._client.contents[fileId] = _extract_media_bytes(media_body)
        return _FakeExecute(
            {
                "id": fileId,
                "name": self._client.items[fileId]["name"],
                "modifiedTime": mtime,
            }
        )

    def get(self, fileId: str, **kwargs: Any) -> _FakeExecute:
        self._check_injected_error()
        item = self._client.items.get(fileId)
        if item is None:
            raise _FakeHttpError(404, f"File not found: {fileId}")
        return _FakeExecute(
            {
                "id": item["id"],
                "name": item["name"],
                "modifiedTime": item["modifiedTime"],
                "trashed": item["trashed"],
            }
        )

    def get_media(self, fileId: str) -> _FakeExecute:
        self._check_injected_error()
        if fileId not in self._client.contents:
            raise _FakeHttpError(404, f"Content not found: {fileId}")
        return _FakeExecute(self._client.contents[fileId])


# ============================================================
# 測試輔助建構函式
# ============================================================


def _make_drawing(
    drawing_id: str,
    label: str,
    updated_at: str,
    created_at: Optional[str] = None,
    drawing_type: str = "trendline",
    price_start: float = 950.0,
    price_end: float = 1050.0,
) -> DrawingObject:
    return DrawingObject(
        id=drawing_id,
        type=drawing_type,  # type: ignore[arg-type]
        points=[
            DrawingPoint(time="2026-10-01", price=price_start),
            DrawingPoint(time="2026-11-20", price=price_end),
        ],
        color="#38BDF8",
        line_width=2,
        label=label,
        created_at=created_at or updated_at,
        updated_at=updated_at,
    )


def _make_device(
    tmp_path: Path,
    name: str,
    drive: FakeGoogleDriveClient,
) -> GoogleDriveSyncService:
    store = LocalStateStore(local_state_dir=tmp_path / name)
    return GoogleDriveSyncService(
        state_store=store,
        credentials_file=tmp_path / name / "credentials.json",
        token_file=tmp_path / name / "token.json",
        root_folder_name="投資",
        sub_folder_name="股票市場",
        drawings_subfolder_name="drawings",
        drive_client=drive,
    )


# ============================================================
# 單元測試案例
# ============================================================


def test_unconfigured_pure_local_mode_without_credentials(tmp_path: Path) -> None:
    """驗證缺少 credentials.json 時優雅進入 unconfigured 純本機模式且不影響讀寫。"""
    store = LocalStateStore(local_state_dir=tmp_path / "local_only")
    service = GoogleDriveSyncService(
        state_store=store,
        credentials_file=tmp_path / "nonexistent_credentials.json",
        token_file=tmp_path / "nonexistent_token.json",
        drive_client=None,
    )

    status = service.get_status()
    assert status.credentials_exists is False
    assert status.authenticated is False
    assert status.sync_state == "unconfigured"
    assert status.folder_path == "投資 / 股票市場"
    assert "純本機模式" in status.message

    # 純本機模式下自選股會自動初始化，且同步動作不會報錯
    watchlist = store.load_watchlist()
    assert any(item.symbol == "2330.TW" for item in watchlist.items)
    assert any(item.symbol == "NVDA" for item in watchlist.items)

    triggered, conflict = service.try_auto_push("watchlist")
    assert triggered is False
    assert conflict is None

    pull_res = service.pull()
    assert pull_res.synced_files == []
    assert pull_res.status.sync_state == "unconfigured"


def test_auto_create_and_locate_drive_folder_hierarchy(tmp_path: Path) -> None:
    """驗證自動建立與定位「投資 / 股票市場 / drawings」三層資料夾結構且不重複建立。"""
    # 情境一：全新雲端硬碟自動建立三層資料夾
    empty_drive = FakeGoogleDriveClient()
    pc_a = _make_device(tmp_path, "pc_a", empty_drive)
    auth_res = pc_a.authenticate()

    assert auth_res.authenticated is True
    assert len(empty_drive.list_folders_by_name("投資")) == 1
    assert len(empty_drive.list_folders_by_name("股票市場")) == 1
    assert len(empty_drive.list_folders_by_name("drawings")) == 1

    root_folder = empty_drive.list_folders_by_name("投資")[0]
    sub_folder = empty_drive.list_folders_by_name("股票市場")[0]
    drawings_folder = empty_drive.list_folders_by_name("drawings")[0]

    assert root_folder["parents"] == ["root"]
    assert sub_folder["parents"] == [root_folder["id"]]
    assert drawings_folder["parents"] == [sub_folder["id"]]
    assert auth_res.status.folder_id == sub_folder["id"]

    # 情境二：第二台電腦連線已存在的「投資 / 股票市場」，不得重複建立新資料夾
    pc_b = _make_device(tmp_path, "pc_b", empty_drive)
    auth_res_b = pc_b.authenticate()
    assert auth_res_b.authenticated is True
    assert auth_res_b.status.folder_id == sub_folder["id"]
    assert len(empty_drive.list_folders_by_name("投資")) == 1
    assert len(empty_drive.list_folders_by_name("股票市場")) == 1
    assert len(empty_drive.list_folders_by_name("drawings")) == 1

    # 情境三：使用者雲端原本就有「投資 / 股票市場」（但還沒有 drawings），僅補建 drawings
    existing_drive = FakeGoogleDriveClient()
    existing_root_id = existing_drive.seed_folder("投資", parent_id="root")
    existing_sub_id = existing_drive.seed_folder("股票市場", parent_id=existing_root_id)

    pc_c = _make_device(tmp_path, "pc_c", existing_drive)
    auth_res_c = pc_c.authenticate()
    assert auth_res_c.status.folder_id == existing_sub_id
    assert len(existing_drive.list_folders_by_name("投資")) == 1
    assert len(existing_drive.list_folders_by_name("股票市場")) == 1
    assert len(existing_drive.list_folders_by_name("drawings")) == 1
    assert existing_drive.list_folders_by_name("drawings")[0]["parents"] == [existing_sub_id]


def test_single_device_read_write_and_path_traversal_guard(tmp_path: Path) -> None:
    """驗證單機讀寫 watchlist.json 與 drawings/2330.TW.json，並攔截路徑穿越代碼。"""
    with pytest.raises(ValueError):
        sanitize_symbol("../../etc/passwd")
    with pytest.raises(ValueError):
        sanitize_symbol("2330/TW")

    drive = FakeGoogleDriveClient()
    pc_a = _make_device(tmp_path, "pc_a", drive)
    pc_b = _make_device(tmp_path, "pc_b", drive)

    # PC A 儲存自選股與 2330.TW 畫線並上傳
    wl = pc_a.state_store.load_watchlist()
    wl.items.append(
        WatchlistItem(
            symbol="8299.TWO",
            name="群聯",
            market="TW",
            added_at="2026-11-30T08:01:00Z",
            sort_order=len(wl.items),
        )
    )
    wl.updated_at = "2026-11-30T08:01:00Z"
    pc_a.state_store.save_watchlist(wl, mark_dirty=True)

    drawings_state = SymbolDrawingsState(
        symbol="2330.TW",
        version=1,
        updated_at="2026-11-30T08:02:00Z",
        device_id=pc_a.state_store.get_device_id(),
        drawings=[
            _make_drawing("line-1", "台積電上升趨勢線", "2026-11-30T08:02:00Z"),
        ],
        deleted_ids={},
    )
    pc_a.state_store.save_drawings("2330.tw", drawings_state, mark_dirty=True)

    push_res = pc_a.push()
    assert push_res.conflicts == []
    assert "watchlist.json" in push_res.synced_files
    assert "drawings/2330.TW.json" in push_res.synced_files
    assert push_res.status.sync_state == "synced"

    # PC B 全新啟動並拉取（即使先前已呼叫過 load_watchlist 產生預設清單也不會誤報衝突）
    pc_b.state_store.load_watchlist()
    pull_res = pc_b.pull()
    assert pull_res.conflicts == []
    assert "watchlist.json" in pull_res.synced_files
    assert "drawings/2330.TW.json" in pull_res.synced_files

    pulled_wl = pc_b.state_store.load_watchlist()
    assert any(item.symbol == "8299.TWO" for item in pulled_wl.items)
    pulled_drawings = pc_b.state_store.load_drawings("2330.TW")
    assert [d.id for d in pulled_drawings.drawings] == ["line-1"]


def test_two_devices_concurrent_drawings_conflict_and_merge(tmp_path: Path) -> None:
    """
    核心防互蓋測試：
    兩台電腦在相同基準上各自對 2330.TW 新增不同趨勢線／斐波那契／FRVP：
    1. PC A 先 push 成功。
    2. PC B 後 push 時，樂觀鎖必須偵測衝突並拒絕覆蓋雲端檔案。
    3. PC B 選擇 merge 策略解決衝突後，兩台電腦的所有畫線皆完整保留並同步。
    """
    drive = FakeGoogleDriveClient()
    mac = _make_device(tmp_path, "mac_pc", drive)
    win = _make_device(tmp_path, "win_pc", drive)

    # 基準版本：兩台電腦都先同步到同一條初始趨勢線
    base_state = SymbolDrawingsState(
        symbol="2330.TW",
        version=1,
        updated_at="2026-11-30T08:00:00Z",
        device_id=mac.state_store.get_device_id(),
        drawings=[
            _make_drawing("line-base", "基準支撐線", "2026-11-30T08:00:00Z"),
        ],
        deleted_ids={},
    )
    mac.state_store.save_drawings("2330.TW", base_state, mark_dirty=True)
    assert mac.push(target="drawings", symbol="2330.TW").conflicts == []
    assert win.pull().conflicts == []

    # Mac 新增一條趨勢線與一條斐波那契，並上傳成功
    mac_state = mac.state_store.load_drawings("2330.TW")
    mac_state.drawings.extend(
        [
            _make_drawing(
                "trend-mac",
                "Mac 壓力線",
                "2026-11-30T08:05:00Z",
                drawing_type="trendline",
            ),
            _make_drawing(
                "fib-mac",
                "Mac 回撤位",
                "2026-11-30T08:05:30Z",
                drawing_type="fibonacci",
            ),
        ]
    )
    mac_state.updated_at = "2026-11-30T08:05:30Z"
    mac.state_store.save_drawings("2330.TW", mac_state, mark_dirty=True)
    mac_push = mac.push(target="drawings", symbol="2330.TW")
    assert mac_push.conflicts == []
    assert mac_push.synced_files == ["drawings/2330.TW.json"]

    # Windows 未先 pull，直接新增另一條趨勢線與 FRVP 並嘗試 push -> 觸發樂觀鎖攔截！
    win_state = win.state_store.load_drawings("2330.TW")
    win_state.drawings.extend(
        [
            _make_drawing(
                "trend-win",
                "Win 頸線",
                "2026-11-30T08:06:00Z",
                drawing_type="trendline",
            ),
            _make_drawing(
                "frvp-win",
                "Win 區間量能",
                "2026-11-30T08:06:30Z",
                drawing_type="frvp",
            ),
        ]
    )
    win_state.updated_at = "2026-11-30T08:06:30Z"
    win.state_store.save_drawings("2330.TW", win_state, mark_dirty=True)

    win_push = win.push(target="drawings", symbol="2330.TW")
    assert win_push.synced_files == []
    assert len(win_push.conflicts) == 1
    conflict = win_push.conflicts[0]
    assert conflict.target == "drawings"
    assert conflict.symbol == "2330.TW"
    assert conflict.local_count == 3
    assert conflict.remote_count == 3
    assert win_push.status.sync_state == "conflict"

    # 驗證雲端檔案未被 Windows 覆蓋（Mac 的畫線仍完好無缺）
    file_id = win.state_store.get_file_meta("drawings", "2330.TW")["file_id"]
    cloud_ids_before_resolve = {d["id"] for d in drive.read_cloud_json(file_id)["drawings"]}
    assert cloud_ids_before_resolve == {"line-base", "trend-mac", "fib-mac"}

    # Windows 選擇「merge 自動合併」解決衝突
    resolve_res = win.resolve_conflict(
        SyncResolveRequest(target="drawings", symbol="2330.TW", strategy="merge")
    )
    assert resolve_res.resolved is True
    assert resolve_res.status.sync_state == "synced"
    assert resolve_res.status.pending_conflicts == []

    expected_all_ids = {"line-base", "trend-mac", "fib-mac", "trend-win", "frvp-win"}
    win_merged_ids = {d.id for d in win.state_store.load_drawings("2330.TW").drawings}
    cloud_merged_ids = {d["id"] for d in drive.read_cloud_json(file_id)["drawings"]}
    assert win_merged_ids == expected_all_ids
    assert cloud_merged_ids == expected_all_ids

    # Mac 接著執行 pull，應自動無衝突取得合併後的 5 條畫線
    mac_pull = mac.pull()
    assert mac_pull.conflicts == []
    assert "drawings/2330.TW.json" in mac_pull.synced_files
    mac_final_ids = {d.id for d in mac.state_store.load_drawings("2330.TW").drawings}
    assert mac_final_ids == expected_all_ids


def test_conflict_resolution_keep_local_and_use_remote(tmp_path: Path) -> None:
    """驗證 keep_local（以本機覆蓋雲端）與 use_remote（套用雲端版本）兩種解決策略。"""
    drive = FakeGoogleDriveClient()
    pc_a = _make_device(tmp_path, "pc_a", drive)
    pc_b = _make_device(tmp_path, "pc_b", drive)

    # 先建立共用基準 NVDA 畫線
    init_state = SymbolDrawingsState(
        symbol="NVDA",
        version=1,
        updated_at="2026-11-30T09:00:00Z",
        device_id="pc-a",
        drawings=[_make_drawing("nvda-0", "基準線", "2026-11-30T09:00:00Z")],
    )
    pc_a.state_store.save_drawings("NVDA", init_state, mark_dirty=True)
    pc_a.push(target="drawings", symbol="NVDA")
    pc_b.pull()

    # 製造衝突 1：測試 keep_local
    a_v2 = SymbolDrawingsState(
        symbol="NVDA",
        version=1,
        updated_at="2026-11-30T09:05:00Z",
        device_id="pc-a",
        drawings=[_make_drawing("nvda-from-a", "A 專屬線", "2026-11-30T09:05:00Z")],
    )
    pc_a.state_store.save_drawings("NVDA", a_v2, mark_dirty=True)
    pc_a.push(target="drawings", symbol="NVDA")

    b_v2 = SymbolDrawingsState(
        symbol="NVDA",
        version=1,
        updated_at="2026-11-30T09:06:00Z",
        device_id="pc-b",
        drawings=[_make_drawing("nvda-from-b", "B 專屬線", "2026-11-30T09:06:00Z")],
    )
    pc_b.state_store.save_drawings("NVDA", b_v2, mark_dirty=True)
    push_conflict = pc_b.push(target="drawings", symbol="NVDA")
    assert len(push_conflict.conflicts) == 1

    res_local = pc_b.resolve_conflict(
        SyncResolveRequest(target="drawings", symbol="NVDA", strategy="keep_local")
    )
    assert res_local.resolved is True
    assert res_local.status.sync_state == "synced"
    file_id = pc_b.state_store.get_file_meta("drawings", "NVDA")["file_id"]
    assert [d["id"] for d in drive.read_cloud_json(file_id)["drawings"]] == ["nvda-from-b"]

    # 製造衝突 2：PC A 在舊狀態下修改並執行 pull 偵測衝突，改採 use_remote
    a_v3 = SymbolDrawingsState(
        symbol="NVDA",
        version=1,
        updated_at="2026-11-30T09:10:00Z",
        device_id="pc-a",
        drawings=[_make_drawing("nvda-a-unsynced", "A 未同步線", "2026-11-30T09:10:00Z")],
    )
    pc_a.state_store.save_drawings("NVDA", a_v3, mark_dirty=True)
    pull_conflict = pc_a.pull()
    assert len(pull_conflict.conflicts) == 1
    assert pull_conflict.status.sync_state == "conflict"
    # 確認 pull 偵測衝突時沒有靜默覆蓋本機
    assert [d.id for d in pc_a.state_store.load_drawings("NVDA").drawings] == ["nvda-a-unsynced"]

    res_remote = pc_a.resolve_conflict(
        SyncResolveRequest(target="drawings", symbol="NVDA", strategy="use_remote")
    )
    assert res_remote.resolved is True
    assert res_remote.status.sync_state == "synced"
    assert [d.id for d in pc_a.state_store.load_drawings("NVDA").drawings] == ["nvda-from-b"]


def test_watchlist_tombstone_merge_and_preferences_latest() -> None:
    """驗證自選股刪除墓碑合併、各自新增保留、刪除後重新加入與較新偏好設定覆蓋。"""
    local = WatchlistState(
        version=1,
        updated_at="2026-11-30T10:10:00Z",
        device_id="mac-1",
        items=[
            WatchlistItem(
                symbol="2330.TW",
                name="台積電",
                market="TW",
                added_at="2026-11-30T08:00:00Z",
                sort_order=0,
            ),
            WatchlistItem(
                symbol="8299.TWO",
                name="群聯",
                market="TW",
                added_at="2026-11-30T10:05:00Z",
                sort_order=1,
            ),
            # 重新加回先前被另一台刪除的 NVDA（加入時間晚於刪除時間）
            WatchlistItem(
                symbol="NVDA",
                name="NVIDIA",
                market="US",
                added_at="2026-11-30T10:09:00Z",
                sort_order=2,
            ),
        ],
        deleted_symbols={
            "AAPL": "2026-11-30T10:02:00Z",  # 本機在 10:02 刪除 AAPL
        },
        preferences=UserPreferences(theme="light", color_mode="tw_red_up"),
    )

    remote = WatchlistState(
        version=1,
        updated_at="2026-11-30T10:06:00Z",
        device_id="win-1",
        items=[
            WatchlistItem(
                symbol="2330.TW",
                name="台積電",
                market="TW",
                added_at="2026-11-30T08:00:00Z",
                sort_order=0,
            ),
            # 雲端仍有較早加入的 AAPL（應被 10:02 墓碑移除，不得復活）
            WatchlistItem(
                symbol="AAPL",
                name="Apple",
                market="US",
                added_at="2026-11-30T08:00:00Z",
                sort_order=1,
            ),
            WatchlistItem(
                symbol="TSLA",
                name="Tesla",
                market="US",
                added_at="2026-11-30T10:04:00Z",
                sort_order=2,
            ),
        ],
        deleted_symbols={
            "NVDA": "2026-11-30T09:30:00Z",  # 雲端曾於 09:30 刪除 NVDA，但本機於 10:09 重新加入
        },
        preferences=UserPreferences(theme="dark", color_mode="us_green_up"),
    )

    merged = merge_watchlist_states(local, remote)
    merged_symbols = {item.symbol for item in merged.items}

    assert merged_symbols == {"2330.TW", "8299.TWO", "TSLA", "NVDA"}
    assert "AAPL" not in merged_symbols
    assert merged.deleted_symbols["AAPL"] == "2026-11-30T10:02:00Z"
    assert "NVDA" not in merged.deleted_symbols
    # local.updated_at (10:10) 較 remote.updated_at (10:06) 新，應保留 local 偏好設定
    assert merged.preferences.theme == "light"
    assert merged.preferences.color_mode == "tw_red_up"


def test_drawings_same_id_update_and_delete_tombstone_merge() -> None:
    """驗證同一條畫線取較新 updated_at，且刪除墓碑能正確阻止舊畫線復活。"""
    local = SymbolDrawingsState(
        symbol="2330.TW",
        version=1,
        updated_at="2026-11-30T11:05:00Z",
        device_id="mac-1",
        drawings=[
            _make_drawing(
                "shared-line",
                "較舊版本",
                updated_at="2026-11-30T11:01:00Z",
                created_at="2026-11-30T10:00:00Z",
                price_end=1010.0,
            ),
            _make_drawing(
                "deleted-on-remote",
                "將被遠端刪除",
                updated_at="2026-11-30T10:05:00Z",
            ),
        ],
        deleted_ids={},
    )
    remote = SymbolDrawingsState(
        symbol="2330.TW",
        version=1,
        updated_at="2026-11-30T11:04:00Z",
        device_id="win-1",
        drawings=[
            _make_drawing(
                "shared-line",
                "較新版本",
                updated_at="2026-11-30T11:04:00Z",
                created_at="2026-11-30T10:00:00Z",
                price_end=1080.0,
            ),
        ],
        deleted_ids={
            "deleted-on-remote": "2026-11-30T11:02:00Z",
        },
    )

    merged = merge_drawings_states(local, remote)
    assert [d.id for d in merged.drawings] == ["shared-line"]
    assert merged.drawings[0].label == "較新版本"
    assert merged.drawings[0].points[1].price == 1080.0
    assert merged.deleted_ids["deleted-on-remote"] == "2026-11-30T11:02:00Z"


def test_auth_expired_detection_on_invalid_grant(tmp_path: Path) -> None:
    """驗證當 Google API 回報 invalid_grant 時，服務正確轉為 auth_expired 而不崩潰。"""
    drive = FakeGoogleDriveClient()
    pc = _make_device(tmp_path, "pc_auth", drive)
    drive.fail_next_error = RuntimeError("invalid_grant: Token has been expired or revoked.")

    res = pc.pull()
    assert res.synced_files == []
    assert res.status.sync_state == "auth_expired"
    assert res.status.authenticated is False
    assert "授權已過期" in res.status.message


def test_two_devices_watchlist_push_conflict_and_merge(tmp_path: Path) -> None:
    """驗證雙機同時修改自選股時，push 觸發樂觀鎖衝突，merge 後雙方新增與刪除墓碑皆正確生效。"""
    drive = FakeGoogleDriveClient()
    mac = _make_device(tmp_path, "mac_wl", drive)
    win = _make_device(tmp_path, "win_wl", drive)

    # 兩台電腦同步相同基準清單
    base_wl = WatchlistState(
        version=1,
        updated_at="2026-11-30T08:00:00Z",
        device_id="mac-wl",
        items=[
            WatchlistItem(
                symbol="2330.TW",
                name="台積電",
                market="TW",
                added_at="2026-11-30T08:00:00Z",
                sort_order=0,
            ),
            WatchlistItem(
                symbol="AAPL",
                name="Apple",
                market="US",
                added_at="2026-11-30T08:00:00Z",
                sort_order=1,
            ),
        ],
        deleted_symbols={},
        preferences=UserPreferences(theme="dark"),
    )
    mac.state_store.save_watchlist(base_wl, mark_dirty=True)
    assert mac.push(target="watchlist").conflicts == []
    assert win.pull().conflicts == []

    # Mac 刪除 AAPL、新增 8299.TWO 並上傳
    mac_wl = mac.state_store.load_watchlist()
    mac_wl.items = [i for i in mac_wl.items if i.symbol != "AAPL"]
    mac_wl.items.append(
        WatchlistItem(
            symbol="8299.TWO",
            name="群聯",
            market="TW",
            added_at="2026-11-30T08:05:00Z",
            sort_order=1,
        )
    )
    mac_wl.deleted_symbols["AAPL"] = "2026-11-30T08:05:00Z"
    mac_wl.updated_at = "2026-11-30T08:05:00Z"
    mac.state_store.save_watchlist(mac_wl, mark_dirty=True)
    assert mac.push(target="watchlist").conflicts == []

    # Windows 未先 pull，直接新增 NVDA 並改為淺色主題後 push -> 觸發樂觀鎖攔截
    win_wl = win.state_store.load_watchlist()
    win_wl.items.append(
        WatchlistItem(
            symbol="NVDA",
            name="NVIDIA",
            market="US",
            added_at="2026-11-30T08:06:00Z",
            sort_order=2,
        )
    )
    win_wl.preferences.theme = "light"
    win_wl.updated_at = "2026-11-30T08:06:00Z"
    win.state_store.save_watchlist(win_wl, mark_dirty=True)

    push_res = win.push(target="watchlist")
    assert push_res.synced_files == []
    assert len(push_res.conflicts) == 1
    assert push_res.conflicts[0].target == "watchlist"
    assert push_res.status.sync_state == "conflict"

    # Windows 選擇 merge 解決自選股衝突
    resolve_res = win.resolve_conflict(
        SyncResolveRequest(target="watchlist", symbol=None, strategy="merge")
    )
    assert resolve_res.resolved is True
    assert resolve_res.status.sync_state == "synced"

    merged_win_wl = win.state_store.load_watchlist()
    assert {i.symbol for i in merged_win_wl.items} == {"2330.TW", "8299.TWO", "NVDA"}
    assert "AAPL" not in {i.symbol for i in merged_win_wl.items}
    assert merged_win_wl.deleted_symbols["AAPL"] == "2026-11-30T08:05:00Z"
    assert merged_win_wl.preferences.theme == "light"

    # Mac pull 應自動無衝突拿到合併後的自選股與偏好
    mac_pull = mac.pull()
    assert mac_pull.conflicts == []
    assert "watchlist.json" in mac_pull.synced_files
    merged_mac_wl = mac.state_store.load_watchlist()
    assert {i.symbol for i in merged_mac_wl.items} == {"2330.TW", "8299.TWO", "NVDA"}
    assert merged_mac_wl.preferences.theme == "light"

