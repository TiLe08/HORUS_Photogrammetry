"""Paths and persistent settings. Everything a user creates lives under the workspace folder,
which is git-ignored so the updater can never push or overwrite confidential projects."""
from __future__ import annotations
import json, os, threading
from pathlib import Path
from . import ROOT

WORKSPACE = Path(os.environ.get("HORUS_WORKSPACE", ROOT / "workspace")).resolve()
PROJECTS = WORKSPACE / "projects"
CACHE = WORKSPACE / "cache"
LIBRARY = WORKSPACE / "library"          # user presets: modules, mounts
TRASH = WORKSPACE / "trash"              # deleted projects (recoverable)
SETTINGS_FILE = WORKSPACE / "settings.json"
WEB = ROOT / "web"

DEFAULT_SETTINGS = {
    "language": "de",
    "odm": {"mode": "auto", "native_path": "", "docker_image": "opendronemap/odm", "use_gpu": True,
            "max_concurrency": 0},
    "company": {"name": "", "address": "", "logo": ""},
    "report": {"author": ""},
    "basemap": "esri",
    "open_meteo_key": "",
    "units": "metric",
}

_lock = threading.Lock()


def ensure_dirs() -> None:
    for p in (WORKSPACE, PROJECTS, CACHE, LIBRARY, TRASH):
        p.mkdir(parents=True, exist_ok=True)


def _merge(base: dict, over: dict) -> dict:
    out = dict(base)
    for k, v in (over or {}).items():
        out[k] = _merge(base[k], v) if isinstance(v, dict) and isinstance(base.get(k), dict) else v
    return out


def load_settings() -> dict:
    ensure_dirs()
    try:
        data = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    return _merge(DEFAULT_SETTINGS, data)


def save_settings(patch: dict) -> dict:
    with _lock:
        s = _merge(load_settings(), patch)
        write_json_atomic(SETTINGS_FILE, s)
        return s


def write_json_atomic(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, path)


def read_json(path: Path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default
