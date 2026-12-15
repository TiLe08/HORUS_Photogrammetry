# Architecture

```
HORUS.bat ─► .venv python -m horus ─► FastAPI on 127.0.0.1:8765 ─► browser UI (web/)
                                  │
                                  ├─ engine.py   OpenDroneMap: native / Docker (GPU) / NodeODM, progress parsing
                                  ├─ pipeline.py image import, AOI selection, ODM run, ingest into the local frame
                                  ├─ meshops.py  mesh edits with versioned History (undo/redo)
                                  ├─ detect.py   surfaces from DSM/DTM/orthophoto (RANSAC planes, facades, fields)
                                  ├─ texture.py  atlas parametrisation + baking (PV*SOL single texture)
                                  ├─ export.py   OBJ/GLB/PLY/STL (+ planner geometry), rasters, DXF/GeoJSON/CSV
                                  ├─ weather.py  PVGIS TMY / horizon, Open-Meteo, offline estimate (cached)
                                  └─ report.py   PDF (reportlab), DE/EN strings in i18n/report.json
```

**Coordinates.** Every project has a local frame: x east, y north (UTM grid), z up, origin at the
AOI centroid, z0 = median terrain height. `georeference.txt` in each export gives the UTM offset.
True azimuth = grid azimuth + grid convergence.

**Planner** (`web/js/planner.js`, `web/js/plan/*`). One JSON document (`plan.json`) holds surfaces,
buildings, obstacles, module arrays (formations), blueprints, inverters and simulation settings.
All edits go through `PlanStore.commit()` (150-step undo, autosave, 10 rolling server backups).
Module layouts are derived, never stored: `layout.js` fills zones on a surface plane with the mount
geometry; removed modules are stored as grid keys.

**Simulation** (`plan/sim.js`, `plan/simworker.js`). Hourly weather → sun positions → sun-position bins
(3°×2°). Web workers build a BVH over model + buildings + obstacles + modules, cast one ray per
sample point and bin (bypass substrings, Martinez-Moreno), sky-view factors by hemisphere sampling,
then run the hourly chain (Perez, IAM Martin-Ruiz, Faiman, low light, temperature). Inverter
efficiency and clipping on the summed hourly DC.
