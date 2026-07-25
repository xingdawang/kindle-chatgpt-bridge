from __future__ import annotations

import hashlib
import threading
from collections import OrderedDict
from typing import Any


ALLOWED_IMAGE_TYPES = {
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/bmp",
}


class ImageError(ValueError):
    pass


class ImageCache:
    """Bounded, in-memory LRU cache. Image bytes are never persisted."""

    def __init__(self, max_bytes: int = 64 * 1024 * 1024) -> None:
        self._lock = threading.RLock()
        self._max_bytes = max(1, max_bytes)
        self._size = 0
        self._items: OrderedDict[str, dict[str, Any]] = OrderedDict()

    def put(self, data: bytes, content_type: str) -> str:
        normalized_type = content_type.split(";", 1)[0].strip().lower()
        if normalized_type not in ALLOWED_IMAGE_TYPES:
            raise ImageError("Unsupported image type")
        if not data:
            raise ImageError("Empty image")
        image_id = hashlib.sha256(data).hexdigest()
        with self._lock:
            existing = self._items.get(image_id)
            if existing:
                self._items.move_to_end(image_id)
                return image_id
            if len(data) > self._max_bytes:
                raise ImageError("Image exceeds the total cache limit")
            while self._items and self._size + len(data) > self._max_bytes:
                _, removed = self._items.popitem(last=False)
                self._size -= len(removed["data"])
            self._items[image_id] = {
                "data": data,
                "content_type": normalized_type,
            }
            self._size += len(data)
        return image_id

    def get(self, image_id: str) -> dict[str, Any] | None:
        if len(image_id) != 64 or any(character not in "0123456789abcdef" for character in image_id):
            return None
        with self._lock:
            item = self._items.get(image_id)
            if not item:
                return None
            self._items.move_to_end(image_id)
            return {
                "data": item["data"],
                "content_type": item["content_type"],
            }

    def stats(self) -> dict[str, int]:
        with self._lock:
            return {
                "count": len(self._items),
                "bytes": self._size,
                "max_bytes": self._max_bytes,
            }
