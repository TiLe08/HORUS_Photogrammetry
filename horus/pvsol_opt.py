"""PV*SOL mesh optimiser.

PV*SOL loads at most 500k vertices (Valentin recommend about 200k) and its shading simulation time grows
with the number of triangles. A photogrammetry mesh spends most triangles on grass, trees far away and
noise. HORUS therefore simplifies in zones:
  detail  - within `detail_radius` of the modules / PV surfaces / planned buildings: most of the budget,
            so roof edges, parapets, chimneys and nearby trees keep their shape
  context - up to `context_radius`: buildings and trees that can still cast shade, coarser
  far     - everything further away: a very coarse shell, or removed
Zones are simplified separately with their shared borders locked (pyfqmr preserve_border), so there are
no cracks between them. The same function is used for the preview and the export.
"""
from __future__ import annotations
import numpy as np
from .mesh import Mesh
from .meshops import components

PVSOL_MAX_VERTICES = 500_000
ZONE_COLORS = [[0.30, 0.80, 0.45], [0.30, 0.60, 0.95], [0.55, 0.55, 0.60]]


def defaults() -> dict:
    return {"max_vertices": 200_000, "detail_radius": 10.0, "context_radius": 80.0, "far": "coarse",
            "detail_share": 0.7, "min_part_area": 4.0,
            "planarize": False, "plane_tol": 0.10, "sharpen_edges": True}


# ---- exact planes for detected roofs and facades ------------------------------------------------------
def planarize(V: np.ndarray, F: np.ndarray, surfaces: list, tol: float = 0.10, sharpen: bool = True,
              edges_ok: bool = False) -> tuple:
    """Snap the mesh onto the planes of the detected surfaces, like a CAD model.

    Only vertices within `tol` of a surface plane AND inside its outline move, and only along the plane
    normal. Anything that sticks out further (chimneys, dormers, parapets, vents, snow guards) keeps its
    exact shape and height. Vertices close to two or three planes (ridges, eaves, hips, wall-roof edges)
    go to the intersection line/point (only on the simplified mesh, edges_ok=True, where vertices are far
    apart, so no triangle can fold). Nothing is scaled: roof vertices move only vertically, facade
    vertices only horizontally, by at most 2 x `tol` (default 10 cm).
    Returns (new V, info)."""
    from .meshops import point_in_poly, fit_plane
    tol = float(min(max(tol, 0.01), 0.5))
    V0 = V
    V = V.copy()
    nV = len(V)
    # vertex normals to avoid snapping walls of a chimney onto the roof plane
    a, b, c = (V[F[:, i]] for i in range(3))
    fn = np.cross(b - a, c - a)
    vn = np.zeros_like(V)
    for i in range(3):
        np.add.at(vn, F[:, i], fn)
    vn /= np.maximum(np.linalg.norm(vn, axis=1), 1e-12)[:, None]
    claims: list[list[int]] = [[] for _ in range(nV)]
    planes = []
    for s in surfaces:
        n = np.asarray(s["normal"], float)
        n = n / max(np.linalg.norm(n), 1e-12)
        o = np.asarray(s["origin"], float)
        u = np.asarray(s.get("u") or np.cross(n, [0, 0, 1] if abs(n[2]) < 0.9 else [1, 0, 0]), float)
        u = u / max(np.linalg.norm(u), 1e-12)
        w = np.cross(n, u)
        out = np.asarray(s["outline"], float)
        if len(out) < 3:
            continue
        ost = np.stack([(out - o) @ u, (out - o) @ w], 1)
        lo, hi = ost.min(0) - tol, ost.max(0) + tol
        rel = V - o
        st = np.stack([rel @ u, rel @ w], 1)
        box = (st[:, 0] >= lo[0]) & (st[:, 0] <= hi[0]) & (st[:, 1] >= lo[1]) & (st[:, 1] <= hi[1]) & \
            (np.abs(rel @ n) <= max(0.5, 3 * tol))
        idx = np.nonzero(box)[0]
        if not len(idx):
            continue
        from shapely.geometry import Polygon
        poly = Polygon(ost).buffer(tol)
        if poly.is_empty:
            continue
        ring = np.asarray(poly.exterior.coords if poly.geom_type == "Polygon" else
                          max(poly.geoms, key=lambda g: g.area).exterior.coords)
        inside = point_in_poly(st[idx, 0], st[idx, 1], ring)
        for h in s.get("holes") or []:
            h = np.asarray(h, float)
            if len(h) >= 3:
                hst = np.stack([(h - o) @ u, (h - o) @ w], 1)
                inside &= ~point_in_poly(st[idx, 0], st[idx, 1], hst)
        idx = idx[inside]
        # refit the plane to this mesh (robust, so chimneys and noise do not tilt it); keep the detected
        # plane if the fit disagrees by more than 10 degrees or there are too few points
        if len(idx) >= 12:
            try:
                nf, df, inl = fit_plane(V[idx], tol=max(0.03, tol / 2))
                if nf @ n < 0:
                    nf, df = -nf, -df
                if nf @ n > np.cos(np.radians(10)) and inl.sum() >= 0.4 * len(idx):
                    n, o = nf, -df * nf
            except ValueError:
                pass
        dist = (V[idx] - o) @ n
        keep = (np.abs(dist) <= tol) & (np.abs(vn[idx] @ n) > 0.3)   # not a chimney wall
        idx = idx[keep]
        if not len(idx):
            continue
        k = len(planes)
        planes.append((n, float(n @ o)))
        for vi in idx:
            claims[vi].append(k)
    moved = 0
    max_shift = 0.0

    def along_axis(p, n, d):
        # move along the coordinate direction closest to the normal: vertical for roofs, horizontal for
        # facades. The position on the roof (x, y) or along the wall stays exactly where it was, so the
        # footprint and all distances in plan are untouched and no triangle can fold over.
        if abs(n[2]) >= 0.5:
            return p - np.array([0, 0, (n @ p - d) / n[2]])
        h = np.array([n[0], n[1], 0.0])
        h /= max(np.linalg.norm(h), 1e-12)
        return p - h * ((n @ p - d) / (n @ h))

    for vi in range(nV):
        cl = claims[vi]
        if not cl:
            continue
        p = V[vi].copy()
        if len(cl) > 1 and sharpen and edges_ok:
            # closest point on the intersection of up to 3 planes (min |q-p|^2 s.t. N q = d)
            N = np.array([planes[k][0] for k in cl[:3]])
            dv = np.array([planes[k][1] for k in cl[:3]])
            if np.linalg.matrix_rank(N, tol=0.15) == len(N):
                lam = np.linalg.solve(N @ N.T, N @ p - dv)
                q = p - N.T @ lam
            else:
                cl = cl[:1]
        if len(cl) == 1 or not (sharpen and edges_ok):
            cand_q = [along_axis(p, *planes[k]) for k in cl]
            q = min(cand_q, key=lambda x: float(np.linalg.norm(x - p)))
        sh = float(np.linalg.norm(q - p))
        if sh <= tol * 2.0:                    # never more than twice the tolerance (steep roofs, edges)
            V[vi] = q
            moved += 1
            # report the distance to the plane (what the tolerance limits), not the vertical travel
            max_shift = max(max_shift, max(abs(planes[k][0] @ p - planes[k][1]) for k in cl))
    # never fold a triangle: where a move flipped a face (e.g. a ridge vertex pulled across the ridge),
    # put that face's vertices back where they were
    reverted = 0
    if len(F):
        a0, b0, c0 = (V0[F[:, i]] for i in range(3))
        n0 = np.cross(b0 - a0, c0 - a0)
        for _ in range(12):
            a1, b1, c1 = (V[F[:, i]] for i in range(3))
            bad = np.einsum("ij,ij->i", n0, np.cross(b1 - a1, c1 - a1)) <= 0
            bad &= np.linalg.norm(n0, axis=1) > 1e-12
            if not bad.any():
                break
            # put back only the vertex of each folded face that moved furthest
            shift = np.linalg.norm(V - V0, axis=1)
            fb = F[bad]
            vi = np.unique(fb[np.arange(len(fb)), np.argmax(shift[fb], 1)])
            vi = vi[shift[vi] > 0]
            if not len(vi):
                break
            reverted += len(vi)
            V[vi] = V0[vi]
    moved = int((np.abs(V - V0).sum(1) > 0).sum())
    return V, {"planes": len(planes), "reverted": reverted, "moved_vertices": moved, "max_shift_m": round(float(max_shift), 3)}


# ---- scale safeguard ------------------------------------------------------------------------------------
def verify_scale(V_in: np.ndarray, V_out: np.ndarray) -> dict:
    """Prove that simplification did not scale or shift the model.

    1. Every output vertex is matched to its nearest input vertex; a similarity transform (Umeyama) fitted
       to these pairs must have scale 1 (+-0.1 %) and no shift/rotation beyond centimetres.
    2. The footprint of the output must lie within the footprint of the input (+ 25 cm)."""
    from scipy.spatial import cKDTree
    if len(V_out) < 10:
        return {"ok": True, "scale": 1.0}
    tree = cKDTree(V_in)
    sel = V_out if len(V_out) <= 60000 else V_out[np.random.default_rng(0).choice(len(V_out), 60000, False)]
    dist, j = tree.query(sel)
    A, B = sel, V_in[j]
    ma, mb = A.mean(0), B.mean(0)
    A0, B0 = A - ma, B - mb
    U, S, Vt = np.linalg.svd(B0.T @ A0 / len(A))
    D = np.eye(3)
    if np.linalg.det(U @ Vt) < 0:
        D[2, 2] = -1
    var_a = (A0 ** 2).sum() / len(A)
    scale = float(np.trace(np.diag(S) @ D) / var_a) if var_a > 0 else 1.0
    shift = float(np.linalg.norm(mb - scale * (U @ D @ Vt) @ ma))
    lo_i, hi_i = V_in.min(0), V_in.max(0)
    lo_o, hi_o = V_out.min(0), V_out.max(0)
    # footprint (x, y) must stay inside the original; height may differ a little where strong
    # simplification of far-away bumps (trees) moves a vertex, which is shape, not scale
    ext_ok = bool(np.all(lo_o[:2] >= lo_i[:2] - 0.25) and np.all(hi_o[:2] <= hi_i[:2] + 0.25)
                  and lo_o[2] >= lo_i[2] - 1.0 and hi_o[2] <= hi_i[2] + 1.0)
    ok = abs(scale - 1) <= 0.001 and shift <= 0.05 and ext_ok
    return {"ok": ok, "scale": round(scale, 6), "shift_m": round(shift, 3), "extents_ok": ext_ok,
            "dev_p95_m": round(float(np.percentile(dist, 95)), 3), "dev_max_m": round(float(dist.max()), 3)}


def _distance_to_focus(cxy: np.ndarray, focus: list, cell: float = 0.5) -> np.ndarray:
    """Distance (m) of points to the nearest focus polygon, via a rasterised distance transform."""
    from PIL import Image, ImageDraw
    from scipy.ndimage import distance_transform_edt
    if not focus:
        return np.zeros(len(cxy))
    pts = np.concatenate([np.asarray(p, float)[:, :2] for p in focus])
    lo = np.minimum(cxy.min(0), pts.min(0)) - 2
    hi = np.maximum(cxy.max(0), pts.max(0)) + 2
    size = np.ceil((hi - lo) / cell).astype(int) + 1
    while size[0] * size[1] > 36e6:          # keep the grid below ~36 MPx on huge sites
        cell *= 1.5
        size = np.ceil((hi - lo) / cell).astype(int) + 1
    img = Image.new("1", (int(size[0]), int(size[1])), 0)
    dr = ImageDraw.Draw(img)
    for p in focus:
        q = (np.asarray(p, float)[:, :2] - lo) / cell
        q[:, 1] = size[1] - 1 - q[:, 1]
        if len(q) >= 3:
            dr.polygon([tuple(v) for v in q], fill=1, outline=1)
        elif len(q) == 2:
            dr.line([tuple(v) for v in q], fill=1, width=1)
    mask = np.asarray(img, bool)
    dist = distance_transform_edt(~mask) * cell
    ij = ((cxy - lo) / cell).round().astype(int)
    ij[:, 0] = np.clip(ij[:, 0], 0, size[0] - 1)
    ij[:, 1] = np.clip(size[1] - 1 - ij[:, 1], 0, size[1] - 1)
    return dist[ij[:, 1], ij[:, 0]]


def _simplify(V: np.ndarray, F: np.ndarray, target: int, lock_border: bool = True):
    if target >= len(F) or len(F) < 50:
        return V, F
    try:
        import pyfqmr
        s = pyfqmr.Simplify()
        s.setMesh(V.astype(np.float64), F.astype(np.int32))
        s.simplify_mesh(target_count=int(target), aggressiveness=7, preserve_border=lock_border, verbose=False)
        V2, F2, _ = s.getMesh()
        if len(F2) > 1.3 * target and len(F2) > 1000:
            # safety net: nearly coplanar float noise can stall the simplifier; 0.1 mm rounding fixes it
            s = pyfqmr.Simplify()
            s.setMesh(np.round(V.astype(np.float64), 4), F.astype(np.int32))
            s.simplify_mesh(target_count=int(target), aggressiveness=7, preserve_border=lock_border, verbose=False)
            V3, F3, _ = s.getMesh()
            if len(F3) < len(F2):
                V2, F2 = V3, F3
        return np.asarray(V2, np.float64), np.asarray(F2, np.int32)
    except ImportError:                       # fallback: no border locking (may leave hairline cracks)
        import fast_simplification
        V2, F2 = fast_simplification.simplify(V.astype(np.float32), F.astype(np.int32), target_count=int(target),
                                              agg=7.0)
        return V2.astype(np.float64), F2.astype(np.int32)


def _sub(V, F, keep):
    Fk = F[keep]
    used = np.unique(Fk)
    remap = np.full(len(V), -1, np.int64)
    remap[used] = np.arange(len(used))
    return V[used], remap[Fk].astype(np.int32)


def _weld(Vs, Fs):
    """Concatenate parts and merge vertices that are exactly equal (the locked shared borders)."""
    V = np.concatenate(Vs)
    F = np.concatenate([f + o for f, o in zip(Fs, np.cumsum([0] + [len(v) for v in Vs[:-1]]))])
    key = np.round(V * 1000).astype(np.int64)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inv = inv.reshape(-1)
    F2 = inv[F]
    ok = (F2[:, 0] != F2[:, 1]) & (F2[:, 1] != F2[:, 2]) & (F2[:, 0] != F2[:, 2])
    return V[first], F2[ok].astype(np.int32), ok


class ScaleCheckFailed(RuntimeError):
    pass


def optimize(model: Mesh, opts: dict, focus: list, extra_vertices: int = 0, progress=None,
             surfaces: list | None = None) -> dict:
    """Returns {"mesh": Mesh (V,F), "zone": per-face zone id, "stats": {...}}. Raises ScaleCheckFailed if the
    result is not at the same scale and position as the input (it never should be)."""
    o = defaults() | {k: v for k, v in (opts or {}).items() if v is not None}
    maxv = int(min(PVSOL_MAX_VERTICES, max(5000, int(o["max_vertices"]))))
    budget_v = max(3000, maxv - extra_vertices)
    V, F = model.V, model.F
    stats = {"input_faces": int(len(F)), "input_vertices": int(len(np.unique(F)))}
    # 1. floating noise (small loose pieces) out
    if float(o["min_part_area"]) > 0 and len(F):
        lab = components(Mesh(V, F))
        a, b, c = (V[F[:, i]] for i in range(3))
        area = np.linalg.norm(np.cross(b - a, c - a), axis=1) / 2
        comp_area = np.bincount(lab, weights=area)
        keep = comp_area[lab] >= float(o["min_part_area"])
        if keep.sum() > 0.5 * len(F):
            V, F = _sub(V, F, keep)
    V_ref = V
    plan_info = None
    if o.get("planarize") and surfaces:
        if progress:
            progress(5, "planes")
        # planes are applied after simplification (below): the quadric simplifier stalls on meshes that
        # are almost exactly planar, and on the sparse result no snap can fold a triangle
        plan_info = {"planes": 0, "moved_vertices": 0, "max_shift_m": 0.0}
    if progress:
        progress(10, "zones")
    # 2. zones by distance to the PV focus
    cxy = V[F].mean(1)[:, :2]
    d = _distance_to_focus(cxy, focus or [])
    zone = np.where(d <= float(o["detail_radius"]), 0, np.where(d <= float(o["context_radius"]), 1, 2))
    if not focus:
        zone[:] = 0
    if o["far"] == "remove":
        keep = zone < 2
        V, F = _sub(V, F, keep)
        zone = zone[keep]
    n = np.bincount(zone, minlength=3).astype(float)
    # 3. budget per zone (faces ~ 2x vertices for a 2.5D mesh)
    scale = 1.0
    for attempt in range(5):
        T = budget_v * 1.9 * scale
        t_far = min(n[2], 0.04 * T)
        t_det = min(n[0], float(o["detail_share"]) * (T - t_far))
        t_ctx = min(n[1], T - t_far - t_det)
        if t_ctx >= n[1] and t_det < n[0]:          # context needs less: give the rest to detail
            t_det = min(n[0], T - t_far - t_ctx)
        targets = [t_det, t_ctx, t_far]
        Vs, Fs, Zs = [], [], []
        for z in range(3):
            if n[z] == 0:
                continue
            Vz, Fz = _sub(V, F, zone == z)
            # lock borders where zones meet (no cracks next to the PV area); the far shell and a mesh
            # without zones are simplified freely, which also smooths the jagged outer crop border
            lock = bool(focus) and z < 2 and n[0] > 0 and (n[1] > 0 or n[2] > 0)
            Vz, Fz = _simplify(Vz, Fz, max(100, int(targets[z])), lock_border=lock)
            Vs.append(Vz); Fs.append(Fz); Zs.append(np.full(len(Fz), z, np.int8))
            if progress:
                progress(10 + 25 * (z + 1) / 3 + attempt * 2, "simplify")
        Vo, Fo, ok = _weld(Vs, Fs)
        zo = np.concatenate(Zs)[ok]
        if len(Vo) <= budget_v:
            break
        scale *= 0.85 * budget_v / len(Vo)
    if plan_info is not None:
        # after simplification the vertices are far apart: snap again (QEM may leave cm-level offsets) and
        # move vertices on ridges, hips and eaves onto the exact intersection lines
        Vo, plan_info = planarize(Vo, Fo, surfaces, float(o["plane_tol"]), bool(o.get("sharpen_edges", True)), True)
    check = verify_scale(V_ref, Vo)
    if not check["ok"]:
        raise ScaleCheckFailed(f"scale_check_failed: scale {check['scale']}, shift {check['shift_m']} m")
    stats |= {"scale_check": check, "planarize": plan_info}
    stats |= {"vertices": int(len(Vo)), "faces": int(len(Fo)), "budget_vertices": int(budget_v),
              "zone_faces": [int((zo == z).sum()) for z in range(3)], "zone_input": [int(x) for x in n],
              "max_vertices": maxv}
    return {"mesh": Mesh(Vo, Fo), "zone": zo, "stats": stats}


def rating(vertices_total: int) -> str:
    """How heavy the model will be for PV*SOL's 3D design and shading simulation."""
    if vertices_total <= 120_000:
        return "light"
    if vertices_total <= 250_000:
        return "medium"
    if vertices_total <= PVSOL_MAX_VERTICES:
        return "heavy"
    return "too_big"
