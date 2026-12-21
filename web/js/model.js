// Step 2: textured 3D model viewer with post-processing tools. Every operation creates a new model version
// on the server; undo/redo (Ctrl+Z / Ctrl+Y) moves between versions, so a bad smoothing pass is one key away.
import { modelTabs } from './model_tabs.js';
import { t, addStrings } from './i18n.js';
import { el, $, modal, toast, errToast, fmt, confirmDlg, field } from './ui.js';
import { get, post, waitJob } from './api.js';
import { Viewer3D, THREE, toV, fromV, compass } from './viewer3d.js';

addStrings({
  m_versions: ['Model versions', 'Modellversionen'], m_tools: ['Tools', 'Werkzeuge'], m_view: ['View', 'Ansicht'],
  m_select: ['Selection', 'Auswahl'], sel_lasso: ['Lasso', 'Lasso'], sel_top: ['Top-view polygon', 'Polygon von oben'],
  sel_clear: ['Clear selection', 'Auswahl aufheben'], sel_count: ['{n} faces selected', '{n} Dreiecke ausgewählt'],
  zmin: ['Only above height', 'Nur über Höhe'], zmax: ['Only below height', 'Nur unter Höhe'],
  op_delete: ['Delete selection', 'Auswahl löschen'], op_keep: ['Keep only selection', 'Nur Auswahl behalten'],
  op_smooth: ['Smooth', 'Glätten'], op_smooth_sel: ['Smooth selection', 'Auswahl glätten'], op_flatten: ['Flatten selection to plane', 'Auswahl auf Ebene glätten'],
  op_remove_small: ['Remove floating parts', 'Lose Teile entfernen'], op_fill_holes: ['Fill small holes', 'Kleine Löcher füllen'],
  op_crop: ['Crop to project area', 'Auf Projektfläche zuschneiden'], op_decimate: ['Simplify mesh', 'Netz vereinfachen'],
  op_transform: ['Move / rotate model', 'Modell verschieben / drehen'], op_import: ['Photogrammetry', 'Photogrammetrie'],
  iterations: ['Iterations', 'Durchgänge'], strength: ['Strength', 'Stärke'], min_area: ['Minimum area', 'Mindestfläche'],
  max_edges: ['Max. hole edges', 'Max. Lochkanten'], target_faces: ['Target triangles', 'Ziel-Dreiecke'], texture_size: ['Texture size', 'Texturgröße'],
  crop_buffer: ['Margin', 'Rand'], tolerance: ['Tolerance', 'Toleranz'],
  dx: ['East shift', 'Verschiebung Ost'], dy: ['North shift', 'Verschiebung Nord'], dz: ['Height shift', 'Höhenverschiebung'], rot: ['Rotation', 'Drehung'],
  wire: ['Wireframe', 'Drahtgitter'], shaded: ['Shaded (no texture)', 'Schattiert (ohne Textur)'], top_view: ['Top view', 'Draufsicht'],
  clip: ['Cut above height', 'Schnitt über Höhe'], measure: ['Measure', 'Messen'], measure_hint: ['Click points on the model. Esc ends, Backspace removes the last point.', 'Punkte auf dem Modell anklicken. Esc beendet, Rücktaste entfernt den letzten Punkt.'],
  dist: ['Distance', 'Abstand'], dz_short: ['Height diff.', 'Höhendiff.'], length: ['Length', 'Länge'], area3d: ['Area', 'Fläche'],
  lasso_hint: ['Draw around the region with the left mouse button. Shift adds to the selection.', 'Mit der linken Maustaste um den Bereich zeichnen. Umschalt ergänzt die Auswahl.'],
  poly_hint: ['Click corners in the view, Enter or double-click closes.', 'Ecken in der Ansicht klicken, Enter oder Doppelklick schließt.'],
  no_model_yet: ['No model yet. Start the photogrammetry in step 1, or plan on a satellite image.', 'Noch kein Modell. Photogrammetrie in Schritt 1 starten oder auf einem Satellitenbild planen.'],
  faces: ['triangles', 'Dreiecke'], vertices: ['vertices', 'Punkte'], loading_model: ['Loading model…', 'Modell wird geladen…'],
  'job.model': ['Model operation', 'Modellbearbeitung'], need_selection: ['Select a region first.', 'Zuerst einen Bereich auswählen.'],
  to_surfaces: ['Continue: detect surfaces', 'Weiter: Flächen erkennen'], sun: ['Sun', 'Sonne'],
  op_note: ['Each operation creates a new version. Ctrl+Z goes back.', 'Jede Bearbeitung erzeugt eine neue Version. Strg+Z geht zurück.'],
});

export async function mount(root, app, stepId, section) {
  // read the section from the address too, so the tabs work even if an older main.js is still loaded
  section = section || (location.hash.match(/^#\/p\/[\w-]+\/model\/(\w+)/) || [])[1];
  if (section === 'layers' || section === 'buildings') {
    const planner = await import('./planner.js');
    return planner.mount(root, app, 'plan', section);
  }
  const pid = app.project.id;
  const side = el('div.side'), stage = el('div.stage');
  root.append(el('div.view.split2', {}, side, stage));
  side.append(modelTabs('mesh', key => app.go(pid, 'model/' + key)));
  let info = await get(`/api/projects/${pid}/model`);
  if (!info.versions.length) {
    stage.append(el('div.empty', { style: { marginTop: '20vh' } }, t('no_model_yet')));
    return {};
  }
  const v = new Viewer3D(stage, { logDepth: true });
  compass(v, stage, app.project.frame?.convergence || 0);
  v.renderer.localClippingEnabled = true;
  const clipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e6);
  let model = null, selMesh = null, selection = null, mode = null, wire = false, shaded = false;
  const hint = el('div.hint', { hidden: true }); stage.append(hint);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  Object.assign(svg.style, { position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 3 });
  stage.append(svg);
  const loadingEl = el('div.hint', {}, t('loading_model'));
  stage.append(loadingEl);

  async function loadModel(fit) {
    loadingEl.hidden = false;
    try {
      const obj = await v.loadGLB(`/api/projects/${pid}/model/current.glb?v=${info.current}-${info.versions[info.current].n}`, (f) => loadingEl.textContent = `${t('loading_model')} ${Math.round(f * 100)}%`);
      if (model) { v.world.remove(model); model.traverse(o => { o.geometry?.disposeBoundsTree?.(); o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); }); }
      model = obj; v.world.add(model);
      applyLook();
      if (fit) v.fitTo(new THREE.Box3().setFromObject(model));
      clearSel();
    } catch (e) { errToast(e); }
    loadingEl.hidden = true; v.requestRender();
  }
  function applyLook() {
    model?.traverse(o => {
      if (!o.isMesh) return;
      const m = o.material;
      if (!m.userData.map) m.userData.map = m.map;
      m.map = shaded ? null : m.userData.map;
      m.color.set(shaded ? 0xb8b2a6 : 0xffffff);
      m.wireframe = wire; m.clippingPlanes = [clipPlane]; m.needsUpdate = true;
    });
    v.requestRender();
  }

  // ---------- selection ----------
  function meshes() { const a = []; model?.traverse(o => o.isMesh && a.push(o)); return a; }
  function computeSel(test) {
    // test(local xyz centroid, ndc) -> bool; builds a red overlay of the selected triangles
    const pos = []; let n = 0;
    const vp = new THREE.Matrix4().multiplyMatrices(v.camera.projectionMatrix, v.camera.matrixWorldInverse);
    const tmp = new THREE.Vector3();
    for (const m of meshes()) {
      const g = m.geometry, P = g.attributes.position.array, I = g.index ? g.index.array : null;
      const nt = I ? I.length / 3 : P.length / 9;
      for (let k = 0; k < nt; k++) {
        const a = I ? I[3 * k] : 3 * k, b = I ? I[3 * k + 1] : 3 * k + 1, c = I ? I[3 * k + 2] : 3 * k + 2;
        const cx = (P[3 * a] + P[3 * b] + P[3 * c]) / 3, cy = (P[3 * a + 1] + P[3 * b + 1] + P[3 * c + 1]) / 3, cz = (P[3 * a + 2] + P[3 * b + 2] + P[3 * c + 2]) / 3;
        tmp.set(cx, cy, cz).applyMatrix4(vp);
        if (test([cx, -cz, cy], tmp)) { n++; for (const q of [a, b, c]) pos.push(P[3 * q], P[3 * q + 1], P[3 * q + 2]); }
      }
    }
    if (selMesh) { v.scene.remove(selMesh); selMesh.geometry.dispose(); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    selMesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xff3b3b, transparent: true, opacity: 0.45, depthTest: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 }));
    v.scene.add(selMesh); v.requestRender();
    selInfo.textContent = n ? t('sel_count', null, { n: fmt(n) }) : '';
    return n;
  }
  function pip(x, y, poly) { let ins = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-12) + xi)) ins = !ins; } return ins; }
  function zOk(p) { return (zr.zmin == null || p[2] >= zr.zmin) && (zr.zmax == null || p[2] <= zr.zmax); }
  function clearSel() { selection = null; if (selMesh) { v.scene.remove(selMesh); selMesh = null; } selInfo.textContent = ''; svg.innerHTML = ''; v.requestRender(); }
  const zr = { zmin: null, zmax: null };

  // lasso drawing
  let lassoPts = null;
  const dom = v.renderer.domElement;
  dom.addEventListener('pointerdown', (ev) => {
    if (mode === 'lasso' && ev.button === 0) { lassoPts = [[ev.offsetX, ev.offsetY]]; v.controls.enabled = false; dom.setPointerCapture(ev.pointerId); }
    else if (mode === 'poly' && ev.button === 0) {
      const h = v.pick(ev, meshes()); if (!h) return;
      const p = fromV(h.point); polyPts.push(p); drawPolyOverlay();
    } else if (mode === 'measure' && ev.button === 0) {
      const h = v.pick(ev, meshes()); if (!h) return;
      measurePts.push(fromV(h.point)); drawMeasure();
    }
  });
  dom.addEventListener('pointermove', (ev) => {
    if (lassoPts) { lassoPts.push([ev.offsetX, ev.offsetY]); svg.innerHTML = `<polyline points="${lassoPts.map(p => p.join(',')).join(' ')}" fill="rgba(255,80,80,.12)" stroke="#ff5050" stroke-width="1.5"/>`; }
    if (model && (ev.buttons === 0)) { const h = v.pick(ev, meshes()); if (h) { const p = fromV(h.point); app.status(`x ${fmt(p[0], 2)}  y ${fmt(p[1], 2)}  z ${fmt(p[2], 2)} m`); } }
  });
  dom.addEventListener('dblclick', () => { if (mode === 'poly') finishPoly(); });
  dom.addEventListener('pointerup', (ev) => {
    if (!lassoPts) return;
    v.controls.enabled = true;
    const r = dom.getBoundingClientRect();
    const ndcPoly = lassoPts.map(([x, y]) => [x / r.width * 2 - 1, -(y / r.height) * 2 + 1]);
    lassoPts = null; svg.innerHTML = '';
    if (ndcPoly.length < 3) return;
    const vp = new THREE.Matrix4().multiplyMatrices(v.camera.projectionMatrix, v.camera.matrixWorldInverse);
    const add = ev.shiftKey && selection;
    const prev = selection;
    selection = { type: 'lasso', pts: ndcPoly, matrix: Array.from(vp.elements), zmin: zr.zmin, zmax: zr.zmax };
    if (add) { /* combined selections: apply sequentially on the server */ selection = { type: 'multi', items: [...(prev.type === 'multi' ? prev.items : [prev]), selection] }; }
    const tests = (selection.type === 'multi' ? selection.items : [selection]);
    computeSel((p, ndc) => zOk(p) && tests.some(s => s.type === 'lasso' ? (ndc.z < 1 && pip(ndc.x, ndc.y, s.pts)) : pip(p[0], p[1], s.pts)));
  });
  let polyPts = [];
  function drawPolyOverlay() {
    const g = new THREE.BufferGeometry().setFromPoints(polyPts.concat(polyPts.length > 2 ? [polyPts[0]] : []).map(p => toV(p[0], p[1], p[2] + 0.3)));
    v.scene.remove(v.scene.getObjectByName('polyline')); const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xff5050, depthTest: false })); l.name = 'polyline'; l.renderOrder = 9; v.scene.add(l); v.requestRender();
  }
  function finishPoly() {
    if (polyPts.length >= 3) {
      const pts = polyPts.map(p => [p[0], p[1]]);
      selection = { type: 'polygon', pts, zmin: zr.zmin, zmax: zr.zmax };
      computeSel((p) => zOk(p) && pip(p[0], p[1], pts));
    }
    polyPts = []; v.scene.remove(v.scene.getObjectByName('polyline')); setMode(null);
  }
  // measuring
  let measurePts = [];
  const measureBox = el('div.legend', { hidden: true });
  stage.append(measureBox);
  function drawMeasure() {
    v.scene.remove(v.scene.getObjectByName('measure'));
    const grp = new THREE.Group(); grp.name = 'measure';
    const pts = measurePts.map(p => toV(...p));
    grp.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x4fe0ff, depthTest: false })));
    pts.forEach(p => { const s = new THREE.Mesh(new THREE.SphereGeometry(0.15), new THREE.MeshBasicMaterial({ color: 0x4fe0ff, depthTest: false })); s.position.copy(p); s.renderOrder = 10; grp.add(s); });
    grp.renderOrder = 10; v.scene.add(grp); v.requestRender();
    let len = 0; for (let i = 1; i < measurePts.length; i++) len += Math.hypot(...measurePts[i].map((x, k) => x - measurePts[i - 1][k]));
    const a = measurePts.at(-2), b = measurePts.at(-1);
    let area = null;
    if (measurePts.length >= 3) { let s = 0; measurePts.forEach((p, i) => { const n = measurePts[(i + 1) % measurePts.length]; s += p[0] * n[1] - n[0] * p[1]; }); area = Math.abs(s) / 2; }
    measureBox.hidden = measurePts.length < 2;
    if (a && b) measureBox.innerHTML = `${t('dist')}: <b>${fmt(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), 2)} m</b><br>${t('dz_short')}: ${fmt(b[2] - a[2], 2)} m<br>${t('length')}: ${fmt(len, 2)} m${area ? `<br>${t('area3d')} (2D): ${fmt(area, 1)} m²` : ''}`;
  }

  function setMode(m) {
    mode = m;
    tb.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
    hint.hidden = !m;
    hint.textContent = m === 'lasso' ? t('lasso_hint') : m === 'poly' ? t('poly_hint') : m === 'measure' ? t('measure_hint') : '';
    dom.style.cursor = m ? 'crosshair' : '';
    if (m !== 'measure') { measurePts = []; v.scene.remove(v.scene.getObjectByName('measure')); measureBox.hidden = true; }
    if (m === 'poly') { polyPts = []; v.topView(); }
  }

  // ---------- toolbar ----------
  const tb = el('div.toolbar', {},
    el('button.tool', { 'data-mode': 'lasso', onclick: () => setMode(mode === 'lasso' ? null : 'lasso'), title: t('sel_lasso') + ' (L)' }, el('span.ico', {}, '◌'), t('sel_lasso')),
    el('button.tool', { 'data-mode': 'poly', onclick: () => setMode(mode === 'poly' ? null : 'poly'), title: t('sel_top') + ' (P)' }, el('span.ico', {}, '⬠'), t('sel_top')),
    el('button.tool', { onclick: clearSel, title: t('sel_clear') + ' (Esc)' }, '✕'),
    el('span.sep'),
    el('button.tool', { 'data-mode': 'measure', onclick: () => setMode(mode === 'measure' ? null : 'measure'), title: t('measure') + ' (M)' }, el('span.ico', {}, '📏'), t('measure')),
    el('span.sep'),
    el('button.tool', { onclick: () => v.topView(), title: t('top_view') + ' (T)' }, '⊤'),
    el('button.tool', { onclick: () => model && v.fitTo(new THREE.Box3().setFromObject(model)), title: 'Fit (F)' }, '⤢'));
  stage.append(tb);

  // ---------- side panel ----------
  const selInfo = el('div.ok');
  const verList = el('div.list');
  const stats = el('div.dim');
  function renderVersions() {
    verList.innerHTML = '';
    info.versions.forEach((ver, i) => {
      const label = ver.op === 'import' ? t('op_import') : t('op_' + ver.op, ver.label || ver.op);
      verList.append(el('div.item' + (i === info.current ? '.sel' : ''), { style: { opacity: i > info.current ? 0.5 : 1 }, onclick: () => gotoVersion(i) },
        el('span.faint.mono', {}, String(i)), el('span.grow', {}, label), el('span.faint', { style: { fontSize: '11px' } }, fmt(ver.faces / 1000, 0) + 'k')));
    });
    const cur = info.versions[info.current];
    stats.textContent = `${fmt(cur.faces)} ${t('faces')} · ${fmt(cur.vertices)} ${t('vertices')}`;
    app.updateUndo();
  }
  async function gotoVersion(i) { if (i === info.current) return; info = await post(`/api/projects/${pid}/model/goto/${i}`); renderVersions(); loadModel(false); }
  async function runOp(op, params, needSel) {
    if (needSel && !selection) { toast(t('need_selection'), 'err'); return; }
    try {
      const pr = Object.assign({}, params);
      if (needSel) pr.sel = selection;
      const job = await post(`/api/projects/${pid}/model/op`, { op, params: pr, label: t('op_' + op) });
      await waitJob(job, (j) => app.status(`${t('op_' + op)}: ${Math.round(j.progress)}%`));
      app.status('');
      info = await get(`/api/projects/${pid}/model`); renderVersions(); await loadModel(false);
      toast(t('done'), 'ok', 2000);
    } catch (e) { app.status(''); errToast(e); }
  }
  async function opDialog(title, fields, op, needSel, map) {
    const o = Object.fromEntries(fields.map(f => [f[1], f[2]]));
    const body = el('div.col', {}, ...fields.map(f => field(t(f[0]), o, f[1], f[3] || {})), el('div.faint', {}, t('op_note')));
    const r = await modal(title, body, [{ label: t('cancel') }, { label: t('apply'), primary: true, value: true }], { enter: true });
    if (r) runOp(op, map ? map(o) : o, needSel);
  }
  const clip = { h: 200 };
  const clipIn = el('input', { type: 'range', min: -5, max: 80, step: 0.5, value: 80, style: { width: '100%' }, oninput: (e) => { const h = +e.target.value; clipPlane.constant = h >= +e.target.max ? 1e6 : h; clipLbl.textContent = h >= +e.target.max ? '–' : fmt(h, 1) + ' m'; v.requestRender(); } });
  const clipLbl = el('span.mono', {}, '–');
  const sunAz = el('input', { type: 'range', min: 0, max: 360, value: 200, oninput: () => v.setSun(+sunAz.value, +sunEl.value, v.sun.position.distanceTo(v.controls.target)) });
  const sunEl = el('input', { type: 'range', min: 0, max: 90, value: 40, oninput: () => v.setSun(+sunAz.value, +sunEl.value, v.sun.position.distanceTo(v.controls.target)) });
  side.append(
    el('h3', {}, t('m_versions')), verList, stats,
    el('h3', {}, t('m_select')), selInfo,
    field(t('zmin'), zr, 'zmin', { unit: 'm' }), field(t('zmax'), zr, 'zmax', { unit: 'm' }),
    el('div.row.wrap', {},
      el('button.btn.small.danger', { onclick: () => runOp('delete', {}, true) }, '🗑 ', t('op_delete')),
      el('button.btn.small', { onclick: () => runOp('delete', { invert: true }, true) }, t('op_keep'))),
    el('h3', {}, t('m_tools')),
    el('div.col', {},
      el('button.btn', { onclick: () => opDialog(t('op_smooth'), [['iterations', 'iterations', 5, { min: 1, max: 50 }], ['strength', 'lam', 0.5, { step: 0.05, min: 0.05, max: 0.9 }]], 'smooth', false, o => ({ iterations: o.iterations, lam: o.lam, mu: -(o.lam + 0.03) })) }, '〰 ', t('op_smooth')),
      el('button.btn', { onclick: () => opDialog(t('op_smooth_sel'), [['iterations', 'iterations', 8, { min: 1, max: 50 }], ['strength', 'lam', 0.5, { step: 0.05 }]], 'smooth', true, o => ({ iterations: o.iterations, lam: o.lam, mu: -(o.lam + 0.03) })) }, '〰 ', t('op_smooth_sel')),
      el('button.btn', { onclick: () => opDialog(t('op_flatten'), [['tolerance', 'tol', 0.15, { unit: 'm', step: 0.01 }]], 'flatten', true) }, '▱ ', t('op_flatten')),
      el('button.btn', { onclick: () => opDialog(t('op_remove_small'), [['min_area', 'min_area', 5, { unit: 'm²' }]], 'remove_small') }, '⁂ ', t('op_remove_small')),
      el('button.btn', { onclick: () => opDialog(t('op_fill_holes'), [['max_edges', 'max_edges', 60]], 'fill_holes') }, '◍ ', t('op_fill_holes')),
      el('button.btn', { onclick: () => { if (!app.project.aoi?.length) return toast(t('err.no_aoi'), 'err'); opDialog(t('op_crop'), [['crop_buffer', 'buffer', 10, { unit: 'm' }]], 'crop', false, o => ({ use_aoi: true, buffer: o.buffer })); } }, '⬚ ', t('op_crop')),
      el('button.btn', { onclick: () => opDialog(t('op_decimate'), [['target_faces', 'target_faces', 300000, { step: 10000 }], ['texture_size', 'texture_size', 4096, { options: [2048, 4096, 8192].map(x => ({ value: x, label: x + ' px' })), number: true }]], 'decimate') }, '◇ ', t('op_decimate')),
      el('button.btn', { onclick: () => opDialog(t('op_transform'), [['dx', 'dx', 0, { unit: 'm', step: 0.01 }], ['dy', 'dy', 0, { unit: 'm', step: 0.01 }], ['dz', 'dz', 0, { unit: 'm', step: 0.01 }], ['rot', 'rot', 0, { unit: '°', step: 0.1 }]], 'transform') }, '✥ ', t('op_transform'))),
    el('h3', {}, t('m_view')),
    el('label.row', {}, el('input', { type: 'checkbox', onchange: (e) => { shaded = e.target.checked; applyLook(); } }), t('shaded')),
    el('label.row', {}, el('input', { type: 'checkbox', onchange: (e) => { wire = e.target.checked; applyLook(); } }), t('wire')),
    el('div.row', {}, el('span.dim.grow', {}, t('clip')), clipLbl), clipIn,
    el('div.row', {}, el('span.dim', { style: { width: '50px' } }, t('sun')), sunAz, sunEl),
    el('div.sp'),
    el('button.btn.primary', { onclick: () => app.go(pid, 'surfaces') }, t('to_surfaces'), ' →'));

  renderVersions();
  await loadModel(true);
  return {
    canUndo: () => info.current > 0, canRedo: () => info.current < info.versions.length - 1,
    undo: async () => { if (info.current > 0) { info = await post(`/api/projects/${pid}/model/undo`); renderVersions(); loadModel(false); toast(t('undo').split(' (')[0] + ': ' + (info.versions[info.current + 1]?.label || ''), '', 2000); } },
    redo: async () => { if (info.current < info.versions.length - 1) { info = await post(`/api/projects/${pid}/model/redo`); renderVersions(); loadModel(false); } },
    onKey: (ev) => {
      const k = ev.key.toLowerCase();
      if (ev.key === 'Escape') { if (mode) setMode(null); else clearSel(); }
      else if (ev.key === 'Enter' && mode === 'poly') finishPoly();
      else if (ev.key === 'Backspace' && mode === 'measure') { measurePts.pop(); drawMeasure(); }
      else if (ev.key === 'Delete' && selection) runOp('delete', {}, true);
      else if (k === 'l') setMode('lasso'); else if (k === 'p') setMode('poly'); else if (k === 'm') setMode('measure');
      else if (k === 't') v.topView(); else if (k === 'f' && model) v.fitTo(new THREE.Box3().setFromObject(model));
    },
    toolActive: () => !!mode,
    unmount: () => v.dispose(),
  };
}
