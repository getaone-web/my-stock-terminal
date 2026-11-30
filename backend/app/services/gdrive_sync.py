from __future__ import annotations

import json
import os
import tempfile
import threading
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, Tuple

from app.config import (
    CREDENTIALS_FILE,
    GDRIVE_DRAWINGS_SUBFOLDER,
    GDRIVE_ROOT_FOLDER,
    GDRIVE_SCOPES,
    GDRIVE_SUB_FOLDER,
    TOKEN_FILE,
)
from app.models.schemas import (
    SymbolDrawingsState,
    SyncActionResponse,
    SyncAuthResponse,
    SyncConflictInfo,
    SyncResolveRequest,
    SyncResolveResponse,
    SyncStateType,
    SyncStatusResponse,
    WatchlistState,
)
from app.services.local_state import (
    LocalStateStore,
    drawing_filename,
    get_local_state_store,
    merge_drawings_states,
    merge_watchlist_states,
    sanitize_symbol,
    utc_now_iso,
)

# 容錯載入 Google API 相關套件：若尚未安裝，絕不可影響後端啟動與純本機模式
try:
    from google.auth.exceptions import RefreshError, TransportError
    from google.auth.transport.requests import Request as GoogleAuthRequest
    from google.oauth2.credentials import Credentials
    from google_auth_oauthlib.flow import InstalledAppFlow
    from googleapiclient.discovery import build
    from googleapiclient.errors import HttpError
    from googleapiclient.http import MediaInMemoryUpload

    GOOGLE_LIBS_AVAILABLE = True
except ImportError:  # pragma: no cover - 依本機套件安裝狀態決定
    GOOGLE_LIBS_AVAILABLE = False

    class RefreshError(Exception):  # type: ignore[no-redef]
        """Google 套件未安裝時的相容佔位例外。"""

    class TransportError(Exception):  # type: ignore[no-redef]
        """Google 套件未安裝時的相容佔位例外。"""

    class HttpError(Exception):  # type: ignore[no-redef]
        """Google 套件未安裝時的相容佔位例外。"""

        resp: Any = None

    GoogleAuthRequest = None  # type: ignore[assignment]
    Credentials = None  # type: ignore[assignment]
    InstalledAppFlow = None  # type: ignore[assignment]
    build = None  # type: ignore[assignment]
    MediaInMemoryUpload = None  # type: ignore[assignment]


FOLDER_MIME_TYPE = "application/vnd.google-apps.folder"
JSON_MIME_TYPE = "application/json"
WATCHLIST_FILENAME = "watchlist.json"


class _FallbackMemoryUpload:
    """當測試環境未安裝 googleapiclient 且使用 mock Drive client 時的記憶體上傳物件。"""

    def __init__(self, body: bytes, mimetype: str = JSON_MIME_TYPE) -> None:
        self._body = body
        self._mimetype = mimetype

    def mimetype(self) -> str:
        return self._mimetype

    def size(self) -> int:
        return len(self._body)

    def getbytes(self, begin: int, length: int) -> bytes:
        return self._body[begin : begin + length]

    def to_bytes(self) -> bytes:
        return self._body


def _build_json_media(payload: Dict[str, Any]) -> Any:
    """將 dict 序列化為 UTF-8 JSON bytes 並包裝為 Google Drive 上傳媒體物件。"""
    raw_bytes = (json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    if MediaInMemoryUpload is not None:
        return MediaInMemoryUpload(raw_bytes, mimetype=JSON_MIME_TYPE, resumable=False)
    return _FallbackMemoryUpload(raw_bytes, mimetype=JSON_MIME_TYPE)


def _escape_drive_query(value: str) -> str:
    """跳脫 Google Drive API 查詢字串中的反斜線與單引號。"""
    return value.replace("\\", "\\\\").replace("'", "\\'")


def _http_status_from_error(exc: Exception) -> Optional[int]:
    """嘗試從 HttpError 或類似例外中提取 HTTP 狀態碼。"""
    resp = getattr(exc, "resp", None)
    if resp is not None:
        status = getattr(resp, "status", None)
        if isinstance(status, int):
            return status
        if isinstance(resp, dict) and isinstance(resp.get("status"), int):
            return int(resp["status"])
    status_code = getattr(exc, "status_code", None)
    if isinstance(status_code, int):
        return status_code
    return None


def _is_auth_expired_error(exc: Exception) -> bool:
    """判斷例外是否屬於 OAuth Token 過期、撤銷或 invalid_grant。"""
    if isinstance(exc, RefreshError):
        return True
    if _http_status_from_error(exc) == 401:
        return True
    text = str(exc).lower()
    return any(
        keyword in text
        for keyword in (
            "invalid_grant",
            "token has been expired or revoked",
            "invalid_credentials",
            "unauthorized",
        )
    )


def _is_network_error(exc: Exception) -> bool:
    """判斷例外是否屬於網路離線或連線逾時。"""
    if isinstance(exc, (TransportError, ConnectionError, TimeoutError, OSError)):
        return True
    text = str(exc).lower()
    return any(
        keyword in text
        for keyword in (
            "timed out",
            "temporary failure in name resolution",
            "name or service not known",
            "nodename nor servname",
            "connection refused",
            "connection reset",
            "unable to find the server",
            "network is unreachable",
        )
    )


def _atomic_write_text(path: Path, content: str, secret: bool = False) -> None:
    """以原子方式寫入文字檔（如 token.json），並可於 POSIX 系統設定僅擁有者可讀寫。"""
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
            tmp_file.write(content)
            tmp_file.flush()
            os.fsync(tmp_file.fileno())
        if secret and os.name == "posix":
            try:
                os.chmod(tmp_path, 0o600)
            except OSError:
                pass
        os.replace(str(tmp_path), str(path))
    except Exception:
        if tmp_path is not None and tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise


class GoogleDriveSyncService:
    """
    Google Drive API v3 雙向防互蓋同步服務：
    - 自動定位／建立 Google 雲端硬碟下的「投資 / 股票市場 / drawings」結構。
    - 支援 OAuth Desktop Flow 授權、Refresh Token 自動換發與過期偵測。
    - 上傳與拉取皆具備基於 modifiedTime 的樂觀鎖，絕不靜默覆蓋其他電腦的新修改。
    - 支援透過 drive_client 注入 mock 物件進行完整離線單元測試。
    """

    def __init__(
        self,
        state_store: Optional[LocalStateStore] = None,
        credentials_file: Optional[Path] = None,
        token_file: Optional[Path] = None,
        root_folder_name: Optional[str] = None,
        sub_folder_name: Optional[str] = None,
        drawings_subfolder_name: Optional[str] = None,
        scopes: Optional[List[str]] = None,
        drive_client: Optional[Any] = None,
    ) -> None:
        self.state_store = state_store or get_local_state_store()
        self.credentials_file = Path(credentials_file) if credentials_file else CREDENTIALS_FILE
        self.token_file = Path(token_file) if token_file else TOKEN_FILE
        self.root_folder_name = (
            root_folder_name if root_folder_name is not None else GDRIVE_ROOT_FOLDER
        )
        self.sub_folder_name = (
            sub_folder_name if sub_folder_name is not None else GDRIVE_SUB_FOLDER
        )
        self.drawings_subfolder_name = (
            drawings_subfolder_name
            if drawings_subfolder_name is not None
            else GDRIVE_DRAWINGS_SUBFOLDER
        )
        self.scopes = list(scopes) if scopes is not None else list(GDRIVE_SCOPES)

        self._injected_drive_client = drive_client
        self._drive_service: Optional[Any] = drive_client
        self._folder_cache: Dict[str, str] = self.state_store.get_folder_ids()
        self._sync_state: SyncStateType = "idle"
        self._auth_expired: bool = False
        self._last_error: Optional[str] = None
        self._lock = threading.RLock()

    @property
    def folder_path(self) -> str:
        """顯示於介面上的雲端同步目錄路徑。"""
        if self.sub_folder_name:
            return f"{self.root_folder_name} / {self.sub_folder_name}"
        return self.root_folder_name

    # ------------------------
    # 憑證、授權與 Drive Client 管理
    # ------------------------

    def _has_credentials_file(self) -> bool:
        if self._injected_drive_client is not None:
            return True
        return self.credentials_file.exists()

    def _load_or_refresh_credentials(self) -> Optional[Any]:
        """載入 token.json；若 access token 已過期則嘗試透過 refresh token 自動換發。"""
        if not GOOGLE_LIBS_AVAILABLE or Credentials is None:
            return None
        if not self.credentials_file.exists() or not self.token_file.exists():
            return None

        try:
            creds = Credentials.from_authorized_user_file(
                str(self.token_file), self.scopes
            )
        except Exception as exc:
            self._auth_expired = True
            self._sync_state = "auth_expired"
            self._last_error = f"本機 Google 授權檔（token.json）無法讀取，請重新授權：{exc}"
            return None

        if creds.valid:
            self._auth_expired = False
            return creds

        if creds.expired and creds.refresh_token:
            try:
                creds.refresh(GoogleAuthRequest())
                _atomic_write_text(self.token_file, creds.to_json(), secret=True)
                self._auth_expired = False
                self._last_error = None
                return creds
            except Exception as exc:
                if _is_auth_expired_error(exc):
                    self._auth_expired = True
                    self._sync_state = "auth_expired"
                    self._last_error = (
                        "Google 雲端硬碟授權已過期或遭撤銷（invalid_grant），"
                        "請點擊「重新授權」重新登入，並確認 OAuth 同意畫面已發佈為正式版。"
                    )
                elif _is_network_error(exc):
                    self._sync_state = "offline"
                    self._last_error = "目前無法連線至 Google 驗證伺服器，暫時以本機模式運作。"
                else:
                    self._sync_state = "error"
                    self._last_error = f"更新 Google 存取權杖時發生錯誤：{exc}"
                return None

        self._auth_expired = True
        self._sync_state = "auth_expired"
        self._last_error = "Google 授權已失效且缺少更新權杖（refresh_token），請重新授權登入。"
        return None

    def _get_drive_client(self) -> Optional[Any]:
        """取得可用的 Google Drive API v3 client；若未設定或未授權則回傳 None。"""
        if self._injected_drive_client is not None:
            return self._injected_drive_client

        if not GOOGLE_LIBS_AVAILABLE or build is None:
            return None
        if not self.credentials_file.exists():
            return None

        creds = self._load_or_refresh_credentials()
        if creds is None:
            self._drive_service = None
            return None

        if self._drive_service is None:
            self._drive_service = build(
                "drive", "v3", credentials=creds, cache_discovery=False
            )
        return self._drive_service

    def _handle_drive_exception(self, exc: Exception) -> None:
        """統一分類並記錄 Google Drive 操作例外，不讓例外中斷後端運作。"""
        if _is_auth_expired_error(exc):
            self._drive_service = None
            self._auth_expired = True
            self._sync_state = "auth_expired"
            self._last_error = (
                "Google 雲端硬碟授權已過期或遭撤銷，請點擊「連結 Google 雲端硬碟」重新登入。"
            )
        elif _is_network_error(exc):
            self._sync_state = "offline"
            self._last_error = (
                "目前無法連線至 Google 雲端硬碟，資料已安全儲存在本機，待恢復網路後即可同步。"
            )
        else:
            self._sync_state = "error"
            self._last_error = f"Google 雲端硬碟同步發生錯誤：{exc}"

    def get_status(self) -> SyncStatusResponse:
        """回傳目前 Google Drive 連線、授權、資料夾與衝突狀態。"""
        with self._lock:
            meta = self.state_store.load_sync_meta()
            pending_conflicts = self.state_store.get_pending_conflicts()
            folder_ids = meta.get("folder_ids") or {}
            folder_id = folder_ids.get("sub") or self._folder_cache.get("sub")
            last_synced_at = meta.get("last_synced_at")

            if self._injected_drive_client is not None:
                if pending_conflicts:
                    sync_state: SyncStateType = "conflict"
                    message = (
                        f"偵測到 {len(pending_conflicts)} 個同步衝突，"
                        "請選擇「自動合併」或覆蓋策略以完成同步。"
                    )
                elif self._sync_state in ("offline", "error", "auth_expired"):
                    sync_state = self._sync_state
                    message = self._last_error or "Google 雲端硬碟同步狀態異常。"
                else:
                    sync_state = "synced" if last_synced_at else "idle"
                    message = (
                        f"已連結 Google 雲端硬碟（{self.folder_path}）。"
                        if last_synced_at
                        else f"Google 雲端硬碟已就緒（{self.folder_path}），等待首次同步。"
                    )
                return SyncStatusResponse(
                    credentials_exists=True,
                    authenticated=not self._auth_expired,
                    sync_state=sync_state,
                    folder_path=self.folder_path,
                    folder_id=folder_id,
                    last_synced_at=last_synced_at,
                    pending_conflicts=pending_conflicts,
                    message=message,
                )

            if not GOOGLE_LIBS_AVAILABLE:
                return SyncStatusResponse(
                    credentials_exists=self.credentials_file.exists(),
                    authenticated=False,
                    sync_state="unconfigured",
                    folder_path=self.folder_path,
                    folder_id=folder_id,
                    last_synced_at=last_synced_at,
                    pending_conflicts=pending_conflicts,
                    message=(
                        "尚未安裝 Google Drive 同步套件（google-api-python-client），"
                        "目前以純本機模式正常運作。"
                    ),
                )

            credentials_exists = self.credentials_file.exists()
            if not credentials_exists:
                return SyncStatusResponse(
                    credentials_exists=False,
                    authenticated=False,
                    sync_state="unconfigured",
                    folder_path=self.folder_path,
                    folder_id=folder_id,
                    last_synced_at=last_synced_at,
                    pending_conflicts=pending_conflicts,
                    message=(
                        "尚未設定 Google 雲端硬碟憑證（.secrets/credentials.json），"
                        "目前以純本機模式運作。請參考 README_GDRIVE.md 進行設定。"
                    ),
                )

            if not self.token_file.exists():
                return SyncStatusResponse(
                    credentials_exists=True,
                    authenticated=False,
                    sync_state="idle",
                    folder_path=self.folder_path,
                    folder_id=folder_id,
                    last_synced_at=last_synced_at,
                    pending_conflicts=pending_conflicts,
                    message=(
                        "已偵測到 Google 憑證檔，請點擊「連結 Google 雲端硬碟」完成授權登入。"
                    ),
                )

            if self._auth_expired:
                return SyncStatusResponse(
                    credentials_exists=True,
                    authenticated=False,
                    sync_state="auth_expired",
                    folder_path=self.folder_path,
                    folder_id=folder_id,
                    last_synced_at=last_synced_at,
                    pending_conflicts=pending_conflicts,
                    message=self._last_error
                    or "Google 雲端硬碟授權已過期，請重新授權登入。",
                )

            creds = self._load_or_refresh_credentials()
            if creds is None:
                return SyncStatusResponse(
                    credentials_exists=True,
                    authenticated=False,
                    sync_state=self._sync_state if self._sync_state in ("auth_expired", "offline", "error") else "auth_expired",
                    folder_path=self.folder_path,
                    folder_id=folder_id,
                    last_synced_at=last_synced_at,
                    pending_conflicts=pending_conflicts,
                    message=self._last_error or "Google 授權驗證未通過，請重新登入。",
                )

            if pending_conflicts:
                sync_state = "conflict"
                message = (
                    f"偵測到 {len(pending_conflicts)} 個同步衝突，"
                    "請選擇「自動合併」或覆蓋策略以完成同步。"
                )
            elif self._sync_state in ("offline", "error", "syncing"):
                sync_state = self._sync_state
                message = self._last_error or "正在與 Google 雲端硬碟同步中..."
            else:
                sync_state = "synced" if last_synced_at else "idle"
                message = (
                    f"已連結 Google 雲端硬碟（{self.folder_path}）。"
                    if last_synced_at
                    else f"已授權 Google 雲端硬碟（{self.folder_path}），可開始同步。"
                )

            return SyncStatusResponse(
                credentials_exists=True,
                authenticated=True,
                sync_state=sync_state,
                folder_path=self.folder_path,
                folder_id=folder_id,
                last_synced_at=last_synced_at,
                pending_conflicts=pending_conflicts,
                message=message,
            )

    def authenticate(self) -> SyncAuthResponse:
        """啟動本機 Desktop OAuth 流程登入 Google 帳號並儲存 token.json。"""
        with self._lock:
            if self._injected_drive_client is not None:
                try:
                    self._ensure_drive_folders(self._injected_drive_client, force_refresh=True)
                    self._auth_expired = False
                    self._last_error = None
                    if not self.state_store.get_pending_conflicts():
                        self._sync_state = "idle"
                    return SyncAuthResponse(
                        authenticated=True,
                        message=f"已完成 Google 雲端硬碟驗證並定位資料夾（{self.folder_path}）。",
                        status=self.get_status(),
                    )
                except Exception as exc:
                    self._handle_drive_exception(exc)
                    return SyncAuthResponse(
                        authenticated=False,
                        message=self._last_error or f"Google 雲端硬碟驗證失敗：{exc}",
                        status=self.get_status(),
                    )

            if not GOOGLE_LIBS_AVAILABLE or InstalledAppFlow is None or build is None:
                return SyncAuthResponse(
                    authenticated=False,
                    message=(
                        "尚未安裝 Google Drive 套件（google-api-python-client / google-auth-oauthlib），"
                        "請先安裝 backend/requirements.txt 後再試。"
                    ),
                    status=self.get_status(),
                )

            if not self.credentials_file.exists():
                return SyncAuthResponse(
                    authenticated=False,
                    message=(
                        "找不到 .secrets/credentials.json，請先依照專案根目錄的 "
                        "README_GDRIVE.md 教學下載憑證檔並放入 .secrets 資料夾。"
                    ),
                    status=self.get_status(),
                )

            try:
                flow = InstalledAppFlow.from_client_secrets_file(
                    str(self.credentials_file),
                    scopes=self.scopes,
                )
                # 指定 access_type="offline" 與 prompt="consent" 確保每次重新授權都能拿到 refresh_token
                creds = flow.run_local_server(
                    port=0,
                    access_type="offline",
                    prompt="consent",
                )
                _atomic_write_text(self.token_file, creds.to_json(), secret=True)
                self._drive_service = build(
                    "drive", "v3", credentials=creds, cache_discovery=False
                )
                self._auth_expired = False
                self._last_error = None
                self._ensure_drive_folders(self._drive_service, force_refresh=True)
                if self.state_store.get_pending_conflicts():
                    self._sync_state = "conflict"
                else:
                    self._sync_state = "idle"
                return SyncAuthResponse(
                    authenticated=True,
                    message=f"已成功連結 Google 雲端硬碟，並定位資料夾「{self.folder_path}」。",
                    status=self.get_status(),
                )
            except Exception as exc:
                self._handle_drive_exception(exc)
                return SyncAuthResponse(
                    authenticated=False,
                    message=f"Google 授權登入未完成：{exc}",
                    status=self.get_status(),
                )

    # ------------------------
    # Google Drive 資料夾與檔案底層操作
    # ------------------------

    def _find_or_create_folder(
        self,
        drive: Any,
        name: str,
        parent_id: Optional[str],
    ) -> str:
        """在指定父資料夾下尋找同名資料夾（未刪除），若不存在則自動建立並回傳 folder_id。"""
        escaped = _escape_drive_query(name)
        parent_clause = (
            f"'{_escape_drive_query(parent_id)}' in parents"
            if parent_id
            else "'root' in parents"
        )
        query = (
            f"name = '{escaped}' "
            f"and mimeType = '{FOLDER_MIME_TYPE}' "
            f"and {parent_clause} "
            f"and trashed = false"
        )
        response = (
            drive.files()
            .list(
                q=query,
                spaces="drive",
                fields="files(id, name, modifiedTime)",
                pageSize=10,
            )
            .execute()
        )
        files = response.get("files", []) if isinstance(response, dict) else []
        if files:
            return str(files[0]["id"])

        body: Dict[str, Any] = {
            "name": name,
            "mimeType": FOLDER_MIME_TYPE,
        }
        if parent_id:
            body["parents"] = [parent_id]

        created = drive.files().create(body=body, fields="id, name").execute()
        return str(created["id"])

    def _ensure_drive_folders(
        self,
        drive: Any,
        force_refresh: bool = False,
    ) -> Tuple[str, str, str]:
        """
        確保 Google 雲端硬碟具備「投資 / 股票市場 / drawings」三層資料夾結構並快取 IDs。
        回傳 (root_folder_id, sub_folder_id, drawings_folder_id)。
        """
        if not force_refresh:
            cached = self._folder_cache or self.state_store.get_folder_ids()
            if cached.get("root") and cached.get("sub") and cached.get("drawings"):
                self._folder_cache = dict(cached)
                return cached["root"], cached["sub"], cached["drawings"]

        root_id = self._find_or_create_folder(drive, self.root_folder_name, parent_id=None)
        if self.sub_folder_name:
            sub_id = self._find_or_create_folder(
                drive, self.sub_folder_name, parent_id=root_id
            )
        else:
            sub_id = root_id
        drawings_id = self._find_or_create_folder(
            drive, self.drawings_subfolder_name, parent_id=sub_id
        )

        self._folder_cache = {
            "root": root_id,
            "sub": sub_id,
            "drawings": drawings_id,
        }
        self.state_store.set_folder_ids(self._folder_cache)
        return root_id, sub_id, drawings_id

    def _invalidate_folder_cache(self) -> None:
        self._folder_cache = {}
        self.state_store.set_folder_ids({})

    def _find_file_in_folder(
        self,
        drive: Any,
        filename: str,
        parent_id: str,
    ) -> Optional[Dict[str, Any]]:
        """在指定資料夾內尋找指定檔名的非資料夾檔案。"""
        escaped = _escape_drive_query(filename)
        query = (
            f"name = '{escaped}' "
            f"and '{_escape_drive_query(parent_id)}' in parents "
            f"and mimeType != '{FOLDER_MIME_TYPE}' "
            f"and trashed = false"
        )
        response = (
            drive.files()
            .list(
                q=query,
                spaces="drive",
                fields="files(id, name, modifiedTime)",
                pageSize=5,
            )
            .execute()
        )
        files = response.get("files", []) if isinstance(response, dict) else []
        if not files:
            return None
        return dict(files[0])

    def _list_files_in_folder(self, drive: Any, parent_id: str) -> List[Dict[str, Any]]:
        """列出指定資料夾下所有未刪除的檔案（支援分頁）。"""
        query = (
            f"'{_escape_drive_query(parent_id)}' in parents "
            f"and mimeType != '{FOLDER_MIME_TYPE}' "
            f"and trashed = false"
        )
        results: List[Dict[str, Any]] = []
        page_token: Optional[str] = None
        while True:
            kwargs: Dict[str, Any] = {
                "q": query,
                "spaces": "drive",
                "fields": "nextPageToken, files(id, name, modifiedTime)",
                "pageSize": 100,
            }
            if page_token:
                kwargs["pageToken"] = page_token
            response = drive.files().list(**kwargs).execute()
            if isinstance(response, dict):
                results.extend(response.get("files", []))
                page_token = response.get("nextPageToken")
            else:
                break
            if not page_token:
                break
        return results

    def _get_file_metadata(self, drive: Any, file_id: str) -> Optional[Dict[str, Any]]:
        """以 file_id 查詢雲端檔案最新 modifiedTime；若檔案已被刪除或不存在則回傳 None。"""
        try:
            meta = (
                drive.files()
                .get(fileId=file_id, fields="id, name, modifiedTime, trashed")
                .execute()
            )
        except Exception as exc:
            if _http_status_from_error(exc) == 404:
                return None
            raise

        if not isinstance(meta, dict) or meta.get("trashed"):
            return None
        return meta

    def _resolve_remote_file(
        self,
        drive: Any,
        file_meta: Dict[str, Any],
        filename: str,
        parent_id: str,
    ) -> Optional[Dict[str, Any]]:
        """優先透過已記錄的 file_id 查詢雲端檔案，若不存在再以檔名查詢。"""
        known_file_id = file_meta.get("file_id")
        if known_file_id:
            remote = self._get_file_metadata(drive, str(known_file_id))
            if remote is not None:
                return remote
        return self._find_file_in_folder(drive, filename, parent_id)

    def _download_json(self, drive: Any, file_id: str) -> Dict[str, Any]:
        """下載雲端檔案內容並解析為 JSON dict。"""
        raw = drive.files().get_media(fileId=file_id).execute()
        if isinstance(raw, dict):
            return raw
        if isinstance(raw, bytes):
            return json.loads(raw.decode("utf-8"))
        if isinstance(raw, str):
            return json.loads(raw)
        raise ValueError(f"不支援的雲端檔案內容格式：{type(raw)!r}")

    def _upload_json(
        self,
        drive: Any,
        filename: str,
        parent_id: str,
        payload: Dict[str, Any],
        existing_file_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """建立或更新雲端 JSON 檔案，回傳包含 id 與 modifiedTime 的最新檔案中繼資料。"""
        media = _build_json_media(payload)
        if existing_file_id:
            updated = (
                drive.files()
                .update(
                    fileId=existing_file_id,
                    media_body=media,
                    fields="id, name, modifiedTime",
                )
                .execute()
            )
            return dict(updated)

        body = {
            "name": filename,
            "parents": [parent_id],
            "mimeType": JSON_MIME_TYPE,
        }
        created = (
            drive.files()
            .create(
                body=body,
                media_body=media,
                fields="id, name, modifiedTime",
            )
            .execute()
        )
        return dict(created)

    # ------------------------
    # 核心雙向同步：Pull / Push / Resolve
    # ------------------------

    def pull(self) -> SyncActionResponse:
        """
        從 Google 雲端硬碟拉取 watchlist.json 與 drawings/*.json：
        - 若本機無未上傳修改（local_dirty=False）且雲端有更新，自動套用至本機。
        - 若本機有未上傳修改且雲端亦有新版本，絕不靜默覆蓋，而是記錄 SyncConflictInfo。
        """
        with self._lock:
            drive = self._get_drive_client()
            if drive is None:
                return SyncActionResponse(
                    synced_files=[],
                    conflicts=self.state_store.get_pending_conflicts(),
                    status=self.get_status(),
                )

            self._sync_state = "syncing"
            self._last_error = None
            synced_files: List[str] = []
            conflicts: List[SyncConflictInfo] = []

            try:
                try:
                    _, sub_id, drawings_id = self._ensure_drive_folders(drive)
                    self._pull_watchlist(drive, sub_id, synced_files, conflicts)
                    self._pull_drawings(drive, drawings_id, synced_files, conflicts)
                except Exception as exc:
                    if _http_status_from_error(exc) == 404:
                        # 雲端資料夾可能曾被刪除或搬動，清除快取後重試一次
                        self._invalidate_folder_cache()
                        synced_files.clear()
                        conflicts.clear()
                        _, sub_id, drawings_id = self._ensure_drive_folders(
                            drive, force_refresh=True
                        )
                        self._pull_watchlist(drive, sub_id, synced_files, conflicts)
                        self._pull_drawings(drive, drawings_id, synced_files, conflicts)
                    else:
                        raise

                self.state_store.set_last_synced_at(utc_now_iso())
                all_pending = self.state_store.get_pending_conflicts()
                self._sync_state = "conflict" if all_pending else "synced"
                return SyncActionResponse(
                    synced_files=synced_files,
                    conflicts=conflicts,
                    status=self.get_status(),
                )
            except Exception as exc:
                self._handle_drive_exception(exc)
                return SyncActionResponse(
                    synced_files=synced_files,
                    conflicts=conflicts,
                    status=self.get_status(),
                )

    def _pull_watchlist(
        self,
        drive: Any,
        sub_id: str,
        synced_files: List[str],
        conflicts: List[SyncConflictInfo],
    ) -> None:
        file_meta = self.state_store.get_file_meta("watchlist")
        remote_file = self._resolve_remote_file(drive, file_meta, WATCHLIST_FILENAME, sub_id)
        if remote_file is None:
            return

        remote_id = str(remote_file["id"])
        remote_mtime = str(remote_file.get("modifiedTime") or "")
        known_mtime = file_meta.get("remote_modified_time")
        local_dirty = bool(file_meta.get("local_dirty", False))
        has_local = self.state_store.has_local_watchlist()

        # 若雲端沒有變動且本機檔案已存在，無須重複下載
        if has_local and known_mtime and remote_mtime == known_mtime:
            return

        remote_raw = self._download_json(drive, remote_id)
        remote_state = WatchlistState.model_validate(remote_raw)

        if local_dirty and has_local:
            local_state = self.state_store.load_watchlist()
            conflict = SyncConflictInfo(
                target="watchlist",
                symbol=None,
                local_updated_at=local_state.updated_at,
                remote_updated_at=remote_state.updated_at or remote_mtime,
                local_count=len(local_state.items),
                remote_count=len(remote_state.items),
                message=(
                    "本機與 Google 雲端的「自選股清單」皆有尚未同步的新修改，"
                    "為避免覆蓋資料已暫停套用，請選擇自動合併或保留其中一側。"
                ),
            )
            self.state_store.update_file_meta("watchlist", file_id=remote_id)
            self.state_store.upsert_conflict(conflict)
            conflicts.append(conflict)
            return

        saved = self.state_store.save_watchlist(remote_state, mark_dirty=False)
        self.state_store.update_file_meta(
            "watchlist",
            file_id=remote_id,
            remote_modified_time=remote_mtime,
            local_updated_at=saved.updated_at,
            local_dirty=False,
            last_synced_at=utc_now_iso(),
        )
        self.state_store.remove_conflict("watchlist")
        synced_files.append(WATCHLIST_FILENAME)

    def _pull_drawings(
        self,
        drive: Any,
        drawings_id: str,
        synced_files: List[str],
        conflicts: List[SyncConflictInfo],
    ) -> None:
        remote_files = self._list_files_in_folder(drive, drawings_id)
        for remote_file in remote_files:
            name = str(remote_file.get("name") or "")
            if not name.lower().endswith(".json"):
                continue
            stem = name[:-5]
            try:
                symbol = sanitize_symbol(stem)
            except ValueError:
                continue

            remote_id = str(remote_file["id"])
            remote_mtime = str(remote_file.get("modifiedTime") or "")
            file_meta = self.state_store.get_file_meta("drawings", symbol)
            known_mtime = file_meta.get("remote_modified_time")
            local_dirty = bool(file_meta.get("local_dirty", False))
            has_local = self.state_store.has_local_drawings(symbol)

            if has_local and known_mtime and remote_mtime == known_mtime:
                continue

            remote_raw = self._download_json(drive, remote_id)
            remote_state = SymbolDrawingsState.model_validate(remote_raw)
            if remote_state.symbol != symbol:
                remote_state = remote_state.model_copy(update={"symbol": symbol})

            if local_dirty and has_local:
                local_state = self.state_store.load_drawings(symbol)
                conflict = SyncConflictInfo(
                    target="drawings",
                    symbol=symbol,
                    local_updated_at=local_state.updated_at,
                    remote_updated_at=remote_state.updated_at or remote_mtime,
                    local_count=len(local_state.drawings),
                    remote_count=len(remote_state.drawings),
                    message=(
                        f"本機與 Google 雲端的「{symbol} 畫線資料」皆有新修改，"
                        "建議選擇「自動合併」以完整保留兩台電腦各自的畫線。"
                    ),
                )
                self.state_store.update_file_meta("drawings", symbol, file_id=remote_id)
                self.state_store.upsert_conflict(conflict)
                conflicts.append(conflict)
                continue

            saved = self.state_store.save_drawings(symbol, remote_state, mark_dirty=False)
            self.state_store.update_file_meta(
                "drawings",
                symbol,
                file_id=remote_id,
                remote_modified_time=remote_mtime,
                local_updated_at=saved.updated_at,
                local_dirty=False,
                last_synced_at=utc_now_iso(),
            )
            self.state_store.remove_conflict("drawings", symbol)
            synced_files.append(f"{self.drawings_subfolder_name}/{drawing_filename(symbol)}")

    def push(
        self,
        target: Optional[Literal["watchlist", "drawings"]] = None,
        symbol: Optional[str] = None,
    ) -> SyncActionResponse:
        """
        將本機修改推送至 Google 雲端硬碟（含樂觀鎖防覆蓋檢查）：
        - 上傳前必先向 Google Drive 查詢該檔案目前最新的 modifiedTime。
        - 若與本機 sync_meta.json 記錄的 remote_modified_time 不符（或本機從未同步過但雲端已存在該檔），
          立即攔截上傳並回傳 SyncConflictInfo，絕不覆蓋其他電腦的修改。
        """
        with self._lock:
            drive = self._get_drive_client()
            if drive is None:
                return SyncActionResponse(
                    synced_files=[],
                    conflicts=self.state_store.get_pending_conflicts(),
                    status=self.get_status(),
                )

            self._sync_state = "syncing"
            self._last_error = None
            synced_files: List[str] = []
            conflicts: List[SyncConflictInfo] = []

            try:
                def _run_push(force_refresh_folders: bool = False) -> None:
                    _, sub_id, drawings_id = self._ensure_drive_folders(
                        drive, force_refresh=force_refresh_folders
                    )
                    if target == "watchlist":
                        self._push_watchlist(
                            drive, sub_id, synced_files, conflicts, force_check=True
                        )
                    elif target == "drawings":
                        if symbol:
                            safe_sym = sanitize_symbol(symbol)
                            self._push_single_drawing(
                                drive,
                                drawings_id,
                                safe_sym,
                                synced_files,
                                conflicts,
                                force_check=True,
                            )
                        else:
                            for sym in self.state_store.list_local_drawing_symbols():
                                self._push_single_drawing(
                                    drive,
                                    drawings_id,
                                    sym,
                                    synced_files,
                                    conflicts,
                                    force_check=False,
                                )
                    else:
                        # 整批推送所有有變更或尚未上傳過的本機檔案
                        if self.state_store.has_local_watchlist():
                            self._push_watchlist(
                                drive, sub_id, synced_files, conflicts, force_check=False
                            )
                        for sym in self.state_store.list_local_drawing_symbols():
                            self._push_single_drawing(
                                drive,
                                drawings_id,
                                sym,
                                synced_files,
                                conflicts,
                                force_check=False,
                            )

                try:
                    _run_push(force_refresh_folders=False)
                except Exception as exc:
                    if _http_status_from_error(exc) == 404:
                        # 雲端資料夾可能曾被移動或刪除，清除快取後重試一次
                        self._invalidate_folder_cache()
                        synced_files.clear()
                        conflicts.clear()
                        _run_push(force_refresh_folders=True)
                    else:
                        raise

                if synced_files or not conflicts:
                    self.state_store.set_last_synced_at(utc_now_iso())

                all_pending = self.state_store.get_pending_conflicts()
                self._sync_state = "conflict" if all_pending else "synced"
                return SyncActionResponse(
                    synced_files=synced_files,
                    conflicts=conflicts,
                    status=self.get_status(),
                )
            except Exception as exc:
                self._handle_drive_exception(exc)
                return SyncActionResponse(
                    synced_files=synced_files,
                    conflicts=conflicts,
                    status=self.get_status(),
                )

    def _push_watchlist(
        self,
        drive: Any,
        sub_id: str,
        synced_files: List[str],
        conflicts: List[SyncConflictInfo],
        force_check: bool,
    ) -> None:
        file_meta = self.state_store.get_file_meta("watchlist")
        known_mtime = file_meta.get("remote_modified_time")
        local_dirty = bool(file_meta.get("local_dirty", False))

        if not force_check and not local_dirty and known_mtime is not None:
            return

        local_state = self.state_store.load_watchlist()
        remote_file = self._resolve_remote_file(drive, file_meta, WATCHLIST_FILENAME, sub_id)

        if remote_file is not None:
            remote_id = str(remote_file["id"])
            remote_mtime = str(remote_file.get("modifiedTime") or "")
            # 樂觀鎖驗證：雲端檔案若已存在，modifiedTime 必須與本機上次同步紀錄一致
            if known_mtime is None or remote_mtime != known_mtime:
                remote_updated_at = remote_mtime
                remote_count = 0
                try:
                    remote_raw = self._download_json(drive, remote_id)
                    remote_state = WatchlistState.model_validate(remote_raw)
                    remote_updated_at = remote_state.updated_at or remote_mtime
                    remote_count = len(remote_state.items)
                except Exception:
                    pass

                conflict = SyncConflictInfo(
                    target="watchlist",
                    symbol=None,
                    local_updated_at=local_state.updated_at,
                    remote_updated_at=remote_updated_at,
                    local_count=len(local_state.items),
                    remote_count=remote_count,
                    message=(
                        "上傳前偵測到 Google 雲端的「自選股清單」已被另一台電腦更新，"
                        "已攔截覆蓋！請選擇自動合併以保留雙方修改。"
                    ),
                )
                self.state_store.update_file_meta("watchlist", file_id=remote_id)
                self.state_store.upsert_conflict(conflict)
                conflicts.append(conflict)
                return

            uploaded = self._upload_json(
                drive,
                WATCHLIST_FILENAME,
                sub_id,
                local_state.model_dump(),
                existing_file_id=remote_id,
            )
        else:
            uploaded = self._upload_json(
                drive,
                WATCHLIST_FILENAME,
                sub_id,
                local_state.model_dump(),
                existing_file_id=None,
            )

        self.state_store.update_file_meta(
            "watchlist",
            file_id=str(uploaded["id"]),
            remote_modified_time=str(uploaded.get("modifiedTime") or ""),
            local_updated_at=local_state.updated_at,
            local_dirty=False,
            last_synced_at=utc_now_iso(),
        )
        self.state_store.remove_conflict("watchlist")
        synced_files.append(WATCHLIST_FILENAME)

    def _push_single_drawing(
        self,
        drive: Any,
        drawings_id: str,
        symbol: str,
        synced_files: List[str],
        conflicts: List[SyncConflictInfo],
        force_check: bool,
    ) -> None:
        if not self.state_store.has_local_drawings(symbol):
            return

        file_meta = self.state_store.get_file_meta("drawings", symbol)
        known_mtime = file_meta.get("remote_modified_time")
        local_dirty = bool(file_meta.get("local_dirty", False))

        if not force_check and not local_dirty and known_mtime is not None:
            return

        filename = drawing_filename(symbol)
        local_state = self.state_store.load_drawings(symbol)
        remote_file = self._resolve_remote_file(drive, file_meta, filename, drawings_id)

        if remote_file is not None:
            remote_id = str(remote_file["id"])
            remote_mtime = str(remote_file.get("modifiedTime") or "")
            # 樂觀鎖驗證：若雲端版本已被其他電腦更新，攔截覆蓋
            if known_mtime is None or remote_mtime != known_mtime:
                remote_updated_at = remote_mtime
                remote_count = 0
                try:
                    remote_raw = self._download_json(drive, remote_id)
                    remote_state = SymbolDrawingsState.model_validate(remote_raw)
                    remote_updated_at = remote_state.updated_at or remote_mtime
                    remote_count = len(remote_state.drawings)
                except Exception:
                    pass

                conflict = SyncConflictInfo(
                    target="drawings",
                    symbol=symbol,
                    local_updated_at=local_state.updated_at,
                    remote_updated_at=remote_updated_at,
                    local_count=len(local_state.drawings),
                    remote_count=remote_count,
                    message=(
                        f"上傳前偵測到 Google 雲端的「{symbol} 畫線資料」已被另一台電腦更新，"
                        "已攔截覆蓋！請選擇「自動合併」以完整保留兩邊畫線。"
                    ),
                )
                self.state_store.update_file_meta("drawings", symbol, file_id=remote_id)
                self.state_store.upsert_conflict(conflict)
                conflicts.append(conflict)
                return

            uploaded = self._upload_json(
                drive,
                filename,
                drawings_id,
                local_state.model_dump(),
                existing_file_id=remote_id,
            )
        else:
            uploaded = self._upload_json(
                drive,
                filename,
                drawings_id,
                local_state.model_dump(),
                existing_file_id=None,
            )

        self.state_store.update_file_meta(
            "drawings",
            symbol,
            file_id=str(uploaded["id"]),
            remote_modified_time=str(uploaded.get("modifiedTime") or ""),
            local_updated_at=local_state.updated_at,
            local_dirty=False,
            last_synced_at=utc_now_iso(),
        )
        self.state_store.remove_conflict("drawings", symbol)
        synced_files.append(f"{self.drawings_subfolder_name}/{filename}")

    def resolve_conflict(self, req: SyncResolveRequest) -> SyncResolveResponse:
        """
        依使用者選擇的策略解決同步衝突：
        - merge：下載雲端最新版，與本機執行智慧合併，同時寫回本機並上傳至雲端。
        - keep_local：以目前本機版本強制覆蓋 Google 雲端版本。
        - use_remote：放棄本機衝突修改，直接套用 Google 雲端最新版。
        """
        with self._lock:
            if req.target == "drawings" and not req.symbol:
                raise ValueError("解決畫線衝突時必須指定股票代碼（symbol）。")

            safe_symbol = sanitize_symbol(req.symbol) if req.target == "drawings" and req.symbol else None

            drive = self._get_drive_client()
            if drive is None:
                return SyncResolveResponse(resolved=False, status=self.get_status())

            self._sync_state = "syncing"
            self._last_error = None

            try:
                _, sub_id, drawings_id = self._ensure_drive_folders(drive)

                if req.target == "watchlist":
                    resolved = self._resolve_watchlist_conflict(drive, sub_id, req.strategy)
                else:
                    assert safe_symbol is not None
                    resolved = self._resolve_drawing_conflict(
                        drive, drawings_id, safe_symbol, req.strategy
                    )

                if resolved:
                    self.state_store.set_last_synced_at(utc_now_iso())

                all_pending = self.state_store.get_pending_conflicts()
                self._sync_state = "conflict" if all_pending else "synced"
                return SyncResolveResponse(
                    resolved=resolved,
                    status=self.get_status(),
                )
            except Exception as exc:
                self._handle_drive_exception(exc)
                return SyncResolveResponse(resolved=False, status=self.get_status())

    def _resolve_watchlist_conflict(
        self,
        drive: Any,
        sub_id: str,
        strategy: Literal["merge", "keep_local", "use_remote"],
    ) -> bool:
        file_meta = self.state_store.get_file_meta("watchlist")
        remote_file = self._resolve_remote_file(drive, file_meta, WATCHLIST_FILENAME, sub_id)
        existing_file_id = str(remote_file["id"]) if remote_file else None

        if strategy == "use_remote":
            if remote_file is None:
                self.state_store.remove_conflict("watchlist")
                return False
            remote_raw = self._download_json(drive, str(remote_file["id"]))
            remote_state = WatchlistState.model_validate(remote_raw)
            saved = self.state_store.save_watchlist(remote_state, mark_dirty=False)
            self.state_store.update_file_meta(
                "watchlist",
                file_id=str(remote_file["id"]),
                remote_modified_time=str(remote_file.get("modifiedTime") or ""),
                local_updated_at=saved.updated_at,
                local_dirty=False,
                last_synced_at=utc_now_iso(),
            )
            self.state_store.remove_conflict("watchlist")
            return True

        local_state = self.state_store.load_watchlist()
        if strategy == "merge" and remote_file is not None:
            remote_raw = self._download_json(drive, str(remote_file["id"]))
            remote_state = WatchlistState.model_validate(remote_raw)
            final_state = merge_watchlist_states(local_state, remote_state)
        else:
            final_state = local_state

        saved = self.state_store.save_watchlist(final_state, mark_dirty=False)
        uploaded = self._upload_json(
            drive,
            WATCHLIST_FILENAME,
            sub_id,
            saved.model_dump(),
            existing_file_id=existing_file_id,
        )
        self.state_store.update_file_meta(
            "watchlist",
            file_id=str(uploaded["id"]),
            remote_modified_time=str(uploaded.get("modifiedTime") or ""),
            local_updated_at=saved.updated_at,
            local_dirty=False,
            last_synced_at=utc_now_iso(),
        )
        self.state_store.remove_conflict("watchlist")
        return True

    def _resolve_drawing_conflict(
        self,
        drive: Any,
        drawings_id: str,
        symbol: str,
        strategy: Literal["merge", "keep_local", "use_remote"],
    ) -> bool:
        filename = drawing_filename(symbol)
        file_meta = self.state_store.get_file_meta("drawings", symbol)
        remote_file = self._resolve_remote_file(drive, file_meta, filename, drawings_id)
        existing_file_id = str(remote_file["id"]) if remote_file else None

        if strategy == "use_remote":
            if remote_file is None:
                self.state_store.remove_conflict("drawings", symbol)
                return False
            remote_raw = self._download_json(drive, str(remote_file["id"]))
            remote_state = SymbolDrawingsState.model_validate(remote_raw)
            if remote_state.symbol != symbol:
                remote_state = remote_state.model_copy(update={"symbol": symbol})
            saved = self.state_store.save_drawings(symbol, remote_state, mark_dirty=False)
            self.state_store.update_file_meta(
                "drawings",
                symbol,
                file_id=str(remote_file["id"]),
                remote_modified_time=str(remote_file.get("modifiedTime") or ""),
                local_updated_at=saved.updated_at,
                local_dirty=False,
                last_synced_at=utc_now_iso(),
            )
            self.state_store.remove_conflict("drawings", symbol)
            return True

        local_state = self.state_store.load_drawings(symbol)
        if strategy == "merge" and remote_file is not None:
            remote_raw = self._download_json(drive, str(remote_file["id"]))
            remote_state = SymbolDrawingsState.model_validate(remote_raw)
            if remote_state.symbol != symbol:
                remote_state = remote_state.model_copy(update={"symbol": symbol})
            final_state = merge_drawings_states(local_state, remote_state)
        else:
            final_state = local_state

        saved = self.state_store.save_drawings(symbol, final_state, mark_dirty=False)
        uploaded = self._upload_json(
            drive,
            filename,
            drawings_id,
            saved.model_dump(),
            existing_file_id=existing_file_id,
        )
        self.state_store.update_file_meta(
            "drawings",
            symbol,
            file_id=str(uploaded["id"]),
            remote_modified_time=str(uploaded.get("modifiedTime") or ""),
            local_updated_at=saved.updated_at,
            local_dirty=False,
            last_synced_at=utc_now_iso(),
        )
        self.state_store.remove_conflict("drawings", symbol)
        return True

    def try_auto_push(
        self,
        target: Literal["watchlist", "drawings"],
        symbol: Optional[str] = None,
    ) -> Tuple[bool, Optional[SyncConflictInfo]]:
        """
        供狀態儲存 API（PUT /api/watchlist 與 PUT /api/drawings/{symbol}）呼叫的自動同步輔助函式：
        - 若尚未連結 Google 雲端硬碟，直接回傳 (False, None)，純本機運作不報錯。
        - 若已授權則嘗試即時推送該檔案，回傳 (sync_triggered, conflict)。
        """
        with self._lock:
            drive = self._get_drive_client()
            if drive is None:
                return False, None

            result = self.push(target=target, symbol=symbol)
            if result.conflicts:
                return True, result.conflicts[0]
            if result.synced_files:
                return True, None
            return False, None


# 單例實例與存取函式
_sync_service: Optional[GoogleDriveSyncService] = None
_sync_service_lock = threading.Lock()


def get_sync_service() -> GoogleDriveSyncService:
    """取得全域共用的 GoogleDriveSyncService 單例。"""
    global _sync_service
    with _sync_service_lock:
        if _sync_service is None:
            _sync_service = GoogleDriveSyncService()
        return _sync_service


def reset_sync_service(service: Optional[GoogleDriveSyncService] = None) -> None:
    """重設或替換全域同步服務單例（主要用於單元測試注入 mock）。"""
    global _sync_service
    with _sync_service_lock:
        _sync_service = service
