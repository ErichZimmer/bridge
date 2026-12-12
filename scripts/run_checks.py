"""Static validation, Chrome Web Store readiness, CSP, and zero-PII checks for TWiN's Bridge."""

from __future__ import annotations

import json
import py_compile
import re
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT / "extension"
DOCS_DIR = ROOT / "docs"

EXPECTED_ICONS = {
    "icons/icon-16.png": (16, 16),
    "icons/icon-32.png": (32, 32),
    "icons/icon-48.png": (48, 48),
    "icons/icon-128.png": (128, 128),
    "assets/logo.png": (512, 512),
}

PII_AND_SECRET_PATTERNS = [
    (re.compile(r"ghp_[A-Za-z0-9]{20,}"), "GitHub personal access token"),
    (re.compile(r"AIza[0-9A-Za-z_-]{20,}"), "Google API key"),
    (re.compile(r"SAPISID\s*="), "Google SAPISID cookie literal"),
    (re.compile(r"__Secure-[13]PAPISID\s*="), "Google Secure SAPISID literal"),
    (re.compile(r"[A-Za-z]:\\Users\\(?!<|<user>|codex\\\.gemini)"), "Hardcoded Windows user path"),
    (re.compile(r"\b2[456]FL\d{5,}\b"), "Real court case number pattern"),
]


def _read_png_dimensions(path: Path) -> tuple[int, int]:
    data = path.read_bytes()
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"{path} is not a valid PNG file")
    width, height = struct.unpack(">II", data[16:24])
    return int(width), int(height)


def check_manifests() -> list[str]:
    errors: list[str] = []
    cr_path = EXT_DIR / "manifest.json"
    ff_path = EXT_DIR / "manifest.firefox.json"
    cr = json.loads(cr_path.read_text(encoding="utf-8"))
    ff = json.loads(ff_path.read_text(encoding="utf-8"))

    for label, mf in (("manifest.json", cr), ("manifest.firefox.json", ff)):
        if mf.get("manifest_version") != 3:
            errors.append(f"{label}: manifest_version must be 3")
        if "key" in mf:
            errors.append(f"{label}: remove 'key' field before store submission")
        host_perms = mf.get("host_permissions") or []
        if "*://*/*" not in host_perms:
            errors.append(f"{label}: expected '*://*/*' in host_permissions for universal bridge scope")

    dp_src = (EXT_DIR / "shared" / "domain-policy.js").read_text(encoding="utf-8")
    sw_src = (EXT_DIR / "background" / "service-worker.js").read_text(encoding="utf-8")
    if "isDomainBlocked" not in dp_src or "isUrlBlocked" not in dp_src:
        errors.append("domain-policy.js: missing Domain Blocklist helpers")
    if "assertUrlAllowed" not in sw_src or "DOMAIN_BLOCKED" not in sw_src:
        errors.append("service-worker.js: missing Domain Blocklist enforcement")

    if cr.get("version") != ff.get("version"):
        errors.append(f"Version mismatch between Chromium ({cr.get('version')}) and Firefox ({ff.get('version')})")

    for rel, expected_size in EXPECTED_ICONS.items():
        icon_path = EXT_DIR / rel
        if not icon_path.is_file():
            errors.append(f"Missing icon file: {icon_path}")
            continue
        actual_size = _read_png_dimensions(icon_path)
        if actual_size != expected_size:
            errors.append(f"{rel}: expected PNG dimensions {expected_size}, got {actual_size}")

    docs_logo = DOCS_DIR / "assets" / "logo.png"
    if not docs_logo.is_file():
        errors.append("Missing docs/assets/logo.png for GitHub Pages header fidelity")

    return errors


def check_csp_and_html() -> list[str]:
    errors: list[str] = []
    inline_script_re = re.compile(r"<script\b(?![^>]*\bsrc=)[^>]*>", re.IGNORECASE)
    json_ld_re = re.compile(r"<script\b[^>]*\btype\s*=\s*['\"]application/ld\+json['\"][^>]*>", re.IGNORECASE)
    inline_handler_re = re.compile(r"\son(?:click|change|input|load|submit|mouseover|keydown)\s*=", re.IGNORECASE)
    eval_re = re.compile(r"\b(?:eval|new\s+Function)\s*\(")

    for directory in (EXT_DIR, DOCS_DIR):
        if not directory.is_dir():
            continue
        for fpath in directory.rglob("*"):
            if not fpath.is_file() or fpath.suffix.lower() not in (".html", ".js", ".css"):
                continue
            text = fpath.read_text(encoding="utf-8")
            rel = fpath.relative_to(ROOT).as_posix()
            if fpath.suffix.lower() == ".html":
                for match in inline_script_re.finditer(text):
                    # Allow non-executable JSON-LD structured data in docs/, never in extension/
                    if directory == DOCS_DIR and json_ld_re.fullmatch(match.group(0)):
                        continue
                    errors.append(f"{rel}: inline <script> without src violates MV3 CSP")
                    break
                if inline_handler_re.search(text):
                    errors.append(f"{rel}: inline event handler attribute violates MV3 CSP")
            if fpath.suffix.lower() == ".js":
                # Allow doc comments mentioning "Zero eval()" but forbid real calls
                code_no_comments = re.sub(r"/\*[\s\S]*?\*/|//.*", "", text)
                if eval_re.search(code_no_comments):
                    errors.append(f"{rel}: forbidden eval()/new Function() call detected")
    return errors


def check_python_syntax() -> list[str]:
    errors: list[str] = []
    for sub in ("native_host", "scripts", "tests"):
        folder = ROOT / sub
        if not folder.is_dir():
            continue
        for py_file in folder.glob("*.py"):
            try:
                py_compile.compile(str(py_file), doraise=True)
            except py_compile.PyCompileError as exc:
                errors.append(f"Syntax error in {py_file.relative_to(ROOT)}: {exc}")
    return errors


def check_pii_and_secrets() -> list[str]:
    errors: list[str] = []
    skip_dirs = {".git", "dist", "__pycache__", ".pytest_cache", "store-assets"}
    for fpath in ROOT.rglob("*"):
        if any(part in skip_dirs for part in fpath.parts):
            continue
        if not fpath.is_file() or fpath.suffix.lower() not in (".py", ".js", ".html", ".css", ".json", ".md", ".toml"):
            continue
        if fpath.name == "run_checks.py":
            continue
        text = fpath.read_text(encoding="utf-8", errors="ignore")
        rel = fpath.relative_to(ROOT).as_posix()
        for pat, desc in PII_AND_SECRET_PATTERNS:
            if pat.search(text):
                errors.append(f"{rel}: matched {desc}")
    return errors


def run_all_checks() -> list[str]:
    return (
        check_manifests()
        + check_csp_and_html()
        + check_python_syntax()
        + check_pii_and_secrets()
    )


def main() -> int:
    errors = run_all_checks()
    if errors:
        print("TWiN's Bridge verification FAILED:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1
    print("All TWiN's Bridge checks PASSED (manifest, PNG sizes, MV3 CSP, Python syntax, zero PII).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
