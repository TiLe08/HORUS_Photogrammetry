"""Exports: 3D model (OBJ/GLB/PLY/STL, PV*SOL-ready preset), orthophoto (GeoTIFF, JPEG + world file),
DSM/DTM, module layout (DXF, GeoJSON, CSV). All files land in <project>/exports/."""
from __future__ import annotations
import io, json, re, time, zipfile
from pathlib import Path
import numpy as np
from PIL import Image
from . import projects, ortho
from .geo import Frame
from .jobs import Job
from .mesh import Mesh, write_obj, to_glb
from .meshops import History, op_crop
from .texture import MeshSource, RasterSource, FlatSource, bake
from . import pvsol_opt


def _safe(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]+", "_", name).strip("_") or "export"


def _georef_txt(frame: Frame, up: str) -> str:
    return (f"HORUS export\nCRS: EPSG:{frame.epsg} (UTM)\nLocal origin (E, N, H): {frame.e0:.3f} {frame.n0:.3f} {frame.z0:.3f}\n"
            f"Units: metres. Local axes: x = east, y = north, z = up (file up-axis: {up.upper()}).\n"
            f"UTM coordinate = local + origin. Grid convergence: {frame.convergence:.4f} deg.\n"
            f"Origin WGS84: {frame.lat:.7f}, {frame.lon:.7f}\n")


def _extra_parts(extra: list[dict], rasters: dict, frame: Frame, blueprints: dict):
    """Triangle soups from the planner (custom buildings, modules) -> (Mesh, source index list, sources)."""
    meshes, sources, src_index = [], [], []
    cache = {}
    for part in extra or []:
        pos = np.asarray(part.get("positions", []), float).reshape(-1, 3)
        if len(pos) < 3:
            continue
        F = np.arange(len(pos) - len(pos) % 3, dtype=np.int32).reshape(-1, 3)
        tex = part.get("texture") or "color"
        key = tex if tex != "color" else ("color", tuple(part.get("color") or (170, 170, 170)))
        if key not in cache:
            src = None
            if tex == "ortho" and "ortho" in rasters:
                lo, hi = pos.min(0), pos.max(0)
                b = [lo[0] - 1, lo[1] - 1, hi[0] + 1, hi[1] + 1]
                cache[key] = ("raster_ortho", None)
            elif tex.startswith("blueprint:") and tex[10:] in blueprints:
                bp = blueprints[tex[10:]]
                cache[key] = ("bp", bp)
            else:
                col = part.get("color") or [170, 170, 170]
                cache[key] = ("flat", FlatSource([int(c) for c in col[:3]]))
        meshes.append((Mesh(pos, F), key, part.get("name", "part")))
    return meshes, cache


def export_model(job: Job, pid: str, opts: dict) -> dict:
    """opts: format obj|glb|ply|stl, preset full|pvsol, crop (bool), crop_buffer, max_vertices, texture_size,
    up 'y'|'z', include_model (bool), extra [triangle soups], name."""
    d = projects.project_dir(pid)
    p = projects.load(pid)
    frame = Frame.from_dict(p["frame"]) if p.get("frame") else Frame.from_latlon(p["location"]["lat"], p["location"]["lon"])
    fmt = opts.get("format", "obj")
    preset = opts.get("preset", "pvsol")
    up = opts.get("up", "y" if fmt in ("obj", "glb") else "z")
    tex_size = int(opts.get("texture_size", 4096))
    rasters = p.get("rasters") or {}
    job.update(progress=2, stage="load")
    model = None
    has_model = (d / "model" / "versions.json").exists()
    if opts.get("include_model") and not has_model:
        raise RuntimeError("no_model")
    if opts.get("include_model", True) and has_model:
        model = History(d / "model").load_current()
        if opts.get("crop", True) and p.get("aoi"):
            pts = [frame.wgs_to_local(a[0], a[1]) for a in p["aoi"]]
            model = op_crop(model, pts, float(opts.get("crop_buffer", 5)))
    # planner geometry
    blueprints = {}
    for bp in opts.get("blueprints", []) or []:
        f = d / "blueprints" / f"{bp['id']}.png"
        if f.exists():
            blueprints[bp["id"]] = {"file": f, "affine": bp["affine"]}
    extra, cache = _extra_parts(opts.get("extra"), rasters, frame, blueprints)
    job.update(progress=8, stage="simplify")
    opt_stats = None
    if preset == "pvsol" and model is not None:
        extra_v = sum(len(m.V) for m, _, _ in extra)
        oo = dict(opts.get("optimize") or {})
        if opts.get("max_vertices"):
            oo.setdefault("max_vertices", opts["max_vertices"])
        res = pvsol_opt.optimize(model, oo, _focus(opts, p, frame), extra_v,
                                 progress=lambda pr, st: job.update(progress=8 + pr * 0.12, stage=st),
                                 surfaces=opts.get("surfaces"))
        simple, opt_stats = res["mesh"], res["stats"]
    else:
        simple = model
    if preset == "pvsol":
        total = sum(len(m.V) for m, _, _ in extra) + (len(simple.V) if simple is not None else 0)
        if total > pvsol_opt.PVSOL_MAX_VERTICES:
            raise RuntimeError("pvsol_too_large")
    # combine geometry
    out_dir = d / "exports"
    out_dir.mkdir(exist_ok=True)
    name = _safe(opts.get("name") or f"{p['name']}_{time.strftime('%Y%m%d_%H%M')}")
    folder = out_dir / name
    # Preserve earlier variants, including exports made in the same minute.
    stem = name
    suffix = 1
    while folder.exists() or (out_dir / f"{name}.zip").exists():
        suffix += 1
        name = f"{stem}_{suffix}"
        folder = out_dir / name
    folder.mkdir()
    sources, face_src, Vs, Fs = [], [], [], []
    nv = 0
    if simple is not None:
        Vs.append(simple.V); Fs.append(simple.F)
        face_src.append(np.zeros(len(simple.F), np.int64))
        sources.append(MeshSource(model) if model.textured else FlatSource([160, 160, 160]))
        nv = len(simple.V)
    src_ids = {}
    for m, key, _nm in extra:
        if key not in src_ids:
            kind, obj = cache[key]
            if kind == "raster_ortho":
                lo = np.min([mm.V.min(0) for mm, k, _ in extra if k == key], 0)
                hi = np.max([mm.V.max(0) for mm, k, _ in extra if k == key], 0)
                b = [lo[0] - 1, lo[1] - 1, hi[0] + 1, hi[1] + 1]
                arr, A, _ = ortho.read_local(rasters["ortho"], frame, b, max(0.03, rasters["ortho"]["px"]))
                obj = RasterSource(np.moveaxis(np.clip(arr[:3], 0, 255).astype(np.uint8), 0, -1), A)
            elif kind == "bp":
                img = np.asarray(Image.open(obj["file"]).convert("RGB"))
                obj = RasterSource(img, np.array(obj["affine"], float).reshape(2, 3))
            src_ids[key] = len(sources)
            sources.append(obj)
        Vs.append(m.V); Fs.append(m.F + nv)
        face_src.append(np.full(len(m.F), src_ids[key]))
        nv += len(m.V)
    if not Vs:
        raise RuntimeError("nothing_to_export")
    combined = Mesh(np.concatenate(Vs), np.concatenate(Fs).astype(np.int32))
    fsrc = np.concatenate(face_src)
    textured = fmt in ("obj", "glb")
    img = None
    if textured:
        job.update(progress=20, stage="texture")
        if preset == "pvsol" or extra or simple is not model:
            combined, img = bake(combined, sources, fsrc, tex_size,
                                 progress=lambda pr, st: job.update(progress=20 + pr * 0.7, stage="texture"))
            combined.materials = [{"name": "horus_texture", "texture": None}]
        else:
            combined = model
    out_mesh = combined
    if up == "y":
        V = out_mesh.V
        out_mesh = Mesh(np.stack([V[:, 0], V[:, 2], -V[:, 1]], 1), out_mesh.F, out_mesh.UV, out_mesh.FT, out_mesh.M,
                        out_mesh.materials)
    # scale guard for the written file: the output must have exactly the extents of the geometry it came from
    src_lo, src_hi = combined.V.min(0), combined.V.max(0)
    chk = out_mesh.V if up != "y" else np.stack([out_mesh.V[:, 0], -out_mesh.V[:, 2], out_mesh.V[:, 1]], 1)
    if not (np.allclose(chk.min(0), src_lo, atol=1e-3) and np.allclose(chk.max(0), src_hi, atol=1e-3)):
        raise RuntimeError("scale_check_failed: written geometry differs from the model")
    job.update(progress=92, stage="write")
    (folder / "georeference.txt").write_text(_georef_txt(frame, up), encoding="utf-8")
    files = []
    if fmt == "obj":
        tex_names = None
        if img is not None:
            img.save(folder / "texture.jpg", "JPEG", quality=90)
            tex_names = ["texture.jpg"]
        elif out_mesh.textured:
            tex_names = []
            for i, mat in enumerate(out_mesh.materials):
                if mat.get("texture"):
                    tn = f"texture_{i}.jpg"
                    Image.open(mat["texture"]).convert("RGB").save(folder / tn, "JPEG", quality=90)
                    tex_names.append(tn)
                else:
                    tex_names.append(None)
        write_obj(out_mesh, folder / f"{name}.obj", tex_names, header=_georef_txt(frame, up))
    elif fmt == "glb":
        b = io.BytesIO()
        if img is not None:
            img.save(b, "JPEG", quality=90)
            images = [b.getvalue()]
        else:
            from .mesh import texture_jpeg
            images = [texture_jpeg(m.get("texture"), 8192) for m in out_mesh.materials]
        # to_glb converts z-up to y-up itself
        glb = to_glb([{"mesh": combined if up == "y" else out_mesh, "images": images, "name": name}],
                     y_up=(up == "y"), extras={"crs": f"EPSG:{frame.epsg}", "origin": [frame.e0, frame.n0, frame.z0]})
        (folder / f"{name}.glb").write_bytes(glb)
    elif fmt == "ply":
        _write_ply(out_mesh, folder / f"{name}.ply")
    elif fmt == "stl":
        _write_stl(out_mesh, folder / f"{name}.stl")
    stats = {"vertices": int(len(out_mesh.V)), "faces": int(len(out_mesh.F))}
    if opt_stats:
        stats["optimize"] = opt_stats
        stats["rating"] = pvsol_opt.rating(stats["vertices"])
    zpath = out_dir / f"{name}.zip"
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        for f in folder.iterdir():
            z.write(f, f.name)
    return {"file": zpath.name, "folder": folder.name, **stats}


def _focus(opts: dict, p: dict, frame: Frame) -> list:
    """Detail polygons from the planner; the project area is added on request or when nothing is planned."""
    focus = list(opts.get("focus") or [])
    if (opts.get("focus_area") or not focus) and p.get("aoi"):
        focus.append([frame.wgs_to_local(a[0], a[1]) for a in p["aoi"]])
    return focus


def preview_pvsol(job: Job, pid: str, opts: dict) -> dict:
    """Optimise like the PV*SOL export, without texture, and write a GLB coloured by zone for checking."""
    d = projects.project_dir(pid)
    p = projects.load(pid)
    if not (d / "model" / "versions.json").exists():
        raise RuntimeError("no_model")
    frame = Frame.from_dict(p["frame"])
    job.update(progress=2, stage="load")
    model = History(d / "model").load_current()
    if opts.get("crop", True) and p.get("aoi"):
        model = op_crop(model, [frame.wgs_to_local(a[0], a[1]) for a in p["aoi"]], float(opts.get("crop_buffer", 5)))
    extra = []
    for part in opts.get("extra") or []:
        pos = np.asarray(part.get("positions", []), float).reshape(-1, 3)
        if len(pos) >= 3:
            extra.append(Mesh(pos, np.arange(len(pos) - len(pos) % 3, dtype=np.int32).reshape(-1, 3)))
    extra_v = sum(len(m.V) for m in extra)
    oo = dict(opts.get("optimize") or {})
    res = pvsol_opt.optimize(model, oo, _focus(opts, p, frame), extra_v,
                             progress=lambda pr, st: job.update(progress=5 + pr * 0.85, stage=st),
                             surfaces=opts.get("surfaces"))
    m, zone = res["mesh"], res["zone"]
    parts = []
    names = ["detail", "context", "far"]
    for z in range(3):
        sel = zone == z
        if sel.any():
            parts.append({"mesh": m.submesh(sel), "color": pvsol_opt.ZONE_COLORS[z], "name": names[z]})
    if extra:
        Vs = np.concatenate([e.V for e in extra])
        Fs = np.concatenate([e.F + o for e, o in zip(extra, np.cumsum([0] + [len(e.V) for e in extra[:-1]]))])
        parts.append({"mesh": Mesh(Vs, Fs.astype(np.int32)), "color": [0.95, 0.65, 0.2], "name": "planner"})
    job.update(progress=95, stage="write")
    out = d / "cache" / "pvsol_preview.glb"
    out.parent.mkdir(exist_ok=True)
    out.write_bytes(to_glb(parts, y_up=True))
    total = res["stats"]["vertices"] + extra_v
    tex = int(opts.get("texture_size", 4096))
    return {**res["stats"], "extra_vertices": extra_v, "total_vertices": total, "rating": pvsol_opt.rating(total),
            "est_mb": round(total * 75 / 1e6 + (tex * tex * 3 * 0.12) / 1e6, 1), "glb": "pvsol_preview.glb"}


def _write_ply(m: Mesh, path: Path):
    with open(path, "wb") as fh:
        fh.write(f"ply\nformat binary_little_endian 1.0\nelement vertex {len(m.V)}\nproperty float x\nproperty float y\n"
                 f"property float z\nelement face {len(m.F)}\nproperty list uchar int vertex_indices\nend_header\n".encode())
        fh.write(m.V.astype("<f4").tobytes())
        rec = np.zeros(len(m.F), dtype=[("n", "u1"), ("i", "<i4", 3)])
        rec["n"] = 3; rec["i"] = m.F
        fh.write(rec.tobytes())


def _write_stl(m: Mesh, path: Path):
    N, _ = m.face_normals()
    rec = np.zeros(len(m.F), dtype=[("n", "<f4", 3), ("v", "<f4", 9), ("a", "<u2")])
    rec["n"] = N; rec["v"] = m.V[m.F].reshape(-1, 9)
    with open(path, "wb") as fh:
        fh.write(b"HORUS STL".ljust(80, b" "))
        fh.write(np.uint32(len(m.F)).tobytes())
        fh.write(rec.tobytes())


def export_raster(job: Job, pid: str, opts: dict) -> dict:
    """kind ortho|dsm|dtm; format tif|jpg|png; crop (AOI); max_px (downscale)."""
    d = projects.project_dir(pid)
    p = projects.load(pid)
    frame = Frame.from_dict(p["frame"])
    kind = opts.get("kind", "ortho")
    info = (p.get("rasters") or {}).get(kind)
    if not info:
        raise RuntimeError("no_raster")
    fmt = opts.get("format", "tif")
    out_dir = d / "exports"
    out_dir.mkdir(exist_ok=True)
    name = _safe(f"{p['name']}_{kind}_{time.strftime('%Y%m%d_%H%M')}")
    b = info["bounds"]
    if opts.get("crop", True) and p.get("aoi"):
        a = np.array([frame.wgs_to_local(x[0], x[1]) for x in p["aoi"]])
        m = float(opts.get("crop_buffer", 5))
        b = [max(b[0], a[:, 0].min() - m), max(b[1], a[:, 1].min() - m), min(b[2], a[:, 0].max() + m),
             min(b[3], a[:, 1].max() + m)]
    px = info["px"]
    maxpx = int(opts.get("max_px", 0) or 0)
    if maxpx and max(b[2] - b[0], b[3] - b[1]) / px > maxpx:
        px = max(b[2] - b[0], b[3] - b[1]) / maxpx
    job.update(progress=10, stage="read")
    import rasterio
    from rasterio.transform import from_origin
    bands = None if kind == "ortho" else [1]
    arr, A, nodata = ortho.read_local(info, frame, b, px, bands=[1, 2, 3, 4] if (kind == "ortho" and info["count"] >= 4) else bands)
    job.update(progress=60, stage="write")
    if fmt == "tif":
        path = out_dir / f"{name}.tif"
        prof = {"driver": "GTiff", "width": arr.shape[2], "height": arr.shape[1], "count": arr.shape[0],
                "dtype": arr.dtype, "crs": f"EPSG:{frame.epsg}", "transform": from_origin(b[0] + frame.e0, b[3] + frame.n0, px, px),
                "compress": "deflate", "tiled": True}
        if nodata is not None and kind != "ortho":
            prof["nodata"] = nodata
        with rasterio.open(path, "w", **prof) as ds:
            ds.write(arr)
        return {"file": path.name}
    if kind != "ortho":
        raise RuntimeError("format_not_supported")
    rgb = np.moveaxis(np.clip(arr[:3], 0, 255).astype(np.uint8), 0, -1)
    zpath = out_dir / f"{name}.zip"
    ext = "jpg" if fmt == "jpg" else "png"
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        bio = io.BytesIO()
        Image.fromarray(rgb).save(bio, "JPEG" if ext == "jpg" else "PNG", quality=92)
        z.writestr(f"{name}.{ext}", bio.getvalue())
        world = f"{px:.6f}\n0\n0\n{-px:.6f}\n{b[0] + frame.e0 + px / 2:.4f}\n{b[3] + frame.n0 - px / 2:.4f}\n"
        z.writestr(f"{name}.{'jgw' if ext == 'jpg' else 'pgw'}", world)
        from pyproj import CRS
        z.writestr(f"{name}.prj", CRS.from_epsg(frame.epsg).to_wkt("WKT1_ESRI"))
        z.writestr("georeference.txt", _georef_txt(frame, "z") + f"Pixel size: {px:.4f} m\n")
    return {"file": zpath.name}


def export_layout(pid: str, layout: dict, fmt: str) -> dict:
    """layout: {"modules": [{"id", "formation", "corners": [[x,y,z]*4], "power": W}], "surfaces": [...],
    "buildings": [{"footprint": [[x,y]...]}]}. fmt dxf|geojson|csv."""
    d = projects.project_dir(pid)
    p = projects.load(pid)
    frame = Frame.from_dict(p["frame"]) if p.get("frame") else Frame.from_latlon(p["location"]["lat"], p["location"]["lon"])
    out_dir = d / "exports"
    out_dir.mkdir(exist_ok=True)
    name = _safe(f"{p['name']}_layout_{time.strftime('%Y%m%d_%H%M')}")
    mods = layout.get("modules", [])
    if fmt == "csv":
        lines = ["id;formation;x_m;y_m;z_m;easting;northing;tilt_deg;azimuth_deg;power_w"]
        for m in mods:
            c = np.mean(np.array(m["corners"], float), 0)
            lines.append(f"{m.get('id')};{m.get('formation')};{c[0]:.3f};{c[1]:.3f};{c[2]:.3f};{c[0] + frame.e0:.3f};"
                         f"{c[1] + frame.n0:.3f};{m.get('tilt', 0):.1f};{m.get('azimuth', 0):.1f};{m.get('power', 0)}")
        path = out_dir / f"{name}.csv"
        path.write_text("\n".join(lines), encoding="utf-8-sig")
    elif fmt == "geojson":
        feats = []
        for m in mods:
            ring = []
            for x, y, *_ in m["corners"] + [m["corners"][0]]:
                lat, lon = frame.local_to_wgs(x, y)
                ring.append([round(lon, 8), round(lat, 8)])
            feats.append({"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [ring]},
                          "properties": {k: m.get(k) for k in ("id", "formation", "tilt", "azimuth", "power")}})
        path = out_dir / f"{name}.geojson"
        path.write_text(json.dumps({"type": "FeatureCollection", "features": feats}), encoding="utf-8")
    elif fmt == "dxf":
        path = out_dir / f"{name}.dxf"
        path.write_text(_dxf(layout, frame, bool(layout.get("utm", True))), encoding="ascii", errors="replace")
    else:
        raise ValueError("format")
    return {"file": path.name}


def _dxf(layout: dict, frame: Frame, utm: bool) -> str:
    """Minimal DXF R12: layers MODULES, SURFACES, BUILDINGS, OBSTACLES as closed 3D polylines."""
    ox, oy = (frame.e0, frame.n0) if utm else (0.0, 0.0)
    out = ["0", "SECTION", "2", "TABLES", "0", "TABLE", "2", "LAYER", "70", "4"]
    for name, col in (("MODULES", 5), ("SURFACES", 3), ("BUILDINGS", 7), ("OBSTACLES", 1)):
        out += ["0", "LAYER", "2", name, "70", "0", "62", str(col), "6", "CONTINUOUS"]
    out += ["0", "ENDTAB", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES"]

    def poly(layer, pts):
        nonlocal out
        out += ["0", "POLYLINE", "8", layer, "66", "1", "70", "9", "10", "0", "20", "0", "30", "0"]
        for pt in pts:
            x, y = pt[0], pt[1]
            z = pt[2] if len(pt) > 2 else 0.0
            out += ["0", "VERTEX", "8", layer, "10", f"{x + ox:.3f}", "20", f"{y + oy:.3f}", "30", f"{z:.3f}", "70", "32"]
        out += ["0", "SEQEND", "8", layer]
    for m in layout.get("modules", []):
        poly("MODULES", m["corners"])
    for s in layout.get("surfaces", []):
        poly("SURFACES", s["outline"])
    for b in layout.get("buildings", []):
        poly("BUILDINGS", b["footprint"])
    for o in layout.get("obstacles", []):
        poly("OBSTACLES", o["outline"])
    out += ["0", "ENDSEC", "0", "EOF"]
    return "\n".join(out) + "\n"
