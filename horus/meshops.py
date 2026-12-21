"""Mesh post-processing with full undo/redo. Every operation writes a new version file
(model/vNNNN.npz); undo and redo only move the 'current' pointer. A new operation after an undo
discards the redo branch, like any editor."""
from __future__ import annotations
import time
from pathlib import Path
import numpy as np
import scipy.sparse as sp
from .config import read_json, write_json_atomic
from .mesh import Mesh

MAX_VERSIONS = 40


class History:
    def __init__(self, model_dir: Path):
        self.dir = Path(model_dir)
        self.file = self.dir / "versions.json"
        self.state = read_json(self.file, None) or {"current": -1, "versions": []}

    def save(self):
        write_json_atomic(self.file, self.state)

    @property
    def current(self) -> dict | None:
        c = self.state["current"]
        return self.state["versions"][c] if 0 <= c < len(self.state["versions"]) else None

    def load_current(self) -> Mesh:
        cur = self.current
        if not cur:
            raise FileNotFoundError("no model")
        return Mesh.load_npz(self.dir / cur["file"])

    def push(self, mesh: Mesh, op: str, params: dict | None = None, label: str = "") -> dict:
        vs = self.state["versions"]
        # drop redo branch
        for v in vs[self.state["current"] + 1:]:
            (self.dir / v["file"]).unlink(missing_ok=True)
        del vs[self.state["current"] + 1:]
        n = (max([v["n"] for v in vs]) + 1) if vs else 0
        fname = f"v{n:04d}.npz"
        mesh.save_npz(self.dir / fname)
        entry = {"n": n, "file": fname, "op": op, "params": params or {}, "label": label, "time": time.time(),
                 "faces": int(len(mesh.F)), "vertices": int(len(mesh.V)), "textured": mesh.textured}
        vs.append(entry)
        # keep the original import (index 0) and the newest MAX_VERSIONS-1
        while len(vs) > MAX_VERSIONS:
            old = vs.pop(1)
            (self.dir / old["file"]).unlink(missing_ok=True)
        self.state["current"] = len(vs) - 1
        self.save()
        return entry

    def undo(self) -> bool:
        if self.state["current"] > 0:
            self.state["current"] -= 1
            self.save()
            return True
        return False

    def redo(self) -> bool:
        if self.state["current"] < len(self.state["versions"]) - 1:
            self.state["current"] += 1
            self.save()
            return True
        return False

    def goto(self, index: int) -> bool:
        if 0 <= index < len(self.state["versions"]):
            self.state["current"] = index
            self.save()
            return True
        return False

    def info(self) -> dict:
        c = self.state["current"]
        return {"current": c, "versions": self.state["versions"], "can_undo": c > 0,
                "can_redo": c < len(self.state["versions"]) - 1}


# ---- selections ---------------------------------------------------------------------------------
def point_in_poly(x: np.ndarray, y: np.ndarray, poly) -> np.ndarray:
    poly = np.asarray(poly, float)
    inside = np.zeros(len(x), bool)
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]; xj, yj = poly[j]
        cond = ((yi > y) != (yj > y)) & (x < (xj - xi) * (y - yi) / ((yj - yi) if yj != yi else 1e-12) + xi)
        inside ^= cond
        j = i
    return inside


def select_faces(mesh: Mesh, sel: dict) -> np.ndarray:
    """Boolean mask of faces. Types:
    polygon: {"pts": [[x,y],...], "zmin": opt, "zmax": opt} top-down in local coords
    lasso:   {"pts": [[ndc_x, ndc_y],...], "matrix": 16 floats (column-major view-projection, three.js Y-up)}
    box:     {"center": [x,y,z], "size": [sx,sy,sz], "rot": deg around z}
    faces:   {"ids": [...]} explicit"""
    m = _select(mesh, sel)
    C = None
    if sel.get("zmin") is not None or sel.get("zmax") is not None:
        C = mesh.V[mesh.F].mean(1)
        if sel.get("zmin") is not None:
            m &= C[:, 2] >= float(sel["zmin"])
        if sel.get("zmax") is not None:
            m &= C[:, 2] <= float(sel["zmax"])
    return m


def _select(mesh: Mesh, sel: dict) -> np.ndarray:
    t = sel.get("type")
    if t == "multi":
        m = np.zeros(len(mesh.F), bool)
        for it in sel.get("items", []):
            m |= select_faces(mesh, it)
        return m
    C = mesh.V[mesh.F].mean(1)
    if t == "polygon":
        return point_in_poly(C[:, 0], C[:, 1], sel["pts"])
    if t == "lasso":
        M = np.array(sel["matrix"], float).reshape(4, 4).T     # three.js elements are column-major
        P = np.stack([C[:, 0], C[:, 2], -C[:, 1], np.ones(len(C))], 1) @ M.T
        w = P[:, 3]
        ok = w > 1e-6
        nx, ny = P[:, 0] / np.where(ok, w, 1), P[:, 1] / np.where(ok, w, 1)
        m = ok & point_in_poly(nx, ny, sel["pts"])
        return m
    if t == "box":
        c = np.array(sel["center"], float); s = np.array(sel["size"], float) / 2
        r = np.radians(sel.get("rot", 0.0))
        d = C - c
        lx = d[:, 0] * np.cos(r) + d[:, 1] * np.sin(r)
        ly = -d[:, 0] * np.sin(r) + d[:, 1] * np.cos(r)
        return (np.abs(lx) <= s[0]) & (np.abs(ly) <= s[1]) & (np.abs(d[:, 2]) <= s[2])
    if t == "faces":
        m = np.zeros(len(mesh.F), bool)
        ids = np.asarray(sel.get("ids", []), np.int64)
        m[ids[(ids >= 0) & (ids < len(m))]] = True
        return m
    raise ValueError("unknown selection")


# ---- operations ---------------------------------------------------------------------------------
def op_delete(mesh: Mesh, sel: dict, invert: bool = False) -> Mesh:
    m = select_faces(mesh, sel)
    return mesh.submesh(m if invert else ~m)


def op_crop(mesh: Mesh, pts, buffer: float = 0.0) -> Mesh:
    from shapely.geometry import Polygon
    poly = Polygon(pts).buffer(buffer) if buffer else Polygon(pts)
    ring = np.array(poly.exterior.coords)
    return op_delete(mesh, {"type": "polygon", "pts": ring.tolist()}, invert=True)


def _adjacency(mesh: Mesh):
    F = mesh.F
    n = len(mesh.V)
    i = np.concatenate([F[:, 0], F[:, 1], F[:, 2], F[:, 1], F[:, 2], F[:, 0]])
    j = np.concatenate([F[:, 1], F[:, 2], F[:, 0], F[:, 0], F[:, 1], F[:, 2]])
    A = sp.coo_matrix((np.ones(len(i)), (i, j)), shape=(n, n)).tocsr()
    A.data[:] = 1
    return A


def op_smooth(mesh: Mesh, iterations: int = 5, lam: float = 0.5, mu: float = -0.53, sel: dict | None = None,
              preserve_boundary: bool = True) -> Mesh:
    """Taubin smoothing (no shrinking). Optional selection limits which vertices move."""
    out = mesh.copy()
    A = _adjacency(out)
    deg = np.asarray(A.sum(1)).ravel()
    Dinv = sp.diags(1 / np.maximum(deg, 1))
    L = Dinv @ A
    movable = np.ones(len(out.V), bool)
    if sel:
        fm = select_faces(out, sel)
        movable[:] = False
        movable[np.unique(out.F[fm])] = True
    if preserve_boundary:
        movable &= ~boundary_vertices(out)
    V = out.V
    for _ in range(int(iterations)):
        for f in (lam, mu):
            d = L @ V - V
            d *= f
            np.add(V, d, out=V, where=movable[:, None])
    return out


def boundary_vertices(mesh: Mesh) -> np.ndarray:
    E = np.sort(np.concatenate([mesh.F[:, [0, 1]], mesh.F[:, [1, 2]], mesh.F[:, [2, 0]]]), 1)
    key = E[:, 0].astype(np.int64) * (len(mesh.V) + 1) + E[:, 1]
    u, c = np.unique(key, return_counts=True)
    b = u[c == 1]
    m = np.zeros(len(mesh.V), bool)
    m[(b // (len(mesh.V) + 1)).astype(np.int64)] = True
    m[(b % (len(mesh.V) + 1)).astype(np.int64)] = True
    return m


def components(mesh: Mesh) -> np.ndarray:
    """Connected component label per face (via shared vertices)."""
    nF = len(mesh.F)
    # Faces come first, each with exactly three edges to vertex nodes. SciPy
    # traverses both directions for directed=False, so omit the reverse edges.
    size = nF + len(mesh.V)
    dtype = np.int32 if max(size, 3 * nF) <= np.iinfo(np.int32).max else np.int64
    indptr = np.full(size + 1, 3 * nF, dtype=dtype)
    indptr[:nF] = np.arange(nF, dtype=dtype) * 3
    indices = mesh.F.ravel().astype(dtype, copy=False) + nF
    graph = sp.csr_matrix((np.ones(len(indices), bool), indices, indptr), shape=(size, size))
    _, lab = sp.csgraph.connected_components(graph, directed=False)
    return lab[:nF]


def op_remove_small(mesh: Mesh, min_area: float = 5.0) -> Mesh:
    lab = components(mesh)
    _, area = mesh.face_normals()
    tot = np.bincount(lab, weights=area)
    return mesh.submesh(tot[lab] >= min_area)


def op_fill_holes(mesh: Mesh, max_edges: int = 60) -> Mesh:
    """Close small holes (boundary loops up to max_edges) with a centroid fan. New faces get the UV of
    a neighbouring vertex so the texture stays plausible."""
    F = mesh.F
    E = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
    fidx = np.concatenate([np.arange(len(F))] * 3)
    corner = np.concatenate([np.zeros(len(F), int), np.ones(len(F), int), np.full(len(F), 2)])
    key_dir = {}
    for (a, b), fi, ci in zip(E.tolist(), fidx.tolist(), corner.tolist()):
        key_dir[(a, b)] = (fi, ci)
    nxt = {}
    for (a, b) in key_dir:
        if (b, a) not in key_dir:
            nxt[b] = a          # boundary edge, walk reversed to orient the fill
    V = [mesh.V]
    newF, newFT, newM = [], [], []
    seen = set()
    nV = len(mesh.V)
    uv_of_vertex = {}
    if mesh.textured:
        for fi, ci in key_dir.values():
            uv_of_vertex.setdefault(int(F[fi, ci]), int(mesh.FT[fi, ci]))
    for start in list(nxt):
        if start in seen:
            continue
        loop = [start]
        seen.add(start)
        cur = nxt.get(start)
        ok = True
        while cur is not None and cur != start:
            if cur in seen or len(loop) > max_edges:
                ok = False
                break
            loop.append(cur); seen.add(cur)
            cur = nxt.get(cur)
        if not ok or cur is None or len(loop) < 3:
            continue
        c = mesh.V[loop].mean(0)
        V.append(c[None])
        ci = nV
        nV += 1
        for k in range(len(loop)):
            a, b = loop[k], loop[(k + 1) % len(loop)]
            newF.append([a, b, ci])
            if mesh.textured:
                t = uv_of_vertex.get(a, 0)
                newFT.append([t, uv_of_vertex.get(b, t), t])
            newM.append(mesh.M[0] if mesh.M is not None and len(mesh.M) else 0)
    if not newF:
        return mesh.copy()
    out = mesh.copy()
    out.V = np.concatenate(V)
    out.F = np.concatenate([F, np.array(newF, np.int32)])
    if mesh.textured:
        out.FT = np.concatenate([mesh.FT, np.array(newFT, np.int32)])
    if mesh.M is not None:
        out.M = np.concatenate([mesh.M, np.array(newM, np.int16)])
    return out


def fit_plane(P: np.ndarray, iters: int = 200, tol: float = 0.05, rng=None):
    """RANSAC plane, refined by PCA on inliers. Returns (normal, d, inlier mask) with n.z >= 0."""
    rng = rng or np.random.default_rng(1)
    best = None
    n_pts = len(P)
    if n_pts < 3:
        raise ValueError("too few points")
    for _ in range(iters):
        s = P[rng.choice(n_pts, 3, replace=False)]
        n = np.cross(s[1] - s[0], s[2] - s[0])
        ln = np.linalg.norm(n)
        if ln < 1e-9:
            continue
        n /= ln
        d = -n @ s[0]
        inl = np.abs(P @ n + d) < tol
        if best is None or inl.sum() > best[2].sum():
            best = (n, d, inl)
    n, d, inl = best
    Q = P[inl]
    c = Q.mean(0)
    _, _, vt = np.linalg.svd(Q - c, full_matrices=False)
    n = vt[2]
    if n[2] < 0:
        n = -n
    d = -n @ c
    return n, d, np.abs(P @ n + d) < tol


def op_flatten(mesh: Mesh, sel: dict, tol: float = 0.15, keep_above: float | None = None) -> Mesh:
    """Project the selected vertices onto their best-fit plane (clean up wavy roofs). Vertices further than
    keep_above (default 2 x tol) from the plane are left alone, so chimneys and dormers in the selection keep
    their shape; vertices only move along the plane normal (no change of scale)."""
    out = mesh.copy()
    fm = select_faces(out, sel)
    vi = np.unique(out.F[fm])
    if len(vi) < 3:
        return out
    n, d, _ = fit_plane(out.V[vi], tol=tol)
    dist = out.V[vi] @ n + d
    lim = keep_above if keep_above is not None else 2 * tol
    near = np.abs(dist) <= lim
    out.V[vi[near]] -= dist[near][:, None] * n
    return out


def op_transform(mesh: Mesh, dx=0.0, dy=0.0, dz=0.0, rot=0.0, scale=1.0, pivot=(0.0, 0.0)) -> Mesh:
    out = mesh.copy()
    r = np.radians(rot)
    x = out.V[:, 0] - pivot[0]; y = out.V[:, 1] - pivot[1]
    out.V[:, 0] = (x * np.cos(r) - y * np.sin(r)) * scale + pivot[0] + dx
    out.V[:, 1] = (x * np.sin(r) + y * np.cos(r)) * scale + pivot[1] + dy
    out.V[:, 2] = out.V[:, 2] * scale + dz
    return out


def op_decimate(mesh: Mesh, target_faces: int, texture_size: int = 4096, progress=None) -> tuple[Mesh, object]:
    """Quadric decimation, then re-bake the photo texture onto a fresh atlas."""
    import fast_simplification
    from .texture import MeshSource, bake
    if target_faces >= len(mesh.F):
        return mesh.copy(), None
    if progress:
        progress(2, "decimate")
    V2, F2 = fast_simplification.simplify(mesh.V.astype(np.float32), mesh.F.astype(np.int32),
                                          target_count=int(target_faces), agg=7.0)
    target = Mesh(V2.astype(np.float64), F2.astype(np.int32))
    if not mesh.textured:
        return target, None
    src = MeshSource(mesh)
    baked, img = bake(target, [src], size=texture_size,
                      progress=(lambda p, s: progress(10 + p * 0.88, s)) if progress else None)
    return baked, img


OPS = {"delete": op_delete, "crop": op_crop, "smooth": op_smooth, "remove_small": op_remove_small,
       "fill_holes": op_fill_holes, "flatten": op_flatten, "transform": op_transform}
