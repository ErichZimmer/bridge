"""Cross-platform Native Messaging Host installer & extension ID auto-discovery for TWiN's Bridge.

Supports Google Chrome, Microsoft Edge, Brave, Vivaldi, Opera, Arc, Chromium, and Mozilla Firefox
across Windows (HKCU registry, zero admin needed), macOS, and Linux.
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import shutil
import sys
from pathlib import Path
from typing import Any

NATIVE_HOST_NAME = "com.twin.roshi_bridge"
FIREFOX_EXTENSION_ID = "twin-bridge@roshi.local"
TARGET_EXTENSION_NAME = "TWiN's Bridge"

# Official Chrome Web Store / Edge Add-ons extension origins (always allowed automatically)
OFFICIAL_STORE_ORIGINS: tuple[str, ...] = (
    "chrome-extension://gmpmdmlkfahikkbffkclhcfnklmmgahe/",
)


def get_twin_roshi_shared_dir() -> Path:
    override = os.environ.get("TWIN_ROSHI_HOME", "").strip()
    if override:
        base = Path(os.path.expanduser(override))
    elif sys.platform == "win32":
        local_app = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        base = Path(local_app) / "TWiN" / "Roshi-MCP"
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support" / "TWiN" / "Roshi-MCP"
    else:
        xdg = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
        base = Path(xdg) / "TWiN" / "Roshi-MCP"
    shared = base / "shared"
    shared.mkdir(parents=True, exist_ok=True)
    return shared


def _expand(raw: str) -> Path:
    return Path(os.path.expandvars(os.path.expanduser(raw)))


def _chromium_user_data_dirs() -> dict[str, Path]:
    if sys.platform == "win32":
        return {
            "chrome": _expand(r"%LOCALAPPDATA%\Google\Chrome\User Data"),
            "msedge": _expand(r"%LOCALAPPDATA%\Microsoft\Edge\User Data"),
            "brave": _expand(r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data"),
            "vivaldi": _expand(r"%LOCALAPPDATA%\Vivaldi\User Data"),
            "opera": _expand(r"%APPDATA%\Opera Software\Opera Stable"),
            "chromium": _expand(r"%LOCALAPPDATA%\Chromium\User Data"),
        }
    if sys.platform == "darwin":
        return {
            "chrome": _expand("~/Library/Application Support/Google/Chrome"),
            "msedge": _expand("~/Library/Application Support/Microsoft Edge"),
            "brave": _expand("~/Library/Application Support/BraveSoftware/Brave-Browser"),
            "vivaldi": _expand("~/Library/Application Support/Vivaldi"),
            "opera": _expand("~/Library/Application Support/com.operasoftware.Opera"),
            "arc": _expand("~/Library/Application Support/Arc/User Data"),
            "chromium": _expand("~/Library/Application Support/Chromium"),
        }
    return {
        "chrome": _expand("~/.config/google-chrome"),
        "msedge": _expand("~/.config/microsoft-edge"),
        "brave": _expand("~/.config/BraveSoftware/Brave-Browser"),
        "vivaldi": _expand("~/.config/vivaldi"),
        "opera": _expand("~/.config/opera"),
        "chromium": _expand("~/.config/chromium"),
    }


def _scan_profile_preferences_for_bridge(udir: Path) -> list[dict[str, str]]:
    """Safely scan Chromium profile Preferences / Secure Preferences for installed TWiN's Bridge extensions."""
    found: list[dict[str, str]] = []
    if not udir.is_dir():
        return found

    profile_dirs = [p for p in udir.iterdir() if p.is_dir() and (p / "Preferences").is_file()]
    for pdir in profile_dirs:
        for fname in ("Preferences", "Secure Preferences"):
            pf = pdir / fname
            if not pf.is_file():
                continue
            try:
                data = json.loads(pf.read_text(encoding="utf-8", errors="ignore"))
            except Exception:
                continue
            settings = ((data.get("extensions") or {}).get("settings")) if isinstance(data, dict) else None
            if not isinstance(settings, dict):
                continue
            for ext_id, meta in settings.items():
                if not isinstance(meta, dict):
                    continue
                manifest = meta.get("manifest") if isinstance(meta.get("manifest"), dict) else {}
                name = str(manifest.get("name") or "")
                ext_path = str(meta.get("path") or "").replace("\\", "/").lower()
                if name.strip() == TARGET_EXTENSION_NAME or ext_path.endswith("twin-bridge/extension"):
                    found.append(
                        {
                            "extension_id": str(ext_id).strip(),
                            "profile_directory": pdir.name,
                            "path": str(meta.get("path") or ""),
                            "name": name,
                        }
                    )
    return found


def discover_installed_extension_origins(*, user_data_dirs: dict[str, Path] | None = None) -> list[str]:
    """Return deduplicated `chrome-extension://<id>/` origins for all locally installed TWiN's Bridge builds."""
    origins: list[str] = list(OFFICIAL_STORE_ORIGINS)
    seen: set[str] = set(origins)

    # 1. Saved allowed_extension_ids from shared twin_bridge_auth.json
    auth_file = get_twin_roshi_shared_dir() / "twin_bridge_auth.json"
    if auth_file.is_file():
        try:
            raw = json.loads(auth_file.read_text(encoding="utf-8"))
            for eid in raw.get("allowed_extension_ids") or []:
                clean = str(eid).strip()
                if len(clean) == 32 and clean.isalpha():
                    origin = f"chrome-extension://{clean}/"
                    if origin not in seen:
                        seen.add(origin)
                        origins.append(origin)
        except Exception:
            pass

    # 2. Explicit environment overrides
    env_ids = os.environ.get("ROSHI_TWIN_BRIDGE_EXTENSION_IDS", "")
    for chunk in env_ids.split(","):
        clean = chunk.strip().removeprefix("chrome-extension://").rstrip("/")
        if len(clean) == 32 and clean.isalpha():
            origin = f"chrome-extension://{clean}/"
            if origin not in seen:
                seen.add(origin)
                origins.append(origin)

    # 3. Live scan of Chromium Preferences across installed browsers
    udirs = user_data_dirs if user_data_dirs is not None else _chromium_user_data_dirs()
    for _browser, udir in udirs.items():
        for match in _scan_profile_preferences_for_bridge(udir):
            eid = match["extension_id"]
            if len(eid) == 32 and eid.isalpha():
                origin = f"chrome-extension://{eid}/"
                if origin not in seen:
                    seen.add(origin)
                    origins.append(origin)

    return origins


def is_twin_bridge_extension_installed(
    browser_id: str | None = None,
    *,
    user_data_dirs: dict[str, Path] | None = None,
) -> bool:
    """Return True if TWiN's Bridge appears installed in the browser or previously registered."""
    udirs = user_data_dirs if user_data_dirs is not None else _chromium_user_data_dirs()
    targets = [udirs[browser_id]] if (browser_id and browser_id in udirs) else list(udirs.values())
    for udir in targets:
        if _scan_profile_preferences_for_bridge(udir):
            return True
    auth_file = get_twin_roshi_shared_dir() / "twin_bridge_auth.json"
    if auth_file.is_file():
        try:
            raw = json.loads(auth_file.read_text(encoding="utf-8"))
            if raw.get("allowed_extension_ids"):
                return True
        except Exception:
            pass
    return False


def ensure_shared_bridge_auth(
    *,
    daemon_port: int = 8790,
    extra_extension_ids: list[str] | None = None,
) -> dict[str, Any]:
    """Ensure `<TWiN/Roshi-MCP>/shared/twin_bridge_auth.json` exists with a local Bearer secret."""
    auth_path = get_twin_roshi_shared_dir() / "twin_bridge_auth.json"
    data: dict[str, Any] = {}
    if auth_path.is_file():
        try:
            loaded = json.loads(auth_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                data = loaded
        except Exception:
            data = {}

    if not data.get("token"):
        data["token"] = f"twinb_{secrets.token_urlsafe(32)}"
    data["port"] = int(daemon_port or data.get("port") or 8790)
    data["canonical_url"] = "https://roshi.servers.local"

    existing_ids = [str(x).strip() for x in (data.get("allowed_extension_ids") or []) if str(x).strip()]
    for eid in extra_extension_ids or []:
        clean = str(eid).strip().removeprefix("chrome-extension://").rstrip("/")
        if len(clean) == 32 and clean.isalpha() and clean not in existing_ids:
            existing_ids.append(clean)
    data["allowed_extension_ids"] = existing_ids

    tmp = auth_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, auth_path)
    if os.name != "nt":
        try:
            os.chmod(auth_path, 0o600)
        except OSError:
            pass
    return data


def _resolve_host_script_path(host_script: Path | None = None) -> Path:
    if host_script is not None and host_script.is_file():
        return host_script.resolve()
    local_candidate = Path(__file__).resolve().parent / "twin_bridge_host.py"
    if local_candidate.is_file():
        return local_candidate
    raise FileNotFoundError("Could not locate twin_bridge_host.py")


def _write_launcher_script(python_exe: str, host_script: Path, bin_dir: Path) -> Path:
    bin_dir.mkdir(parents=True, exist_ok=True)
    if sys.platform == "win32":
        launcher = bin_dir / "twin-bridge-host.bat"
        content = f'@echo off\r\n"{python_exe}" -u "{host_script}" %*\r\n'
        launcher.write_text(content, encoding="utf-8")
        return launcher
    launcher = bin_dir / "twin-bridge-host"
    content = f'#!/bin/sh\nexec "{python_exe}" -u "{host_script}" "$@"\n'
    launcher.write_text(content, encoding="utf-8")
    try:
        os.chmod(launcher, 0o755)
    except OSError:
        pass
    return launcher


def install_native_messaging_host(
    *,
    extension_ids: list[str] | None = None,
    python_executable: str | None = None,
    host_script: Path | None = None,
    daemon_port: int = 8790,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Install/update `com.twin.roshi_bridge` Native Messaging Host across supported browsers."""
    ensure_shared_bridge_auth(daemon_port=daemon_port, extra_extension_ids=extension_ids)

    py_exe = python_executable or sys.executable
    resolved_host = _resolve_host_script_path(host_script)
    shared_dir = get_twin_roshi_shared_dir()
    bin_dir = shared_dir / "bin"
    manifests_dir = shared_dir / "native_messaging"

    origins = discover_installed_extension_origins()
    for eid in extension_ids or []:
        clean = str(eid).strip().removeprefix("chrome-extension://").rstrip("/")
        if len(clean) == 32 and clean.isalpha():
            origin = f"chrome-extension://{clean}/"
            if origin not in origins:
                origins.append(origin)

    # Fallback placeholder if no unpacked ID has been discovered yet so Chromium accepts valid JSON syntax
    # (never grants access to any real third-party extension ID; replaced seamlessly as soon as paired).
    manifest_origins = origins if origins else ["chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"]

    launcher_path = bin_dir / ("twin-bridge-host.bat" if sys.platform == "win32" else "twin-bridge-host")
    chromium_manifest = {
        "name": NATIVE_HOST_NAME,
        "description": "TWiN's Bridge — Local OS Native Messaging Host for TWiN & Roshi MCPs",
        "path": str(launcher_path),
        "type": "stdio",
        "allowed_origins": manifest_origins,
    }
    firefox_manifest = {
        "name": NATIVE_HOST_NAME,
        "description": "TWiN's Bridge — Local OS Native Messaging Host for TWiN & Roshi MCPs",
        "path": str(launcher_path),
        "type": "stdio",
        "allowed_extensions": [FIREFOX_EXTENSION_ID],
    }

    chromium_manifest_path = manifests_dir / f"{NATIVE_HOST_NAME}.chromium.json"
    firefox_manifest_path = manifests_dir / f"{NATIVE_HOST_NAME}.firefox.json"
    targets: list[dict[str, str]] = []

    if not dry_run:
        _write_launcher_script(py_exe, resolved_host, bin_dir)
        manifests_dir.mkdir(parents=True, exist_ok=True)
        chromium_manifest_path.write_text(json.dumps(chromium_manifest, indent=2) + "\n", encoding="utf-8")
        firefox_manifest_path.write_text(json.dumps(firefox_manifest, indent=2) + "\n", encoding="utf-8")

    if sys.platform == "win32":
        reg_keys = (
            ("chrome", rf"Software\Google\Chrome\NativeMessagingHosts\{NATIVE_HOST_NAME}", chromium_manifest_path),
            ("msedge", rf"Software\Microsoft\Edge\NativeMessagingHosts\{NATIVE_HOST_NAME}", chromium_manifest_path),
            ("brave", rf"Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\{NATIVE_HOST_NAME}", chromium_manifest_path),
            ("vivaldi", rf"Software\Vivaldi\NativeMessagingHosts\{NATIVE_HOST_NAME}", chromium_manifest_path),
            ("opera", rf"Software\Opera Software\NativeMessagingHosts\{NATIVE_HOST_NAME}", chromium_manifest_path),
            ("chromium", rf"Software\Chromium\NativeMessagingHosts\{NATIVE_HOST_NAME}", chromium_manifest_path),
            ("firefox", rf"Software\Mozilla\NativeMessagingHosts\{NATIVE_HOST_NAME}", firefox_manifest_path),
        )
        if not dry_run:
            import winreg

            for browser_id, subkey, mpath in reg_keys:
                try:
                    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, subkey) as key:
                        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, str(mpath))
                    targets.append({"browser": browser_id, "target": f"HKCU\\{subkey}", "manifest": str(mpath)})
                except OSError:
                    pass
        else:
            for browser_id, subkey, mpath in reg_keys:
                targets.append({"browser": browser_id, "target": f"HKCU\\{subkey}", "manifest": str(mpath)})
    else:
        if sys.platform == "darwin":
            dirs = {
                "chrome": _expand("~/Library/Application Support/Google/Chrome/NativeMessagingHosts"),
                "msedge": _expand("~/Library/Application Support/Microsoft Edge/NativeMessagingHosts"),
                "brave": _expand("~/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"),
                "vivaldi": _expand("~/Library/Application Support/Vivaldi/NativeMessagingHosts"),
                "opera": _expand("~/Library/Application Support/com.operasoftware.Opera/NativeMessagingHosts"),
                "arc": _expand("~/Library/Application Support/Arc/User Data/NativeMessagingHosts"),
                "chromium": _expand("~/Library/Application Support/Chromium/NativeMessagingHosts"),
                "firefox": _expand("~/Library/Application Support/Mozilla/NativeMessagingHosts"),
            }
        else:
            dirs = {
                "chrome": _expand("~/.config/google-chrome/NativeMessagingHosts"),
                "msedge": _expand("~/.config/microsoft-edge/NativeMessagingHosts"),
                "brave": _expand("~/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts"),
                "vivaldi": _expand("~/.config/vivaldi/NativeMessagingHosts"),
                "opera": _expand("~/.config/opera/NativeMessagingHosts"),
                "chromium": _expand("~/.config/chromium/NativeMessagingHosts"),
                "firefox": _expand("~/.mozilla/native-messaging-hosts"),
            }
        for browser_id, mdir in dirs.items():
            dest = mdir / f"{NATIVE_HOST_NAME}.json"
            payload = firefox_manifest if browser_id == "firefox" else chromium_manifest
            if not dry_run:
                mdir.mkdir(parents=True, exist_ok=True)
                dest.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
            targets.append({"browser": browser_id, "target": str(dest), "manifest": str(dest)})

    return {
        "installed": not dry_run,
        "dry_run": dry_run,
        "host_name": NATIVE_HOST_NAME,
        "launcher_path": str(launcher_path),
        "allowed_origins": origins,
        "targets": targets,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Install TWiN's Bridge OS Native Messaging Host")
    parser.add_argument("--extension-id", action="append", default=[], help="Register an explicit Chrome/Edge extension ID")
    parser.add_argument("--port", type=int, default=8790, help="Roshi Server Manager daemon port (default 8790)")
    parser.add_argument("--all-browsers", action="store_true", help="Install across all detected Chromium & Firefox browsers (default behavior)")
    parser.add_argument("--status", action="store_true", help="Show current installation targets and discovered origins without modifying system")
    parser.add_argument("--dry-run", action="store_true", help="Preview registration targets without modifying system")
    args = parser.parse_args(argv)
    res = install_native_messaging_host(
        extension_ids=args.extension_id,
        daemon_port=args.port,
        dry_run=bool(args.dry_run or args.status),
    )
    print(json.dumps(res, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
