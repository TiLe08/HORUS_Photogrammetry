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
            "detail_share": 0.7, "min_part_area": 4.0}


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


def optimize(model: Mesh, opts: dict, focus: list, extra_vertices: int = 0, progress=None) -> dict:
    """Returns {"mesh": Mesh (V,F), "zone": per-face zone id, "stats": {...}}."""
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
