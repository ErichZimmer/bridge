"""Unit tests for Native Messaging 4-byte framing, browser detection, and host registration."""

from __future__ import annotations

import io
import json
import struct
from pathlib import Path

import pytest

from native_host import install_native_host as installer
from native_host import twin_bridge_host as host


def test_native_messaging_framing_roundtrip() -> None:
    buf = io.BytesIO()
    payload = {"type": "hello", "session_id": "sess-123", "unicode": "橋 · Roshi"}
    host.write_native_message(buf, payload)
    raw = buf.getvalue()
    (msg_len,) = struct.unpack("<I", raw[:4])
    assert msg_len == len(raw) - 4

    buf.seek(0)
    decoded = host.read_native_message(buf)
    assert decoded == payload
    assert host.read_native_message(buf) is None


def test_native_messaging_rejects_oversized_frame() -> None:
    bad = struct.pack("<I", host.MAX_MESSAGE_BYTES + 10)
    with pytest.raises(ValueError, match="exceeds limit"):
        host.read_native_message(io.BytesIO(bad))


def test_classify_browser_across_engines() -> None:
    assert host.classify_browser(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe") == "msedge"
    assert host.classify_browser(r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe") == "brave"
    assert host.classify_browser("/Applications/Firefox.app/Contents/MacOS/firefox") == "firefox"
    assert host.classify_browser("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome") == "chrome"
    assert host.classify_browser("", browser_hint="vivaldi") == "vivaldi"


def test_install_native_host_discovers_unpacked_origins_and_creates_auth(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    twin_home = tmp_path / "twin_home"
    monkeypatch.setenv("TWIN_ROSHI_HOME", str(twin_home))

    fake_udir = tmp_path / "chrome_udir"
    prof = fake_udir / "Default"
    prof.mkdir(parents=True)
    fake_ext_id = "a" * 32
    (prof / "Preferences").write_text(
        json.dumps(
            {
                "extensions": {
                    "settings": {
                        fake_ext_id: {
                            "manifest": {"name": "TWiN's Bridge"},
                            "path": r"C:\example\twin-bridge\extension",
                        }
                    }
                }
            }
        ),
        encoding="utf-8",
    )

    monkeypatch.setattr(installer, "_chromium_user_data_dirs", lambda: {"chrome": fake_udir})
    res = installer.install_native_messaging_host(
        extra_ids := None,
        daemon_port=8790,
        dry_run=True,
    ) if False else installer.install_native_messaging_host(daemon_port=8790, dry_run=True)

    assert f"chrome-extension://{fake_ext_id}/" in res["allowed_origins"]
    auth_file = twin_home / "shared" / "twin_bridge_auth.json"
    assert auth_file.is_file()
    auth_data = json.loads(auth_file.read_text(encoding="utf-8"))
    assert auth_data["token"].startswith("twinb_")
    assert auth_data["port"] == 8790


def test_status_timeout_retry_and_local_pairing_guard(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import inspect
    from unittest import mock
    from native_host import twin_bridge_client as tbc

    sig = inspect.signature(tbc.get_twin_bridge_status)
    assert float(sig.parameters["timeout"].default) >= 3.0

    shared = tmp_path / "shared"
    shared.mkdir(parents=True, exist_ok=True)
    (shared / "twin_bridge_auth.json").write_text(
        json.dumps({"port": 8790, "token": "t", "allowed_extension_ids": ["ext1"]}),
        encoding="utf-8",
    )
    monkeypatch.setenv("TWIN_ROSHI_HOME", str(tmp_path))
    monkeypatch.delenv("ROSHI_ALLOW_CDP_FALLBACK", raising=False)

    seen_timeouts: list[float] = []

    class _FakeResp:
        def __enter__(self) -> "_FakeResp":
            return self

        def __exit__(self, *_: object) -> None:
            return None

        def read(self) -> bytes:
            return json.dumps({"server_manager_online": True, "sessions": []}).encode("utf-8")

    class _FakeOpener:
        def open(self, _req: object, timeout: float = 0.0) -> _FakeResp:
            seen_timeouts.append(float(timeout))
            if len(seen_timeouts) == 1:
                raise TimeoutError("slow /status")
            return _FakeResp()

    with (
        mock.patch.object(tbc, "_loopback_opener", return_value=_FakeOpener()),
        mock.patch.object(tbc.time, "sleep"),
    ):
        st = tbc.get_twin_bridge_status(mcp_id="roshi-google-chat-mcp")
    assert st["server_manager_online"] is True
    assert len(seen_timeouts) == 2

    with mock.patch.object(
        tbc,
        "get_twin_bridge_status",
        return_value={"server_manager_online": False, "extension_installed": False, "sessions": []},
    ):
        with pytest.raises(tbc.TwinBridgeInstalledButUnavailableError):
            tbc.ensure_twin_bridge_session(
                "https://chat.google.com/u/0/",
                mcp_id="roshi-google-chat-mcp",
                raise_if_installed=True,
            )
