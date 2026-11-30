from __future__ import annotations

import json
import logging
import re
import threading
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

try:
    import httpx
except ImportError:  # pragma: no cover
    httpx = None  # type: ignore[assignment]

from app.config import TTL_SYMBOL_CATALOG
from app.db.cache_db import get_cache, set_cache
from app.models.schemas import MarketType, SearchResultItem
from app.services.market_hours import detect_market, strip_tw_suffix

logger = logging.getLogger(__name__)

TWSE_OPENAPI_URL = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL"
TPEX_OPENAPI_URL = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_quotes"
YAHOO_SEARCH_URL = "https://query1.finance.yahoo.com/v1/finance/search"

CACHE_KEY_TW_CATALOG = "symbol_catalog:tw_all"
_CATALOG_LOCK = threading.RLock()
_MEMORY_TW_CATALOG: Optional[Dict[str, Dict[str, str]]] = None
_BACKGROUND_REFRESH_STARTED = False

# 預設台股上市（.TW）、上櫃（.TWO）與熱門美股名錄（含中英文別名）
BUILTIN_SYMBOLS: List[Dict[str, Any]] = [
    # ===== 台股上市（TWSE .TW）=====
    {"symbol": "2330.TW", "name": "台積電", "market": "TW", "exchange": "TWSE", "aliases": ["TSMC", "台灣積體電路"]},
    {"symbol": "2317.TW", "name": "鴻海", "market": "TW", "exchange": "TWSE", "aliases": ["Foxconn", "鴻海精密"]},
    {"symbol": "2454.TW", "name": "聯發科", "market": "TW", "exchange": "TWSE", "aliases": ["MediaTek"]},
    {"symbol": "2308.TW", "name": "台達電", "market": "TW", "exchange": "TWSE", "aliases": ["Delta"]},
    {"symbol": "2382.TW", "name": "廣達", "market": "TW", "exchange": "TWSE", "aliases": ["Quanta"]},
    {"symbol": "3231.TW", "name": "緯創", "market": "TW", "exchange": "TWSE", "aliases": ["Wistron"]},
    {"symbol": "6669.TW", "name": "緯穎", "market": "TW", "exchange": "TWSE", "aliases": ["Wiwynn"]},
    {"symbol": "2303.TW", "name": "聯電", "market": "TW", "exchange": "TWSE", "aliases": ["UMC"]},
    {"symbol": "3711.TW", "name": "日月光投控", "market": "TW", "exchange": "TWSE", "aliases": ["ASE"]},
    {"symbol": "2357.TW", "name": "華碩", "market": "TW", "exchange": "TWSE", "aliases": ["ASUS"]},
    {"symbol": "2376.TW", "name": "技嘉", "market": "TW", "exchange": "TWSE", "aliases": ["Gigabyte"]},
    {"symbol": "2379.TW", "name": "瑞昱", "market": "TW", "exchange": "TWSE", "aliases": ["Realtek"]},
    {"symbol": "3034.TW", "name": "聯詠", "market": "TW", "exchange": "TWSE", "aliases": ["Novatek"]},
    {"symbol": "3008.TW", "name": "大立光", "market": "TW", "exchange": "TWSE", "aliases": ["Largan"]},
    {"symbol": "2327.TW", "name": "國巨", "market": "TW", "exchange": "TWSE", "aliases": ["Yageo"]},
    {"symbol": "2345.TW", "name": "智邦", "market": "TW", "exchange": "TWSE", "aliases": ["Accton"]},
    {"symbol": "3017.TW", "name": "奇鋐", "market": "TW", "exchange": "TWSE", "aliases": ["AVC"]},
    {"symbol": "2383.TW", "name": "台光電", "market": "TW", "exchange": "TWSE", "aliases": ["EMC"]},
    {"symbol": "3037.TW", "name": "欣興", "market": "TW", "exchange": "TWSE", "aliases": ["Unimicron"]},
    {"symbol": "3661.TW", "name": "世芯-KY", "market": "TW", "exchange": "TWSE", "aliases": ["Alchip", "世芯"]},
    {"symbol": "5269.TW", "name": "祥碩", "market": "TW", "exchange": "TWSE", "aliases": ["ASMedia"]},
    {"symbol": "2412.TW", "name": "中華電", "market": "TW", "exchange": "TWSE", "aliases": ["中華電信"]},
    {"symbol": "3045.TW", "name": "台灣大", "market": "TW", "exchange": "TWSE", "aliases": ["台灣大哥大"]},
    {"symbol": "4904.TW", "name": "遠傳", "market": "TW", "exchange": "TWSE", "aliases": ["遠傳電信"]},
    {"symbol": "2881.TW", "name": "富邦金", "market": "TW", "exchange": "TWSE", "aliases": ["富邦金控"]},
    {"symbol": "2882.TW", "name": "國泰金", "market": "TW", "exchange": "TWSE", "aliases": ["國泰金控"]},
    {"symbol": "2891.TW", "name": "中信金", "market": "TW", "exchange": "TWSE", "aliases": ["中國信託"]},
    {"symbol": "2886.TW", "name": "兆豐金", "market": "TW", "exchange": "TWSE", "aliases": ["兆豐金控"]},
    {"symbol": "2884.TW", "name": "玉山金", "market": "TW", "exchange": "TWSE", "aliases": ["玉山金控"]},
    {"symbol": "2892.TW", "name": "第一金", "market": "TW", "exchange": "TWSE", "aliases": ["第一金控"]},
    {"symbol": "2885.TW", "name": "元大金", "market": "TW", "exchange": "TWSE", "aliases": ["元大金控"]},
    {"symbol": "5880.TW", "name": "合庫金", "market": "TW", "exchange": "TWSE", "aliases": ["合庫金控"]},
    {"symbol": "2603.TW", "name": "長榮", "market": "TW", "exchange": "TWSE", "aliases": ["長榮海運"]},
    {"symbol": "2609.TW", "name": "陽明", "market": "TW", "exchange": "TWSE", "aliases": ["陽明海運"]},
    {"symbol": "2615.TW", "name": "萬海", "market": "TW", "exchange": "TWSE", "aliases": ["萬海航運"]},
    {"symbol": "2618.TW", "name": "長榮航", "market": "TW", "exchange": "TWSE", "aliases": ["長榮航空"]},
    {"symbol": "2610.TW", "name": "華航", "market": "TW", "exchange": "TWSE", "aliases": ["中華航空"]},
    {"symbol": "1216.TW", "name": "統一", "market": "TW", "exchange": "TWSE", "aliases": ["統一企業"]},
    {"symbol": "2002.TW", "name": "中鋼", "market": "TW", "exchange": "TWSE", "aliases": ["中國鋼鐵"]},
    {"symbol": "1301.TW", "name": "台塑", "market": "TW", "exchange": "TWSE", "aliases": ["台灣塑膠"]},
    {"symbol": "1303.TW", "name": "南亞", "market": "TW", "exchange": "TWSE", "aliases": ["南亞塑膠"]},
    {"symbol": "1519.TW", "name": "華城", "market": "TW", "exchange": "TWSE", "aliases": ["華城電機"]},
    {"symbol": "1513.TW", "name": "中興電", "market": "TW", "exchange": "TWSE", "aliases": ["中興電工"]},
    {"symbol": "2301.TW", "name": "光寶科", "market": "TW", "exchange": "TWSE", "aliases": ["Lite-On"]},
    {"symbol": "2356.TW", "name": "英業達", "market": "TW", "exchange": "TWSE", "aliases": ["Inventec"]},
    {"symbol": "2324.TW", "name": "仁寶", "market": "TW", "exchange": "TWSE", "aliases": ["Compal"]},
    {"symbol": "4938.TW", "name": "和碩", "market": "TW", "exchange": "TWSE", "aliases": ["Pegatron"]},
    {"symbol": "2353.TW", "name": "宏碁", "market": "TW", "exchange": "TWSE", "aliases": ["Acer"]},
    {"symbol": "2408.TW", "name": "南亞科", "market": "TW", "exchange": "TWSE", "aliases": ["Nanya"]},
    {"symbol": "2337.TW", "name": "旺宏", "market": "TW", "exchange": "TWSE", "aliases": ["Macronix"]},
    {"symbol": "2344.TW", "name": "華邦電", "market": "TW", "exchange": "TWSE", "aliases": ["Winbond"]},
    {"symbol": "3583.TW", "name": "辛耘", "market": "TW", "exchange": "TWSE", "aliases": ["Scientech"]},
    {"symbol": "0050.TW", "name": "元大台灣50", "market": "TW", "exchange": "TWSE", "aliases": ["台灣50", "0050"]},
    {"symbol": "0056.TW", "name": "元大高股息", "market": "TW", "exchange": "TWSE", "aliases": ["高股息"]},
    {"symbol": "00878.TW", "name": "國泰永續高股息", "market": "TW", "exchange": "TWSE", "aliases": ["永續高股息"]},
    {"symbol": "00919.TW", "name": "群益台灣精選高息", "market": "TW", "exchange": "TWSE", "aliases": ["台灣精選高息"]},
    {"symbol": "00929.TW", "name": "復華台灣科技優息", "market": "TW", "exchange": "TWSE", "aliases": ["科技優息"]},
    {"symbol": "006208.TW", "name": "富邦台50", "market": "TW", "exchange": "TWSE", "aliases": ["富邦台灣50"]},
    {"symbol": "00713.TW", "name": "元大台灣高息低波", "market": "TW", "exchange": "TWSE", "aliases": ["高息低波"]},
    {"symbol": "00631L.TW", "name": "元大台灣50正2", "market": "TW", "exchange": "TWSE", "aliases": ["台灣50正2", "正二"]},
    {"symbol": "00757.TW", "name": "統一FANG+", "market": "TW", "exchange": "TWSE", "aliases": ["FANG+"]},
    # ===== 台股上櫃（TPEx .TWO）=====
    {"symbol": "8299.TWO", "name": "群聯", "market": "TW", "exchange": "TPEx", "aliases": ["Phison", "群聯電子"]},
    {"symbol": "6488.TWO", "name": "環球晶", "market": "TW", "exchange": "TPEx", "aliases": ["GlobalWafers", "環球晶圓"]},
    {"symbol": "3293.TWO", "name": "鈊象", "market": "TW", "exchange": "TPEx", "aliases": ["IGS", "鈊象電子"]},
    {"symbol": "5274.TWO", "name": "信驊", "market": "TW", "exchange": "TPEx", "aliases": ["ASPEED"]},
    {"symbol": "3529.TWO", "name": "力旺", "market": "TW", "exchange": "TPEx", "aliases": ["eMemory"]},
    {"symbol": "8069.TWO", "name": "元太", "market": "TW", "exchange": "TPEx", "aliases": ["E Ink", "元太科技"]},
    {"symbol": "5347.TWO", "name": "世界", "market": "TW", "exchange": "TPEx", "aliases": ["VIS", "世界先進"]},
    {"symbol": "5483.TWO", "name": "中美晶", "market": "TW", "exchange": "TPEx", "aliases": ["SAS"]},
    {"symbol": "3105.TWO", "name": "穩懋", "market": "TW", "exchange": "TPEx", "aliases": ["WIN"]},
    {"symbol": "4966.TWO", "name": "譜瑞-KY", "market": "TW", "exchange": "TPEx", "aliases": ["Parade", "譜瑞"]},
    {"symbol": "3324.TWO", "name": "雙鴻", "market": "TW", "exchange": "TPEx", "aliases": ["Auras"]},
    {"symbol": "6223.TWO", "name": "旺矽", "market": "TW", "exchange": "TPEx", "aliases": ["MPI"]},
    {"symbol": "3680.TWO", "name": "家登", "market": "TW", "exchange": "TPEx", "aliases": ["Gudeng"]},
    {"symbol": "6147.TWO", "name": "頎邦", "market": "TW", "exchange": "TPEx", "aliases": ["Chipbond"]},
    {"symbol": "3260.TWO", "name": "威剛", "market": "TW", "exchange": "TPEx", "aliases": ["ADATA"]},
    {"symbol": "6274.TWO", "name": "台燿", "market": "TW", "exchange": "TPEx", "aliases": ["TUC"]},
    {"symbol": "6188.TWO", "name": "廣明", "market": "TW", "exchange": "TPEx", "aliases": ["Quanta Storage"]},
    {"symbol": "3081.TWO", "name": "聯亞", "market": "TW", "exchange": "TPEx", "aliases": ["LandMark"]},
    {"symbol": "6187.TWO", "name": "萬潤", "market": "TW", "exchange": "TPEx", "aliases": ["All Ring"]},
    {"symbol": "00679B.TWO", "name": "元大美債20年", "market": "TW", "exchange": "TPEx", "aliases": ["美債20年"]},
    {"symbol": "00687B.TWO", "name": "國泰20年美債", "market": "TW", "exchange": "TPEx", "aliases": ["20年美債"]},
    {"symbol": "00937B.TWO", "name": "群益ESG投等債20+", "market": "TW", "exchange": "TPEx", "aliases": ["投等債"]},
    # ===== 熱門美股與 ETF（US）=====
    {"symbol": "NVDA", "name": "NVIDIA", "market": "US", "exchange": "NASDAQ", "aliases": ["輝達", "英偉達"]},
    {"symbol": "PLTR", "name": "Palantir", "market": "US", "exchange": "NASDAQ", "aliases": ["Palantir Technologies", "帕蘭提爾"]},
    {"symbol": "AAPL", "name": "Apple", "market": "US", "exchange": "NASDAQ", "aliases": ["蘋果", "Apple Inc."]},
    {"symbol": "TSLA", "name": "Tesla", "market": "US", "exchange": "NASDAQ", "aliases": ["特斯拉"]},
    {"symbol": "MSFT", "name": "Microsoft", "market": "US", "exchange": "NASDAQ", "aliases": ["微軟"]},
    {"symbol": "AMZN", "name": "Amazon", "market": "US", "exchange": "NASDAQ", "aliases": ["亞馬遜"]},
    {"symbol": "GOOGL", "name": "Alphabet (Google)", "market": "US", "exchange": "NASDAQ", "aliases": ["Google", "谷歌"]},
    {"symbol": "GOOG", "name": "Alphabet Class C", "market": "US", "exchange": "NASDAQ", "aliases": ["Google"]},
    {"symbol": "META", "name": "Meta Platforms", "market": "US", "exchange": "NASDAQ", "aliases": ["Facebook", "臉書"]},
    {"symbol": "TSM", "name": "TSMC ADR", "market": "US", "exchange": "NYSE", "aliases": ["台積電ADR", "台積電美股"]},
    {"symbol": "AMD", "name": "AMD", "market": "US", "exchange": "NASDAQ", "aliases": ["超微", "Advanced Micro Devices"]},
    {"symbol": "AVGO", "name": "Broadcom", "market": "US", "exchange": "NASDAQ", "aliases": ["博通"]},
    {"symbol": "SPY", "name": "SPDR S&P 500 ETF", "market": "US", "exchange": "NYSEARCA", "aliases": ["標普500", "S&P500"]},
    {"symbol": "QQQ", "name": "Invesco QQQ Trust", "market": "US", "exchange": "NASDAQ", "aliases": ["那斯達克100", "Nasdaq 100"]},
    {"symbol": "VOO", "name": "Vanguard S&P 500 ETF", "market": "US", "exchange": "NYSEARCA", "aliases": ["先鋒標普500"]},
    {"symbol": "VTI", "name": "Vanguard Total Stock Market ETF", "market": "US", "exchange": "NYSEARCA", "aliases": ["全美市場ETF"]},
    {"symbol": "SOXX", "name": "iShares Semiconductor ETF", "market": "US", "exchange": "NASDAQ", "aliases": ["費城半導體", "半導體ETF"]},
    {"symbol": "SMH", "name": "VanEck Semiconductor ETF", "market": "US", "exchange": "NASDAQ", "aliases": ["半導體ETF"]},
    {"symbol": "NFLX", "name": "Netflix", "market": "US", "exchange": "NASDAQ", "aliases": ["網飛"]},
    {"symbol": "ORCL", "name": "Oracle", "market": "US", "exchange": "NYSE", "aliases": ["甲骨文"]},
    {"symbol": "CRM", "name": "Salesforce", "market": "US", "exchange": "NYSE", "aliases": ["賽富時"]},
    {"symbol": "INTC", "name": "Intel", "market": "US", "exchange": "NASDAQ", "aliases": ["英特爾"]},
    {"symbol": "QCOM", "name": "Qualcomm", "market": "US", "exchange": "NASDAQ", "aliases": ["高通"]},
    {"symbol": "MU", "name": "Micron Technology", "market": "US", "exchange": "NASDAQ", "aliases": ["美光"]},
    {"symbol": "ARM", "name": "Arm Holdings", "market": "US", "exchange": "NASDAQ", "aliases": ["安謀"]},
    {"symbol": "ASML", "name": "ASML Holding", "market": "US", "exchange": "NASDAQ", "aliases": ["艾司摩爾"]},
    {"symbol": "COST", "name": "Costco", "market": "US", "exchange": "NASDAQ", "aliases": ["好市多"]},
    {"symbol": "BRK-B", "name": "Berkshire Hathaway B", "market": "US", "exchange": "NYSE", "aliases": ["波克夏"]},
    {"symbol": "JPM", "name": "JPMorgan Chase", "market": "US", "exchange": "NYSE", "aliases": ["摩根大通"]},
    {"symbol": "V", "name": "Visa", "market": "US", "exchange": "NYSE", "aliases": ["威士卡"]},
    {"symbol": "MA", "name": "Mastercard", "market": "US", "exchange": "NYSE", "aliases": ["萬事達卡"]},
    {"symbol": "LLY", "name": "Eli Lilly", "market": "US", "exchange": "NYSE", "aliases": ["禮來"]},
    {"symbol": "UNH", "name": "UnitedHealth Group", "market": "US", "exchange": "NYSE", "aliases": ["聯合健康"]},
    {"symbol": "UBER", "name": "Uber Technologies", "market": "US", "exchange": "NYSE", "aliases": ["優步"]},
    {"symbol": "COIN", "name": "Coinbase Global", "market": "US", "exchange": "NASDAQ", "aliases": ["Coinbase"]},
    {"symbol": "MSTR", "name": "Strategy (MicroStrategy)", "market": "US", "exchange": "NASDAQ", "aliases": ["微策略", "MicroStrategy"]},
    {"symbol": "APP", "name": "AppLovin", "market": "US", "exchange": "NASDAQ", "aliases": ["AppLovin"]},
    {"symbol": "CRWD", "name": "CrowdStrike", "market": "US", "exchange": "NASDAQ", "aliases": ["資安"]},
    {"symbol": "PANW", "name": "Palo Alto Networks", "market": "US", "exchange": "NASDAQ", "aliases": ["Palo Alto"]},
    {"symbol": "ANET", "name": "Arista Networks", "market": "US", "exchange": "NYSE", "aliases": ["Arista"]},
    {"symbol": "VRT", "name": "Vertiv Holdings", "market": "US", "exchange": "NYSE", "aliases": ["維諦"]},
    {"symbol": "SMCI", "name": "Super Micro Computer", "market": "US", "exchange": "NASDAQ", "aliases": ["美超微"]},
    {"symbol": "DELL", "name": "Dell Technologies", "market": "US", "exchange": "NYSE", "aliases": ["戴爾"]},
    {"symbol": "MRVL", "name": "Marvell Technology", "market": "US", "exchange": "NASDAQ", "aliases": ["邁威爾"]},
    {"symbol": "AMAT", "name": "Applied Materials", "market": "US", "exchange": "NASDAQ", "aliases": ["應用材料"]},
    {"symbol": "LRCX", "name": "Lam Research", "market": "US", "exchange": "NASDAQ", "aliases": ["科林研發"]},
    {"symbol": "KLAC", "name": "KLA Corporation", "market": "US", "exchange": "NASDAQ", "aliases": ["科磊"]},
    {"symbol": "DIS", "name": "Walt Disney", "market": "US", "exchange": "NYSE", "aliases": ["迪士尼"]},
    {"symbol": "KO", "name": "Coca-Cola", "market": "US", "exchange": "NYSE", "aliases": ["可口可樂"]},
    {"symbol": "NVTS", "name": "Navitas Semiconductor", "market": "US", "exchange": "NASDAQ", "aliases": ["納微"]},
]

# 快速查找索引
_BUILTIN_BY_SYMBOL: Dict[str, Dict[str, Any]] = {
    item["symbol"].upper(): item for item in BUILTIN_SYMBOLS
}
_BUILTIN_TW_BY_CODE: Dict[str, Dict[str, Any]] = {
    strip_tw_suffix(item["symbol"]): item
    for item in BUILTIN_SYMBOLS
    if item["market"] == "TW"
}

_PURE_TW_CODE_RE = re.compile(r"^\d{4,6}[A-Z]{0,2}$")
_ASCII_SYMBOL_RE = re.compile(r"^[A-Za-z][A-Za-z0-9.\-]{0,11}$")


def _http_get_json(url: str, params: Optional[Dict[str, str]] = None, timeout: float = 5.0) -> Any:
    """執行輕量 HTTP GET 並解析 JSON，優先使用 httpx，失敗或未安裝時退回標準庫 urllib。"""
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        ),
        "Accept": "application/json, text/plain, */*",
    }
    if httpx is not None:
        with httpx.Client(timeout=timeout, headers=headers, follow_redirects=True) as client:
            resp = client.get(url, params=params)
            resp.raise_for_status()
            return resp.json()

    full_url = url
    if params:
        full_url = f"{url}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(full_url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
        return json.loads(raw)


def _fetch_remote_tw_catalog() -> Dict[str, Dict[str, str]]:
    """從證交所（TWSE）與櫃買中心（TPEx）公開 API 下載完整台股代碼與中文名稱清單。"""
    catalog: Dict[str, Dict[str, str]] = {}

    # 1. 上市股票（TWSE OpenAPI）
    try:
        twse_data = _http_get_json(TWSE_OPENAPI_URL, timeout=6.0)
        if isinstance(twse_data, list):
            for row in twse_data:
                if not isinstance(row, dict):
                    continue
                code = str(row.get("Code") or row.get("證券代號") or "").strip().upper()
                name = str(row.get("Name") or row.get("證券名稱") or "").strip()
                if code and name:
                    catalog[code] = {
                        "symbol": f"{code}.TW",
                        "name": name,
                        "market": "TW",
                        "exchange": "TWSE",
                    }
    except Exception as exc:
        logger.debug("抓取證交所 TWSE 股票名錄失敗（將改用內建名錄）：%s", exc)

    # 2. 上櫃股票（TPEx OpenAPI）
    try:
        tpex_data = _http_get_json(TPEX_OPENAPI_URL, timeout=6.0)
        if isinstance(tpex_data, list):
            for row in tpex_data:
                if not isinstance(row, dict):
                    continue
                code = str(
                    row.get("SecuritiesCompanyCode")
                    or row.get("Code")
                    or row.get("股票代號")
                    or ""
                ).strip().upper()
                name = str(
                    row.get("CompanyName")
                    or row.get("Name")
                    or row.get("公司名稱")
                    or ""
                ).strip()
                if code and name and code not in catalog:
                    catalog[code] = {
                        "symbol": f"{code}.TWO",
                        "name": name,
                        "market": "TW",
                        "exchange": "TPEx",
                    }
    except Exception as exc:
        logger.debug("抓取櫃買中心 TPEx 上櫃名錄失敗（將改用內建名錄）：%s", exc)

    return catalog


def _refresh_tw_catalog_sync() -> Dict[str, Dict[str, str]]:
    """更新台股完整名錄並寫入 SQLite 快取（TTL 7 天）。"""
    global _MEMORY_TW_CATALOG
    remote = _fetch_remote_tw_catalog()
    if remote:
        set_cache(CACHE_KEY_TW_CATALOG, remote, TTL_SYMBOL_CATALOG)
        with _CATALOG_LOCK:
            _MEMORY_TW_CATALOG = remote
        return remote
    return {}


def _trigger_background_catalog_refresh() -> None:
    """於背景執行緒非阻塞刷新台股名錄，避免阻塞初次搜尋回應。"""
    global _BACKGROUND_REFRESH_STARTED
    with _CATALOG_LOCK:
        if _BACKGROUND_REFRESH_STARTED:
            return
        _BACKGROUND_REFRESH_STARTED = True

    def _worker() -> None:
        global _BACKGROUND_REFRESH_STARTED
        try:
            _refresh_tw_catalog_sync()
        finally:
            with _CATALOG_LOCK:
                _BACKGROUND_REFRESH_STARTED = False

    thread = threading.Thread(target=_worker, name="tw-catalog-refresh", daemon=True)
    thread.start()


def get_tw_catalog(allow_remote: bool = True) -> Dict[str, Dict[str, str]]:
    """
    取得合併後的台股上市／上櫃代碼字典（key 為純代碼，例如 `2330`、`8299`）。

    優先使用記憶體與 SQLite 快取；若尚未快取且 `allow_remote=True`，會觸發背景更新並即時回傳內建名錄。
    """
    global _MEMORY_TW_CATALOG

    merged: Dict[str, Dict[str, str]] = {}
    with _CATALOG_LOCK:
        if _MEMORY_TW_CATALOG is not None:
            merged.update(_MEMORY_TW_CATALOG)
        else:
            cached, is_stale, _ = get_cache(CACHE_KEY_TW_CATALOG, allow_stale=True)
            if isinstance(cached, dict) and cached:
                _MEMORY_TW_CATALOG = cached
                merged.update(cached)
                if is_stale and allow_remote:
                    _trigger_background_catalog_refresh()
            elif allow_remote:
                _trigger_background_catalog_refresh()

    # 內建熱門股與關鍵上櫃股（如 8299.TWO 群聯）做最終補底，確保離線也完整可用
    for code, item in _BUILTIN_TW_BY_CODE.items():
        if code not in merged:
            merged[code] = {
                "symbol": item["symbol"],
                "name": item["name"],
                "market": "TW",
                "exchange": item["exchange"],
            }

    return merged


def resolve_symbol(raw_symbol: str, allow_remote: bool = True) -> str:
    """
    將使用者輸入的代碼正規化為系統標準格式：
    - `2330` → `2330.TW`
    - `8299` → `8299.TWO`（自動判定上櫃）
    - `nvda` → `NVDA`
    - 已附 `.TW` / `.TWO` 者保留並轉大寫。
    """
    cleaned = (raw_symbol or "").strip().upper()
    if not cleaned:
        return ""
    if cleaned.endswith(".TW") or cleaned.endswith(".TWO"):
        return cleaned

    if _PURE_TW_CODE_RE.match(cleaned):
        # 先查內建名錄（零延遲），再查快取/完整台股名錄
        if cleaned in _BUILTIN_TW_BY_CODE:
            return str(_BUILTIN_TW_BY_CODE[cleaned]["symbol"])
        catalog = get_tw_catalog(allow_remote=allow_remote)
        if cleaned in catalog:
            return str(catalog[cleaned]["symbol"])
        # 未知純數字台股預設視為上市 .TW
        return f"{cleaned}.TW"

    return cleaned


def lookup_symbol_info(symbol: str, allow_remote: bool = False) -> Tuple[str, MarketType, str]:
    """
    查詢股票的 `(名稱, 市場別, 交易所)`。查無時回傳代碼本身作為名稱。
    """
    normalized = resolve_symbol(symbol, allow_remote=allow_remote)
    market = detect_market(normalized)

    if normalized in _BUILTIN_BY_SYMBOL:
        entry = _BUILTIN_BY_SYMBOL[normalized]
        return str(entry["name"]), market, str(entry.get("exchange", ""))

    if market == "TW":
        code = strip_tw_suffix(normalized)
        catalog = get_tw_catalog(allow_remote=allow_remote)
        if code in catalog:
            entry = catalog[code]
            return str(entry["name"]), "TW", str(entry.get("exchange", "TWSE"))
        exchange = "TPEx" if normalized.endswith(".TWO") else "TWSE"
        return normalized, "TW", exchange

    return normalized, "US", "US"


def _search_yahoo_finance(query: str, limit: int = 8) -> List[SearchResultItem]:
    """透過 Yahoo Finance Search API 補完美股／國際股票搜尋結果，失敗時安全回傳空清單。"""
    try:
        payload = _http_get_json(
            YAHOO_SEARCH_URL,
            params={
                "q": query,
                "quotesCount": str(limit),
                "newsCount": "0",
                "enableFuzzyQuery": "false",
            },
            timeout=4.0,
        )
    except Exception as exc:
        logger.debug("Yahoo Finance 搜尋補完失敗（將僅使用內建字典）：%s", exc)
        return []

    quotes = payload.get("quotes") if isinstance(payload, dict) else None
    if not isinstance(quotes, list):
        return []

    items: List[SearchResultItem] = []
    allowed_types = {"EQUITY", "ETF", "INDEX", "MUTUALFUND"}
    for row in quotes:
        if not isinstance(row, dict):
            continue
        sym = str(row.get("symbol") or "").strip().upper()
        quote_type = str(row.get("quoteType") or "").upper()
        if not sym or (quote_type and quote_type not in allowed_types):
            continue
        # 過濾掉非台美股的冷門交易所（例如歐洲 .DE/.L 或香港 .HK，除非明確以 .TW/.TWO 結尾）
        if "." in sym and not (sym.endswith(".TW") or sym.endswith(".TWO")):
            continue

        market: MarketType = detect_market(sym)
        name = str(row.get("shortname") or row.get("longname") or sym).strip()
        exchange = str(row.get("exchDisp") or row.get("exchange") or "").strip()
        if market == "TW":
            code = strip_tw_suffix(sym)
            tw_catalog = get_tw_catalog(allow_remote=False)
            if code in tw_catalog:
                name = tw_catalog[code]["name"]
                exchange = tw_catalog[code]["exchange"]

        items.append(
            SearchResultItem(
                symbol=sym,
                name=name,
                market=market,
                exchange=exchange,
            )
        )
    return items


def _score_match(
    query_lower: str,
    symbol: str,
    name: str,
    aliases: Optional[List[str]] = None,
) -> Optional[int]:
    """計算搜尋相關度分數（越小越優先），不相符則回傳 None。"""
    sym_lower = symbol.lower()
    base_code = strip_tw_suffix(symbol).lower()
    name_lower = name.lower()

    if query_lower == base_code or query_lower == sym_lower:
        return 0
    if base_code.startswith(query_lower) or sym_lower.startswith(query_lower):
        return 1
    if name_lower == query_lower:
        return 2
    if name_lower.startswith(query_lower):
        return 3

    if aliases:
        for alias in aliases:
            alias_lower = alias.lower()
            if alias_lower == query_lower:
                return 2
            if alias_lower.startswith(query_lower):
                return 4
            if query_lower in alias_lower:
                return 6

    if query_lower in name_lower:
        return 5
    if query_lower in sym_lower:
        return 7
    return None


def search_symbols(
    query: str,
    limit: int = 15,
    enable_remote: bool = True,
) -> List[SearchResultItem]:
    """
    搜尋台美股代碼或名稱（自動補完）。

    支援：
    - 台股數字代碼（如 `2330` → `2330.TW`、`8299` → `8299.TWO`）
    - 台股中文名稱（如 `台積`、`群聯`、`環球晶`、`鈊象`）
    - 美股代碼與中英文名稱（如 `NVDA`、`Palantir`、`輝達`）
    """
    cleaned = (query or "").strip()
    if not cleaned:
        # 空白查詢時回傳熱門精選名單
        featured = [
            "2330.TW",
            "2317.TW",
            "2454.TW",
            "8299.TWO",
            "0050.TW",
            "NVDA",
            "PLTR",
            "AAPL",
            "TSLA",
            "MSFT",
        ]
        results: List[SearchResultItem] = []
        for sym in featured[:limit]:
            item = _BUILTIN_BY_SYMBOL.get(sym)
            if item:
                results.append(
                    SearchResultItem(
                        symbol=item["symbol"],
                        name=item["name"],
                        market=item["market"],
                        exchange=item["exchange"],
                    )
                )
        return results

    query_lower = cleaned.lower()
    scored: Dict[str, Tuple[int, SearchResultItem]] = {}

    def _add_candidate(score: int, item: SearchResultItem) -> None:
        existing = scored.get(item.symbol)
        if existing is None or score < existing[0]:
            scored[item.symbol] = (score, item)

    # 1. 搜尋內建名錄（含中英文別名）
    for entry in BUILTIN_SYMBOLS:
        score = _score_match(
            query_lower,
            entry["symbol"],
            entry["name"],
            entry.get("aliases"),
        )
        if score is not None:
            _add_candidate(
                score,
                SearchResultItem(
                    symbol=entry["symbol"],
                    name=entry["name"],
                    market=entry["market"],
                    exchange=entry["exchange"],
                ),
            )

    # 2. 搜尋完整台股上市／上櫃名錄（SQLite 快取 + 內建）
    tw_catalog = get_tw_catalog(allow_remote=enable_remote)
    for _, entry in tw_catalog.items():
        score = _score_match(query_lower, entry["symbol"], entry["name"])
        if score is not None:
            _add_candidate(
                score,
                SearchResultItem(
                    symbol=entry["symbol"],
                    name=entry["name"],
                    market="TW",
                    exchange=entry["exchange"],
                ),
            )

    # 3. 若輸入非純數字（例如美股代碼或英文公司名），結合 Yahoo Finance Search API 補完
    is_pure_digits = cleaned.isdigit()
    if enable_remote and not is_pure_digits and len(cleaned) >= 2:
        remote_items = _search_yahoo_finance(cleaned, limit=8)
        for idx, item in enumerate(remote_items):
            if item.symbol not in scored:
                score = _score_match(query_lower, item.symbol, item.name)
                _add_candidate(score if score is not None else 8 + idx, item)

    # 4. 若使用者輸入了完整的 4~6 碼純數字台股代碼但不在任何名錄中，仍提供合理候選
    if _PURE_TW_CODE_RE.match(cleaned.upper()) and not scored:
        resolved = resolve_symbol(cleaned, allow_remote=False)
        exchange = "TPEx" if resolved.endswith(".TWO") else "TWSE"
        _add_candidate(
            9,
            SearchResultItem(
                symbol=resolved,
                name=cleaned.upper(),
                market="TW",
                exchange=exchange,
            ),
        )
    elif _ASCII_SYMBOL_RE.match(cleaned) and not scored and len(cleaned) <= 6:
        upper = cleaned.upper()
        _add_candidate(
            9,
            SearchResultItem(
                symbol=upper,
                name=upper,
                market="US",
                exchange="US",
            ),
        )

    ordered = sorted(scored.values(), key=lambda pair: (pair[0], len(pair[1].symbol), pair[1].symbol))
    return [item for _, item in ordered[:limit]]
