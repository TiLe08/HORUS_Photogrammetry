// Step 3: surfaces. Automatic detection (roofs, flat roofs, facades, open areas) plus manual drawing and
// reclassification. Re-classifying never needs a new photogrammetry run: surfaces are plan data.
import { t, addStrings } from '../i18n.js';
import { el, toast, errToast, fmt, confirmDlg, field, modal } from '../ui.js';
import { post, waitJob } from '../api.js';
import { importDetected, PREFIX } from './store.js';
import { SURFACE_COLORS } from './data.js';
import { makeSurface, xy2st, xyOnPlane, pip, uid, surfaceTiltAz, polyArea, norm, planeBasis, centroid } from './geom.js';

addStrings({
  sf_title: ['Surfaces', 'Flächen'],
  sf_intro: ['HORUS finds roofs, facades and open areas in the model. Check the result, fix classes, draw missing surfaces and mark obstacles (chimneys, skylights, trees).', 'HORUS erkennt Dächer, Fassaden und Freiflächen im Modell. Ergebnis prüfen, Klassen korrigieren, fehlende Flächen zeichnen und Hindernisse markieren (Kamine, Lichtkuppeln, Bäume).'],
  sf_detect: ['Detect surfaces automatically', 'Flächen automatisch erkennen'],
  sf_detect_again: ['Detect again', 'Erneut erkennen'],
  sf_detect_note: ['Replaces automatic surfaces that carry no modules. Your own surfaces stay.', 'Ersetzt automatisch erkannte Flächen ohne Module. Eigene Flächen bleiben erhalten.'],
  sf_detect_opts: ['Detection settings', 'Erkennungseinstellungen'],
  sf_min_height: ['Min. building height', 'Min. Gebäudehöhe'], sf_min_building: ['Min. building area', 'Min. Gebäudefläche'],
  sf_min_plane: ['Min. roof plane area', 'Min. Dachflächengröße'], sf_plane_tol: ['Plane tolerance', 'Ebenentoleranz'],
  sf_min_field: ['Min. open area', 'Min. Freifläche'], sf_obstacle_height: ['Min. obstacle height', 'Min. Hindernishöhe'],
  sf_found: ['{n} surfaces detected', '{n} Flächen erkannt'],
  sf_draw: ['Draw', 'Zeichnen'],
  sf_draw_roof: ['Roof surface', 'Dachfläche'], sf_draw_field: ['Open area', 'Freifläche'], sf_draw_facade: ['Facade', 'Fassade'],
  sf_obstacles: ['Obstacles', 'Hindernisse'], sf_ob_rect: ['Rectangle', 'Rechteck'], sf_ob_poly: ['Polygon', 'Polygon'], sf_ob_circle: ['Round', 'Rund'],
  sf_ob_hint: ['Draw on a surface. The obstacle belongs to the surface below it.', 'Auf einer Fläche zeichnen. Das Hindernis gehört zur Fläche darunter.'],
  sf_no_surface_here: ['There is no surface below. Draw obstacles on a roof or open area.', 'Darunter liegt keine Fläche. Hindernisse auf einem Dach oder einer Freifläche zeichnen.'],
  sf_list: ['All surfaces', 'Alle Flächen'], sf_none: ['No surfaces yet.', 'Noch keine Flächen.'],
  sf_class: ['Class', 'Klasse'], sf_tilt: ['Tilt', 'Neigung'], sf_az: ['Azimuth', 'Ausrichtung'], sf_area: ['Area', 'Fläche'],
  sf_delete: ['Delete surface', 'Fläche löschen'], sf_has_formations: ['Modules are planned on this surface. Delete them too?', 'Auf dieser Fläche sind Module geplant. Diese ebenfalls löschen?'],
  sf_height: ['Height', 'Höhe'], ob_delete: ['Delete obstacle', 'Hindernis löschen'], ob_title: ['Obstacle', 'Hindernis'],
  sf_facade_height: ['Facade height above ground', 'Fassadenhöhe über Gelände'],
  sf_fitting: ['Fitting plane to the model…', 'Ebene wird an das Modell angepasst…'],
  sf_next: ['Continue: plan modules', 'Weiter: Module planen'],
  sf_filter: ['Show', 'Anzeigen'], all: ['All', 'Alle'],
  cls_roof: ['Pitched roof', 'Schrägdach'], cls_flat_roof: ['Flat roof', 'Flachdach'], cls_facade: ['Facade', 'Fassade'],
  cls_field: ['Open field', 'Freifläche'], cls_paved: ['Paved / parking', 'Versiegelt / Parkplatz'], cls_other: ['Other (not used)', 'Sonstiges (nicht genutzt)'],
  'job.detect': ['Surface detection', 'Flächenerkennung'],
  sf_tip: ['Tip: select a surface and press 1 to 6 on the class buttons, Del deletes.', 'Tipp: Fläche wählen, Entf löscht.'],
});
export const CLASSES = ['roof', 'flat_roof', 'facade', 'field', 'paved', 'other'];
let filter = 'all', showOpts = false;
const dparams = { min_height: 2.0, min_building: 12, min_plane: 4, plane_tol: 0.12, min_field: 150, obstacle_height: 0.3 };

// the plannable surface below a top-view point (highest wins; facades excluded)
export function surfaceAt(ctx, p) {
  let best = null, bz = -Infinity;
  for (const S of ctx.store.surfaces(ctx.conv)) {
    if (S.cls === 'facade' || Math.abs(S.normal[2]) < 0.2) continue;
    if (!pip(p[0], p[1], S.outline)) continue;
    const z = xyOnPlane(S, p[0], p[1])[2];
    if (z > bz) { bz = z; best = S; }
  }
  return best;
}

export function obstacleTool(ctx, mode) {
  ctx.setMode('2d');
  ctx.drawTool(mode, (pts) => {
    const S = surfaceAt(ctx, centroid(pts));
    if (!S) { toast(t('sf_no_surface_here'), 'err'); return; }
    const id = uid('o');
    ctx.store.commit(P => P.obstacles.push({ id, surface: S.id, st: pts.map(q => xy2st(S, q[0], q[1])), height: 1.0, source: 'manual', kind: mode }), 'obstacle');
    ctx.select({ kind: 'obstacle', id });
  }, { hint: t('sf_ob_hint') + ' ' + t(mode === 'rect' ? 'hint_rect' : mode === 'circle' ? 'hint_circle' : 'hint_poly') });
}

async function drawSurface(ctx, cls) {
  ctx.setMode('2d');
  if (cls === 'facade') {
    ctx.drawTool('line', async ([a, b]) => {
      let base = 0, h = 6;
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = (b[1] - a[1]) / L, ny = -(b[0] - a[0]) / L, m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      let out = [nx, ny];
      try {
        const r = await post(`/api/projects/${ctx.pid}/heights`, { points: [a, b, [m[0] + nx * 1.5, m[1] + ny * 1.5], [m[0] - nx * 1.5, m[1] - ny * 1.5]] });
        if (r.dtm) base = Math.min(r.dtm[0] ?? 0, r.dtm[1] ?? 0);
        if (r.dsm) {
          const s1 = r.dsm[2] ?? 0, s2 = r.dsm[3] ?? 0;
          h = Math.max(2, Math.max(s1, s2) - base);
          if (s1 > s2) out = [-nx, -ny];       // the building is on side 1: the facade faces side 2
        }
      } catch (e) { /* no rasters: defaults */ }
      const H = await askNumber(t('sf_facade_height'), Math.round(h * 10) / 10);
      if (!H) return;
      const outline = [[a[0], a[1], base], [b[0], b[1], base], [b[0], b[1], base + H], [a[0], a[1], base + H]];
      const n = [out[0], out[1], 0];
      add(ctx, { cls: 'facade', normal: n, outline });
    });
    return;
  }
  ctx.drawTool('poly', async (pts) => {
    if (ctx.hasModel) {
      ctx.hint(t('sf_fitting'));
      try {
        const seg = await post(`/api/projects/${ctx.pid}/surface-from-polygon`, { points: pts, cls });
        seg.source = 'manual'; seg.id = uid('m');
        ctx.store.commit(P => importDetected(P, [seg], false), 'surface');
        ctx.select({ kind: 'surface', id: seg.id });
      } catch (e) { errToast(e); }
      ctx.hint('');
      return;
    }
    // no mesh: horizontal surface at terrain height (or DSM median when only rasters exist)
    let z = 0;
    try { const r = await post(`/api/projects/${ctx.pid}/heights`, { points: pts }); const a = (cls === 'field' || cls === 'paved' ? r.dtm : r.dsm) || []; const v = a.filter(x => x != null).sort((p, q) => p - q); if (v.length) z = v[v.length >> 1]; } catch (e) { /* none */ }
    add(ctx, { cls, normal: [0, 0, 1], outline: pts.map(p => [p[0], p[1], z]) });
  });
}
function add(ctx, { cls, normal, outline }) {
  const sf = makeSurface(normal, outline);
  const ta = surfaceTiltAz(sf.normal, ctx.conv);
  const id = uid('m');
  ctx.store.commit(P => {
    const cnt = P.surfaces.filter(s => s.cls === cls).length + 1;
    P.surfaces.push({ id, cls, source: 'manual', name: (PREFIX[cls] || 'X') + cnt, ...sf, outline, holes: [], tilt: ta.tilt, azimuth: ta.az });
  }, 'surface');
  ctx.select({ kind: 'surface', id });
}
async function askNumber(title, v) {
  const inp = el('input', { type: 'number', value: v, step: 0.1, style: { width: '100%' } });
  const r = await modal(title, el('label.col', {}, el('span.dim', {}, title + ' [m]'), inp), [{ label: t('cancel'), value: null }, { label: t('ok'), primary: true, action: () => +inp.value }], { enter: true });
  return r || null;
}

async function runDetect(ctx, btn) {
  btn.disabled = true;
  const pr = el('span.dim', {}, ' 0%'); btn.after(pr);
  try {
    const job = await post(`/api/projects/${ctx.pid}/detect`, { params: dparams });
    const segs = await waitJob(job, j => pr.textContent = ` ${Math.round(j.progress)}% ${j.stage || ''}`);
    ctx.store.commit(P => importDetected(P, segs, true), 'detect');
    toast(t('sf_found', '', { n: segs.length }), 'ok');
  } catch (e) { if (!e.cancelled) errToast(e); }
  btn.disabled = false; pr.remove();
}

export function render(ctx, side) {
  const { store } = ctx, P = store.plan;
  const surfs = store.surfaces(ctx.conv).filter(S => !S.planned);
  const hasDsm = !!ctx.project.rasters?.dsm;
  side.append(el('h2', {}, t('sf_title')), el('p.dim', { style: { fontSize: '12px' } }, t('sf_intro')));
  if (hasDsm) {
    const b = el('button.btn.primary', { onclick: () => runDetect(ctx, b) }, surfs.some(s => s.source === 'auto') ? t('sf_detect_again') : t('sf_detect'));
    side.append(el('div.card.col', {}, b, el('span.dim', { style: { fontSize: '11px' } }, t('sf_detect_note')),
      el('a', { href: '#', onclick: (e) => { e.preventDefault(); showOpts = !showOpts; ctx.renderPanel(); } }, (showOpts ? '▾ ' : '▸ ') + t('sf_detect_opts')),
      showOpts ? el('div.col', {},
        field(t('sf_min_height'), dparams, 'min_height', { unit: 'm', step: 0.1 }), field(t('sf_min_building'), dparams, 'min_building', { unit: 'm²' }),
        field(t('sf_min_plane'), dparams, 'min_plane', { unit: 'm²' }), field(t('sf_plane_tol'), dparams, 'plane_tol', { unit: 'm', step: 0.01 }),
        field(t('sf_min_field'), dparams, 'min_field', { unit: 'm²' }), field(t('sf_obstacle_height'), dparams, 'obstacle_height', { unit: 'm', step: 0.05 })) : null));
  }
  side.append(el('h3', {}, t('sf_draw')), el('div.row.wrap', {},
    el('button.btn.small', { onclick: () => drawSurface(ctx, 'roof') }, '▱ ' + t('sf_draw_roof')),
    el('button.btn.small', { onclick: () => drawSurface(ctx, 'field') }, '▭ ' + t('sf_draw_field')),
    el('button.btn.small', { onclick: () => drawSurface(ctx, 'facade') }, '▮ ' + t('sf_draw_facade'))));
  side.append(el('h3', {}, t('sf_obstacles')), el('div.row.wrap', {},
    el('button.btn.small', { onclick: () => obstacleTool(ctx, 'rect') }, '■ ' + t('sf_ob_rect')),
    el('button.btn.small', { onclick: () => obstacleTool(ctx, 'poly') }, '⬟ ' + t('sf_ob_poly')),
    el('button.btn.small', { onclick: () => obstacleTool(ctx, 'circle') }, '● ' + t('sf_ob_circle'))));

  // selection details
  const sel = ctx.selected();
  if (ctx.sel?.kind === 'surface' && sel && !sel.planned) side.append(surfaceCard(ctx, sel));
  if (ctx.sel?.kind === 'obstacle' && sel) side.append(obstacleCard(ctx, sel));

  // list
  side.append(el('h3', {}, t('sf_list') + ` (${surfs.length})`));
  side.append(el('div.row.wrap', { style: { gap: '3px' } }, ...['all', ...CLASSES].map(c => el('button.btn.small' + (filter === c ? '.on' : ''), { onclick: () => { filter = c; ctx.renderPanel(); } },
    c === 'all' ? t('all') : el('span.row', { style: { gap: '4px' } }, el('span.swatch', { style: { background: SURFACE_COLORS[c] } }), String(surfs.filter(s => s.cls === c).length))))));
  const list = el('div.list');
  const shown = surfs.filter(s => filter === 'all' || s.cls === filter).sort((a, b) => CLASSES.indexOf(a.cls) - CLASSES.indexOf(b.cls) || b.area - a.area);
  for (const S of shown) {
    const used = P.formations.some(f => f.surface === S.id);
    list.append(el('div.item' + (ctx.sel?.id === S.id ? '.sel' : ''), { onclick: () => { ctx.select({ kind: 'surface', id: S.id }); focus(ctx, S); } },
      el('span.swatch', { style: { background: SURFACE_COLORS[S.cls] } }), el('span.grow', {}, S.name || S.id, used ? ' ▦' : ''),
      el('span.dim.mono', { style: { fontSize: '11px' } }, `${fmt(S.area, 0)} m² · ${fmt(S.tilt, 0)}° · ${fmt(S.azimuth, 0)}°`)));
  }
  if (!shown.length) list.append(el('div.dim', {}, t('sf_none')));
  side.append(list);
  side.append(el('div.sp'), el('button.btn.primary', { onclick: () => ctx.app.go(ctx.pid, 'plan') }, t('sf_next') + ' →'));
}

function focus(ctx, S) {
  if (ctx.mode !== '2d') return;
  const xs = S.outline.map(p => p[0]), ys = S.outline.map(p => p[1]);
  const v = ctx.v2, cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const [sx, sy] = v.w2s(cx, cy);
  if (sx < 0 || sy < 0 || sx > v.w || sy > v.h) { v.cx = cx; v.cy = cy; v.request(); }
}

function surfaceCard(ctx, S) {
  const { store } = ctx;
  const obj = { name: S.name, cls: S.cls };
  const upd = (k) => (v) => store.commit(P => { const s = P.surfaces.find(x => x.id === S.id); if (s) s[k] = v; }, k);
  const obs = store.obstaclesOf(S.id);
  return el('div.card.col', {},
    el('div.row', {}, el('span.swatch', { style: { background: SURFACE_COLORS[S.cls] } }), el('b.grow', {}, S.name || S.id), el('span.tag', {}, S.source === 'auto' ? 'auto' : 'manual')),
    field(t('name'), obj, 'name', { text: true, onchange: upd('name') }),
    field(t('sf_class'), obj, 'cls', { options: CLASSES.map(c => ({ value: c, label: t('cls_' + c) })), onchange: upd('cls') }),
    el('div.kpi', {},
      el('div', {}, el('b', {}, fmt(S.area, 1) + ' m²'), el('span', {}, t('sf_area'))),
      el('div', {}, el('b', {}, fmt(S.tilt, 1) + '°'), el('span', {}, t('sf_tilt'))),
      el('div', {}, el('b', {}, fmt(S.azimuth, 0) + '°'), el('span', {}, t('sf_az') + ' (N=0°, S=180°)')),
      el('div', {}, el('b', {}, String(obs.length)), el('span', {}, t('sf_obstacles')))),
    el('button.btn.small.danger', { onclick: () => deleteSurface(ctx, S) }, '🗑 ' + t('sf_delete')));
}
export async function deleteSurface(ctx, S) {
  const { store } = ctx;
  const used = store.plan.formations.some(f => f.surface === S.id);
  if (used && !(await confirmDlg(t('sf_delete'), t('sf_has_formations'), t('delete'), true))) return;
  store.commit(P => {
    P.surfaces = P.surfaces.filter(s => s.id !== S.id);
    P.obstacles = P.obstacles.filter(o => o.surface !== S.id);
    P.formations = P.formations.filter(f => f.surface !== S.id);
  }, 'delete surface');
  ctx.select(null);
}
export function obstacleCard(ctx, o) {
  const { store } = ctx;
  const obj = { height: o.height };
  return el('div.card.col', {},
    el('b', {}, t('ob_title')),
    field(t('sf_height'), obj, 'height', { unit: 'm', step: 0.1, onchange: v => store.commit(P => { const x = P.obstacles.find(q => q.id === o.id); if (x) x.height = Math.max(0, +v || 0); }, 'obstacle height') }),
    el('button.btn.small.danger', { onclick: () => { store.commit(P => { P.obstacles = P.obstacles.filter(x => x.id !== o.id); }, 'delete obstacle'); ctx.select(null); } }, '🗑 ' + t('ob_delete')));
}

export function onKey(ctx, e) {
  if ((e.key === 'Delete') && ctx.sel) {
    const o = ctx.selected(); if (!o) return;
    if (ctx.sel.kind === 'surface' && !o.planned) deleteSurface(ctx, o);
    if (ctx.sel.kind === 'obstacle') { ctx.store.commit(P => { P.obstacles = P.obstacles.filter(x => x.id !== o.id); }, 'delete obstacle'); ctx.select(null); }
  }
}
export function tools(ctx) {
  return [
    ctx.toolButton('▱', t('sf_draw_roof'), 'draw-poly', () => drawSurface(ctx, 'roof')),
    ctx.toolButton('■', t('sf_obstacles') + ': ' + t('sf_ob_rect'), 'draw-rect', () => obstacleTool(ctx, 'rect')),
  ];
}
