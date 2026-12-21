"""Textured triangle mesh with welded topology and separate per-corner UVs (OBJ style),
so geometric operations (smoothing, cropping, deletion) keep the photo texture intact.
Coordinates are project-local metres: x east, y north, z up."""
from __future__ import annotations
import io, json, re, struct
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
            # One-dimensional scatter avoids NumPy's slower row-wise path
            # while retaining the exact accumulation order for each coordinate.
            for axis in range(3):
                np.add.at(vn[:, axis], self.F[:, i], n[:, axis])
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
        arrays = {"V": self.V.astype(np.float64, copy=False), "F": self.F.astype(np.int32, copy=False)}
        if self.textured:
            arrays |= {"UV": self.UV.astype(np.float32, copy=False), "FT": self.FT.astype(np.int32, copy=False)}
        if self.M is not None:
            arrays["M"] = self.M.astype(np.int16, copy=False)
        tmp = path.with_suffix(".tmp.npz")
        np.savez(tmp, **arrays, materials=np.frombuffer(json.dumps(self.materials).encode(), np.uint8))
        tmp.replace(path)

    @classmethod
    def load_npz(cls, path: Path) -> "Mesh":
        with np.load(path) as z:
            mats = json.loads(bytes(z["materials"]).decode()) if "materials" in z.files else []
            return cls(z["V"], z["F"], z["UV"] if "UV" in z.files else None, z["FT"] if "FT" in z.files else None,
                       z["M"] if "M" in z.files else None, mats)


# ---- OBJ -------------------------------------------------------------------------------------
_OBJ_BATCH = 32768
# Validate whole rows before fromstring, which can silently stop at unexpected input.
_PAIR_TRIANGLE = re.compile(r"\s*\d{1,10}/\d{1,10}(?:\s+\d{1,10}/\d{1,10}){2}\s*", re.ASCII)


def _face_block(rows, materials):
    """Bulk parse ODM triangles. Keep the general OBJ path for mixed faces and polygons."""
    if all(_PAIR_TRIANGLE.fullmatch(row) for row in rows):
        pairs = np.fromstring(" ".join(rows).replace("/", " "), dtype=np.int64, sep=" ")
        pairs = pairs.reshape(len(rows), 3, 2)
        return pairs[:, :, 0], pairs[:, :, 1], np.asarray(materials, np.int16)

    vertices, textures, ids = [], [], []
    for row, material in zip(rows, materials):
        corners = [p.split("/") for p in row.split()]
        for k in range(1, len(corners) - 1):
            for corner in (corners[0], corners[k], corners[k + 1]):
                vertices.append(corner[0])
                textures.append(corner[1] if len(corner) > 1 and corner[1] else "0")
            ids.append(material)
    return (np.asarray(vertices, np.int64).reshape(-1, 3),
            np.asarray(textures, np.int64).reshape(-1, 3), np.asarray(ids, np.int16))


def _obj_indices(blocks, size):
    out = np.empty((sum(len(block) for block in blocks), 3), np.int32)
    start = 0
    for block in blocks:
        out[start:start + len(block)] = np.where(block > 0, block - 1, block + size)
        start += len(block)
    return out


def read_obj(path: Path) -> Mesh:
    """Stream OBJ records in batches so only numeric arrays scale with mesh size."""
    path = Path(path)
    vertices, textures, faces = [], [], []
    v_rows, vt_rows, f_rows, face_mat = [], [], [], []
    mats_order, mtl_files = [], []
    cur = 0

    def flush():
        if v_rows:
            vertices.append(np.array(" ".join(v_rows).split(), np.float64).reshape(-1, 3))
            v_rows.clear()
        if vt_rows:
            textures.append(np.array([row.split()[:2] for row in vt_rows], np.float32).reshape(-1, 2))
            vt_rows.clear()
        if f_rows:
            faces.append(_face_block(f_rows, face_mat))
            f_rows.clear()
            face_mat.clear()

    with path.open(encoding="utf-8", errors="replace") as stream:
        for i, line in enumerate(stream, 1):
            if line.startswith("v "):
                v_rows.append(line[2:])
            elif line.startswith(("vt ", "vt\t")):
                vt_rows.append(line[3:])
            elif line.startswith(("f ", "f\t")):
                f_rows.append(line[2:])
                face_mat.append(cur)
            elif line.startswith("usemtl"):
                name = line[7:].strip()
                if name not in mats_order:
                    mats_order.append(name)
                cur = mats_order.index(name)
            elif line.startswith("mtllib"):
                mtl_files.append(line[7:].strip())
            if i % _OBJ_BATCH == 0:
                flush()
    flush()
    V = np.concatenate(vertices) if vertices else np.zeros((0, 3))
    UV = np.concatenate(textures) if textures else None
    F = _obj_indices([f[0] for f in faces], len(V))
    FT = _obj_indices([f[1] for f in faces], len(UV)) if UV is not None else None
    M = np.concatenate([f[2] for f in faces]) if faces else np.empty(0, np.int16)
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
                uv = mesh.UV[ti].astype(np.float32, copy=False)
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
            ia = add_acc(inv.astype(np.uint32), 5125, "SCALAR", 34963)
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

    total = 12 + 8 + len(js) + 8 + offset
    header = struct.pack("<IIIII", 0x46546C67, 2, total, len(js), 0x4E4F534A)
    return b"".join([header, js, struct.pack("<II", offset, 0x004E4942), *bin_chunks])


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
