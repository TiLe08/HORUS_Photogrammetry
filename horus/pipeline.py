"""Project-level workflows: image import, photogrammetry run, ingest of ODM results."""
from __future__ import annotations
import json, os, re, shutil, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
from . import projects, engine, ortho, odmplan
from .config import load_settings
from .geo import Frame, aoi_centroid
from .images import IMAGE_EXT, read_meta, file_key, make_thumb, ground_footprint
from .jobs import Job
from .mesh import read_obj
from .meshops import History, point_in_poly


# ---- images ------------------------------------------------------------------------------------
def scan_folder(folder: Path, recursive: bool = True) -> list[Path]:
    it = folder.rglob("*") if recursive else folder.iterdir()
    return sorted(p for p in it if p.is_file() and p.suffix.lower() in IMAGE_EXT and not p.name.startswith("."))


def import_images(job: Job, pid: str, files: list[Path], copy: bool) -> dict:
    """Register images (copy into the project or reference in place), read metadata, make thumbnails."""
    d = projects.project_dir(pid)
    imgs = projects.images(pid)
    known = {i["key"] for i in imgs}
    added, skipped = 0, 0
    thumbs = d / "thumbs"
    todo = []
    for f in files:
        try:
            key = file_key(f)
        except OSError:
            skipped += 1
            continue
        if key in known:
            skipped += 1
            continue
        known.add(key)
        todo.append((f, key))

    def one(item):
        f, key = item
        src = f
        if copy:
            dst = d / "images" / f"{key[:6]}_{f.name}"
            if f.resolve() != dst.resolve():
                shutil.copy2(f, dst)
            src = dst
        meta = read_meta(src)
        try:
            make_thumb(src, thumbs / f"{key}.jpg")
        except Exception:
            pass
        return {"key": key, "include": meta.get("lat") is not None and "error" not in meta,
                "stored": copy, **meta, "path": str(src)}

    out = []
    with ThreadPoolExecutor(max_workers=min(8, os.cpu_count() or 4)) as ex:
        for k, rec in enumerate(ex.map(one, todo)):
            out.append(rec)
            if k % 10 == 0:
                job.update(progress=100 * (k + 1) / max(1, len(todo)), message=f"{k + 1}/{len(todo)}")
            added += 1
    imgs.extend(out)
    projects.save_images(pid, imgs)
    p = projects.load(pid)
    if not p.get("location") and out:
        geo = [i for i in imgs if i.get("lat") is not None]
        if geo:
            p["location"] = {"lat": float(np.mean([i["lat"] for i in geo])), "lon": float(np.mean([i["lon"] for i in geo]))}
            projects.save(p)
    return {"added": added, "skipped": skipped, "total": len(imgs)}


def image_overview(pid: str, ground_alt: float | None = None) -> dict:
    """Camera positions and footprints in local coordinates for the 3D preview, plus coverage stats."""
    p = projects.load(pid)
    imgs = projects.images(pid)
    frame = get_frame(p)
    cams = []
    if frame is None:
        return {"frame": None, "cameras": [], "stats": {"total": len(imgs)}}
    geo = [i for i in imgs if i.get("lat") is not None]
    if ground_alt is None and geo:
        # without a DEM: assume the lowest flights were ~ at their relative altitude, else 5th percentile - 60 m
        rel = [i["abs_alt"] - i["rel_alt"] for i in geo if i.get("rel_alt") is not None and i.get("abs_alt") is not None]
        ground_alt = float(np.median(rel)) if rel else float(np.percentile([i.get("abs_alt", 0) for i in geo], 5) - 60)
    aoi_local = [frame.wgs_to_local(a[0], a[1]) for a in p.get("aoi") or []]
    for i in imgs:
        if i.get("lat") is None:
            continue
        x, y = frame.wgs_to_local(i["lat"], i["lon"])
        z = (i.get("abs_alt") or 0) - (ground_alt or 0)
        m = dict(i, rel_alt=z)
        fp = ground_footprint(m)
        cams.append({"key": i["key"], "name": i["name"], "x": x, "y": y, "z": z, "yaw": i.get("yaw", i.get("flight_yaw", 0)),
                     "pitch": i.get("pitch", -90), "roll": i.get("roll", 0), "include": i.get("include", True),
                     "footprint": [[x + a, y + b] for a, b in fp] if fp else None, "time": i.get("time"),
                     "rtk": i.get("rtk_flag")})
    inside = 0
    if aoi_local:
        xs = np.array([c["x"] for c in cams]) if cams else np.zeros(0)
        ys = np.array([c["y"] for c in cams]) if cams else np.zeros(0)
        inside = int(point_in_poly(xs, ys, aoi_local).sum()) if len(xs) else 0
    alts = [c["z"] for c in cams]
    return {"frame": frame.to_dict(), "ground_alt": ground_alt, "aoi": aoi_local, "cameras": cams,
            "stats": {"total": len(imgs), "geotagged": len(cams), "included": sum(1 for c in cams if c["include"]),
                      "inside_aoi": inside, "alt_median": float(np.median(alts)) if alts else None,
                      "no_gps": len(imgs) - len(cams)}}


def get_frame(p: dict) -> Frame | None:
    if p.get("frame"):
        return Frame.from_dict(p["frame"])
    if p.get("aoi"):
        lat, lon = aoi_centroid(p["aoi"])
    elif p.get("location"):
        lat, lon = p["location"]["lat"], p["location"]["lon"]
    else:
        return None
    return Frame.from_latlon(lat, lon)


def ensure_frame(pid: str) -> Frame | None:
    p = projects.load(pid)
    if p.get("frame"):
        return Frame.from_dict(p["frame"])
    f = get_frame(p)
    if f:
        p["frame"] = f.to_dict()
        projects.save(p)
    return f


def auto_select(pid: str, buffer_m: float = 40.0) -> dict:
    """Include images whose position or footprint is within the AOI plus a buffer (edge images help the
    reconstruction at the border), exclude the rest."""
    from shapely.geometry import Polygon, Point
    ov = image_overview(pid)
    if not ov["aoi"]:
        return {"included": None}
    poly = Polygon(ov["aoi"]).buffer(buffer_m)
    inc = set()
    for c in ov["cameras"]:
        g = Polygon(c["footprint"]) if c["footprint"] else Point(c["x"], c["y"])
        if g.intersects(poly):
            inc.add(c["key"])
    imgs = projects.images(pid)
    for i in imgs:
        if i.get("lat") is not None:
            i["include"] = i["key"] in inc
    projects.save_images(pid, imgs)
    return {"included": len(inc)}


# ---- photogrammetry -----------------------------------------------------------------------------
def _link(src: Path, dst: Path):
    if dst.exists():
        return
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)


def run_photogrammetry(job: Job, pid: str, opts: dict) -> dict:
    d = projects.project_dir(pid)
    p = projects.load(pid)
    info = engine.system_info()
    mode = opts.get("engine") or info["engine"]
    if not mode:
        raise RuntimeError("odm_not_found")
    work = d / "odm"
    name = "run"
    proj = work / name
    imgdir = proj / "images"
    rerun = opts.get("rerun_from")
    resume = bool(opts.get("resume")) and proj.exists()
    if not rerun and not resume and proj.exists():
        shutil.rmtree(proj, ignore_errors=True)
    imgdir.mkdir(parents=True, exist_ok=True)
    imgs = [i for i in projects.images(pid) if i.get("include")]
    if len(imgs) < 5:
        raise RuntimeError("too_few_images")
    job.update(progress=0, stage="prepare", message=f"{len(imgs)}")
    wanted = set()
    for i in imgs:
        dst = imgdir / f"{i['key'][:6]}_{Path(i['path']).name}"
        wanted.add(dst.name)
        _link(Path(i["path"]), dst)
    for f in imgdir.iterdir():
        if f.name not in wanted:
            f.unlink()
    boundary = None
    if p.get("aoi"):
        from shapely.geometry import Polygon, mapping
        frame = ensure_frame(pid)
        local = Polygon([frame.wgs_to_local(a[0], a[1]) for a in p["aoi"]]).buffer(
            float(opts.get("boundary_buffer", 30)), join_style=2)
        local = local if local.is_valid else local.buffer(0)
        ring = []
        for x, y in local.exterior.coords:
            la, lo = frame.local_to_wgs(x, y)
            ring.append((lo, la))
        gj = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {},
              "geometry": {"type": "Polygon", "coordinates": [ring]}}]}
        boundary = work / "boundary.geojson"
        boundary.write_text(json.dumps(gj))
    gcp = None
    if (d / "gcp_list.txt").exists():
        gcp = work / "gcp_list.txt"
        shutil.copy2(d / "gcp_list.txt", gcp)
    preset = opts.get("preset", "standard") if opts.get("preset") in engine.PRESETS else "standard"
    base = engine.PRESETS[preset]
    mem = opts.get("memory") or ("low" if opts.get("low_memory") else "auto")
    auto = mem != "off"
    prev = (p.get("processing") or {}) if resume else {}
    if resume and prev.get("level") is not None:
        level, overrides = int(prev["level"]), dict(prev.get("overrides") or {})
    else:
        pl = odmplan.plan(len(imgs), preset, info, base, 2 if mem == "low" else 0) if auto else \
            {"level": 0, "options": {}}
        level, overrides = pl["level"], pl["options"]
    logf = work / "odm.log"
    p["processing"] = {"state": "running", "started": time.strftime("%Y-%m-%dT%H:%M:%S"), "options": opts,
                       "engine": mode, "images": len(imgs), "job": job.id, "level": level, "overrides": overrides,
                       "recoveries": prev.get("recoveries", [])}
    p["status"] = "processing"
    projects.save(p)
    if level:
        job.log(f"HORUS: memory level {level} ({odmplan.LEVELS[level]['label'][0]}) for {len(imgs)} images "
                f"on {info.get('ram_gb')} GB RAM")
    run_opts = dict(opts)
    if resume:
        run_opts.pop("rerun_from", None)
    try:
        while True:
            args = engine.build_args(run_opts, boundary, gcp, info, overrides)
            try:
                engine.run_odm(job, work, name, args, mode, logf)
                break
            except engine.OdmError as exc:
                # out of memory: do not give up, continue with lighter settings from where it stopped
                if not (exc.oom and auto and level < odmplan.MAX_LEVEL and mode != "nodeodm"):
                    raise
                overrides, rerun_from = odmplan.next_level_changes(level, exc.stage, base, len(imgs), preset, info)
                level += 1
                run_opts.pop("rerun_from", None)
                if rerun_from:
                    run_opts["rerun_from"] = rerun_from
                msg = (f"HORUS: ODM ran out of memory in stage {exc.stage}. Continuing with memory level {level} "
                       f"({odmplan.LEVELS[level]['label'][0]})" + (f", restarting at {rerun_from}" if rerun_from
                                                                     else ", keeping finished results"))
                job.log(msg)
                with open(logf, "a", encoding="utf-8") as lf:
                    lf.write("\n" + msg + "\n")
                p = projects.load(pid)
                p["processing"] |= {"level": level, "overrides": overrides,
                                    "recoveries": p["processing"].get("recoveries", []) + [
                                        {"stage": exc.stage, "level": level, "rc": exc.rc}]}
                projects.save(p)
                job.update(message=f"level {level}")
        job.update(progress=99, stage="ingest", message="")
        res = ingest(pid, proj, job)
        p = projects.load(pid)
        p["processing"] |= {"state": "done", "finished": time.strftime("%Y-%m-%dT%H:%M:%S")}
        p["status"] = "modelled"
        projects.save(p)
        return res
    except BaseException as exc:
        p = projects.load(pid)
        p["processing"] = (p.get("processing") or {}) | {"state": "cancelled" if job.cancel_requested else "error",
                                                         "error": str(exc), "stage": getattr(exc, "stage", None)}
        p["status"] = "images"
        projects.save(p)
        raise


def _parse_coords(path: Path) -> tuple[int, float, float]:
    lines = path.read_text().splitlines()
    m = re.search(r"UTM\s+(\d+)([NS])", lines[0])
    if m:
        epsg = (32600 if m.group(2) == "N" else 32700) + int(m.group(1))
    else:
        m = re.search(r"EPSG:(\d+)", lines[0])
        epsg = int(m.group(1)) if m else 0
    e, n = map(float, lines[1].split()[:2])
    return epsg, e, n


def _textured_obj(proj: Path) -> Path | None:
    for sub in ("odm_texturing", "odm_texturing_25d"):
        f = proj / sub / "odm_textured_model_geo.obj"
        if f.exists():
            return f
    return None


def _submodels(proj: Path) -> list[Path]:
    sm = proj / "submodels"
    return sorted(p for p in sm.glob("submodel_*") if p.is_dir()) if sm.exists() else []


def merge_submodel_meshes(pid: str, subs: list[Path], epsg: int, job: Job | None = None):
    """Join the textured meshes of split-merge chunks into one mesh (absolute projected coordinates).
    Chunks overlap; every face is kept only in the chunk whose camera centre is nearest (a Voronoi split),
    so the overlap is not doubled. Textures stay as separate materials."""
    from scipy.spatial import cKDTree
    from pyproj import Transformer
    from .mesh import Mesh
    tr = Transformer.from_crs(4326, epsg, always_xy=True)
    by_prefix = {}
    for i in projects.images(pid):
        if i.get("lat") is not None:
            by_prefix[i["key"][:6]] = tr.transform(i["lon"], i["lat"])
    parts, centres = [], []
    for k, sd in enumerate(subs):
        objp = _textured_obj(sd)
        cf = sd / "odm_georeferencing" / "coords.txt"
        if objp is None or not cf.exists():
            continue
        if job:
            job.update(message=f"mesh {k + 1}/{len(subs)}")
        _e, se, sn = _parse_coords(cf)
        m = read_obj(objp)
        m.V[:, 0] += se
        m.V[:, 1] += sn
        cams = [by_prefix[f.name[:6]] for f in (sd / "images").iterdir() if f.name[:6] in by_prefix] \
            if (sd / "images").exists() else []
        centres.append(np.mean(cams, 0) if cams else np.median(m.V[:, :2], 0))
        parts.append(m)
    if not parts:
        raise RuntimeError("no_textured_mesh")
    tree = cKDTree(np.array(centres))
    Vs, Fs, UVs, FTs, Ms, mats = [], [], [], [], [], []
    nv = nuv = 0
    for idx, m in enumerate(parts):
        cen = m.V[m.F].mean(1)[:, :2]
        _, own = tree.query(cen)
        m = m.submesh(own == idx)
        if not len(m.F):
            continue
        Vs.append(m.V); Fs.append(m.F + nv); nv += len(m.V)
        M = m.M if m.M is not None else np.zeros(len(m.F), np.int16)
        Ms.append(M.astype(np.int32) + len(mats))
        mats.extend([dict(mt, name=f"c{idx}_{mt.get('name', 'm')}") for mt in m.materials]
                    or [{"name": f"c{idx}", "texture": None}])
        if m.textured:
            UVs.append(m.UV); FTs.append(m.FT + nuv); nuv += len(m.UV)
        else:
            UVs.append(np.zeros((1, 2), np.float32)); FTs.append(np.full_like(m.F, nuv)); nuv += 1
    return Mesh(np.concatenate(Vs), np.concatenate(Fs).astype(np.int32), np.concatenate(UVs).astype(np.float32),
                np.concatenate(FTs).astype(np.int32), np.concatenate(Ms).astype(np.int16), mats)


def ingest(pid: str, odm_proj: Path, job: Job | None = None) -> dict:
    """Bring ODM outputs into the project frame: textured mesh -> model v0, orthophoto, DSM, DTM."""
    d = projects.project_dir(pid)
    p = projects.load(pid)
    coords = odm_proj / "odm_georeferencing" / "coords.txt"
    subs = _submodels(odm_proj)
    if not coords.exists() and subs:
        coords = subs[0] / "odm_georeferencing" / "coords.txt"
    epsg, oe, on = _parse_coords(coords)
    frame = Frame.from_dict(p["frame"]) if p.get("frame") else None
    if frame is None or frame.epsg != epsg:
        if p.get("aoi"):
            lat, lon = aoi_centroid(p["aoi"])
        else:
            from pyproj import Transformer
            lon, lat = Transformer.from_crs(epsg, 4326, always_xy=True).transform(oe, on)
        frame = Frame.from_latlon(lat, lon, epsg)
    objp = _textured_obj(odm_proj)
    if job:
        job.update(message="mesh")
    if objp is None and subs:
        # split-merge: ODM merges orthophoto, DEM and point cloud but not the textured meshes
        mesh = merge_submodel_meshes(pid, subs, epsg, job)
        mesh.V[:, 0] -= frame.e0
        mesh.V[:, 1] -= frame.n0
    else:
        if objp is None:
            raise RuntimeError("no_textured_mesh")
        mesh = read_obj(objp)
        mesh.V[:, 0] += oe - frame.e0
        mesh.V[:, 1] += on - frame.n0
    out = {"faces": int(len(mesh.F))}
    res = {}
    for key, rel in (("ortho", "odm_orthophoto/odm_orthophoto.tif"), ("dsm", "odm_dem/dsm.tif"),
                     ("dtm", "odm_dem/dtm.tif")):
        f = odm_proj / rel
        if f.exists():
            res[key] = f
    # vertical origin: median terrain height inside the area (DTM), else 2nd percentile of the mesh
    z0 = None
    if "dtm" in res:
        try:
            info = ortho.raster_info(res["dtm"], frame)
            aoi = [frame.wgs_to_local(a[0], a[1]) for a in p.get("aoi") or []] or [[0, 0]]
            pts = np.array(aoi)
            c = pts.mean(0)
            grid = c + np.stack(np.meshgrid(np.linspace(-20, 20, 9), np.linspace(-20, 20, 9)), -1).reshape(-1, 2)
            vals = ortho.sample_points(info, frame, np.concatenate([grid, pts]))
            vals = vals[np.isfinite(vals)]
            if len(vals):
                z0 = float(np.median(vals))
        except Exception:
            z0 = None
    if z0 is None:
        z0 = float(np.percentile(mesh.V[:, 2], 2))
    frame.z0 = round(z0, 3)
    mesh.V[:, 2] -= frame.z0
    model_dir = d / "model"
    if model_dir.exists():
        shutil.rmtree(model_dir)
    hist = History(model_dir)
    hist.push(mesh, "import", {"source": "odm"}, "Photogrammetry")
    p = projects.load(pid)
    p["frame"] = frame.to_dict()
    rasters = {}
    for key, f in res.items():
        rasters[key] = ortho.raster_info(f, frame)
    p["rasters"] = rasters
    projects.save(p)
    if "ortho" in rasters:
        try:
            (d / "preview.jpg").write_bytes(ortho.preview_jpeg(rasters["ortho"], frame))
        except Exception:
            pass
    shutil.rmtree(d / "cache", ignore_errors=True)
    out["rasters"] = list(rasters)
    return out


# ---- surface detection ---------------------------------------------------------------------------
def raster_sampler(info: dict, frame: Frame, bounds, px: float, offset_z: float = 0.0):
    """Bilinear sampler for a single-band raster over local bounds (heights shifted by -offset_z)."""
    arr, A, nodata = ortho.read_local(info, frame, bounds, px, bands=[1])
    g = arr[0].astype(np.float64)
    bad = ~np.isfinite(g) | ((g == nodata) if nodata is not None else False) | (g < -1000)
    if bad.all():
        return None
    if bad.any():
        from scipy import ndimage
        _, (a, b) = ndimage.distance_transform_edt(bad, return_indices=True)
        g = g[a, b]
    g -= offset_z

    def f(x, y):
        c = A[0, 0] * x + A[0, 2] - 0.5
        r = A[1, 1] * y + A[1, 2] - 0.5
        c = np.clip(c, 0, g.shape[1] - 1.001); r = np.clip(r, 0, g.shape[0] - 1.001)
        c0, r0 = c.astype(int), r.astype(int)
        fc, fr = c - c0, r - r0
        return (g[r0, c0] * (1 - fc) * (1 - fr) + g[r0, c0 + 1] * fc * (1 - fr) + g[r0 + 1, c0] * (1 - fc) * fr
                + g[r0 + 1, c0 + 1] * fc * fr)
    return f


def run_detection(job: Job | None, pid: str, params: dict | None = None) -> list[dict]:
    """Detect roofs (with superstructures), facades and open areas from DSM, DTM and orthophoto."""
    from . import detect
    from scipy import ndimage
    d = projects.project_dir(pid)
    p = projects.load(pid)
    frame = Frame.from_dict(p["frame"])
    rasters = p.get("rasters") or {}
    if "dsm" not in rasters:
        raise RuntimeError("no_dsm")
    b = rasters["dsm"]["bounds"]
    if p.get("aoi"):
        aoi = np.array([frame.wgs_to_local(a[0], a[1]) for a in p["aoi"]])
        m = 15.0
        b = [max(b[0], aoi[:, 0].min() - m), max(b[1], aoi[:, 1].min() - m),
             min(b[2], aoi[:, 0].max() + m), min(b[3], aoi[:, 1].max() + m)]
    area = (b[2] - b[0]) * (b[3] - b[1])
    px = max(0.2, float(np.sqrt(area / 1.6e7)))
    x0, y1 = b[0], b[3]
    bounds = [b[0], b[1], b[0] + round((b[2] - b[0]) / px) * px, b[1] + round((b[3] - b[1]) / px) * px]
    bounds[3] = b[3]; bounds[1] = b[3] - round((b[3] - b[1]) / px) * px
    def load(kind):
        arr, _, nodata = ortho.read_local(rasters[kind], frame, bounds, px, bands=[1])
        g = arr[0].astype(np.float64)
        bad = ~np.isfinite(g) | (g < -1000) | ((g == nodata) if nodata is not None else False)
        if bad.all():
            return None, bad
        if bad.any():
            _, (ia, ib) = ndimage.distance_transform_edt(bad, return_indices=True)
            g = g[ia, ib]
        return g - frame.z0, bad
    if job:
        job.update(progress=3, stage="read")
    dsm, bad = load("dsm")
    if dsm is None:
        raise RuntimeError("no_dsm")
    if "dtm" in rasters:
        dtm, _ = load("dtm")
    else:
        dtm = None
    if dtm is None:
        win = max(3, int(25 / px))
        dtm = ndimage.uniform_filter(ndimage.grey_opening(dsm, size=(win, win)), max(3, int(5 / px)))
    rgb = None
    if "ortho" in rasters:
        arr, _, _ = ortho.read_local(rasters["ortho"], frame, bounds, px)
        rgb = np.moveaxis(np.clip(arr[:3], 0, 255).astype(np.uint8), 0, -1)
    dsm[bad] = dtm[bad]
    prog = (lambda pr, st: job.update(progress=pr, stage=st)) if job else None
    segs = detect.detect_raster(dsm, dtm, rgb, bounds[0], bounds[3], px, frame.convergence, params, prog, ~bad)
    from .config import write_json_atomic
    write_json_atomic(d / "surfaces_auto.json", segs)
    return segs


def surface_from_polygon(pid: str, pts_xy, cls: str, zmin=None, zmax=None) -> dict:
    """Fit a plane to the top-most mesh surface inside a polygon drawn in the top view."""
    from . import detect
    d = projects.project_dir(pid)
    p = projects.load(pid)
    frame = Frame.from_dict(p["frame"])
    mesh = History(d / "model").load_current()
    C = mesh.V[mesh.F].mean(1)
    pts = np.asarray(pts_xy, float)
    m = point_in_poly(C[:, 0], C[:, 1], pts)
    if zmin is not None:
        m &= C[:, 2] >= zmin
    if zmax is not None:
        m &= C[:, 2] <= zmax
    P = C[m]
    if len(P) < 10:
        raise ValueError("no_mesh_in_polygon")
    # visible-from-above: highest point per 0.3 m cell
    cell = 0.3
    key = np.floor(P[:, 0] / cell).astype(np.int64) * 1_000_003 + np.floor(P[:, 1] / cell).astype(np.int64)
    order = np.lexsort((-P[:, 2], key))
    first = np.ones(len(order), bool)
    first[1:] = key[order][1:] != key[order][:-1]
    top = P[order[first]]
    return detect.surface_from_points(top, pts, cls, frame.convergence)
