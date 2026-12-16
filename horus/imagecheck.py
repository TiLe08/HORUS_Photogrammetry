"""Image checker: finds drone photos that will probably hurt the reconstruction or add nothing.

Each image gets a list of findings with a severity:
  "bad"  - likely to cause problems (blurry, badly exposed, horizon/sky, isolated, foreign camera)
  "info" - adds little new data (takeoff/landing, near-duplicate, much more overlap than needed, outside area)
Nothing is removed automatically; the user reviews the findings and excludes what they agree with.
"""
from __future__ import annotations
import math, os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
from PIL import Image, ImageOps

from . import projects
from .jobs import Job

ANALYSE_PX = 1600


def analyse_pixels(path: Path) -> dict:
    """Sharpness (variance of the Laplacian) and exposure statistics on a ~1024 px version of the image."""
    with Image.open(path) as im:
        im.draft("L", (ANALYSE_PX * 2, ANALYSE_PX * 2))
        im = ImageOps.exif_transpose(im).convert("L")
        im.thumbnail((ANALYSE_PX, ANALYSE_PX))
        a = np.asarray(im, np.float32)
    lap = a[1:-1, 1:-1] * -4 + a[:-2, 1:-1] + a[2:, 1:-1] + a[1:-1, :-2] + a[1:-1, 2:]
    # sharpness per tile: the median of the sharpest tiles is robust against water, fields, sky
    h, w = lap.shape
    th, tw = h // 4, w // 4
    tiles = [float(lap[y:y + th, x:x + tw].var()) for y in range(0, th * 4, th) for x in range(0, tw * 4, tw)]
    tiles.sort()
    return {"sharp": round(float(np.median(tiles[len(tiles) // 2:])), 2),
            "mean": round(float(a.mean()), 1),
            "dark": round(float((a < 8).mean()), 3), "bright": round(float((a > 247).mean()), 3),
            # sky: bright, low-texture rows at the top of the frame
            "top_flat": round(float(np.abs(lap[: h // 4]).mean() < 1.2 and a[: h // 4].mean() > 140), 0)}


def _poly_area(p) -> float:
    x, y = np.asarray(p).T
    return 0.5 * abs(float(np.dot(x, np.roll(y, 1)) - np.dot(y, np.roll(x, 1))))


def check(job: Job | None, pid: str, opts: dict | None = None) -> dict:
    from shapely.geometry import Polygon, Point
    from shapely.strtree import STRtree
    from .pipeline import image_overview
    opts = opts or {}
    max_overlap = float(opts.get("max_overlap", 0.92))     # forward overlap above this = redundant
    imgs = projects.images(pid)
    ov = image_overview(pid)
    cams = {c["key"]: c for c in ov["cameras"]}
    todo = [i for i in imgs if i.get("lat") is not None and not i.get("missing") and Path(i["path"]).exists()]

    # 1. pixel statistics (cached per image; the file key changes when the file changes)
    def one(i):
        if (i.get("check") or {}).get("px"):
            return i["key"], i["check"]["px"]
        try:
            return i["key"], analyse_pixels(Path(i["path"]))
        except Exception as exc:
            return i["key"], {"error": str(exc)}
    px = {}
    with ThreadPoolExecutor(max_workers=min(6, os.cpu_count() or 4)) as ex:
        for k, (key, r) in enumerate(ex.map(one, todo)):
            px[key] = r
            if job and k % 5 == 0:
                job.update(progress=80 * (k + 1) / max(1, len(todo)), message=f"{k + 1}/{len(todo)}")
    if job:
        job.update(progress=82, message="geometry")

    findings: dict[str, list] = {i["key"]: [] for i in imgs}

    def add(key, code, sev, **kw):
        findings[key].append({"code": code, "sev": sev, **kw})

    # 2. sharpness relative to the overlapping neighbours (they see the same kind of ground, so grass vs.
    #    roofs does not matter; absolute thresholds would depend on the scene and the camera)
    sharp = {k: v["sharp"] for k, v in px.items() if "sharp" in v and k in cams}
    if len(sharp) >= 5:
        sk = list(sharp)
        xy = np.array([[cams[k]["x"], cams[k]["y"]] for k in sk])
        sv = np.array([sharp[k] for k in sk])
        from scipy.spatial import cKDTree
        nn = min(9, len(sk))
        _, idx = cKDTree(xy).query(xy, nn)
        for a, k in enumerate(sk):
            ref = float(np.median(sv[idx[a][1:]]))
            r = sharp[k] / max(ref, 1e-6)
            if r < 0.35:
                add(k, "blurry", "bad", value=round(r * 100))
            elif r < 0.55:
                add(k, "soft", "info", value=round(r * 100))
    for k, v in px.items():
        if "error" in v:
            add(k, "unreadable", "bad", detail=v["error"][:80])
            continue
        if v["bright"] > 0.25 or v["mean"] > 225:
            add(k, "overexposed", "bad", value=round(v["bright"] * 100))
        elif v["dark"] > 0.35 or v["mean"] < 30:
            add(k, "underexposed", "bad", value=round(v["dark"] * 100))

    # 3. camera geometry: horizon/sky, takeoff/landing, foreign camera
    geo = [i for i in imgs if i["key"] in cams]
    alts = np.array([cams[i["key"]]["z"] for i in geo]) if geo else np.zeros(0)
    alt_med = float(np.median(alts)) if len(alts) else 0
    models = {}
    for i in geo:
        models[(i.get("model"), i.get("width"))] = models.get((i.get("model"), i.get("width")), 0) + 1
    main_cam = max(models, key=models.get) if models else None
    for i in geo:
        c = cams[i["key"]]
        pitch = c.get("pitch")
        if pitch is not None and pitch > -15:
            add(i["key"], "horizon", "bad", value=round(pitch))
        elif px.get(i["key"], {}).get("top_flat") and (pitch or -90) > -50:
            add(i["key"], "sky", "bad")
        if alt_med > 15 and c["z"] < max(8.0, 0.4 * alt_med):
            add(i["key"], "low_alt", "info", value=round(c["z"]))
        if main_cam and (i.get("model"), i.get("width")) != main_cam and models[(i.get("model"), i.get("width"))] < 0.1 * len(geo):
            add(i["key"], "other_camera", "bad", detail=f"{i.get('model') or '?'} {i.get('width') or ''}")

    # 4. coverage: isolated images, near duplicates, too much forward overlap, outside the area
    fps = {}
    for i in geo:
        c = cams[i["key"]]
        if c.get("footprint"):
            g = Polygon(c["footprint"])
            if g.is_valid and g.area > 1:
                fps[i["key"]] = g
    keys = list(fps)
    if keys:
        tree = STRtree([fps[k] for k in keys])
        for k in keys:
            g = fps[k]
            best = 0.0
            for j in tree.query(g):
                o = keys[j]
                if o == k:
                    continue
                best = max(best, g.intersection(fps[o]).area / g.area)
                if best > 0.3:
                    break
            if best < 0.3:
                add(k, "isolated", "bad", value=round(best * 100))
    # redundancy along the flight: walk in time order and compare with the last image that was kept
    order = sorted((i for i in geo if i["key"] in fps), key=lambda i: (i.get("time") or "", i["name"]))
    last = None
    for i in order:
        k = i["key"]
        if last is None:
            last = k
            continue
        a, b = cams[last], cams[k]
        same_dir = abs(((a.get("yaw") or 0) - (b.get("yaw") or 0) + 180) % 360 - 180) < 20 and \
            abs((a.get("pitch") or -90) - (b.get("pitch") or -90)) < 10
        d = math.hypot(a["x"] - b["x"], a["y"] - b["y"])
        if same_dir and abs(a["z"] - b["z"]) < 3:
            ov_ab = fps[k].intersection(fps[last]).area / fps[k].area
            if d < 0.5:
                add(k, "duplicate", "info", other=a.get("name") or "", value=round(ov_ab * 100))
                continue
            if ov_ab > max_overlap:
                add(k, "redundant", "info", other=a.get("name") or "", value=round(ov_ab * 100))
                continue
        last = k
    if ov.get("aoi"):
        area = Polygon(ov["aoi"]).buffer(float(opts.get("buffer", 40)))
        for i in geo:
            k = i["key"]
            g = fps.get(k) or Point(cams[k]["x"], cams[k]["y"])
            if not g.intersects(area):
                add(k, "outside", "info")

    # 5. store
    for i in imgs:
        rec = {"flags": findings.get(i["key"], [])}
        if i["key"] in px:
            rec["px"] = px[i["key"]]
        i["check"] = rec
    projects.save_images(pid, imgs)
    summary: dict[str, int] = {}
    for f in findings.values():
        for x in f:
            summary[x["code"]] = summary.get(x["code"], 0) + 1
    flagged = [k for k, f in findings.items() if f]
    return {"checked": len(todo), "flagged": len(flagged), "bad": sum(1 for f in findings.values()
                                                                          if any(x["sev"] == "bad" for x in f)),
            "summary": summary}
