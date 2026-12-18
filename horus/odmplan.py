"""Memory-aware ODM settings for large flights on small computers.

ODM's own guidance (docs.opendronemap.org, installation): about 4 GB RAM for 40 images, 16 GB for 250,
32 GB for 500, 64 GB for 1500 at default quality. A 16 GB laptop with 600 images would therefore crash.
HORUS avoids that in three ways:
1. Before the run it picks a "memory level" whose estimated peak fits into this computer's RAM
   (plus part of the page file): fewer parallel processes, lighter point cloud, and from level 3 on
   split-merge, where ODM reconstructs the flight in chunks one after another.
2. If ODM still runs out of memory, the run is not lost: HORUS detects the crash, moves one level down
   and resumes from the stage that failed (ODM keeps the results of the stages before it).
3. Split-merge does not merge the textured meshes (only orthophoto, DEM and point cloud), so HORUS merges
   the submodel meshes itself (see pipeline.merge_submodel_meshes).
"""
from __future__ import annotations
import math, re

STAGE_ORDER = ["dataset", "split", "merge", "opensfm", "openmvs", "odm_filterpoints", "odm_meshing",
               "mvs_texturing", "odm_georeferencing", "odm_dem", "odm_orthophoto", "odm_report", "odm_postprocess"]
STAGE_IDX = {s: i for i, s in enumerate(STAGE_ORDER)}

# which stage an option affects first (a resume must start there or earlier)
OPTION_STAGE = {"feature-quality": "opensfm", "matcher-neighbors": "opensfm", "use-hybrid-bundle-adjustment": "opensfm",
                "min-num-features": "opensfm", "pc-quality": "openmvs", "pc-filter": "odm_filterpoints",
                "mesh-octree-depth": "odm_meshing", "mesh-size": "odm_meshing",
                "texturing-skip-global-seam-leveling": "mvs_texturing", "split": "split", "split-overlap": "split"}

QUAL = ["lowest", "lowest", "low", "medium", "high", "ultra"]   # index 0 unused padding for "one step down"

LEVELS = [
    {"id": 0, "label": ["As selected", "Wie gewählt"]},
    {"id": 1, "label": ["Lean: fewer parallel processes, lighter point cloud",
                        "Schlank: weniger parallele Prozesse, leichtere Punktwolke"]},
    {"id": 2, "label": ["Low memory: lighter features, point cloud and mesh",
                        "Speicherarm: leichtere Merkmale, Punktwolke und Netz"]},
    {"id": 3, "label": ["Chunked: the flight is reconstructed in parts one after another",
                        "In Teilen: der Flug wird nacheinander in Teilstücken berechnet"]},
    {"id": 4, "label": ["Minimal: smallest chunks, one process at a time (slowest)",
                        "Minimal: kleinste Teilstücke, ein Prozess nach dem anderen (am langsamsten)"]},
]
MAX_LEVEL = 4

# relative peak memory of the presets and of each level (level 3/4 additionally split the job)
PRESET_FACTOR = {"preview": 0.45, "standard": 1.0, "high": 2.0}
LEVEL_FACTOR = [1.0, 0.7, 0.45, 0.45, 0.3]


def ram_needed_gb(n_images: int, preset: str = "standard", level: int = 0) -> float:
    """Peak memory of one ODM reconstruction of n images, after ODM's hardware table (standard quality)."""
    n = max(1, n_images)
    base = 3.0 + 0.058 * n if n <= 500 else 32.0 + 0.031 * (n - 500)
    return base * PRESET_FACTOR.get(preset, 1.0) * LEVEL_FACTOR[min(level, MAX_LEVEL)]


def usable_gb(info: dict) -> float:
    """RAM ODM may use: 80 % of physical memory plus a quarter of the page file / swap (slow but survivable)."""
    ram = info.get("ram_gb") or 8.0
    swap = info.get("swap_gb") or 0.0
    return ram * 0.8 + min(swap, ram) * 0.25


def chunk_size(preset: str, level: int, avail: float) -> int:
    """Largest submodel (images) whose reconstruction fits into avail GB at this level."""
    lo, hi = 30, 5000
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if ram_needed_gb(mid, preset, level) <= avail:
            lo = mid
        else:
            hi = mid - 1
    if level >= 4:
        lo = int(lo * 0.6)
    return max(30, lo)


def choose_level(n_images: int, preset: str, info: dict, minimum: int = 0) -> int:
    avail = usable_gb(info)
    for lv in range(minimum, 3):
        if ram_needed_gb(n_images, preset, lv) <= avail:
            return lv
    return max(minimum, 3)


def level_options(level: int, base: dict, n_images: int, preset: str, info: dict) -> dict:
    """Option overrides for a memory level. base: the options the preset would use."""
    o: dict = {}
    ram = info.get("ram_gb") or 8.0
    cpus = info.get("cpus") or 4
    if level >= 1:
        # parallel work is what makes ODM fast; a too-high value is caught by the out-of-memory recovery
        o["max-concurrency"] = max(1, min(cpus, max(2, int(ram // 3))))
        o["pc-quality"] = _down(base.get("pc-quality", "medium"))
        o["use-hybrid-bundle-adjustment"] = n_images > 300
    if level >= 2:
        o["max-concurrency"] = max(1, min(cpus, max(2, int(ram // 4))))
        o["feature-quality"] = _down(base.get("feature-quality", "high"))
        o["pc-quality"] = "low" if base.get("pc-quality") in ("high", "ultra", "medium") else "lowest"
        o["mesh-octree-depth"] = min(int(base.get("mesh-octree-depth", 11)), 10)
        o["matcher-neighbors"] = 8
        o["texturing-skip-global-seam-leveling"] = True
        o["use-hybrid-bundle-adjustment"] = True
    if level >= 3:
        size = chunk_size(preset, level, usable_gb(info))
        if size < n_images * 0.85:
            o["split"] = size
            o["split-overlap"] = 60
    if level >= 4:
        o["max-concurrency"] = 1
        o["pc-quality"] = "lowest"
        o["feature-quality"] = "low"
    return o


def _down(q: str) -> str:
    i = QUAL.index(q) if q in QUAL else 3
    return QUAL[max(1, i - 1)]


def plan(n_images: int, preset: str, info: dict, base: dict, forced_min: int = 0) -> dict:
    lv = choose_level(n_images, preset, info, forced_min)
    return {"level": lv, "options": level_options(lv, base, n_images, preset, info),
            "need_gb": round(ram_needed_gb(n_images, preset, lv), 1),
            "need_full_gb": round(ram_needed_gb(n_images, preset, 0), 1), "usable_gb": round(usable_gb(info), 1)}


# ---- out-of-memory detection ------------------------------------------------------------------------
# exit codes: 137/143 killed by the Linux OOM killer, 0xC0000017 STATUS_NO_MEMORY, 0xC0000409 (MSVC abort
# after std::bad_alloc), 0xC0000005 (access violation, often a failed allocation), 0xC000012D commit limit
OOM_CODES = {137, 143, -9, 9, 3221225495, 3221226505, 3221225477, 3221225773, -1073741801, -1073740791, -1073741819}
OOM_TEXT = re.compile(r"(MemoryError|bad_alloc|out of memory|Cannot allocate memory|not enough memory|"
                      r"Killed|std::bad|insufficient memory|paging file is too small|Child returned (137|143|3221225495|"
                      r"3221226505|3221225477|3221225773)|terminated by signal 9|ran out of memory)", re.I)


def looks_like_oom(rc: int, tail: list[str]) -> bool:
    if rc in OOM_CODES:
        return True
    return any(OOM_TEXT.search(l) for l in tail)


def next_level_changes(level: int, failed_stage: str | None, base: dict, n_images: int, preset: str,
                       info: dict) -> tuple[dict, str | None]:
    """Options for level+1 and the --rerun-from value for the resume (None = plain resume).

    A plain ODM run on an existing project continues where it stopped: every stage skips outputs that
    already exist, and inside split-merge every finished submodel is kept. So only options for the failed
    stage and later ones are lightened; earlier results are reused. Switching to chunks restarts at split."""
    old = level_options(level, base, n_images, preset, info)
    new = level_options(level + 1, base, n_images, preset, info)
    if "split" in old:                       # never re-split: finished submodels would be thrown away
        new["split"], new["split-overlap"] = old["split"], old["split-overlap"]
    elif "split" in new:
        return new, "split"
    fidx = STAGE_IDX.get(failed_stage or "dataset", 0)
    merged = dict(old)
    for k, v in new.items():
        s = OPTION_STAGE.get(k)
        if s is None or STAGE_IDX[s] >= fidx or failed_stage == "split":
            merged[k] = v
    return merged, None
