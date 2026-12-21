// Step 6: report (PDF, English or German) and exports (3D model for PV*SOL, orthophoto, layout as DXF/GeoJSON/CSV).
import { t, tIn, addStrings, lang } from '../i18n.js';
import { el, toast, errToast, fmt, field, download, confirmDlg, modal } from '../ui.js';
import { Viewer3D, THREE } from '../viewer3d.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { get, post, del, waitJob } from '../api.js';
import { buildingFaces } from './buildings.js';
import { polyTris } from './view3d.js';
import { st2xyz, bbox } from './geom.js';
import { planSignature, label } from './sim.js';
import { makeHeat } from './panel_sim.js';

addStrings({
  out_combined: ['One mesh includes the current landscape and all planned buildings ({n}). Layer visibility only affects the view.', 'Ein Netz mit dem aktuellen Gelände und {n} geplanten Gebäuden. Ebenensichtbarkeit betrifft nur die Ansicht.'],
  'err.invalid_building': ['A building could not be triangulated. Check its footprint and roof.', 'Gebäude konnte nicht trianguliert werden. Grundriss und Dach prüfen.'],
  'err.pvsol_too_large': ['Combined mesh exceeds 500,000 vertices. Reduce the terrain budget or omit optional objects.', 'Kombiniertes Netz über 500.000 Punkten. Geländebudget reduzieren oder optionale Objekte weglassen.'],
  'err.no_model': ['The selected photogrammetry model is unavailable.', 'Das gewählte Photogrammetrie-Modell ist nicht verfügbar.'],
  po_title: ['PV*SOL optimisation', 'PV*SOL-Optimierung'],
  po_hint: ['PV*SOL accepts at most 500,000 points, and its shading simulation gets slower with every triangle. HORUS keeps full detail near the PV area and simplifies the surroundings. Check the result with Preview.', 'PV*SOL nimmt höchstens 500.000 Punkte an, und die Verschattungssimulation wird mit jedem Dreieck langsamer. HORUS behält die volle Detailtiefe nahe der PV-Fläche und vereinfacht die Umgebung. Mit der Vorschau prüfen.'],
  po_budget: ['Size', 'Größe'], 'po_b.100000': ['Light: 100k points, fastest simulation', 'Leicht: 100k Punkte, schnellste Simulation'],
  'po_b.200000': ['Balanced: 200k points (recommended)', 'Ausgewogen: 200k Punkte (empfohlen)'], 'po_b.350000': ['Detailed: 350k points', 'Detailliert: 350k Punkte'],
  'po_b.480000': ['Maximum: 480k points (slow in PV*SOL)', 'Maximum: 480k Punkte (langsam in PV*SOL)'], 'po_b.custom': ['Custom', 'Eigene'],
  po_points: ['Points (vertices)', 'Punkte (Vertices)'], po_focus: ['Keep full detail around', 'Volle Detailtiefe rund um'],
  po_f_modules: ['Modules', 'Module'], po_f_surfaces: ['PV surfaces with modules', 'PV-Flächen mit Modulen'], po_f_buildings: ['Planned buildings', 'Geplante Gebäude'], po_f_area: ['Whole project area', 'Gesamte Projektfläche'],
  po_detail: ['Detail zone', 'Detailzone'], po_context: ['Shading zone up to', 'Verschattungszone bis'], po_far: ['Beyond that', 'Darüber hinaus'],
  po_far_coarse: ['Keep as coarse shell', 'Als grobe Hülle behalten'], po_far_remove: ['Remove', 'Entfernen'],
  po_share: ['Share of points for the detail zone', 'Anteil der Punkte für die Detailzone'], po_loose: ['Remove loose pieces below', 'Lose Teile entfernen unter'],
  po_preview: ['Preview optimisation', 'Optimierung ansehen'], po_preview_title: ['PV*SOL model preview', 'PV*SOL-Modellvorschau'],
  po_legend: ['Green: detail zone · blue: shading zone · grey: coarse surroundings · orange: planned buildings and modules', 'Grün: Detailzone · Blau: Verschattungszone · Grau: grobe Umgebung · Orange: geplante Gebäude und Module'],
  po_wire: ['Show triangles', 'Dreiecke zeigen'], po_stats: ['{v} points ({p} % of the PV*SOL limit) · {f} triangles · about {mb} MB', '{v} Punkte ({p} % der PV*SOL-Grenze) · {f} Dreiecke · ca. {mb} MB'],
  po_zones: ['Triangles: detail {a} · shading {b} · surroundings {c}', 'Dreiecke: Detail {a} · Verschattung {b} · Umgebung {c}'],
  po_r_light: ['Light: fast in PV*SOL', 'Leicht: schnell in PV*SOL'], po_r_medium: ['Medium: fine for PV*SOL', 'Mittel: gut für PV*SOL'],
  po_r_heavy: ['Heavy: PV*SOL shading simulation will be slow', 'Schwer: die PV*SOL-Verschattung wird langsam'], po_r_too_big: ['Too big for PV*SOL', 'Zu groß für PV*SOL'],
  po_export_now: ['Export with these settings', 'Mit diesen Einstellungen exportieren'],
  po_flat: ['Make roofs and facades exactly flat', 'Dächer und Fassaden exakt eben machen'],
  po_flat_hint: ['Snaps the model onto the planes of the surfaces from step 3, like a CAD model. Only points closer to a plane than the tolerance move, and only up/down (roofs) or sideways (facades). Chimneys, dormers, parapets and anything else that sticks out further keep their exact shape. Ridges and eaves become straight.',
    'Legt das Modell auf die Ebenen der Flächen aus Schritt 3, wie ein CAD-Modell. Nur Punkte, die näher als die Toleranz an einer Ebene liegen, werden verschoben, und nur nach oben/unten (Dächer) bzw. seitlich (Fassaden). Schornsteine, Gauben, Attiken und alles, was weiter herausragt, behalten ihre exakte Form. First- und Traufkanten werden gerade.'],
  po_flat_roofs: ['Roofs', 'Dächer'], po_flat_facades: ['Facades', 'Fassaden'], po_flat_tol: ['Counts as flat within', 'Gilt als eben innerhalb'],
  po_flat_edges: ['Straighten ridges and eaves', 'First- und Traufkanten begradigen'],
  po_flat_res: ['Flattened {s} surfaces: {n} points moved by at most {m} cm; everything higher stays as it is.', '{s} Flächen geebnet: {n} Punkte um höchstens {m} cm verschoben; alles Höhere bleibt unverändert.'],
  po_scale_ok: ['Scale check passed: scale {k} (1 = unchanged), no shift. Distances in the model are unchanged.', 'Maßstabsprüfung bestanden: Maßstab {k} (1 = unverändert), keine Verschiebung. Abstände im Modell sind unverändert.'],
  po_no_surfaces: ['No roofs or facades detected yet (step 3).', 'Noch keine Dächer oder Fassaden erkannt (Schritt 3).'],
  out_report: ['PDF report', 'PDF-Bericht'], out_lang: ['Report language', 'Berichtssprache'], out_notes: ['Notes for the report', 'Anmerkungen für den Bericht'],
  out_imgs: ['Include pictures', 'Bilder einfügen'], out_img2d: ['Site plan (2D)', 'Lageplan (2D)'], out_img3d: ['3D view', '3D-Ansicht'], out_imgheat: ['Irradiation map', 'Einstrahlungskarte'],
  out_make_report: ['Create PDF report', 'PDF-Bericht erstellen'], out_no_results: ['Run the simulation first (step 5) so the report contains yields.', 'Zuerst die Simulation starten (Schritt 5), damit der Bericht Erträge enthält.'],
  out_outdated: ['The simulation result is outdated.', 'Das Simulationsergebnis ist veraltet.'],
  out_model: ['3D model', '3D-Modell'], out_format: ['Format', 'Format'], out_preset: ['Preset', 'Voreinstellung'],
  pre_pvsol: ['PV*SOL (≤ 500k points, 4096 px texture)', 'PV*SOL (≤ 500k Punkte, 4096-px-Textur)'], pre_full: ['Full resolution', 'Volle Auflösung'],
  out_incl_model: ['Photogrammetry model', 'Photogrammetrie-Modell'], out_incl_buildings: ['Planned buildings', 'Geplante Gebäude'],
  out_incl_modules: ['Planned modules', 'Geplante Module'], out_incl_obstacles: ['Drawn obstacles', 'Gezeichnete Hindernisse'],
  out_crop: ['Crop to project area', 'Auf Projektfläche zuschneiden'], out_crop_buffer: ['Margin', 'Rand'], out_tex: ['Texture size', 'Texturgröße'], out_up: ['Up axis', 'Hochachse'],
  out_export: ['Export', 'Exportieren'], out_ortho: ['Orthophoto / elevation', 'Orthofoto / Höhenmodell'], out_kind: ['Layer', 'Ebene'],
  kind_ortho: ['Orthophoto', 'Orthofoto'], kind_dsm: ['Surface model (DSM)', 'Oberflächenmodell (DSM)'], kind_dtm: ['Terrain model (DTM)', 'Geländemodell (DTM)'], kind_basemap: ['Satellite image', 'Satellitenbild'],
  out_maxpx: ['Max. size (0 = full)', 'Max. Größe (0 = voll)'], out_layout: ['Module layout (CAD / GIS)', 'Modulbelegung (CAD / GIS)'],
  out_files: ['Exported files', 'Exportierte Dateien'], out_none: ['Nothing exported yet.', 'Noch nichts exportiert.'],
  out_open_folder: ['Open export folder', 'Exportordner öffnen'], out_done: ['Export finished: {f}', 'Export fertig: {f}'],
  out_pvsol_hint: ['PV*SOL: import the .obj (with .mtl and .jpg in the same folder) under 3D design → Import 3D model. HORUS keeps the file under the PV*SOL limits.', 'PV*SOL: Die .obj (mit .mtl und .jpg im selben Ordner) unter 3D-Planung → 3D-Modell importieren laden. HORUS hält die Datei unter den PV*SOL-Grenzen.'],
  out_capturing: ['Capturing pictures…', 'Bilder werden erstellt…'], 'job.export': ['Export', 'Export'], 'job.report': ['Report', 'Bericht'],
  bom_modules: ['PV modules', 'PV-Module'], bom_mount: ['Mounting system', 'Montagesystem'], bom_inv: ['Inverter', 'Wechselrichter'],
  as_albedo: ['Albedo', 'Albedo'], as_model: ['Calculation model', 'Berechnungsmodell'],
  as_model_txt: ['Perez sky model, ray-traced 3D shading ({n} points per module, bypass diodes after Martinez-Moreno), Faiman module temperature, IAM after Martin & Ruiz', 'Perez-Himmelsmodell, 3D-Verschattung per Raytracing ({n} Punkte je Modul, Bypassdioden nach Martinez-Moreno), Modultemperatur nach Faiman, IAM nach Martin & Ruiz'],
  as_dc: ['DC losses (soiling, LID, mismatch, cabling)', 'DC-Verluste (Verschmutzung, LID, Mismatch, Kabel)'], as_ac: ['AC cabling / availability', 'AC-Kabel / Verfügbarkeit'],
  as_far: ['Far horizon', 'Fernhorizont'], as_far_yes: ['PVGIS horizon profile', 'PVGIS-Horizontprofil'], as_far_no: ['not considered', 'nicht berücksichtigt'],
  as_rear: ['Bifacial rear side', 'Bifaziale Rückseite'], as_rear_no: ['not modelled (conservative)', 'nicht modelliert (konservativ)'],
});

const ropt = { lang: null, notes: '', img2d: true, img3d: true, imgheat: true };
const mopt = { format: 'obj', preset: 'pvsol', include_model: true, buildings: true, modules: false, obstacles: false, crop: true, crop_buffer: 5, texture_size: 4096, up: 'y' };
const popt = { budget: '200000', max_vertices: 200000, detail_radius: 10, context_radius: 80, far: 'coarse', share: 70, min_part_area: 4, f_modules: true, f_surfaces: true, f_buildings: true, f_area: false,
  flat: false, flat_roofs: true, flat_facades: true, flat_tol: 10, flat_edges: true };
function flatSurfaces(ctx) {
  if (!popt.flat) return [];
  const want = new Set([...(popt.flat_roofs ? ['roof', 'flat_roof'] : []), ...(popt.flat_facades ? ['facade'] : [])]);
  return ctx.store.surfaces(ctx.conv).filter(S => !S.planned && want.has(S.cls) && S.outline && S.outline.length >= 3)
    .map(S => ({ normal: S.normal, origin: S.origin, u: S.u, outline: S.outline, holes: S.holes || [], cls: S.cls }));
}
// polygons (local x/y) around which the PV*SOL optimiser keeps full detail
function focusPolys(ctx) {
  const P = ctx.store.plan, out = [];
  if (popt.f_modules) for (const m of ctx.allModules()) out.push(m.corners.map(c => [c[0], c[1]]));
  if (popt.f_surfaces) {
    const used = new Set(P.formations.map(f => f.surface));
    for (const S of ctx.store.surfaces(ctx.conv)) if (used.has(S.id) && S.outline) out.push(S.outline.map(c => [c[0], c[1]]));
  }
  if (popt.f_buildings) for (const b of P.buildings) out.push(b.footprint.map(c => [c[0], c[1]]));
  return out;
}
function optBody(ctx) {
  return { max_vertices: +popt.max_vertices, detail_radius: +popt.detail_radius, context_radius: +popt.context_radius, far: popt.far, detail_share: popt.share / 100, min_part_area: +popt.min_part_area,
    planarize: !!popt.flat, plane_tol: Math.max(1, Math.min(50, +popt.flat_tol || 10)) / 100, sharpen_edges: !!popt.flat_edges };
}
function exportBody(ctx) {
  return Object.assign({}, mopt, { extra: extraParts(ctx, mopt), blueprints: ctx.store.plan.blueprints.map(b => ({ id: b.id, affine: bpAffine(b.tf) })),
    optimize: optBody(ctx), focus: mopt.preset === 'pvsol' ? focusPolys(ctx) : [], focus_area: popt.f_area, surfaces: mopt.preset === 'pvsol' ? flatSurfaces(ctx) : [] });
}
function optimiseBox(ctx) {
  const box = el('div.card.col', { style: { gap: '4px' } });
  const draw = () => {
    box.innerHTML = '';
    box.append(...[el('b', {}, t('po_title')), el('div.faint', { style: { fontSize: '11px' } }, t('po_hint')),
      field(t('po_budget'), popt, 'budget', { options: ['100000', '200000', '350000', '480000', 'custom'].map(v => ({ value: v, label: t('po_b.' + v) })), onchange: v => { if (v !== 'custom') popt.max_vertices = +v; draw(); } }),
      popt.budget === 'custom' ? field(t('po_points'), popt, 'max_vertices', { step: 10000, min: 5000, max: 500000, onchange: v => { popt.max_vertices = Math.max(5000, Math.min(500000, +v || 200000)); } }) : null,
      el('div.dim', {}, t('po_focus')),
      el('div.row.wrap', { style: { gap: '2px 10px' } }, ...['modules', 'surfaces', 'buildings', 'area'].map(k => field(t('po_f_' + k), popt, 'f_' + k, { check: true }))),
      field(t('po_detail'), popt, 'detail_radius', { unit: 'm', step: 1, min: 0 }),
      field(t('po_context'), popt, 'context_radius', { unit: 'm', step: 5, min: 0 }),
      field(t('po_far'), popt, 'far', { options: [{ value: 'coarse', label: t('po_far_coarse') }, { value: 'remove', label: t('po_far_remove') }] }),
      field(t('po_share'), popt, 'share', { unit: '%', step: 5, min: 10, max: 95 }),
      field(t('po_loose'), popt, 'min_part_area', { unit: 'm²', step: 1, min: 0 }),
      field(t('po_flat'), popt, 'flat', { check: true, onchange: draw }),
      popt.flat ? el('div.faint', { style: { fontSize: '11px' } }, t('po_flat_hint')) : null,
      popt.flat ? el('div.row.wrap', { style: { gap: '2px 10px' } }, field(t('po_flat_roofs'), popt, 'flat_roofs', { check: true }), field(t('po_flat_facades'), popt, 'flat_facades', { check: true })) : null,
      popt.flat ? field(t('po_flat_tol'), popt, 'flat_tol', { unit: 'cm', step: 1, min: 1, max: 50 }) : null,
      popt.flat ? field(t('po_flat_edges'), popt, 'flat_edges', { check: true }) : null,
      popt.flat && !ctx.store.surfaces(ctx.conv).some(S => !S.planned && ['roof', 'flat_roof', 'facade'].includes(S.cls)) ? el('div.warn', { style: { fontSize: '11px' } }, t('po_no_surfaces')) : null,
      el('button.btn.small', { onclick: (e) => previewOpt(ctx, e.target) }, '👁 ' + t('po_preview'))].filter(Boolean));
  };
  draw();
  return box;
}
async function previewOpt(ctx, btn) {
  btn.disabled = true; const pr = el('span.dim', {}, ' …'); btn.after(pr);
  let r;
  try {
    const job = await post(`/api/projects/${ctx.pid}/export/pvsol-preview`, exportBody(ctx));
    r = await waitJob(job, j => pr.textContent = ` ${Math.round(j.progress)}%`);
  } catch (e) { if (!e.cancelled) errToast(e); btn.disabled = false; pr.remove(); return; }
  btn.disabled = false; pr.remove();
  const host = el('div', { style: { height: '56vh', position: 'relative', borderRadius: '6px', overflow: 'hidden' } });
  const wire = { on: false };
  const pct = Math.round(r.total_vertices / 5000);
  const info = el('div.col', { style: { gap: '2px', fontSize: '12px' } },
    el('div', { class: { light: 'ok', medium: 'ok', heavy: 'warn', too_big: 'crit' }[r.rating] }, '● ', t('po_r_' + r.rating)),
    el('div', {}, t('po_stats').replace('{v}', fmt(r.total_vertices)).replace('{p}', pct).replace('{f}', fmt(r.faces)).replace('{mb}', fmt(r.est_mb, 0))),
    el('div.dim', {}, t('po_zones').replace('{a}', fmt(r.zone_faces[0])).replace('{b}', fmt(r.zone_faces[1])).replace('{c}', fmt(r.zone_faces[2]))),
    r.scale_check ? el('div.ok', {}, '✔ ', t('po_scale_ok').replace('{k}', r.scale_check.scale.toFixed(5))) : null,
    r.planarize ? el('div', {}, t('po_flat_res').replace('{s}', r.planarize.planes).replace('{n}', fmt(r.planarize.moved_vertices)).replace('{m}', fmt(r.planarize.max_shift_m * 100, 1))) : null,
    el('div.faint', {}, t('po_legend')),
    field(t('po_wire'), wire, 'on', { check: true, onchange: v => { scene && scene.traverse(o => { if (o.material) o.material.wireframe = v; }); viewer.requestRender(); } }));
  let viewer = null, scene = null;
  const done = modal(t('po_preview_title'), el('div.col', {}, host, info), [{ label: t('close') }, { label: t('po_export_now'), primary: true, value: 'export' }], { width: '980px' });
  await new Promise(res => setTimeout(res, 30));
  viewer = new Viewer3D(host);
  new GLTFLoader().load(`/api/projects/${ctx.pid}/export/pvsol-preview.glb?t=${Date.now()}`, g => {
    scene = g.scene; viewer.world.add(scene);
    scene.traverse(o => { if (o.material) { o.material.flatShading = true; o.material.needsUpdate = true; } });
    viewer.fitTo(new THREE.Box3().setFromObject(scene)); viewer.requestRender();
  }, undefined, e => errToast(e));
  const choice = await done;
  viewer.dispose();
  if (choice === 'export') { const mb = [...document.querySelectorAll('button')].find(b => b.dataset.role === 'export-model'); if (mb) mb.click(); }
}
const xopt = { kind: 'ortho', format: 'jpg', crop: true, max_px: 0 };
let files = [];

export async function init(ctx) {
  try { const r = await get(`/api/projects/${ctx.pid}/results`); ctx.results = r && r.summary ? r : null; } catch (e) { ctx.results = null; }
  await refreshFiles(ctx);
  mopt.include_model = ctx.hasModel;
  mopt.buildings = true;
  if (ctx.app.combineProject === ctx.pid) {
    delete ctx.app.combineProject;
    Object.assign(mopt, { format: 'obj', preset: 'pvsol', up: 'y', crop: false });
    ctx.showCombined = true;
  }
}
async function refreshFiles(ctx) { try { files = await get(`/api/projects/${ctx.pid}/exports`); } catch (e) { files = []; } }

// blueprint transform -> affine local (x, y) -> pixel (col, row)
function bpAffine(tf) {
  const c = Math.cos(tf.rot * Math.PI / 180), s = Math.sin(tf.rot * Math.PI / 180), m = tf.scale;
  return [c / m, s / m, -(tf.tx * c + tf.ty * s) / m, s / m, -c / m, -(tf.tx * s - tf.ty * c) / m];
}
// planner geometry as triangle soups for the server-side exporter
export function extraParts(ctx, o) {
  const parts = [], P = ctx.store.plan;
  if (o.buildings) for (const b of P.buildings) {
    const roof = [], wall = [];
    for (const fc of buildingFaces(b)) {
      const tris = polyTris(fc.pts, fc.normal);
      if (!tris.length || !tris.every(Number.isFinite)) throw new Error('invalid_building');
      (fc.kind === 'roof' ? roof : wall).push(...tris);
    }
    if (!roof.length || !wall.length) throw new Error('invalid_building');
    if (roof.length) parts.push({ name: b.name + '_roof', positions: roof, texture: b.texture === 'color' ? 'color' : b.texture, color: b.color });
    if (wall.length) parts.push({ name: b.name + '_walls', positions: wall, texture: 'color', color: b.color });
  }
  if (o.modules) {
    const pos = [];
    for (const m of ctx.allModules()) { const [a, b, c, d] = m.corners; pos.push(...a, ...b, ...c, ...a, ...c, ...d); }
    if (pos.length) parts.push({ name: 'modules', positions: pos, texture: 'color', color: [28, 44, 72] });
  }
  if (o.obstacles) {
    const pos = [];
    for (const ob of P.obstacles.filter(x => x.source !== 'auto')) {
      const S = ctx.store.surface(ob.surface); if (!S) continue;
      const n = S.normal[2] < 0 ? S.normal.map(x => -x) : S.normal, h = ob.height || 0.5;
      const B = ob.st.map(p => st2xyz(S, p)), T = B.map(p => p.map((v, i) => v + n[i] * h));
      try { pos.push(...polyTris(T, n)); } catch (e) { /* degenerate */ }
      for (let i = 0; i < B.length; i++) { const a = B[i], b = B[(i + 1) % B.length], c = T[(i + 1) % B.length], d = T[i]; pos.push(...a, ...b, ...c, ...a, ...c, ...d); }
    }
    if (pos.length) parts.push({ name: 'obstacles', positions: pos, texture: 'color', color: [150, 150, 150] });
  }
  return parts;
}

async function runJob(ctx, path, body, btn) {
  btn.disabled = true; const pr = el('span.dim', {}, ' …'); btn.after(pr);
  try {
    const job = await post(path, body);
    const r = await waitJob(job, j => pr.textContent = ` ${Math.round(j.progress)}%`);
    await refreshFiles(ctx);
    toast(t('out_done', '', { f: r.file || r.name || '' }), 'ok', 6000);
    if (r.file) download(`/api/projects/${ctx.pid}/exports/${encodeURIComponent(r.file)}`, r.file);
  } catch (e) { if (!e.cancelled) errToast(e); }
  btn.disabled = false; pr.remove(); ctx.renderPanel();
}

async function exportModel(ctx, btn) {
  let body;
  try { body = exportBody(ctx); } catch (e) { errToast(e); return; }
  if (!body.include_model && !body.extra.length) { toast(t('err.nothing_to_export'), 'err'); return; }
  await runJob(ctx, `/api/projects/${ctx.pid}/export/model`, body, btn);
}
async function exportLayout(ctx, fmtName) {
  const P = ctx.store.plan;
  const layout = {
    utm: true,
    modules: ctx.allModules().map(m => ({ id: `${m.f.name}-${m.key}`, formation: m.f.name, corners: m.corners, tilt: m.cell.tilt, azimuth: m.cell.az, power: m.mod.pstc })),
    surfaces: ctx.store.surfaces(ctx.conv).filter(s => !s.planned).map(s => ({ outline: s.outline })),
    buildings: P.buildings.map(b => ({ footprint: b.footprint.map(q => [q[0], q[1], b.base]) })),
    obstacles: P.obstacles.map(o => ({ outline: ctx.obstacleXY(o) })).filter(o => o.outline),
  };
  try {
    const r = await post(`/api/projects/${ctx.pid}/export/layout`, { layout, format: fmtName });
    await refreshFiles(ctx); ctx.renderPanel();
    download(`/api/projects/${ctx.pid}/exports/${encodeURIComponent(r.file)}`, r.file);
  } catch (e) { errToast(e); }
}

// ---------- report ----------
const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function capture2D(ctx, heat) {
  const v = ctx.v2, keep = { cx: v.cx, cy: v.cy, scale: v.scale, heat: ctx.heat, sel: ctx.sel };
  const mods = ctx.allModules();
  const pts = mods.length ? mods.flatMap(m => m.corners) : (ctx.aoi.length ? ctx.aoi : null);
  ctx.sel = null;
  if (!heat) ctx.heat = null;
  const wasMode = ctx.mode;
  if (wasMode !== '2d') await ctx.setMode('2d');
  if (pts) { const b = bbox(pts); v.fit([b[0] - 8, b[1] - 8, b[2] + 8, b[3] + 8], 30); }
  v.draw(); await wait(1800); v.draw();
  const url = v.c.toDataURL('image/jpeg', 0.88);
  Object.assign(v, { cx: keep.cx, cy: keep.cy, scale: keep.scale }); ctx.heat = keep.heat; ctx.sel = keep.sel;
  if (wasMode !== '2d') await ctx.setMode(wasMode);
  v.request();
  return url;
}
async function capture3D(ctx) {
  const wasMode = ctx.mode, heat = ctx.heat;
  ctx.heat = null;
  await ctx.setMode('3d'); await ctx.modelReady;
  ctx.rebuild3D(true); await wait(1200);
  const v3 = ctx.v3.v;
  // frame the planned system from the south-east, slightly from above
  const pts = ctx.allModules().flatMap(m => m.corners).concat(ctx.store.plan.buildings.flatMap(b => b.footprint.map(q => [q[0], q[1], b.base + b.height])));
  const keep = { pos: v3.camera.position.clone(), tgt: v3.controls.target.clone() };
  if (pts.length) {
    const b = bbox(pts), zc = pts.reduce((s, p) => s + (p[2] || 0), 0) / pts.length;
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2, r = Math.max(15, Math.hypot(b[2] - b[0], b[3] - b[1]) * 0.75);
    v3.controls.target.set(cx, zc, -cy);
    v3.camera.position.set(cx + r * 0.55, zc + r * 0.75, -cy + r * 0.85);
    v3.controls.update();
  }
  await wait(300);
  const url = v3.screenshot(1600, 1000);
  v3.camera.position.copy(keep.pos); v3.controls.target.copy(keep.tgt); v3.controls.update();
  ctx.heat = heat;
  if (wasMode !== '3d') await ctx.setMode(wasMode); else ctx.rebuild3D(true);
  return url;
}
function reportBody(ctx, L) {
  const P = ctx.store.plan, R = ctx.results, so = P.sim;
  const tl = (k) => tIn(L, k);
  const mods = ctx.allModules();
  const st = ctx.stats();
  const summary = Object.assign({ kwp: st.kwp, modules: st.n, area_m2: st.area, images: ctx.project.image_count || 0 }, R ? R.summary : {});
  const bom = [];
  const byMod = {}, byMount = {};
  for (const m of mods) { const a = `${label(m.mod)} (${m.mod.pstc} W)`; byMod[a] = (byMod[a] || 0) + 1; const b = label(m.mount); byMount[b] = (byMount[b] || 0) + 1; }
  for (const [k, v] of Object.entries(byMod)) bom.push({ item: `${tl('bom_modules')}: ${k}`, qty: v });
  for (const [k, v] of Object.entries(byMount)) bom.push({ item: `${tl('bom_mount')}: ${k} (${tl('ly_modules')})`, qty: v });
  for (const i of P.inverters) { const x = ctx.store.inverterTypes().find(q => q.id === i.type); if (x) bom.push({ item: `${tl('bom_inv')}: ${x.maker} ${x.name}`, qty: i.count || 1 }); }
  const pts = so.resolution === 'fast' ? 1 : so.resolution === 'high' ? 12 : 6;
  const assumptions = [
    { label: tl('as_model'), value: tl('as_model_txt').replace('{n}', pts) },
    { label: tl('as_albedo'), value: String(so.albedo) },
    { label: tl('as_dc'), value: `${so.soiling} / ${so.lid} / ${so.mismatch} / ${so.dcWiring} %` },
    { label: tl('as_ac'), value: `${so.acWiring} % / ${so.availability} %` },
    { label: tl('as_far'), value: R?.weather?.horizon ? tl('as_far_yes') : tl('as_far_no') },
    { label: tl('as_rear'), value: tl('as_rear_no') },
  ];
  return {
    lang: L, notes: ropt.notes, summary,
    formations: R ? R.formations : P.formations.map(f => { const Lf = ctx.layoutOf(f); return Lf ? { name: f.name, surface: Lf.S.name, mount: label(Lf.mount), module: label(Lf.mod), count: Lf.cells.length, kwp: Lf.cells.length * Lf.mod.pstc / 1000, tilt: Lf.cells[0]?.tilt, azimuth: Lf.cells[0]?.az } : null; }).filter(Boolean),
    monthly: R ? R.monthly : null,
    losses: R ? R.losses.map(l => ({ label: tl('loss_' + l.key), kwh: l.kwh, pct: l.pct })) : [],
    bom, weather: R ? R.weather : {}, assumptions,
  };
}
async function makeReport(ctx, btn) {
  const L = ropt.lang || lang();
  btn.disabled = true;
  const note = el('span.dim', {}, ' ' + t('out_capturing')); btn.after(note);
  try {
    const images = {};
    if (ropt.img2d) images.plan2d = await capture2D(ctx, false);
    if (ropt.imgheat && ctx.results?.modules) { const h = ctx.heat; ctx.heat = makeHeat(ctx.results, 'irr'); images.heatmap = await capture2D(ctx, true); ctx.heat = h; }
    if (ropt.img3d && (ctx.hasModel || ctx.store.plan.buildings.length || ctx.v2.rasters.length)) images.view3d = await capture3D(ctx);
    note.remove(); btn.disabled = false;
    await runJob(ctx, `/api/projects/${ctx.pid}/report`, Object.assign(reportBody(ctx, L), { images }), btn);
  } catch (e) { errToast(e); note.remove(); btn.disabled = false; }
}

export function render(ctx, side) {
  const R = ctx.results, rs = ctx.project.rasters || {};
  if (!ropt.lang) ropt.lang = lang();
  // report
  const rb = el('button.btn.primary', { onclick: () => makeReport(ctx, rb) }, '📄 ' + t('out_make_report'));
  side.append(el('h2', {}, t('out_report')),
    !R ? el('div.card.warn', { style: { fontSize: '12px' } }, t('out_no_results')) : (R.sig !== planSignature(ctx) ? el('div.card.warn', { style: { fontSize: '12px' } }, '⚠ ' + t('out_outdated')) : null),
    field(t('out_lang'), ropt, 'lang', { options: [{ value: 'de', label: 'Deutsch' }, { value: 'en', label: 'English' }] }),
    el('label.col', {}, el('span.dim', {}, t('out_notes')), el('textarea', { rows: 3, value: ropt.notes, oninput: e => { ropt.notes = e.target.value; } })),
    el('div.dim', {}, t('out_imgs')),
    field(t('out_img2d'), ropt, 'img2d', { check: true }), field(t('out_img3d'), ropt, 'img3d', { check: true }),
    R ? field(t('out_imgheat'), ropt, 'imgheat', { check: true }) : null,
    rb);
  // 3D model
  const mb = el('button.btn', { onclick: () => exportModel(ctx, mb), 'data-role': 'export-model' }, '⬇ ' + t('out_export'));
  const heading = el('h3', {}, t('out_model'));
  side.append(heading,
    mopt.include_model && mopt.buildings && ctx.store.plan.buildings.length > 0
      ? el('div.card', {}, t('out_combined', '', { n: ctx.store.plan.buildings.length })) : null,
    field(t('out_format'), mopt, 'format', { options: [['obj', 'OBJ (PV*SOL, SketchUp)'], ['glb', 'GLB / glTF'], ['ply', 'PLY'], ['stl', 'STL']].map(([v, l]) => ({ value: v, label: l })), onchange: () => ctx.renderPanel() }),
    field(t('out_preset'), mopt, 'preset', { options: [{ value: 'pvsol', label: t('pre_pvsol') }, { value: 'full', label: t('pre_full') }], onchange: () => ctx.renderPanel() }),
    ctx.hasModel ? field(t('out_incl_model'), mopt, 'include_model', { check: true, onchange: () => ctx.renderPanel() }) : null,
    field(t('out_incl_buildings'), mopt, 'buildings', { check: true, onchange: () => ctx.renderPanel() }), field(t('out_incl_modules'), mopt, 'modules', { check: true }), field(t('out_incl_obstacles'), mopt, 'obstacles', { check: true }),
    field(t('out_crop'), mopt, 'crop', { check: true, onchange: () => ctx.renderPanel() }), mopt.crop ? field(t('out_crop_buffer'), mopt, 'crop_buffer', { unit: 'm' }) : null,
    ['obj', 'glb'].includes(mopt.format) ? field(t('out_tex'), mopt, 'texture_size', { options: [2048, 4096, 8192].map(v => ({ value: v, label: v + ' px' })), number: true }) : null,
    field(t('out_up'), mopt, 'up', { options: [{ value: 'y', label: 'Y (PV*SOL, glTF)' }, { value: 'z', label: 'Z (CAD)' }] }),
    mopt.preset === 'pvsol' && ctx.hasModel && mopt.include_model ? optimiseBox(ctx) : null,
    el('div.dim', { style: { fontSize: '11px' } }, t('out_pvsol_hint')), mb);
  if (ctx.showCombined) {
    ctx.showCombined = false;
    requestAnimationFrame(() => heading.scrollIntoView({ block: 'start' }));
  }
  // rasters
  const kinds = ['ortho', 'dsm', 'dtm', 'basemap'].filter(k => rs[k]);
  if (kinds.length) {
    if (!kinds.includes(xopt.kind)) xopt.kind = kinds[0];
    const xb = el('button.btn', { onclick: () => runJob(ctx, `/api/projects/${ctx.pid}/export/raster`, xopt, xb) }, '⬇ ' + t('out_export'));
    side.append(el('h3', {}, t('out_ortho')),
      field(t('out_kind'), xopt, 'kind', { options: kinds.map(k => ({ value: k, label: t('kind_' + k) })) }),
      field(t('out_format'), xopt, 'format', { options: [['tif', 'GeoTIFF'], ['jpg', 'JPEG + world file'], ['png', 'PNG + world file']].map(([v, l]) => ({ value: v, label: l })) }),
      field(t('out_crop'), xopt, 'crop', { check: true }), field(t('out_maxpx'), xopt, 'max_px', { unit: 'px', step: 512 }), xb);
  }
  side.append(el('h3', {}, t('out_layout')), el('div.row.wrap', {}, ...['dxf', 'geojson', 'csv'].map(f => el('button.btn.small', { onclick: () => exportLayout(ctx, f) }, '⬇ ' + f.toUpperCase()))));
  // files
  const list = el('div.list');
  for (const f of files) list.append(el('div.item', {},
    el('a.grow', { href: `/api/projects/${ctx.pid}/exports/${encodeURIComponent(f.name)}`, download: f.name, style: { wordBreak: 'break-all', fontSize: '12px' } }, f.name),
    el('span.dim', { style: { fontSize: '11px' } }, fmt(f.size / 1e6, 1) + ' MB'),
    el('button.icon', { title: t('delete'), onclick: async () => { if (await confirmDlg(t('delete'), f.name, t('delete'), true)) { await del(`/api/projects/${ctx.pid}/exports/${encodeURIComponent(f.name)}`); await refreshFiles(ctx); ctx.renderPanel(); } } }, '🗑')));
  if (!files.length) list.append(el('div.dim', {}, t('out_none')));
  side.append(el('h3', {}, t('out_files')), list,
    el('button.btn.small', { onclick: () => post(`/api/projects/${ctx.pid}/open-folder`, { sub: 'exports' }).catch(errToast) }, '📂 ' + t('out_open_folder')));
}
export function onKey() {}
