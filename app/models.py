from __future__ import annotations

import hashlib
import json
import re
from typing import Any
from urllib.parse import urlparse


ALLOWED_SOURCES = {"current", "bridge"}
ALLOWED_COMMANDS = {
    "open_conversation",
    "open_current_conversation",
    "refresh_current",
    "refresh_bridge",
    "refresh_recents",
    "force_sync_current",
    "force_sync_bridge",
    "force_sync_recents",
}
ALLOWED_ROLES = {"user", "assistant", "system", "tool"}
ALLOWED_BLOCKS = {
    "paragraph",
    "heading",
    "ordered_list",
    "unordered_list",
    "quote",
    "code",
    "simple_table",
    "link",
    "image",
    "image_placeholder",
}
MAX_TEXT = 100_000


class ValidationError(ValueError):
    pass


def _clean_text(value: Any, limit: int = MAX_TEXT) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        value = str(value)
    value = value.replace("\x00", "")
    return value[:limit]


def _clean_id(value: Any, fallback: str) -> str:
    text = _clean_text(value, 300).strip()
    return text or fallback


def is_allowed_chatgpt_url(value: Any) -> bool:
    if not isinstance(value, str) or len(value) > 2_000:
        return False
    try:
        parsed = urlparse(value)
    except ValueError:
        return False
    return (
        parsed.scheme == "https"
        and parsed.hostname == "chatgpt.com"
        and (
            parsed.path == "/"
            or parsed.path.startswith("/c/")
            or parsed.path.startswith("/g/")
        )
    )


def normalize_blocks(raw_blocks: Any) -> list[dict[str, Any]]:
    if not isinstance(raw_blocks, list):
        return []
    result: list[dict[str, Any]] = []
    for raw in raw_blocks[:200]:
        if not isinstance(raw, dict):
            continue
        block_type = raw.get("type")
        if block_type not in ALLOWED_BLOCKS:
            continue
        block: dict[str, Any] = {"type": block_type}
        if block_type in {"ordered_list", "unordered_list"}:
            items = raw.get("items")
            if isinstance(items, list):
                block["items"] = [_clean_text(item, 20_000) for item in items[:100]]
            else:
                block["items"] = []
        elif block_type == "simple_table":
            rows = raw.get("rows")
            clean_rows: list[list[str]] = []
            if isinstance(rows, list):
                for row in rows[:100]:
                    if isinstance(row, list):
                        clean_rows.append([_clean_text(cell, 10_000) for cell in row[:20]])
            block["rows"] = clean_rows
        elif block_type == "image":
            block["text"] = _clean_text(raw.get("text"), 2_000)
            image_url = raw.get("image_url")
            if isinstance(image_url, str) and re.match(r"^/api/images/[0-9a-f]{64}$", image_url):
                block["image_url"] = image_url
            remote_url = raw.get("remote_url")
            if isinstance(remote_url, str) and re.match(r"^https://", remote_url):
                block["remote_url"] = remote_url[:2_000]
        else:
            block["text"] = _clean_text(raw.get("text"))
        if block_type == "heading":
            level = raw.get("level")
            block["level"] = level if isinstance(level, int) and 1 <= level <= 6 else 2
        if block_type == "link":
            href = raw.get("href")
            if isinstance(href, str) and re.match(r"^https?://", href):
                block["href"] = href[:2_000]
        links = raw.get("links")
        if isinstance(links, list):
            clean_links = []
            for link in links[:50]:
                if not isinstance(link, dict):
                    continue
                href = link.get("href")
                if isinstance(href, str) and re.match(r"^https?://", href):
                    clean_links.append(
                        {
                            "text": _clean_text(link.get("text"), 2_000),
                            "href": href[:2_000],
                            "compact": bool(link.get("compact")),
                        }
                    )
            if clean_links:
                block["links"] = clean_links
        result.append(block)
    return result


def normalize_snapshot(payload: Any, max_messages: int = 250) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValidationError("Request body must be an object")
    source = payload.get("source")
    if source not in ALLOWED_SOURCES:
        raise ValidationError("Invalid source")
    raw_page = payload.get("page")
    if not isinstance(raw_page, dict):
        raise ValidationError("Missing page")
    url = raw_page.get("url")
    if url and not is_allowed_chatgpt_url(url):
        raise ValidationError("Invalid ChatGPT URL")
    page = {
        "id": _clean_id(raw_page.get("id"), "unknown"),
        "title": _clean_text(raw_page.get("title"), 500).strip() or "ChatGPT",
        "url": _clean_text(url, 2_000),
        "status": raw_page.get("status")
        if raw_page.get("status") in {"loading", "streaming", "settling", "complete", "error"}
        else "complete",
        "generation_epoch": _clean_text(raw_page.get("generation_epoch"), 200),
    }
    raw_messages = payload.get("messages")
    if not isinstance(raw_messages, list):
        raw_messages = []
    messages = []
    for index, raw in enumerate(raw_messages[-max_messages:]):
        if not isinstance(raw, dict):
            continue
        role = raw.get("role")
        if role not in ALLOWED_ROLES:
            continue
        messages.append(
            {
                "id": _clean_id(raw.get("id"), f"message-{index}"),
                "role": role,
                "streaming": bool(raw.get("streaming")),
                "blocks": normalize_blocks(raw.get("blocks")),
            }
        )
    diagnostics = payload.get("diagnostics")
    if not isinstance(diagnostics, dict):
        diagnostics = {}
    return {
        "source": source,
        "client_revision": int(payload.get("client_revision") or 0),
        "tab_id": int(payload.get("tab_id") or 0),
        "document_epoch": _clean_text(payload.get("document_epoch"), 200),
        "page": page,
        "messages": messages,
        "diagnostics": {
            "extractor_version": _clean_text(diagnostics.get("extractor_version"), 100),
            "strategy": _clean_text(diagnostics.get("strategy"), 200),
            "message_count": len(messages),
        },
    }


def normalize_recents(payload: Any, limit: int = 25) -> list[dict[str, Any]]:
    if not isinstance(payload, dict) or not isinstance(payload.get("recents"), list):
        raise ValidationError("Missing recents")
    result = []
    seen = set()
    for index, raw in enumerate(payload["recents"]):
        if len(result) >= limit or not isinstance(raw, dict):
            break
        url = raw.get("url")
        if not is_allowed_chatgpt_url(url):
            continue
        conversation_id = _clean_id(raw.get("conversation_id"), "")
        if not conversation_id or conversation_id in seen:
            continue
        seen.add(conversation_id)
        result.append(
            {
                "recent_id": "recent-"
                + hashlib.sha256(conversation_id.encode("utf-8")).hexdigest()[:20],
                "conversation_id": conversation_id,
                "title": _clean_text(raw.get("title"), 500).strip() or "Untitled conversation",
                "url": url[:2_000],
                "pinned": bool(raw.get("pinned")),
            }
        )
    result.sort(key=lambda item: not item["pinned"])
    return result


def fingerprint(value: Any) -> str:
    packed = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(packed.encode("utf-8")).hexdigest()
