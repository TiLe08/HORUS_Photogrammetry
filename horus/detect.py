"""Automatic detection of PV-relevant surfaces on the photogrammetric mesh:
roofs (pitched and flat), facades, open fields and paved areas.
Region growing over edge-adjacent faces with similar normals, plane fitting, classification by
tilt, height above ground and colour (excess-green index). Results are editable in the planner."""
from __future__ import annotations
import math, uuid
import numpy as np
import scipy.sparse as sp
from shapely.geometry import Polygon, MultiPolygon
from shapely.ops import unary_union
from .mesh import Mesh
from .meshops import fit_plane

CLASSES = ("roof", "flat_roof", "facade", "field", "paved", "other")


def plane_basis(n: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """u horizontal (along the strike), v up the slope. For vertical facades v points up."""
    z = np.array([0.0, 0.0, 1.0])
    u = np.cross(z, n)
    if np.linalg.norm(u) < 1e-6:
        u = np.array([1.0, 0.0, 0.0])
    u /= np.linalg.norm(u)
    v = np.cross(n, u)
    return u, v / np.linalg.norm(v)


def ground_grid(mesh: Mesh, cell: float = 2.0, win: int = 7):
    """Estimate terrain heights without a DTM: lowest point per cell, then a morphological opening."""
    from scipy import ndimage
    x0, y0 = mesh.V[:, 0].min(), mesh.V[:, 1].min()
    ix = ((mesh.V[:, 0] - x0) / cell).astype(int)
    iy = ((mesh.V[:, 1] - y0) / cell).astype(int)
    g = np.full((iy.max() + 1, ix.max() + 1), np.inf)
    np.minimum.at(g, (iy, ix), mesh.V[:, 2])
    fill = np.isinf(g)
    if fill.all():
        return lambda x, y: np.zeros_like(x)
    if fill.any():
        _, (a, b) = ndimage.distance_transform_edt(fill, return_indices=True)
        g = g[a, b]
    g = ndimage.grey_opening(g, size=(win, win))
    g = ndimage.uniform_filter(g, 3)

    def h(x, y):
        cx = np.clip(((x - x0) / cell).astype(int), 0, g.shape[1] - 1)
        cy = np.clip(((y - y0) / cell).astype(int), 0, g.shape[0] - 1)
        return g[cy, cx]
    return h


def face_adjacency(F: np.ndarray, nV: int):
    E = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
    E.sort(1)
    fid = np.tile(np.arange(len(F)), 3)
    key = E[:, 0].astype(np.int64) * nV + E[:, 1]
    order = np.argsort(key, kind="stable")
    k = key[order]
    same = np.nonzero(k[1:] == k[:-1])[0]
    return fid[order][same], fid[order][same + 1]


def detect(mesh: Mesh, ground=None, color_fn=None, convergence: float = 0.0, params: dict | None = None,
           progress=None) -> list[dict]:
    P = {"angle": 10.0, "min_roof": 6.0, "min_facade": 6.0, "min_field": 150.0, "min_height": 2.2,
         "plane_tol": 0.12, "simplify": 0.25} | (params or {})
    N, A = mesh.face_normals()
    C = mesh.V[mesh.F].mean(1)
    if progress:
        progress(5, "adjacency")
    fa, fb = face_adjacency(mesh.F, len(mesh.V))
    cosang = (N[fa] * N[fb]).sum(1)
    ok = cosang > math.cos(math.radians(P["angle"]))
    n = len(mesh.F)
    G = sp.coo_matrix((np.ones(ok.sum()), (fa[ok], fb[ok])), shape=(n, n))
    ncomp, lab = sp.csgraph.connected_components(G, directed=False)
    area = np.bincount(lab, weights=A, minlength=ncomp)
    if progress:
        progress(25, "ground")
    gfun = ground or ground_grid(mesh)
    hag = C[:, 2] - gfun(C[:, 0], C[:, 1])
    big = np.nonzero(area >= min(P["min_roof"], P["min_facade"]))[0]
    order = np.argsort(lab, kind="stable")
    bounds = np.searchsorted(lab[order], np.arange(ncomp + 1))
    segs = []
    for k, c in enumerate(big):
        if progress and k % 50 == 0:
            progress(30 + 50 * k / max(1, len(big)), "segments")
        fi = order[bounds[c]:bounds[c + 1]]
        seg = _make_segment(mesh, fi, N, A, C, hag, P, color_fn, convergence)
        if seg:
            segs.append(seg)
    if progress:
        progress(85, "merge")
    segs = _merge_coplanar(segs, P)
    for s in segs:
        s.pop("_poly2d", None)
        s.pop("_faces", None)
    segs.sort(key=lambda s: -s["area"])
    return segs


def _make_segment(mesh, fi, N, A, C, hag, P, color_fn, convergence):
    w = A[fi]
    tot = float(w.sum())
    nmean = (N[fi] * w[:, None]).sum(0)
    if np.linalg.norm(nmean) < 1e-9:
        return None
    nmean /= np.linalg.norm(nmean)
    tilt = math.degrees(math.acos(min(1.0, abs(nmean[2]))))
    h = float(np.average(hag[fi], weights=w))
    zspan = float(C[fi, 2].max() - C[fi, 2].min())
    if tilt > 70:
        cls = "facade" if (tot >= P["min_facade"] and zspan > 1.5) else None
    elif h >= P["min_height"]:
        cls = ("flat_roof" if tilt < 7 else "roof") if (tot >= P["min_roof"] and tilt <= 65) else None
    elif h < 1.0 and tilt < 25 and tot >= P["min_field"]:
        cls = "field"
    else:
        cls = None
    if cls is None:
        return None
    pts = C[fi]
    planar = 1.0
    if cls != "field":
        try:
            n, d, inl = fit_plane(pts, iters=60, tol=P["plane_tol"])
        except ValueError:
            return None
        if inl.mean() < 0.6:
            return None          # not planar enough: tree crowns, clutter
        planar = float(inl.mean())
        fi = fi[inl]
        if A[fi].sum() < (P["min_facade"] if cls == "facade" else P["min_roof"]):
            return None
    else:
        n = nmean if nmean[2] > 0 else -nmean
        d = -float(n @ pts.mean(0))
    if cls == "facade":
        if N[fi].mean(0) @ n < 0:
            n, d = -n, -d
    elif n[2] < 0:
        n, d = -n, -d
    if cls == "facade":
        n[2] = 0.0
        n /= max(np.linalg.norm(n), 1e-9)
        d = -float(n @ C[fi].mean(0))
    rgb = None
    if color_fn is not None:
        try:
            sub = C[fi][:: max(1, len(fi) // 400)]
            rgb = color_fn(sub)
        except Exception:
            rgb = None
    if rgb is not None and len(rgb):
        r, g, b = (rgb.astype(float) / 255).mean(0)
        exg = 2 * g - r - b
        sat = max(r, g, b) - min(r, g, b)
        if cls in ("roof", "flat_roof") and exg > 0.12 and planar < 0.8:
            return None          # tree canopy that happened to be planar
        if cls == "field" and exg < 0.02 and sat < 0.08:
            cls = "paved"
    u, v = plane_basis(n)
    origin = C[fi].mean(0)
    origin = origin - (origin @ n + d) * n
    tri = mesh.V[mesh.F[fi]] - origin
    tu, tv = tri @ u, tri @ v
    polys = [Polygon(np.stack([tu[i], tv[i]], 1)) for i in range(len(fi))]
    polys = [p for p in polys if p.is_valid and p.area > 1e-6]
    if not polys:
        return None
    shape = unary_union(polys).buffer(0.05, join_style=2).buffer(-0.05, join_style=2)
    if isinstance(shape, MultiPolygon):
        shape = max(shape.geoms, key=lambda g: g.area)
    if shape.is_empty or shape.area < 1:
        return None
    shape = shape.simplify(P["simplify"], preserve_topology=True)
    mrr = shape.minimum_rotated_rectangle
    if mrr.area > 0 and shape.area / mrr.area > 0.93 and cls != "field":
        shape = mrr
    return _seg_dict(cls, n, origin, u, v, shape, convergence, fi, source="auto")


def _seg_dict(cls, n, origin, u, v, shape, convergence, fi=None, source="auto"):
    ext = np.array(shape.exterior.coords)[:-1]
    holes = [np.array(h.coords)[:-1] for h in shape.interiors if Polygon(h).area > 0.5]
    to3 = lambda a: (origin + a[:, :1] * u + a[:, 1:2] * v).round(3).tolist()
    tilt = math.degrees(math.acos(min(1.0, abs(float(n[2])))))
    az_grid = math.degrees(math.atan2(n[0], n[1])) % 360 if tilt > 0.5 else 180.0
    s = {"id": "s" + uuid.uuid4().hex[:8], "cls": cls, "source": source,
         "normal": [round(float(x), 5) for x in n], "origin": [round(float(x), 3) for x in origin],
         "u": [round(float(x), 5) for x in u], "v": [round(float(x), 5) for x in v],
         "outline": to3(ext), "holes": [to3(h) for h in holes],
         "area": round(float(shape.area), 2), "tilt": round(tilt, 1),
         "azimuth": round((az_grid + convergence) % 360, 1), "_poly2d": shape}
    if fi is not None:
        s["_faces"] = fi
        s["faces"] = int(len(fi))
    return s


def _merge_coplanar(segs, P):
    """Merge neighbouring segments that lie in the same plane (split by noise or seams)."""
    merged = True
    while merged:
        merged = False
        for i in range(len(segs)):
            for j in range(i + 1, len(segs)):
                a, b = segs[i], segs[j]
                if a["cls"] != b["cls"] or a["cls"] == "field":
                    continue
                na, nb = np.array(a["normal"]), np.array(b["normal"])
                if na @ nb < math.cos(math.radians(5)):
                    continue
                if abs((np.array(b["origin"]) - np.array(a["origin"])) @ na) > 0.3:
                    continue
                # polygons in a's plane coordinates
                ua, va, oa = np.array(a["u"]), np.array(a["v"]), np.array(a["origin"])
                ob = np.array(b["outline"]) - oa
                pb = Polygon(np.stack([ob @ ua, ob @ va], 1))
                pa = a["_poly2d"]
                if not pb.is_valid or pa.distance(pb) > 0.4:
                    continue
                shape = unary_union([pa, pb]).buffer(0.3, join_style=2).buffer(-0.3, join_style=2)
                if isinstance(shape, MultiPolygon):
                    continue
                n = na * a["area"] + nb * b["area"]
                n /= np.linalg.norm(n)
                fi = np.concatenate([a.get("_faces", np.zeros(0, int)), b.get("_faces", np.zeros(0, int))])
                ns = _seg_dict(a["cls"], n, oa, ua, va, shape.simplify(P["simplify"]), 0.0, fi)
                ns["azimuth"] = a["azimuth"] if a["area"] >= b["area"] else b["azimuth"]
                segs[i] = ns
                segs.pop(j)
                merged = True
                break
            if merged:
                break
    return segs


def surface_from_points(pts: np.ndarray, outline_xy: np.ndarray, cls: str, convergence: float = 0.0) -> dict:
    """Manual surface: plane fitted to mesh points sampled inside a polygon drawn in the top view."""
    n, d, _ = fit_plane(pts, iters=150, tol=0.1)
    u, v = plane_basis(n)
    # lift the drawn outline vertically onto the plane
    z = -(n[0] * outline_xy[:, 0] + n[1] * outline_xy[:, 1] + d) / max(n[2], 1e-6)
    P3 = np.column_stack([outline_xy, z])
    origin = P3.mean(0)
    loc = P3 - origin
    shape = Polygon(np.stack([loc @ u, loc @ v], 1)).buffer(0)
    s = _seg_dict(cls, n, origin, u, v, shape, convergence, None, source="manual")
    s.pop("_poly2d", None)
    return s


# ---- raster-based detection (DSM / DTM / orthophoto), the default --------------------------------
def detect_raster(dsm: np.ndarray, dtm: np.ndarray, rgb: np.ndarray | None, x0: float, y1: float, px: float,
                  convergence: float = 0.0, params: dict | None = None, progress=None,
                  valid: np.ndarray | None = None) -> list[dict]:
    """dsm, dtm: (h, w) local heights; rgb: (h, w, 3) uint8 orthophoto on the same grid; x0, y1 top-left
    corner, px pixel size. Returns roof planes (with superstructures as obstacles), facades and open areas."""
    from scipy import ndimage
    import rasterio.features
    from rasterio.transform import Affine
    P = {"min_height": 2.0, "min_building": 12.0, "min_plane": 4.0, "plane_tol": 0.12, "veg_exg": 0.09,
         "min_field": 150.0, "max_field_slope": 15.0, "min_obstacle": 0.25, "obstacle_height": 0.3,
         "simplify": 0.25, "facade_min_len": 2.5} | (params or {})
    T = Affine(px, 0, x0, 0, -px, y1)
    h, w = dsm.shape
    ndsm = dsm - dtm
    pix_area = px * px
    exg = None
    if rgb is not None:
        f = rgb.astype(np.float32) / 255
        s = f.sum(2) + 1e-6
        exg = (2 * f[..., 1] - f[..., 0] - f[..., 2]) / np.maximum(s / 3, 0.15) / 3
        exg = ndimage.uniform_filter(exg, 3)
    sm = ndimage.gaussian_filter(dsm, 1.0)
    gy, gx = np.gradient(sm, px)
    slope = np.degrees(np.arctan(np.hypot(gx, gy)))
    rough = ndimage.generic_filter(dsm, np.std, size=3) if dsm.size < 4e6 else np.abs(dsm - ndimage.median_filter(dsm, 3))
    veg = np.zeros_like(dsm, bool)
    if exg is not None:
        veg = exg > P["veg_exg"]
    if valid is None:
        valid = np.ones_like(dsm, bool)
    if rgb is not None:
        valid = valid & (rgb.max(2) > 0)
    valid = ndimage.binary_erosion(valid, iterations=max(1, int(1.0 / px)))
    if progress:
        progress(15, "buildings")
    elevated = (ndsm > P["min_height"]) & ~veg & valid
    elevated = ndimage.binary_opening(elevated, iterations=max(1, int(0.6 / px)))
    # hysteresis: grow the building footprints down to low eaves (0.8 m) without bridging to vegetation
    low_part = (ndsm > 0.8) & ~veg & valid
    seeds_lab, _ = ndimage.label(low_part)
    keep_ids = np.unique(seeds_lab[elevated])
    elevated = np.isin(seeds_lab, keep_ids[keep_ids > 0])
    elevated = ndimage.binary_opening(elevated, iterations=max(1, int(0.6 / px)))
    elevated = ndimage.binary_fill_holes(elevated)
    lab, nlab = ndimage.label(elevated)
    sizes = ndimage.sum(np.ones_like(lab), lab, np.arange(1, nlab + 1)) * pix_area
    segs = []
    X = x0 + (np.arange(w) + 0.5) * px
    Y = y1 - (np.arange(h) + 0.5) * px
    slices = ndimage.find_objects(lab)
    rng = np.random.default_rng(7)
    for bi in range(nlab):
        if sizes[bi] < P["min_building"]:
            continue
        if progress and bi % 10 == 0:
            progress(15 + 55 * bi / max(1, nlab), "roofs")
        sl = slices[bi]
        sl = (slice(max(0, sl[0].start - 2), min(h, sl[0].stop + 2)), slice(max(0, sl[1].start - 2), min(w, sl[1].stop + 2)))
        mask = lab[sl] == bi + 1
        z = dsm[sl]
        xx, yy = np.meshgrid(X[sl[1]], Y[sl[0]])
        remaining = mask.copy()
        planes = []
        min_plane = max(P["min_plane"], 0.08 * float(mask.sum()) * pix_area)
        for _ in range(14):
            idx = np.nonzero(remaining.ravel())[0]
            if len(idx) * pix_area < min_plane:
                break
            pts = np.stack([xx.ravel()[idx], yy.ravel()[idx], z.ravel()[idx]], 1)
            sub = pts[rng.choice(len(pts), min(len(pts), 4000), replace=False)]
            try:
                n, d, _ = fit_plane(sub, iters=150, tol=P["plane_tol"], rng=rng)
            except ValueError:
                break
            inl_all = np.zeros(mask.size, bool)
            inl_all[idx] = np.abs(pts @ n + d) < P["plane_tol"] * 1.5
            inl = inl_all.reshape(mask.shape)
            inl = ndimage.binary_opening(inl, iterations=1) & remaining
            l2, n2 = ndimage.label(inl)
            if n2 == 0:
                break
            cnt = ndimage.sum(np.ones_like(l2), l2, np.arange(1, n2 + 1))
            k = int(np.argmax(cnt)) + 1
            region = ndimage.binary_closing(l2 == k, iterations=2) & mask
            if region.sum() * pix_area < min_plane:
                remaining &= ~(l2 == k)
                if remaining.sum() * pix_area < min_plane:
                    break
                continue
            # refit on the region
            ri = np.nonzero(region.ravel())[0]
            rp = np.stack([xx.ravel()[ri], yy.ravel()[ri], z.ravel()[ri]], 1)
            n, d, _ = fit_plane(rp[rng.choice(len(rp), min(len(rp), 3000), replace=False)], iters=60,
                                tol=P["plane_tol"], rng=rng)
            planes.append((n, d, region))
            remaining &= ~region
        if not planes:
            continue
        # merge near-identical planes (noise splits one roof face into several RANSAC models)
        merged = []
        for n, d, region in sorted(planes, key=lambda t: -t[2].sum()):
            c = np.array([xx[region].mean(), yy[region].mean()])
            for m in merged:
                zc_a = -(m[0][0] * c[0] + m[0][1] * c[1] + m[1]) / m[0][2]
                zc_b = -(n[0] * c[0] + n[1] * c[1] + d) / n[2]
                if m[0] @ n > math.cos(math.radians(8)) and abs(zc_a - zc_b) < 0.3:
                    m[2] |= region
                    break
            else:
                merged.append([n, d, region.copy()])
        planes = []
        for n, d, region in merged:
            ri = np.nonzero(region.ravel())[0]
            rp = np.stack([xx.ravel()[ri], yy.ravel()[ri], z.ravel()[ri]], 1)
            n, d, _ = fit_plane(rp[rng.choice(len(rp), min(len(rp), 3000), replace=False)], iters=80,
                                tol=P["plane_tol"], rng=rng)
            planes.append((n, d, region))
        # assign every footprint pixel to its best plane -> clean partition along ridges and valleys
        res = np.stack([np.abs(z - (-(n[0] * xx + n[1] * yy + d) / n[2])) for n, d, _ in planes])
        best = res.argmin(0)
        bestres = res.min(0)
        assign = np.where(mask & (bestres < 0.45), best + 1, 0)
        if assign.max() > 0:
            assign = ndimage.median_filter(assign, size=5) * mask
            # keep only the largest connected piece per plane, give the crumbs to their neighbours
            for k in range(1, len(planes) + 1):
                lk, nk = ndimage.label(assign == k)
                if nk > 1:
                    cnt = ndimage.sum(np.ones_like(lk), lk, np.arange(1, nk + 1))
                    assign[(lk > 0) & (lk != int(np.argmax(cnt)) + 1)] = 0
            hole = mask & (assign == 0) & (bestres < 0.45)
            if hole.any():
                _, (ia, ib) = ndimage.distance_transform_edt(assign == 0, return_indices=True)
                assign = np.where(hole, assign[ia, ib], assign)
        sub_T = T * Affine.translation(sl[1].start, sl[0].start)
        from shapely.geometry import shape as shp
        fshapes = [shp(sh) for sh, v in rasterio.features.shapes(mask.astype(np.uint8), mask=mask, transform=sub_T) if v == 1]
        footprint = max(fshapes, key=lambda g: g.area).buffer(px * 0.5, join_style=2) if fshapes else None
        if footprint is not None:
            mrr = footprint.minimum_rotated_rectangle
            footprint = mrr if footprint.area / max(mrr.area, 1e-6) > 0.85 else footprint.simplify(0.4)
        above_any = mask & (bestres >= 0.45)
        for k, (n, d, _) in enumerate(planes):
            region = assign == k + 1
            if region.sum() * pix_area < P["min_plane"]:
                continue
            tilt = math.degrees(math.acos(min(1.0, abs(n[2]))))
            if tilt > 65:
                continue
            cls = "flat_roof" if tilt < 7 else "roof"
            shapes = [shp(sh) for sh, v in rasterio.features.shapes(region.astype(np.uint8), mask=region,
                      transform=sub_T) if v == 1]
            if not shapes:
                continue
            poly = max(shapes, key=lambda g: g.area).buffer(px * 0.6, join_style=2)
            if footprint is not None:
                poly = poly.intersection(footprint)
            poly = poly.simplify(P["simplify"], preserve_topology=True)
            if isinstance(poly, MultiPolygon):
                poly = max(poly.geoms, key=lambda g: g.area)
            if poly.is_empty or poly.geom_type != "Polygon":
                continue
            mrr = poly.minimum_rotated_rectangle
            if mrr.area > 0 and poly.area / mrr.area > 0.9:
                poly = mrr
            # superstructures (chimneys, dormers, skylights): pixels near this plane that stick out above it
            obstacles = []
            above = (z - (-(n[0] * xx + n[1] * yy + d) / n[2]))
            near = ndimage.binary_dilation(region, iterations=max(1, int(0.5 / px)))
            cand = near & mask & (above > P["obstacle_height"]) & (above_any | (assign == k + 1))
            lo_lab, nlo = ndimage.label(cand)
            for oi in range(1, nlo + 1):
                om = lo_lab == oi
                if om.sum() * pix_area < P["min_obstacle"]:
                    continue
                os_ = [shp(sh) for sh, v in rasterio.features.shapes(om.astype(np.uint8), mask=om, transform=sub_T) if v == 1]
                if os_:
                    op = max(os_, key=lambda g: g.area).minimum_rotated_rectangle
                    if op.intersection(poly).area < 0.5 * op.area:
                        continue
                    obstacles.append({"outline_xy": np.array(op.exterior.coords)[:-1].round(3).tolist(),
                                      "height": round(float(np.percentile(above[om], 90)), 2)})
            seg = _plane_seg(cls, n, d, poly, convergence)
            if seg:
                seg["obstacles"] = obstacles
                seg["building"] = int(bi)
                segs.append(seg)
        # facades along the building outline
        segs += _facades(mask, dtm[sl], z, sub_T, px, P, bi, convergence, footprint)
    if progress:
        progress(75, "fields")
    low = (ndsm < 0.6) & (slope < P["max_field_slope"]) & (rough < 0.15) & valid
    low = ndimage.binary_opening(low, iterations=max(1, int(1.0 / px)))
    from shapely.geometry import shape as shp
    for kind, m in (("field", low & (veg | (exg is None))), ("paved", low & ~veg) if exg is not None else ("", None)):
        if m is None or not kind:
            continue
        m = ndimage.binary_opening(m, iterations=max(1, int(1.5 / px)))
        l3, n3 = ndimage.label(m)
        if n3 == 0:
            continue
        cnt = ndimage.sum(np.ones_like(l3), l3, np.arange(1, n3 + 1)) * pix_area
        for k in np.nonzero(cnt >= P["min_field"])[0]:
            region = l3 == k + 1
            shapes = [shp(s) for s, v in rasterio.features.shapes(region.astype(np.uint8), mask=region, transform=T) if v == 1]
            if not shapes:
                continue
            poly = max(shapes, key=lambda g: g.area).simplify(max(0.5, px * 3), preserve_topology=True)
            if poly.area < P["min_field"]:
                continue
            ri = np.nonzero(region.ravel())[0]
            sub = ri[rng.choice(len(ri), min(len(ri), 3000), replace=False)]
            pts = np.stack([np.tile(X, h)[sub], np.repeat(Y, w)[sub], dtm.ravel()[sub]], 1)
            c = pts.mean(0)
            _, _, vt = np.linalg.svd(pts - c, full_matrices=False)
            nn = vt[2] if vt[2][2] > 0 else -vt[2]
            seg = _plane_seg(kind, nn, -float(nn @ c), poly, convergence)
            if seg:
                seg["terrain"] = True
                segs.append(seg)
    if progress:
        progress(95, "done")
    segs.sort(key=lambda s: (CLASSES.index(s["cls"]), -s["area"]))
    return segs


def _plane_seg(cls, n, d, poly_xy, convergence):
    """Surface from a plane and a top-view polygon (lifted vertically onto the plane)."""
    n = np.asarray(n, float)
    if n[2] < 0:
        n, d = -n, -d
    if abs(n[2]) < 1e-3:
        return None
    if poly_xy.is_empty or poly_xy.area < 0.5:
        return None
    lift = lambda a: np.column_stack([a, -(n[0] * a[:, 0] + n[1] * a[:, 1] + d) / n[2]])
    ext = lift(np.array(poly_xy.exterior.coords)[:-1])
    u, v = plane_basis(n)
    origin = ext.mean(0)
    loc = ext - origin
    holes = []
    for hl in poly_xy.interiors:
        hp = Polygon(hl)
        if hp.area > 0.5:
            holes.append(lift(np.array(hl.coords)[:-1]) - origin)
    shape = Polygon(np.stack([loc @ u, loc @ v], 1), [np.stack([hh @ u, hh @ v], 1) for hh in holes]).buffer(0)
    if isinstance(shape, MultiPolygon):
        shape = max(shape.geoms, key=lambda g: g.area)
    s = _seg_dict(cls, n, origin, u, v, shape, convergence)
    s.pop("_poly2d", None)
    s["footprint_area"] = round(float(poly_xy.area), 2)
    return s


def _facades(mask, dtm, dsm, T, px, P, bi, convergence, footprint=None):
    """Vertical facade surfaces along the simplified outline of a building mask."""
    import rasterio.features
    from scipy import ndimage
    from shapely.geometry import shape as shp
    out = []
    if footprint is not None:
        poly = footprint
    else:
        shapes = [shp(s) for s, v in rasterio.features.shapes(mask.astype(np.uint8), mask=mask, transform=T) if v == 1]
        if not shapes:
            return out
        poly = max(shapes, key=lambda g: g.area).simplify(0.6, preserve_topology=True)
    if isinstance(poly, MultiPolygon):
        poly = max(poly.geoms, key=lambda g: g.area)
    ring = np.array(poly.exterior.coords)
    if Polygon(ring).exterior.is_ccw is False:
        ring = ring[::-1]
    inv = ~T
    inner = ndimage.binary_erosion(mask, iterations=max(1, int(0.6 / px)))
    hz, wz = mask.shape
    for a, b in zip(ring[:-1], ring[1:]):
        L = float(np.hypot(*(b - a)))
        if L < P["facade_min_len"]:
            continue
        t = (b - a) / L
        nrm = np.array([t[1], -t[0]])          # outward for a counter-clockwise ring
        samples = a + np.outer(np.linspace(0.1, 0.9, 9), b - a)
        base, top = [], []
        for s in samples:
            ci, ri = inv * (s - nrm * 0.8)       # inside the building
            co, ro = inv * (s + nrm * 0.8)       # outside on the ground
            ci, ri, co, ro = int(ci), int(ri), int(co), int(ro)
            if 0 <= ri < hz and 0 <= ci < wz and inner[ri, ci]:
                top.append(dsm[ri, ci])
            if 0 <= ro < hz and 0 <= co < wz:
                base.append(dtm[ro, co])
        if len(top) < 3 or not base:
            continue
        z0, z1 = float(np.median(base)), float(np.percentile(top, 20))
        if z1 - z0 < 2.0:
            continue
        n3 = np.array([nrm[0], nrm[1], 0.0])
        u = np.array([t[0], t[1], 0.0])
        v = np.array([0.0, 0.0, 1.0])
        origin = np.array([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (z0 + z1) / 2])
        hl, hh = L / 2, (z1 - z0) / 2
        shape = Polygon([(-hl, -hh), (hl, -hh), (hl, hh), (-hl, hh)])
        s = _seg_dict("facade", n3, origin, u, v, shape, convergence)
        s.pop("_poly2d", None)
        s["building"] = int(bi)
        out.append(s)
    return out
