from __future__ import annotations

import importlib.util
import inspect
import logging
import threading
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from app.config import CUSTOM_INDICATORS_DIR
from app.indicators.base import BaseIndicator
from app.models.schemas import IndicatorMetadata

logger = logging.getLogger(__name__)

_REGISTRY_LOCK = threading.RLock()
_CACHED_CUSTOM_INDICATORS: Dict[str, BaseIndicator] = {}
_LAST_SCAN_SIGNATURE: Optional[Tuple[Tuple[str, int], ...]] = None


def _dir_signature(directory: Path) -> Tuple[Tuple[str, int], ...]:
    if not directory.exists():
        return ()
    entries: List[Tuple[str, int]] = []
    for file_path in sorted(directory.glob("*.py")):
        if file_path.name.startswith("_"):
            continue
        try:
            stat = file_path.stat()
            entries.append((file_path.name, int(stat.st_mtime_ns)))
        except OSError:
            continue
    return tuple(entries)


def _load_indicators_from_file(file_path: Path) -> List[BaseIndicator]:
    """安全載入單一外掛檔案並實例化其中的 BaseIndicator 子類別。"""
    module_name = f"stockpulse_custom_indicator_{file_path.stem}"
    spec = importlib.util.spec_from_file_location(module_name, str(file_path))
    if spec is None or spec.loader is None:
        logger.warning("無法解析自訂指標外掛路徑：%s", file_path)
        return []

    module = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(module)
    except Exception as exc:
        logger.warning("載入自訂指標外掛 %s 失敗（已略過以免影響系統運作）：%s", file_path.name, exc)
        return []

    loaded: List[BaseIndicator] = []
    for _, obj in inspect.getmembers(module, inspect.isclass):
        if obj is BaseIndicator or not issubclass(obj, BaseIndicator):
            continue
        if inspect.isabstract(obj):
            continue
        # 避免重複載入其他模組 import 進來的指標類別
        if obj.__module__ != module.__name__:
            continue
        try:
            instance = obj()
            if not instance.id or not instance.name:
                logger.warning("自訂指標 %s 缺少 id 或 name，已略過。", obj.__name__)
                continue
            instance.category = "custom"
            loaded.append(instance)
        except Exception as exc:
            logger.warning("實例化自訂指標 %s（%s）失敗：%s", obj.__name__, file_path.name, exc)

    return loaded


def discover_custom_indicators(
    custom_dir: Optional[Path] = None,
    force_reload: bool = False,
) -> Dict[str, BaseIndicator]:
    """
    自動掃描 `backend/custom_indicators/*.py` 並安全註冊所有自訂技術指標外掛。

    當資料夾內檔案有新增或修改時會自動熱重載，免重啟後端即可於前端選單看見新指標。
    """
    global _CACHED_CUSTOM_INDICATORS, _LAST_SCAN_SIGNATURE

    target_dir = Path(custom_dir) if custom_dir is not None else CUSTOM_INDICATORS_DIR
    use_global_cache = custom_dir is None

    with _REGISTRY_LOCK:
        sig = _dir_signature(target_dir)
        if use_global_cache and not force_reload and _LAST_SCAN_SIGNATURE == sig:
            return dict(_CACHED_CUSTOM_INDICATORS)

        discovered: Dict[str, BaseIndicator] = {}
        if target_dir.exists():
            for file_path in sorted(target_dir.glob("*.py")):
                if file_path.name.startswith("_"):
                    continue
                for indicator in _load_indicators_from_file(file_path):
                    if indicator.id in discovered:
                        logger.warning(
                            "偵測到重複的自訂指標 ID「%s」（檔案：%s），將採用較新載入的版本。",
                            indicator.id,
                            file_path.name,
                        )
                    discovered[indicator.id] = indicator

        if use_global_cache:
            _CACHED_CUSTOM_INDICATORS = discovered
            _LAST_SCAN_SIGNATURE = sig

        return dict(discovered)


def get_custom_indicator(
    indicator_id: str,
    custom_dir: Optional[Path] = None,
) -> Optional[BaseIndicator]:
    """依指標 ID 取得已註冊的自訂指標實例。"""
    plugins = discover_custom_indicators(custom_dir=custom_dir)
    return plugins.get(indicator_id)


def list_custom_indicator_metadata(
    custom_dir: Optional[Path] = None,
) -> List[IndicatorMetadata]:
    """列出所有已自動偵測到的自訂指標中繼資料清單。"""
    plugins = discover_custom_indicators(custom_dir=custom_dir)
    return [plugin.get_metadata() for plugin in plugins.values()]
