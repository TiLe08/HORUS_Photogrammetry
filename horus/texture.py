"""Texture baking: build one UV atlas for a target mesh and fill it from colour sources
(the original photo-textured mesh, the orthophoto, a blueprint, or a flat colour).
Used after simplification and for the combined PV*SOL export (one JPEG atlas)."""
from __future__ import annotations
import numpy as np
from PIL import Image, ImageDraw
from scipy.spatial import cKDTree
from scipy import ndimage
from .mesh import Mesh


class MeshSource:
    """Colour lookup on a textured source mesh by closest triangle."""

    def __init__(self, mesh: Mesh, max_tex: int = 8192):
        self.m = mesh
        a, b, c = (mesh.V[mesh.F[:, i]] for i in range(3))
        self.a, self.b, self.c = a, b, c
        self.tree = cKDTree((a + b + c) / 3)
        self.tex = []
        for mat in mesh.materials:
            p = mat.get("texture")
            if p:
                im = Image.open(p).convert("RGB")
                if max(im.size) > max_tex:
                    im.thumbnail((max_tex, max_tex))
                self.tex.append(np.asarray(im))
            else:
                self.tex.append(None)

    def sample(self, P: np.ndarray) -> np.ndarray:
        out = np.zeros((len(P), 3), np.uint8)
        k = min(4, len(self.a))
        for s in range(0, len(P), 400_000):
            p = P[s:s + 400_000]
            _, idx = self.tree.query(p, k=k)
            idx = idx.reshape(len(p), k)
            best_d = np.full(len(p), np.inf)
            best_f = np.zeros(len(p), np.int64)
            best_w = np.zeros((len(p), 3))
            for j in range(k):
                f = idx[:, j]
                w, d = _closest_bary(p, self.a[f], self.b[f], self.c[f])
                better = d < best_d
                best_d[better], best_f[better], best_w[better] = d[better], f[better], w[better]
            out[s:s + len(p)] = self._color(best_f, best_w)
        return out

    def _color(self, f: np.ndarray, w: np.ndarray) -> np.ndarray:
        m = self.m
        res = np.full((len(f), 3), 160, np.uint8)
        if not m.textured:
            return res
        uv = (m.UV[m.FT[f]] * w[:, :, None]).sum(1)
        mats = m.M[f] if m.M is not None else np.zeros(len(f), np.int16)
        for mi, tex in enumerate(self.tex):
            sel = mats == mi
            if tex is None or not sel.any():
                continue
            res[sel] = _bilinear(tex, uv[sel, 0] * tex.shape[1] - 0.5, (1 - uv[sel, 1]) * tex.shape[0] - 0.5)
        return res


class RasterSource:
    """Top-down projection of a georeferenced image (orthophoto or aligned blueprint).
    transform maps local (x, y) to pixel (col, row): col = (x - x0) / px, row = (y0 - y) / px for the
    orthophoto; blueprints pass a 2x3 affine matrix instead."""

    def __init__(self, image: np.ndarray, affine: np.ndarray):
        self.img = image[..., :3]
        self.A = np.asarray(affine, float).reshape(2, 3)

    def sample(self, P: np.ndarray) -> np.ndarray:
        col = self.A[0, 0] * P[:, 0] + self.A[0, 1] * P[:, 1] + self.A[0, 2]
        row = self.A[1, 0] * P[:, 0] + self.A[1, 1] * P[:, 1] + self.A[1, 2]
        return _bilinear(self.img, col - 0.5, row - 0.5)


class FlatSource:
    def __init__(self, rgb):
        self.rgb = np.array(rgb, np.uint8)

    def sample(self, P):
        return np.tile(self.rgb, (len(P), 1))


def _bilinear(img: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    h, w = img.shape[:2]
    x = np.clip(x, 0, w - 1.001)
    y = np.clip(y, 0, h - 1.001)
    x0, y0 = x.astype(np.int64), y.astype(np.int64)
    fx, fy = (x - x0)[:, None], (y - y0)[:, None]
    c = (img[y0, x0] * (1 - fx) * (1 - fy) + img[y0, x0 + 1] * fx * (1 - fy)
         + img[y0 + 1, x0] * (1 - fx) * fy + img[y0 + 1, x0 + 1] * fx * fy)
    return np.clip(c, 0, 255).astype(np.uint8)


def _closest_bary(p, a, b, c):
    """Barycentric weights of the closest point on triangle abc to p (clamped), and its distance."""
    ab, ac, ap = b - a, c - a, p - a
    d00 = (ab * ab).sum(1); d01 = (ab * ac).sum(1); d11 = (ac * ac).sum(1)
    d20 = (ap * ab).sum(1); d21 = (ap * ac).sum(1)
    den = np.maximum(d00 * d11 - d01 * d01, 1e-18)
    v = (d11 * d20 - d01 * d21) / den
    w = (d00 * d21 - d01 * d20) / den
    v = np.clip(v, 0, 1); w = np.clip(w, 0, 1)
    s = v + w
    over = s > 1
    v[over] /= s[over]; w[over] /= s[over]
    u = 1 - v - w
    q = a * u[:, None] + b * v[:, None] + c * w[:, None]
    return np.stack([u, v, w], 1), np.linalg.norm(p - q, axis=1)


def parametrize(mesh: Mesh, size: int = 4096, padding: int = 2) -> Mesh:
    """Fast UV atlas for photogrammetry meshes: faces are grouped by dominant axis (top, bottom, 4 sides),
    connected groups become charts projected orthographically onto their axis plane, and charts are
    shelf-packed at a uniform texel density. Seconds instead of minutes (xatlas) for 300k faces."""
    import scipy.sparse as sp
    from .detect import face_adjacency
    V, F = mesh.V, mesh.F
    nF = len(F)
    a, b, c = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    n = np.cross(b - a, c - a)
    axis = np.argmax(np.abs(n), 1)
    label = axis * 2 + (n[np.arange(nF), axis] < 0)          # 0..5
    fa, fb = face_adjacency(F, len(V))
    same = label[fa] == label[fb]
    G = sp.coo_matrix((np.ones(same.sum()), (fa[same], fb[same])), shape=(nF, nF))
    nch, chart = sp.csgraph.connected_components(G, directed=False)
    # projected 2D coordinates per corner
    proj_axes = {0: (1, 2), 1: (1, 2), 2: (0, 2), 3: (0, 2), 4: (0, 1), 5: (0, 1)}
    P2 = np.zeros((nF, 3, 2))
    tri = np.stack([a, b, c], 1)
    for lab, (i, j) in proj_axes.items():
        sel = label == lab
        P2[sel, :, 0] = tri[sel, :, i]
        P2[sel, :, 1] = tri[sel, :, j]
    mn = np.full((nch, 2), np.inf); mx = np.full((nch, 2), -np.inf)
    np.minimum.at(mn, chart, P2.min(1)); np.maximum.at(mx, chart, P2.max(1))
    ext = np.maximum(mx - mn, 1e-4)
    total = float((ext[:, 0] * ext[:, 1]).sum())
    scale = np.sqrt(size * size * 0.80 / max(total, 1e-9))
    order = np.argsort(-ext[:, 1])
    for _ in range(25):
        wpx = np.ceil(ext[:, 0] * scale).astype(int) + 2 * padding
        hpx = np.ceil(ext[:, 1] * scale).astype(int) + 2 * padding
        ox = np.zeros(nch, int); oy = np.zeros(nch, int)
        x = y = shelf = 0
        ok = True
        for k in order:
            w, h = wpx[k], hpx[k]
            if w > size:
                ok = False
                break
            if x + w > size:
                y += shelf; x = 0; shelf = 0
            if y + h > size:
                ok = False
                break
            ox[k], oy[k] = x, y
            x += w; shelf = max(shelf, h)
        if ok:
            break
        scale *= 0.9
    uvpx = (P2 - mn[chart][:, None, :]) * scale + (np.stack([ox, oy], 1)[chart][:, None, :] + padding)
    uv = uvpx / size
    uv[:, :, 1] = 1 - uv[:, :, 1]
    UV = uv.reshape(-1, 2).astype(np.float32)
    FT = np.arange(nF * 3, dtype=np.int32).reshape(-1, 3)
    return Mesh(V, F, UV, FT, np.zeros(nF, np.int16), [{"name": "baked", "texture": None}])


def bake(target: Mesh, sources: list, face_source: np.ndarray | None = None, size: int = 4096,
         progress=None) -> tuple[Mesh, Image.Image]:
    """Parametrize target and fill the atlas. face_source[i] chooses sources[k] for face i."""
    if progress:
        progress(5, "uv")
    m = parametrize(target, size)
    if face_source is None:
        face_source = np.zeros(len(m.F), np.int64)
    if progress:
        progress(30, "raster")
    # rasterize triangle ids (id+1; 0 = empty) in UV space
    ids = Image.new("I", (size, size), 0)
    draw = ImageDraw.Draw(ids)
    uvp = m.UV[m.FT] * np.array([size, size])
    uvp[:, :, 1] = size - uvp[:, :, 1]
    for i, tri in enumerate(uvp):
        pts = [tuple(x) for x in tri]
        draw.polygon(pts, fill=i + 1, outline=i + 1)
    idimg = np.asarray(ids)
    img = np.zeros((size, size, 3), np.uint8)
    # Bound barycentric and colour lookup temporaries even for 8K atlases.
    rows = max(1, 262144 // size)
    for y0 in range(0, size, rows):
        if progress:
            progress(40 + 50 * y0 / size, "sample")
        _sample_strip(m, sources, face_source, uvp, idimg[y0:y0 + rows], img[y0:y0 + rows], y0)
    # bleed colours into empty texels so mipmaps do not show black seams
    empty = idimg == 0
    if empty.any() and (~empty).any():
        iy, ix = ndimage.distance_transform_edt(empty, return_distances=False, return_indices=True)
        img = img[iy, ix]
    m.materials = [{"name": "baked", "texture": None}]
    if progress:
        progress(100, "done")
    return m, Image.fromarray(img)


def _sample_strip(m, sources, face_source, uvp, ids, img, y0):
    ys, xs = np.nonzero(ids)
    if not len(ys):
        return
    tri = ids[ys, xs] - 1
    # barycentric of pixel centres in UV triangle -> 3D point
    px = np.stack([xs + 0.5, ys + y0 + 0.5], 1)
    t = uvp[tri]
    v0, v1, v2 = t[:, 1] - t[:, 0], t[:, 2] - t[:, 0], px - t[:, 0]
    den = v0[:, 0] * v1[:, 1] - v1[:, 0] * v0[:, 1]
    den = np.where(np.abs(den) < 1e-12, 1e-12, den)
    b1 = (v2[:, 0] * v1[:, 1] - v1[:, 0] * v2[:, 1]) / den
    b2 = (v0[:, 0] * v2[:, 1] - v2[:, 0] * v0[:, 1]) / den
    b1, b2 = np.clip(b1, 0, 1), np.clip(b2, 0, 1)
    s = b1 + b2
    o = s > 1
    b1[o] /= s[o]; b2[o] /= s[o]
    b0 = 1 - b1 - b2
    Vt = m.V[m.F[tri]]
    P = Vt[:, 0] * b0[:, None] + Vt[:, 1] * b1[:, None] + Vt[:, 2] * b2[:, None]
    fs = face_source[tri]
    for k, src in enumerate(sources):
        sel = np.nonzero(fs == k)[0]
        if len(sel):
            img[ys[sel], xs[sel]] = src.sample(P[sel])
