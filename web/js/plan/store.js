// Plan state with undo/redo and autosave. Everything the planner edits lives in one JSON document
// (plan.json on the server); every change goes through commit() so Ctrl+Z works across all tools.
import { get, put } from '../api.js';
import { MODULES, MOUNTS, MODULE_TEMPLATES, INVERTERS } from './data.js';
import { buildingFaces, topOf } from './buildings.js';
import { xyz2st, planeBasis, norm, surfaceTiltAz, uid, polyArea } from './geom.js';

export const PLAN_VERSION = 1;

export function emptyPlan() {
  return {
    version: PLAN_VERSION, surfaces: [], buildings: [], blueprints: [], obstacles: [], formations: [], inverters: [],
    layers: { ortho: { visible: true, opacity: 1 }, basemap: { visible: true, opacity: 1 }, model: { visible: true, opacity: 1 },
      surfaces: { visible: true, opacity: 0.45 }, buildings: { visible: true, opacity: 1 }, modules: { visible: true, opacity: 1 } },
    sim: { source: 'pvgis_tmy', year: null, albedo: 0.2, soiling: 2, mismatch: 1.5, dcWiring: 1.5, acWiring: 0.5, availability: 99, degradation: 0, lid: 1, farHorizon: true, resolution: 'normal' },
    library: { modules: [], mounts: [] },
    defaults: { module: 'trina-neg9r28-445', mount: { roof: 'k2-crossrail', flat_roof: 'k2-sdome610', facade: 'gen-facade', field: 'gen-field-south', paved: 'gen-field-south' } },
    notes: '',
  };
}

export class PlanStore {
  constructor(pid) {
    this.pid = pid; this.plan = emptyPlan(); this.hist = []; this.pos = -1; this.listeners = new Set();
    this._saveT = null; this.dirty = false; this.globalLib = { modules: [], mounts: [] };
  }
  async load() {
    const p = await get(`/api/projects/${this.pid}/plan`);
    try { this.globalLib = await get('/api/library'); } catch (e) { /* offline */ }
    this.plan = migrate(p && p.version ? p : emptyPlan());
    this.hist = [JSON.stringify(this.plan)]; this.pos = 0;
    this.emit('load');
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(what) { this._cache = null; this.listeners.forEach(f => f(what)); }
  // apply a change; label for the history; skipHistory for live drags (commit at the end)
  commit(fn, label = '', opts = {}) {
    fn(this.plan);
    this._cache = null;
    if (!opts.live) {
      const s = JSON.stringify(this.plan);
      if (s !== this.hist[this.pos]) { this.hist.splice(this.pos + 1); this.hist.push(s); this.pos = this.hist.length - 1; if (this.hist.length > 150) { this.hist.shift(); this.pos--; } }
      this.scheduleSave();
    }
    this.emit(opts.what || 'change');
  }
  canUndo() { return this.pos > 0; }
  canRedo() { return this.pos < this.hist.length - 1; }
  undo() { if (!this.canUndo()) return; this.plan = JSON.parse(this.hist[--this.pos]); this.scheduleSave(); this.emit('history'); }
  redo() { if (!this.canRedo()) return; this.plan = JSON.parse(this.hist[++this.pos]); this.scheduleSave(); this.emit('history'); }
  scheduleSave() { this.dirty = true; clearTimeout(this._saveT); this._saveT = setTimeout(() => this.save(), 1200); }
  async save() {
    clearTimeout(this._saveT);
    if (!this.dirty) return;
    this.dirty = false;
    try { const r = await put(`/api/projects/${this.pid}/plan`, this.plan); this.lastSaved = r.saved; this.emit('saved'); } catch (e) { this.dirty = true; console.error(e); }
  }

  // ---- lookups ----
  modules() { return [...MODULES, ...(this.globalLib.modules || []), ...(this.plan.library.modules || []).filter(m => !(this.globalLib.modules || []).some(g => g.id === m.id))]; }
  mounts() { return [...MOUNTS, ...(this.globalLib.mounts || []), ...(this.plan.library.mounts || []).filter(m => !(this.globalLib.mounts || []).some(g => g.id === m.id))]; }
  module(id) { return this.modules().find(m => m.id === id) || MODULE_TEMPLATES.find(m => m.id === id) || MODULES[0]; }
  mount(id) { return this.mounts().find(m => m.id === id) || MOUNTS[0]; }
  inverterTypes() { return INVERTERS; }

  // All plannable surfaces: detected/manual ones plus faces of planned buildings. Cached until the next change.
  surfaces(convergence = 0) {
    if (this._cache) return this._cache;
    const out = [];
    for (const s of this.plan.surfaces) if (!s.deleted) out.push(prepSurface(s));
    for (const b of this.plan.buildings) {
      buildingFaces(b).forEach((fc, k) => {
        if (fc.kind === 'parapet') return;
        const n = fc.normal, { u, v } = planeBasis(n);
        const o = fc.pts.reduce((a, p) => [a[0] + p[0] / fc.pts.length, a[1] + p[1] / fc.pts.length, a[2] + p[2] / fc.pts.length], [0, 0, 0]);
        const ta = surfaceTiltAz(n, convergence);
        const cls = fc.kind === 'wall' ? 'facade' : (ta.tilt < 7 ? 'flat_roof' : 'roof');
        out.push(prepSurface({ id: `b:${b.id}:${k}`, building: b.id, planned: true, cls, name: (b.name || 'B') + ' ' + (k + 1), normal: n, origin: o, u, v, outline: fc.pts, holes: [], tilt: ta.tilt, azimuth: ta.az, kind: fc.kind }));
      });
    }
    const map = new Map(out.map(s => [s.id, s]));
    this._cache = Object.assign(out, { byId: map });
    return this._cache;
  }
  surface(id) { return this.surfaces().byId.get(id); }
  obstaclesOf(sid) { return this.plan.obstacles.filter(o => o.surface === sid); }
}

export function prepSurface(s) {
  const S = Object.assign({}, s);
  S.st = s.outline.map(p => xyz2st(S, p));
  if (polyArea(S.st) < 0) S.st.reverse();
  S.holesSt = (s.holes || []).map(h => h.map(p => xyz2st(S, p)));
  S.area = Math.abs(polyArea(S.st)) - S.holesSt.reduce((a, h) => a + Math.abs(polyArea(h)), 0);
  return S;
}

// Detected surfaces from the server -> plan surfaces (+ obstacles converted to surface coordinates)
// surface name prefixes (formations use F1, F2, ...)
export const PREFIX = { roof: 'R', flat_roof: 'FR', facade: 'FA', field: 'A', paved: 'P', other: 'X' };

export function importDetected(plan, segs, replaceAuto = true) {
  if (replaceAuto) {
    const keep = new Set(plan.formations.map(f => f.surface));
    plan.surfaces = plan.surfaces.filter(s => s.source !== 'auto' || keep.has(s.id));
    plan.obstacles = plan.obstacles.filter(o => o.source !== 'auto' || keep.has(o.surface));
  }
  for (const s of segs) {
    const surf = { id: s.id, cls: s.cls, source: s.source || 'auto', name: '', normal: s.normal, origin: s.origin, u: s.u, v: s.v, outline: s.outline, holes: s.holes || [], tilt: s.tilt, azimuth: s.azimuth, area: s.area, terrain: !!s.terrain, building: s.building };
    plan.surfaces.push(surf);
    for (const o of s.obstacles || []) {
      const st = o.outline_xy.map(([x, y]) => {
        const n = s.normal, z = s.origin[2] - (n[0] * (x - s.origin[0]) + n[1] * (y - s.origin[1])) / (Math.abs(n[2]) > 1e-6 ? n[2] : 1e-6);
        return xyz2st(surf, [x, y, z]);
      });
      plan.obstacles.push({ id: uid('o'), surface: s.id, st, height: o.height, source: 'auto', kind: 'detected' });
    }
  }
  // name surfaces by class
  const cnt = {};
  for (const s of plan.surfaces) if (s.name) { const m = s.name.match(/^([A-Z]+)(\d+)$/); if (m && m[1] === PREFIX[s.cls]) cnt[s.cls] = Math.max(cnt[s.cls] || 0, +m[2]); }
  for (const s of plan.surfaces) if (!s.name) { cnt[s.cls] = (cnt[s.cls] || 0) + 1; s.name = `${PREFIX[s.cls] || 'X'}${cnt[s.cls]}`; }
}

export function migrate(p) {
  const e = emptyPlan();
  for (const k of Object.keys(e)) if (p[k] === undefined) p[k] = e[k];
  p.layers = Object.assign({}, e.layers, p.layers);
  p.sim = Object.assign({}, e.sim, p.sim);
  p.defaults = Object.assign({}, e.defaults, p.defaults);
  p.library = Object.assign({ modules: [], mounts: [] }, p.library);
  return p;
}
