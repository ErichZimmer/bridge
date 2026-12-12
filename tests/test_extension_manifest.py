"""Manifest, icon, MV3 CSP, Store packaging, and Zero-PII checks for TWiN's Bridge."""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

from scripts.package_extension import build_extension_zips
from scripts.run_checks import run_all_checks


def test_extension_static_checks_and_csp_pass() -> None:
    errors = run_all_checks()
    assert errors == [], f"Unexpected static check failures: {errors}"


def test_package_extension_builds_clean_cws_and_firefox_archives(tmp_path: Path) -> None:
    result = build_extension_zips(tmp_path)
    cr_zip = Path(str(result["chromium"]["path"]))
    ff_zip = Path(str(result["firefox"]["path"]))
    assert cr_zip.is_file()
    assert ff_zip.is_file()

    with zipfile.ZipFile(cr_zip, "r") as zf:
        names = set(zf.namelist())
        assert "manifest.json" in names
        assert "manifest.firefox.json" not in names
        assert "background/service-worker.js" in names
        assert "popup/popup.html" in names
        assert "options/options.html" in names
        assert "icons/icon-128.png" in names
        for forbidden_prefix in ("CHROMEWEBSTORE.md", "README.md", "native_host/", "tests/", "docs/", "scripts/"):
            assert not any(n.startswith(forbidden_prefix) for n in names)
        cr_manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        assert cr_manifest["manifest_version"] == 3
        assert "key" not in cr_manifest

    with zipfile.ZipFile(ff_zip, "r") as zf:
        ff_names = set(zf.namelist())
        assert "manifest.json" in ff_names
        assert "manifest.firefox.json" not in ff_names
        ff_manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        assert ff_manifest["manifest_version"] == 3
        assert ff_manifest["browser_specific_settings"]["gecko"]["id"] == "twin-bridge@roshi.local"
