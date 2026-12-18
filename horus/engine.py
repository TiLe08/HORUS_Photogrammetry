"""Photogrammetry engine adapter for OpenDroneMap (ODM).
Modes: native (ODM Windows/Linux build with run.bat/run.sh), docker (opendronemap/odm[:gpu]),
nodeodm (a NodeODM/WebODM processing node on another machine, e.g. an office workstation)."""
from __future__ import annotations
import json, os, platform, re, shutil, subprocess, sys, time, zipfile
from pathlib import Path
import httpx
from . import ROOT
from .config import load_settings, CACHE
from .jobs import Job, Cancelled
from . import odmplan


class OdmError(RuntimeError):
    """ODM stopped with an error. oom: it looks like it ran out of memory; stage: the stage that failed."""
    def __init__(self, rc: int, stage: str | None, oom: bool, tail: list[str]):
        super().__init__("odm_out_of_memory" if oom else f"ODM exited with code {rc} in stage {stage or '?'}. See log.")
        self.rc, self.stage, self.oom, self.tail = rc, stage, oom, tail

STAGES = [("dataset", 0, 5), ("split", 5, 5), ("merge", 5, 5), ("opensfm", 5, 25), ("openmvs", 25, 50),
          ("odm_filterpoints", 50, 52), ("odm_meshing", 52, 60), ("mvs_texturing", 60, 70),
          ("odm_georeferencing", 70, 80), ("odm_dem", 80, 90), ("odm_orthophoto", 90, 98),
          ("odm_report", 98, 99), ("odm_postprocess", 99, 100)]
STAGE_RANGE = {s: (a, b) for s, a, b in STAGES}

PRESETS = {
    # mesh-size in faces of the 3D model; orthophoto resolution in cm/px (ODM caps it at the image GSD)
    "preview": {"feature-quality": "medium", "pc-quality": "low", "mesh-size": 300000, "mesh-octree-depth": 10,
                "orthophoto-resolution": 5, "dem-resolution": 10},
    "standard": {"feature-quality": "high", "pc-quality": "medium", "mesh-size": 1000000, "mesh-octree-depth": 11,
                 "orthophoto-resolution": 2, "dem-resolution": 5},
    "high": {"feature-quality": "high", "pc-quality": "high", "mesh-size": 2000000, "mesh-octree-depth": 12,
             "orthophoto-resolution": 1.5, "dem-resolution": 3},
}
COMMON = {"use-3dmesh": True, "dsm": True, "dtm": True, "cog": True, "pc-classify": False,
          "skip-report": True}          # HORUS makes its own report; ODM's PDF report only costs time
# "fast": the dense point cloud skips its refinement pass (about half the time of the slowest stage) and the
# texture skips global colour levelling. Geometry and scale come from the same camera alignment as before.
SPEED = {"balanced": {}, "fast": {"pc-skip-geometric": True, "texturing-skip-global-seam-leveling": True}}


def _which_odm_native(path: str) -> Path | None:
    """Find ODM's run.bat/run.sh: the folder set in Settings, then the folder Install_ODM.bat registered
    (tools/bin/odm_ok.txt), then the usual install folders. A stale setting never hides a working install."""
    cands = []
    if path:
        p = Path(path)
        cands.append(p.parent if p.suffix.lower() in (".bat", ".sh") else p)
    reg = ROOT / "tools" / "bin" / "odm_ok.txt"
    try:
        line = reg.read_text(encoding="utf-8-sig").strip().splitlines()[0].strip()
        if line:
            cands.append(Path(line))
    except (OSError, IndexError):
        pass
    cands += [Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "ODM", Path("C:/ODM"),
              Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "ODM", Path.home() / "ODM"]
    for c in cands:
        for name in ("run.bat", "run.sh"):
            if str(c) and (c / name).exists():
                return c / name
    return None


def _run_quiet(cmd: list[str], timeout: float = 8) -> tuple[int, str]:
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return r.returncode, (r.stdout or "") + (r.stderr or "")
    except (OSError, subprocess.TimeoutExpired) as exc:
        return -1, str(exc)


def system_info() -> dict:
    """What can this machine do? Shown on the system check page and used to pick defaults."""
    s = load_settings()["odm"]
    info = {"os": platform.system(), "python": sys.version.split()[0], "cpus": os.cpu_count() or 1}
    try:
        import psutil  # optional
        vm = psutil.virtual_memory()
        info["ram_gb"] = round(vm.total / 2**30, 1)
        info["ram_free_gb"] = round(vm.available / 2**30, 1)
        info["swap_gb"] = round(psutil.swap_memory().total / 2**30, 1)
    except Exception:
        info["ram_gb"] = _ram_gb()
    if os.environ.get("HORUS_TEST_RAM_GB"):      # for testing the memory levels on a big machine
        info["ram_gb"] = float(os.environ["HORUS_TEST_RAM_GB"]); info["swap_gb"] = 0.0
    rc, out = _run_quiet(["nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader"])
    info["gpu"] = [l.strip() for l in out.splitlines() if l.strip()] if rc == 0 else []
    native = _which_odm_native(s.get("native_path", ""))
    info["odm_native"] = str(native) if native else None
    rc, out = _run_quiet(["docker", "info", "--format", "{{.ServerVersion}}"])
    info["docker"] = out.strip() if rc == 0 else None
    info["nodeodm"] = s.get("node_url") or None
    info["engine"] = pick_mode(info, s)
    try:
        du = shutil.disk_usage(CACHE.parent)
        info["disk_free_gb"] = round(du.free / 2**30, 1)
    except OSError:
        info["disk_free_gb"] = None
    return info


def _ram_gb() -> float | None:
    try:
        if platform.system() == "Windows":
            import ctypes

            class MS(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                            ("ullTotalPhys", ctypes.c_ulonglong), ("a", ctypes.c_ulonglong * 6)]
            m = MS(); m.dwLength = ctypes.sizeof(MS)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
            return round(m.ullTotalPhys / 2**30, 1)
        return round(os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30, 1)
    except Exception:
        return None


def test_engine() -> dict:
    """Check that the configured engine really starts (not only that its files exist)."""
    info = system_info()
    mode = info.get("engine")
    if mode == "native":
        exe = Path(info["odm_native"])
        rc, out = _run_quiet([str(exe), "--help"], timeout=300)
        ok = "project-path" in out          # exit codes of .bat files are unreliable; the help text is not
        ver = (exe.parent / "VERSION").read_text().strip() if (exe.parent / "VERSION").exists() else None
        return {"ok": ok, "mode": mode, "version": ver, "detail": "" if ok else out[-1500:]}
    if mode == "docker":
        image = load_settings()["odm"].get("docker_image") or "opendronemap/odm"
        rc, out = _run_quiet(["docker", "image", "inspect", image], timeout=30)
        res = {"ok": True, "mode": mode, "detail": "" if rc == 0 else "image_not_pulled"}
        if platform.system() == "Windows":
            res["wsl"] = wsl_memory()
        return res
    if mode == "nodeodm":
        try:
            r = httpx.get(load_settings()["odm"]["node_url"].rstrip("/") + "/info", timeout=10)
            return {"ok": r.status_code == 200, "mode": mode, "version": r.json().get("engineVersion")}
        except Exception as exc:
            return {"ok": False, "mode": mode, "detail": str(exc)}
    return {"ok": False, "mode": None, "detail": "odm_not_found"}


def wsl_memory() -> dict:
    """Docker Desktop on Windows runs ODM in a WSL2 VM that by default gets only half of the RAM.
    Report the current .wslconfig limits."""
    f = Path.home() / ".wslconfig"
    txt = f.read_text(encoding="utf-8", errors="replace") if f.exists() else ""
    get = lambda k: (re.search(rf"^\s*{k}\s*=\s*(\S+)", txt, re.M | re.I) or [None, None])[1]
    return {"file": str(f), "memory": get("memory"), "swap": get("swap")}


def set_wsl_memory() -> dict:
    """Give the WSL2 VM (Docker) 80 % of the RAM plus swap of the RAM size: large jobs then swap instead of
    being killed. Takes effect after 'wsl --shutdown' / Docker restart."""
    ram = (system_info().get("ram_gb") or 16)
    f = Path.home() / ".wslconfig"
    lines = f.read_text(encoding="utf-8", errors="replace").splitlines() if f.exists() else []
    if f.exists():
        shutil.copy2(f, f.with_suffix(".horus-backup"))
    want = {"memory": f"{int(ram * 0.8)}GB", "swap": f"{int(ram)}GB"}
    out, in_wsl2, seen = [], False, set()
    for l in lines:
        sec = re.match(r"^\s*\[(.+)\]", l)
        if sec:
            if in_wsl2:
                out += [f"{k}={v}" for k, v in want.items() if k not in seen]
            in_wsl2 = sec.group(1).strip().lower() == "wsl2"
        m = re.match(r"^\s*(memory|swap)\s*=", l, re.I)
        if in_wsl2 and m:
            k = m.group(1).lower(); seen.add(k); out.append(f"{k}={want[k]}"); continue
        out.append(l)
    if in_wsl2:
        out += [f"{k}={v}" for k, v in want.items() if k not in seen]
    elif not any(re.match(r"^\s*\[wsl2\]", l, re.I) for l in lines):
        out += ["[wsl2]"] + [f"{k}={v}" for k, v in want.items()]
    f.write_text("\n".join(out) + "\n", encoding="utf-8")
    return wsl_memory()


def pick_mode(info: dict, s: dict) -> str | None:
    mode = s.get("mode", "auto")
    if mode != "auto":
        return mode
    if info.get("odm_native"):
        return "native"
    if info.get("docker"):
        return "docker"
    if info.get("nodeodm"):
        return "nodeodm"
    return None


def estimate(n_images: int, preset: str, info: dict, low_memory: bool = False, speed: str = "balanced") -> dict:
    """Runtime, memory and disk estimate, plus the memory level HORUS will use on this computer."""
    per_img = {"preview": 2.0, "standard": 5.0, "high": 11.0}[preset]   # CPU seconds per image, 8 cores
    cores = max(1, info.get("cpus") or 4)
    gpu = bool(info.get("gpu"))
    pl = odmplan.plan(n_images, preset, info, PRESETS[preset], 2 if low_memory else 0)
    conc = pl["options"].get("max-concurrency") or cores
    slow = {0: 1.0, 1: 1.1, 2: 0.9, 3: 1.25, 4: 1.6}[pl["level"]] * max(1.0, cores / max(1, conc)) ** 0.5
    minutes = n_images * per_img * 8 / cores / 60 * (0.55 if gpu else 1.0) * slow * (0.65 if speed == "fast" else 1) + 3
    disk = n_images * {"preview": 0.012, "standard": 0.03, "high": 0.06}[preset] * (1.4 if "split" in pl["options"] else 1) + 1
    warn = []
    if pl["level"] >= 3:
        warn.append("chunked")
    if pl["need_gb"] > pl["usable_gb"]:
        warn.append("ram")
    if info.get("disk_free_gb") and disk > info["disk_free_gb"]:
        warn.append("disk")
    return {"minutes": round(minutes), "ram_gb": pl["need_gb"], "ram_full_gb": pl["need_full_gb"],
            "usable_gb": pl["usable_gb"], "disk_gb": round(disk, 1), "level": pl["level"],
            "chunk": pl["options"].get("split"), "warnings": warn}


def build_args(opts: dict, boundary_file: Path | None, gcp_file: Path | None, info: dict,
               overrides: dict | None = None) -> list[str]:
    preset = PRESETS.get(opts.get("preset", "standard"), PRESETS["standard"])
    o = dict(COMMON) | dict(preset) | SPEED.get(opts.get("speed") or "balanced", {})
    for k in ("orthophoto-resolution", "mesh-size", "feature-quality", "pc-quality"):
        if opts.get(k):
            o[k] = opts[k]
    s = load_settings()["odm"]
    if s.get("max_concurrency"):
        o["max-concurrency"] = s["max_concurrency"]
    if not s.get("use_gpu", True):
        o["no-gpu"] = True
    for k, v in (overrides or {}).items():
        if k == "max-concurrency" and o.get(k):
            v = min(int(v), int(o[k]))
        o[k] = v
    if boundary_file:
        o["boundary"] = str(boundary_file)
    else:
        o["auto-boundary"] = True
    if gcp_file:
        o["gcp"] = str(gcp_file)
    if opts.get("rerun_from"):
        o["rerun-from"] = opts["rerun_from"]
    args = []
    for k, v in o.items():
        if v is True:
            args.append("--" + k)
        elif v is False or v is None:
            continue
        else:
            args += ["--" + k, str(v)]
    return args


def _progress_from_line(line: str, job: Job, state: dict) -> None:
    """Map ODM log lines to progress. In split-merge mode every chunk (submodel) runs the whole ODM chain as
    a child process; those lines are mapped into the range of the outer split stage."""
    m = re.search(r"Dataset has been split into (\d+) submodels", line)
    if m:
        state["sm_total"] = int(m.group(1))
        return
    m = re.search(r"Processing submodel_(\d+)", line)
    if m and state.get("sm_total"):
        state["sm_idx"], state["inner"] = int(m.group(1)), True
        return
    if state.get("inner") and "Finished odm_postprocess stage" in line:
        state["inner"] = False
        return
    m = re.search(r"Running (\w+) stage", line)
    if m and m.group(1) in STAGE_RANGE:
        st = m.group(1)
        a, b = STAGE_RANGE[st]
        msg = ""
        if state.get("inner"):
            k, sm = state.get("sm_idx", 0), state["sm_total"]
            span = 82 / sm
            a, b = 8 + span * (k + a / 100), 8 + span * (k + b / 100)
            msg = f"{k + 1}/{sm}"
        else:
            state["outer"] = st
            if st == "merge" and state.get("sm_total"):
                a, b = 90, 92
        state["stage"], state["range"] = st, (a, b)
        job.update(progress=max(job.progress, a) if state.get("sm_total") else a, stage=st, message=msg)
        return
    a, b = state.get("range", (0, 5))
    if state.get("stage") not in ("opensfm", "openmvs", "mvs_texturing"):
        return
    frac = None
    m = re.search(r"\((\d+(?:\.\d+)?)%", line)
    if m:
        frac = float(m.group(1)) / 100
    else:
        m = re.search(r"\b(\d+)\s*/\s*(\d+)\b", line)
        if m and int(m.group(2)) > 0:
            frac = int(m.group(1)) / int(m.group(2))
    if frac is not None and 0 <= frac <= 1:
        job.update(progress=max(job.progress, a + (b - a) * frac * 0.95))


def failed_stage(state: dict) -> str | None:
    """The outer ODM stage that failed (inside split-merge every chunk failure counts as 'split')."""
    if state.get("outer") == "split" and state.get("sm_total"):
        return "split"
    return state.get("outer") or state.get("stage")


# ---- live progress inside long stages -------------------------------------------------------------------------
# ODM runs OpenMVS with "-v 0", so the dense point cloud stage prints nothing for hours and Python block-buffers
# what little there is. The watcher therefore counts the files ODM writes (features, matches, undistorted images,
# depth maps) and samples the CPU use of the ODM process tree. If nothing changes and the CPU is idle for a long
# time, the run is reported as stalled (it is not killed: the user decides).
STALL_MIN = 25


def _count(d: Path, pattern: str) -> int:
    try:
        return sum(1 for _ in d.glob(pattern))
    except OSError:
        return 0


def _newest_mtime(d: Path) -> float:
    best = 0.0
    try:
        for root, _dirs, files in os.walk(d):
            for f in files:
                try:
                    best = max(best, os.stat(os.path.join(root, f)).st_mtime)
                except OSError:
                    pass
    except OSError:
        pass
    return best


def stage_files_progress(root: Path, stage: str, n_images: int) -> dict | None:
    """Progress of a running ODM stage from the files it has written so far: {what, done, total, frac}."""
    osfm = root / "opensfm"
    if stage == "opensfm":
        n = max(1, n_images)
        und = _count(osfm / "undistorted" / "images", "*")
        if und:
            return {"what": "undistort", "done": und, "total": n, "frac": 0.8 + 0.2 * min(1, und / n)}
        if (osfm / "reconstruction.json").exists():
            return {"what": "reconstruct", "done": 1, "total": 1, "frac": 0.75}
        mt = _count(osfm / "matches", "*_matches.pkl.gz")
        if mt:
            return {"what": "matches", "done": mt, "total": n, "frac": 0.35 + 0.35 * min(1, mt / n)}
        ft = _count(osfm / "features", "*.features.npz")
        if ft:
            return {"what": "features", "done": ft, "total": n, "frac": 0.35 * min(1, ft / n)}
        return None
    if stage == "openmvs":
        mvs = osfm / "undistorted" / "openmvs"
        n = _count(osfm / "undistorted" / "images", "*") or max(1, n_images)
        if (mvs / "scene_dense.ply").exists() or _count(mvs, "scene_dense*.ply"):
            return {"what": "fusion", "done": 1, "total": 1, "frac": 0.95}
        dm = mvs / "depthmaps"
        ids = {f.name.split(".")[0] for f in dm.glob("depth*.dmap")} if dm.exists() else set()
        geo = _count(dm, "*.geo.dmap") if dm.exists() else 0
        if geo:
            return {"what": "depthmaps_geo", "done": geo, "total": n, "frac": 0.6 + 0.3 * min(1, geo / n)}
        if ids:
            return {"what": "depthmaps", "done": len(ids), "total": n, "frac": 0.6 * min(1, len(ids) / n)}
        return None
    return None


def aligned_cameras(root: Path) -> int:
    """How many images OpenSfM placed in its largest reconstruction (0 if unknown)."""
    try:
        rec = json.loads((root / "opensfm" / "reconstruction.json").read_text(encoding="utf-8"))
        return max((len(r.get("shots", {})) for r in rec), default=0)
    except (OSError, ValueError, TypeError, AttributeError):
        return 0


class _Watcher:
    def __init__(self, job: Job, root: Path, state: dict, proc, n_images: int, every: float = 15.0):
        import threading
        self.job, self.root, self.state, self.proc, self.n = job, root, state, proc, n_images
        self.every, self.stop = every, threading.Event()
        self.last_change, self.last_mtime, self.cpu_prev = time.time(), 0.0, None
        self.last_tick, self.asleep_s = time.time(), 0.0
        self.aligned = None
        self.thread = threading.Thread(target=self._loop, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.stop.set()
        self.thread.join(timeout=5)
        self.job.activity = None

    def _cpu(self) -> float | None:
        """CPU use of the ODM process tree in % of one core since the last call."""
        try:
            import psutil
            p = psutil.Process(self.proc.pid)
            procs = [p] + p.children(recursive=True)
            tot = 0.0
            for q in procs:
                try:
                    c = q.cpu_times(); tot += c.user + c.system
                except psutil.Error:
                    pass
        except Exception:
            return None
        now = time.time()
        prev, self.cpu_prev = self.cpu_prev, (now, tot)
        if not prev or now <= prev[0]:
            return None
        return max(0.0, 100.0 * (tot - prev[1]) / (now - prev[0]))

    def tick(self) -> None:
        now = time.time()
        gap = now - self.last_tick - self.every
        self.last_tick = now
        if gap > 120:          # the computer was asleep: ODM was frozen, not stuck
            self.asleep_s += gap
            self.last_change += gap
            self.cpu_prev = None
        st = self.state.get("stage")
        root = self.root
        if self.state.get("inner"):
            root = self.root / "submodels" / ("submodel_%04d" % self.state.get("sm_idx", 0))
        mt = _newest_mtime(root / "opensfm") if st in ("opensfm", "openmvs") else _newest_mtime(root)
        now = time.time()
        if mt > self.last_mtime:                       # ODM wrote something since the last look
            if self.last_mtime:
                self.last_change = now
            self.last_mtime = mt
        self.last_change = max(self.last_change, self.state.get("last_line", 0))
        cpu = self._cpu()
        act = {"idle_min": round((now - self.last_change) / 60, 1), "cpu": None if cpu is None else round(cpu),
               "asleep_min": round(self.asleep_s / 60)}
        fp = stage_files_progress(root, st, self.n) if st else None
        if fp:
            act.update(what=fp["what"], done=fp["done"], total=fp["total"])
            a, b = self.state.get("range", STAGE_RANGE.get(st, (0, 0)))
            self.job.update(progress=max(self.job.progress, a + (b - a) * fp["frac"]))
        if self.aligned is None and st not in (None, "dataset", "split", "merge", "opensfm"):
            self.aligned = aligned_cameras(root)
        if self.aligned:
            act["aligned"], act["images"] = self.aligned, self.n
        act["stalled"] = act["idle_min"] >= STALL_MIN and (cpu is not None and cpu < 3)
        self.job.activity = act

    def _loop(self):
        keep_awake(True)
        try:
            while not self.stop.wait(self.every):
                keep_awake(True)
                try:
                    self.tick()
                except Cancelled:
                    return
                except Exception:
                    pass
        finally:
            keep_awake(False)


def keep_awake(on: bool) -> None:
    """Stop Windows from going to sleep while ODM works (the screen may still turn off). Without this an idle
    work laptop sleeps and ODM only runs during the short hourly maintenance wake-ups: days instead of hours.
    The request belongs to the calling thread and ends with it."""
    if platform.system() != "Windows":
        return
    try:
        import ctypes
        ES_CONTINUOUS, ES_SYSTEM_REQUIRED = 0x80000000, 0x00000001
        ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS | (ES_SYSTEM_REQUIRED if on else 0))
    except Exception:
        pass


def kill_leftover_odm(work: Path) -> int:
    """Stop every process that works on this project's ODM folder (also ones left over from an earlier HORUS
    session or a cancel that only reached run.bat). Returns how many were stopped."""
    try:
        import psutil
    except ImportError:
        return 0
    key = str(work).lower()
    me = os.getpid()
    hits = []
    for q in psutil.process_iter(["pid", "cmdline"]):
        try:
            if q.info["pid"] == me:
                continue
            cl = " ".join(q.info["cmdline"] or []).lower()
            if key in cl or key.replace("\\", "/") in cl:
                hits.append(q)
        except (psutil.Error, OSError):
            pass
    for q in hits:
        try:
            for c in q.children(recursive=True):
                try:
                    c.kill()
                except psutil.Error:
                    pass
            q.kill()
        except psutil.Error:
            pass
    return len(hits)


def run_odm(job: Job, work: Path, name: str, args: list[str], mode: str, logf: Path) -> None:
    """Run ODM on work/name (which contains images/). Raises on failure."""
    s = load_settings()["odm"]
    info_gpu = s.get("use_gpu", True)
    if mode == "nodeodm":
        return _run_nodeodm(job, work, name, args, logf)
    if mode == "native":
        exe = _which_odm_native(s.get("native_path", ""))
        if not exe:
            raise RuntimeError("odm_not_found")
        cmd = [str(exe), "--project-path", str(work), name] + args
        cwd = exe.parent
    elif mode == "docker":
        image = s.get("docker_image") or "opendronemap/odm"
        has_gpu = info_gpu and _run_quiet(["nvidia-smi"])[0] == 0
        cname = f"horus-{job.id}"
        mapped = [a.replace(str(work), "/datasets") for a in args]
        cmd = ["docker", "run", "--rm", "--name", cname, "-e", "PYTHONUNBUFFERED=1", "-v", f"{work}:/datasets"]
        if has_gpu:
            cmd += ["--gpus", "all"]
            image = image.split(":")[0] + ":gpu"
        cmd += [image, "--project-path", "/datasets", name] + mapped
        cwd = work
        job.on_cancel = lambda: _run_quiet(["docker", "kill", cname], 20)
    else:
        raise RuntimeError("odm_not_found")
    job.log("$ " + " ".join(cmd))
    state: dict = {}
    tail: list[str] = []
    # below-normal priority: the laptop stays usable while ODM works (it only gets slower, never stuck)
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0)
    if mode == "native":
        n = kill_leftover_odm(work)        # never two ODM runs on the same project folder
        if n:
            job.log(f"Stopped {n} leftover ODM process(es) of this project.")
    if mode == "native" and platform.system() != "Windows" and shutil.which("nice"):
        cmd = ["nice", "-n", "10"] + cmd
    env = dict(os.environ, PYTHONUNBUFFERED="1", ODM_NONINTERACTIVE="1")   # ODM's log lines arrive at once
    n_images = _count(work / name / "images", "*")
    with open(logf, "a", encoding="utf-8", errors="replace") as lf:
        proc = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                encoding="utf-8", errors="replace", bufsize=1, creationflags=flags,
                                stdin=subprocess.DEVNULL, env=env)
        prev_cancel = job.on_cancel
        def kill():
            if prev_cancel:
                prev_cancel()
            try:
                if platform.system() == "Windows":   # run.bat -> python -> OpenMVS: kill the whole tree
                    subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True,
                                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), timeout=30)
                proc.kill()
            except (OSError, subprocess.SubprocessError):
                pass
            if mode == "native":
                kill_leftover_odm(work)
        job.on_cancel = kill
        watcher = _Watcher(job, work / name, state, proc, n_images)
        watcher.__enter__()
        try:
            _pump(proc, lf, job, state, tail, kill)
        finally:
            watcher.__exit__()
        rc = proc.wait()
    if job.cancel_requested:
        raise Cancelled()
    if rc != 0:
        raise OdmError(rc, failed_stage(state), odmplan.looks_like_oom(rc, tail), tail)


def _pump(proc, lf, job: Job, state: dict, tail: list, kill) -> None:
    for line in proc.stdout:
        line = re.sub(r"\x1b\[[0-9;]*m", "", line)
        lf.write(line)
        job.log(line)
        tail.append(line.strip())
        if len(tail) > 40:
            del tail[0]
        state["last_line"] = time.time()
        try:
            _progress_from_line(line, job, state)
        except Cancelled:
            kill()
            raise


def _run_nodeodm(job: Job, work: Path, name: str, args: list[str], logf: Path) -> None:
    """Send the job to a NodeODM node (REST API) and download results into work/name."""
    s = load_settings()["odm"]
    base = (s.get("node_url") or "").rstrip("/")
    token = s.get("node_token") or ""
    q = {"token": token} if token else {}
    imgdir = work / name / "images"
    files = sorted(p for p in imgdir.iterdir() if p.is_file())
    options = []
    i = 0
    while i < len(args):
        k = args[i][2:]
        if i + 1 < len(args) and not args[i + 1].startswith("--"):
            v = args[i + 1]; i += 2
        else:
            v = True; i += 1
        if k in ("boundary", "gcp"):
            continue
        options.append({"name": k, "value": v})
    with httpx.Client(timeout=120) as c:
        r = c.post(f"{base}/task/new/init", params=q, data={"name": name, "options": json.dumps(options)})
        r.raise_for_status()
        uid = r.json()["uuid"]
        job.on_cancel = lambda: httpx.post(f"{base}/task/cancel", params=q, data={"uuid": uid}, timeout=20)
        for k, f in enumerate(files):
            with open(f, "rb") as fh:
                c.post(f"{base}/task/new/upload/{uid}", params=q, files={"images": (f.name, fh)}).raise_for_status()
            job.update(progress=5 * (k + 1) / len(files), stage="upload", message=f"{k + 1}/{len(files)}")
        c.post(f"{base}/task/new/commit/{uid}", params=q).raise_for_status()
        line_no = 0
        while True:
            time.sleep(5)
            info = c.get(f"{base}/task/{uid}/info", params=q | {"with_output": line_no}).json()
            out = info.get("output") or []
            line_no += len(out)
            with open(logf, "a", encoding="utf-8") as lf:
                for line in out:
                    lf.write(line + "\n"); job.log(line)
            job.update(progress=5 + 0.9 * float(info.get("progress", 0)))
            code = (info.get("status") or {}).get("code")
            if code == 40:
                break
            if code in (30, 50):
                raise RuntimeError("NodeODM task failed or was cancelled")
        job.update(stage="download", message="")
        zpath = work / f"{name}_all.zip"
        with c.stream("GET", f"{base}/task/{uid}/download/all.zip", params=q) as r:
            r.raise_for_status()
            with open(zpath, "wb") as fh:
                for chunk in r.iter_bytes(1 << 20):
                    fh.write(chunk)
        with zipfile.ZipFile(zpath) as z:
            z.extractall(work / name)
        zpath.unlink(missing_ok=True)
