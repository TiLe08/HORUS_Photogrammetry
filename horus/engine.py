"""Photogrammetry engine adapter for OpenDroneMap (ODM).
Modes: native (ODM Windows/Linux build with run.bat/run.sh), docker (opendronemap/odm[:gpu]),
nodeodm (a NodeODM/WebODM processing node on another machine, e.g. an office workstation)."""
from __future__ import annotations
import json, os, platform, re, shutil, subprocess, sys, time, zipfile
from pathlib import Path
import httpx
from .config import load_settings, CACHE
from .jobs import Job, Cancelled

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
COMMON = {"use-3dmesh": True, "dsm": True, "dtm": True, "cog": True, "pc-classify": False}


def _which_odm_native(path: str) -> Path | None:
    if not path:
        cands = [Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "ODM",
                 Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "ODM", Path.home() / "ODM", Path("C:/ODM")]
    else:
        cands = [Path(path)]
    for c in cands:
        for name in ("run.bat", "run.sh"):
            if (c / name).exists():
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
        info["ram_gb"] = round(psutil.virtual_memory().total / 2**30, 1)
    except Exception:
        info["ram_gb"] = _ram_gb()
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


def estimate(n_images: int, preset: str, info: dict) -> dict:
    """Rough runtime and memory estimate so the user knows what a 1000-image job means on a laptop."""
    per_img = {"preview": 2.0, "standard": 5.0, "high": 11.0}[preset]   # CPU seconds per image, 8 cores
    ram_per_img = {"preview": 0.012, "standard": 0.028, "high": 0.06}[preset]
    cores = max(1, info.get("cpus") or 4)
    gpu = bool(info.get("gpu"))
    minutes = n_images * per_img * 8 / cores / 60 * (0.55 if gpu else 1.0) + 3
    ram = 3 + n_images * ram_per_img
    disk = n_images * {"preview": 0.012, "standard": 0.03, "high": 0.06}[preset] + 1
    warn = []
    if info.get("ram_gb") and ram > info["ram_gb"] * 0.85:
        warn.append("ram")
    if info.get("disk_free_gb") and disk > info["disk_free_gb"]:
        warn.append("disk")
    return {"minutes": round(minutes), "ram_gb": round(ram, 1), "disk_gb": round(disk, 1), "warnings": warn}


def build_args(opts: dict, boundary_file: Path | None, gcp_file: Path | None, info: dict) -> list[str]:
    preset = PRESETS.get(opts.get("preset", "standard"), PRESETS["standard"])
    o = dict(COMMON) | dict(preset)
    for k in ("orthophoto-resolution", "mesh-size", "feature-quality", "pc-quality"):
        if opts.get(k):
            o[k] = opts[k]
    s = load_settings()["odm"]
    if s.get("max_concurrency"):
        o["max-concurrency"] = s["max_concurrency"]
    if not s.get("use_gpu", True):
        o["no-gpu"] = True
    if opts.get("low_memory"):
        o["feature-quality"] = "medium"
        o["pc-quality"] = "low" if o.get("pc-quality") != "low" else "lowest"
        o["max-concurrency"] = min(int(o.get("max-concurrency") or 4), 4)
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
    m = re.search(r"Running (\w+) stage", line)
    if m and m.group(1) in STAGE_RANGE:
        a, b = STAGE_RANGE[m.group(1)]
        state["stage"], state["range"] = m.group(1), (a, b)
        job.update(progress=a, stage=m.group(1), message="")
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
        cmd = ["docker", "run", "--rm", "--name", cname, "-v", f"{work}:/datasets"]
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
    with open(logf, "a", encoding="utf-8", errors="replace") as lf:
        proc = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                encoding="utf-8", errors="replace", bufsize=1,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        prev_cancel = job.on_cancel
        def kill():
            if prev_cancel:
                prev_cancel()
            try:
                proc.kill()
            except OSError:
                pass
        job.on_cancel = kill
        for line in proc.stdout:
            line = re.sub(r"\x1b\[[0-9;]*m", "", line)
            lf.write(line)
            job.log(line)
            try:
                _progress_from_line(line, job, state)
            except Cancelled:
                kill()
                raise
        rc = proc.wait()
    if job.cancel_requested:
        raise Cancelled()
    if rc != 0:
        raise RuntimeError(f"ODM exited with code {rc}. See log.")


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
