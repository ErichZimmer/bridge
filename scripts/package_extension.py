"""Build clean Chrome Web Store and Firefox AMO zip archives for TWiN's Bridge."""

from __future__ import annotations

import argparse
import hashlib
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT / "extension"
DEFAULT_DIST = ROOT / "dist"

EXCLUDED_NAMES = {".DS_Store", "Thumbs.db", "manifest.firefox.json"}
EXCLUDED_SUFFIXES = {".map", ".pyc", ".log"}


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def build_extension_zips(out_dir: Path | None = None) -> dict[str, dict[str, object]]:
    dist_dir = Path(out_dir) if out_dir is not None else DEFAULT_DIST
    dist_dir.mkdir(parents=True, exist_ok=True)

    cr_manifest = json.loads((EXT_DIR / "manifest.json").read_text(encoding="utf-8"))
    ff_manifest = json.loads((EXT_DIR / "manifest.firefox.json").read_text(encoding="utf-8"))
    if "key" in cr_manifest:
        raise ValueError("Remove 'key' from extension/manifest.json before packaging for Chrome Web Store.")

    version = str(cr_manifest.get("version") or "1.0.0")
    cr_zip_path = dist_dir / f"twin-bridge-chromium-v{version}.zip"
    ff_zip_path = dist_dir / f"twin-bridge-firefox-v{version}.zip"

    cr_files: list[str] = []
    ff_files: list[str] = []

    def _iter_ext_files() -> list[Path]:
        files = []
        for path in sorted(EXT_DIR.rglob("*")):
            if not path.is_file():
                continue
            if path.name in EXCLUDED_NAMES or path.suffix.lower() in EXCLUDED_SUFFIXES:
                continue
            if any(part.startswith(".") or part == "__pycache__" for part in path.relative_to(EXT_DIR).parts):
                continue
            files.append(path)
        return files

    all_ext_files = _iter_ext_files()

    with zipfile.ZipFile(cr_zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for fpath in all_ext_files:
            arcname = fpath.relative_to(EXT_DIR).as_posix()
            zf.write(fpath, arcname)
            cr_files.append(arcname)

    with zipfile.ZipFile(ff_zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for fpath in all_ext_files:
            arcname = fpath.relative_to(EXT_DIR).as_posix()
            if arcname == "manifest.json":
                continue
            zf.write(fpath, arcname)
            ff_files.append(arcname)
        zf.writestr("manifest.json", json.dumps(ff_manifest, indent=2) + "\n")
        ff_files.append("manifest.json")

    return {
        "chromium": {
            "path": str(cr_zip_path),
            "bytes": cr_zip_path.stat().st_size,
            "sha256": _sha256_file(cr_zip_path),
            "files": sorted(cr_files),
        },
        "firefox": {
            "path": str(ff_zip_path),
            "bytes": ff_zip_path.stat().st_size,
            "sha256": _sha256_file(ff_zip_path),
            "files": sorted(ff_files),
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Package TWiN's Bridge for Chrome Web Store and Firefox AMO.")
    parser.add_argument("--out-dir", default=str(DEFAULT_DIST), help="Output directory for generated ZIP archives")
    args = parser.parse_args()
    result = build_extension_zips(Path(args.out_dir))
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
