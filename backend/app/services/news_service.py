from __future__ import annotations

import email.utils
import html
import logging
import re
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

try:
    import feedparser
except ImportError:  # pragma: no cover
    feedparser = None  # type: ignore[assignment]

try:
    import httpx
except ImportError:  # pragma: no cover
    httpx = None  # type: ignore[assignment]

try:
    import yfinance as yf
except ImportError:  # pragma: no cover
    yf = None  # type: ignore[assignment]

from app.config import TTL_NEWS
from app.db.cache_db import get_cache, set_cache
from app.models.schemas import NewsItem, NewsResponse
from app.services.market_hours import detect_market, strip_tw_suffix, utc_now_iso
from app.services.symbol_search import lookup_symbol_info, resolve_symbol

logger = logging.getLogger(__name__)

GOOGLE_NEWS_RSS_BASE = "https://news.google.com/rss/search"
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_WHITESPACE_RE = re.compile(r"\s+")


def _strip_html(text: str, max_len: int = 160) -> str:
    """移除 HTML 標籤與多餘空白，產出簡潔純文字摘要。"""
    if not text:
        return ""
    unescaped = html.unescape(text)
    cleaned = _HTML_TAG_RE.sub(" ", unescaped)
    cleaned = _WHITESPACE_RE.sub(" ", cleaned).strip()
    if len(cleaned) > max_len:
        cleaned = cleaned[: max_len - 1].rstrip() + "…"
    return cleaned


def _parse_iso_datetime(raw: Any) -> str:
    """將多種新聞時間格式統一轉為 UTC ISO-8601 字串。"""
    if isinstance(raw, (int, float)) and raw > 0:
        try:
            return datetime.fromtimestamp(float(raw), tz=timezone.utc).isoformat()
        except (OSError, OverflowError, ValueError):
            pass

    if isinstance(raw, str) and raw.strip():
        text = raw.strip()
        # 先試 ISO 格式
        try:
            dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(timezone.utc).isoformat()
        except ValueError:
            pass
        # 再試 RFC-2822（RSS pubDate）
        try:
            dt = email.utils.parsedate_to_datetime(text)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(timezone.utc).isoformat()
        except (TypeError, ValueError):
            pass

    return utc_now_iso()


def _split_google_news_title(raw_title: str, fallback_publisher: str) -> tuple[str, str]:
    """拆分 Google News 常見的「新聞標題 - 媒體名稱」格式。"""
    title = _strip_html(raw_title, max_len=240)
    publisher = fallback_publisher.strip()
    if " - " in title:
        head, tail = title.rsplit(" - ", 1)
        if head.strip() and 1 <= len(tail.strip()) <= 40:
            title = head.strip()
            if not publisher:
                publisher = tail.strip()
    return title, publisher or "Google 新聞"


def _fetch_text(url: str, timeout: float = 5.0) -> str:
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        ),
        "Accept": "application/rss+xml, application/xml, text/xml, */*",
    }
    if httpx is not None:
        with httpx.Client(timeout=timeout, headers=headers, follow_redirects=True) as client:
            resp = client.get(url)
            resp.raise_for_status()
            return resp.text

    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def _fetch_google_news_rss(
    query: str,
    *,
    hl: str = "zh-TW",
    gl: str = "TW",
    ceid: str = "TW:zh-Hant",
    limit: int = 10,
) -> List[NewsItem]:
    """抓取 Google News RSS 並整理為標準 NewsItem 清單。"""
    params = urllib.parse.urlencode({"q": query, "hl": hl, "gl": gl, "ceid": ceid})
    url = f"{GOOGLE_NEWS_RSS_BASE}?{params}"

    try:
        xml_text = _fetch_text(url, timeout=5.0)
    except Exception as exc:
        logger.debug("抓取 Google News RSS（%s）失敗：%s", query, exc)
        return []

    items: List[NewsItem] = []

    if feedparser is not None:
        try:
            parsed = feedparser.parse(xml_text)
            for entry in parsed.entries[:limit]:
                source_obj = entry.get("source")
                src_name = ""
                if isinstance(source_obj, dict):
                    src_name = str(source_obj.get("title") or "")
                elif hasattr(source_obj, "title"):
                    src_name = str(getattr(source_obj, "title") or "")

                title, publisher = _split_google_news_title(
                    str(entry.get("title") or ""),
                    src_name,
                )
                link = str(entry.get("link") or "").strip()
                if not title or not link:
                    continue
                published_at = _parse_iso_datetime(entry.get("published") or entry.get("updated"))
                summary = _strip_html(str(entry.get("summary") or entry.get("description") or ""))
                # 若摘要與標題重複則精簡為空避免畫面重複
                if summary.startswith(title[:20]):
                    summary = ""
                items.append(
                    NewsItem(
                        title=title,
                        publisher=publisher,
                        link=link,
                        published_at=published_at,
                        summary=summary,
                        source="google_rss",
                    )
                )
            return items
        except Exception as exc:
            logger.debug("feedparser 解析 RSS 失敗，改用標準庫 XML 解析：%s", exc)

    # 標準庫 ElementTree 備援解析
    try:
        root = ET.fromstring(xml_text)
        for node in root.findall(".//item")[:limit]:
            raw_title = node.findtext("title") or ""
            link = (node.findtext("link") or "").strip()
            pub_date = node.findtext("pubDate") or ""
            desc = node.findtext("description") or ""
            source_el = node.find("source")
            src_name = (source_el.text or "") if source_el is not None else ""

            title, publisher = _split_google_news_title(raw_title, src_name)
            if not title or not link:
                continue
            summary = _strip_html(desc)
            if summary.startswith(title[:20]):
                summary = ""
            items.append(
                NewsItem(
                    title=title,
                    publisher=publisher,
                    link=link,
                    published_at=_parse_iso_datetime(pub_date),
                    summary=summary,
                    source="google_rss",
                )
            )
    except Exception as exc:
        logger.debug("XML 解析 Google News RSS 失敗：%s", exc)

    return items


def _fetch_yfinance_news(symbol: str, limit: int = 10) -> List[NewsItem]:
    """從 yfinance 抓取個股相關財經新聞（相容 yfinance 新舊兩種資料結構）。"""
    if yf is None:
        return []

    try:
        raw_items = yf.Ticker(symbol).news or []
    except Exception as exc:
        logger.debug("yfinance 抓取 %s 新聞失敗：%s", symbol, exc)
        return []

    items: List[NewsItem] = []
    for entry in raw_items[:limit]:
        if not isinstance(entry, dict):
            continue

        # 相容 yfinance >= 0.2.50 的巢狀 content 欄位與舊版扁平結構
        content = entry.get("content") if isinstance(entry.get("content"), dict) else entry

        title = _strip_html(str(content.get("title") or ""), max_len=240)
        provider = content.get("provider")
        if isinstance(provider, dict):
            publisher = str(provider.get("displayName") or "Yahoo Finance").strip()
        else:
            publisher = str(content.get("publisher") or "Yahoo Finance").strip()

        link = ""
        canonical = content.get("canonicalUrl")
        click_through = content.get("clickThroughUrl")
        if isinstance(canonical, dict) and canonical.get("url"):
            link = str(canonical["url"]).strip()
        elif isinstance(click_through, dict) and click_through.get("url"):
            link = str(click_through["url"]).strip()
        else:
            link = str(content.get("link") or "").strip()

        if not title or not link:
            continue

        pub_raw = (
            content.get("pubDate")
            or content.get("displayTime")
            or content.get("providerPublishTime")
        )
        summary = _strip_html(str(content.get("summary") or content.get("description") or ""))

        items.append(
            NewsItem(
                title=title,
                publisher=publisher or "Yahoo Finance",
                link=link,
                published_at=_parse_iso_datetime(pub_raw),
                summary=summary,
                source="yfinance",
            )
        )

    return items


def _dedupe_and_sort_news(items: List[NewsItem], limit: int = 10) -> List[NewsItem]:
    """依連結與標題去重，並依發布時間由新到舊排序。"""
    seen_links: set[str] = set()
    seen_titles: set[str] = set()
    unique: List[NewsItem] = []

    for item in items:
        norm_link = item.link.strip()
        norm_title = re.sub(r"\W+", "", item.title.lower())
        if norm_link in seen_links or (norm_title and norm_title in seen_titles):
            continue
        seen_links.add(norm_link)
        if norm_title:
            seen_titles.add(norm_title)
        unique.append(item)

    unique.sort(key=lambda x: x.published_at, reverse=True)
    return unique[:limit]


def get_news(
    symbol: str,
    limit: int = 10,
    force_refresh: bool = False,
) -> NewsResponse:
    """
    聚合個股最新財經新聞摘要（最多 10 則，SQLite 快取 15 分鐘）。

    - 台股：優先抓取 Google News 繁體中文 RSS，輔以 `yfinance`。
    - 美股：結合 `yfinance` 新聞與 Google News RSS（繁中／英文財經來源）。
    """
    normalized = resolve_symbol(symbol, allow_remote=False)
    market = detect_market(normalized)
    name, _, _ = lookup_symbol_info(normalized, allow_remote=False)
    cache_key = f"news:{normalized}"

    if not force_refresh:
        cached, is_stale, cached_at = get_cache(cache_key, allow_stale=False)
        if isinstance(cached, list) and not is_stale:
            return NewsResponse(
                symbol=normalized,
                items=[NewsItem(**row) for row in cached][:limit],
                stale=False,
                cached_at=cached_at,
            )

    collected: List[NewsItem] = []
    if market == "TW":
        code = strip_tw_suffix(normalized)
        query_zh = f"{name} {code} 股價" if name != normalized else f"{code} 台股"
        collected.extend(
            _fetch_google_news_rss(
                query_zh,
                hl="zh-TW",
                gl="TW",
                ceid="TW:zh-Hant",
                limit=limit,
            )
        )
        if len(collected) < limit:
            collected.extend(_fetch_yfinance_news(normalized, limit=limit))
    else:
        collected.extend(_fetch_yfinance_news(normalized, limit=limit))
        query_zh = f"{normalized} {name} 美股" if name != normalized else f"{normalized} 美股"
        collected.extend(
            _fetch_google_news_rss(
                query_zh,
                hl="zh-TW",
                gl="TW",
                ceid="TW:zh-Hant",
                limit=6,
            )
        )
        if len(collected) < limit:
            collected.extend(
                _fetch_google_news_rss(
                    f"{normalized} stock",
                    hl="en-US",
                    gl="US",
                    ceid="US:en",
                    limit=limit,
                )
            )

    final_items = _dedupe_and_sort_news(collected, limit=limit)
    if final_items:
        cached_at = set_cache(
            cache_key,
            [item.model_dump() for item in final_items],
            TTL_NEWS,
        )
        return NewsResponse(
            symbol=normalized,
            items=final_items,
            stale=False,
            cached_at=cached_at,
        )

    # 若全部來源皆失敗，降級回傳過期快取
    stale_items, _, cached_at = get_cache(cache_key, allow_stale=True)
    if isinstance(stale_items, list) and stale_items:
        return NewsResponse(
            symbol=normalized,
            items=[NewsItem(**row) for row in stale_items][:limit],
            stale=True,
            cached_at=cached_at,
        )

    return NewsResponse(
        symbol=normalized,
        items=[],
        stale=True,
        cached_at=None,
    )
