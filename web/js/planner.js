// Steps 3 to 6 (surfaces, PV planning, simulation, report & export) share one planner screen:
// a 2D top view (orthophoto, blueprints, vector plan) and a 3D view, plus a side panel per step.
// All edits go through PlanStore.commit(), so Ctrl+Z / Ctrl+Y work for every tool.
import { t, addStrings } from './i18n.js';
import { el, $, toast, errToast, fmt } from './ui.js';
import { get, post } from './api.js';
import { PlanStore } from './plan/store.js';
import { View2D, pathPoly } from './plan/view2d.js';
import { layout } from './plan/layout.js';
import { buildingFaces } from './plan/buildings.js';
import { SURFACE_COLORS } from './plan/data.js';
import { st2xyz, xy2st, pip, dist2, segDist, bbox, rect3, polyArea, centroid, edgeNear, alignedBox, gridFrame } from './plan/geom.js';

addStrings({
  v2d: ['2D', '2D'], v3d: ['3D', '3D'], saving: ['Saving…', 'Speichert…'],
  t_select: ['Select / move (V)', 'Auswählen / verschieben (V)'], t_measure: ['Measure (M)', 'Messen (M)'],
  t_fit: ['Fit view (F)', 'Ansicht einpassen (F)'],
  hint_poly: ['Click corners. Enter or double-click finishes, Backspace removes the last point, Esc cancels. Shift: 15° steps from the nearest roof edge.', 'Ecken klicken. Enter oder Doppelklick beendet, Rücktaste entfernt den letzten Punkt, Esc bricht ab. Umschalt: 15°-Schritte ab der nächsten Dachkante.'],
  hint_box: ['Drag a frame, or click two opposite corners. The frame follows the nearest roof edge at the first corner (Alt: map north). Q / E turn it (Shift: 15°), R takes the next edge of that roof.', 'Rahmen aufziehen oder zwei gegenüberliegende Ecken klicken. Der Rahmen folgt der nächsten Dachkante an der ersten Ecke (Alt: Kartennord). Q / E drehen (Umschalt: 15°), R nimmt die nächste Kante dieses Dachs.'],
  hint_rect: ['Rectangle: click the two ends of one edge, then the depth.', 'Rechteck: die zwei Enden einer Kante klicken, dann die Tiefe.'],
  hint_circle: ['Click the centre, then the radius.', 'Mitte klicken, dann den Radius.'],
  hint_line: ['Click two points.', 'Zwei Punkte klicken.'],
  hint_measure: ['Click points to measure distances. Esc ends.', 'Punkte klicken, um Abstände zu messen. Esc beendet.'],
  hint_pan: ['Pan: right mouse button or Space + drag. Zoom: mouse wheel.', 'Verschieben: rechte Maustaste oder Leertaste + Ziehen. Zoom: Mausrad.'],
  no_background: ['No orthophoto or satellite background yet. Create one in step 1.', 'Noch kein Orthofoto oder Satellitenbild. In Schritt 1 erzeugen.'],
  surface_missing: ['Surface missing', 'Fläche fehlt'],
});

const STEP_PANELS = {
  surfaces: () => import('./plan/panel_surfaces.js'),
  plan: () => import('./plan/panel_plan.js'),
  sim: () => import('./plan/panel_sim.js'),
  out: () => import('./plan/panel_out.js'),
};

export async function mount(root, app, stepId, modelSection = null) {
  const pid = app.project.id, project = app.project;
  const conv = project.frame?.convergence || 0;
  // the plan store survives step changes (same project)
  if (!app.plan || app.plan.pid !== pid) { app.plan = new PlanStore(pid); await app.plan.load(); }
  const store = app.plan;
  const side = el('div.side'), stage = el('div.stage');
  // panels pass null for optional parts
  side.append = (...a) => Element.prototype.append.apply(side, a.filter(x => x !== null && x !== undefined && x !== false));
  root.append(el('div.view.split2', {}, side, stage));
  const s2 = el('div', { style: { position: 'absolute', inset: 0 } }), s3 = el('div', { style: { position: 'absolute', inset: 0, display: 'none' } });
  stage.append(s2, s3);
  const toolbar = el('div.toolbar'); stage.append(toolbar);
  const hintEl = el('div.hint', { hidden: true }); stage.append(hintEl);
  const legendEl = el('div.legend', { hidden: true }); stage.append(legendEl);
  const v2 = new View2D(s2);
  v2.rot = 0;

  const ctx = {
    app, pid, project, conv, store, v2, v3: null, step: stepId, modelSection, side, stage, toolbar, legendEl,
    mode: localStorage.getItem('horus.planmode') === '3d' ? '3d' : '2d',
    sel: null, tool: null, heat: null, overlays: [], destroyed: false,
    hasModel: false, modelInfo: null, aoi: [],
  };
  app.planCtx = ctx;

  // ---------- rasters ----------
  const rasters = project.rasters || {};
  for (const kind of ['basemap', 'ortho']) {
    if (!rasters[kind] || !rasters[kind].r0) continue;
    v2.rasters.push({ key: kind, info: rasters[kind], url: (z, x, y) => `/api/projects/${pid}/raster/${kind}/tile/${z}/${x}/${y}.webp`, opacity: 1, visible: true });
  }
  try { const ov = await get(`/api/projects/${pid}/images/overview`); ctx.aoi = ov.aoi || []; } catch (e) { ctx.aoi = []; }
  try { ctx.modelInfo = await get(`/api/projects/${pid}/model`); ctx.hasModel = !!ctx.modelInfo.versions?.length; } catch (e) { ctx.hasModel = false; }
  ctx.bounds = () => {
    const r = v2.rasters.find(r => r.key === 'ortho') || v2.rasters[0];
    if (r) return r.info.bounds;
    const pts = ctx.aoi.length ? ctx.aoi : [[-50, -50], [50, 50]];
    return bbox(pts);
  };
  // fit to AOI if known (rasters can be much larger)
  const fitHome = () => v2.fit(ctx.aoi.length > 2 ? bbox(ctx.aoi) : ctx.bounds(), 30);
  fitHome();
  if (!v2.rasters.length && !ctx.hasModel) toast(t('no_background'), '', 6000);

  // ---------- blueprints (images) ----------
  ctx.syncBlueprints = () => {
    const list = store.plan.blueprints;
    v2.blueprints = list.map(b => {
      let ex = v2.blueprints.find(x => x.id === b.id);
      if (!ex) { const img = new Image(); img.onload = () => v2.request(); img.src = `/api/projects/${pid}/blueprints/${b.id}.png`; ex = { id: b.id, img }; }
      return Object.assign(ex, { tf: b.tf, opacity: b.opacity ?? 0.6, visible: b.visible !== false && store.plan.layers.blueprints?.visible !== false });
    });
  };

  ctx.applyLayers = () => {
    const L = store.plan.layers;
    for (const r of v2.rasters) { const l = L[r.key] || { visible: true, opacity: 1 }; r.visible = l.visible; r.opacity = l.opacity; }
  };
  ctx.applyLayers();

  // ---------- layout cache ----------
  const lcache = new Map();
  ctx.layoutOf = (f, opts = {}) => {
    const S = store.surface(f.surface);
    if (!S) return null;
    const mount = store.mount(f.mount), mod = store.module(f.module);
    const obstacles = store.obstaclesOf(S.id);
    const ff = opts.all ? Object.assign({}, f, { removed: [], targetKwp: 0 }) : f;
    const sig = JSON.stringify([ff, S.outline, S.holes, obstacles, mount, mod]);
    const ck = f.id + (opts.all ? ':all' : '');
    const c = lcache.get(ck);
    if (c && c.sig === sig) return c.res;
    const res = layout(S, ff, mount, mod, { obstacles, convergence: conv });
    res.mod = mod; res.mount = mount; res.S = S;
    lcache.set(ck, { sig, res });
    return res;
  };
  ctx.allModules = () => {
    const out = [];
    for (const f of store.plan.formations) {
      const L = ctx.layoutOf(f); if (!L) continue;
      for (const c of L.cells) out.push({ fid: f.id, key: c.key, corners: c.corners, cell: c, f, mod: L.mod, mount: L.mount });
    }
    return out;
  };
  ctx.stats = () => {
    let n = 0, kwp = 0, area = 0;
    for (const f of store.plan.formations) { const L = ctx.layoutOf(f); if (!L) continue; n += L.cells.length; kwp += L.cells.length * L.mod.pstc / 1000; area += L.cells.length * L.mod.w * L.mod.h / 1e6; }
    return { n, kwp, area };
  };
  ctx.obstacleXY = (o) => { const S = store.surface(o.surface); return S ? o.st.map(p => st2xyz(S, p)) : null; };

  // ---------- selection ----------
  ctx.select = (sel) => { ctx.sel = sel; ctx.redraw(); ctx.renderPanel(); };
  ctx.selected = () => {
    const s = ctx.sel; if (!s) return null;
    const P = store.plan;
    if (s.kind === 'formation') return P.formations.find(f => f.id === s.id);
    if (s.kind === 'building') return P.buildings.find(b => b.id === s.id);
    if (s.kind === 'obstacle') return P.obstacles.find(o => o.id === s.id);
    if (s.kind === 'blueprint') return P.blueprints.find(b => b.id === s.id);
    if (s.kind === 'surface') return store.surface(s.id);
    return null;
  };

  // ---------- hit testing in 2D (top-most first) ----------
  ctx.hit = (p, kinds = ['module', 'obstacle', 'building', 'surface']) => {
    const P = store.plan, L = P.layers;
    if (kinds.includes('module') && L.modules.visible) {
      for (const f of P.formations.slice().reverse()) {
        const R = ctx.layoutOf(f); if (!R) continue;
        for (const c of R.cells) if (pip(p[0], p[1], c.corners)) return { kind: 'formation', id: f.id, key: c.key };
      }
    }
    if (kinds.includes('obstacle')) for (const o of P.obstacles) { const xy = ctx.obstacleXY(o); if (xy && pip(p[0], p[1], xy)) return { kind: 'obstacle', id: o.id }; }
    if (kinds.includes('building') && L.buildings.visible) {
      // stacked buildings: the highest one wins
      const hits = P.buildings.filter(b => pip(p[0], p[1], b.footprint)).sort((a, b) => (b.base + b.height) - (a.base + a.height));
      if (hits.length) return { kind: 'building', id: hits[0].id };
    }
    if (kinds.includes('surface') && L.surfaces.visible) {
      const tol = 6 / v2.scale;
      let best = null, bestA = Infinity;
      for (const S of store.surfaces(conv)) {
        if (S.planned) continue;
        const xy = S.outline;
        if (S.cls === 'facade') {
          for (let i = 0; i < xy.length; i++) { const a = xy[i], b = xy[(i + 1) % xy.length]; if (segDist(p[0], p[1], a[0], a[1], b[0], b[1]) < tol) return { kind: 'surface', id: S.id }; }
          continue;
        }
        if (pip(p[0], p[1], xy) && S.area < bestA) { best = S; bestA = S.area; }
      }
      if (best) return { kind: 'surface', id: best.id };
    }
    return null;
  };

  // ---------- 2D drawing ----------
  const hexA = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
  v2.drawers.push((g, v) => {
    const P = store.plan, L = P.layers;
    // AOI
    if (ctx.aoi.length > 2) { pathPoly(g, v, ctx.aoi); g.setLineDash([6, 5]); g.strokeStyle = 'rgba(224,163,58,.8)'; g.lineWidth = 1.5; g.stroke(); g.setLineDash([]); }
    // surfaces
    if (L.surfaces.visible) {
      const op = L.surfaces.opacity;
      for (const S of store.surfaces(conv)) {
        if (S.planned) continue;
        const col = SURFACE_COLORS[S.cls] || '#888', isSel = ctx.sel?.kind === 'surface' && ctx.sel.id === S.id;
        pathPoly(g, v, S.outline);
        if (S.cls !== 'facade') { g.fillStyle = hexA(col, op * (isSel ? 1.3 : 0.6)); g.fill(); }
        g.strokeStyle = isSel ? '#ffd04a' : hexA(col, Math.min(1, op + 0.4)); g.lineWidth = isSel ? 2.5 : (S.cls === 'facade' ? 3 : 1); g.stroke();
        for (const h of S.holes || []) { pathPoly(g, v, h); g.strokeStyle = hexA(col, 0.8); g.lineWidth = 1; g.stroke(); }
      }
    }
    // buildings
    if (L.buildings.visible) {
      for (const b of P.buildings.slice().sort((a, c) => a.base - c.base)) {
        const isSel = ctx.sel?.kind === 'building' && ctx.sel.id === b.id;
        g.globalAlpha = L.buildings.opacity;
        for (const fc of buildingFaces(b)) {
          if (fc.kind !== 'roof') continue;
          pathPoly(g, v, fc.pts);
          const shade = 0.55 + 0.35 * Math.max(0, fc.normal[0] * -0.5 + fc.normal[1] * 0.5 + fc.normal[2] * 0.7);
          g.fillStyle = `rgba(${b.color[0] * shade | 0},${b.color[1] * shade | 0},${b.color[2] * shade | 0},${b.texture === 'color' ? 0.92 : 0.7})`;
          g.fill(); g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 1; g.stroke();
        }
        g.globalAlpha = 1;
        pathPoly(g, v, b.footprint); g.strokeStyle = isSel ? '#ffd04a' : '#e9e2d4'; g.lineWidth = isSel ? 2.5 : 1.5; g.stroke();
      }
    }
    // obstacles
    for (const o of P.obstacles) {
      const xy = ctx.obstacleXY(o); if (!xy) continue;
      const isSel = ctx.sel?.kind === 'obstacle' && ctx.sel.id === o.id;
      pathPoly(g, v, xy); g.fillStyle = 'rgba(208,69,69,.45)'; g.fill(); g.strokeStyle = isSel ? '#ffd04a' : '#ff6b6b'; g.lineWidth = isSel ? 2 : 1; g.stroke();
    }
    // yearly shading map (simulation step), cells grouped by colour so a large map still draws quickly
    if (ctx.shadeMap) {
      const groups = new Map();
      for (const c of ctx.shadeMap.cells) {
        if (Math.abs(c.n[2]) < 0.25) continue;   // facades are edge-on from above
        const rgb = ctx.shadeMap.rgb(c), key = rgb.map(x => Math.round(x / 8) * 8).join(',');
        let a = groups.get(key); if (!a) groups.set(key, a = []); a.push(c);
      }
      g.globalAlpha = 0.85;
      for (const [key, list] of groups) {
        g.beginPath();
        for (const c of list) { c.corners.forEach((p, i) => { const [x, y] = v.w2s(p[0], p[1]); if (i) g.lineTo(x, y); else g.moveTo(x, y); }); g.closePath(); }
        g.fillStyle = g.strokeStyle = `rgb(${key})`; g.lineWidth = 0.6; g.fill(); g.stroke();   // the thin stroke hides seams between cells
      }
      g.globalAlpha = 1;
    }
    // modules
    if (L.modules.visible) {
      g.globalAlpha = L.modules.opacity;
      const heat = ctx.heat;
      for (const f of P.formations) {
        const R = ctx.layoutOf(f); if (!R) continue;
        const isSel = ctx.sel?.kind === 'formation' && ctx.sel.id === f.id;
        for (const c of R.cells) {
          pathPoly(g, v, c.corners);
          g.fillStyle = heat ? (heat.color(f.id, c.key) || '#333') : (isSel ? '#3d6fb8' : '#1c2c48');
          g.fill();
          if (isSel && c.key === ctx.sel.key) { g.strokeStyle = '#ffd04a'; g.lineWidth = 2; g.stroke(); }
          else if (v.scale > 6) { g.strokeStyle = isSel ? '#cfe0ff' : '#7f93ad'; g.lineWidth = 0.7; g.stroke(); }
        }
        // removed cells (only while editing)
        if (isSel && ctx.tool?.name === 'toggle') {
          const A = ctx.layoutOf(f, { all: true }); const rm = new Set(f.removed || []);
          g.setLineDash([3, 3]); g.strokeStyle = '#ffb44a'; g.lineWidth = 1;
          for (const c of A.cells) if (rm.has(c.key)) { pathPoly(g, v, c.corners); g.stroke(); }
          g.setLineDash([]);
        }
        if (isSel && R.cells.length) {   // frame along the module rows (follows the roof edges once the array is aligned)
          const F = gridFrame(R.cells, 4 / v.scale);
          if (F) pathPoly(g, v, F.hull);
          else { const bb = bbox(R.cells.flatMap(c => c.corners)), m = 4 / v.scale; pathPoly(g, v, [[bb[0] - m, bb[1] - m], [bb[2] + m, bb[1] - m], [bb[2] + m, bb[3] + m], [bb[0] - m, bb[3] + m]]); }
          g.strokeStyle = 'rgba(255,208,74,.7)'; g.lineWidth = 1; g.setLineDash([5, 4]); g.stroke(); g.setLineDash([]);
        }
        // missing surface
        if (!R && isSel) toast(t('surface_missing'));
      }
      g.globalAlpha = 1;
    }
    // blueprint selection frame
    if (ctx.sel?.kind === 'blueprint') {
      const bp = v2.blueprints.find(b => b.id === ctx.sel.id);
      if (bp && bp.img.naturalWidth) {
        const W = bp.img.naturalWidth, H = bp.img.naturalHeight, c = Math.cos(bp.tf.rot * Math.PI / 180), s = Math.sin(bp.tf.rot * Math.PI / 180), m = bp.tf.scale;
        const w = (px, py) => [bp.tf.tx + m * (px * c + py * s), bp.tf.ty + m * (px * s - py * c)];
        pathPoly(g, v, [w(0, 0), w(W, 0), w(W, H), w(0, H)]); g.strokeStyle = '#ffd04a'; g.setLineDash([8, 5]); g.lineWidth = 2; g.stroke(); g.setLineDash([]);
      }
    }
    // overlays from panels / tools
    for (const o of ctx.overlays) o(g, v);
    if (ctx.tool?.draw) ctx.tool.draw(g, v);
  });

  // ---------- 3D ----------
  let r3T = null;
  ctx.ensure3D = async () => {
    if (ctx.v3) return ctx.v3;
    ctx.modelReady = Promise.resolve();
    const { PlanView3D } = await import('./plan/view3d.js');
    ctx.v3 = new PlanView3D(s3, { convergence: conv });
    ctx.v3.v.renderer.domElement.addEventListener('pointerdown', (e) => { ctx._p3 = [e.clientX, e.clientY]; });
    ctx.v3.v.renderer.domElement.addEventListener('pointerup', (e) => {
      if (!ctx._p3 || Math.hypot(e.clientX - ctx._p3[0], e.clientY - ctx._p3[1]) > 4 || e.button !== 0) return;
      if (ctx.tool?.pickModel) {
        ctx.tool.pickModel(ctx.v3.pickModel(e));
        return;
      }
      const h = ctx.v3.pick(e);
      if (ctx.tool?.pick3d) { ctx.tool.pick3d(h, e); return; }
      if (!h) { ctx.select(null); return; }
      if (ctx.modelSection && h.kind !== 'building') return ctx.select(null);
      if (h.kind === 'module') ctx.select({ kind: 'formation', id: h.fid, key: h.key });
      else if (h.kind === 'surface' || h.kind === 'building') ctx.select({ kind: h.kind, id: h.id });
      else ctx.select(null);
    });
    if (ctx.hasModel) {
      const info = ctx.modelInfo;
      const lbl = el('div.hint', {}, t('loading_model', 'Loading model…')); s3.append(lbl);
      ctx.modelReady = ctx.v3.loadModel(`/api/projects/${pid}/model/current.glb?v=${info.current}-${info.versions[info.current].n}`, f => lbl.textContent = `${t('loading_model', 'Loading model…')} ${Math.round(f * 100)}%`)
        .then(() => { ctx.v3.setLayer('model', store.plan.layers.model.visible, store.plan.layers.model.opacity); }).catch(errToast).finally(() => lbl.remove());
    } else if (v2.rasters.length) {
      const b = ctx.aoi.length > 2 ? bbox(ctx.aoi).map((x, i) => x + (i < 2 ? -40 : 40)) : ctx.bounds();
      const px = Math.max((b[2] - b[0]) / 4096, (b[3] - b[1]) / 4096, 0.05);
      v2.renderRegion(b, px).then(cv => { ctx.v3.setGround(b, cv); ctx.v3.fit(); });
    }
    rebuild3D(true);
    return ctx.v3;
  };
  const texCache = new Map();   // building texture canvases by signature
  async function buildingTextures() {
    const out = new Map();
    for (const b of store.plan.buildings) {
      if (b.texture === 'color') continue;
      const bb = bbox(b.footprint), pad = 0.5, bounds = [bb[0] - pad, bb[1] - pad, bb[2] + pad, bb[3] + pad];
      const sig = JSON.stringify([bounds, b.texture, b.texture?.startsWith('blueprint:') ? store.plan.blueprints.find(x => 'blueprint:' + x.id === b.texture)?.tf : 0]);
      let c = texCache.get(sig);
      if (!c) { c = { canvas: await v2.renderRegion(bounds, 0.04, b.texture), bounds }; texCache.set(sig, c); }
      out.set(b.id, c);
    }
    return out;
  }
  function rebuild3D(now) {
    if (!ctx.v3 || ctx.mode !== '3d') return;
    clearTimeout(r3T);
    r3T = setTimeout(async () => {
      if (ctx.destroyed) return;
      const P = store.plan, L = P.layers, v3 = ctx.v3;
      v3.updateSurfaces(store.surfaces(conv).filter(S => !S.planned), ctx.sel?.kind === 'surface' ? ctx.sel.id : null, L.surfaces.opacity);
      v3.updateBuildings(P.buildings, ctx.sel?.kind === 'building' ? ctx.sel.id : null, await buildingTextures());
      v3.updateObstacles(P.obstacles.map(o => { const S = store.surface(o.surface); return S ? { id: o.id, outline3: o.st.map(p => st2xyz(S, p)), height: o.height, normal: S.normal[2] < 0 ? S.normal.map(x => -x) : S.normal } : null; }).filter(Boolean), ctx.sel?.kind === 'obstacle' ? ctx.sel.id : null);
      const heat = ctx.heat;
      v3.updateModules(ctx.allModules().map(m => ({ fid: m.fid, key: m.key, corners: m.corners, color: heat ? heat.color(m.fid, m.key) : null })), ctx.sel?.kind === 'formation' ? ctx.sel.id : null);
      for (const k of ['model', 'surfaces', 'buildings', 'modules']) v3.setLayer(k, L[k].visible, k === 'surfaces' ? undefined : L[k].opacity);
      v3.setLayer('ground', (L.ortho?.visible ?? true));
      v3.setShadeMap(ctx.shadeMap?.cells || null, ctx.shadeMap?.rgb);
      ctx.after3D?.();
    }, now ? 0 : 120);
  }
  ctx.rebuild3D = rebuild3D;
  ctx.setMode = async (m) => {
    ctx.mode = m; localStorage.setItem('horus.planmode', m);
    s2.style.display = m === '2d' ? '' : 'none'; s3.style.display = m === '3d' ? '' : 'none';
    if (m === '3d') { await ctx.ensure3D(); rebuild3D(true); ctx.v3.v.resize(); } else v2.resize();
    renderToolbar();
  };

  // ---------- redraw / refresh ----------
  ctx.redraw = () => { v2.request(); rebuild3D(); };
  let panelMod = null;
  ctx.renderPanel = () => {
    if (!panelMod || ctx.destroyed) return;
    const keep = side.scrollTop;
    side.innerHTML = '';
    panelMod.render(ctx, side);
    side.scrollTop = keep;
    renderToolbar();
  };
  const off = store.on((what) => {
    if (what === 'saved') { app.status(t('saved') + ' ' + (store.lastSaved || '')); return; }
    if (ctx.sel && !ctx.selected()) ctx.sel = null;
    ctx.applyLayers();
    ctx.syncBlueprints();
    ctx.redraw();
    if (what !== 'live') ctx.renderPanel();
    app.updateUndo();
  });

  // ---------- tools ----------
  // A tool is {name, down(p,e), move(p,e), up(p,e), dbl, key(e), draw(g,v), pick3d(hit,e), cancel()}
  ctx.setTool = (tool) => {
    ctx.tool?.cancel?.();
    ctx.tool = tool;
    hintEl.hidden = !tool?.hint; hintEl.textContent = tool?.hint || '';
    v2.c.style.cursor = tool && tool.name !== 'select' ? 'crosshair' : '';
    renderToolbar(); v2.request();
  };
  ctx.hint = (msg) => { hintEl.hidden = !msg; hintEl.textContent = msg || ''; };
  const snapPts = () => {
    const pts = [];
    for (const S of store.surfaces(conv)) if (!S.planned) pts.push(...S.outline);
    for (const b of store.plan.buildings) pts.push(...b.footprint);
    return pts;
  };
  // outlines whose edges frames and drawing directions can follow: scanned surfaces, planned roofs, building footprints
  ctx.edgePolys = () => {
    const out = [];
    for (const S of store.surfaces(conv)) if (S.outline?.length > 2) out.push(S.outline);
    for (const b of store.plan.buildings) out.push(b.footprint);
    return out;
  };
  ctx.edgeAt = (p, polys) => edgeNear(p, polys || ctx._edges || ctx.edgePolys(), 40 / v2.scale);
  ctx.snap = (p, e, prev) => {
    if (e?.altKey) return p;
    const tol = 9 / v2.scale;
    let best = null, bd = tol;
    for (const q of ctx._snap || []) { const d = dist2(p, q); if (d < bd) { bd = d; best = [q[0], q[1]]; } }
    if (best) return best;
    if (e?.shiftKey && prev) {   // 15° steps counted from the nearest roof edge, not from map north
      const ref = ctx.edgeAt(prev)?.ang || 0, st = Math.PI / 12;
      const dx = p[0] - prev[0], dy = p[1] - prev[1], L = Math.hypot(dx, dy), a = ref + Math.round((Math.atan2(dy, dx) - ref) / st) * st;
      return [prev[0] + L * Math.cos(a), prev[1] + L * Math.sin(a)];
    }
    return p;
  };
  // generic drawing tool: mode poly | rect | box | circle | line | points(n)
  // box: a rectangle from two opposite corners whose sides follow the nearest roof edge (onDone gets (pts, angleRad))
  ctx.drawTool = (mode, onDone, opts = {}) => {
    ctx._snap = snapPts(); ctx._edges = ctx.edgePolys();
    const pts = []; let cur = null, ang = 0, edge = null, dragFrom = null;
    const finish = () => {
      if (mode === 'box') { const out = pts.length === 2 ? alignedBox(pts[0], pts[1], ang) : null; ctx.setTool(opts.keep ? ctx.tool : selectTool()); if (out && Math.abs(polyArea(out)) > 0.01) onDone(out, ang); return; }
      const out = mode === 'rect' ? (pts.length === 3 ? rect3(pts[0], pts[1], pts[2]) : null) : pts.slice(); ctx.setTool(opts.keep ? ctx.tool : selectTool()); if (out && out.length >= (mode === 'line' ? 2 : mode === 'points' ? (opts.n || 1) : 3)) onDone(out); else if (mode === 'circle' && pts.length === 2) onDone(circlePts(pts[0], dist2(pts[0], pts[1]))); };
    const circlePts = (c, r) => Array.from({ length: 24 }, (_, i) => [c[0] + r * Math.cos(i * Math.PI / 12), c[1] + r * Math.sin(i * Math.PI / 12)]);
    const tool = {
      name: 'draw-' + mode, hint: opts.hint || t({ poly: 'hint_poly', rect: 'hint_rect', box: 'hint_box', circle: 'hint_circle', line: 'hint_line', points: 'hint_line' }[mode]),
      down(p, e) {
        if (e.button !== 0) return;
        if (mode === 'box') {
          const q = ctx.snap(p, e);
          if (!pts.length) { pts.push(q); edge = e.altKey ? null : ctx.edgeAt(q); ang = edge ? edge.ang : 0; dragFrom = q; }
          else { pts[1] = q; finish(); }
          v2.request(); return;
        }
        const q = ctx.snap(p, e, pts[pts.length - 1]);
        if (pts.length && mode === 'poly' && dist2(q, pts[0]) < 9 / v2.scale && pts.length >= 3) { finish(); return; }
        pts.push(q);
        if ((mode === 'rect' && pts.length === 3) || (mode === 'circle' && pts.length === 2) || (mode === 'line' && pts.length === 2) || (mode === 'points' && pts.length === (opts.n || 1))) finish();
        v2.request();
      },
      move(p, e) { cur = mode === 'box' ? ctx.snap(p, e) : ctx.snap(p, e, pts[pts.length - 1]); v2.request(); },
      up(p, e) {   // box: press, drag, release
        if (mode !== 'box' || !dragFrom || pts.length !== 1) return;
        const q = ctx.snap(p, e);
        if (dist2(q, dragFrom) * v2.scale > 6) { pts[1] = q; finish(); }
        dragFrom = null;
      },
      dbl() { if (mode === 'poly') { pts.pop(); if (pts.length >= 3) finish(); } },
      key(e) {
        if (mode === 'box') {
          const k = e.key.toLowerCase();
          if (k === 'q' || k === 'e') { ang += (k === 'q' ? 1 : -1) * (e.shiftKey ? 15 : 1) * Math.PI / 180; v2.request(); return true; }
          if (k === 'r') {   // next edge of the same roof outline, longest first
            const at = pts[0] || cur; if (!at) return true;
            const poly = (ctx._edges || []).filter(q => q.length > 2 && pip(at[0], at[1], q)).sort((x, y) => Math.abs(polyArea(x)) - Math.abs(polyArea(y)))[0];
            if (poly) {
              const dirs = [];
              for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length], l = dist2(a, b); if (l > 0.3) dirs.push({ l, a: ((Math.atan2(b[1] - a[1], b[0] - a[0]) % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2) }); }
              dirs.sort((x, y) => y.l - x.l);
              const uniq = dirs.filter((d, i) => dirs.findIndex(o => Math.abs(o.a - d.a) < 0.02 || Math.abs(Math.abs(o.a - d.a) - Math.PI / 2) < 0.02) === i);
              const curA = ((ang % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
              const ix = uniq.findIndex(d => Math.abs(d.a - curA) < 0.02 || Math.abs(Math.abs(d.a - curA) - Math.PI / 2) < 0.02);
              if (uniq.length) ang = uniq[(ix + 1) % uniq.length].a;
            }
            v2.request(); return true;
          }
          if (e.key === 'Backspace') { pts.length = 0; dragFrom = null; v2.request(); return true; }
          return false;
        }
        if (e.key === 'Enter' && mode === 'poly' && pts.length >= 3) { finish(); return true; }
        if (e.key === 'Backspace') { pts.pop(); v2.request(); return true; }
        return false;
      },
      draw(g, v) {
        let show = pts.slice();
        if (mode === 'rect') { if (pts.length === 2 && cur) show = rect3(pts[0], pts[1], cur); else if (cur) show.push(cur); }
        else if (mode === 'box') {
          // preview the alignment before the first click: the edge under the cursor
          if (!pts.length && cur) {
            const ed = v.mouse && ctx.edgeAt(cur);
            if (ed) { pathPoly(g, v, [ed.a, ed.b], false); g.strokeStyle = '#5ad1ff'; g.lineWidth = 3; g.stroke(); }
          }
          if (pts.length === 1 && edge) { pathPoly(g, v, [edge.a, edge.b], false); g.strokeStyle = '#5ad1ff'; g.lineWidth = 3; g.stroke(); }
          if (pts.length === 1 && cur) {
            show = alignedBox(pts[0], cur, ang);
            const [x, y] = v.w2s(cur[0], cur[1]);
            g.fillStyle = '#fff'; g.font = '12px sans-serif';
            g.fillText(`${fmt(dist2(show[0], show[1]), 2)} × ${fmt(dist2(show[1], show[2]), 2)} m`, x + 12, y + 18);
            pathPoly(g, v, show, true); g.fillStyle = 'rgba(255,208,74,.15)'; g.fill(); g.strokeStyle = '#ffd04a'; g.lineWidth = 2; g.stroke();
            show = [];
          }
        }
        else if (mode === 'circle') { if (pts.length === 1 && cur) show = circlePts(pts[0], dist2(pts[0], cur)); }
        else if (cur) show.push(cur);
        if (show.length) {
          pathPoly(g, v, show, mode === 'rect' || mode === 'circle' || (mode === 'poly' && show.length > 2));
          g.fillStyle = 'rgba(255,208,74,.15)'; if (mode !== 'line') g.fill();
          g.strokeStyle = '#ffd04a'; g.lineWidth = 2; g.stroke();
          for (const q of pts) { const [x, y] = v.w2s(q[0], q[1]); g.fillStyle = '#ffd04a'; g.fillRect(x - 3, y - 3, 6, 6); }
          if (cur && pts.length) { const a = pts[pts.length - 1], [x, y] = v.w2s(cur[0], cur[1]); g.fillStyle = '#fff'; g.font = '12px sans-serif'; g.fillText(fmt(dist2(a, cur), 2) + ' m', x + 12, y - 8); }
          if (mode === 'poly' && show.length > 2) { const [x, y] = v.w2s(...centroid(show)); g.fillStyle = '#fff'; g.fillText(fmt(Math.abs(polyArea(show)), 1) + ' m²', x, y); }
        }
        if (cur) { const [x, y] = v.w2s(cur[0], cur[1]); g.strokeStyle = '#fff'; g.lineWidth = 1; g.beginPath(); g.arc(x, y, 5, 0, 7); g.stroke(); }
      },
    };
    ctx.setTool(tool);
  };

  // default tool: select, drag to move formations / buildings / obstacles / blueprints
  function selectTool() {
    let drag = null;
    return {
      name: 'select',
      down(p, e) {
        if (e.button !== 0) return;
        const bpSel = ctx.sel?.kind === 'blueprint' ? ctx.selected() : null;
        let h = ctx.hit(p, ctx.modelSection ? ['building'] : undefined);
        if (bpSel) {   // a selected blueprint can be dragged where it is (Alt: even over other objects)
          const tf = bpSel.tf, c = Math.cos(tf.rot * Math.PI / 180), s = Math.sin(tf.rot * Math.PI / 180), dx = (p[0] - tf.tx) / tf.scale, dy = (p[1] - tf.ty) / tf.scale;
          const px = dx * c + dy * s, py = dx * s - dy * c;
          if ((!h || e.altKey) && px >= 0 && py >= 0 && px <= (bpSel.w || 1e9) && py <= (bpSel.h || 1e9)) h = { kind: 'blueprint', id: bpSel.id };
        }
        if (!h) { ctx.select(null); return; }
        if (!(ctx.sel && ctx.sel.kind === h.kind && ctx.sel.id === h.id)) ctx.select(h);
        else if (h.key !== ctx.sel.key) { ctx.sel.key = h.key; v2.request(); }
        if (['formation', 'building', 'obstacle', 'blueprint'].includes(h.kind) && ctx.step === 'plan' || (h.kind === 'obstacle' && ctx.step === 'surfaces')) {
          const o = ctx.selected();
          drag = { p0: p, h, orig: JSON.parse(JSON.stringify(o)), moved: false };
        }
      },
      move(p, e) {
        if (!drag) return;
        const dx = p[0] - drag.p0[0], dy = p[1] - drag.p0[1];
        if (!drag.moved && Math.hypot(dx, dy) * v2.scale < 4) return;
        drag.moved = true;
        const o = drag.orig;
        store.commit(P => {
          if (drag.h.kind === 'building') { const b = P.buildings.find(x => x.id === o.id); b.footprint = o.footprint.map(q => [q[0] + dx, q[1] + dy]); for (const c of P.buildings) if (c.parent === o.id) { const oc = drag.children?.[c.id] || (drag.children = drag.children || {}, drag.children[c.id] = c.footprint.map(q => q.slice())); c.footprint = oc.map(q => [q[0] + dx, q[1] + dy]); } }
          else if (drag.h.kind === 'blueprint') { const b = P.blueprints.find(x => x.id === o.id); b.tf.tx = o.tf.tx + dx; b.tf.ty = o.tf.ty + dy; }
          else if (drag.h.kind === 'formation') {
            const f = P.formations.find(x => x.id === o.id), S = store.surface(f.surface);
            if (!S) return;
            const a = xy2st(S, drag.p0[0], drag.p0[1]), b = xy2st(S, p[0], p[1]);
            f.shift = [(o.shift?.[0] || 0) + b[0] - a[0], (o.shift?.[1] || 0) + b[1] - a[1]];
          } else if (drag.h.kind === 'obstacle') {
            const ob = P.obstacles.find(x => x.id === o.id), S = store.surface(ob.surface);
            if (!S) return;
            const a = xy2st(S, drag.p0[0], drag.p0[1]), b = xy2st(S, p[0], p[1]);
            ob.st = o.st.map(q => [q[0] + b[0] - a[0], q[1] + b[1] - a[1]]);
          }
        }, '', { live: true, what: 'live' });
      },
      up() {
        if (drag?.moved) store.commit(() => {}, 'move');
        drag = null;
      },
      key(e) {
        // arrow keys nudge the selection (Shift = 10x)
        const k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
        if (!k || !ctx.sel || ctx.step !== 'plan') return false;
        const d = (e.shiftKey ? 1 : 0.1) * (ctx.sel.kind === 'blueprint' ? 1 : 1);
        const o = ctx.selected();
        if (!o) return false;
        store.commit(P => {
          if (ctx.sel.kind === 'building') { const b = P.buildings.find(x => x.id === o.id); b.footprint = b.footprint.map(q => [q[0] + k[0] * d, q[1] + k[1] * d]); }
          else if (ctx.sel.kind === 'blueprint') { const b = P.blueprints.find(x => x.id === o.id); b.tf.tx += k[0] * d; b.tf.ty += k[1] * d; }
          else if (ctx.sel.kind === 'formation') {
            const f = P.formations.find(x => x.id === o.id), S = store.surface(f.surface); if (!S) return;
            const c = st2xyz(S, [0, 0]), a = xy2st(S, c[0], c[1]), b = xy2st(S, c[0] + k[0] * d, c[1] + k[1] * d);
            f.shift = [(f.shift?.[0] || 0) + b[0] - a[0], (f.shift?.[1] || 0) + b[1] - a[1]];
          }
        }, 'nudge');
        return true;
      },
      pick3d: null,
    };
  }
  ctx.selectTool = selectTool;
  ctx.measureTool = () => {
    const pts = []; let cur = null;
    ctx.setTool({
      name: 'measure', hint: t('hint_measure'),
      down(p, e) { if (e.button === 0) { pts.push(ctx.snap(p, e, pts[pts.length - 1])); v2.request(); } },
      move(p, e) { cur = ctx.snap(p, e, pts[pts.length - 1]); v2.request(); },
      key(e) { if (e.key === 'Backspace') { pts.pop(); v2.request(); return true; } return false; },
      draw(g, v) {
        const all = cur ? [...pts, cur] : pts; if (!all.length) return;
        pathPoly(g, v, all, false); g.strokeStyle = '#5ad1ff'; g.lineWidth = 2; g.stroke();
        let tot = 0;
        for (let i = 1; i < all.length; i++) { const d = dist2(all[i - 1], all[i]); tot += d; const [x, y] = v.w2s((all[i - 1][0] + all[i][0]) / 2, (all[i - 1][1] + all[i][1]) / 2); g.fillStyle = '#fff'; g.font = '12px sans-serif'; g.fillText(fmt(d, 2) + ' m', x + 6, y - 6); }
        if (all.length > 2) { const [x, y] = v.w2s(...all[all.length - 1]); g.fillStyle = '#5ad1ff'; g.fillText('Σ ' + fmt(tot, 2) + ' m', x + 10, y + 16); }
      },
    });
  };

  v2.onPointer = (type, p, e) => {
    const tool = ctx.tool || selectTool();
    if (type === 'down') tool.down?.(p, e);
    else if (type === 'move') { tool.move?.(p, e); ctx.mouse = p; showCoords(p); }
    else if (type === 'up') tool.up?.(p, e);
    else if (type === 'dbl') tool.dbl?.(p, e);
  };
  const coordEl = el('div.legend', { hidden: true, style: { left: '10px', right: 'auto', bottom: '46px', fontFamily: 'var(--mono)' } }); s2.append(coordEl);
  const showCoords = (p) => { coordEl.hidden = false; coordEl.textContent = `x ${fmt(p[0], 2)}  y ${fmt(p[1], 2)} m`; };

  ctx.onKey = (e) => {
    if (ctx.tool?.key && ctx.tool.key(e)) { e.preventDefault(); return; }
    if (e.key === 'Escape') { if (ctx.tool && ctx.tool.name !== 'select') ctx.setTool(selectTool()); else ctx.select(null); return; }
    const k = e.key.toLowerCase();
    if (k === 'v') ctx.setTool(selectTool());
    else if (k === 'm') ctx.measureTool();
    else if (k === 'f') { if (ctx.mode === '2d') fitHome(); else ctx.v3?.fit(); }
    else if (k === 'tab') { e.preventDefault(); ctx.setMode(ctx.mode === '2d' ? '3d' : '2d'); }
    else panelMod?.onKey?.(ctx, e);
  };

  // ---------- toolbar ----------
  function renderToolbar() {
    toolbar.innerHTML = '';
    const tb = (label, title, on, fn, cls = '') => el('button.tool' + cls, { title, onclick: fn, class: on ? 'on' : '' }, label);
    toolbar.append(
      tb(t('v2d'), '2D (Tab)', ctx.mode === '2d', () => ctx.setMode('2d')),
      tb(t('v3d'), '3D (Tab)', ctx.mode === '3d', () => ctx.setMode('3d')),
      el('span.sep'),
      tb('↖', t('t_select'), !ctx.tool || ctx.tool.name === 'select', () => ctx.setTool(selectTool())),
      tb('📏', t('t_measure'), ctx.tool?.name === 'measure', () => { ctx.setMode('2d'); ctx.measureTool(); }),
      tb('⤢', t('t_fit'), false, () => ctx.mode === '2d' ? fitHome() : ctx.v3?.fit()),
    );
    const extra = panelMod?.tools?.(ctx) || [];
    if (extra.length) toolbar.append(el('span.sep'), ...extra);
  }
  ctx.toolButton = (label, title, name, fn) => el('button.tool', { title, onclick: fn, class: ctx.tool?.name === name ? 'on' : '' }, label);

  // ---------- go ----------
  ctx.syncBlueprints();
  ctx.setTool(selectTool());
  panelMod = await STEP_PANELS[stepId]();
  await panelMod.init?.(ctx);
  ctx.renderPanel();
  await ctx.setMode(ctx.mode);
  if (stepId === 'out' || stepId === 'sim') {}   // panels handle their own data loading

  return {
    canUndo: () => store.canUndo(), canRedo: () => store.canRedo(),
    undo: () => { store.undo(); }, redo: () => { store.redo(); },
    save: () => store.save().then(() => toast(t('saved'), 'ok', 1500)),
    toolActive: () => ctx.tool && ctx.tool.name !== 'select',
    onKey: (e) => ctx.onKey(e),
    relang: () => { ctx.renderPanel(); },
    unmount: async () => { ctx.destroyed = true; panelMod?.unmount?.(ctx); off(); await store.save(); v2.dispose(); ctx.v3?.dispose(); app.planCtx = null; },
  };
}
