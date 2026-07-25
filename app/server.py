from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import mimetypes
import os
import signal
import socket
import sys
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from . import __version__
from .images import ImageCache, ImageError
from .models import ValidationError, normalize_recents, normalize_snapshot
from .state import StateStore


ROOT = Path(__file__).resolve().parent.parent
WEB_ROOT = ROOT / "web"
RUNTIME_DIR = ROOT / ".runtime"
RUNTIME_FILE = RUNTIME_DIR / "server.json"
MAX_REQUEST_BYTES = 8 * 1024 * 1024
DEFAULT_MAX_IMAGE_BYTES = 12 * 1024 * 1024
SERVICE_NAME = "kindle-chatgpt-bridge"


def load_config(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def _private_or_loopback(hostname: str | None) -> bool:
    if not hostname:
        return False
    if hostname in {"localhost", "127.0.0.1", "::1"}:
        return True
    try:
        packed = socket.inet_aton(hostname)
    except OSError:
        return False
    first, second = packed[0], packed[1]
    return (
        first == 10
        or first == 127
        or (first == 172 and 16 <= second <= 31)
        or (first == 192 and second == 168)
        or (first == 169 and second == 254)
    )


class KindleHTTPServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address: tuple[str, int], handler: type[BaseHTTPRequestHandler], config: dict[str, Any]):
        super().__init__(address, handler)
        sync_config = config.get("sync", {})
        self.store = StateStore(
            claim_timeout_seconds=int(sync_config.get("command_claim_timeout_seconds", 45))
        )
        image_config = config.get("images", {})
        self.max_image_bytes = int(
            float(image_config.get("max_single_image_mb", 12)) * 1024 * 1024
        )
        self.image_cache = ImageCache(
            int(float(image_config.get("memory_cache_mb", 64)) * 1024 * 1024)
        )
        self.config = config
        self.started_at = time.time()
        self.instance_id = f"{os.getpid()}-{int(self.started_at)}"


class RequestHandler(BaseHTTPRequestHandler):
    server_version = "KindleChatGPTBridge/0.2"
    protocol_version = "HTTP/1.1"

    @property
    def app(self) -> KindleHTTPServer:
        return self.server  # type: ignore[return-value]

    def log_message(self, fmt: str, *args: Any) -> None:
        path = urlparse(self.path).path
        sys.stderr.write(
            "%s - - [%s] %s %s\n"
            % (self.address_string(), self.log_date_time_string(), self.command, path)
        )

    def _origin_allowed(self) -> bool:
        origin = self.headers.get("Origin")
        if not origin:
            return True
        if origin.startswith("chrome-extension://"):
            return True
        try:
            parsed = urlparse(origin)
        except ValueError:
            return False
        host_header = self.headers.get("Host", "")
        return parsed.scheme == "http" and parsed.netloc == host_header and _private_or_loopback(parsed.hostname)

    def _cors_headers(self) -> dict[str, str]:
        origin = self.headers.get("Origin")
        if origin and self._origin_allowed():
            return {
                "Access-Control-Allow-Origin": origin,
                "Vary": "Origin",
                "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                "Access-Control-Allow-Headers": "Content-Type, X-Bridge-Client, X-Image-Content-Type",
                "Access-Control-Max-Age": "600",
            }
        return {"Access-Control-Allow-Origin": "*"} if self.path.startswith("/api/health") else {}

    def _send_json(self, status: int, payload: Any) -> None:
        packed = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        compressed = len(packed) >= 1_024 and "gzip" in self.headers.get("Accept-Encoding", "").lower()
        body = gzip.compress(packed, compresslevel=6) if compressed else packed
        cors_headers = self._cors_headers()
        vary = []
        if cors_headers.pop("Vary", None):
            vary.append("Origin")
        if compressed:
            vary.append("Accept-Encoding")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if compressed:
            self.send_header("Content-Encoding", "gzip")
        if vary:
            self.send_header("Vary", ", ".join(vary))
        for key, value in cors_headers.items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> Any:
        content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
        if content_type != "application/json":
            raise ValidationError("Content-Type must be application/json")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise ValidationError("Invalid Content-Length") from exc
        if length <= 0 or length > MAX_REQUEST_BYTES:
            raise ValidationError("Invalid request size")
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValidationError("Invalid JSON") from exc

    def _read_image(self) -> tuple[bytes, str]:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise ValidationError("Invalid Content-Length") from exc
        if length <= 0 or length > self.app.max_image_bytes:
            raise ValidationError("Invalid image size")
        content_type = self.headers.get("X-Image-Content-Type", "")
        return self.rfile.read(length), content_type

    def _serve_image(self, image_id: str) -> None:
        item = self.app.image_cache.get(image_id)
        if not item:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        packed = item["data"]
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", item["content_type"])
        self.send_header("Content-Length", str(len(packed)))
        self.send_header("Cache-Control", "private, max-age=3600")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(packed)

    def _serve_static(self, relative: str) -> None:
        allowed = {
            "index.html",
            "recents.html",
            "settings.html",
            "app.js",
            "recents.js",
            "settings.js",
            "common.js",
            "style.css",
        }
        if relative not in allowed:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        path = WEB_ROOT / relative
        try:
            packed = path.read_bytes()
        except OSError:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        content_type = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        if path.suffix in {".html", ".js", ".css"}:
            content_type += "; charset=utf-8"
        etag = 'W/"' + hashlib.sha256(packed).hexdigest()[:24] + '"'
        cache_control = (
            "public, max-age=604800, immutable"
            if parse_qs(urlparse(self.path).query).get("v")
            else "no-cache"
        )
        if self.headers.get("If-None-Match") == etag:
            self.send_response(HTTPStatus.NOT_MODIFIED)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", cache_control)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        compressed = (
            len(packed) >= 1_024
            and path.suffix in {".html", ".js", ".css"}
            and "gzip" in self.headers.get("Accept-Encoding", "").lower()
        )
        body = gzip.compress(packed, compresslevel=6) if compressed else packed
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache_control)
        self.send_header("ETag", etag)
        if compressed:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; img-src 'self' data: https:; style-src 'self'; script-src 'self'",
        )
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:
        if not self._origin_allowed():
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Origin not allowed"})
            return
        self.send_response(HTTPStatus.NO_CONTENT)
        for key, value in self._cors_headers().items():
            self.send_header(key, value)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)
        if path == "/":
            self._serve_static("index.html")
        elif path == "/recents":
            self._serve_static("recents.html")
        elif path == "/settings":
            self._serve_static("settings.html")
        elif path.startswith("/static/"):
            self._serve_static(path[len("/static/"):])
        elif path == "/api/health":
            self._send_json(
                HTTPStatus.OK,
                {
                    "service": SERVICE_NAME,
                    "version": __version__,
                    "instance_id": self.app.instance_id,
                    "port": self.app.server_port,
                    "uptime_seconds": int(time.time() - self.app.started_at),
                    "image_cache": self.app.image_cache.stats(),
                },
            )
        elif path == "/api/config":
            sync = self.app.config.get("sync", {})
            bridge_view = self.app.store.get_view("bridge")
            self._send_json(
                HTTPStatus.OK,
                {
                    "streaming_poll_ms": int(sync.get("streaming_poll_ms", 1000)),
                    "idle_poll_ms": int(sync.get("idle_poll_ms", 7000)),
                    "follow_latest_default": bool(
                        self.app.config.get("kindle", {}).get("follow_latest_default", True)
                    ),
                    "bridge_available": bool(bridge_view.get("available")),
                },
            )
        elif path in {"/api/views/current", "/api/views/bridge"}:
            source = path.rsplit("/", 1)[-1]
            view = self.app.store.get_view(source)
            since = int(query.get("since", ["-1"])[0] or -1)
            if since == view["version"]:
                self._send_json(
                    HTTPStatus.OK,
                    {"changed": False, "version": view["version"], "source": source},
                )
            else:
                self._send_json(
                    HTTPStatus.OK,
                    {"changed": True, "version": view["version"], "state": view},
                )
        elif path == "/api/recents":
            self._send_json(HTTPStatus.OK, self.app.store.get_recents())
        elif path.startswith("/api/images/"):
            self._serve_image(path.rsplit("/", 1)[-1])
        elif path == "/api/commands/next":
            if not self._origin_allowed():
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "Origin not allowed"})
                return
            client_id = query.get("client_id", ["chrome-extension"])[0]
            command = self.app.store.claim_next_command(client_id)
            self._send_json(HTTPStatus.OK, {"command": command})
        elif path.startswith("/api/commands/"):
            command_id = path.rsplit("/", 1)[-1]
            command = self.app.store.get_command(command_id)
            if command is None:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Command not found"})
            else:
                self._send_json(HTTPStatus.OK, {"command": command})
        else:
            self.send_error(HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:
        if not self._origin_allowed():
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Origin not allowed"})
            return
        path = urlparse(self.path).path
        try:
            if path == "/api/extension/images":
                packed, content_type = self._read_image()
                image_id = self.app.image_cache.put(packed, content_type)
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "image_id": image_id,
                        "image_url": f"/api/images/{image_id}",
                    },
                )
                return
            payload = self._read_json()
            if path == "/api/extension/state":
                max_messages = int(self.app.config.get("chatgpt", {}).get("max_messages", 250))
                snapshot = normalize_snapshot(payload, max_messages=max_messages)
                changed, version = self.app.store.update_view(snapshot)
                self._send_json(HTTPStatus.OK, {"ok": True, "changed": changed, "version": version})
            elif path == "/api/extension/recents":
                limit = int(self.app.config.get("chatgpt", {}).get("recent_limit", 25))
                recents = normalize_recents(payload, limit=limit)
                changed, version = self.app.store.update_recents(recents)
                self._send_json(HTTPStatus.OK, {"ok": True, "changed": changed, "version": version})
            elif path == "/api/commands":
                if not isinstance(payload, dict):
                    raise ValidationError("Request body must be an object")
                command = self.app.store.create_command(
                    str(payload.get("type", "")),
                    str(payload.get("recent_id")) if payload.get("recent_id") else None,
                )
                self._send_json(HTTPStatus.ACCEPTED, {"command": command})
            elif path.endswith("/ack") and path.startswith("/api/commands/"):
                command_id = path.split("/")[-2]
                if not isinstance(payload, dict):
                    raise ValidationError("Request body must be an object")
                command = self.app.store.finish_command(
                    command_id,
                    str(payload.get("status", "")),
                    str(payload.get("error", "")),
                )
                self._send_json(HTTPStatus.OK, {"command": command})
            else:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
        except ValidationError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
        except ImageError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
        except Exception:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Internal server error"})


def create_server(host: str, preferred_port: int, span: int, config: dict[str, Any]) -> KindleHTTPServer:
    last_error: OSError | None = None
    for port in range(preferred_port, preferred_port + max(1, span + 1)):
        try:
            return KindleHTTPServer((host, port), RequestHandler, config)
        except OSError as exc:
            last_error = exc
            if exc.errno not in {48, 98, 10048}:
                raise
    raise OSError(f"No available port from {preferred_port} to {preferred_port + span}") from last_error


def write_runtime(server: KindleHTTPServer) -> None:
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    temp = RUNTIME_FILE.with_suffix(".tmp")
    temp.write_text(
        json.dumps(
            {
                "pid": os.getpid(),
                "host": server.server_address[0],
                "port": server.server_port,
                "started_at": server.started_at,
                "instance_id": server.instance_id,
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    temp.replace(RUNTIME_FILE)


def main() -> int:
    parser = argparse.ArgumentParser(description="Kindle ChatGPT Bridge local server")
    parser.add_argument("--config", default=str(ROOT / "config.json"))
    args = parser.parse_args()
    config = load_config(Path(args.config))
    server_config = config.get("server", {})
    server = create_server(
        str(server_config.get("host", "0.0.0.0")),
        int(server_config.get("preferred_port", 8766)),
        int(server_config.get("port_search_span", 50)),
        config,
    )
    stop_once = threading.Event()

    def stop_server(_signum: int, _frame: Any) -> None:
        if stop_once.is_set():
            return
        stop_once.set()
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop_server)
    signal.signal(signal.SIGINT, stop_server)
    write_runtime(server)
    print(f"Kindle ChatGPT Bridge listening on http://0.0.0.0:{server.server_port}", flush=True)
    try:
        server.serve_forever(poll_interval=0.5)
    finally:
        server.server_close()
        try:
            if RUNTIME_FILE.exists():
                current = json.loads(RUNTIME_FILE.read_text(encoding="utf-8"))
                if current.get("pid") == os.getpid():
                    RUNTIME_FILE.unlink()
        except (OSError, json.JSONDecodeError):
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
