from __future__ import annotations

import argparse
import json
import os
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import urlopen

from .server import ROOT, RUNTIME_DIR, RUNTIME_FILE, SERVICE_NAME


LOG_DIR = ROOT / "logs"
LOG_FILE = LOG_DIR / "server.log"
PLIST_NAME = "com.local.kindle-chatgpt-bridge.plist"
PLIST_PATH = Path.home() / "Library" / "LaunchAgents" / PLIST_NAME
LEGACY_PLIST_PATH = (
    Path.home()
    / "Library"
    / "LaunchAgents"
    / "com.local.chatgpt-kindle-translator.plist"
)


def read_runtime() -> dict | None:
    try:
        return json.loads(RUNTIME_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def process_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except (OSError, TypeError):
        return False


def health(port: int, timeout: float = 0.5) -> bool:
    try:
        with urlopen(f"http://127.0.0.1:{port}/api/health", timeout=timeout) as response:
            data = json.load(response)
            return data.get("service") == SERVICE_NAME
    except Exception:
        return False


def local_ip() -> str:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("192.0.2.1", 80))
        return sock.getsockname()[0]
    except OSError:
        return "<Mac局域网IP>"
    finally:
        sock.close()


def print_addresses(runtime: dict) -> None:
    port = runtime["port"]
    print(f"Mac:    http://127.0.0.1:{port}")
    print(f"Kindle: http://{local_ip()}:{port}")


def start() -> int:
    runtime = read_runtime()
    if runtime and process_alive(runtime.get("pid", 0)) and health(runtime.get("port", 0)):
        print(f"Already running (PID {runtime['pid']})")
        print_addresses(runtime)
        return 0
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    try:
        RUNTIME_FILE.unlink()
    except FileNotFoundError:
        pass
    log_handle = LOG_FILE.open("a", encoding="utf-8")
    subprocess.Popen(
        [sys.executable, "-m", "app.server", "--config", str(ROOT / "config.json")],
        cwd=ROOT,
        stdin=subprocess.DEVNULL,
        stdout=log_handle,
        stderr=log_handle,
        start_new_session=True,
    )
    deadline = time.time() + 8
    while time.time() < deadline:
        runtime = read_runtime()
        if runtime and process_alive(runtime.get("pid", 0)) and health(runtime.get("port", 0)):
            print(f"Started (PID {runtime['pid']})")
            print_addresses(runtime)
            return 0
        time.sleep(0.15)
    print(f"Failed to start. See {LOG_FILE}", file=sys.stderr)
    return 1


def stop() -> int:
    runtime = read_runtime()
    if not runtime or not process_alive(runtime.get("pid", 0)):
        print("Not running")
        return 0
    pid = int(runtime["pid"])
    os.kill(pid, signal.SIGTERM)
    deadline = time.time() + 6
    while time.time() < deadline and process_alive(pid):
        time.sleep(0.1)
    if process_alive(pid):
        print(f"Server did not stop cleanly (PID {pid})", file=sys.stderr)
        return 1
    print("Stopped")
    return 0


def status() -> int:
    runtime = read_runtime()
    if runtime and process_alive(runtime.get("pid", 0)) and health(runtime.get("port", 0)):
        print(f"Running (PID {runtime['pid']})")
        print_addresses(runtime)
        return 0
    print("Not running")
    return 1


def plist_contents() -> str:
    arguments = [
        sys.executable,
        "-m",
        "app.server",
        "--config",
        str(ROOT / "config.json"),
    ]
    escaped = lambda value: (
        value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    )
    argument_xml = "\n".join(f"      <string>{escaped(arg)}</string>" for arg in arguments)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>com.local.kindle-chatgpt-bridge</string>
    <key>ProgramArguments</key>
    <array>
{argument_xml}
    </array>
    <key>WorkingDirectory</key>
    <string>{escaped(str(ROOT))}</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>{escaped(str(LOG_FILE))}</string>
    <key>StandardErrorPath</key>
    <string>{escaped(str(LOG_FILE))}</string>
    <key>ThrottleInterval</key>
    <integer>10</integer>
  </dict>
</plist>
"""


def install() -> int:
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    PLIST_PATH.parent.mkdir(parents=True, exist_ok=True)
    if LEGACY_PLIST_PATH.exists():
        subprocess.run(
            ["launchctl", "bootout", f"gui/{os.getuid()}", str(LEGACY_PLIST_PATH)],
            check=False,
        )
        LEGACY_PLIST_PATH.unlink()
    PLIST_PATH.write_text(plist_contents(), encoding="utf-8")
    subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}", str(PLIST_PATH)], check=False)
    result = subprocess.run(
        ["launchctl", "bootstrap", f"gui/{os.getuid()}", str(PLIST_PATH)],
        check=False,
    )
    if result.returncode:
        print(f"LaunchAgent written to {PLIST_PATH}, but launchctl bootstrap failed.", file=sys.stderr)
        return result.returncode
    print(f"Installed and started LaunchAgent: {PLIST_PATH}")
    time.sleep(0.5)
    return status()


def uninstall() -> int:
    for path in (PLIST_PATH, LEGACY_PLIST_PATH):
        subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}", str(path)], check=False)
        try:
            path.unlink()
        except FileNotFoundError:
            pass
    print("LaunchAgent removed. Conversation content was never persisted.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices={"start", "stop", "status", "install", "uninstall"})
    args = parser.parse_args()
    return {
        "start": start,
        "stop": stop,
        "status": status,
        "install": install,
        "uninstall": uninstall,
    }[args.action]()


if __name__ == "__main__":
    raise SystemExit(main())
