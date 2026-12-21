# HORUS – Photogrammetry & PV planning

HORUS turns drone photos into an accurate, scaled, textured and georeferenced 3D model and plans
photovoltaic systems on it: automatic roof / facade / field detection, module layout with 47 mounting
systems (K2, Schletter, IBC Solar, Renusol, novotegra, Van der Valk, Esdec, T.Werk, voestalpine, generic), new buildings with any roof type, blueprint overlays, ray-traced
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

**Installing / repairing ODM:** double-click **`Install_ODM.bat`** in the HORUS folder (option 1 checks,
repairs or installs; 2 reinstalls; 3 installs for all users in `C:\ODM` with admin rights). It downloads the
official Windows installer, installs it silently for the current user to `%LOCALAPPDATA%\Programs\ODM`
(falls back to `C:\ODM` with admin rights, then to the normal installer window), installs the Microsoft
Visual C++ runtime if it is missing or too old, re-runs ODM's post-install step that points its Python at
the install folder, and then really tests it: ODM's Python and libraries, a native ODM program and
`run.bat --help`. The working folder is registered with HORUS (`tools\bin\odm_ok.txt` and Settings), so
HORUS finds it even in a non-standard place. Offline or behind a strict proxy: download `ODM_Setup_x.y.z.exe`
from the ODM releases page and drag it onto `Install_ODM.bat`. Log: `tools\install_odm.log`.
Settings → Photogrammetry → *Install / repair* runs the same script, *Test engine* checks the installation.

**Big flights on small laptops:** with *Memory handling: Automatic* HORUS compares the flight with the
computer's RAM (ODM needs ~16 GB for 250 images, ~32 GB for 500 at full quality) and picks a memory level:
fewer parallel processes, a lighter point cloud, and for large flights *split-merge*: the flight is
reconstructed in overlapping parts one after another and HORUS joins the part meshes. If ODM still runs
out of memory, HORUS detects the crash and resumes from the failed stage with the next lighter level,
keeping all finished work; it gets slower, it does not fail. Interrupted runs can be resumed.
With Docker on Windows, *Test engine* also offers to give Docker 80 % of the RAM plus swap (Docker's
default is half).

**Image check (step 1):** flags blurry, over/underexposed, horizon/sky, takeoff/landing, other-camera,
isolated, hovering duplicates and redundant (too much overlap) images, and images that do not see the
project area. Nothing is removed automatically; tick the groups to exclude.

## Workflow (six steps)

1. **Site & images** – find the address, draw the project area, drop images or import a folder,
   check camera positions in the 3D preview, start modelling.
2. **Model** – inspect, crop, delete, smooth, flatten, fill holes, simplify. Every operation is a
   version (Ctrl+Z / Ctrl+Y).
3. **Surfaces** – automatic detection of pitched / flat roofs, facades, open fields and paved areas
   with obstacles (chimneys, skylights). Reclassify, draw or delete without re-modelling.
4. **PV planning** – 2D top view and 3D; fill surfaces, draw module areas (frames and selection boxes
   follow the roof edges, not the map), auto-fill all suitable surfaces; align rows to any clicked roof
   edge; gaps of adjustable width every x modules and every y rows; move, rotate (Q/E), split, combine
   arrays, remove single modules (Del); mounting presets
   (17 east/west, tilted south, ground, carport, vertical bifacial, parallel and in-roof; your own), chosen
   per roof type before filling; modules (Trina, Jinko, JA, LONGi, Aiko, your own); new buildings
   (flat, mono-pitch, gable, hip, pyramid, saw-tooth, stackable) textured from the orthophoto or a
   blueprint; blueprints (PDF/images) aligned with reference points.
5. **Simulation** – PVGIS typical year or Open-Meteo real year, far horizon, ray-traced near
   shading with bypass-diode model, Perez sky, temperature, inverters and clipping, heatmap,
   sun/shadow study for one date and time or as a yearly average shading map on every surface.
6. **Report & export** – PDF report (DE/EN); 3D model as OBJ/GLB/PLY/STL with planned buildings
   (PV\*SOL preset: ≤ 500k vertices, one 4096 px JPEG texture, `.obj` + `.mtl` + `.jpg` in one
   folder); orthophoto / DSM / DTM as GeoTIFF or JPEG + world file; module layout as DXF, GeoJSON, CSV.

Press **F1** on any screen for a guided tour of that screen.

## Add a proposed building to a drone survey

1. In step 2 **Model**, use the tabs at the top of the left sidebar. **Mesh** edits the scan.
   **Layers** lets you import a PDF page or image and adjust its opacity. **Buildings** lets
   you draw a rectangle or polygon in 2D, or choose **Draw on 3D model** to pick corners on
   the scan. The first 3D point sets the base height. Press Enter to finish. These changes
   are shared with step 4. To trace a blueprint, start in **Layers**.
2. Choose **Align to 3D model**. Click a landmark on the drawing, then the same landmark on the
   scan. Repeat for at least two widely separated points and press Enter. Use three or more
   points to check the mean horizontal residual. Check an independent dimension before tracing.
   Backspace removes the last point or pair. You can also align against the orthophoto in 2D.
3. Choose **Trace and extrude a building**. Click the footprint corners, press Enter, then set the
   eave height and roof. Hold Alt to bypass snapping. Use **Set base from 3D model** to pick bare
   ground, or enter local Z in metres. The initial base uses terrain samples when available
   and otherwise starts at zero. Check sloping ground in 3D. A blueprint can also be a roof texture.
4. Choose **Export combined model** in Buildings. The shortcut selects the current scan, planned
   buildings, uncropped terrain, and Y-up OBJ for PV*SOL. Choose modules and obstacles separately.
   Preview the optimisation, then export. Extract the ZIP and keep the OBJ, MTL and JPEG together.
   For the original terrain geometry use **Full resolution**. GLB, PLY and STL are also available.

The combined mesh keeps the scan and proposed geometry in one coordinate system. It does not
excavate terrain or remove existing structures. Edit the scan first if an existing structure
will be demolished. The plan stays editable and exporting leaves the model history intact.

## PV*SOL model optimisation

In step 6 the *PV*SOL* preset simplifies the model in zones: full detail within a few metres of the
modules, PV surfaces and planned buildings, a coarser shading zone around them, and a very coarse shell
(or nothing) beyond. Size (100k–480k points), zone radii and the detail share are adjustable;
*Preview optimisation* shows the result with its triangles and point count before exporting.

*Make roofs and facades exactly flat* snaps the model onto the planes of the surfaces from step 3:
only points within the tolerance (default 10 cm) of a plane move, roofs only vertically and facades only
horizontally, so chimneys, dormers and parapets keep their exact shape and the footprint does not change.
Ridges and eaves are straightened; no triangle is allowed to fold.

**Scale guarantee:** every optimised model is compared with the original (similarity fit of the
vertices: scale must be 1 ± 0.1 %, no shift, footprint unchanged) and the written file is compared with
the optimised geometry. If either check fails the export stops instead of writing a wrong model.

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
