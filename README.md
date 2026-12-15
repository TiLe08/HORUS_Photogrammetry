# HORUS – Photogrammetry & PV planning

HORUS turns drone photos into an accurate, scaled, textured and georeferenced 3D model and plans
photovoltaic systems on it: automatic roof / facade / field detection, module layout with K2 Systems,
T.Werk and generic mounting systems, new buildings with any roof type, blueprint overlays, ray-traced
shading and yield simulation with real weather data, PDF reports in German or English, and a combined
3D model that PV\*SOL can import.

Everything runs locally. Projects are stored in the `workspace` folder, which is never part of git, so
updating the program can never upload or overwrite customer data.

*Deutsch: siehe [docs/KURZANLEITUNG.md](docs/KURZANLEITUNG.md).*

## Install and start (Windows)

1. Download this repository (green **Code** button → *Download ZIP*, or `git clone`) to e.g. `C:\HORUS`.
2. Double-click **`HORUS.bat`**. The first start installs Python and all components into `.venv`
   (no admin rights, about 5 minutes, internet needed once) and offers to install OpenDroneMap.
   A desktop shortcut is created.
3. HORUS opens in the browser at <http://127.0.0.1:8765>. Closing the black window stops it.

**Update:** double-click **`Update.bat`**. It only downloads the new program version from GitHub
(git if installed, ZIP otherwise) and never touches `workspace`.

Linux / macOS: `./horus.sh` and `./update.sh`.

### Photogrammetry engine

HORUS uses [OpenDroneMap](https://github.com/OpenDroneMap/ODM) and picks automatically:

| Engine | When | GPU |
|---|---|---|
| Native ODM for Windows | installed by `HORUS.bat` or by hand | CPU |
| Docker (`opendronemap/odm`) | Docker Desktop installed | NVIDIA via `opendronemap/odm:gpu` |
| NodeODM | a processing server in the network | depends on the server |

Settings → Photogrammetry lets you choose explicitly. Without any engine you can still plan on a
satellite image (step 1 → "No drone flight? Plan on a satellite image") or import an existing ODM result folder.

**Laptop tips:** use "low memory" for large flights; ~1000 images at standard quality need roughly
16–32 GB RAM and several hours on a laptop CPU. The time estimate in step 1 accounts for your machine.

## Workflow (six steps)

1. **Site & images** – find the address, draw the project area, drop images or import a folder,
   check camera positions in the 3D preview, start modelling.
2. **Model** – inspect, crop, delete, smooth, flatten, fill holes, simplify. Every operation is a
   version (Ctrl+Z / Ctrl+Y).
3. **Surfaces** – automatic detection of pitched / flat roofs, facades, open fields and paved areas
   with obstacles (chimneys, skylights). Reclassify, draw or delete without re-modelling.
4. **PV planning** – 2D top view and 3D; fill surfaces, draw module areas, auto-fill all suitable
   surfaces; move, rotate (Q/E), split, combine arrays, remove single modules (Del); mounting presets
   (K2, T.Werk, generic, your own); modules (Trina, Jinko, JA, LONGi, Aiko, your own); new buildings
   (flat, mono-pitch, gable, hip, pyramid, saw-tooth, stackable) textured from the orthophoto or a
   blueprint; blueprints (PDF/images) aligned with reference points.
5. **Simulation** – PVGIS typical year or Open-Meteo real year, far horizon, ray-traced near
   shading with bypass-diode model, Perez sky, temperature, inverters and clipping, heatmap,
   sun/shadow study.
6. **Report & export** – PDF report (DE/EN); 3D model as OBJ/GLB/PLY/STL with planned buildings
   (PV\*SOL preset: ≤ 500k vertices, one 4096 px JPEG texture, `.obj` + `.mtl` + `.jpg` in one
   folder); orthophoto / DSM / DTM as GeoTIFF or JPEG + world file; module layout as DXF, GeoJSON, CSV.

Press **F1** on any screen for a guided tour of that screen.

## Keyboard

| Key | Action |
|---|---|
| Ctrl+Z / Ctrl+Y | undo / redo (everywhere) |
| Ctrl+S | save now (plans also autosave) |
| 1 – 6 | go to step |
| Tab | 2D ⇄ 3D in the planner |
| V / M / F | select / measure / fit view |
| Q / E (Shift) | rotate array, building or blueprint by 1° (15°) |
| Arrow keys (Shift) | move selection by 0.1 m (1 m) |
| Del | remove clicked module / selected object |
| Right mouse, Space + drag | pan |

## Data and privacy

* `workspace/projects/<id>/` – images (or references to them), model versions, rasters, plan, exports.
* `workspace/settings.json`, `workspace/library/` – settings, company logo, your module and mounting presets.
* Deleted projects go to `workspace/trash` first. Projects can be exported as archives (right-click a project card).
* The server only listens on 127.0.0.1. Outgoing connections: map tiles (Esri), geocoding (OSM
  Nominatim), weather (PVGIS, Open-Meteo), updates (GitHub).

## Development

```
.venv\Scripts\python -m horus --no-browser     # server on :8765
.venv\Scripts\python -m unittest discover tests  # backend tests
node tests/js/run.mjs                           # planner geometry tests
```

Backend: Python / FastAPI (`horus/`). Frontend: plain ES modules, Three.js, Leaflet (`web/`, vendored,
no build step). See `docs/ARCHITECTURE.md`.

Third-party licences: OpenDroneMap (AGPL, run as a separate program), Three.js (MIT), three-mesh-bvh
(MIT), Leaflet (BSD-2). Weather data: PVGIS © European Union; Open-Meteo (CC BY 4.0).
