"""HTTP API and static web UI. Binds to 127.0.0.1 only: projects never leave this machine."""
from __future__ import annotations
import io, json, os, platform, shutil, subprocess, sys, tempfile, time, zipfile
from pathlib import Path
from fastapi import FastAPI, HTTPException, UploadFile, File, Form, Request, Body
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from . import VERSION, ROOT, projects, pipeline, engine, jobs, ortho, export, weather, meshops
from .config import WEB, LIBRARY, PROJECTS as PROJECTS_DIR, load_settings, save_settings, read_json, write_json_atomic, ensure_dirs
from .geo import Frame
from .mesh import to_glb, texture_jpeg, Mesh

app = FastAPI(title="HORUS", version=VERSION)


def _pdir(pid: str) -> Path:
    try:
        return projects.project_dir(pid)
    except KeyError:
        raise HTTPException(404, "project not found")


def _frame(p: dict) -> Frame:
    f = pipeline.get_frame(p)
    if not f:
        raise HTTPException(400, "no_location")
    return f


def _job(job) -> dict:
    return job.to_dict()


def _start(pid, kind, fn):
    try:
        return jobs.start(pid, kind, fn).to_dict()
    except RuntimeError as exc:
        raise HTTPException(409, str(exc))


# ---- system -------------------------------------------------------------------------------------
@app.get("/api/system")
def system():
    from .config import WORKSPACE
    return {"version": VERSION, "workspace": str(WORKSPACE), **engine.system_info()}


@app.get("/api/engine/test")
def engine_test():
    return engine.test_engine()


@app.post("/api/engine/install")
def engine_install(body: dict = Body(default={})):
    """Start the OpenDroneMap installer (tools/install_odm.ps1) in its own window on Windows."""
    if platform.system() != "Windows":
        return {"started": False, "detail": "not_windows"}
    script = ROOT / "tools" / "install_odm.ps1"
    args = ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)]
    if body.get("force"):
        args.append("-Force")
    subprocess.Popen(["cmd", "/c", "start", "HORUS - OpenDroneMap", "cmd", "/k"] + args, cwd=str(ROOT))
    return {"started": True, "log": str(ROOT / "tools" / "install_odm.log")}


@app.post("/api/engine/wsl-memory")
def engine_wsl_memory():
    if platform.system() != "Windows":
        raise HTTPException(400, "not_windows")
    return engine.set_wsl_memory()


@app.get("/api/settings")
def get_settings():
    return load_settings()


@app.put("/api/settings")
def put_settings(patch: dict = Body(...)):
    return save_settings(patch)


@app.get("/api/library")
def get_library():
    return read_json(LIBRARY / "library.json", {"modules": [], "mounts": [], "inverters": []})


@app.put("/api/library")
def put_library(lib: dict = Body(...)):
    write_json_atomic(LIBRARY / "library.json", lib)
    return lib


@app.post("/api/settings/logo")
async def upload_logo(file: UploadFile = File(...)):
    """Company logo for PDF reports (stored in the workspace, never in git)."""
    from PIL import Image
    im = Image.open(io.BytesIO(await file.read())).convert("RGBA")
    im.thumbnail((1200, 400))
    path = LIBRARY / "logo.png"
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path)
    return save_settings({"company": {"logo": str(path)}})


@app.get("/api/settings/logo")
def get_logo():
    s = load_settings()
    f = Path(s.get("company", {}).get("logo") or "")
    if not f.is_file():
        raise HTTPException(404)
    return FileResponse(f)


@app.get("/api/update/check")
def update_check():
    """Compare the local program version with GitHub (git fetch only, nothing is uploaded)."""
    import subprocess
    if not (ROOT / ".git").exists():
        return {"git": False, "version": VERSION}
    def git(*a):
        r = subprocess.run(["git", "-C", str(ROOT), *a], capture_output=True, text=True, timeout=60)
        return r.returncode, r.stdout.strip()
    rc, _ = git("fetch", "--quiet", "origin")
    if rc != 0:
        return {"git": True, "online": False, "version": VERSION}
    _, branch = git("rev-parse", "--abbrev-ref", "HEAD")
    _, behind = git("rev-list", "--count", "HEAD..@{u}")
    _, log = git("log", "--oneline", "-n", "15", "HEAD..@{u}")
    return {"git": True, "online": True, "version": VERSION, "branch": branch, "behind": int(behind or 0),
            "changes": log.splitlines()}


@app.post("/api/pick-folder")
def pick_folder():
    """Native folder dialog (runs in a helper process so Tk never touches the server threads)."""
    code = ("import tkinter as tk; from tkinter import filedialog; r=tk.Tk(); r.withdraw(); "
            "r.attributes('-topmost', True); print(filedialog.askdirectory() or '')")
    try:
        out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=600)
        return {"path": out.stdout.strip()}
    except Exception as exc:
        raise HTTPException(500, f"dialog_failed: {exc}")


@app.post("/api/open-path")
def open_path(body: dict = Body(...)):
    p = Path(body.get("path", ""))
    if not p.exists():
        raise HTTPException(404)
    if platform.system() == "Windows":
        os.startfile(str(p))  # type: ignore[attr-defined]
    elif platform.system() == "Darwin":
        subprocess.Popen(["open", str(p)])
    else:
        subprocess.Popen(["xdg-open", str(p)])
    return {"ok": True}


# ---- projects -----------------------------------------------------------------------------------
@app.get("/api/projects")
def list_projects():
    return projects.list_all()


@app.post("/api/projects")
def create_project(body: dict = Body(...)):
    return projects.create(body.get("name", ""), **{k: body.get(k) for k in ("customer", "address", "notes", "aoi", "location")})


@app.get("/api/projects/trash")
def trash():
    return projects.list_trash()


@app.post("/api/projects/trash/{tid}/restore")
def restore(tid: str):
    try:
        return projects.restore(tid)
    except (KeyError, FileExistsError) as exc:
        raise HTTPException(400, str(exc))


@app.delete("/api/projects/trash")
def purge():
    return {"deleted": projects.purge_trash()}


@app.get("/api/projects/{pid}")
def get_project(pid: str):
    _pdir(pid)
    p = projects.load(pid)
    p["jobs"] = jobs.for_project(pid)
    return p


@app.patch("/api/projects/{pid}")
def patch_project(pid: str, body: dict = Body(...)):
    _pdir(pid)
    p = projects.update(pid, body)
    if "aoi" in body and body["aoi"] and not p.get("rasters"):
        # frame follows the area until a model exists (then it is fixed)
        p["frame"] = None
        projects.save(p)
        pipeline.ensure_frame(pid)
    return projects.load(pid)


@app.delete("/api/projects/{pid}")
def delete_project(pid: str):
    _pdir(pid)
    projects.delete(pid)
    return {"ok": True}


@app.post("/api/projects/{pid}/duplicate")
def duplicate(pid: str, body: dict = Body(default={})):
    _pdir(pid)
    return projects.duplicate(pid, body.get("name"), body.get("include_model", True))


@app.get("/api/projects/{pid}/preview.jpg")
def preview(pid: str):
    f = _pdir(pid) / "preview.jpg"
    if not f.exists():
        raise HTTPException(404)
    return FileResponse(f, headers={"Cache-Control": "no-cache"})


@app.post("/api/projects/{pid}/open-folder")
def open_folder(pid: str, body: dict = Body(default={})):
    d = _pdir(pid) / (body.get("sub") or "")
    d.mkdir(exist_ok=True)
    return open_path({"path": str(d)})


@app.get("/api/projects/{pid}/archive")
def archive(pid: str, images: bool = False):
    """Zip of the project for handover or backup (images optional: they are usually large)."""
    d = _pdir(pid)
    p = projects.load(pid)
    tmp = Path(tempfile.mkstemp(suffix=".zip")[1])
    skip = {"cache", "exports"} | (set() if images else {"images", "thumbs"})
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as z:
        for root, dirs, files in os.walk(d):
            rel = Path(root).relative_to(d)
            if rel.parts and (rel.parts[0] in skip or (rel.parts[0] == "odm" and len(rel.parts) > 2 and rel.parts[2] in
                                                         ("images", "opensfm", "odm_meshing", "odm_filterpoints"))):
                continue
            for f in files:
                z.write(Path(root) / f, str(rel / f))
    name = export._safe(p["name"]) + ".horus.zip"
    return FileResponse(tmp, filename=name, media_type="application/zip")


@app.post("/api/projects/import")
async def import_archive(file: UploadFile = File(...)):
    tmp = Path(tempfile.mkdtemp())
    zp = tmp / "in.zip"
    with open(zp, "wb") as fh:
        shutil.copyfileobj(file.file, fh)
    with zipfile.ZipFile(zp) as z:
        meta = json.loads(z.read("project.json"))
        new = projects.create(meta.get("name", "Imported"))
        d = projects.project_dir(new["id"])
        for info in z.infolist():
            target = (d / info.filename).resolve()
            if not str(target).startswith(str(d.resolve())) or info.filename == "project.json":
                continue
            z.extract(info, d)
    meta.update(id=new["id"], created=new["created"])
    projects.save(meta)
    # images referenced by absolute paths that no longer exist are flagged by the UI
    shutil.rmtree(tmp, ignore_errors=True)
    return projects.load(new["id"])


# ---- images -------------------------------------------------------------------------------------
@app.get("/api/projects/{pid}/images")
def list_images(pid: str):
    _pdir(pid)
    imgs = projects.images(pid)
    for i in imgs:
        i["missing"] = not Path(i["path"]).exists()
    return imgs


@app.post("/api/projects/{pid}/images/upload")
async def upload_images(pid: str, files: list[UploadFile] = File(...)):
    d = _pdir(pid)
    # one staging folder per batch, one subfolder per file: several flights often reuse names like DJI_0001.JPG
    staging = d / "upload_tmp" / os.urandom(4).hex()
    staging.mkdir(parents=True, exist_ok=True)
    saved = []
    for k, f in enumerate(files):
        name = Path(f.filename or "image.jpg").name
        (staging / str(k)).mkdir()
        dst = staging / str(k) / name
        with open(dst, "wb") as fh:
            shutil.copyfileobj(f.file, fh, 1 << 20)
        saved.append(dst)

    def run(job):
        try:
            return pipeline.import_images(job, pid, saved, copy=True)
        finally:
            shutil.rmtree(staging, ignore_errors=True)
    return _start(pid, "import", run)


@app.post("/api/projects/{pid}/images/import-folder")
def import_folder(pid: str, body: dict = Body(...)):
    _pdir(pid)
    folder = Path(body.get("path", ""))
    if not folder.is_dir():
        raise HTTPException(400, "folder_not_found")
    files = pipeline.scan_folder(folder, body.get("recursive", True))
    if not files:
        raise HTTPException(400, "no_images")
    return _start(pid, "import", lambda job: pipeline.import_images(job, pid, files, bool(body.get("copy", False))))


@app.patch("/api/projects/{pid}/images")
def patch_images(pid: str, body: dict = Body(...)):
    _pdir(pid)
    keys = set(body.get("keys") or [])
    imgs = projects.images(pid)
    for i in imgs:
        if i["key"] in keys or body.get("all"):
            i["include"] = bool(body.get("include"))
    projects.save_images(pid, imgs)
    return {"included": sum(1 for i in imgs if i.get("include"))}


@app.delete("/api/projects/{pid}/images")
def delete_images(pid: str, body: dict = Body(...)):
    d = _pdir(pid)
    keys = set(body.get("keys") or [])
    keep, gone = [], []
    for i in projects.images(pid):
        (gone if i["key"] in keys else keep).append(i)
    for i in gone:
        if i.get("stored"):
            Path(i["path"]).unlink(missing_ok=True)
        (d / "thumbs" / f"{i['key']}.jpg").unlink(missing_ok=True)
    projects.save_images(pid, keep)
    return {"deleted": len(gone), "total": len(keep)}


@app.get("/api/projects/{pid}/thumbs/{key}.jpg")
def thumb(pid: str, key: str):
    f = _pdir(pid) / "thumbs" / f"{Path(key).name}.jpg"
    if not f.exists():
        raise HTTPException(404)
    return FileResponse(f, headers={"Cache-Control": "max-age=86400"})


@app.get("/api/projects/{pid}/images/{key}/full")
def full_image(pid: str, key: str):
    _pdir(pid)
    for i in projects.images(pid):
        if i["key"] == key and Path(i["path"]).exists():
            return FileResponse(i["path"])
    raise HTTPException(404)


@app.get("/api/projects/{pid}/images/overview")
def overview(pid: str):
    _pdir(pid)
    return pipeline.image_overview(pid)


@app.post("/api/projects/{pid}/images/auto-select")
def auto_select(pid: str, body: dict = Body(default={})):
    _pdir(pid)
    return pipeline.auto_select(pid, float(body.get("buffer", 40)))


@app.post("/api/projects/{pid}/images/check")
def check_images(pid: str, body: dict = Body(default={})):
    """Look for blurry, badly exposed, sky/horizon, takeoff/landing, duplicate and redundant images."""
    _pdir(pid)
    from . import imagecheck
    return _start(pid, "imagecheck", lambda job: imagecheck.check(job, pid, body))


@app.post("/api/projects/{pid}/gcp")
async def upload_gcp(pid: str, file: UploadFile = File(...)):
    d = _pdir(pid)
    data = await file.read()
    (d / "gcp_list.txt").write_bytes(data)
    return {"lines": len(data.decode(errors="replace").splitlines())}


@app.delete("/api/projects/{pid}/gcp")
def delete_gcp(pid: str):
    (_pdir(pid) / "gcp_list.txt").unlink(missing_ok=True)
    return {"ok": True}


# ---- processing ---------------------------------------------------------------------------------
@app.get("/api/projects/{pid}/estimate")
def estimate(pid: str, preset: str = "standard", memory: str = "auto", speed: str = "balanced"):
    _pdir(pid)
    n = sum(1 for i in projects.images(pid) if i.get("include"))
    info = engine.system_info()
    e = engine.estimate(n, preset if preset in engine.PRESETS else "standard", info, memory == "low", speed)
    if memory == "off":
        e |= {"level": 0, "chunk": None, "ram_gb": e["ram_full_gb"],
              "warnings": [w for w in e["warnings"] if w != "chunked"] + (["ram"] if e["ram_full_gb"] > e["usable_gb"] else [])}
    return {"images": n, **e, "system": info}


@app.post("/api/projects/{pid}/process")
def process(pid: str, body: dict = Body(default={})):
    _pdir(pid)
    pipeline.ensure_frame(pid)
    return _start(pid, "photogrammetry", lambda job: pipeline.run_photogrammetry(job, pid, body))


@app.post("/api/projects/{pid}/ingest-folder")
def ingest_folder(pid: str, body: dict = Body(...)):
    """Use an existing ODM/WebODM result folder (e.g. processed on another machine)."""
    _pdir(pid)
    folder = Path(body.get("path", ""))
    if not (folder / "odm_georeferencing" / "coords.txt").exists():
        raise HTTPException(400, "not_an_odm_folder")
    pipeline.ensure_frame(pid)

    def run(job):
        r = pipeline.ingest(pid, folder, job)
        p = projects.load(pid)
        p["status"] = "modelled"
        projects.save(p)
        return r
    return _start(pid, "photogrammetry", run)


@app.get("/api/projects/{pid}/odm-log")
def odm_log(pid: str, tail: int = 400):
    f = _pdir(pid) / "odm" / "odm.log"
    if not f.exists():
        return Response("", media_type="text/plain")
    lines = f.read_text(encoding="utf-8", errors="replace").splitlines()[-tail:]
    return Response("\n".join(lines), media_type="text/plain")


@app.get("/api/jobs/{jid}")
def get_job(jid: str):
    j = jobs.get(jid)
    if not j:
        raise HTTPException(404)
    return j.to_dict()


@app.post("/api/jobs/{jid}/cancel")
def cancel_job(jid: str):
    return {"ok": jobs.cancel(jid)}


@app.get("/api/projects/{pid}/jobs")
def project_jobs(pid: str):
    return jobs.for_project(pid)


# ---- model & post-processing ----------------------------------------------------------------------
def _hist(pid) -> meshops.History:
    h = meshops.History(_pdir(pid) / "model")
    if not h.current:
        raise HTTPException(404, "no_model")
    return h


@app.get("/api/projects/{pid}/model")
def model_info(pid: str):
    d = _pdir(pid)
    h = meshops.History(d / "model")
    return h.info() if h.current else {"current": -1, "versions": []}


@app.get("/api/projects/{pid}/model/current.glb")
def model_glb(pid: str, tex: int = 2048):
    d = _pdir(pid)
    h = _hist(pid)
    cur = h.current
    cache = d / "cache" / f"model_{cur['n']:04d}_{tex}.glb"
    if not cache.exists():
        mesh = h.load_current()
        imgs = [texture_jpeg(m.get("texture"), tex, 85) for m in mesh.materials]
        cache.parent.mkdir(exist_ok=True)
        cache.write_bytes(to_glb([{"mesh": mesh, "images": imgs, "name": "model"}]))
        for old in cache.parent.glob("model_*.glb"):
            if old != cache and not old.name.startswith(f"model_{cur['n']:04d}_"):
                old.unlink(missing_ok=True)
    return FileResponse(cache, media_type="model/gltf-binary", headers={"Cache-Control": "no-cache"})


@app.post("/api/projects/{pid}/model/op")
def model_op(pid: str, body: dict = Body(...)):
    """{op, params, label}. Ops run as jobs; the result is a new version (undoable)."""
    d = _pdir(pid)
    h = _hist(pid)
    op = body.get("op")
    params = body.get("params") or {}
    if op == "decimate":
        def run(job):
            mesh = h.load_current()
            out, img = meshops.op_decimate(mesh, int(params.get("target_faces", 300000)), int(params.get("texture_size", 4096)),
                                           progress=lambda pr, st: job.update(progress=pr, stage=st))
            if img is not None:
                tdir = d / "model" / "textures"
                tdir.mkdir(exist_ok=True)
                tf = tdir / f"baked_{int(time.time())}.jpg"
                img.save(tf, "JPEG", quality=92)
                out.materials = [{"name": "baked", "texture": str(tf)}]
            e = h.push(out, op, params, body.get("label") or op)
            return {"version": e}
        return _start(pid, "model", run)
    if op not in meshops.OPS:
        raise HTTPException(400, "unknown op")

    if op == "crop" and params.pop("use_aoi", False):
        p = projects.load(pid)
        if not p.get("aoi"):
            raise HTTPException(400, "no_aoi")
        fr = Frame.from_dict(p["frame"])
        params["pts"] = [list(fr.wgs_to_local(a[0], a[1])) for a in p["aoi"]]

    def run(job):
        mesh = h.load_current()
        job.update(progress=20, stage=op)
        out = meshops.OPS[op](mesh, **params)
        job.update(progress=80, stage="save")
        e = h.push(out, op, params, body.get("label") or op)
        return {"version": e, "removed_faces": int(len(mesh.F) - len(out.F))}
    return _start(pid, "model", run)


@app.post("/api/projects/{pid}/model/undo")
def model_undo(pid: str):
    h = _hist(pid)
    h.undo()
    return h.info()


@app.post("/api/projects/{pid}/model/redo")
def model_redo(pid: str):
    h = _hist(pid)
    h.redo()
    return h.info()


@app.post("/api/projects/{pid}/model/goto/{index}")
def model_goto(pid: str, index: int):
    h = _hist(pid)
    if not h.goto(index):
        raise HTTPException(400)
    return h.info()


# ---- rasters ------------------------------------------------------------------------------------
@app.get("/api/projects/{pid}/raster/{kind}")
def raster_info(pid: str, kind: str):
    _pdir(pid)
    info = (projects.load(pid).get("rasters") or {}).get(kind)
    if not info:
        raise HTTPException(404)
    return info


@app.get("/api/projects/{pid}/raster/{kind}/tile/{z}/{x}/{y}.webp")
def raster_tile(pid: str, kind: str, z: int, x: int, y: int):
    d = _pdir(pid)
    p = projects.load(pid)
    info = (p.get("rasters") or {}).get(kind)
    if not info or kind not in ("ortho", "basemap"):
        raise HTTPException(404)
    data = ortho.tile(info, Frame.from_dict(p["frame"]), z, x, y, d / "cache" / f"tiles_{kind}")
    if data is None:
        return Response(status_code=204)
    return Response(data, media_type="image/webp", headers={"Cache-Control": "max-age=3600"})


@app.post("/api/projects/{pid}/heights")
def heights(pid: str, body: dict = Body(...)):
    """DSM/DTM heights (local z) at points [[x,y],...]."""
    _pdir(pid)
    p = projects.load(pid)
    fr = Frame.from_dict(p["frame"])
    import numpy as np
    pts = np.asarray(body.get("points", []), float).reshape(-1, 2)
    out = {}
    for k in ("dsm", "dtm"):
        info = (p.get("rasters") or {}).get(k)
        if info and len(pts):
            v = ortho.sample_points(info, fr, pts) - fr.z0
            out[k] = [None if not np.isfinite(x) else round(float(x), 3) for x in v]
    return out


BASEMAPS = {
    "esri": "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
}


@app.post("/api/projects/{pid}/basemap")
def make_basemap(pid: str, body: dict = Body(default={})):
    """Satellite background as a georeferenced raster for planning without (or before) drone data."""
    d = _pdir(pid)
    p = projects.load(pid)
    if not p.get("aoi"):
        raise HTTPException(400, "no_aoi")
    fr = pipeline.ensure_frame(pid)
    url = body.get("url") or BASEMAPS.get(body.get("source", "esri"))

    def run(job):
        aoi = [fr.wgs_to_local(a[0], a[1]) for a in p["aoi"]]
        out = ortho.build_basemap(fr, aoi, d / "basemap.tif", url, float(body.get("mpp", 0.15)),
                                  progress=lambda pr, st: job.update(progress=pr, stage=st))
        q = projects.load(pid)
        q.setdefault("rasters", {})["basemap"] = ortho.raster_info(out, fr)
        q["frame"] = fr.to_dict()
        projects.save(q)
        shutil.rmtree(d / "cache" / "tiles_basemap", ignore_errors=True)
        if not (d / "preview.jpg").exists():
            (d / "preview.jpg").write_bytes(ortho.preview_jpeg(q["rasters"]["basemap"], fr))
        return {"ok": True}
    return _start(pid, "basemap", run)


# ---- surfaces ------------------------------------------------------------------------------------
@app.post("/api/projects/{pid}/detect")
def detect(pid: str, body: dict = Body(default={})):
    _pdir(pid)
    return _start(pid, "detect", lambda job: pipeline.run_detection(job, pid, body.get("params")))


@app.post("/api/projects/{pid}/surface-from-polygon")
def surface_from_polygon(pid: str, body: dict = Body(...)):
    _pdir(pid)
    try:
        return pipeline.surface_from_polygon(pid, body["points"], body.get("cls", "roof"), body.get("zmin"), body.get("zmax"))
    except ValueError as exc:
        raise HTTPException(400, str(exc))


# ---- planner state, blueprints ---------------------------------------------------------------------
@app.get("/api/projects/{pid}/plan")
def get_plan(pid: str):
    return read_json(_pdir(pid) / "plan.json", {}) or {}


@app.put("/api/projects/{pid}/plan")
def put_plan(pid: str, plan: dict = Body(...)):
    d = _pdir(pid)
    f = d / "plan.json"
    if f.exists():
        # rolling backups: the last 10 saves can always be restored
        bdir = d / "plan_backups"
        bdir.mkdir(exist_ok=True)
        shutil.copy2(f, bdir / f"plan_{time.strftime('%Y%m%d_%H%M%S')}.json")
        for old in sorted(bdir.glob("plan_*.json"))[:-10]:
            old.unlink(missing_ok=True)
    write_json_atomic(f, plan)
    p = projects.load(pid)
    if p.get("status") in ("modelled", "new", "images") and plan.get("formations"):
        p["status"] = "planned"
    projects.save(p)
    return {"ok": True, "saved": time.strftime("%H:%M:%S")}


@app.get("/api/projects/{pid}/plan/backups")
def plan_backups(pid: str):
    bdir = _pdir(pid) / "plan_backups"
    return sorted((f.name for f in bdir.glob("plan_*.json")), reverse=True) if bdir.exists() else []


@app.get("/api/projects/{pid}/plan/backups/{name}")
def plan_backup(pid: str, name: str):
    f = _pdir(pid) / "plan_backups" / Path(name).name
    if not f.exists():
        raise HTTPException(404)
    return read_json(f, {})


@app.post("/api/projects/{pid}/blueprints")
async def upload_blueprint(pid: str, file: UploadFile = File(...), page: int = Form(0)):
    """Image or PDF (first page or given page, rendered at 200 dpi) -> PNG."""
    d = _pdir(pid) / "blueprints"
    d.mkdir(exist_ok=True)
    data = await file.read()
    bid = "bp" + os.urandom(4).hex()
    from PIL import Image
    if (file.filename or "").lower().endswith(".pdf") or data[:4] == b"%PDF":
        import pypdfium2 as pdfium
        pdf = pdfium.PdfDocument(data)
        pg = pdf[min(max(0, page), len(pdf) - 1)]
        im = pg.render(scale=200 / 72).to_pil().convert("RGB")
        pages, dpi = len(pdf), 200.0
    else:
        im = Image.open(io.BytesIO(data))
        dpi = float((im.info.get("dpi") or (0, 0))[0] or 0) or None
        im = im.convert("RGBA")
        pages = 1
    w0 = im.size[0]
    if max(im.size) > 8000:
        im.thumbnail((8000, 8000))
    if dpi:
        dpi = dpi * im.size[0] / w0
    im.save(d / f"{bid}.png")
    return {"id": bid, "width": im.size[0], "height": im.size[1], "name": file.filename, "pages": pages, "dpi": dpi}


@app.get("/api/projects/{pid}/blueprints/{bid}.png")
def get_blueprint(pid: str, bid: str):
    f = _pdir(pid) / "blueprints" / f"{Path(bid).name}.png"
    if not f.exists():
        raise HTTPException(404)
    return FileResponse(f, headers={"Cache-Control": "max-age=86400"})


@app.post("/api/projects/{pid}/upload-asset")
async def upload_asset(pid: str, file: UploadFile = File(...)):
    """Small files for the planner (e.g. a company logo, measured data)."""
    d = _pdir(pid) / "assets"
    d.mkdir(exist_ok=True)
    name = Path(file.filename or "asset").name
    (d / name).write_bytes(await file.read())
    return {"name": name}


# ---- weather --------------------------------------------------------------------------------------
@app.get("/api/weather")
def get_weather(lat: float, lon: float, source: str = "pvgis_tmy", year: int | None = None):
    try:
        return weather.get(lat, lon, source, year)
    except Exception as exc:
        raise HTTPException(502, f"weather_failed: {exc}")


@app.get("/api/horizon")
def get_horizon(lat: float, lon: float):
    try:
        return weather.horizon(lat, lon)
    except Exception as exc:
        raise HTTPException(502, f"horizon_failed: {exc}")


@app.get("/api/geocode")
def geocode(q: str):
    import httpx
    try:
        r = httpx.get("https://nominatim.openstreetmap.org/search", params={"q": q, "format": "json", "limit": 6},
                      headers={"User-Agent": "HORUS-PV-planner"}, timeout=15)
        r.raise_for_status()
        return [{"name": x["display_name"], "lat": float(x["lat"]), "lon": float(x["lon"])} for x in r.json()]
    except Exception:
        try:
            r = httpx.get("https://geocoding-api.open-meteo.com/v1/search", params={"name": q, "count": 6}, timeout=15)
            return [{"name": f"{x['name']}, {x.get('admin1', '')}, {x.get('country', '')}", "lat": x["latitude"],
                     "lon": x["longitude"]} for x in r.json().get("results", [])]
        except Exception as exc:
            raise HTTPException(502, str(exc))


# ---- results, export, report -------------------------------------------------------------------------
@app.put("/api/projects/{pid}/results")
def put_results(pid: str, res: dict = Body(...)):
    write_json_atomic(_pdir(pid) / "results.json", res)
    return {"ok": True}


@app.get("/api/projects/{pid}/results")
def get_results(pid: str):
    return read_json(_pdir(pid) / "results.json", {}) or {}


@app.post("/api/projects/{pid}/export/pvsol-preview")
def export_pvsol_preview(pid: str, body: dict = Body(default={})):
    _pdir(pid)
    return _start(pid, "pvsol_preview", lambda job: export.preview_pvsol(job, pid, body))


@app.get("/api/projects/{pid}/export/pvsol-preview.glb")
def get_pvsol_preview(pid: str):
    f = _pdir(pid) / "cache" / "pvsol_preview.glb"
    if not f.exists():
        raise HTTPException(404)
    return FileResponse(f, media_type="model/gltf-binary", headers={"Cache-Control": "no-store"})


@app.post("/api/projects/{pid}/export/model")
def export_model(pid: str, body: dict = Body(...)):
    _pdir(pid)
    return _start(pid, "export", lambda job: export.export_model(job, pid, body))


@app.post("/api/projects/{pid}/export/raster")
def export_raster(pid: str, body: dict = Body(...)):
    _pdir(pid)
    return _start(pid, "export", lambda job: export.export_raster(job, pid, body))


@app.post("/api/projects/{pid}/export/layout")
def export_layout(pid: str, body: dict = Body(...)):
    _pdir(pid)
    try:
        return export.export_layout(pid, body.get("layout", {}), body.get("format", "dxf"))
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@app.get("/api/projects/{pid}/exports")
def list_exports(pid: str):
    d = _pdir(pid) / "exports"
    if not d.exists():
        return []
    return sorted(({"name": f.name, "size": f.stat().st_size, "time": f.stat().st_mtime}
                   for f in d.iterdir() if f.is_file()), key=lambda x: -x["time"])


@app.get("/api/projects/{pid}/exports/{name}")
def download_export(pid: str, name: str):
    f = _pdir(pid) / "exports" / Path(name).name
    if not f.exists():
        raise HTTPException(404)
    return FileResponse(f, filename=f.name)


@app.delete("/api/projects/{pid}/exports/{name}")
def delete_export(pid: str, name: str):
    d = _pdir(pid) / "exports"
    f = d / Path(name).name
    f.unlink(missing_ok=True)
    folder = d / Path(name).stem
    if folder.is_dir():
        shutil.rmtree(folder, ignore_errors=True)
    return {"ok": True}


@app.post("/api/projects/{pid}/report")
def make_report(pid: str, body: dict = Body(...)):
    from . import report
    _pdir(pid)
    return _start(pid, "report", lambda job: report.build(job, pid, body))


# ---- static UI -------------------------------------------------------------------------------------
# The program's own JS and CSS are served under /b/<build>/, where <build> changes whenever any of those
# files changes. index.html is never cached, so after an update the browser asks for new addresses and
# cannot run an older model.js or main.js from its cache (that hid the Layers/Buildings tabs in step 2).
def _build_id() -> str:
    import hashlib
    h = hashlib.sha1(VERSION.encode())
    for f in sorted(list((WEB / "js").rglob("*")) + list((WEB / "css").rglob("*"))):
        if f.is_file():
            st = f.stat()
            h.update(f"{f.relative_to(WEB).as_posix()}:{st.st_size}:{st.st_mtime_ns}".encode())
    return h.hexdigest()[:12]


BUILD = _build_id()


@app.get("/")
def index():
    html = (WEB / "index.html").read_text(encoding="utf-8")
    html = html.replace('"/js/main.js"', f'"/b/{BUILD}/js/main.js"').replace('"/css/app.css"', f'"/b/{BUILD}/css/app.css"')
    return Response(html, media_type="text/html", headers={"Cache-Control": "no-cache"})


@app.get("/b/{build}/{path:path}")
def ui_file(build: str, path: str):
    f = (WEB / path).resolve()
    if not f.is_relative_to(WEB.resolve()) or not f.is_file() or f.parts[len(WEB.resolve().parts)] not in ("js", "css"):
        raise HTTPException(404)
    # the address changes with every change of the files, so a cached copy is always the right one
    cache = "public, max-age=31536000, immutable" if build == BUILD else "no-cache"
    media = "text/javascript" if f.suffix in (".js", ".mjs") else None
    return FileResponse(f, media_type=media, headers={"Cache-Control": cache})


class _UIFiles(StaticFiles):
    """Everything else (vendor libraries, icons, old /js/ addresses): revalidate program files, cache vendor."""

    async def get_response(self, path, scope):
        r = await super().get_response(path, scope)
        if not path.replace("\\", "/").startswith("vendor/"):
            r.headers["Cache-Control"] = "no-cache"
        return r


app.mount("/", _UIFiles(directory=str(WEB)), name="web")


def main():
    import argparse, threading, webbrowser
    import uvicorn
    ap = argparse.ArgumentParser(prog="horus")
    ap.add_argument("--port", type=int, default=int(os.environ.get("HORUS_PORT", 8765)))
    ap.add_argument("--no-browser", action="store_true")
    a = ap.parse_args()
    ensure_dirs()
    url = f"http://127.0.0.1:{a.port}/"
    # already running (second double-click)? Then just open the browser.
    import urllib.request
    try:
        with urllib.request.urlopen(url + "api/system", timeout=2) as r:
            if r.status == 200:
                print(f"HORUS is already running at {url}")
                if not a.no_browser:
                    webbrowser.open(url)
                return
    except Exception:
        pass
    # photogrammetry runs that were interrupted by closing the program
    for d in sorted(PROJECTS_DIR.iterdir()) if PROJECTS_DIR.exists() else []:
        q = read_json(d / "project.json")
        if q and (q.get("processing") or {}).get("state") == "running":
            q["processing"]["state"] = "interrupted"
            q["status"] = "modelled" if (d / "model" / "versions.json").exists() else "images"
            projects.save(q)
    if not a.no_browser:
        threading.Timer(1.5, lambda: webbrowser.open(url)).start()
    print(f"HORUS {VERSION} running at {url}  (close this window to stop)")
    uvicorn.run(app, host="127.0.0.1", port=a.port, log_level="warning")


if __name__ == "__main__":
    main()
