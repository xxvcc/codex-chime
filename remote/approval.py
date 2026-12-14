"""Codex PermissionRequest observer. Runs independently of VS Code's Node host."""
import hashlib
import json
import os
from pathlib import Path
import sys
import time
import uuid


def digest(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[:32]


def observe():
    root = Path(__file__).resolve().parent
    if time.time() - (root / "listening").stat().st_mtime > 45:
        return
    limit = 1024 * 1024
    data = sys.stdin.buffer.read(limit + 1)
    if len(data) > limit:
        # One timestamp, no input bytes or identifiers. Never follow an existing link.
        marker = root / (str(uuid.uuid4()) + ".tmp")
        os.umask(0o077)
        marker.touch(exist_ok=False)
        marker.replace(root / "oversized")
        return
    payload = json.loads(data)
    if payload.get("hook_event_name") != "PermissionRequest":
        return
    thread = str(uuid.UUID(payload["session_id"]))
    turn = payload["turn_id"]
    name = payload["tool_name"]
    if not isinstance(turn, str) or not turn or not isinstance(name, str):
        return
    request = {
        "threadId": thread,
        "turnHash": digest(turn),
        "at": int(time.time() * 1000),
        "toolHash": digest(name),
    }
    call = payload.get("tool_use_id")
    if isinstance(call, str) and call:
        request["callHash"] = digest(call)
    folder = root / "approvals"
    if folder.is_symlink() or not folder.is_dir():
        return
    key = str(uuid.uuid4())
    temporary = folder / (key + ".tmp")
    os.umask(0o077)
    with temporary.open("x", encoding="utf-8") as output:
        json.dump(request, output)
    temporary.replace(folder / (key + ".json"))


if __name__ == "__main__":
    try:
        observe()
    except Exception:
        # Observation is best-effort. Never make decisions or print hook input.
        pass
