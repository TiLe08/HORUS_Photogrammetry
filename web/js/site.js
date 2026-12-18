// Step 1: project data, area of interest on the map, drone image import and selection, 3D preview of camera
// positions, and starting the photogrammetry run.
import { t, addStrings } from './i18n.js';
import { el, $, modal, toast, errToast, fmt, fmtTime, confirmDlg, field } from './ui.js';
import { get, post, patch, del, api, waitJob } from './api.js';
import { Viewer3D, THREE, toV, compass } from './viewer3d.js';

addStrings({
  sec_project: ['Project', 'Projekt'], sec_area: ['Project area', 'Projektfläche'], sec_images: ['Drone images', 'Drohnenbilder'],
  sec_process: ['Photogrammetry', 'Photogrammetrie'],
  draw_area: ['Draw area', 'Fläche zeichnen'], edit_area: ['Edit area', 'Fläche bearbeiten'], clear_area: ['Clear', 'Löschen'],
  area_hint: ['Click to add corners. Click the first point, double-click or press Enter to close. Drag corners to adjust, right-click a corner to remove it, drag a midpoint to insert one.',
    'Klicken setzt Eckpunkte. Klick auf den ersten Punkt, Doppelklick oder Enter schließt. Eckpunkte ziehen zum Anpassen, Rechtsklick entfernt einen, Mittelpunkt ziehen fügt einen ein.'],
  area: ['Area', 'Fläche'], perimeter: ['Perimeter', 'Umfang'], search_place: ['Address, place or coordinates…', 'Adresse, Ort oder Koordinaten…'],
  drop_images: ['Drop drone images here or click to choose (JPG/TIF). For large flights use "Import folder".', 'Drohnenbilder hierher ziehen oder klicken (JPG/TIF). Für große Flüge "Ordner importieren" nutzen.'],
  import_folder: ['Import folder…', 'Ordner importieren…'], copy_images: ['Copy images into the project', 'Bilder ins Projekt kopieren'],
  copy_hint: ['Off: images stay where they are (saves disk space, the folder must stay available).', 'Aus: Bilder bleiben am Ort (spart Speicher, der Ordner muss erreichbar bleiben).'],
  folder_path: ['Folder path', 'Ordnerpfad'], browse: ['Browse…', 'Durchsuchen…'], recursive: ['Include subfolders', 'Unterordner einbeziehen'],
  img_total: ['images', 'Bilder'], img_geo: ['with GPS', 'mit GPS'], img_inc: ['selected', 'ausgewählt'], img_in_area: ['inside area', 'in der Fläche'],
  img_nogps: ['without GPS (ignored)', 'ohne GPS (ignoriert)'], img_missing: ['files missing', 'Dateien fehlen'],
  auto_select: ['Select images for the area', 'Bilder zur Fläche auswählen'], buffer: ['Buffer', 'Puffer'],
  include_all: ['Select all', 'Alle auswählen'], exclude_all: ['Deselect all', 'Keine auswählen'], remove_sel: ['Remove deselected from project', 'Nicht ausgewählte aus dem Projekt entfernen'],
  sel_hint: ['Click a camera to toggle it. Shift+drag selects a box, Alt+Shift+drag deselects.', 'Kamera anklicken schaltet sie um. Umschalt+Ziehen wählt ein Rechteck aus, Alt+Umschalt+Ziehen ab.'],
  tab_map: ['Map', 'Karte'], tab_preview: ['3D preview', '3D-Vorschau'],
  gcp: ['Ground control points (optional)', 'Passpunkte (optional)'], gcp_upload: ['Load gcp_list.txt', 'gcp_list.txt laden'], gcp_loaded: ['GCP file loaded', 'Passpunktdatei geladen'],
  preset: ['Quality', 'Qualität'], 'preset.preview': ['Quick preview', 'Schnelle Vorschau'], 'preset.standard': ['Standard (recommended)', 'Standard (empfohlen)'], 'preset.high': ['High detail', 'Hohe Detailtreue'],
  low_memory: ['Low-memory mode (laptops)', 'Speicherschonend (Laptops)'],
  mem_mode: ['Memory handling', 'Arbeitsspeicher'], 'mem.auto': ['Automatic: adapt to this computer (recommended)', 'Automatisch an diesen Rechner anpassen (empfohlen)'],
  'mem.low': ['Low memory from the start (old laptops)', 'Von Anfang an speicherschonend (alte Laptops)'], 'mem.off': ['Off: use the quality exactly as chosen', 'Aus: Qualität genau wie gewählt'],
  mem_hint: ['If the computer runs out of memory, HORUS does not stop: it continues from where it stopped with lighter settings or in smaller parts. It only gets slower.',
    'Wenn der Arbeitsspeicher nicht reicht, bricht HORUS nicht ab: es macht an der Stelle mit leichteren Einstellungen oder in kleineren Teilen weiter. Es dauert nur länger.'],
  'lvl.0': ['Full quality fits into memory', 'Volle Qualität passt in den Arbeitsspeicher'], 'lvl.1': ['Lean settings (fewer parallel processes)', 'Schlanke Einstellungen (weniger parallele Prozesse)'],
  'lvl.2': ['Low-memory settings', 'Speicherschonende Einstellungen'], 'lvl.3': ['Processed in parts of about {n} images', 'Berechnung in Teilen zu je etwa {n} Bildern'],
  'lvl.4': ['Smallest parts, one step at a time (slowest)', 'Kleinste Teile, ein Schritt nach dem anderen (am langsamsten)'],
  est_plan: ['Plan for this computer', 'Plan für diesen Rechner'], est_full: ['full quality would need', 'volle Qualität bräuchte'],
  warn_chunked: ['Large flight for this computer: it is reconstructed in parts and joined afterwards.', 'Großer Flug für diesen Rechner: er wird in Teilen berechnet und danach zusammengefügt.'],
  recovered: ['Memory ran short {n}× during the run; HORUS continued with lighter settings (level {l}).', 'Der Arbeitsspeicher wurde {n}× knapp; HORUS hat mit leichteren Einstellungen weitergemacht (Stufe {l}).'],
  chk_run: ['Check images', 'Bilder prüfen'], chk_title: ['Image check', 'Bildprüfung'],
  chk_hint: ['Finds images that probably cause problems or add no new data. Nothing is removed automatically: tick the groups you want to exclude.', 'Findet Bilder, die wahrscheinlich Probleme machen oder keine neuen Daten liefern. Es wird nichts automatisch entfernt: die Gruppen ankreuzen, die ausgeschlossen werden sollen.'],
  chk_none: ['No problems found.', 'Keine Probleme gefunden.'], chk_summary: ['{b} likely problem images, {i} with little new data', '{b} wahrscheinlich problematische Bilder, {i} mit wenig neuen Daten'],
  chk_review: ['Review', 'Ansehen'], chk_exclude: ['Exclude ticked groups', 'Angekreuzte Gruppen ausschließen'], chk_excluded: ['{n} images excluded.', '{n} Bilder ausgeschlossen.'],
  chk_sev_bad: ['Likely to cause problems', 'Wahrscheinlich problematisch'], chk_sev_info: ['Little new data', 'Wenig neue Daten'],
  chk_max_overlap: ['Flag as redundant above forward overlap', 'Als überflüssig markieren ab Überlappung'],
  'chk.blurry': ['Blurry (motion or focus): sharpness {v} % of the neighbouring images', 'Unscharf (Bewegung oder Fokus): Schärfe {v} % der Nachbarbilder'],
  'chk.soft': ['Somewhat soft: sharpness {v} % of the neighbouring images', 'Etwas weich: Schärfe {v} % der Nachbarbilder'],
  'chk.overexposed': ['Overexposed: {v} % of the pixels are white', 'Überbelichtet: {v} % der Pixel sind weiß'],
  'chk.underexposed': ['Underexposed: {v} % of the pixels are black', 'Unterbelichtet: {v} % der Pixel sind schwarz'],
  'chk.unreadable': ['File cannot be read', 'Datei nicht lesbar'],
  'chk.horizon': ['Looks at the horizon (gimbal {v}°): sky and far background confuse the matching', 'Blickt zum Horizont (Gimbal {v}°): Himmel und Hintergrund stören die Zuordnung'],
  'chk.sky': ['Much sky in the image', 'Viel Himmel im Bild'],
  'chk.low_alt': ['Takeoff or landing ({v} m above ground)', 'Start oder Landung ({v} m über Grund)'],
  'chk.other_camera': ['Different camera than the rest of the flight ({d})', 'Andere Kamera als der Rest des Flugs ({d})'],
  'chk.isolated': ['Isolated: overlaps less than 30 % with any other image', 'Vereinzelt: überlappt mit keinem anderen Bild mehr als 30 %'],
  'chk.duplicate': ['Taken from the same spot as {o} (hovering)', 'Von derselben Stelle wie {o} aufgenommen (Schweben)'],
  'chk.redundant': ['{v} % overlap with {o}: adds almost nothing', '{v} % Überlappung mit {o}: bringt kaum etwas Neues'],
  'chk.outside': ['Does not see the project area', 'Sieht die Projektfläche nicht'],
  'act.features': ['Finding features', 'Merkmale suchen'], 'act.matches': ['Matching images', 'Bilder abgleichen'],
  'act.reconstruct': ['Camera positions solved', 'Kamerapositionen berechnet'], 'act.undistort': ['Undistorting images', 'Bilder entzerren'],
  'act.depthmaps': ['Depth maps', 'Tiefenkarten'], 'act.depthmaps_geo': ['Depth maps, refinement pass', 'Tiefenkarten, Verfeinerung'],
  'act.fusion': ['Fusing depth maps into the point cloud', 'Tiefenkarten zur Punktwolke verschmelzen'],
  act_cpu: ['CPU', 'CPU'], act_idle: ['last activity {m} min ago', 'letzte Aktivität vor {m} min'],
  act_working: ['working', 'arbeitet'], act_aligned: ['{a} of {n} cameras aligned', '{a} von {n} Kameras ausgerichtet'],
  act_asleep: ['computer was asleep for {t} (ODM paused)', 'Computer hat {t} geschlafen (ODM pausiert)'],
  awake_hint: ['HORUS keeps Windows awake while modelling. On a laptop keep it plugged in and the lid open (or set "closing the lid: do nothing").',
    'HORUS hält Windows während der Modellierung wach. Laptop am Netzteil lassen und Deckel offen (oder „Zuklappen: Nichts unternehmen“ einstellen).'],
  act_stalled: ['ODM has not written anything for {m} minutes and the processor is idle. It is probably stuck: cancel, then use "Resume where it stopped".',
    'ODM hat seit {m} Minuten nichts geschrieben und der Prozessor ist untätig. Vermutlich hängt es: abbrechen, dann „An der Abbruchstelle fortsetzen“.'],
  speed: ['Speed', 'Tempo'], 'speed.balanced': ['Balanced (best point cloud)', 'Ausgewogen (beste Punktwolke)'],
  'speed.fast': ['Fast (about a third less time)', 'Schnell (etwa ein Drittel weniger Zeit)'],
  speed_hint: ['Fast skips the refinement pass of the dense point cloud and the colour levelling of the texture. Camera alignment and scale are identical. Fewer images help most: exclude the images the image check marks as redundant.',
    'Schnell lässt den Verfeinerungsdurchgang der dichten Punktwolke und den Farbausgleich der Textur weg. Kameraausrichtung und Maßstab sind identisch. Am meisten helfen weniger Bilder: die von der Bildprüfung als überflüssig markierten Bilder ausschließen.'],
  resume: ['Resume where it stopped', 'An der Abbruchstelle fortsetzen'],
  ortho_res: ['Orthophoto resolution', 'Orthofoto-Auflösung'], boundary_buffer: ['Model margin around area', 'Modellrand um die Fläche'],
  estimate: ['Estimate', 'Schätzung'], est_time: ['Time', 'Dauer'], est_ram: ['Memory', 'Arbeitsspeicher'], est_disk: ['Disk', 'Speicherplatz'],
  warn_ram: ['Very little memory for this flight. It will work in small parts but slowly; closing other programs helps.', 'Sehr wenig Arbeitsspeicher für diesen Flug. Es geht in kleinen Teilen, aber langsam; andere Programme schließen hilft.'],
  warn_disk: ['Not enough free disk space.', 'Nicht genug freier Speicherplatz.'],
  engine: ['Engine', 'Rechenkern'], gpu: ['GPU', 'GPU'], none: ['none', 'keine'],
  stop_title: ['Stop modelling?', 'Modellierung stoppen?'],
  stop_text: ['ODM is stopped. Finished steps are kept: "Resume where it stopped" continues from there.', 'ODM wird beendet. Fertige Schritte bleiben erhalten: „An der Abbruchstelle fortsetzen“ macht dort weiter.'],
  stop_yes: ['Stop modelling', 'Modellierung stoppen'], stop_no: ['Keep running', 'Weiterrechnen'],
  stopping: ['Stopping ODM…', 'ODM wird beendet…'],
  start_processing: ['Start modelling', 'Modellierung starten'], cancel_processing: ['Cancel', 'Abbrechen'],
  restart_confirm: ['A model already exists. Recompute it? The current model and its edits are replaced.', 'Es gibt schon ein Modell. Neu berechnen? Das aktuelle Modell und seine Bearbeitungen werden ersetzt.'],
  stage: ['Stage', 'Phase'], elapsed: ['Elapsed', 'Verstrichen'], remaining: ['Remaining', 'Verbleibend'], show_log: ['Show log', 'Protokoll zeigen'],
  'stage.prepare': ['Preparing images', 'Bilder vorbereiten'], 'stage.dataset': ['Reading images', 'Bilder lesen'], 'stage.opensfm': ['Aligning cameras', 'Kameras ausrichten'],
  'stage.openmvs': ['Dense point cloud', 'Dichte Punktwolke'], 'stage.odm_filterpoints': ['Filtering points', 'Punkte filtern'], 'stage.odm_meshing': ['Building mesh', 'Netz erzeugen'],
  'stage.mvs_texturing': ['Texturing', 'Texturieren'], 'stage.odm_georeferencing': ['Georeferencing', 'Georeferenzieren'], 'stage.odm_dem': ['Surface models (DSM/DTM)', 'Oberflächenmodelle (DSM/DTM)'],
  'stage.odm_orthophoto': ['Orthophoto', 'Orthofoto'], 'stage.odm_report': ['Report', 'Bericht'], 'stage.ingest': ['Importing results', 'Ergebnisse übernehmen'], 'stage.upload': ['Uploading', 'Hochladen'],
  model_ready: ['Model ready. Continue with step 2.', 'Modell fertig. Weiter mit Schritt 2.'], to_model: ['Open model', 'Modell öffnen'],
  use_existing: ['Use an existing ODM/WebODM result…', 'Vorhandenes ODM/WebODM-Ergebnis verwenden…'],
  no_drone: ['No drone flight? Plan on a satellite image', 'Kein Drohnenflug? Auf Satellitenbild planen'],
  no_drone_hint: ['Downloads Esri World Imagery for the area as a georeferenced background. Buildings are then modelled manually.', 'Lädt Esri World Imagery für die Fläche als georeferenzierten Hintergrund. Gebäude werden dann manuell modelliert.'],
  'job.photogrammetry': ['Photogrammetry', 'Photogrammetrie'], 'job.import': ['Image import', 'Bildimport'], 'job.basemap': ['Satellite image', 'Satellitenbild'],
  processing_failed: ['Processing failed', 'Berechnung fehlgeschlagen'],
  processing_interrupted: ['The last run was interrupted because HORUS was closed. Start it again.', 'Der letzte Lauf wurde unterbrochen, weil HORUS geschlossen wurde. Bitte erneut starten.'],
});

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const LABELS = 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';

export async function mount(root, app) {
  const pid = app.project.id;
  let p = app.project;
  let images = await get(`/api/projects/${pid}/images`);
  let aoi = (p.aoi || []).map(a => [a[0], a[1]]);
  const aoiHist = [JSON.stringify(aoi)]; let aoiPos = 0;
  let drawing = false, tab = 'map', preview = null;
  const side = el('div.side');
  const stage = el('div.stage');
  const view = el('div.view.split2', {}, side, stage);
  root.append(view);

  // ---------- map ----------
  const mapDiv = el('div', { style: { position: 'absolute', inset: 0 } });
  const prevDiv = el('div', { style: { position: 'absolute', inset: 0 }, hidden: true });
  const tabs = el('div.toolbar', {},
    el('button.tool.on', { onclick: () => setTab('map') }, '🗺 ', t('tab_map')),
    el('button.tool', { onclick: () => setTab('preview') }, '⛶ ', t('tab_preview')));
  const hint = el('div.hint', { hidden: true });
  stage.append(mapDiv, prevDiv, tabs, hint);
  const map = L.map(mapDiv, { zoomControl: true, preferCanvas: true, doubleClickZoom: false, boxZoom: false, maxZoom: 22 });
  L.tileLayer(ESRI, { maxZoom: 22, maxNativeZoom: 19, attribution: 'Esri, Maxar, Earthstar Geographics' }).addTo(map);
  L.tileLayer(LABELS, { maxZoom: 22, maxNativeZoom: 19, opacity: 0.8 }).addTo(map);
  const loc = p.location || (images.find(i => i.lat) ? { lat: images.find(i => i.lat).lat, lon: images.find(i => i.lat).lon } : null);
  if (aoi.length) map.fitBounds(L.latLngBounds(aoi), { padding: [40, 40] });
  else if (loc) map.setView([loc.lat, loc.lon], 17);
  else map.setView([51.0, 10.3], 6);
  const camLayer = L.layerGroup().addTo(map);
  const aoiLayer = L.layerGroup().addTo(map);
  const canvasR = L.canvas({ padding: 0.3 });

  function setTab(x) {
    tab = x;
    tabs.children[0].classList.toggle('on', x === 'map'); tabs.children[1].classList.toggle('on', x === 'preview');
    mapDiv.hidden = x !== 'map'; prevDiv.hidden = x !== 'preview';
    if (x === 'preview') buildPreview(); else setTimeout(() => map.invalidateSize(), 10);
  }

  function drawCams() {
    camLayer.clearLayers();
    for (const im of images) {
      if (im.lat == null) continue;
      const m = L.circleMarker([im.lat, im.lon], { renderer: canvasR, radius: 4, weight: 1, color: '#000', fillOpacity: 0.9, fillColor: im.include ? '#e0a33a' : '#56657a' });
      m.on('click', async (ev) => { if (drawing) return; L.DomEvent.stop(ev); await setInclude([im.key], !im.include); });
      m.bindTooltip(() => `<img src="/api/projects/${pid}/thumbs/${im.key}.jpg" style="width:180px;display:block"><div>${im.name}${im.rel_alt != null ? ' · ' + fmt(im.rel_alt, 0) + ' m' : ''}</div>`, { direction: 'top', offset: [0, -4] });
      camLayer.addLayer(m);
    }
  }
  // AOI polygon editing
  function drawAoi() {
    aoiLayer.clearLayers();
    if (!aoi.length) return;
    const poly = L.polygon(aoi, { color: '#e0a33a', weight: 2.5, fillOpacity: drawing ? 0.05 : 0.12, dashArray: drawing ? '6 6' : null, interactive: false });
    aoiLayer.addLayer(drawing ? L.polyline(aoi, { color: '#e0a33a', weight: 2.5, dashArray: '6 6', interactive: false }) : poly);
    aoi.forEach((ll, i) => {
      const h = L.marker(ll, { draggable: true, icon: L.divIcon({ className: '', html: `<div style="width:12px;height:12px;border-radius:50%;background:${i === 0 && drawing ? '#fff' : '#e0a33a'};border:2px solid #1b1305"></div>`, iconSize: [12, 12], iconAnchor: [6, 6] }) });
      h.on('drag', (e) => { aoi[i] = [e.latlng.lat, e.latlng.lng]; poly.setLatLngs(aoi); });
      h.on('dragend', () => { commitAoi(); });
      h.on('contextmenu', () => { if (aoi.length > 3 || drawing) { aoi.splice(i, 1); commitAoi(); } });
      h.on('click', (e) => { L.DomEvent.stop(e); if (drawing && i === 0 && aoi.length >= 3) finishDraw(); });
      aoiLayer.addLayer(h);
    });
    if (!drawing) aoi.forEach((ll, i) => {
      const nx = aoi[(i + 1) % aoi.length];
      const mid = [(ll[0] + nx[0]) / 2, (ll[1] + nx[1]) / 2];
      const h = L.marker(mid, { draggable: true, opacity: 0.6, icon: L.divIcon({ className: '', html: '<div style="width:9px;height:9px;border-radius:50%;background:#fff;border:1px solid #333"></div>', iconSize: [9, 9], iconAnchor: [4.5, 4.5] }) });
      h.on('dragstart', () => { aoi.splice(i + 1, 0, mid); });
      h.on('drag', (e) => { aoi[i + 1] = [e.latlng.lat, e.latlng.lng]; poly.setLatLngs(aoi); });
      h.on('dragend', () => commitAoi());
      aoiLayer.addLayer(h);
    });
    updateAreaInfo();
  }
  function commitAoi(skipSave) {
    drawAoi();
    const s = JSON.stringify(aoi);
    if (s !== aoiHist[aoiPos]) { aoiHist.splice(aoiPos + 1); aoiHist.push(s); aoiPos++; }
    if (!drawing && !skipSave) saveAoi();
    app.updateUndo();
  }
  async function saveAoi() {
    try { p = app.project = await patch(`/api/projects/${pid}`, { aoi: aoi.length >= 3 ? aoi : [] }); app.refreshSteps(); updateStats(); } catch (e) { errToast(e); }
  }
  function startDraw() { drawing = true; aoi = []; drawAoi(); hint.hidden = false; hint.textContent = t('area_hint'); mapDiv.style.cursor = 'crosshair'; }
  function finishDraw() { drawing = false; hint.hidden = true; mapDiv.style.cursor = ''; if (aoi.length < 3) aoi = []; commitAoi(); }
  map.on('click', (e) => { if (!drawing) return; aoi.push([e.latlng.lat, e.latlng.lng]); commitAoi(true); });
  map.on('dblclick', () => { if (drawing) finishDraw(); });
  map.on('mousemove', (e) => { app.status(`${e.latlng.lat.toFixed(6)}, ${e.latlng.lng.toFixed(6)}`); });
  // box selection of cameras
  let box = null, boxStart = null;
  map.getContainer().addEventListener('mousedown', (ev) => {
    if (!ev.shiftKey || drawing) return;
    ev.preventDefault(); ev.stopPropagation(); map.dragging.disable();
    boxStart = map.mouseEventToLatLng(ev);
    box = L.rectangle([boxStart, boxStart], { color: ev.altKey ? '#e5605e' : '#43c47f', weight: 1, interactive: false }).addTo(map);
    box._alt = ev.altKey;
  }, true);
  map.getContainer().addEventListener('mousemove', (ev) => { if (box) box.setBounds([boxStart, map.mouseEventToLatLng(ev)]); });
  window.addEventListener('mouseup', async function up() {
    if (!box) return;
    const b = box.getBounds(), alt = box._alt; box.remove(); box = null; map.dragging.enable();
    const keys = images.filter(i => i.lat != null && b.contains([i.lat, i.lon])).map(i => i.key);
    if (keys.length) await setInclude(keys, !alt);
  });

  function geoArea(pts) {
    if (pts.length < 3) return [0, 0];
    const R = 6378137, lat0 = pts.reduce((s, p) => s + p[0], 0) / pts.length * Math.PI / 180;
    const xy = pts.map(p => [p[1] * Math.PI / 180 * R * Math.cos(lat0), p[0] * Math.PI / 180 * R]);
    let a = 0, per = 0;
    xy.forEach((q, i) => { const n = xy[(i + 1) % xy.length]; a += q[0] * n[1] - n[0] * q[1]; per += Math.hypot(n[0] - q[0], n[1] - q[1]); });
    return [Math.abs(a) / 2, per];
  }
  const areaInfo = el('div.dim');
  function updateAreaInfo() { const [a, per] = geoArea(aoi); areaInfo.textContent = aoi.length >= 3 ? `${t('area')}: ${fmt(a, 0)} m² (${fmt(a / 1e4, 2)} ha) · ${t('perimeter')}: ${fmt(per, 0)} m` : ''; }

  // ---------- side panel ----------
  const proj = { name: p.name, customer: p.customer || '', address: p.address || '', notes: p.notes || '' };
  const saveProj = async () => { try { p = app.project = await patch(`/api/projects/${pid}`, proj); $('#pname').textContent = p.name; } catch (e) { errToast(e); } };
  const search = el('input', { placeholder: t('search_place'), style: { width: '100%' } });
  const results = el('div.list');
  search.addEventListener('keydown', async (ev) => {
    if (ev.key !== 'Enter') return;
    const q = search.value.trim();
    const m = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (m) { map.setView([+m[1], +m[2]], 18); return; }
    results.innerHTML = t('loading');
    try {
      const r = await get('/api/geocode?q=' + encodeURIComponent(q));
      results.innerHTML = '';
      r.forEach(x => results.append(el('div.item', { onclick: () => { map.setView([x.lat, x.lon], 18); results.innerHTML = ''; if (!proj.address) { proj.address = x.name.split(',').slice(0, 3).join(','); saveProj(); } } }, x.name)));
    } catch (e) { results.innerHTML = ''; errToast(e); }
  });
  const stats = el('div.col', { style: { gap: '2px' } });
  const thumbs = el('div.thumbs');
  const fileIn = el('input', { type: 'file', multiple: true, accept: '.jpg,.jpeg,.tif,.tiff,.png,.dng', hidden: true, onchange: (e) => upload([...e.target.files]) });
  const drop = el('div.drop', { onclick: () => fileIn.click() }, t('drop_images'));
  ['dragover', 'dragenter'].forEach(n => drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(n => drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => upload([...e.dataTransfer.files]));
  const procBox = el('div.col');
  const gcpIn = el('input', { type: 'file', accept: '.txt', hidden: true, onchange: async (e) => { const fd = new FormData(); fd.append('file', e.target.files[0]); try { await api(`/api/projects/${pid}/gcp`, { method: 'POST', body: fd }); toast(t('gcp_loaded'), 'ok'); } catch (er) { errToast(er); } } });
  side.append(
    el('h3', {}, t('sec_project')),
    field(t('name'), proj, 'name', { text: true, onchange: saveProj }),
    field(t('customer'), proj, 'customer', { text: true, onchange: saveProj }),
    field(t('address'), proj, 'address', { text: true, onchange: saveProj }),
    el('h3', {}, t('sec_area')),
    search, results,
    el('div.row', {}, el('button.btn', { id: 'btnDrawArea', onclick: startDraw }, '✎ ', t('draw_area')),
      el('button.btn.danger', { onclick: async () => { if (await confirmDlg(t('clear_area'), t('clear_area') + '?')) { aoi = []; commitAoi(); } } }, t('clear_area'))),
    areaInfo,
    el('h3', {}, t('sec_images')),
    drop, fileIn,
    el('div.row', {}, el('button.btn', { onclick: importFolder }, '📁 ', t('import_folder'))),
    stats,
    el('div.row.wrap', {},
      el('button.btn.small', { onclick: autoSelect }, '◎ ', t('auto_select')),
      el('button.btn.small', { onclick: () => setInclude(images.filter(i => i.lat != null).map(i => i.key), true) }, t('include_all')),
      el('button.btn.small', { onclick: () => setInclude(images.map(i => i.key), false) }, t('exclude_all')),
      el('button.btn.small.danger', { onclick: removeExcluded }, t('remove_sel')),
      el('button.btn.small', { id: 'btnCheckImages', onclick: runCheck, title: t('chk_hint') }, '🔍 ', t('chk_run'))),
    el('div.faint', { style: { fontSize: '11.5px' } }, t('sel_hint')),
    thumbs,
    el('h3', {}, t('gcp')),
    el('div.row', {}, el('button.btn.small', { onclick: () => gcpIn.click() }, t('gcp_upload')), gcpIn),
    el('h3', {}, t('sec_process')),
    procBox,
  );

  function updateStats() {
    const geo = images.filter(i => i.lat != null), inc = images.filter(i => i.include);
    const missing = images.filter(i => i.missing).length;
    stats.innerHTML = '';
    stats.append(el('div', {}, el('b', {}, fmt(images.length)), ' ', t('img_total'), ' · ', fmt(geo.length), ' ', t('img_geo'), ' · ', el('b.ok', {}, fmt(inc.length)), ' ', t('img_inc')));
    if (images.length - geo.length) stats.append(el('div.warn', {}, fmt(images.length - geo.length), ' ', t('img_nogps')));
    if (missing) stats.append(el('div.crit', {}, fmt(missing), ' ', t('img_missing')));
    const checked = images.filter(i => i.check);
    if (checked.length) {
      const fl = (i, sev) => i.include && (i.check.flags || []).some(f => f.sev === sev);
      const b = images.filter(i => fl(i, 'bad')).length, inf = images.filter(i => !fl(i, 'bad') && fl(i, 'info')).length;
      stats.append(el('div', { class: b ? 'warn' : 'dim' }, b + inf ? t('chk_summary').replace('{b}', b).replace('{i}', inf) : '✔ ' + t('chk_none'), ' ',
        b + inf ? el('a', { href: '#', onclick: (e) => { e.preventDefault(); reviewCheck(); } }, t('chk_review')) : null));
    }
    renderThumbs();
    renderProcess();
  }
  function renderThumbs() {
    thumbs.innerHTML = '';
    const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.style.backgroundImage = `url(/api/projects/${pid}/thumbs/${e.target.dataset.k}.jpg)`; io.unobserve(e.target); } }), { root: thumbs });
    for (const im of images) {
      const flags = (im.check && im.check.flags) || [];
      const sev = flags.some(f => f.sev === 'bad') ? ' flag-bad' : flags.length ? ' flag-info' : '';
      const d = el('div', { title: im.name + (im.lat == null ? ' (no GPS)' : '') + flags.map(f => '\n• ' + chkText(f)).join(''), class: (im.include ? '' : 'off') + sev, onclick: () => setInclude([im.key], !im.include) });
      d.dataset.k = im.key; thumbs.append(d); io.observe(d);
    }
  }
  async function setInclude(keys, include) {
    const set = new Set(keys);
    images.forEach(i => { if (set.has(i.key) && (i.lat != null || !include)) i.include = include; });
    drawCams(); updateStats();
    try { await patch(`/api/projects/${pid}/images`, { keys, include }); } catch (e) { errToast(e); }
    if (preview) preview.refresh();
  }
  function chkText(f) {
    return t('chk.' + f.code).replace('{v}', f.value ?? '').replace('{o}', f.other ?? '').replace('{d}', f.detail ?? '');
  }
  async function runCheck() {
    const o = { max_overlap: 92 };
    const r = await modal(t('chk_title'), el('div.col', {}, el('div.dim', {}, t('chk_hint')), field(t('chk_max_overlap'), o, 'max_overlap', { unit: '%', step: 1 })),
      [{ label: t('cancel') }, { label: t('chk_run'), primary: true, value: true }], { enter: true, width: '520px' });
    if (!r) return;
    try {
      const j = await post(`/api/projects/${pid}/images/check`, { max_overlap: o.max_overlap / 100, buffer: 40 });
      await waitJob(j, (x) => app.status(`${t('chk_title')}: ${Math.round(x.progress)}% ${x.message || ''}`));
      app.status('');
      images = await get(`/api/projects/${pid}/images`); drawCams(); updateStats();
      reviewCheck();
    } catch (e) { app.status(''); errToast(e); }
  }
  async function reviewCheck() {
    const groups = {};
    for (const im of images) for (const f of ((im.check && im.check.flags) || [])) (groups[f.code] ||= { sev: f.sev, items: [] }).items.push({ im, f });
    const order = Object.keys(groups).sort((a, b) => (groups[a].sev === 'bad' ? 0 : 1) - (groups[b].sev === 'bad' ? 0 : 1) || groups[b].items.length - groups[a].items.length);
    if (!order.length) { toast(t('chk_none'), 'ok'); return; }
    const pick = {};
    const body = el('div.col', { style: { maxHeight: '65vh', overflow: 'auto' } }, el('div.dim', {}, t('chk_hint')));
    for (const code of order) {
      const g = groups[code];
      pick[code] = g.sev === 'bad';
      const th = el('div.thumbs');
      for (const { im, f } of g.items.slice(0, 60)) {
        const d = el('div', { title: im.name + '\n' + chkText(f), class: im.include ? '' : 'off', style: { backgroundImage: `url(/api/projects/${pid}/thumbs/${im.key}.jpg)` } });
        d.onclick = () => window.open(`/api/projects/${pid}/thumbs/${im.key}.jpg`, '_blank');
        th.append(d);
      }
      body.append(el('div.chk-group', {},
        el('label.row', {}, el('input', { type: 'checkbox', checked: pick[code], onchange: (e) => pick[code] = e.target.checked }),
          el('b', { class: g.sev === 'bad' ? 'crit' : 'warn' }, `${g.items.length} × `), ' ', t('chk.' + code).replace(/[:(].*$/, '').trim(),
          el('span.faint', {}, ` · ${t('chk_sev_' + g.sev)}`)),
        el('div.faint', { style: { fontSize: '11px' } }, chkText(g.items[0].f)), th));
    }
    const ok = await modal(t('chk_title'), body, [{ label: t('cancel') }, { label: t('chk_exclude'), primary: true, value: true }], { width: '760px' });
    if (!ok) return;
    const keys = [...new Set(order.filter(c => pick[c]).flatMap(c => groups[c].items.map(x => x.im.key)))];
    if (keys.length) { await setInclude(keys, false); toast(t('chk_excluded').replace('{n}', keys.length), 'ok'); }
  }
  async function autoSelect() {
    if (aoi.length < 3) { toast(t('err.no_aoi'), 'err'); return; }
    const o = { b: 40 };
    const r = await modal(t('auto_select'), field(t('buffer'), o, 'b', { unit: 'm' }), [{ label: t('cancel') }, { label: t('apply'), primary: true, value: true }], { enter: true });
    if (!r) return;
    await post(`/api/projects/${pid}/images/auto-select`, { buffer: o.b });
    images = await get(`/api/projects/${pid}/images`); drawCams(); updateStats();
  }
  async function removeExcluded() {
    const keys = images.filter(i => !i.include).map(i => i.key);
    if (!keys.length || !(await confirmDlg(t('remove_sel'), `${keys.length} ${t('img_total')}?`, t('delete'), true))) return;
    await del(`/api/projects/${pid}/images`, { keys });
    images = await get(`/api/projects/${pid}/images`); drawCams(); updateStats();
  }
  async function afterImport(job) {
    try { await waitJob(job, (j) => app.status(`${t('job.import')}: ${Math.round(j.progress)}% ${j.message || ''}`)); } catch (e) { errToast(e); }
    app.status('');
    images = await get(`/api/projects/${pid}/images`);
    p = app.project = await app.reloadProject();
    drawCams(); updateStats();
    const geo = images.filter(i => i.lat != null);
    if (!aoi.length && geo.length) map.fitBounds(L.latLngBounds(geo.map(i => [i.lat, i.lon])), { padding: [40, 40] });
  }
  async function upload(files) {
    files = files.filter(f => /\.(jpe?g|tiff?|png|dng)$/i.test(f.name));
    if (!files.length) return;
    // upload in batches so 1000 images do not build one giant request
    const B = 25; let last = null;
    for (let i = 0; i < files.length; i += B) {
      const fd = new FormData(); files.slice(i, i + B).forEach(f => fd.append('files', f));
      app.status(`${t('job.import')}: ${i}/${files.length}`);
      try { last = await api(`/api/projects/${pid}/images/upload`, { method: 'POST', body: fd }); await waitJob(last); } catch (e) { errToast(e); break; }
    }
    if (last) afterImport(last);
  }
  async function importFolder() {
    const o = { path: localStorage.getItem('horus.lastFolder') || '', copy: false, recursive: true };
    const pathIn = el('input', { value: o.path, style: { flex: 1 }, oninput: (e) => o.path = e.target.value });
    const body = el('div.col', {},
      el('span.dim', {}, t('folder_path')),
      el('div.row', {}, pathIn, el('button.btn', { onclick: async () => { const r = await post('/api/pick-folder'); if (r.path) { pathIn.value = o.path = r.path; } } }, t('browse'))),
      field(t('recursive'), o, 'recursive', { check: true }),
      field(t('copy_images'), o, 'copy', { check: true }), el('div.faint', {}, t('copy_hint')));
    const r = await modal(t('import_folder'), body, [{ label: t('cancel') }, { label: t('apply'), primary: true, value: true }], { enter: true, width: '560px' });
    if (!r || !o.path) return;
    localStorage.setItem('horus.lastFolder', o.path);
    try { afterImport(await post(`/api/projects/${pid}/images/import-folder`, o)); } catch (e) { errToast(e); }
  }

  // ---------- processing ----------
  const popts = Object.assign({ preset: 'standard', memory: 'auto', speed: 'balanced', boundary_buffer: 30 }, (p.processing && p.processing.options) || {});
  delete popts.resume; delete popts.rerun_from;
  if (popts.low_memory && !(p.processing.options || {}).memory) popts.memory = 'low';
  delete popts.low_memory;
  let runningJob = (p.jobs || []).find(j => j.kind === 'photogrammetry' && (j.state === 'running' || j.state === 'queued'));
  async function renderProcess() {
    procBox.innerHTML = '';
    if (runningJob) return renderProgress(runningJob);
    const est = el('div.card.col', {}, t('loading'));
    procBox.append(
      field(t('preset'), popts, 'preset', { options: ['preview', 'standard', 'high'].map(v => ({ value: v, label: t('preset.' + v) })), onchange: refreshEst }),
      field(t('speed'), popts, 'speed', { options: ['balanced', 'fast'].map(v => ({ value: v, label: t('speed.' + v) })), onchange: refreshEst }),
      el('div.faint', { style: { fontSize: '11px' } }, t('speed_hint')),
      field(t('mem_mode'), popts, 'memory', { options: ['auto', 'low', 'off'].map(v => ({ value: v, label: t('mem.' + v) })), onchange: refreshEst }),
      el('div.faint', { style: { fontSize: '11px' } }, t('mem_hint')),
      field(t('boundary_buffer'), popts, 'boundary_buffer', { unit: 'm' }),
      est,
      el('button.btn.primary', { id: 'btnProcess', onclick: () => start(false), style: { justifyContent: 'center' } }, '▶ ', t('start_processing')),
      p.status === 'modelled' || p.status === 'planned' ? el('div.ok', {}, '✔ ', t('model_ready'), ' ', el('a', { href: `#/p/${pid}/model` }, t('to_model'))) : null,
      p.processing && p.processing.state === 'interrupted' ? el('div.warn', {}, t('processing_interrupted')) : null,
      p.processing && ['interrupted', 'error', 'cancelled'].includes(p.processing.state) ? el('button.btn', { onclick: () => start(true) }, '⟳ ', t('resume')) : null,
      p.processing && p.processing.state === 'done' && (p.processing.recoveries || []).length ? el('div.dim', {}, t('recovered').replace('{n}', p.processing.recoveries.length).replace('{l}', p.processing.level)) : null,
      p.processing && p.processing.state === 'error' ? el('div.crit', {}, t('processing_failed'), ': ', t('err.' + (p.processing.error || ''), p.processing.error || ''), ' ', el('a', { href: '#', onclick: (e) => { e.preventDefault(); showLog(); } }, t('show_log'))) : null,
      el('div.sp'),
      el('button.btn.small', { onclick: useExisting }, t('use_existing')),
      el('button.btn.small', { onclick: noDrone, title: t('no_drone_hint') }, '🛰 ', t('no_drone')));
    async function refreshEst() {
      try {
        const e = await get(`/api/projects/${pid}/estimate?preset=${popts.preset}&memory=${popts.memory}&speed=${popts.speed}`);
        const s = e.system;
        est.innerHTML = '';
        est.append(
          el('div', {}, `${t('est_time')}: ~${fmtTime(e.minutes * 60)} · ${t('est_ram')}: ~${fmt(e.ram_gb, 0)} GB${s.ram_gb ? ' / ' + fmt(s.ram_gb, 0) : ''} · ${t('est_disk')}: ~${fmt(e.disk_gb, 0)} GB`),
          el('div', {}, `${t('est_plan')}: ${t('lvl.' + e.level).replace('{n}', e.chunk || '')}` + (e.level ? ` (${t('est_full')} ~${fmt(e.ram_full_gb, 0)} GB)` : '')),
          el('div.dim', {}, `${t('engine')}: ${s.engine || t('none')} · ${t('gpu')}: ${(s.gpu && s.gpu[0]) || t('none')} · CPU: ${s.cpus}`),
          ...e.warnings.map(w => el('div.warn', {}, '⚠ ', t('warn_' + w))));
        if (!s.engine) est.append(el('div.crit', {}, t('err.odm_not_found')));
      } catch (er) { est.textContent = String(er.message); }
    }
    refreshEst();
  }
  function renderProgress(j) {
    procBox.innerHTML = '';
    const bar = el('span.pbar', { style: { width: '100%', height: '8px' } }, el('i', { style: { width: j.progress + '%' } }));
    const info = el('div.dim');
    const act = el('div.dim', { style: { fontSize: '12px' } });
    const log = el('pre', { style: { fontSize: '10.5px', maxHeight: '160px', overflow: 'auto', background: '#0a0f15', padding: '6px', borderRadius: '5px', whiteSpace: 'pre-wrap' } });
    procBox.append(el('div.row', {}, el('b', {}, t('stage.' + j.stage, j.stage || '…')), el('span.grow'), Math.round(j.progress) + '%'), bar, info, act,
      el('div.faint', { style: { fontSize: '11px' } }, t('awake_hint')), log,
      el('div.row', {}, el('button.btn.danger', { onclick: async () => { if (await confirmDlg(t('stop_title'), t('stop_text'), t('stop_yes'), true, t('stop_no'))) { await post(`/api/jobs/${j.id}/cancel`); toast(t('stopping')); } } }, '■ ', t('stop_yes')),
        el('button.btn.small', { onclick: showLog }, t('show_log'))));
    const upd = (x) => {
      bar.firstChild.style.width = x.progress + '%';
      procBox.firstChild.firstChild.textContent = t('stage.' + x.stage, x.stage || '…');
      procBox.firstChild.lastChild.textContent = Math.round(x.progress) + '%';
      info.textContent = `${t('elapsed')}: ${fmtTime(x.elapsed)}${x.eta ? ' · ' + t('remaining') + ': ~' + fmtTime(x.eta) : ''}`;
      log.textContent = (x.log || []).slice(-12).join('\n'); log.scrollTop = 1e9;
      const a = x.activity;
      act.className = a && a.stalled ? 'warn' : 'dim';
      if (!a) act.textContent = '';
      else if (a.stalled) act.textContent = '⚠ ' + t('act_stalled').replace('{m}', Math.round(a.idle_min));
      else act.textContent = [a.aligned ? t('act_aligned').replace('{a}', a.aligned).replace('{n}', a.images) : '', a.what ? `${t('act.' + a.what, a.what)}${a.total > 1 ? ` ${a.done} / ${a.total}` : ''}` : '',
        a.cpu != null ? `${t('act_cpu')} ${a.cpu} %` : '',
        a.idle_min >= 2 ? t('act_idle').replace('{m}', Math.round(a.idle_min)) : t('act_working'),
        a.asleep_min >= 5 ? t('act_asleep').replace('{t}', fmtTime(a.asleep_min * 60)) : ''].filter(Boolean).join(' · ');
    };
    upd(j);
    waitJob(j, upd).then(async () => {
      runningJob = null; toast(t('model_ready'), 'ok', 8000);
      p = app.project = await app.reloadProject(); renderProcess();
    }).catch(async (e) => {
      runningJob = null; if (!e.cancelled) errToast(e); else toast(t('cancelled'));
      p = app.project = await app.reloadProject(); renderProcess();
    });
  }
  async function start(resume) {
    if (resume !== true && p.rasters && p.rasters.ortho && !(await confirmDlg(t('start_processing'), t('restart_confirm'), t('start_processing'), true))) return;
    try { runningJob = await post(`/api/projects/${pid}/process`, Object.assign({}, popts, resume === true ? { resume: true } : {})); renderProgress(runningJob); } catch (e) { errToast(e); }
  }
  async function showLog() {
    const r = await api(`/api/projects/${pid}/odm-log`);
    const txt = await r.text();
    modal(t('show_log'), el('pre', { style: { fontSize: '11px', whiteSpace: 'pre-wrap', maxHeight: '70vh', overflow: 'auto' } }, txt || '-'), [], { width: '900px' });
  }
  async function useExisting() {
    const r = await post('/api/pick-folder');
    if (!r.path) return;
    try { runningJob = await post(`/api/projects/${pid}/ingest-folder`, { path: r.path }); renderProgress(runningJob); } catch (e) { errToast(e); }
  }
  async function noDrone() {
    if (aoi.length < 3) { toast(t('err.no_aoi'), 'err'); return; }
    if (!(await confirmDlg(t('no_drone'), t('no_drone_hint'), t('apply')))) return;
    try {
      const j = await post(`/api/projects/${pid}/basemap`, {});
      await waitJob(j, (x) => app.status(`${t('job.basemap')}: ${Math.round(x.progress)}%`));
      app.status(''); p = app.project = await app.reloadProject(); toast(t('done'), 'ok'); app.go(pid, 'plan');
    } catch (e) { errToast(e); }
  }

  // ---------- 3D preview of camera positions ----------
  async function buildPreview() {
    if (preview) { preview.refresh(); return; }
    const v = new Viewer3D(prevDiv);
    compass(v, prevDiv, 0);
    const grp = new THREE.Group(); v.world.add(grp);
    let groundMesh = null;
    preview = {
      v, async refresh() {
        const ov = await get(`/api/projects/${pid}/images/overview`);
        grp.clear();
        if (!ov.frame) return;
        if (ov.frame.convergence !== undefined) { prevDiv.querySelector('.compass')?.remove(); compass(v, prevDiv, ov.frame.convergence); }
        const cams = ov.cameras;
        const pos = [], col = [], lines = [], lcol = [], fp = [];
        const inc = new THREE.Color(0xe0a33a), exc = new THREE.Color(0x56657a);
        for (const c of cams) {
          const ctr = toV(c.x, c.y, c.z); pos.push(ctr.x, ctr.y, ctr.z);
          const cc = c.include ? inc : exc; col.push(cc.r, cc.g, cc.b);
          // small frustum: apex at camera, base 4 m below along the viewing direction
          const yaw = (c.yaw || 0) * Math.PI / 180, pitch = (c.pitch ?? -90) * Math.PI / 180;
          const dir = toV(Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)).normalize();
          const up = Math.abs(dir.y) > 0.99 ? toV(Math.sin(yaw), Math.cos(yaw), 0) : new THREE.Vector3(0, 1, 0);
          const right = new THREE.Vector3().crossVectors(dir, up).normalize(), up2 = new THREE.Vector3().crossVectors(right, dir).normalize();
          const base = ctr.clone().addScaledVector(dir, 4);
          const corners = [[-1, -0.75], [1, -0.75], [1, 0.75], [-1, 0.75]].map(([a, b]) => base.clone().addScaledVector(right, a * 2.2).addScaledVector(up2, b * 2.2));
          corners.forEach((q, k) => { const n = corners[(k + 1) % 4]; lines.push(ctr.x, ctr.y, ctr.z, q.x, q.y, q.z, q.x, q.y, q.z, n.x, n.y, n.z); for (let z = 0; z < 4; z++) lcol.push(cc.r, cc.g, cc.b); });
          if (c.footprint && c.include) c.footprint.forEach((q, k) => { const n = c.footprint[(k + 1) % 4]; fp.push(q[0], 0.05, -q[1], n[0], 0.05, -n[1]); });
        }
        const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); pg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
        const pts = new THREE.Points(pg, new THREE.PointsMaterial({ size: 6, sizeAttenuation: false, vertexColors: true }));
        pts.userData.cams = cams; grp.add(pts);
        const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3)); lg.setAttribute('color', new THREE.Float32BufferAttribute(lcol, 3));
        grp.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.7 })));
        if (fp.length) { const fg = new THREE.BufferGeometry(); fg.setAttribute('position', new THREE.Float32BufferAttribute(fp, 3)); grp.add(new THREE.LineSegments(fg, new THREE.LineBasicMaterial({ color: 0x4fa3e0, transparent: true, opacity: 0.25 }))); }
        if (ov.aoi && ov.aoi.length) { const ag = new THREE.BufferGeometry().setFromPoints([...ov.aoi, ov.aoi[0]].map(q => toV(q[0], q[1], 0.1))); grp.add(new THREE.Line(ag, new THREE.LineBasicMaterial({ color: 0xe0a33a }))); }
        // ground: satellite tiles of the area as one texture
        const xs = cams.map(c => c.x).concat((ov.aoi || []).map(q => q[0])), ys = cams.map(c => c.y).concat((ov.aoi || []).map(q => q[1]));
        if (xs.length) {
          const x0 = Math.min(...xs) - 60, x1 = Math.max(...xs) + 60, y0 = Math.min(...ys) - 60, y1 = Math.max(...ys) + 60;
          if (groundMesh) v.world.remove(groundMesh);
          groundMesh = await satelliteGround(ov.frame, x0, y0, x1, y1);
          v.world.add(groundMesh);
          if (!preview.fitted) { v.fitTo(new THREE.Box3().setFromObject(grp)); preview.fitted = true; }
        }
        v.requestRender();
      }
    };
    // hover tooltip with thumbnail
    const tip = el('div', { style: { position: 'absolute', pointerEvents: 'none', zIndex: 6, background: 'rgba(10,14,20,.9)', padding: '4px', borderRadius: '5px', display: 'none' } });
    prevDiv.append(tip);
    v.raycaster.params.Points.threshold = 2.5;
    v.renderer.domElement.addEventListener('mousemove', (ev) => {
      const pts = grp.children.find(o => o.isPoints); if (!pts) return;
      v.raycaster.setFromCamera(v.ndc(ev), v.camera);
      const h = v.raycaster.intersectObject(pts)[0];
      if (!h) { tip.style.display = 'none'; return; }
      const c = pts.userData.cams[h.index];
      tip.innerHTML = `<img src="/api/projects/${pid}/thumbs/${c.key}.jpg" style="width:200px;display:block"><div style="font-size:11px">${c.name} · ${fmt(c.z, 0)} m</div>`;
      const r = prevDiv.getBoundingClientRect();
      tip.style.left = (ev.clientX - r.left + 14) + 'px'; tip.style.top = (ev.clientY - r.top + 14) + 'px'; tip.style.display = 'block';
    });
    v.renderer.domElement.addEventListener('dblclick', (ev) => {
      const pts = grp.children.find(o => o.isPoints); if (!pts) return;
      v.raycaster.setFromCamera(v.ndc(ev), v.camera);
      const h = v.raycaster.intersectObject(pts)[0];
      if (h) { const c = pts.userData.cams[h.index]; setInclude([c.key], !c.include); }
    });
    await preview.refresh();
  }

  drawAoi(); drawCams(); updateStats();
  if (!aoi.length && !images.length) setTimeout(startDraw, 300);
  return {
    canUndo: () => aoiPos > 0, canRedo: () => aoiPos < aoiHist.length - 1,
    undo: () => { if (aoiPos > 0) { aoi = JSON.parse(aoiHist[--aoiPos]); drawAoi(); saveAoi(); app.updateUndo(); } },
    redo: () => { if (aoiPos < aoiHist.length - 1) { aoi = JSON.parse(aoiHist[++aoiPos]); drawAoi(); saveAoi(); app.updateUndo(); } },
    onKey: (ev) => {
      if (drawing && ev.key === 'Enter') finishDraw();
      else if (drawing && ev.key === 'Escape') { drawing = false; aoi = JSON.parse(aoiHist[aoiPos]); hint.hidden = true; drawAoi(); }
      else if (drawing && ev.key === 'Backspace') { aoi.pop(); drawAoi(); }
    },
    toolActive: () => drawing,
    unmount: () => { map.remove(); preview && preview.v.dispose(); },
  };
}

// Satellite ground plane for the 3D preview: Web-Mercator tiles stitched on a canvas and draped on a plane.
export async function satelliteGround(frame, x0, y0, x1, y1) {
  const { lat, lon } = frame;
  const span = Math.max(x1 - x0, y1 - y0);
  const z = Math.max(12, Math.min(19, Math.round(Math.log2(156543 * Math.cos(lat * Math.PI / 180) * 1024 / span))));
  const mPerDegLat = 111320, mPerDegLon = 111320 * Math.cos(lat * Math.PI / 180);
  const conv = (frame.convergence || 0) * Math.PI / 180;
  // local grid -> approx lat/lon (small area: rotate by grid convergence)
  const toLL = (x, y) => { const e = x * Math.cos(conv) - y * Math.sin(conv), n = x * Math.sin(conv) + y * Math.cos(conv); return [lat + n / mPerDegLat, lon + e / mPerDegLon]; };
  const tile = (la, lo) => { const n = 2 ** z; return [(lo + 180) / 360 * n, (1 - Math.asinh(Math.tan(la * Math.PI / 180)) / Math.PI) / 2 * n]; };
  const c = [toLL(x0, y0), toLL(x1, y0), toLL(x1, y1), toLL(x0, y1)].map(([a, b]) => tile(a, b));
  const tx0 = Math.floor(Math.min(...c.map(q => q[0]))), tx1 = Math.floor(Math.max(...c.map(q => q[0])));
  const ty0 = Math.floor(Math.min(...c.map(q => q[1]))), ty1 = Math.floor(Math.max(...c.map(q => q[1])));
  const W = (tx1 - tx0 + 1) * 256, H = (ty1 - ty0 + 1) * 256;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d'); g.fillStyle = '#1a2129'; g.fillRect(0, 0, W, H);
  const loads = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    loads.push(new Promise(res => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => { g.drawImage(im, (tx - tx0) * 256, (ty - ty0) * 256); res(); }; im.onerror = res; im.src = ESRI.replace('{z}', z).replace('{x}', tx).replace('{y}', ty); }));
  }
  await Promise.all(loads);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  // plane in local grid with UVs computed per vertex through lat/lon -> tile pixel
  const nx = 24, ny = 24, pos = [], uv = [], idx = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const x = x0 + (x1 - x0) * i / nx, y = y0 + (y1 - y0) * j / ny;
    pos.push(x, -0.05, -y);
    const [tx, ty] = tile(...toLL(x, y));
    uv.push((tx - tx0) * 256 / W, 1 - (ty - ty0) * 256 / H);
  }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i; idx.push(a, a + 1, a + nx + 1, a + 1, a + nx + 2, a + nx + 1); }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geo.setIndex(idx);
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide }));
  m.receiveShadow = true;
  return m;
}
