"""Textured triangle mesh with welded topology and separate per-corner UVs (OBJ style),
so geometric operations (smoothing, cropping, deletion) keep the photo texture intact.
Coordinates are project-local metres: x east, y north, z up."""
from __future__ import annotations
import io, json, struct
from dataclasses import dataclass, field
from pathlib import Path
import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None


@dataclass
class Mesh:
    V: np.ndarray                      # (n,3) float64
    F: np.ndarray                      # (m,3) int32, indices into V
    UV: np.ndarray | None = None       # (k,2) float32
    FT: np.ndarray | None = None       # (m,3) int32, indices into UV
    M: np.ndarray | None = None        # (m,) int16 material per face
    materials: list = field(default_factory=list)   # [{"name":..., "texture": absolute path or None, "color":[r,g,b]}]

    @property
    def textured(self) -> bool:
        return self.UV is not None and self.FT is not None and len(self.UV) > 0

    def copy(self) -> "Mesh":
        c = lambda a: None if a is None else a.copy()
        return Mesh(self.V.copy(), self.F.copy(), c(self.UV), c(self.FT), c(self.M), [dict(m) for m in self.materials])

    def face_normals(self) -> tuple[np.ndarray, np.ndarray]:
        a, b, c = (self.V[self.F[:, i]] for i in range(3))
        n = np.cross(b - a, c - a)
        area2 = np.linalg.norm(n, axis=1)
        return n / np.maximum(area2, 1e-12)[:, None], area2 / 2

    def vertex_normals(self) -> np.ndarray:
        a, b, c = (self.V[self.F[:, i]] for i in range(3))
        n = np.cross(b - a, c - a)
        vn = np.zeros_like(self.V)
        for i in range(3):
            np.add.at(vn, self.F[:, i], n)
        return vn / np.maximum(np.linalg.norm(vn, axis=1), 1e-12)[:, None]

    def submesh(self, keep: np.ndarray) -> "Mesh":
        """Keep faces where keep is True and drop unused vertices. UV arrays are kept as they are."""
        F = self.F[keep]
        used = np.unique(F)
        remap = np.full(len(self.V), -1, np.int64)
        remap[used] = np.arange(len(used))
        return Mesh(self.V[used], remap[F].astype(np.int32), self.UV,
                    None if self.FT is None else self.FT[keep], None if self.M is None else self.M[keep],
                    self.materials)

    def bounds(self) -> tuple[list, list]:
        return self.V.min(0).tolist(), self.V.max(0).tolist()

    # ---- persistence -------------------------------------------------------------------------
    def save_npz(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        arrays = {"V": self.V.astype(np.float64), "F": self.F.astype(np.int32)}
        if self.textured:
            arrays |= {"UV": self.UV.astype(np.float32), "FT": self.FT.astype(np.int32)}
        if self.M is not None:
            arrays["M"] = self.M.astype(np.int16)
        tmp = path.with_suffix(".tmp.npz")
        np.savez(tmp, **arrays, materials=np.frombuffer(json.dumps(self.materials).encode(), np.uint8))
        tmp.replace(path)

    @classmethod
    def load_npz(cls, path: Path) -> "Mesh":
        z = np.load(path)
        mats = json.loads(bytes(z["materials"]).decode()) if "materials" in z else []
        return cls(z["V"], z["F"], z["UV"] if "UV" in z else None, z["FT"] if "FT" in z else None,
                   z["M"] if "M" in z else None, mats)


# ---- OBJ -------------------------------------------------------------------------------------
def read_obj(path: Path) -> Mesh:
    """Fast OBJ reader for ODM textured models (v, vt, f v/vt[/vn], usemtl, mtllib)."""
    path = Path(path)
    text = path.read_text(encoding="utf-8", errors="replace")
    v_lines, vt_lines, f_tokens, mats_order, face_mat = [], [], [], [], []
    cur = -1
    mtl_files = []
    for line in text.splitlines():
        if not line:
            continue
        c0 = line[0]
        if c0 == "v":
            c1 = line[1]
            if c1 == " ":
                v_lines.append(line[2:])
            elif c1 == "t":
                vt_lines.append(line[3:])
        elif c0 == "f":
            f_tokens.append(line[2:])
            face_mat.append(cur)
        elif line.startswith("usemtl"):
            name = line[7:].strip()
            if name not in mats_order:
                mats_order.append(name)
            cur = mats_order.index(name)
        elif line.startswith("mtllib"):
            mtl_files.append(line[7:].strip())
    V = np.array(" ".join(v_lines).split(), np.float64).reshape(-1, 3) if v_lines else np.zeros((0, 3))
    if V.shape[1] != 3:
        V = V[:, :3]
    UV = np.array(" ".join(l.split()[0] + " " + l.split()[1] for l in vt_lines).split(), np.float32).reshape(-1, 2) \
        if vt_lines else None
    F, FT, M = [], [], []
    tri_v, tri_t, tri_m = [], [], []
    for toks, m in zip(f_tokens, face_mat):
        parts = toks.split()
        vi = [p.split("/") for p in parts]
        for k in range(1, len(vi) - 1):       # fan triangulation for polygons
            for p in (vi[0], vi[k], vi[k + 1]):
                tri_v.append(p[0])
                tri_t.append(p[1] if len(p) > 1 and p[1] else "0")
            tri_m.append(m)
    F = np.array(tri_v, np.int64).reshape(-1, 3)
    F = np.where(F > 0, F - 1, F + len(V)).astype(np.int32)
    FT = None
    if UV is not None:
        FT = np.array(tri_t, np.int64).reshape(-1, 3)
        FT = np.where(FT > 0, FT - 1, FT + len(UV)).astype(np.int32)
    M = np.array(tri_m, np.int16)
    materials = []
    tex_map = {}
    for mf in mtl_files:
        mp = path.parent / mf
        if mp.exists():
            name = None
            for line in mp.read_text(encoding="utf-8", errors="replace").splitlines():
                line = line.strip()
                if line.startswith("newmtl"):
                    name = line[7:].strip()
                elif line.lower().startswith("map_kd") and name:
                    tex_map[name] = str((mp.parent / line.split(None, 1)[1].strip()).resolve())
    for name in mats_order or ["default"]:
        materials.append({"name": name, "texture": tex_map.get(name)})
    if (M < 0).any():
        M[M < 0] = 0
    return Mesh(V, F, UV, FT, M, materials)


def write_obj(mesh: Mesh, path: Path, texture_files: list[str] | None = None, header: str = "") -> None:
    """Write OBJ + MTL. texture_files gives the file name (relative to the OBJ) per material."""
    path = Path(path)
    mtl = path.with_suffix(".mtl")
    buf = io.StringIO()
    if header:
        for l in header.splitlines():
            buf.write("# " + l + "\n")
    buf.write(f"mtllib {mtl.name}\n")
    np.savetxt(buf, mesh.V, fmt="v %.4f %.4f %.4f")
    if mesh.textured:
        np.savetxt(buf, mesh.UV, fmt="vt %.6f %.6f")
    M = mesh.M if mesh.M is not None else np.zeros(len(mesh.F), np.int16)
    for mi in range(max(1, len(mesh.materials))):
        sel = np.nonzero(M == mi)[0]
        if not len(sel):
            continue
        buf.write(f"usemtl {(mesh.materials[mi]['name'] if mesh.materials else 'default')}\n")
        f = mesh.F[sel] + 1
        if mesh.textured:
            t = mesh.FT[sel] + 1
            arr = np.stack([f[:, 0], t[:, 0], f[:, 1], t[:, 1], f[:, 2], t[:, 2]], 1)
            np.savetxt(buf, arr, fmt="f %d/%d %d/%d %d/%d")
        else:
            np.savetxt(buf, f, fmt="f %d %d %d")
    path.write_text(buf.getvalue(), encoding="utf-8")
    with open(mtl, "w", encoding="utf-8") as fh:
        for mi, m in enumerate(mesh.materials or [{"name": "default"}]):
            col = m.get("color") or [0.8, 0.8, 0.8]
            fh.write(f"newmtl {m['name']}\nKa 1 1 1\nKd {col[0]:.3f} {col[1]:.3f} {col[2]:.3f}\nKs 0 0 0\nd 1\nillum 1\n")
            if texture_files and mi < len(texture_files) and texture_files[mi]:
                fh.write(f"map_Kd {texture_files[mi]}\n")
            fh.write("\n")


# ---- GLB (viewer and export) -------------------------------------------------------------------
def _pad(b: bytes, fill: bytes = b"\x00") -> bytes:
    return b + fill * ((4 - len(b) % 4) % 4)


def to_glb(parts: list[dict], y_up: bool = True, extras: dict | None = None) -> bytes:
    """parts: [{"mesh": Mesh, "images": [jpeg bytes or None per material], "color": [r,g,b] (untextured),
    "name": str, "unlit": bool}]. Vertices are split per (vertex, uv) pair per material."""
    bin_chunks: list[bytes] = []
    offset = 0
    views, accessors, meshes, materials, textures, images, nodes = [], [], [], [], [], [], []

    def add_view(data: bytes, target: int | None = None) -> int:
        nonlocal offset
        data = _pad(data)
        v = {"buffer": 0, "byteOffset": offset, "byteLength": len(data)}
        if target:
            v["target"] = target
        views.append(v)
        bin_chunks.append(data)
        offset += len(data)
        return len(views) - 1

    def add_acc(arr: np.ndarray, ctype: int, typ: str, target: int, minmax: bool = False) -> int:
        a = {"bufferView": add_view(arr.tobytes(), target), "componentType": ctype, "count": len(arr), "type": typ}
        if minmax:
            a["min"] = arr.min(0).tolist()
            a["max"] = arr.max(0).tolist()
        accessors.append(a)
        return len(accessors) - 1

    for part in parts:
        mesh: Mesh = part["mesh"]
        imgs = part.get("images") or []
        prims = []
        M = mesh.M if mesh.M is not None else np.zeros(len(mesh.F), np.int16)
        nmat = max(1, len(mesh.materials))
        vn_all = mesh.vertex_normals()
        for mi in range(nmat):
            sel = np.nonzero(M == mi)[0]
            if not len(sel):
                continue
            Fv = mesh.F[sel].reshape(-1).astype(np.int64)
            if mesh.textured and mi < len(imgs) and imgs[mi] is not None:
                Ft = mesh.FT[sel].reshape(-1).astype(np.int64)
                key = Fv * (len(mesh.UV) + 1) + Ft
                uk, inv = np.unique(key, return_inverse=True)
                vi, ti = uk // (len(mesh.UV) + 1), uk % (len(mesh.UV) + 1)
                uv = mesh.UV[ti].astype(np.float32).copy()
                uv[:, 1] = 1 - uv[:, 1]
            else:
                uk, inv = np.unique(Fv, return_inverse=True)
                vi, uv = uk, None
            P = mesh.V[vi]
            N = vn_all[vi]
            if y_up:
                P = np.stack([P[:, 0], P[:, 2], -P[:, 1]], 1)
                N = np.stack([N[:, 0], N[:, 2], -N[:, 1]], 1)
            attrs = {"POSITION": add_acc(P.astype(np.float32), 5126, "VEC3", 34962, True),
                     "NORMAL": add_acc(N.astype(np.float32), 5126, "VEC3", 34962)}
            if uv is not None:
                attrs["TEXCOORD_0"] = add_acc(uv, 5126, "VEC2", 34962)
            idx = inv.astype(np.uint32)
            ia = add_acc(idx, 5125, "SCALAR", 34963)
            mat = {"name": f"{part.get('name', 'mesh')}_{mi}", "doubleSided": True,
                   "pbrMetallicRoughness": {"metallicFactor": 0.0, "roughnessFactor": 1.0}}
            if uv is not None:
                img = imgs[mi]
                images.append({"bufferView": add_view(img), "mimeType": "image/jpeg"})
                textures.append({"source": len(images) - 1, "sampler": 0})
                mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": len(textures) - 1}
            else:
                col = (mesh.materials[mi].get("color") if mi < len(mesh.materials) else None) or part.get("color") \
                    or [0.75, 0.75, 0.75]
                mat["pbrMetallicRoughness"]["baseColorFactor"] = list(col[:3]) + [1.0]
            if part.get("unlit"):
                mat["extensions"] = {"KHR_materials_unlit": {}}
            materials.append(mat)
            prims.append({"attributes": attrs, "indices": ia, "material": len(materials) - 1})
        if prims:
            meshes.append({"name": part.get("name", "mesh"), "primitives": prims})
            nodes.append({"mesh": len(meshes) - 1, "name": part.get("name", "mesh")})
    gltf = {"asset": {"version": "2.0", "generator": "HORUS"}, "scene": 0,
            "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes, "meshes": meshes,
            "materials": materials, "accessors": accessors, "bufferViews": views,
            "buffers": [{"byteLength": offset}]}
    if any(p.get("unlit") for p in parts):
        gltf["extensionsUsed"] = ["KHR_materials_unlit"]
    if textures:
        gltf |= {"textures": textures, "images": images,
                 "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}]}
    if extras:
        gltf["extras"] = extras
    js = _pad(json.dumps(gltf, separators=(",", ":")).encode(), b" ")
    binb = b"".join(bin_chunks)
    total = 12 + 8 + len(js) + 8 + len(binb)
    return (struct.pack("<III", 0x46546C67, 2, total) + struct.pack("<II", len(js), 0x4E4F534A) + js
            + struct.pack("<II", len(binb), 0x004E4942) + binb)


def texture_jpeg(path: str | None, max_size: int = 4096, quality: int = 88) -> bytes | None:
    if not path or not Path(path).exists():
        return None
    with Image.open(path) as im:
        im = im.convert("RGB")
        if max(im.size) > max_size:
            im.thumbnail((max_size, max_size), Image.LANCZOS)
        b = io.BytesIO()
        im.save(b, "JPEG", quality=quality)
        return b.getvalue()
