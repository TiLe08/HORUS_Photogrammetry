// Step 4: PV planning. Tabs: modules (formations), buildings (extruded new buildings with roofs),
// layers & blueprints (overlay plans, align with reference points).
import { modelTabs } from '../model_tabs.js';
import { t, addStrings } from '../i18n.js';
import { el, toast, errToast, fmt, confirmDlg, field, modal, prompt } from '../ui.js';
import { post, put, api } from '../api.js';
import { MODULE_TEMPLATES, SURFACE_COLORS } from './data.js';
import { layout, optimizeOffset } from './layout.js';
import { defaultBuilding, topOf, roofHeightAt, ROOF_TYPES } from './buildings.js';
import { xy2st, pip, uid, centroid, clipHalf, polyArea, dist2, longestEdgeAngle, D2R, R2D, st2xyz, edgeNear, gridFrame, nearestQuarter } from './geom.js';
import { pathPoly } from './view2d.js';
import { surfaceAt, obstacleTool, obstacleCard } from './panel_surfaces.js';

addStrings({
  pl_draw_scan: ['Draw on 3D model', 'Im 3D-Modell zeichnen'],
  pl_scan_hint: ['Click corners on the scan. The first point sets the base height. Enter finishes, Backspace undoes, Esc cancels.', 'Ecken im Modell anklicken. Der erste Punkt legt die Grundhöhe fest. Enter beendet, Rücktaste korrigiert, Esc bricht ab.'],
  pl_finish_scan: ['Finish building', 'Gebäude fertigstellen'],
  pl_invalid_fp: ['Choose at least three corners enclosing an area.', 'Mindestens drei Ecken wählen, die eine Fläche einschließen.'],
  bp_model: ['Align to 3D model', 'Am 3D-Modell ausrichten'],
  bp_source: ['Pair {n} · Click a landmark on the blueprint. Enter applies two or more pairs.', 'Paar {n} · Punkt auf dem Plan wählen. Ab zwei Paaren mit Enter bestätigen.'],
  bp_target: ['Click the same landmark on the 3D model. Backspace undoes, Esc cancels.', 'Denselben Punkt im 3D-Modell wählen. Rücktaste macht rückgängig, Esc bricht ab.'],
  bp_invalid: ['Choose distinct reference points. Backspace removes the last pair.', 'Verschiedene Referenzpunkte wählen. Rücktaste entfernt das letzte Paar.'],
  bp_trace: ['Trace and extrude a building', 'Gebäude nachzeichnen und extrudieren'],
  pl_pick_base: ['Set base from 3D model', 'Grundhöhe aus 3D-Modell übernehmen'],
  pl_pick_hint: ['Click bare ground at the intended foundation height. Esc cancels.', 'Freies Gelände auf der gewünschten Fundamenthöhe anklicken. Esc bricht ab.'],
  pl_miss: ['Click the visible photogrammetry mesh.', 'Auf das sichtbare Photogrammetrie-Netz klicken.'],
  pl_unset: ['No terrain height available. Pick the base on the 3D model or enter it in metres.', 'Keine Geländehöhe verfügbar. Grundhöhe im 3D-Modell wählen oder in Metern eingeben.'],
  pl_combined: ['Export combined model', 'Kombiniertes Modell exportieren'],
  pl_modules: ['Modules', 'Module'], pl_buildings: ['Buildings', 'Gebäude'], pl_layers: ['Layers', 'Ebenen'],
  pl_fill_sel: ['Fill selected surface', 'Ausgewählte Fläche belegen'], pl_fill_area: ['Draw module area', 'Modulfeld zeichnen'],
  pl_fill_all: ['Fill all suitable surfaces', 'Alle geeigneten Flächen belegen'],
  pl_fill_hint: ['Select a surface (click on it) or draw an area on a surface.', 'Eine Fläche anklicken oder ein Feld auf einer Fläche zeichnen.'],
  pl_area_hint: ['Draw the module area on a surface.', 'Modulfeld auf einer Fläche zeichnen.'],
  pl_formations: ['Module arrays', 'Modulfelder'], pl_none: ['No modules planned yet.', 'Noch keine Module geplant.'],
  pl_total: ['Total', 'Gesamt'], pl_module: ['Module', 'Modul'], pl_mount: ['Mounting system', 'Montagesystem'],
  pl_orient: ['Orientation', 'Ausrichtung'], portrait: ['Portrait', 'Hochkant'], landscape: ['Landscape', 'Quer'],
  pl_tilt: ['Module tilt', 'Modulneigung'], pl_az: ['Facing (azimuth)', 'Ausrichtung (Azimut)'], pl_angle: ['Row angle', 'Reihenwinkel'],
  pl_rowgap: ['Row gap', 'Reihenabstand'], pl_colgap: ['Module gap', 'Modulabstand'], pl_edgegap: ['Edge distance', 'Randabstand'],
  pl_obgap: ['Distance to obstacles', 'Abstand zu Hindernissen'], pl_wide: ['Gap every … modules across (0 = none)', 'Lücke alle … Module quer (0 = keine)'],
  pl_tablegap: ['Gap width across', 'Lückenbreite quer'],
  pl_tall: ['Gap every … rows (0 = none)', 'Lücke alle … Reihen (0 = keine)'], pl_blockgap: ['Gap width between rows', 'Lückenbreite zwischen Reihen'],
  pl_gaps: ['Gaps in the array', 'Lücken im Modulfeld'],
  pl_gaps_hint: ['Leaves a gap of the given width after every x modules along the row and after every y rows (e.g. for walkways or table ends).', 'Lässt nach je x Modulen in der Reihe und nach je y Reihen eine Lücke der angegebenen Breite (z. B. für Wartungswege oder Tischenden).'],
  pl_fill_box: ['Draw module area (frame)', 'Modulfeld aufziehen (Rahmen)'], pl_fill_poly: ['Draw module area (polygon)', 'Modulfeld zeichnen (Polygon)'],
  pl_align_hint: ['Click the roof edge the rows should follow. Enter takes the longest edge, Esc cancels.', 'Die Dachkante anklicken, der die Reihen folgen sollen. Enter nimmt die längste Kante, Esc bricht ab.'], pl_high: ['Module rows per table', 'Modulreihen pro Tisch'],
  pl_standoff: ['Height above surface', 'Höhe über Fläche'], pl_target: ['Limit to power (0 = off)', 'Auf Leistung begrenzen (0 = aus)'],
  pl_shade_angle: ['Limit sun angle (auto gap)', 'Grenz-Sonnenwinkel (Auto-Abstand)'], pl_auto: ['auto', 'auto'],
  pl_align: ['Align to roof edge…', 'An Dachkante ausrichten…'], pl_rot90: ['Rotate 90°', 'Um 90° drehen'],
  pl_edit_mods: ['Add / remove single modules', 'Einzelne Module entfernen / hinzufügen'],
  pl_edit_hint: ['Click modules to remove or restore them (dashed = removed). Drag a frame to remove many, Shift + frame restores. The frame runs along the module rows (Alt: map north). Esc ends.', 'Module anklicken zum Entfernen oder Wiederherstellen (gestrichelt = entfernt). Rahmen ziehen entfernt viele, Umschalt + Rahmen stellt wieder her. Der Rahmen läuft entlang der Modulreihen (Alt: Kartennord). Esc beendet.'],
  pl_split: ['Split', 'Teilen'], pl_split_hint: ['Draw a line across the array to split it.', 'Linie quer durch das Feld ziehen, um es zu teilen.'],
  pl_combine: ['Combine with…', 'Verbinden mit…'], pl_combine_none: ['No other array on this surface.', 'Kein anderes Feld auf dieser Fläche.'],
  pl_reset_pos: ['Best position', 'Beste Position'], pl_restore_all: ['Restore removed modules', 'Entfernte Module wiederherstellen'],
  pl_delete_f: ['Delete array', 'Feld löschen'], pl_dup: ['Duplicate', 'Duplizieren'],
  pl_save_mount: ['Save as mounting preset', 'Als Montage-Vorlage speichern'], pl_new_module: ['New / edit module…', 'Modul anlegen / bearbeiten…'],
  pl_new_mount: ['New / edit mounting system…', 'Montagesystem anlegen / bearbeiten…'],
  pl_count: ['{n} modules · {kwp} kWp', '{n} Module · {kwp} kWp'], pl_removed: ['{n} removed', '{n} entfernt'],
  pl_del_hint: ['Del removes the clicked module. Q / E rotate (Shift: 15°). Arrow keys or drag move the array.', 'Entf entfernt das angeklickte Modul. Q / E drehen (Umschalt: 15°). Pfeiltasten oder Ziehen verschieben das Feld.'],
  pl_surface: ['Surface', 'Fläche'], pl_mount_mismatch: ['This mounting system is not meant for this surface type.', 'Dieses Montagesystem ist für diesen Flächentyp nicht vorgesehen.'],
  pl_filled: ['{n} arrays created', '{n} Felder angelegt'],
  pl_draw_rect: ['Rectangle', 'Rechteck'], pl_draw_poly: ['Polygon', 'Polygon'], pl_stack: ['Add storey / structure on top', 'Aufbau / Geschoss obendrauf'],
  pl_build_hint: ['Draw a new building. Drawing inside an existing building stacks it on top.', 'Neues Gebäude zeichnen. Innerhalb eines bestehenden Gebäudes wird es obendrauf gesetzt.'],
  pl_base: ['Base height', 'Grundhöhe'], pl_height: ['Eave height above base', 'Traufhöhe über Grund'], pl_roof: ['Roof', 'Dach'],
  pl_pitch: ['Roof pitch', 'Dachneigung'], pl_dir: ['Main roof faces (azimuth)', 'Hauptdachfläche zeigt nach (Azimut)'], pl_parapet: ['Parapet', 'Attika'],
  pl_teeth: ['Number of sheds', 'Anzahl Sheds'], pl_texture: ['Roof texture', 'Dachtextur'], pl_color: ['Colour', 'Farbe'],
  tex_ortho: ['From orthophoto', 'Aus Orthofoto'], tex_color: ['Plain colour', 'Einfarbig'],
  roof_flat: ['Flat roof', 'Flachdach'], roof_mono: ['Mono-pitch (Pultdach)', 'Pultdach'], roof_gable: ['Gable (Satteldach)', 'Satteldach'],
  roof_hip: ['Hip (Walmdach)', 'Walmdach'], roof_tent: ['Pyramid (Zeltdach)', 'Zeltdach'], roof_shed: ['Saw-tooth (Sheddach)', 'Sheddach'],
  pl_del_b: ['Delete building', 'Gebäude löschen'], pl_b_none: ['No planned buildings.', 'Keine geplanten Gebäude.'],
  pl_b_faces: ['Its roof and wall faces can be filled with modules like any other surface.', 'Dach- und Wandflächen lassen sich wie jede andere Fläche mit Modulen belegen.'],
  pl_rotate_b: ['Rotate', 'Drehen'], pl_fill_roof: ['Fill roof with modules', 'Dach mit Modulen belegen'],
  ly_raster: ['Orthophoto', 'Orthofoto'], ly_basemap: ['Satellite image', 'Satellitenbild'], ly_model: ['3D model', '3D-Modell'],
  ly_surfaces: ['Surfaces', 'Flächen'], ly_buildings: ['Planned buildings', 'Geplante Gebäude'], ly_modules: ['Modules', 'Module'], ly_blueprints: ['Blueprints', 'Pläne'],
  bp_add: ['Import blueprint (PDF, PNG, JPG)…', 'Plan importieren (PDF, PNG, JPG)…'], bp_page: ['PDF page', 'PDF-Seite'],
  bp_align: ['Align with reference points', 'Mit Passpunkten ausrichten'],
  bp_align_hint: ['Pair {n}: click a point on the blueprint, then the same point on the orthophoto. Two or more pairs, then Enter. Esc cancels.', 'Paar {n}: Punkt auf dem Plan klicken, dann denselben Punkt im Orthofoto. Zwei oder mehr Paare, dann Enter. Esc bricht ab.'],
  bp_aligned: ['Blueprint aligned. Mean residual {r} m.', 'Plan ausgerichtet. Mittlere Abweichung {r} m.'],
  bp_x: ['Position east', 'Position Ost'], bp_y: ['Position north', 'Position Nord'], bp_rot: ['Rotation', 'Drehung'], bp_scale: ['Scale', 'Maßstab'],
  bp_scale_line: ['Scale: draw a line of known length', 'Maßstab: Linie mit bekannter Länge zeichnen'], bp_known: ['Real length of the line', 'Tatsächliche Länge der Linie'],
  bp_scale_hint: ['Click both ends of a dimension or a wall whose length you know (zoom in for precision). Then type the real length.', 'Beide Enden einer Bemaßung oder Wand mit bekannter Länge anklicken (für Genauigkeit hineinzoomen). Dann die echte Länge eingeben.'],
  bp_scaled: ['Blueprint scaled by {k}×.', 'Plan um Faktor {k} skaliert.'], bp_unit: ['Unit', 'Einheit'],
  bp_north: ['Orient: draw along the north arrow', 'Ausrichten: Linie entlang des Nordpfeils'],
  bp_north_hint: ['Click the tail of the plan\'s north arrow, then its tip. The blueprint is turned so the arrow points to true north.', 'Erst das Ende, dann die Spitze des Nordpfeils auf dem Plan anklicken. Der Plan wird so gedreht, dass der Pfeil nach geographisch Nord zeigt.'],
  bp_north_grid: ['Arrow shows grid north (UTM), not true north', 'Pfeil zeigt Gitternord (UTM), nicht geographisch Nord'],
  bp_turned: ['Blueprint turned by {d}°.', 'Plan um {d}° gedreht.'],
  bp_paper: ['Drawing scale 1 :', 'Zeichnungsmaßstab 1 :'], bp_paper_hint: ['For PDF plans: enter the scale printed on the plan (e.g. 100 for 1:100).', 'Für PDF-Pläne: den auf dem Plan angegebenen Maßstab eingeben (z. B. 100 für 1:100).'],
  bp_opacity: ['Opacity', 'Deckkraft'], bp_delete: ['Delete blueprint', 'Plan löschen'], bp_fine: ['Fine-tune: drag it, arrow keys move (Shift ×10), Q / E rotate.', 'Feinjustage: ziehen, Pfeiltasten verschieben (Umschalt ×10), Q / E drehen.'],
  lib_module: ['Module', 'Modul'], lib_mount: ['Mounting system', 'Montagesystem'], lib_template: ['Start from', 'Vorlage'],
  lib_maker: ['Manufacturer', 'Hersteller'], lib_pstc: ['Power (STC)', 'Leistung (STC)'], lib_w: ['Width (short side)', 'Breite (kurze Seite)'], lib_h: ['Height (long side)', 'Höhe (lange Seite)'],
  lib_gamma: ['Temperature coeff. Pmax', 'Temperaturkoeff. Pmax'], lib_bifi: ['Bifaciality', 'Bifazialität'], lib_eff: ['Efficiency', 'Wirkungsgrad'],
  lib_kg: ['Weight', 'Gewicht'], lib_type: ['Type', 'Typ'], lib_u0: ['Heat loss U0', 'Wärmeverlust U0'], lib_u1: ['Heat loss U1 (wind)', 'Wärmeverlust U1 (Wind)'],
  lib_saved: ['Saved to the library. It is available in all projects.', 'In der Bibliothek gespeichert. Steht in allen Projekten zur Verfügung.'],
  lib_delete: ['Delete from library', 'Aus Bibliothek löschen'],
  type_parallel: ['Parallel to the surface', 'Parallel zur Fläche'], type_south: ['Tilted, one direction', 'Aufgeständert, eine Richtung'], type_eastwest: ['Tilted, east/west pairs', 'Aufgeständert, Ost/West-Paare'],
  pl_next: ['Continue: simulation', 'Weiter: Simulation'],
  pl_for_new: ['For new arrays (fill / draw). To change an existing array, click it.', 'Für neue Felder (belegen / zeichnen). Ein vorhandenes Feld anklicken, um es zu ändern.'],
  pl_mount_other: ['Meant for other surfaces', 'Für andere Flächen gedacht'], pl_mount_rows: ['{n} rows per table', '{n} Reihen je Tisch'],
});

function switchTab(ctx, key) {
  if (!ctx.modelSection) {
    ctx.planTab = key;
    ctx.renderPanel();
    return;
  }
  if (key === 'mesh') return ctx.app.go(ctx.pid, 'model');
  ctx.setTool(ctx.selectTool());
  ctx.side.scrollTop = 0;
  ctx.planTab = key;
  // Keep the loaded scan, camera and zoom when switching between design tools.
  history.replaceState(null, '', '#/p/' + ctx.pid + '/model/' + key);
  if (key === 'layers') ctx.setMode('2d');
  ctx.select(null);
}

export function init(ctx) {
  ctx.planTab = ctx.modelSection || 'modules';
  if (ctx.modelSection) ctx.mode = ctx.hasModel && ctx.planTab === 'buildings' ? '3d' : '2d';
  ctx.overlays.length = 0;
  ctx.overlays.push((g, v) => {   // labels of arrays
    if (v.scale < 2.5) return;
    g.font = '11px sans-serif'; g.textAlign = 'center';
    for (const f of ctx.store.plan.formations) {
      const L = ctx.layoutOf(f); if (!L || !L.cells.length) continue;
      const c = centroid(L.cells.map(q => q.center));
      const [x, y] = v.w2s(c[0], c[1]);
      const txt = `${f.name} · ${L.cells.length} · ${fmt(L.cells.length * L.mod.pstc / 1000, 1)} kWp`;
      g.fillStyle = 'rgba(10,14,20,.75)'; const w = g.measureText(txt).width + 10; g.fillRect(x - w / 2, y - 9, w, 16);
      g.fillStyle = '#fff'; g.fillText(txt, x, y + 3);
    }
    g.textAlign = 'start';
  });
}
export function unmount(ctx) { ctx.overlays.length = 0; }

// ---------- formations ----------
// surface class whose default mounting system applies (a nearly flat "pitched roof" counts as flat roof and vice versa)
function mountClass(S) {
  if (S.cls === 'roof' && S.tilt < 7) return 'flat_roof';
  if (S.cls === 'flat_roof' && S.tilt >= 7) return 'roof';
  return S.cls;
}
function defaultMountFor(ctx, S) {
  return ctx.store.plan.defaults.mount[mountClass(S)] || 'gen-parallel';
}
// facing azimuth (grid deg) of tilted tables: east/west pairs run north-south, others face south unless the mount says otherwise
function facingFor(ctx, S, mount) {
  const want = mount.azimuth ?? (mount.type === 'eastwest' ? 90 : 180);
  return Math.round(edgeAzimuth(S, want - ctx.conv) * 10) / 10;
}
// row direction for tilted tables: perpendicular to the longest edge, the side closest to the wanted azimuth (grid deg)
function edgeAzimuth(S, want) { return azimuthFromEdge(longestEdgeAngle(S.outline.map(p => [p[0], p[1]])), want); }
// facing azimuth (grid deg) perpendicular or parallel to a top-view edge direction a (rad), closest to want
function azimuthFromEdge(a, want) {
  const cands = [0, 90, 180, 270].map(k => ((90 - a * R2D) + k + 720) % 360);
  return cands.reduce((b, c) => (Math.abs(((c - want + 540) % 360) - 180) < Math.abs(((b - want + 540) % 360) - 180) ? c : b));
}
// row angle (deg, in the surface plane) of a parallel array whose rows run along the top-view direction ang (rad)
function angleFromEdge(S, ang, at, ref = 0) {
  const p = at || [S.outline[0][0], S.outline[0][1]];
  const a = xy2st(S, p[0], p[1]), b = xy2st(S, p[0] + Math.cos(ang), p[1] + Math.sin(ang));
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) return ref;   // edge seen end-on (facade)
  return Math.round(nearestQuarter(Math.atan2(b[1] - a[1], b[0] - a[0]) * R2D, ref) * 10) / 10;
}
// turn an array so its rows follow a top-view edge direction
function alignToDir(ctx, S, x, ang, at) {
  const m = ctx.store.mount(x.mount);
  if (m.type === 'parallel') x.angle = angleFromEdge(S, ang, at, S.tilt < 7 ? (x.angle || 0) : 0);
  else x.azimuth = Math.round(azimuthFromEdge(ang, x.azimuth ?? ((m.azimuth ?? (m.type === 'eastwest' ? 90 : 180)) - ctx.conv)) * 10) / 10;
  delete x.anchor; delete x.shift;
  reopt(ctx, x);
}
// best grid offset unless the user positioned the array by hand
function reopt(ctx, x) {
  if (x.shift || x.anchor) return;
  const S = ctx.store.surface(x.surface); if (!S) return;
  x.gshift = optimizeOffset(S, Object.assign({}, x, { gshift: null }), ctx.store.mount(x.mount), ctx.store.module(x.module), { obstacles: ctx.store.obstaclesOf(S.id) });
}
export function newFormation(ctx, S, zone, edgeAng = null, at = null) {
  const P = ctx.store.plan;
  const mount = ctx.store.mount(defaultMountFor(ctx, S));
  const f = { id: uid('f'), name: 'F' + (P.formations.reduce((m, x) => Math.max(m, +(x.name || '').replace(/\D/g, '') || 0), 0) + 1), surface: S.id, module: P.defaults.module, mount: mount.id, removed: [], angle: 0 };
  if (zone) f.zones = [zone];
  if (mount.type === 'parallel') { if (S.tilt < 7) f.angle = Math.round(longestEdgeAngle(S.st) * R2D * 10) / 10; }
  else f.azimuth = facingFor(ctx, S, mount);
  if (edgeAng !== null) return alignToDir(ctx, S, f, edgeAng, at), f;   // rows follow the drawn frame
  reopt(ctx, f);
  return f;
}
function fillSurface(ctx, S) {
  const f = newFormation(ctx, S);
  ctx.store.commit(P => P.formations.push(f), 'fill');
  const L = ctx.layoutOf(f);
  if (!L || !L.cells.length) toast(t('pl_count', '', { n: 0, kwp: 0 }), 'err');
  ctx.select({ kind: 'formation', id: f.id });
}
function drawArea(ctx, mode = 'box') {
  ctx.setMode('2d');
  ctx.drawTool(mode, (pts, ang) => {
    const c = centroid(pts), S = surfaceAt(ctx, c);
    if (!S) { toast(t('sf_no_surface_here'), 'err'); return; }
    // polygon: rows follow the roof edge nearest to the first corner; frame: rows follow the frame
    let dir = ang;
    if (dir === undefined) { const ed = edgeNear(pts[0], [S.outline.map(p => [p[0], p[1]])]); dir = ed ? ed.ang : null; }
    const f = newFormation(ctx, S, pts.map(q => xy2st(S, q[0], q[1])), dir ?? null, c);
    ctx.store.commit(P => P.formations.push(f), 'module area');
    ctx.select({ kind: 'formation', id: f.id });
  }, { hint: t('pl_area_hint') + ' ' + t(mode === 'box' ? 'hint_box' : 'hint_poly') });
}
// click the roof edge the rows should follow (Enter: longest edge of the surface)
function edgeAlignTool(ctx, f) {
  ctx.setMode('2d');
  const S = ctx.store.surface(f.surface); if (!S) return;
  const own = [S.outline.map(p => [p[0], p[1]])], polys = ctx.edgePolys();
  let cur = null;
  const pick = (p) => edgeNear(p, own, 25 / ctx.v2.scale) || ctx.edgeAt(p, polys);
  const apply = (ang, at) => { ctx.setTool(ctx.selectTool()); updF(ctx, f, x => alignToDir(ctx, S, x, ang, at), 'align'); };
  ctx.setTool({
    name: 'align', hint: t('pl_align_hint'),
    down(p, e) { if (e.button !== 0) return; const ed = pick(p); if (ed) apply(ed.ang, p); },
    move(p) { cur = p; ctx.v2.request(); },
    key(e) { if (e.key === 'Enter') { apply(longestEdgeAngle(own[0]), null); return true; } return false; },
    draw(g, v) {
      const ed = cur && pick(cur);
      if (ed) { pathPoly(g, v, [ed.a, ed.b], false); g.strokeStyle = '#5ad1ff'; g.lineWidth = 4; g.stroke(); }
    },
  });
}
function fillAll(ctx) {
  const { store } = ctx;
  const used = new Set(store.plan.formations.map(f => f.surface));
  const add = [];
  for (const S of store.surfaces(ctx.conv)) {
    if (used.has(S.id) || S.cls === 'other' || S.cls === 'facade' || S.area < 10) continue;
    if (S.kind === 'wall' || S.kind === 'glazing') continue;
    // pitched roofs facing north are skipped (true azimuth between 290° and 70°)
    if (S.tilt >= 15 && (S.azimuth > 290 || S.azimuth < 70)) continue;
    const f = newFormation(ctx, S);
    const L = layout(S, f, store.mount(f.mount), store.module(f.module), { obstacles: store.obstaclesOf(S.id), convergence: ctx.conv });
    if (L.cells.length >= 4) add.push(f);
  }
  let k = store.plan.formations.length;
  add.forEach(f => { f.name = 'F' + (++k); });
  store.commit(P => P.formations.push(...add), 'fill all');
  toast(t('pl_filled', '', { n: add.length }), 'ok');
}
function updF(ctx, f, fn, label) { ctx.store.commit(P => { const x = P.formations.find(q => q.id === f.id); if (x) fn(x, P); }, label); }

function toggleTool(ctx, f) {
  let box = null;
  // the frame runs along the module rows: corners in grid coordinates of the array (Alt: map axes)
  const frameOf = (alt) => { if (alt) return null; const A = ctx.layoutOf(f, { all: true }); return A ? gridFrame(A.cells) : null; };
  const boxPoly = () => {
    if (!box.F) return [box.a, [box.b[0], box.a[1]], box.b, [box.a[0], box.b[1]]];
    const a = box.F.toG(box.a), b = box.F.toG(box.b);
    return [a, [b[0], a[1]], b, [a[0], b[1]]].map(box.F.fromG);
  };
  ctx.setTool({
    name: 'toggle', hint: t('pl_edit_hint'),
    down(p, e) { if (e.button === 0) box = { a: p, b: p, shift: e.shiftKey, F: frameOf(e.altKey) }; },
    move(p) { if (box) { box.b = p; ctx.v2.request(); } },
    up(p) {
      if (!box) return;
      const A = ctx.layoutOf(f, { all: true }); if (!A) { box = null; return; }
      const small = dist2(box.a, box.b) * ctx.v2.scale < 4;
      if (small) {
        const c = A.cells.find(q => pip(p[0], p[1], q.corners));
        if (c) updF(ctx, f, x => { const r = new Set(x.removed || []); r.has(c.key) ? r.delete(c.key) : r.add(c.key); x.removed = [...r]; }, 'toggle module');
      } else {
        const poly = boxPoly();
        const keys = A.cells.filter(c => pip(c.center[0], c.center[1], poly)).map(c => c.key);
        const restore = box.shift;
        updF(ctx, f, x => { const r = new Set(x.removed || []); keys.forEach(k => restore ? r.delete(k) : r.add(k)); x.removed = [...r]; }, 'toggle modules');
      }
      box = null; ctx.v2.request();
    },
    draw(g, v) { if (box) { pathPoly(g, v, boxPoly()); g.strokeStyle = box.shift ? '#43c47f' : '#ff6b6b'; g.setLineDash([4, 3]); g.lineWidth = 1.5; g.stroke(); g.setLineDash([]); } },
    pick3d(h) { if (h?.kind === 'module' && h.fid === f.id) updF(ctx, f, x => { x.removed = [...new Set([...(x.removed || []), h.key])]; }, 'remove module'); },
  });
}
function splitTool(ctx, f) {
  ctx.setMode('2d');
  ctx.drawTool('line', ([a, b]) => {
    const S = ctx.store.surface(f.surface), L = ctx.layoutOf(f); if (!S || !L) return;
    const A = xy2st(S, a[0], a[1]), B = xy2st(S, b[0], b[1]);
    const d = [B[0] - A[0], B[1] - A[1]], l = Math.hypot(...d) || 1, n = [-d[1] / l, d[0] / l], c = n[0] * A[0] + n[1] * A[1];
    const zones = f.zones?.length ? f.zones : [S.st];
    const z1 = zones.map(z => clipHalf(z, n, c)).filter(z => z.length >= 3 && Math.abs(polyArea(z)) > 0.05);
    const z2 = zones.map(z => clipHalf(z, [-n[0], -n[1]], -c)).filter(z => z.length >= 3 && Math.abs(polyArea(z)) > 0.05);
    if (!z1.length || !z2.length) { toast(t('pl_split_hint'), 'err'); return; }
    const nf = JSON.parse(JSON.stringify(f));
    nf.id = uid('f'); nf.name = f.name + 'b'; nf.zones = z2; nf.anchor = L.anchor; delete nf.shift;
    ctx.store.commit(P => { const x = P.formations.find(q => q.id === f.id); x.zones = z1; x.anchor = L.anchor; delete x.shift; P.formations.push(nf); }, 'split');
  }, { hint: t('pl_split_hint') });
}
async function combine(ctx, f) {
  const others = ctx.store.plan.formations.filter(o => o.id !== f.id && o.surface === f.surface);
  if (!others.length) { toast(t('pl_combine_none')); return; }
  const sel = el('select', {}, ...others.map(o => el('option', { value: o.id }, o.name)));
  const id = await modal(t('pl_combine'), sel, [{ label: t('cancel'), value: null }, { label: t('ok'), primary: true, action: () => sel.value }]);
  if (!id) return;
  const S = ctx.store.surface(f.surface), L = ctx.layoutOf(f);
  ctx.store.commit(P => {
    const x = P.formations.find(q => q.id === f.id), o = P.formations.find(q => q.id === id);
    const sameAnchor = JSON.stringify(o.anchor) === JSON.stringify(x.anchor) && x.anchor;
    x.zones = [...(x.zones?.length ? x.zones : [S.st]), ...(o.zones?.length ? o.zones : [S.st])];
    x.anchor = L.anchor; delete x.shift;
    x.removed = sameAnchor ? [...new Set([...(x.removed || []), ...(o.removed || [])])] : (x.removed || []);
    P.formations = P.formations.filter(q => q.id !== id);
  }, 'combine');
}
function rotateF(ctx, f, deg) {
  const m = ctx.store.mount(f.mount);
  updF(ctx, f, x => { if (m.type === 'parallel') x.angle = (((x.angle || 0) + deg) % 360 + 360) % 360; else x.azimuth = (((x.azimuth ?? 180) + deg) % 360 + 360) % 360; delete x.anchor; if (Math.abs(deg) >= 15) reopt(ctx, x); }, 'rotate');
}

function moduleOptions(ctx) {
  const groups = {};
  for (const m of ctx.store.modules()) (groups[m.maker] = groups[m.maker] || []).push(m);
  return Object.entries(groups).flatMap(([k, ms]) => ms.map(m => ({ value: m.id, label: `${k}: ${m.name} (${m.pstc} W)` })));
}
// mounting systems grouped by type (parallel, one direction, east/west); systems not meant for the surface come last
const MOUNT_TYPES = ['eastwest', 'south', 'parallel'];
const mountFits = (m, cls) => !cls || !m.faces || m.faces.includes(cls) || (cls === 'roof' && m.faces.includes('flat_roof'));
function mountOptions(ctx, cls) {
  const all = ctx.store.mounts(), byName = (a, b) => (a.maker + a.name).localeCompare(b.maker + b.name);
  const fits = all.filter(m => mountFits(m, cls)), rest = all.filter(m => !fits.includes(m)).sort(byName);
  const types = cls === 'roof' || cls === 'facade' ? ['parallel', 'south', 'eastwest'] : MOUNT_TYPES;
  return [
    ...types.flatMap(ty => fits.filter(m => (MOUNT_TYPES.includes(m.type) ? m.type : 'parallel') === ty).sort(byName)
      .map(m => ({ value: m.id, label: `${m.maker}: ${m.name}`, group: t('type_' + ty) }))),
    ...rest.map(m => ({ value: m.id, label: `⚠ ${m.maker}: ${m.name}`, group: t('pl_mount_other') })),
  ];
}
// one-line summary of a mounting system under its selector
function mountSummary(m) {
  const bits = [t('type_' + m.type), m.type !== 'parallel' ? `${fmt(m.tilt, 0)}°` : null, t(m.orient === 'landscape' ? 'landscape' : 'portrait'),
    (m.modulesHigh || 1) > 1 ? t('pl_mount_rows', '', { n: m.modulesHigh }) : null];
  return el('div.dim', { style: { fontSize: '11px', marginTop: '-2px' } }, bits.filter(Boolean).join(' · '));
}

function formationCard(ctx, f) {
  const { store } = ctx;
  const S = store.surface(f.surface), L = ctx.layoutOf(f);
  if (!S || !L) return el('div.card.col', {}, el('b', {}, f.name), el('span.warn', {}, t('surface_missing')), el('button.btn.small.danger', { onclick: () => { store.commit(P => { P.formations = P.formations.filter(x => x.id !== f.id); }); ctx.select(null); } }, t('pl_delete_f')));
  const mount = L.mount, mod = L.mod, Pm = L.params;
  const o = Object.assign({}, { name: f.name, module: f.module, mount: f.mount }, Pm, f);
  o.azTrue = Math.round(((f.azimuth ?? 180) + ctx.conv) * 10) / 10;
  o.autoGap = Pm.rowGap === 'auto';
  o.rowGapN = o.autoGap ? null : Pm.rowGap;
  o.targetKwp = f.targetKwp || 0;
  const set = (k, conv) => (v) => updF(ctx, f, x => { x[k] = conv ? conv(v) : v; if (['angle', 'azimuth', 'orient'].includes(k)) delete x.anchor; if (k !== 'name' && k !== 'targetKwp') reopt(ctx, x); }, k);
  const tilted = mount.type !== 'parallel';
  const removed = (f.removed || []).length;
  const fields = [
    field(t('name'), o, 'name', { text: true, onchange: set('name') }),
    field(t('pl_module'), o, 'module', { wide: true, options: moduleOptions(ctx), onchange: set('module') }),
    field(t('pl_mount'), o, 'mount', { wide: true, options: mountOptions(ctx, mountClass(S)), onchange: (v) => updF(ctx, f, x => {
      x.mount = v; for (const k of ['tilt', 'rowGap', 'colGap', 'edgeGap', 'orient', 'modulesHigh', 'standoff', 'ridgeGap']) delete x[k];
      const m2 = store.mount(v);
      // new facing when the kind of table changes (east/west pairs <-> one direction) or the system has its own facing (vertical east/west)
      if (m2.type !== 'parallel' && (x.azimuth === undefined || m2.type !== mount.type || m2.azimuth !== undefined)) x.azimuth = facingFor(ctx, S, m2);
      delete x.anchor; reopt(ctx, x); }, 'mount') }),
    mountSummary(mount),
    !mountFits(mount, mountClass(S)) ? el('div.warn', { style: { fontSize: '11px' } }, '⚠ ' + t('pl_mount_mismatch')) : null,
    field(t('pl_orient'), o, 'orient', { options: [{ value: 'portrait', label: t('portrait') }, { value: 'landscape', label: t('landscape') }], onchange: set('orient') }),
    tilted ? field(t('pl_tilt'), o, 'tilt', { unit: '°', step: 1, min: 0, max: 60, onchange: set('tilt', Number) }) : null,
    tilted ? field(t('pl_az'), o, 'azTrue', { unit: '°', step: 1, title: 'N=0°, E=90°, S=180°, W=270°', onchange: (v) => updF(ctx, f, x => { x.azimuth = ((+v - ctx.conv) % 360 + 360) % 360; delete x.anchor; reopt(ctx, x); }, 'azimuth') })
      : field(t('pl_angle'), o, 'angle', { unit: '°', step: 1, onchange: set('angle', Number) }),
    tilted ? field(t('pl_high'), o, 'modulesHigh', { step: 1, min: 1, max: 6, onchange: set('modulesHigh', v => Math.max(1, Math.round(+v || 1))) }) : null,
    tilted ? el('label.field', {}, el('span', {}, t('pl_rowgap') + ' [m]'), el('div.row', {},
      el('input', { type: 'number', step: 0.05, value: o.autoGap ? '' : o.rowGapN, disabled: o.autoGap, style: { width: '64px' }, onchange: (e) => set('rowGap', Number)(e.target.value) }),
      el('label.row', { style: { gap: '3px', fontSize: '11px' } }, el('input', { type: 'checkbox', checked: o.autoGap, onchange: (e) => set('rowGap')(e.target.checked ? 'auto' : 1.0) }), t('pl_auto')))) :
      field(t('pl_rowgap'), o, 'rowGap', { unit: 'm', step: 0.01, onchange: set('rowGap', Number) }),
    tilted && o.autoGap ? field(t('pl_shade_angle'), o, 'shadeAngle', { unit: '°', step: 1, onchange: set('shadeAngle', Number) }) : null,
    field(t('pl_colgap'), o, 'colGap', { unit: 'm', step: 0.01, onchange: set('colGap', Number) }),
    field(t('pl_edgegap'), o, 'edgeGap', { unit: 'm', step: 0.05, onchange: set('edgeGap', Number) }),
    field(t('pl_obgap'), o, 'obstacleGap', { unit: 'm', step: 0.05, onchange: set('obstacleGap', Number) }),
    field(t('pl_standoff'), o, 'standoff', { unit: 'm', step: 0.05, onchange: set('standoff', Number) }),
    el('div.dim', { style: { fontSize: '11px', marginTop: '4px' }, title: t('pl_gaps_hint') }, t('pl_gaps') + ' ⓘ'),
    field(t('pl_wide'), o, 'modulesWide', { step: 1, min: 0, onchange: set('modulesWide', v => Math.max(0, Math.round(+v || 0))) }),
    o.modulesWide > 0 ? field(t('pl_tablegap'), Object.assign(o, { tableGap: o.tableGap ?? (tilted ? 0.5 : 0.3) }), 'tableGap', { unit: 'm', step: 0.05, min: 0, onchange: set('tableGap', Number) }) : null,
    field(t('pl_tall'), Object.assign(o, { rowsPerBlock: o.rowsPerBlock || 0 }), 'rowsPerBlock', { step: 1, min: 0, onchange: set('rowsPerBlock', v => Math.max(0, Math.round(+v || 0))) }),
    o.rowsPerBlock > 0 ? field(t('pl_blockgap'), Object.assign(o, { blockGap: o.blockGap ?? (tilted ? Math.round(((L.rowGap || 0) + 1) * 100) / 100 : 0.3) }), 'blockGap', { unit: 'm', step: 0.05, min: 0, onchange: set('blockGap', Number) }) : null,
    field(t('pl_target'), o, 'targetKwp', { unit: 'kWp', step: 0.1, onchange: set('targetKwp', Number) }),
  ];
  return el('div.card.col', {},
    el('div.row', {}, el('b.grow', {}, f.name), el('span.dim', {}, (S.name || '') + ` · ${fmt(S.tilt, 0)}°/${fmt(S.azimuth, 0)}°`)),
    el('div.kpi', {},
      el('div', {}, el('b', {}, String(L.cells.length)), el('span', {}, t('ly_modules') + (removed ? ' · ' + t('pl_removed', '', { n: removed }) : ''))),
      el('div', {}, el('b', {}, fmt(L.cells.length * mod.pstc / 1000, 2)), el('span', {}, 'kWp'))),
    ...fields,
    el('div.row.wrap', { style: { gap: '4px' } },
      el('button.btn.small' + (ctx.tool?.name === 'toggle' ? '.on' : ''), { onclick: () => ctx.tool?.name === 'toggle' ? ctx.setTool(ctx.selectTool()) : toggleTool(ctx, f) }, '✎ ' + t('pl_edit_mods')),
      el('button.btn.small' + (ctx.tool?.name === 'align' ? '.on' : ''), { onclick: () => edgeAlignTool(ctx, f), title: t('pl_align_hint') }, '⊥ ' + t('pl_align')),
      el('button.btn.small', { onclick: () => rotateF(ctx, f, 90) }, '⟳ ' + t('pl_rot90')),
      el('button.btn.small', { onclick: () => splitTool(ctx, f) }, '✂ ' + t('pl_split')),
      el('button.btn.small', { onclick: () => combine(ctx, f) }, '⊕ ' + t('pl_combine')),
      el('button.btn.small', { onclick: () => updF(ctx, f, x => { delete x.shift; delete x.anchor; reopt(ctx, x); }, 'reset') }, '⌖ ' + t('pl_reset_pos')),
      removed ? el('button.btn.small', { onclick: () => updF(ctx, f, x => { x.removed = []; }, 'restore') }, '↺ ' + t('pl_restore_all')) : null,
      el('button.btn.small', { onclick: () => { const n = JSON.parse(JSON.stringify(f)); n.id = uid('f'); n.name = f.name + "'"; store.commit(P => P.formations.push(n), 'duplicate'); ctx.select({ kind: 'formation', id: n.id }); } }, '⧉ ' + t('pl_dup')),
      el('button.btn.small', { onclick: () => saveMountPreset(ctx, f, L) }, '★ ' + t('pl_save_mount')),
      el('button.btn.small.danger', { onclick: () => { store.commit(P => { P.formations = P.formations.filter(x => x.id !== f.id); }, 'delete array'); ctx.select(null); } }, '🗑 ' + t('pl_delete_f'))),
    el('div.dim', { style: { fontSize: '11px' } }, t('pl_del_hint')));
}

// Module and mounting system used for new arrays: one mounting selector per kind of surface in the project
// (the selected surface or array first), so the choice is visible before anything is filled.
function newArrayDefaults(ctx, sel) {
  const { store } = ctx, P = store.plan;
  const selS = ctx.sel?.kind === 'surface' ? sel : ctx.sel?.kind === 'formation' && sel ? store.surface(sel.surface) : null;
  const order = ['roof', 'flat_roof', 'field', 'paved', 'facade'];
  // walls of planned buildings are facades too, but only list facades when there is a real facade surface
  const present = new Set(store.surfaces(ctx.conv).filter(S => S.cls !== 'other' && S.kind !== 'glazing' && S.kind !== 'wall').map(mountClass));
  let classes = order.filter(c => present.has(c));
  if (selS) classes = [mountClass(selS), ...classes.filter(c => c !== mountClass(selS))];
  if (!classes.length) classes = ['roof', 'flat_roof'];
  const def = { module: P.defaults.module };
  const box = el('div.card.col', { style: { gap: '6px' } },
    el('div.dim', { style: { fontSize: '11px' } }, t('pl_for_new')),
    field(t('pl_module'), def, 'module', { wide: true, options: moduleOptions(ctx), onchange: v => store.commit(Q => { Q.defaults.module = v; }, 'default module') }));
  for (const c of classes) {
    const o = { mount: P.defaults.mount[c] || 'gen-parallel' };
    box.append(field(t('pl_mount') + ' · ' + t('cls_' + c), o, 'mount', { wide: true, options: mountOptions(ctx, c),
      onchange: v => store.commit(Q => { Q.defaults.mount = Object.assign({}, Q.defaults.mount, { [c]: v }); }, 'default mounting system') }),
      mountSummary(store.mount(o.mount)));
  }
  box.append(el('div.row.wrap', { style: { gap: '4px' } },
    el('button.btn.small', { onclick: () => editModule(ctx, store.module(P.defaults.module)).then(m => m && store.commit(Q => { Q.defaults.module = m.id; }, 'module')) }, '＋ ' + t('pl_new_module')),
    el('button.btn.small', { onclick: () => editMount(ctx, sel && ctx.sel.kind === 'formation' ? store.mount(sel.mount) : store.mount(P.defaults.mount[classes[0]])) }, '＋ ' + t('pl_new_mount'))));
  return box;
}

// ---------- library (custom modules and mounting systems) ----------
async function saveLib(ctx, kind, item, remove = false) {
  const lib = Object.assign({ modules: [], mounts: [], inverters: [] }, ctx.store.globalLib);
  lib[kind] = (lib[kind] || []).filter(x => x.id !== item.id);
  if (!remove) lib[kind].push(item);
  ctx.store.globalLib = await put('/api/library', lib);
  // keep a copy in the project so it still opens on another computer
  ctx.store.commit(P => { P.library[kind] = (P.library[kind] || []).filter(x => x.id !== item.id); if (!remove) P.library[kind].push(item); }, 'library');
  toast(t('lib_saved'), 'ok');
}
async function saveMountPreset(ctx, f, L) {
  const name = await prompt(t('pl_save_mount'), t('name'), L.mount.name + ' (' + f.name + ')');
  if (!name) return;
  const P = L.params;
  const m = { id: uid('mnt'), maker: ctx.app.settings?.company?.name || 'Custom', name, type: L.mount.type, faces: L.mount.faces, tilt: P.tilt, standoff: P.standoff, colGap: P.colGap, rowGap: P.rowGap, ridgeGap: P.ridgeGap, orient: P.orient, modulesHigh: P.modulesHigh, edgeGap: P.edgeGap, modulesWide: P.modulesWide || 0, tableGap: P.tableGap, rowsPerBlock: P.rowsPerBlock || 0, blockGap: P.blockGap, u0: L.mount.u0, u1: L.mount.u1, custom: true };
  await saveLib(ctx, 'mounts', m);
  updF(ctx, f, x => { x.mount = m.id; }, 'mount');
}
export async function editModule(ctx, base) {
  const src = base ? Object.assign({}, base) : Object.assign({}, MODULE_TEMPLATES[0]);
  const isCustom = !!src.custom;
  if (!isCustom) { src.id = uid('mod'); src.custom = true; src.name = src.name + ' (copy)'; }
  const tmpl = el('select', {}, el('option', { value: '' }, '-'), ...[...MODULE_TEMPLATES, ...ctx.store.modules()].map(m => el('option', { value: m.id }, `${m.maker}: ${m.name}`)));
  const body = el('div.col');
  const draw = () => {
    body.innerHTML = '';
    body.append(el('label.field', {}, el('span', {}, t('lib_template')), tmpl),
      field(t('lib_maker'), src, 'maker', { text: true }), field(t('name'), src, 'name', { text: true }),
      field(t('lib_pstc'), src, 'pstc', { unit: 'W' }), field(t('lib_w'), src, 'w', { unit: 'mm' }), field(t('lib_h'), src, 'h', { unit: 'mm' }),
      field(t('lib_gamma'), src, 'gamma', { unit: '%/K', step: 0.01 }), field('Vmp', src, 'vmp', { unit: 'V' }), field('Imp', src, 'imp', { unit: 'A' }), field('Voc', src, 'voc', { unit: 'V' }),
      field(t('lib_bifi'), src, 'bifi', { step: 0.05 }), field(t('lib_eff'), src, 'eff', { unit: '%' }), field(t('lib_kg'), src, 'kg', { unit: 'kg' }));
  };
  tmpl.onchange = () => { const m = [...MODULE_TEMPLATES, ...ctx.store.modules()].find(x => x.id === tmpl.value); if (m) { Object.assign(src, m, { id: src.id, custom: true, name: m.name + ' (copy)' }); draw(); } };
  draw();
  const btns = [{ label: t('cancel'), value: null }];
  if (isCustom) btns.push({ label: t('lib_delete'), danger: true, value: 'delete' });
  btns.push({ label: t('save'), primary: true, value: 'save' });
  const r = await modal(t('pl_new_module'), body, btns, { width: '480px' });
  if (r === 'save') { await saveLib(ctx, 'modules', src); return src; }
  if (r === 'delete') await saveLib(ctx, 'modules', src, true);
  return null;
}
export async function editMount(ctx, base) {
  const src = Object.assign({}, base || ctx.store.mounts()[0]);
  const isCustom = !!src.custom;
  if (!isCustom) { src.id = uid('mnt'); src.custom = true; src.name = src.name + ' (copy)'; }
  src.autoGap = src.rowGap === 'auto';
  const body = el('div.col');
  const draw = () => {
    body.innerHTML = '';
    body.append(field(t('lib_maker'), src, 'maker', { text: true }), field(t('name'), src, 'name', { text: true }),
      field(t('lib_type'), src, 'type', { options: ['parallel', 'south', 'eastwest'].map(v => ({ value: v, label: t('type_' + v) })), onchange: draw }),
      src.type !== 'parallel' ? field(t('pl_tilt'), src, 'tilt', { unit: '°' }) : null,
      field(t('pl_standoff'), src, 'standoff', { unit: 'm', step: 0.01 }), field(t('pl_colgap'), src, 'colGap', { unit: 'm', step: 0.01 }),
      field(t('pl_rowgap') + ' auto', src, 'autoGap', { check: true, onchange: draw }),
      src.autoGap ? null : field(t('pl_rowgap'), src, 'rowGap', { unit: 'm', step: 0.01 }),
      src.type === 'eastwest' ? field('Ridge gap', src, 'ridgeGap', { unit: 'm', step: 0.01 }) : null,
      field(t('pl_orient'), src, 'orient', { options: [{ value: 'portrait', label: t('portrait') }, { value: 'landscape', label: t('landscape') }] }),
      src.type !== 'parallel' ? field(t('pl_high'), src, 'modulesHigh', { step: 1 }) : null,
      field(t('pl_edgegap'), src, 'edgeGap', { unit: 'm', step: 0.05 }),
      field(t('pl_wide'), src, 'modulesWide', { step: 1 }), field(t('pl_tablegap'), src, 'tableGap', { unit: 'm', step: 0.05 }),
      field(t('pl_tall'), src, 'rowsPerBlock', { step: 1 }), field(t('pl_blockgap'), src, 'blockGap', { unit: 'm', step: 0.05 }),
      field(t('lib_u0'), src, 'u0', { unit: 'W/m²K' }), field(t('lib_u1'), src, 'u1', { unit: 'W/m²K·s/m' }));
  };
  draw();
  const btns = [{ label: t('cancel'), value: null }];
  if (isCustom) btns.push({ label: t('lib_delete'), danger: true, value: 'delete' });
  btns.push({ label: t('save'), primary: true, value: 'save' });
  const r = await modal(t('pl_new_mount'), body, btns, { width: '480px' });
  if (r === 'save') {
    if (src.autoGap) src.rowGap = 'auto';
    delete src.autoGap;
    src.faces = src.type === 'parallel' ? ['roof', 'flat_roof', 'facade'] : ['flat_roof', 'field', 'paved', 'roof'];
    await saveLib(ctx, 'mounts', src); return src;
  }
  if (r === 'delete') await saveLib(ctx, 'mounts', src, true);
  return null;
}

// ---------- buildings ----------
function drawBuilding(ctx, mode, parentId) {
  const create = async (fp, pickedBase = null) => {
    if (Math.abs(polyArea(fp)) < 1e-8) return toast(t('pl_invalid_fp'), 'err');
    const { store } = ctx;
    const c = centroid(fp);
    let parent = parentId ? store.plan.buildings.find(b => b.id === parentId) : null;
    if (!parent) parent = store.plan.buildings.filter(b => pip(c[0], c[1], b.footprint)).sort((a, b) => topOf(b) - topOf(a))[0] || null;
    let base = pickedBase;
    if (parent) base = Math.max(topOf(parent), ...fp.map(q => roofHeightAt(parent, q)));
    else if (base === null) {
      try { const r = await post(`/api/projects/${ctx.pid}/heights`, { points: fp }); const v = (r.dtm || []).filter(x => x != null).sort((a, b) => a - b); if (v.length) base = v[v.length >> 1]; } catch (e) { /* no DTM */ }
    }
    if (base === null && ctx.hasModel) toast(t('pl_unset'), '', 8000);
    const b = Object.assign(defaultBuilding(fp, base ?? 0), { id: uid('b'), name: 'G' + (store.plan.buildings.length + 1), parent: parent?.id || null });
    if (ctx.hasModel || !ctx.v2.rasters.length) b.texture = 'color';
    if (parent) { b.height = 2.5; b.roof.type = 'flat'; }
    store.commit(P => P.buildings.push(b), 'building');
    ctx.select({ kind: 'building', id: b.id });
  };
  if (mode === 'scan') {
    drawOnScan(ctx, create);
    return;
  }
  ctx.setMode('2d');
  ctx.drawTool(mode, create, { hint: t('pl_build_hint') + ' ' + t(mode === 'rect' ? 'hint_rect' : 'hint_poly') });
}

export function drawOnScan(ctx, create) {
  const points = [];
  const refresh = () => ctx.v3.overlay(points.length ? [{ pts: points, closed: points.length >= 3, markers: true }] : []);
  function finish() {
    const footprint = points.map(([x, y]) => [x, y]);
    if (footprint.length < 3 || Math.abs(polyArea(footprint)) < 1e-8) return toast(t('pl_invalid_fp'), 'err');
    ctx.setTool(ctx.selectTool());
    create(footprint, Math.round(points[0][2] * 1000) / 1000);
  }
  ctx.setTool({
    name: 'draw-scan', hint: t('pl_scan_hint'), finish,
    pickModel(point) {
      if (!point) return toast(t('pl_miss'));
      if (points.length >= 3 && dist2(points[0], point) < 0.01) return finish();
      if (points.length && dist2(points[points.length - 1], point) < 0.01) return;
      points.push(point);
      refresh();
    },
    key(e) {
      if (e.key === 'Enter') { finish(); return true; }
      if (e.key === 'Backspace') { points.pop(); if (ctx.v3) refresh(); return true; }
      return false;
    },
    cancel() { ctx.v3?.overlay([]); },
  });
  ctx.setMode('3d');
}
function buildingCard(ctx, b) {
  const { store } = ctx;
  const o = { name: b.name, base: b.base, height: b.height, type: b.roof.type, pitch: b.roof.pitch, dirTrue: Math.round(((b.roof.dir + ctx.conv) % 360) * 10) / 10, parapet: b.roof.parapet, teeth: b.roof.teeth, texture: b.texture, color: '#' + b.color.map(x => x.toString(16).padStart(2, '0')).join('') };
  const upd = (fn, label) => store.commit(P => { const x = P.buildings.find(q => q.id === b.id); if (x) fn(x, P); }, label);
  // moving the base of a building moves the ones stacked on it
  const setBase = (v) => upd((x, P) => { const d = +v - x.base; x.base = +v; const lift = (id) => P.buildings.filter(c => c.parent === id).forEach(c => { c.base += d; lift(c.id); }); lift(x.id); }, 'base');
  const setHeight = (v) => upd((x, P) => { const old = topOf(x); x.height = Math.max(0.5, +v); const d = topOf(x) - old; const lift = (id) => P.buildings.filter(c => c.parent === id).forEach(c => { c.base += d; lift(c.id); }); lift(x.id); }, 'height');
  const texOpts = [];
  if (ctx.v2.rasters.length) texOpts.push({ value: 'ortho', label: t('tex_ortho') });
  for (const bp of store.plan.blueprints) texOpts.push({ value: 'blueprint:' + bp.id, label: '📐 ' + (bp.name || bp.id) });
  texOpts.push({ value: 'color', label: t('tex_color') });
  const rt = b.roof.type;
  const colorIn = el('input', { type: 'color', value: o.color, onchange: (e) => { const h = e.target.value; upd(x => { x.color = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)); }, 'color'); } });
  return el('div.card.col', {},
    el('b', {}, b.name),
    field(t('name'), o, 'name', { text: true, onchange: v => upd(x => { x.name = v; }, 'name') }),
    field(t('pl_base'), o, 'base', { unit: 'm', step: 0.001, onchange: setBase }),
    ctx.hasModel && !b.parent ? el('button.btn.small', { onclick: () => {
      ctx.setTool({
        name: 'pick-base', hint: t('pl_pick_hint'),
        pickModel(point) {
          if (!point) return toast(t('pl_miss'));
          ctx.setTool(ctx.selectTool());
          if (store.plan.buildings.some(x => x.id === b.id)) setBase(Math.round(point[2] * 1000) / 1000);
        },
      });
      ctx.setMode('3d');
    } }, t('pl_pick_base')) : null,
    field(t('pl_height'), o, 'height', { unit: 'm', step: 0.1, onchange: setHeight }),
    field(t('pl_roof'), o, 'type', { options: ROOF_TYPES.map(r => ({ value: r, label: t('roof_' + r) })), onchange: v => upd(x => { x.roof.type = v; if (v === 'shed' && x.roof.pitch > 35) x.roof.pitch = 25; }, 'roof') }),
    rt !== 'flat' ? field(t('pl_pitch'), o, 'pitch', { unit: '°', step: 1, min: 0, max: 75, onchange: v => upd(x => { x.roof.pitch = Math.min(75, Math.max(0, +v)); }, 'pitch') }) : null,
    ['mono', 'gable', 'shed'].includes(rt) ? field(t('pl_dir'), o, 'dirTrue', { unit: '°', step: 1, title: 'N=0°, E=90°, S=180°, W=270°', onchange: v => upd(x => { x.roof.dir = ((+v - ctx.conv) % 360 + 360) % 360; }, 'dir') }) : null,
    ['mono', 'gable', 'shed'].includes(rt) ? el('div.row', {}, el('button.btn.small', { onclick: () => upd(x => { x.roof.dir = (x.roof.dir + 90) % 360; }, 'dir') }, '⟳ 90°'), el('button.btn.small', { onclick: () => upd(x => { x.roof.dir = (x.roof.dir + 180) % 360; }, 'dir') }, '⇅ 180°')) : null,
    rt === 'flat' ? field(t('pl_parapet'), o, 'parapet', { unit: 'm', step: 0.1, onchange: v => upd(x => { x.roof.parapet = Math.max(0, +v); }, 'parapet') }) : null,
    rt === 'shed' ? field(t('pl_teeth'), o, 'teeth', { step: 1, min: 1, onchange: v => upd(x => { x.roof.teeth = Math.max(1, Math.round(+v)); }, 'teeth') }) : null,
    field(t('pl_texture'), o, 'texture', { options: texOpts, onchange: v => upd(x => { x.texture = v; }, 'texture') }),
    el('label.field', {}, el('span', {}, t('pl_color')), colorIn),
    el('div.dim', { style: { fontSize: '11px' } }, t('pl_b_faces')),
    el('div.row.wrap', { style: { gap: '4px' } },
      el('button.btn.small.primary', { onclick: () => fillBuilding(ctx, b) }, '▦ ' + t('pl_fill_roof')),
      el('button.btn.small', { onclick: () => drawBuilding(ctx, 'rect', b.id) }, '⬒ ' + t('pl_stack')),
      el('button.btn.small', { onclick: () => rotateBuilding(ctx, b, 90) }, '⟳ 90°'),
      el('button.btn.small.danger', { onclick: () => deleteBuilding(ctx, b) }, '🗑 ' + t('pl_del_b'))));
}
function fillBuilding(ctx, b) {
  const faces = ctx.store.surfaces(ctx.conv).filter(S => S.building === b.id && S.kind === 'roof' && !(S.tilt >= 15 && (S.azimuth > 290 || S.azimuth < 70)));
  const used = new Set(ctx.store.plan.formations.map(f => f.surface));
  const add = faces.filter(S => !used.has(S.id)).map(S => newFormation(ctx, S));
  let k = ctx.store.plan.formations.length;
  add.forEach(f => { f.name = 'F' + (++k); });
  ctx.store.commit(P => P.formations.push(...add), 'fill roof');
  toast(t('pl_filled', '', { n: add.length }), 'ok');
}
function rotateBuilding(ctx, b, deg) {
  const c = centroid(b.footprint), a = deg * D2R, co = Math.cos(a), s = Math.sin(a);
  const rot = q => [c[0] + (q[0] - c[0]) * co - (q[1] - c[1]) * s, c[1] + (q[0] - c[0]) * s + (q[1] - c[1]) * co];
  ctx.store.commit(P => {
    const ids = new Set([b.id]); let grew = true;
    while (grew) { grew = false; for (const x of P.buildings) if (x.parent && ids.has(x.parent) && !ids.has(x.id)) { ids.add(x.id); grew = true; } }
    for (const x of P.buildings) if (ids.has(x.id)) { x.footprint = x.footprint.map(rot); x.roof.dir = ((x.roof.dir - deg) % 360 + 360) % 360; }
  }, 'rotate building');
}
function deleteBuilding(ctx, b) {
  ctx.store.commit(P => {
    const ids = new Set([b.id]); let grew = true;
    while (grew) { grew = false; for (const x of P.buildings) if (x.parent && ids.has(x.parent) && !ids.has(x.id)) { ids.add(x.id); grew = true; } }
    P.buildings = P.buildings.filter(x => !ids.has(x.id));
    const gone = (sid) => typeof sid === 'string' && sid.startsWith('b:') && ids.has(sid.split(':')[1]);
    P.formations = P.formations.filter(f => !gone(f.surface));
    P.obstacles = P.obstacles.filter(o => !gone(o.surface));
  }, 'delete building');
  ctx.select(null);
}

// ---------- blueprints ----------
async function addBlueprint(ctx) {
  await ctx.setMode('2d');  // the hidden 2D canvas has zero width in 3D
  const inp = el('input', { type: 'file', accept: '.pdf,.png,.jpg,.jpeg,.tif,.tiff,.webp' });
  const page = { p: 1 };
  const r = await modal(t('bp_add'), el('div.col', {}, inp, field(t('bp_page'), page, 'p', { step: 1, min: 1 })), [{ label: t('cancel'), value: null }, { label: t('ok'), primary: true, value: true }]);
  if (!r || !inp.files[0]) return;
  const fd = new FormData(); fd.append('file', inp.files[0]); fd.append('page', String(Math.max(0, (page.p | 0) - 1)));
  try {
    const res = await api(`/api/projects/${ctx.pid}/blueprints`, { method: 'POST', body: fd });
    const v = ctx.v2, wv = v.w / v.scale * 0.6;
    const scale = wv / res.width;
    const tf = { tx: v.cx - res.width * scale / 2, ty: v.cy + res.height * scale / 2, rot: 0, scale };
    ctx.store.commit(P => P.blueprints.push({ id: res.id, name: res.name, w: res.width, h: res.height, dpi: res.dpi || null, tf, opacity: 0.6, visible: true }), 'blueprint');
    ctx.select({ kind: 'blueprint', id: res.id });
  } catch (e) { errToast(e); }
}
// pixel <-> world for a blueprint transform
const bpW = (tf, px, py) => { const c = Math.cos(tf.rot * D2R), s = Math.sin(tf.rot * D2R); return [tf.tx + tf.scale * (px * c + py * s), tf.ty + tf.scale * (px * s - py * c)]; };
const bpP = (tf, x, y) => { const c = Math.cos(tf.rot * D2R), s = Math.sin(tf.rot * D2R), dx = (x - tf.tx) / tf.scale, dy = (y - tf.ty) / tf.scale; return [dx * c + dy * s, dx * s - dy * c]; };
// similarity fit (Helmert) of blueprint pixels to world points
export function fitBlueprint(pairs) {
  const P = pairs.map(q => [q.px[0], -q.px[1]]), W = pairs.map(q => q.w), n = pairs.length;
  const pm = [P.reduce((s, p) => s + p[0], 0) / n, P.reduce((s, p) => s + p[1], 0) / n], wm = [W.reduce((s, p) => s + p[0], 0) / n, W.reduce((s, p) => s + p[1], 0) / n];
  let a = 0, b = 0, d = 0;
  for (let i = 0; i < n; i++) { const p = [P[i][0] - pm[0], P[i][1] - pm[1]], w = [W[i][0] - wm[0], W[i][1] - wm[1]]; a += p[0] * w[0] + p[1] * w[1]; b += p[0] * w[1] - p[1] * w[0]; d += p[0] * p[0] + p[1] * p[1]; }
  const sc = Math.hypot(a, b) / d, th = Math.atan2(b, a), c = Math.cos(th), s = Math.sin(th);
  const tx = wm[0] - sc * (c * pm[0] - s * pm[1]), ty = wm[1] - sc * (s * pm[0] + c * pm[1]);
  const tf = { tx, ty, rot: th * R2D, scale: sc };
  const res = pairs.reduce((m, q) => m + dist2(bpW(tf, q.px[0], q.px[1]), q.w), 0) / n;
  return { tf, residual: res };
}
function alignTool(ctx, bp, model = false) {
  ctx.setMode('2d');
  const pairs = []; let pending = null;
  const hint = () => t(model ? (pending ? 'bp_target' : 'bp_source') : 'bp_align_hint', '', { n: pairs.length + 1 });
  function refresh() {
    ctx.hint(hint() + (!pending && pairs.length >= 2 ? ' ✓ Enter' : ''));
    if (model) ctx.setMode(pending ? '3d' : '2d');
    ctx.v2.request();
  }
  const apply = () => {
    if (pending || pairs.length < 2) return;
    const { tf, residual } = fitBlueprint(pairs);
    if (!Number.isFinite(residual) || !(tf.scale > 0)) return toast(t('bp_invalid'), 'err');
    if (!ctx.store.plan.blueprints.some(x => x.id === bp.id)) return ctx.setTool(ctx.selectTool());
    ctx.store.commit(P => { const b = P.blueprints.find(x => x.id === bp.id); b.tf = tf; }, 'align blueprint');
    toast(t('bp_aligned', '', { r: fmt(residual, 2) }), 'ok');
    ctx.setTool(ctx.selectTool());
  };
  ctx.setTool({
    name: 'align', hint: hint(),
    pickModel: model ? point => {
      if (!pending) return ctx.setMode('2d');
      if (!point) return toast(t('pl_miss'));
      pairs.push({ ...pending, w: point.slice(0, 2) });
      pending = null;
      refresh();
    } : null,
    down(p, e) {
      if (e.button !== 0) return;
      const cur = ctx.store.plan.blueprints.find(x => x.id === bp.id);
      if (!cur) return ctx.setTool(ctx.selectTool());
      if (model && pending) return ctx.setMode('3d');
      if (!pending) pending = { px: bpP(cur.tf, p[0], p[1]), w0: p };
      else { pairs.push({ px: pending.px, w: p, w0: pending.w0 }); pending = null; }
      refresh();
    },
    key(e) { if (e.key === 'Enter') { apply(); return true; } if (e.key === 'Backspace') { if (pending) pending = null; else pairs.pop(); refresh(); return true; } return false; },
    draw(g, v) {
      const dot = (q, col, label) => { const [x, y] = v.w2s(q[0], q[1]); g.fillStyle = col; g.beginPath(); g.arc(x, y, 5, 0, 7); g.fill(); g.strokeStyle = '#000'; g.stroke(); g.fillStyle = '#fff'; g.font = 'bold 12px sans-serif'; g.fillText(label, x + 7, y - 7); };
      pairs.forEach((q, i) => { pathPoly(g, v, [q.w0, q.w], false); g.strokeStyle = '#ffd04a'; g.setLineDash([4, 3]); g.stroke(); g.setLineDash([]); dot(q.w0, '#ff6b6b', 'P' + (i + 1)); dot(q.w, '#43c47f', 'P' + (i + 1)); });
      if (pending) dot(pending.w0, '#ff6b6b', 'P' + (pairs.length + 1));
    },
  });
}
function scaleLineTool(ctx, bp) {
  ctx.setMode('2d');
  ctx.drawTool('line', async ([a, b]) => {
    const d = dist2(a, b);
    if (d < 1e-6) return;
    const o = { len: Math.round(d * 100) / 100, unit: 'm' };
    const ok = await modal(t('bp_scale_line'), el('div.col', {},
      field(t('bp_known'), o, 'len', { step: 0.01 }),
      field(t('bp_unit'), o, 'unit', { options: [{ value: 'm', label: 'm' }, { value: 'cm', label: 'cm' }, { value: 'mm', label: 'mm' }] })),
      [{ label: t('cancel') }, { label: t('apply'), primary: true, value: true }], { enter: true });
    const real = +o.len * { m: 1, cm: 0.01, mm: 0.001 }[o.unit];
    if (!ok || !(real > 0)) return;
    const k = real / d, c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    ctx.store.commit(P => { const x = P.blueprints.find(q => q.id === bp.id); x.tf.tx = c[0] + (x.tf.tx - c[0]) * k; x.tf.ty = c[1] + (x.tf.ty - c[1]) * k; x.tf.scale *= k; }, 'blueprint scale');
    toast(t('bp_scaled', '', { k: fmt(k, 3) }), 'ok');
  }, { hint: t('bp_scale_hint') });
}
// north arrow: the drawn line (tail -> tip) is turned to point to true north (or grid north)
function northTool(ctx, bp, grid) {
  ctx.setMode('2d');
  ctx.drawTool('line', ([a, b]) => {
    if (dist2(a, b) < 1e-6) return;
    const az = Math.atan2(b[0] - a[0], b[1] - a[1]) * R2D;              // grid azimuth of the line
    const target = grid ? 0 : -(ctx.conv || 0);                           // true north in grid azimuth
    let dlt = az - target; dlt = ((dlt + 540) % 360) - 180;               // counter-clockwise turn
    const c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    ctx.store.commit(P => { rotAbout(P.blueprints.find(q => q.id === bp.id), dlt, c); }, 'blueprint north');
    toast(t('bp_turned', '', { d: fmt(dlt, 1) }), 'ok');
  }, { hint: t('bp_north_hint') });
}
function rotAbout(x, deg, c) {
  const r = deg * D2R, cs = Math.cos(r), sn = Math.sin(r), dx = x.tf.tx - c[0], dy = x.tf.ty - c[1];
  x.tf.tx = c[0] + dx * cs - dy * sn; x.tf.ty = c[1] + dx * sn + dy * cs; x.tf.rot += deg;
}
function blueprintCard(ctx, bp) {
  const o = { tx: Math.round(bp.tf.tx * 100) / 100, ty: Math.round(bp.tf.ty * 100) / 100, rot: Math.round(bp.tf.rot * 100) / 100, scale: Math.round(bp.tf.scale * 1e5) / 100, grid: false,
    paper: bp.dpi ? Math.round(bp.tf.scale / (0.0254 / bp.dpi)) : null };
  const upd = (fn, label, live) => ctx.store.commit(P => { const x = P.blueprints.find(q => q.id === bp.id); if (x) fn(x); }, label, live ? { live: true, what: 'live' } : {});
  return el('div.card.col', {},
    el('b', {}, '📐 ' + (bp.name || bp.id)),
    el('button.btn.primary.small', { onclick: () => alignTool(ctx, bp) }, '⌖ ' + t('bp_align')),
    ctx.hasModel ? el('button.btn.small', { onclick: () => alignTool(ctx, bp, true) }, t('bp_model')) : null,
    el('button.btn.small.primary', { onclick: () => {
      switchTab(ctx, 'buildings');
      if (!ctx.modelSection) ctx.select(null);
      drawBuilding(ctx, 'poly');
    } }, t('bp_trace')),
    el('button.btn.small', { onclick: () => northTool(ctx, bp, !!o.grid) }, '🧭 ' + t('bp_north')),
    field(t('bp_north_grid'), o, 'grid', { check: true }),
    el('button.btn.small', { onclick: () => scaleLineTool(ctx, bp) }, '↔ ' + t('bp_scale_line')),
    bp.dpi ? field(t('bp_paper'), o, 'paper', { step: 1, title: t('bp_paper_hint'), onchange: v => { if (+v > 0) upd(x => { scaleBp(x, (+v * 0.0254 / x.dpi) / x.tf.scale); }, 'bp paper scale'); } }) : null,
    field(t('bp_x'), o, 'tx', { unit: 'm', step: 0.05, onchange: v => upd(x => { x.tf.tx = +v; }, 'bp') }),
    field(t('bp_y'), o, 'ty', { unit: 'm', step: 0.05, onchange: v => upd(x => { x.tf.ty = +v; }, 'bp') }),
    field(t('bp_rot'), o, 'rot', { unit: '°', step: 0.1, onchange: v => upd(x => { rotBp(x, +v - x.tf.rot); }, 'bp') }),
    field(t('bp_scale'), o, 'scale', { unit: 'mm/px', step: 0.1, onchange: v => upd(x => { scaleBp(x, (+v / 1000) / x.tf.scale); }, 'bp') }),
    el('label.field', {}, el('span', {}, t('bp_opacity')), el('input', { type: 'range', min: 0, max: 1, step: 0.05, value: bp.opacity ?? 0.6, oninput: e => upd(x => { x.opacity = +e.target.value; }, 'opacity', true), onchange: () => upd(() => {}, 'opacity') })),
    el('div.dim', { style: { fontSize: '11px' } }, t('bp_fine')),
    el('button.btn.small.danger', { onclick: () => { ctx.store.commit(P => { P.blueprints = P.blueprints.filter(x => x.id !== bp.id); for (const b of P.buildings) if (b.texture === 'blueprint:' + bp.id) b.texture = 'ortho'; }, 'delete blueprint'); ctx.select(null); } }, '🗑 ' + t('bp_delete')));
}
// rotate / scale a blueprint about its centre so it does not jump away
function centreOf(x) { return bpW(x.tf, x.w / 2, x.h / 2); }
function rotBp(x, deg) { const c = centreOf(x); x.tf.rot += deg; const c2 = centreOf(x); x.tf.tx += c[0] - c2[0]; x.tf.ty += c[1] - c2[1]; }
function scaleBp(x, k) { const c = centreOf(x); x.tf.scale *= k; const c2 = centreOf(x); x.tf.tx += c[0] - c2[0]; x.tf.ty += c[1] - c2[1]; }

function layerRow(ctx, key, label) {
  const L = ctx.store.plan.layers, l = L[key] || { visible: true, opacity: 1 };
  const set = (fn, live) => ctx.store.commit(P => { P.layers[key] = Object.assign({ visible: true, opacity: 1 }, P.layers[key]); fn(P.layers[key]); }, 'layer', live ? { live: true, what: 'live' } : {});
  return el('div.row', {},
    el('input', { type: 'checkbox', checked: l.visible !== false, onchange: e => set(x => { x.visible = e.target.checked; }) }),
    el('span.grow', {}, label),
    el('input', { type: 'range', min: 0, max: 1, step: 0.05, value: l.opacity ?? 1, style: { width: '90px' }, oninput: e => set(x => { x.opacity = +e.target.value; }, true), onchange: () => set(() => {}) }));
}

// ---------- panel ----------
export function render(ctx, side) {
  const { store } = ctx, P = store.plan;
  const tab = ctx.planTab;
  if (ctx.modelSection) {
    side.append(modelTabs(tab, key => switchTab(ctx, key)));
  } else {
    const st = ctx.stats();
    side.append(el('div.tabs', {}, ...[['modules', 'pl_modules'], ['buildings', 'pl_buildings'], ['layers', 'pl_layers']].map(([k, l]) =>
      el('button', { class: tab === k ? 'on' : '', onclick: () => switchTab(ctx, k) }, t(l)))));
    side.append(el('div.kpi', {},
      el('div', {}, el('b', {}, fmt(st.kwp, 2) + ' kWp'), el('span', {}, t('pl_total'))),
      el('div', {}, el('b', {}, fmt(st.n, 0)), el('span', {}, t('ly_modules')))));
  }
  const sel = ctx.selected();

  if (tab === 'modules') {
    side.append(newArrayDefaults(ctx, sel));
    const surfSel = ctx.sel?.kind === 'surface' ? sel : null;
    side.append(el('div.col', {},
      el('button.btn' + (surfSel ? '.primary' : ''), { disabled: !surfSel, onclick: () => fillSurface(ctx, surfSel), title: t('pl_fill_hint') }, '▦ ' + t('pl_fill_sel') + (surfSel ? ` (${surfSel.name})` : '')),
      el('div.row.wrap', { style: { gap: '4px' } },
        el('button.btn.grow', { onclick: () => drawArea(ctx, 'box'), title: t('hint_box') }, '⬚ ' + t('pl_fill_box')),
        el('button.btn.grow', { onclick: () => drawArea(ctx, 'poly'), title: t('hint_poly') }, '⬠ ' + t('pl_fill_poly'))),
      el('button.btn', { onclick: () => fillAll(ctx) }, '⚡ ' + t('pl_fill_all')),
      el('div.dim', { style: { fontSize: '11px' } }, t('pl_fill_hint'))));
    if (ctx.sel?.kind === 'formation' && sel) side.append(formationCard(ctx, sel));
    if (ctx.sel?.kind === 'obstacle' && sel) side.append(obstacleCard(ctx, sel));
    if (ctx.sel?.kind === 'surface' && sel) side.append(el('div.card', {}, el('span.swatch', { style: { background: SURFACE_COLORS[sel.cls], display: 'inline-block', marginRight: '6px' } }), `${sel.name} · ${fmt(sel.area, 0)} m² · ${fmt(sel.tilt, 0)}° · ${fmt(sel.azimuth, 0)}°`));
    side.append(el('h3', {}, t('pl_formations')));
    const list = el('div.list');
    for (const f of P.formations) {
      const L = ctx.layoutOf(f);
      list.append(el('div.item' + (ctx.sel?.id === f.id ? '.sel' : ''), { onclick: () => ctx.select({ kind: 'formation', id: f.id }) },
        el('b', {}, f.name), el('span.grow.dim', { style: { fontSize: '11px' } }, L ? (L.S.name || '') + ' · ' + store.module(f.module).pstc + ' W' : t('surface_missing')),
        el('span.mono', { style: { fontSize: '11px' } }, L ? `${L.cells.length} · ${fmt(L.cells.length * L.mod.pstc / 1000, 1)} kWp` : '-')));
    }
    if (!P.formations.length) list.append(el('div.dim', {}, t('pl_none')));
    side.append(list);
    side.append(el('h3', {}, t('sf_obstacles')), el('div.row.wrap', {},
      el('button.btn.small', { onclick: () => obstacleTool(ctx, 'rect') }, '■ ' + t('sf_ob_rect')),
      el('button.btn.small', { onclick: () => obstacleTool(ctx, 'poly') }, '⬟ ' + t('sf_ob_poly')),
      el('button.btn.small', { onclick: () => obstacleTool(ctx, 'circle') }, '● ' + t('sf_ob_circle'))));
  } else if (tab === 'buildings') {
    side.append(el('div.dim', { style: { fontSize: '12px' } }, t('pl_build_hint')),
      el('div.row', {}, el('button.btn', { onclick: () => drawBuilding(ctx, 'rect') }, '⬒ ' + t('pl_draw_rect')), el('button.btn', { onclick: () => drawBuilding(ctx, 'poly') }, '⬠ ' + t('pl_draw_poly'))));
    if (ctx.hasModel) side.append(el('button.btn.primary', { onclick: () => drawBuilding(ctx, 'scan') }, t('pl_draw_scan')));
    if (ctx.sel?.kind === 'building' && sel) side.append(buildingCard(ctx, sel));
    const list = el('div.list');
    const depth = (b) => b.parent ? 1 + depth(P.buildings.find(x => x.id === b.parent) || {}) : 0;
    for (const b of P.buildings) list.append(el('div.item' + (ctx.sel?.id === b.id ? '.sel' : ''), { onclick: () => ctx.select({ kind: 'building', id: b.id }), style: { paddingLeft: (7 + depth(b) * 14) + 'px' } },
      el('b.grow', {}, b.name), el('span.dim', { style: { fontSize: '11px' } }, `${t('roof_' + b.roof.type)} · ${fmt(b.base + b.height, 1)} m`)));
    if (!P.buildings.length) list.append(el('div.dim', {}, t('pl_b_none')));
    side.append(el('h3', {}, t('pl_buildings')), list);
    if (ctx.hasModel && P.buildings.length) side.append(el('button.btn.primary', { onclick: () => {
      ctx.app.combineProject = ctx.pid;
      ctx.app.go(ctx.pid, 'out');
    } }, t('pl_combined') + ' →'));
  } else {
    side.append(el('h3', {}, t('pl_layers')));
    if (ctx.project.rasters?.ortho) side.append(layerRow(ctx, 'ortho', t('ly_raster')));
    if (ctx.project.rasters?.basemap) side.append(layerRow(ctx, 'basemap', t('ly_basemap')));
    if (ctx.hasModel) side.append(layerRow(ctx, 'model', t('ly_model') + ' (3D)'));
    side.append(layerRow(ctx, 'surfaces', t('ly_surfaces')), layerRow(ctx, 'buildings', t('ly_buildings')), layerRow(ctx, 'modules', t('ly_modules')));
    side.append(el('h3', {}, t('ly_blueprints')), el('button.btn', { onclick: () => addBlueprint(ctx) }, '📐 ' + t('bp_add')));
    if (ctx.sel?.kind === 'blueprint' && sel) side.append(blueprintCard(ctx, sel));
    const list = el('div.list');
    for (const bp of P.blueprints) list.append(el('div.item' + (ctx.sel?.id === bp.id ? '.sel' : ''), { onclick: () => ctx.select({ kind: 'blueprint', id: bp.id }) },
      el('input', { type: 'checkbox', checked: bp.visible !== false, onclick: e => e.stopPropagation(), onchange: e => store.commit(Q => { Q.blueprints.find(x => x.id === bp.id).visible = e.target.checked; }, 'bp visible') }),
      el('span.grow', {}, bp.name || bp.id)));
    side.append(list);
  }
  if (!ctx.modelSection) side.append(el('div.sp'), el('button.btn.primary', { onclick: () => ctx.app.go(ctx.pid, 'sim') }, t('pl_next') + ' →'));
}

export function onKey(ctx, e) {
  const sel = ctx.selected(); if (!sel) return;
  const k = e.key.toLowerCase();
  if (k === 'q' || k === 'e') {
    const d = (k === 'q' ? 1 : -1) * (e.shiftKey ? 15 : 1);
    if (ctx.sel.kind === 'formation') rotateF(ctx, sel, d);
    if (ctx.sel.kind === 'blueprint') ctx.store.commit(P => { rotBp(P.blueprints.find(x => x.id === sel.id), d * (e.altKey ? 0.1 : 1)); }, 'rotate blueprint');
    if (ctx.sel.kind === 'building') rotateBuilding(ctx, sel, d);
  }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (ctx.sel.kind === 'formation') {
      if (ctx.sel.key && !e.shiftKey) { const key = ctx.sel.key; updF(ctx, sel, x => { x.removed = [...new Set([...(x.removed || []), key])]; }, 'remove module'); ctx.sel.key = null; }
      else { ctx.store.commit(P => { P.formations = P.formations.filter(x => x.id !== sel.id); }, 'delete array'); ctx.select(null); }
    } else if (ctx.sel.kind === 'building') deleteBuilding(ctx, sel);
    else if (ctx.sel.kind === 'obstacle') { ctx.store.commit(P => { P.obstacles = P.obstacles.filter(x => x.id !== sel.id); }, 'delete obstacle'); ctx.select(null); }
  }
}
export function tools(ctx) {
  if (ctx.tool?.name === 'draw-scan') return [ctx.toolButton(t('pl_finish_scan'), 'Enter', 'draw-scan', ctx.tool.finish)];
  if (ctx.modelSection) return [];
  return [
    ctx.toolButton('⬚', t('pl_fill_box'), 'draw-box', () => drawArea(ctx, 'box')),
    ctx.toolButton('▦', t('pl_fill_poly'), 'draw-poly', () => drawArea(ctx, 'poly')),
    ctx.toolButton('⬒', t('pl_buildings') + ': ' + t('pl_draw_rect'), 'draw-rect', () => { switchTab(ctx, 'buildings'); drawBuilding(ctx, 'rect'); }),
    ctx.sel?.kind === 'formation' ? ctx.toolButton('✎', t('pl_edit_mods'), 'toggle', () => ctx.tool?.name === 'toggle' ? ctx.setTool(ctx.selectTool()) : toggleTool(ctx, ctx.selected())) : null,
  ].filter(Boolean);
}
