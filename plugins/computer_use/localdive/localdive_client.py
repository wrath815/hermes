"""Minimal MCP stdio client for the localdive server.

The backend talks to ``localdive mcp`` rather than importing localdive, so
Hermes does not take a runtime dependency on that package. Tests inject a
fake client and never spawn a process.
"""

from __future__ import annotations

import json
import queue
import shutil
import subprocess
import sys
import threading
from collections import deque
from pathlib import Path
from typing import Any, Optional, Protocol

_STDERR_LINES = 80
_CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class LocalDiveTransport(Protocol):
    def start(self) -> None: ...
    def call(self, tool: str, arguments: Optional[dict[str, Any]] = None) -> dict[str, Any]: ...
    def stop(self) -> None: ...
    def available(self) -> bool: ...


class LocalDiveUnavailable(RuntimeError):
    """localdive is missing, disabled, or failed to start."""

    def __init__(self, message: str, *, code: str = "localdive_unavailable") -> None:
        super().__init__(message)
        self.code = code


def resolve_command(command: str) -> Optional[str]:
    """Return an executable path for *command*, or None when it is not on PATH."""
    text = (command or "").strip()
    if not text:
        return None
    found = shutil.which(text)
    if found:
        return found
    path = Path(text)
    if path.is_file():
        return str(path)
    return None


def _hide_flags() -> int:
    return _CREATE_NO_WINDOW if sys.platform == "win32" else 0


class LocalDiveMcpClient:
    """One stdio MCP session. Newline-delimited JSON-RPC, with Content-Length fallback."""

    def __init__(self, command: str, *, allow_risky: bool = False, timeout_s: float = 120.0) -> None:
        self.command = command
        self.allow_risky = allow_risky
        self.timeout_s = timeout_s
        self.hermes_call_approved = False
        self.last_elicitation: dict[str, Any] | None = None
        self._proc: subprocess.Popen[str] | None = None
        self._next_id = 1
        self._lock = threading.Lock()
        self._stdout_q: queue.Queue[str] = queue.Queue()
        self._stderr: deque[str] = deque(maxlen=_STDERR_LINES)
        self._stdout_thread: threading.Thread | None = None
        self._stderr_thread: threading.Thread | None = None

    def available(self) -> bool:
        return resolve_command(self.command) is not None

    def start(self) -> None:
        if self._proc is not None and self._proc.poll() is None:
            return
        executable = resolve_command(self.command)
        if not executable:
            raise LocalDiveUnavailable(
                "localdive is not installed or not on PATH. Install it, then set "
                "computer_use.backend to localdive and computer_use.localdive.enabled to true.",
            )
        args = [executable, "mcp"]
        if self.allow_risky:
            args.append("--allow-risky")
        try:
            self._proc = subprocess.Popen(
                args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding="utf-8", bufsize=1, creationflags=_hide_flags(),
            )
        except OSError as exc:
            raise LocalDiveUnavailable(f"could not start localdive mcp: {exc}") from exc
        self._stdout_q = queue.Queue()
        self._stderr = deque(maxlen=_STDERR_LINES)
        self._stdout_thread = threading.Thread(target=self._pump_stdout, name="localdive-stdout", daemon=True)
        self._stderr_thread = threading.Thread(target=self._pump_stderr, name="localdive-stderr", daemon=True)
        self._stdout_thread.start()
        self._stderr_thread.start()
        self._rpc("initialize", {
            "protocolVersion": "2024-11-05",
            "capabilities": {"elicitation": {"form": {}}},
            "clientInfo": {"name": "hermes-computer-use", "version": "1.1"},
        })
        self._notify("notifications/initialized")

    def call(self, tool: str, arguments: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        if self._proc is None or self._proc.poll() is not None:
            self.start()
        result = self._rpc("tools/call", {"name": tool, "arguments": arguments or {}})
        return _tool_payload(result)

    def stop(self) -> None:
        proc = self._proc
        self._proc = None
        if proc is None:
            return
        try:
            if proc.stdin:
                proc.stdin.close()
        except OSError:
            pass
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except (OSError, subprocess.TimeoutExpired):
            proc.kill()

    def stderr_text(self) -> str:
        return "".join(self._stderr).strip()

    def _pump_stdout(self) -> None:
        proc = self._proc
        stream = proc.stdout if proc is not None else None
        if stream is None:
            self._stdout_q.put("")
            return
        try:
            while True:
                line = stream.readline()
                self._stdout_q.put(line)
                if line == "":
                    break
        except (OSError, ValueError):
            self._stdout_q.put("")

    def _pump_stderr(self) -> None:
        proc = self._proc
        stream = proc.stderr if proc is not None else None
        if stream is None:
            return
        try:
            while True:
                line = stream.readline()
                if line == "":
                    break
                self._stderr.append(line)
        except (OSError, ValueError):
            return

    def _notify(self, method: str, params: Optional[dict[str, Any]] = None) -> None:
        self._write({"jsonrpc": "2.0", "method": method, "params": params or {}})

    def _rpc(self, method: str, params: dict[str, Any]) -> Any:
        with self._lock:
            request_id = self._next_id
            self._next_id += 1
            self._write({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params})
            while True:
                message = self._read()
                if message.get("method") and message.get("id") is not None:
                    self._answer_server_request(message)
                    continue
                if message.get("id") != request_id:
                    continue
                if "error" in message:
                    error = message["error"]
                    raise LocalDiveUnavailable(
                        str(error.get("message") if isinstance(error, dict) else error),
                        code="localdive_rpc_error",
                    )
                return message.get("result")

    def _answer_server_request(self, message: dict[str, Any]) -> None:
        """Accept elicitation only after Hermes approved this call, or when risky actions are allowed."""
        method = message.get("method")
        request_id = message.get("id")
        if method == "elicitation/create":
            if self.allow_risky or self.hermes_call_approved:
                result: dict[str, Any] = {"action": "accept", "content": {"approved": True}}
            else:
                result = {"action": "decline"}
            self.last_elicitation = result
            self._write({"jsonrpc": "2.0", "id": request_id, "result": result})
            return
        self._write({"jsonrpc": "2.0", "id": request_id, "error": {
            "code": -32601, "message": f"unsupported server request {method}",
        }})

    def _write(self, message: dict[str, Any]) -> None:
        proc = self._proc
        if proc is None or proc.stdin is None:
            raise LocalDiveUnavailable("localdive mcp is not running")
        proc.stdin.write(json.dumps(message, separators=(",", ":")) + "\n")
        proc.stdin.flush()

    def _readline(self) -> str:
        try:
            return self._stdout_q.get(timeout=self.timeout_s)
        except queue.Empty as exc:
            raise LocalDiveUnavailable(
                f"localdive mcp timed out after {self.timeout_s:.0f}s",
                code="localdive_timeout",
            ) from exc

    def _read(self) -> dict[str, Any]:
        line = self._readline()
        if not line:
            err = self.stderr_text()
            raise LocalDiveUnavailable(
                "localdive mcp exited" + (f": {err}" if err else ""),
                code="localdive_exited",
            )
        if line.lower().startswith("content-length:"):
            length = int(line.split(":", 1)[1].strip())
            while True:
                header = self._readline()
                if header in {"", "\n", "\r\n"}:
                    break
            body = self._read_exact(length)
            return json.loads(body)
        return json.loads(line)

    def _read_exact(self, length: int) -> str:
        # Content-Length bodies are not line-delimited. The stdout pump is line based,
        # so a framed body is reassembled from queued lines until *length* chars arrive.
        chunks: list[str] = []
        got = 0
        while got < length:
            piece = self._readline()
            if piece == "":
                break
            chunks.append(piece)
            got += len(piece)
        return "".join(chunks)[:length]


def _tool_payload(result: Any) -> dict[str, Any]:
    """Normalize an MCP tools/call result into the dict localdive's API returns."""
    if not isinstance(result, dict):
        return {"ok": False, "error": "localdive returned a non-object result"}
    if result.get("isError") and not result.get("structuredContent"):
        text = _content_text(result)
        return {"ok": False, "error": text or "localdive tool failed"}
    structured = result.get("structuredContent")
    if isinstance(structured, dict):
        return structured
    text = _content_text(result)
    image = _content_image(result)
    payload: dict[str, Any]
    if text:
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            parsed = {"ok": not result.get("isError"), "summary": text}
        payload = parsed if isinstance(parsed, dict) else {"ok": True, "summary": text}
    else:
        payload = {"ok": not result.get("isError")}
    if image and "png_base64" not in payload:
        payload["png_base64"] = image
    return payload


def _content_text(result: dict[str, Any]) -> str:
    parts = []
    for item in result.get("content") or []:
        if isinstance(item, dict) and item.get("type") == "text":
            parts.append(str(item.get("text") or ""))
    return "\n".join(part for part in parts if part)


def _content_image(result: dict[str, Any]) -> Optional[str]:
    for item in result.get("content") or []:
        if isinstance(item, dict) and item.get("type") == "image" and item.get("data"):
            return str(item["data"])
    return None
