"""Project store. One folder per project under workspace/projects/<id>/:
project.json   metadata, area of interest, frame, processing state
images.json    image registry (metadata, include flag, source path)
images/        imported image copies (when copied), thumbs/ thumbnails
odm/           engine working folder, model/ mesh versions, ortho/ tiles, plan.json, results.json, exports/"""
from __future__ import annotations
import os, re, shutil, time, uuid
from pathlib import Path
from .config import PROJECTS, TRASH, write_json_atomic, read_json, ensure_dirs

SCHEMA = 1


def _now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def project_dir(pid: str) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9_-]{4,64}", pid or ""):
        raise KeyError(pid)
    d = PROJECTS / pid
    if not (d / "project.json").exists():
        raise KeyError(pid)
    return d


def load(pid: str) -> dict:
    p = read_json(project_dir(pid) / "project.json")
    if p is None:
        raise KeyError(pid)
    return p


def save(p: dict) -> dict:
    p["modified"] = _now()
    write_json_atomic(PROJECTS / p["id"] / "project.json", p)
    return p


def update(pid: str, patch: dict) -> dict:
    p = load(pid)
    allowed = {"name", "customer", "address", "notes", "aoi", "location", "tags", "processing_options", "archived"}
    for k, v in patch.items():
        if k in allowed:
            p[k] = v
    return save(p)


def summary(p: dict) -> dict:
    d = PROJECTS / p["id"]
    thumb = d / "preview.jpg"
    return {k: p.get(k) for k in ("id", "name", "customer", "address", "created", "modified", "status", "archived",
                                    "location", "image_count", "tags")} | {"has_preview": thumb.exists()}


def list_all() -> list[dict]:
    ensure_dirs()
    out = []
    for d in PROJECTS.iterdir():
        p = read_json(d / "project.json")
        if p:
            out.append(summary(p))
    out.sort(key=lambda x: x.get("modified") or "", reverse=True)
    return out


def create(name: str, **extra) -> dict:
    ensure_dirs()
    pid = time.strftime("%Y%m%d") + "-" + uuid.uuid4().hex[:8]
    d = PROJECTS / pid
    (d / "images").mkdir(parents=True)
    p = {"id": pid, "schema": SCHEMA, "name": name.strip() or "Project", "created": _now(), "modified": _now(),
         "status": "new", "customer": extra.get("customer", ""), "address": extra.get("address", ""),
         "notes": extra.get("notes", ""), "aoi": extra.get("aoi") or [], "location": extra.get("location"),
         "frame": None, "image_count": 0, "processing": None, "tags": [], "archived": False}
    write_json_atomic(d / "images.json", [])
    return save(p)


def _link_or_copy(src: Path, dst: Path) -> None:
    try:
        os.link(src, dst)           # hard link: no extra disk space for large rasters and images
    except OSError:
        shutil.copy2(src, dst)


def duplicate(pid: str, name: str | None = None, include_model: bool = True) -> dict:
    src = project_dir(pid)
    p = load(pid)
    new = create(name or (p["name"] + " (copy)"))
    dst = PROJECTS / new["id"]
    skip_dirs = {"odm"} if not include_model else set()
    for root, dirs, files in os.walk(src):
        rel = Path(root).relative_to(src)
        if rel.parts and rel.parts[0] in skip_dirs:
            continue
        (dst / rel).mkdir(parents=True, exist_ok=True)
        for f in files:
            if rel == Path(".") and f == "project.json":
                continue
            s, t = Path(root) / f, dst / rel / f
            if f.endswith(".json"):
                shutil.copy2(s, t)   # JSON is edited in place: never share it
            else:
                _link_or_copy(s, t)
    keep = {k: v for k, v in p.items() if k not in ("id", "name", "created", "modified")}
    if not include_model:
        keep.update(status="images" if p.get("image_count") else "new", processing=None)
    new.update(keep)
    return save(new)


def delete(pid: str) -> None:
    """Move to workspace/trash (recoverable). Hard links keep shared files alive for duplicates."""
    d = project_dir(pid)
    TRASH.mkdir(parents=True, exist_ok=True)
    shutil.move(str(d), str(TRASH / f"{pid}-{int(time.time())}"))


def list_trash() -> list[dict]:
    out = []
    for d in sorted(TRASH.iterdir(), reverse=True) if TRASH.exists() else []:
        p = read_json(d / "project.json")
        if p:
            out.append({"trash_id": d.name, "name": p.get("name"), "id": p.get("id"), "modified": p.get("modified")})
    return out


def restore(trash_id: str) -> dict:
    if not re.fullmatch(r"[A-Za-z0-9_-]+", trash_id):
        raise KeyError(trash_id)
    d = TRASH / trash_id
    p = read_json(d / "project.json")
    if not p:
        raise KeyError(trash_id)
    target = PROJECTS / p["id"]
    if target.exists():
        raise FileExistsError(p["id"])
    shutil.move(str(d), str(target))
    return p


def purge_trash() -> int:
    n = 0
    for d in TRASH.iterdir() if TRASH.exists() else []:
        shutil.rmtree(d, ignore_errors=True)
        n += 1
    return n


def images(pid: str) -> list[dict]:
    return read_json(project_dir(pid) / "images.json", []) or []


def save_images(pid: str, imgs: list[dict]) -> None:
    write_json_atomic(project_dir(pid) / "images.json", imgs)
    p = load(pid)
    p["image_count"] = len(imgs)
    if p.get("status") == "new" and imgs:
        p["status"] = "images"
    save(p)
