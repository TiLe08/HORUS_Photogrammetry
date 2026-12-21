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


class LowMemoryTest(unittest.TestCase):
    def test_levels_follow_ram(self):
        from horus import odmplan, engine
        base = engine.PRESETS["standard"]
        big = {"ram_gb": 64, "cpus": 16}
        small = {"ram_gb": 8, "cpus": 4}
        self.assertEqual(odmplan.choose_level(300, "standard", big), 0)
        lv = odmplan.choose_level(800, "standard", small)
        self.assertGreaterEqual(lv, 3)
        o = odmplan.level_options(lv, base, 800, "standard", small)
        self.assertIn("split", o)
        self.assertLess(odmplan.ram_needed_gb(o["split"], "standard", lv), odmplan.usable_gb(small) + 0.01)

    def test_oom_detection_and_resume(self):
        from horus import odmplan, engine
        self.assertTrue(odmplan.looks_like_oom(1, ["[ERROR] Child returned 137"]))
        self.assertTrue(odmplan.looks_like_oom(3221225495, []))
        self.assertFalse(odmplan.looks_like_oom(1, ["[ERROR] No GPS"]))
        info = {"ram_gb": 16, "cpus": 8}
        o, rerun = odmplan.next_level_changes(0, "openmvs", engine.PRESETS["standard"], 200, "standard", info)
        self.assertIsNone(rerun)                      # plain resume keeps finished stages
        self.assertEqual(o["pc-quality"], "low")
        self.assertNotIn("feature-quality", o)        # opensfm already finished: not touched

    def test_pvsol_optimizer_budget(self):
        from horus import pvsol_opt
        n = 200
        xs, ys = np.meshgrid(np.linspace(-60, 60, n), np.linspace(-60, 60, n))
        V = np.stack([xs.ravel(), ys.ravel(), np.sin(xs.ravel() / 3) * np.cos(ys.ravel() / 4)], 1)
        idx = np.arange(n * n).reshape(n, n)
        a, b, c, d = idx[:-1, :-1].ravel(), idx[:-1, 1:].ravel(), idx[1:, 1:].ravel(), idx[1:, :-1].ravel()
        F = np.concatenate([np.stack([a, b, c], 1), np.stack([a, c, d], 1)]).astype(np.int32)
        r = pvsol_opt.optimize(Mesh(V, F), {"max_vertices": 6000, "detail_radius": 5, "context_radius": 30},
                               [[[-5, -5], [5, -5], [5, 5], [-5, 5]]])
        self.assertLessEqual(r["stats"]["vertices"], 6000)
        dens = [r["stats"]["zone_faces"][z] / max(1, r["stats"]["zone_input"][z]) for z in range(3)]
        self.assertGreater(dens[0], dens[1])          # detail zone keeps relatively more triangles
        self.assertGreater(dens[1], dens[2])


class FlatRoofTest(unittest.TestCase):
    def _roof(self):
        rng = np.random.default_rng(1)
        n = 160
        xs, ys = np.meshgrid(np.linspace(-5, 5, n), np.linspace(-4, 4, n))
        chim = (np.abs(xs - 1.5) < 0.3) & (np.abs(ys + 2) < 0.3)
        z = 3 - 0.75 * np.abs(ys) + np.where(chim, 1.0, 0) + rng.normal(0, 0.03, xs.shape)
        V = np.stack([xs.ravel(), ys.ravel(), z.ravel()], 1)
        idx = np.arange(n * n).reshape(n, n)
        a, b, c, d = idx[:-1, :-1].ravel(), idx[:-1, 1:].ravel(), idx[1:, 1:].ravel(), idx[1:, :-1].ravel()
        F = np.concatenate([np.stack([a, b, c], 1), np.stack([a, c, d], 1)]).astype(np.int32)
        S = []
        for sg in (1, -1):
            nrm = np.array([0, sg * 0.75, 1.0]); nrm /= np.linalg.norm(nrm)
            S.append({"normal": nrm.tolist(), "origin": [0, 0, 3.0],
                      "outline": [[-5, 0, 3], [5, 0, 3], [5, sg * 4, 0], [-5, sg * 4, 0]]})
        return V, F, S, chim

    def test_planes_flat_chimney_kept_scale_unchanged(self):
        from horus import pvsol_opt
        V, F, S, chim = self._roof()
        r = pvsol_opt.optimize(Mesh(V, F), {"max_vertices": 6000, "planarize": True, "plane_tol": 0.1},
                               [[[-6, -6], [6, -6], [6, 6], [-6, 6]]], surfaces=S)
        Vo = r["mesh"].V
        self.assertTrue(r["stats"]["scale_check"]["ok"])
        self.assertAlmostEqual(r["stats"]["scale_check"]["scale"], 1.0, places=3)
        cm = (np.abs(Vo[:, 0] - 1.5) < 0.5) & (np.abs(Vo[:, 1] + 2) < 0.5)
        self.assertAlmostEqual(Vo[cm, 2].max(), V[chim.ravel(), 2].max(), places=2)   # chimney height kept
        nrm = np.array(S[1]["normal"])
        res = np.abs((Vo[(Vo[:, 1] < 0) & ~cm] - [0, 0, 3]) @ nrm)
        self.assertLess(np.percentile(res, 95), 0.01)                                # roof flat to < 1 cm
        # footprint unchanged: extents in x/y identical within 1 cm
        self.assertTrue(np.allclose(Vo[:, :2].min(0), V[:, :2].min(0), atol=0.01))
        self.assertTrue(np.allclose(Vo[:, :2].max(0), V[:, :2].max(0), atol=0.01))

    def test_scale_check_catches_scaling(self):
        from horus import pvsol_opt
        V, F, S, _ = self._roof()
        self.assertTrue(pvsol_opt.verify_scale(V, V[::7])["ok"])
        self.assertFalse(pvsol_opt.verify_scale(V, V[::7] * 1.01)["ok"])
        self.assertFalse(pvsol_opt.verify_scale(V, V[::7] + [0.3, 0, 0])["ok"])


class OdmLocateTest(unittest.TestCase):
    def test_registered_install_beats_stale_setting(self):
        from horus import engine
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            odm = d / "My ODM (copy)"; odm.mkdir()
            (odm / "run.bat").write_text("@echo off")
            (d / "tools" / "bin").mkdir(parents=True)
            (d / "tools" / "bin" / "odm_ok.txt").write_text("\ufeff" + str(odm) + "\r\n", encoding="utf-8")
            old = engine.ROOT
            engine.ROOT = d
            try:
                # a wrong folder in the settings must not hide the registered one
                self.assertEqual(engine._which_odm_native(str(d / "gone")), odm / "run.bat")
                # the setting may also name run.bat itself
                self.assertEqual(engine._which_odm_native(str(odm / "run.bat")), odm / "run.bat")
            finally:
                engine.ROOT = old


class StageWatchTest(unittest.TestCase):
    def test_depthmaps_and_stall(self):
        import subprocess, time as _t
        from horus import engine
        from horus.jobs import Job
        with tempfile.TemporaryDirectory() as d:
            root = Path(d) / "p"
            und = root / "opensfm" / "undistorted"
            (und / "images").mkdir(parents=True)
            for i in range(10):
                (und / "images" / f"{i}.tif").write_bytes(b"x")
            dm = und / "openmvs" / "depthmaps"; dm.mkdir(parents=True)
            for i in range(4):
                (dm / f"depth{i:04d}.dmap").write_bytes(b"x")
            import json as _j
            (root / "opensfm" / "reconstruction.json").write_text(_j.dumps([{"shots": {str(i): {} for i in range(11)}}, {"shots": {"a": {}}}]))
            self.assertEqual(engine.aligned_cameras(root), 11)
            fp = engine.stage_files_progress(root, "openmvs", 12)
            self.assertEqual((fp["what"], fp["done"], fp["total"]), ("depthmaps", 4, 10))
            job = Job("p", "photogrammetry")
            state = {"stage": "openmvs", "range": (25, 50)}
            proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
            try:
                w = engine._Watcher(job, root, state, proc, 12)
                w.tick()
                self.assertAlmostEqual(job.progress, 25 + 25 * 0.6 * 0.4, places=3)
                self.assertFalse(job.activity["stalled"])
                # nothing written for a long time and an idle process -> stalled
                w.last_change = _t.time() - 60 * (engine.STALL_MIN + 1)
                w.tick()
                self.assertTrue(job.activity["stalled"])
                # a new depth map clears it again
                _t.sleep(0.05); (dm / "depth0005.dmap").write_bytes(b"x")
                w.tick()
                self.assertFalse(job.activity["stalled"])
                self.assertEqual(job.activity["done"], 5)
                # a 3-hour sleep of the computer is reported as sleep, not as a stall
                w.last_tick -= 3 * 3600; w.last_change -= 3 * 3600
                w.tick()
                self.assertEqual(job.activity["asleep_min"], 180)
                self.assertFalse(job.activity["stalled"])
            finally:
                proc.kill()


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

    def test_ui_files_are_revalidated_after_updates(self):
        c = TestClient(app)
        r = c.get("/js/model.js")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.headers.get("cache-control"), "no-cache")
        self.assertIsNone(c.get("/vendor/three/build/three.module.js").headers.get("cache-control"))
        # index.html points at addresses that change with every program update
        from horus.server import BUILD
        html = c.get("/").text
        self.assertIn(f'"/b/{BUILD}/js/main.js"', html)
        self.assertIn(f'"/b/{BUILD}/css/app.css"', html)
        r = c.get(f"/b/{BUILD}/js/model.js")
        self.assertEqual(r.status_code, 200)
        self.assertIn("javascript", r.headers["content-type"])
        self.assertIn("immutable", r.headers["cache-control"])
        self.assertEqual(c.get("/b/old/js/model.js").headers["cache-control"], "no-cache")
        self.assertEqual(c.get(f"/b/{BUILD}/../horus/server.py").status_code, 404)
        self.assertEqual(c.get(f"/b/{BUILD}/index.html").status_code, 404)


if __name__ == "__main__":
    unittest.main()
