"""Mocked localdive computer-use backend: no GUI, Ollama, or GPU."""

from __future__ import annotations

import json
import sys
import time
from typing import Any

import pytest

from plugins.computer_use.localdive.localdive_backend import LocalDiveBackend
from plugins.computer_use.localdive.localdive_client import LocalDiveMcpClient, LocalDiveUnavailable
from plugins.computer_use.localdive.localdive_config import (
    LocalDiveSettings, VramGuardSettings, load_localdive_settings,
)
from plugins.computer_use.localdive.ollama_unload import unload_ollama_models
from plugins.computer_use.localdive.vram_guard import VramGuardError, check_vram_guard
from tools.computer_use.backend import ActionResult, ComputerUseBackend


class FakeClient:
    def __init__(self, *, present: bool = True) -> None:
        self.present = present
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.started = False

    def available(self) -> bool:
        return self.present

    def start(self) -> None:
        if not self.present:
            raise LocalDiveUnavailable("localdive is not installed or not on PATH.")
        self.started = True

    def stop(self) -> None:
        self.started = False

    def call(self, tool: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
        self.calls.append((tool, dict(arguments or {})))
        if not self.present:
            raise LocalDiveUnavailable("localdive is not installed or not on PATH.")
        if tool == "screenshot":
            return {"ok": True, "png_base64": "aaa", "width": 100, "height": 50}
        if tool == "controls":
            return {"ok": True, "app": "Editor", "window": "Notes", "controls": [
                {"id": "1", "role": "button", "name": "Save", "box": [10, 10, 40, 16]},
            ]}
        if tool == "locate":
            return {"ok": True, "x": 20, "y": 18, "found": True, "note": "Save"}
        if tool == "status":
            return {"ok": True, "version": "0.0-test", "profile": None}
        if tool == "point":
            return {"ok": False, "error": "The overlay is not running", "code": "error"}
        return {"ok": True, "summary": tool}


def _settings(**overrides: Any) -> LocalDiveSettings:
    base = dict(enabled=True, mode="main_model", confirm_actions=True, unload_after_use=True,
                command="localdive", vram_guard=VramGuardSettings(enabled=False))
    base.update(overrides)
    return LocalDiveSettings(**base)


def _backend(client: FakeClient | None = None, **overrides: Any) -> LocalDiveBackend:
    unloaded: list[tuple[str, dict]] = []

    def post(url: str, payload: dict, timeout_s: float) -> None:
        unloaded.append((url, payload))

    backend = LocalDiveBackend(settings=_settings(**overrides), client=client or FakeClient(), unload_post=post)
    backend._unloaded = unloaded  # type: ignore[attr-defined]
    return backend


def test_defaults_are_opt_in_and_main_model():
    settings = load_localdive_settings({"computer_use": {}})
    assert settings.enabled is False
    assert settings.mode == "main_model"
    assert settings.confirm_actions is True
    assert settings.unload_after_use is True
    from hermes_cli.config_defaults import DEFAULT_CONFIG
    block = DEFAULT_CONFIG["computer_use"]["localdive"]
    assert block["enabled"] is False
    assert block["brain_model"] == ""
    assert block["decider_model"] == ""
    assert block["vram_guard"]["timeout_s"] == 2.0


def test_null_localdive_section_does_not_crash_settings():
    settings = load_localdive_settings({"computer_use": {"localdive": None, "vram_guard": None}})
    assert settings.enabled is False
    nested = load_localdive_settings({"computer_use": {"localdive": {"vram_guard": None}}})
    assert nested.vram_guard.min_free_mib == 1024


def test_bundled_provider_registers_without_a_second_toolset():
    from plugins.computer_use import discover_computer_use_providers, load_computer_use_provider
    names = [name for name, _ in discover_computer_use_providers()]
    assert "cua" in names and "localdive" in names
    provider = load_computer_use_provider("localdive")
    assert provider is not None and provider.name == "localdive"
    from tools.toolsets import TOOLSETS
    assert "localdive" not in TOOLSETS
    assert TOOLSETS["computer_use"]["tools"] == ["computer_use"]


def test_missing_localdive_capture_and_list_apps_raise_the_real_error():
    backend = _backend(FakeClient(present=False))
    with pytest.raises(LocalDiveUnavailable) as capture_error:
        backend.capture("som")
    assert "not installed" in str(capture_error.value) or "PATH" in str(capture_error.value)
    with pytest.raises(LocalDiveUnavailable):
        backend.list_apps()


def test_main_model_mode_refuses_run_task_and_scroll_accepts_target():
    client = FakeClient()
    backend = _backend(client)
    backend.start()
    capture = backend.capture("som")
    assert capture.elements[0].label == "Save"
    clicked = backend.click(element=1)
    assert clicked.ok is True
    scrolled = backend.scroll(direction="down", target="Save")
    assert scrolled.ok is True
    assert ("scroll", {"direction": "down", "amount": 3, "target": "Save"}) in client.calls
    refused = backend.run_task("send the invoice")
    assert refused.ok is False and refused.code == "delegate_disabled"


def test_delegate_mode_runs_task_and_unloads_afterwards():
    client = FakeClient()
    backend = _backend(client, mode="delegate", brain_model="local-brain", eyes_model="eyes")
    result = backend.run_task("open the editor")
    assert result.ok is True
    models = [payload["model"] for _, payload in backend._unloaded]  # type: ignore[attr-defined]
    assert "eyes" in models and "local-brain" in models
    assert all(payload["keep_alive"] == 0 for _, payload in backend._unloaded)  # type: ignore[attr-defined]


def test_schema_stays_identical_for_localdive(monkeypatch):
    from tools.computer_use import schema
    monkeypatch.setattr(schema, "configured_backend_name", lambda: "cua")
    cua = schema.program_schema()
    monkeypatch.setattr(schema, "configured_backend_name", lambda: "localdive")
    local = schema.program_schema()
    assert "locate" not in local["parameters"]["properties"]["action"]["enum"]
    assert "run_task" not in local["parameters"]["properties"]["action"]["enum"]
    assert local["parameters"]["properties"]["action"]["enum"] == [
        a for a in cua["parameters"]["properties"]["action"]["enum"] if a not in {"program", "run_steps"}
    ] or "run_steps" not in local["parameters"]["properties"]["action"]["enum"]


def test_third_party_backend_with_locate_keeps_base_click_signature(monkeypatch):
    from tests.computer_use_fakes import NoopBackend, reset_backend
    from tools.computer_use import tool

    class ThirdParty(NoopBackend):
        def locate(self, target: str) -> ActionResult:
            return ActionResult(ok=True, action="locate", message=target)

    reset_backend()
    backend = ThirdParty()
    monkeypatch.setattr(tool, "_new_backend", lambda permission_mode: backend)
    monkeypatch.setattr(tool, "_cua_permission_mode", lambda session_id: "standard")
    monkeypatch.setattr(tool, "_request_approval", lambda action, args: None)
    out = tool.handle_computer_use({"action": "click", "element": 1, "target": "Save"}, session_id="third-party")
    reset_backend()
    payload = json.loads(out) if isinstance(out, str) else out
    assert payload.get("ok") is True
    assert backend.calls[-1][0] == "click"


def test_vram_guard_blocks_low_free_memory_and_busy_endpoint():
    settings = VramGuardSettings(enabled=True, min_free_mib=1024)
    with pytest.raises(VramGuardError) as low:
        check_vram_guard(settings, probe=lambda: 256)
    assert low.value.code == "vram_guard_low_memory"
    busy = VramGuardSettings(
        enabled=True, min_free_mib=0, busy_endpoint="http://127.0.0.1:8188/queue",
        busy_json_path="queue_running", busy_check="nonempty",
    )
    with pytest.raises(VramGuardError) as blocked:
        check_vram_guard(busy, probe=lambda: 8192, fetch=lambda url, timeout: {"queue_running": [{"id": 1}]})
    assert blocked.value.code == "vram_guard_busy"


def test_elicitation_declines_until_hermes_approves_the_call():
    client = LocalDiveMcpClient("localdive", allow_risky=False)
    written: list[dict] = []
    client._write = written.append  # type: ignore[method-assign]
    client.hermes_call_approved = False
    client._answer_server_request({"method": "elicitation/create", "id": 7})
    assert written[-1]["result"] == {"action": "decline"}
    client.hermes_call_approved = True
    client._answer_server_request({"method": "elicitation/create", "id": 8})
    assert written[-1]["result"]["action"] == "accept"
    risky = LocalDiveMcpClient("localdive", allow_risky=True)
    risky_written: list[dict] = []
    risky._write = risky_written.append  # type: ignore[method-assign]
    risky._answer_server_request({"method": "elicitation/create", "id": 9})
    assert risky_written[-1]["result"]["action"] == "accept"


def test_mcp_read_times_out_and_stderr_is_drained():
    client = LocalDiveMcpClient(sys.executable, timeout_s=0.4)
    # Reuse the client pumps against a child that floods stderr and never answers stdout.
    import subprocess
    client._proc = subprocess.Popen(
        [sys.executable, "-c", "import sys,time; sys.stderr.write('noise\\n'*200); sys.stderr.flush(); time.sleep(5)"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding="utf-8", bufsize=1,
    )
    client._stdout_thread = __import__("threading").Thread(target=client._pump_stdout, daemon=True)
    client._stderr_thread = __import__("threading").Thread(target=client._pump_stderr, daemon=True)
    client._stdout_thread.start()
    client._stderr_thread.start()
    started = time.monotonic()
    with pytest.raises(LocalDiveUnavailable) as caught:
        client._read()
    assert caught.value.code == "localdive_timeout"
    assert time.monotonic() - started < 3
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline and "noise" not in client.stderr_text():
        time.sleep(0.05)
    assert "noise" in client.stderr_text()
    client.stop()


def test_selecting_localdive_tolerates_null_config_section():
    from hermes_cli.tools_config_providers import apply_provider_selection
    config = {"computer_use": {"localdive": None}}
    apply_provider_selection("computer_use", "localdive", config)
    assert config["computer_use"]["backend"] == "localdive"
    assert config["computer_use"]["localdive"]["enabled"] is True


def test_unload_posts_keep_alive_zero():
    seen: list[tuple[str, dict]] = []
    unload_ollama_models(
        "http://127.0.0.1:11434", ["eyes"],
        post=lambda url, payload, timeout: seen.append((url, payload)),
    )
    assert seen[0][1]["keep_alive"] == 0
