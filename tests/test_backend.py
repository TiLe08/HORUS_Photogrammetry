"""Backend tests. Run:  .venv/Scripts/python -m unittest discover tests   (Windows)
                       .venv/bin/python -m unittest discover tests       (Linux/macOS)"""
import os, sys, tempfile, unittest
from pathlib import Path

TMP = tempfile.mkdtemp(prefix="horus_test_")
os.environ["HORUS_WORKSPACE"] = TMP
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from horus import geo, meshops, weather  # noqa: E402
from horus.mesh import Mesh  # noqa: E402
from horus.server import app  # noqa: E402


class GeoTest(unittest.TestCase):
    def test_roundtrip(self):
        f = geo.Frame.from_latlon(51.05, 13.74)
        x, y = f.wgs_to_local(51.0505, 13.7412)
        lat, lon = f.local_to_wgs(x, y)
        self.assertAlmostEqual(lat, 51.0505, places=7)
        self.assertAlmostEqual(lon, 13.7412, places=7)
        self.assertTrue(50 < y < 60 and 80 < x < 90)


class HistoryTest(unittest.TestCase):
    def test_undo_redo(self):
        d = Path(tempfile.mkdtemp()) / "model"
        V = np.random.rand(30, 3)
        F = np.array([[i, i + 1, i + 2] for i in range(27)], np.int32)
        h = meshops.History(d)
        h.push(Mesh(V, F), "import")
        m2 = meshops.op_smooth(h.load_current(), iterations=2)
        h.push(m2, "smooth")
        self.assertEqual(h.info()["current"], 1)
        h.undo()
        self.assertTrue(np.allclose(h.load_current().V, V))
        h.redo()
        self.assertTrue(np.allclose(h.load_current().V, m2.V))


class WeatherTest(unittest.TestCase):
    def test_synthetic(self):
        w = weather.synthetic(50.0, 10.0)
        self.assertEqual(len(w["ghi"]), 8760)
        self.assertTrue(900 < sum(w["ghi"]) / 1000 < 1250)


class ApiTest(unittest.TestCase):
    def test_project_lifecycle(self):
        c = TestClient(app)
        self.assertEqual(c.get("/api/system").status_code, 200)
        p = c.post("/api/projects", json={"name": "Test", "location": {"lat": 51.0, "lon": 10.0}}).json()
        pid = p["id"]
        plan = {"version": 1, "formations": [], "surfaces": []}
        self.assertTrue(c.put(f"/api/projects/{pid}/plan", json=plan).json()["ok"])
        self.assertEqual(c.get(f"/api/projects/{pid}/plan").json()["version"], 1)
        dup = c.post(f"/api/projects/{pid}/duplicate", json={"name": "Copy"}).json()
        self.assertNotEqual(dup["id"], pid)
        lay = {"modules": [{"id": "m1", "formation": "F1", "corners": [[0, 0, 0], [1, 0, 0], [1, 2, 0], [0, 2, 0]], "power": 445}]}
        r = c.post(f"/api/projects/{pid}/export/layout", json={"layout": lay, "format": "dxf"}).json()
        self.assertTrue(r["file"].endswith(".dxf"))
        self.assertEqual(c.delete(f"/api/projects/{pid}").status_code, 200)
        self.assertTrue(any(t.get("id", "").startswith(pid) or t.get("name") == "Test" for t in c.get("/api/projects/trash").json()))

    def test_workspace_is_gitignored(self):
        gi = (Path(__file__).resolve().parents[1] / ".gitignore").read_text()
        self.assertIn("workspace/", gi)


if __name__ == "__main__":
    unittest.main()
