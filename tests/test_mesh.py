"""Regression cases for lossless large-mesh processing."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

from horus import mesh, meshops


class MeshTest(unittest.TestCase):
    def test_obj_batches_and_materials(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(mesh, "_OBJ_BATCH", 3):
            obj = Path(folder) / "model.obj"
            obj.with_suffix(".mtl").write_text("newmtl a\nmap_Kd roof.jpg\n")
            obj.write_text(
                "mtllib model.mtl\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\n"
                "vt 0 0 1\nvt 1 0\nvt 1 1\nvt 0 1\n"
                "usemtl a\nf 1/4 2/3 3/2\nf 1/4 3/2 4/1\n"
                "usemtl b\nf -4/1/1 -3/2/1 -2/3/1 -1/4/1\n"
                "f 4/1 3/2 2/3")
            m = mesh.read_obj(obj)
            self.assertEqual(m.materials[0]["texture"], str(obj.with_name("roof.jpg").resolve()))
            self.assertEqual(m.materials[1]["name"], "b")
            np.testing.assert_array_equal(m.M, [0, 0, 1, 1, 1])
            np.testing.assert_array_equal(m.F, [[0, 1, 2], [0, 2, 3], [0, 1, 2], [0, 2, 3], [3, 2, 1]])
            np.testing.assert_array_equal(m.FT, [[3, 2, 1], [3, 1, 0], [0, 1, 2], [0, 2, 3], [0, 1, 2]])
            np.testing.assert_array_equal(m.UV, m.V[:, :2])
            self.assertEqual(m.V.dtype, np.float64)
            self.assertEqual(m.UV.dtype, np.float32)

    def test_plain_and_empty_obj(self):
        with tempfile.TemporaryDirectory() as folder:
            obj = Path(folder) / "model.obj"
            obj.write_text("")
            self.assertEqual(mesh.read_obj(obj).F.shape, (0, 3))
            obj.write_text("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n")
            m = mesh.read_obj(obj)
            self.assertIsNone(m.FT)
            np.testing.assert_array_equal(m.F, [[0, 1, 2]])

    def test_components_by_shared_vertex(self):
        vertices = np.zeros((12, 3))
        faces = np.array([[7, 8, 9], [0, 1, 2], [3, 4, 7], [5, 5, 5]], np.int32)
        np.testing.assert_array_equal(meshops.components(mesh.Mesh(vertices, faces)), [0, 1, 0, 2])
        self.assertEqual(meshops.components(mesh.Mesh(vertices, faces[:0])).size, 0)

    def test_normal_accumulation_order(self):
        rng = np.random.default_rng(42)
        m = mesh.Mesh(rng.normal(size=(100, 3)), rng.integers(0, 99, (500, 3), dtype=np.int32))
        a, b, c = (m.V[m.F[:, i]] for i in range(3))
        normals = np.cross(b - a, c - a)
        expected = np.zeros_like(m.V)
        for i in range(3):
            np.add.at(expected, m.F[:, i], normals)
        expected /= np.maximum(np.linalg.norm(expected, axis=1), 1e-12)[:, None]
        np.testing.assert_array_equal(m.vertex_normals(), expected)

    def test_glb_seams_and_padding(self):
        import json
        import struct

        v = np.array([[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]])
        f = np.array([[0, 1, 2], [2, 1, 0]], np.int32)
        uv = np.array([[0, 0], [1, 0], [0, 1], [.25, .75]], np.float32)
        m = mesh.Mesh(v, f, uv.copy(), np.array([[0, 1, 2], [2, 1, 3]], np.int32))
        glb = mesh.to_glb([{"mesh": m, "images": [b"abc"]}])
        magic, version, total, length, kind = struct.unpack_from("<5I", glb)
        self.assertEqual((magic, version, total, kind), (0x46546C67, 2, len(glb), 0x4E4F534A))
        doc = json.loads(glb[20:20 + length])
        size, kind = struct.unpack_from("<II", glb, 20 + length)
        self.assertEqual((size, kind), (len(glb) - 28 - length, 0x004E4942))
        self.assertEqual(doc["accessors"][0]["count"], 4)
        self.assertEqual(glb[-4:], b"abc\0")
        np.testing.assert_array_equal(m.UV, uv)
