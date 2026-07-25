from __future__ import annotations

import copy
import threading
import time
import uuid
from collections import OrderedDict
from typing import Any

from .models import ALLOWED_COMMANDS, ValidationError, fingerprint


def _now() -> float:
    return time.time()


class StateStore:
    def __init__(self, claim_timeout_seconds: int = 45) -> None:
        self._lock = threading.RLock()
        self._views: dict[str, dict[str, Any]] = {
            "current": self._empty_view("current"),
            "bridge": self._empty_view("bridge"),
        }
        self._view_fingerprints = {"current": "", "bridge": ""}
        self._recents: list[dict[str, Any]] = []
        self._recent_index: dict[str, dict[str, Any]] = {}
        self._recents_version = 0
        self._recents_fingerprint = ""
        self._recents_updated_at = None
        self._commands: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._command_sequence = 0
        self._claim_timeout = claim_timeout_seconds

    @staticmethod
    def _empty_view(source: str) -> dict[str, Any]:
        return {
            "source": source,
            "version": 0,
            "available": False,
            "updated_at": None,
            "page": {
                "id": "unknown",
                "title": "Waiting for ChatGPT",
                "url": "",
                "status": "loading",
                "generation_epoch": "",
            },
            "messages": [],
            "diagnostics": {},
        }

    def update_view(self, snapshot: dict[str, Any]) -> tuple[bool, int]:
        source = snapshot["source"]
        comparable = {
            "page": snapshot["page"],
            "messages": snapshot["messages"],
            "tab_id": snapshot["tab_id"],
            "document_epoch": snapshot["document_epoch"],
        }
        digest = fingerprint(comparable)
        with self._lock:
            current = self._views[source]
            if digest == self._view_fingerprints[source]:
                return False, current["version"]
            version = current["version"] + 1
            self._views[source] = {
                **copy.deepcopy(snapshot),
                "version": version,
                "available": True,
                "updated_at": _now(),
            }
            self._view_fingerprints[source] = digest
            return True, version

    def get_view(self, source: str) -> dict[str, Any]:
        with self._lock:
            return copy.deepcopy(self._views[source])

    def update_recents(self, recents: list[dict[str, Any]]) -> tuple[bool, int]:
        digest = fingerprint(recents)
        with self._lock:
            if digest == self._recents_fingerprint:
                return False, self._recents_version
            self._recents = copy.deepcopy(recents)
            self._recent_index = {item["recent_id"]: item for item in recents}
            self._recents_version += 1
            self._recents_fingerprint = digest
            self._recents_updated_at = _now()
            return True, self._recents_version

    def get_recents(self) -> dict[str, Any]:
        with self._lock:
            current_id = self._views["current"]["page"]["id"]
            bridge_id = self._views["bridge"]["page"]["id"]
            items = copy.deepcopy(self._recents)
            for item in items:
                item["is_current"] = item["conversation_id"] == current_id
                item["is_bridge"] = item["conversation_id"] == bridge_id
            return {
                "version": self._recents_version,
                "items": items,
                "updated_at": self._recents_updated_at,
                "bridge_available": bool(self._views["bridge"]["available"]),
            }

    def create_command(self, command_type: str, recent_id: str | None = None) -> dict[str, Any]:
        if command_type not in ALLOWED_COMMANDS:
            raise ValidationError("Unsupported command")
        with self._lock:
            target = None
            if command_type == "open_conversation":
                if not recent_id or recent_id not in self._recent_index:
                    raise ValidationError("Unknown or expired recent_id")
                target = copy.deepcopy(self._recent_index[recent_id])
                for old in self._commands.values():
                    if old["type"] == "open_conversation" and old["status"] in {"queued", "claimed"}:
                        old["status"] = "superseded"
                        old["finished_at"] = _now()
            self._command_sequence += 1
            command_id = str(uuid.uuid4())
            command = {
                "command_id": command_id,
                "request_seq": self._command_sequence,
                "type": command_type,
                "status": "queued",
                "created_at": _now(),
                "claimed_at": None,
                "finished_at": None,
                "error": None,
            }
            if target:
                command["target"] = target
            self._commands[command_id] = command
            self._trim_commands()
            return copy.deepcopy(command)

    def _trim_commands(self) -> None:
        while len(self._commands) > 100:
            command_id, command = next(iter(self._commands.items()))
            if command["status"] in {"queued", "claimed"}:
                break
            del self._commands[command_id]

    def claim_next_command(self, client_id: str) -> dict[str, Any] | None:
        now = _now()
        with self._lock:
            for command in self._commands.values():
                if command["status"] == "claimed":
                    claimed_at = command.get("claimed_at") or 0
                    if now - claimed_at > self._claim_timeout:
                        command["status"] = "queued"
                        command["claimed_at"] = None
                if command["status"] == "queued":
                    command["status"] = "claimed"
                    command["claimed_at"] = now
                    command["claimed_by"] = client_id[:200]
                    return copy.deepcopy(command)
        return None

    def finish_command(self, command_id: str, status: str, error: str | None = None) -> dict[str, Any]:
        if status not in {"succeeded", "failed"}:
            raise ValidationError("Invalid command result")
        with self._lock:
            command = self._commands.get(command_id)
            if not command:
                raise ValidationError("Unknown command")
            if command["status"] == "superseded":
                return copy.deepcopy(command)
            command["status"] = status
            command["finished_at"] = _now()
            command["error"] = (error or "")[:1_000] if status == "failed" else None
            return copy.deepcopy(command)

    def get_command(self, command_id: str) -> dict[str, Any] | None:
        with self._lock:
            command = self._commands.get(command_id)
            return copy.deepcopy(command) if command else None
