// Yield and shading simulation (orchestration on the main thread, ray tracing and the hourly chain in workers).
import { get } from '../api.js';
import { buildingFaces } from './buildings.js';
import { st2xyz, sub, add, mul } from './geom.js';
import { surfaceCells, yearSunBins } from './yearmap.js';
import { polyTris } from './view3d.js';

const D2R = Math.PI / 180;
// 'Maker Name' without repeating a generic maker
export const label = (m) => (!m.maker || m.maker === 'Generic' || m.name.startsWith(m.maker) ? m.name : `${m.maker} ${m.name}`);

// Solar position (NOAA / Michalsky style, accuracy ~0.01° which is plenty for hourly yield) -> true azimuth, elevation
export function sunPos(t, lat, lon) {
  const n = t / 86400 + 2440587.5 - 2451545.0;
  const L = (280.460 + 0.9856474 * n) % 360, g = ((357.528 + 0.9856003 * n) % 360) * D2R;
  const lam = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * D2R, eps = (23.439 - 0.0000004 * n) * D2R;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam)), dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const gmst = ((18.697374558 + 24.06570982441908 * n) % 24 + 24) % 24;
  const ha = ((gmst + lon / 15) * 15 * D2R - ra);
  const phi = lat * D2R;
  let el = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(ha)) / D2R;
  const az = (Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(phi) - Math.sin(phi) * Math.cos(ha)) / D2R + 360) % 360;
  if (el > -1) el += 1.02 / Math.tan((el + 10.3 / (el + 5.11)) * D2R) / 60;   // refraction
  return { az, el };
}
// sun direction in the local grid frame (x east, y north, z up); convergence turns true north into grid north
export function sunVec(az, el, conv) {
  const a = (az - conv) * D2R, e = el * D2R;
  return [Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)];
}

const PEREZ = {
  F11: [-0.0083117, 0.1299457, 0.3296958, 0.5682053, 0.873028, 1.1326077, 1.0601591, 0.677747],
  F12: [0.5877285, 0.6825954, 0.4868735, 0.1874525, -0.3920403, -1.2367284, -1.5999137, -0.3272588],
  F13: [-0.0620636, -0.1513725, -0.2210958, -0.295129, -0.3616149, -0.4118494, -0.3589221, -0.2504286],
  F21: [-0.0596012, -0.0189325, 0.055414, 0.1088631, 0.2255647, 0.2877813, 0.2642124, 0.1561313],
  F22: [0.0721249, 0.065965, -0.0639588, -0.1519229, -0.4620442, -0.8230357, -1.127234, -1.3765031],
  F23: [-0.0220216, -0.0288748, -0.0260542, -0.0139754, 0.0012448, 0.0558651, 0.1310694, 0.2506212],
};
const EPS = [1.065, 1.23, 1.5, 1.95, 2.8, 4.5, 6.2];
export function perezF(dhi, dni, zen, doy) {
  if (dhi <= 0) return [0, 0];
  const Z = zen * D2R, I0 = 1367 * (1 + 0.033 * Math.cos(2 * Math.PI * doy / 365));
  const am = 1 / (Math.cos(Z) + 0.50572 * Math.pow(Math.max(0.1, 96.07995 - zen), -1.6364));
  const eps = ((dhi + dni) / dhi + 1.041 * Z ** 3) / (1 + 1.041 * Z ** 3);
  const delta = dhi * am / I0;
  let b = 0; while (b < 7 && eps >= EPS[b]) b++;
  return [Math.max(0, PEREZ.F11[b] + PEREZ.F12[b] * delta + PEREZ.F13[b] * Z), PEREZ.F21[b] + PEREZ.F22[b] * delta + PEREZ.F23[b] * Z];
}

// far horizon (true azimuth profile) -> elevation per grid azimuth degree
function horizonGrid(profile, conv) {
  if (!profile || !profile.length) return null;
  const P = profile.slice().sort((a, b) => a[0] - b[0]);
  const out = new Float32Array(360);
  for (let gaz = 0; gaz < 360; gaz++) {
    const az = ((gaz + conv) % 360 + 360) % 360;
    let i = P.findIndex(p => p[0] >= az); if (i < 0) i = 0;
    const b = P[i], a = P[(i - 1 + P.length) % P.length];
    const span = ((b[0] - a[0]) + 360) % 360 || 360, f = (((az - a[0]) + 360) % 360) / span;
    out[gaz] = a[1] + (b[1] - a[1]) * Math.min(1, Math.max(0, f));
  }
  return out;
}

export function prepareHours(w, lat, lon, conv, hor) {
  const n = w.time.length;
  const H = { t: new Float64Array(n), ghi: new Float32Array(n), dni: new Float32Array(n), dhi: new Float32Array(n), temp: new Float32Array(n), wind: new Float32Array(n),
    sx: new Float32Array(n), sy: new Float32Array(n), sz: new Float32Array(n), F1: new Float32Array(n), F2: new Float32Array(n), bin: new Int32Array(n), month: new Uint8Array(n) };
  const binMap = new Map(), dirs = [], cnt = [];
  for (let i = 0; i < n; i++) {
    const t = w.time[i];
    H.t[i] = t; H.temp[i] = w.temp[i]; H.wind[i] = Math.max(0.3, w.wind[i] ?? 1);
    const local = new Date((t + lon / 15 * 3600) * 1000);
    H.month[i] = local.getUTCMonth();
    const sp = sunPos(t, lat, lon);
    if (sp.el <= 0.5 || w.ghi[i] <= 0) { H.bin[i] = -1; continue; }
    const v = sunVec(sp.az, sp.el, conv);
    H.sx[i] = v[0]; H.sy[i] = v[1]; H.sz[i] = v[2];
    let ghi = w.ghi[i], dhi = Math.min(w.dhi[i], ghi), dni = w.dni[i];
    // consistency: closure GHI = DHI + DNI cos Z
    if (dni * v[2] > ghi - dhi + 50) dni = Math.max(0, (ghi - dhi) / Math.max(0.05, v[2]));
    H.ghi[i] = ghi; H.dhi[i] = dhi; H.dni[i] = dni;
    const doy = Math.floor((Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - Date.UTC(local.getUTCFullYear(), 0, 0)) / 864e5);
    const [F1, F2] = perezF(dhi, dni, 90 - sp.el, doy);
    H.F1[i] = F1; H.F2[i] = F2;
    // sun position bins (3° azimuth x 2° elevation) share one shading ray per sample point
    const key = Math.floor(sp.az / 3) * 100 + Math.floor(sp.el / 2);
    let b = binMap.get(key);
    if (b === undefined) { b = dirs.length; binMap.set(key, b); dirs.push([0, 0, 0]); cnt.push(0); }
    const wgt = dni + 1;
    dirs[b][0] += v[0] * wgt; dirs[b][1] += v[1] * wgt; dirs[b][2] += v[2] * wgt; cnt[b] += wgt;
    H.bin[i] = b;
  }
  const nb = dirs.length, dir = new Float32Array(nb * 3), blocked = new Uint8Array(nb);
  dirs.forEach((d, b) => {
    const l = Math.hypot(...d) || 1; dir.set([d[0] / l, d[1] / l, d[2] / l], b * 3);
    if (hor) { const gaz = ((Math.round(Math.atan2(d[0], d[1]) / D2R) % 360) + 360) % 360; if (Math.asin(d[2] / l) / D2R < hor[gaz]) blocked[b] = 1; }
  });
  return { hours: H, bins: { dir, blocked } };
}

// all triangles that can cast shadows, in local coordinates
// focus: points the scene must surround (default: the module corners); withModules: modules cast shadows too
export function sceneTriangles(ctx, mods, { focus = null, withModules = true } = {}) {
  const parts = [];
  let bb = [Infinity, Infinity, -Infinity, -Infinity];
  const grow = (c) => { bb[0] = Math.min(bb[0], c[0]); bb[1] = Math.min(bb[1], c[1]); bb[2] = Math.max(bb[2], c[0]); bb[3] = Math.max(bb[3], c[1]); };
  if (focus) focus.forEach(grow); else for (const m of mods) m.corners.forEach(grow);
  const R = 250; bb = [bb[0] - R, bb[1] - R, bb[2] + R, bb[3] + R];
  // photogrammetry model
  const root = ctx.v3?.g.model;
  if (root && ctx.store.plan.layers.model.visible !== false) {
    root.updateMatrixWorld(true);
    root.traverse(o => {
      if (!o.isMesh) return;
      const pos = o.geometry.attributes.position, idx = o.geometry.index, M = o.matrixWorld.elements;
      const nt = idx ? idx.count / 3 : pos.count / 3;
      const out = new Float32Array(nt * 9); let k = 0;
      const P = (i) => { const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i); const X = M[0] * x + M[4] * y + M[8] * z + M[12], Y = M[1] * x + M[5] * y + M[9] * z + M[13], Z = M[2] * x + M[6] * y + M[10] * z + M[14]; return [X, -Z, Y]; };
      for (let t = 0; t < nt; t++) {
        const a = P(idx ? idx.getX(t * 3) : t * 3), b = P(idx ? idx.getX(t * 3 + 1) : t * 3 + 1), c = P(idx ? idx.getX(t * 3 + 2) : t * 3 + 2);
        const cx = (a[0] + b[0] + c[0]) / 3, cy = (a[1] + b[1] + c[1]) / 3;
        if (cx < bb[0] || cx > bb[2] || cy < bb[1] || cy > bb[3]) continue;
        out.set(a, k); out.set(b, k + 3); out.set(c, k + 6); k += 9;
      }
      parts.push(out.subarray(0, k));
    });
  }
  const extra = [];
  for (const b of ctx.store.plan.buildings) for (const fc of buildingFaces(b)) { try { extra.push(...polyTris(fc.pts, fc.normal)); } catch (e) { /* degenerate */ } }
  for (const o of ctx.store.plan.obstacles) {
    const S = ctx.store.surface(o.surface); if (!S) continue;
    const n = S.normal[2] < 0 ? S.normal.map(x => -x) : S.normal, h = Math.max(0.05, o.height || 0);
    const P = o.st.map(p => st2xyz(S, p)), T = P.map(p => add(p, mul(n, h)));
    try { extra.push(...polyTris(T, n)); } catch (e) { /* degenerate */ }
    for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length], c = T[(i + 1) % P.length], d = T[i]; extra.push(...a, ...b, ...c, ...a, ...c, ...d); }
  }
  if (withModules) for (const m of mods) { const [a, b, c, d] = m.corners; extra.push(...a, ...b, ...c, ...a, ...c, ...d); }
  parts.push(new Float32Array(extra));
  const total = parts.reduce((s, p) => s + p.length, 0), tri = new Float32Array(total);
  let o = 0; for (const p of parts) { tri.set(p, o); o += p.length; }
  return tri;
}

// sample points per module: S substrings (bypass diodes) as stripes across the short side
function samplePoints(m, res) {
  const [c0, c1, , c3] = m.corners;
  const A = sub(c1, c0), L = sub(c3, c0);
  const portrait = (m.f.orient || m.mount.orient || 'portrait') === 'portrait';
  const short = portrait ? A : L, long = portrait ? L : A;
  if (res === 'fast') return { pts: [add(c0, add(mul(A, 0.5), mul(L, 0.5)))], subs: 1 };
  const S = 3, per = res === 'high' ? 4 : 2, pts = [];
  for (let s = 0; s < S; s++) for (let k = 0; k < per; k++) pts.push(add(c0, add(mul(short, (s + 0.5) / S), mul(long, (k + 0.5) / per))));
  return { pts, subs: S };
}

export function planSignature(ctx) {
  const P = ctx.store.plan;
  const s = JSON.stringify([P.formations, P.buildings, P.obstacles.map(o => [o.surface, o.st, o.height]), P.sim, P.inverters, P.library]);
  let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return String(h);
}

/* Run the full simulation. opts = plan.sim. Returns the results object stored in results.json. */
export async function simulate(ctx, onProgress = () => {}) {
  const P = ctx.store.plan, so = P.sim, fr = ctx.project.frame || {};
  const lat = fr.lat ?? ctx.project.location?.lat, lon = fr.lon ?? ctx.project.location?.lon;
  if (lat == null) throw new Error('no_location');
  const mods = ctx.allModules();
  if (!mods.length) throw new Error('no_modules');
  onProgress(2, 'weather');
  const w = await get(`/api/weather?lat=${lat}&lon=${lon}&source=${so.source}${so.year ? '&year=' + so.year : ''}`);
  let profile = null, horWarn = null;
  if (so.farHorizon) { try { profile = (await get(`/api/horizon?lat=${lat}&lon=${lon}`)).profile; } catch (e) { horWarn = 'horizon_failed'; } }
  const hor = horizonGrid(profile, ctx.conv);
  onProgress(8, 'sun');
  const { hours, bins } = prepareHours(w, lat, lon, ctx.conv, hor);
  // 3D scene with the model
  onProgress(10, 'scene');
  await ctx.ensure3D(); await ctx.modelReady;
  const tri = sceneTriangles(ctx, mods);
  const res = so.resolution || 'normal';
  const mdata = mods.map((m, i) => {
    const { pts, subs } = samplePoints(m, res);
    const n = m.cell.normal[2] < -1e-6 ? m.cell.normal.map(x => -x) : m.cell.normal;
    return { i, n, pts, subs, c: m.cell.center, pstc: m.mod.pstc, gamma: m.mod.gamma ?? -0.3, u0: m.mount.u0 ?? 25, u1: m.mount.u1 ?? 6.84, area: m.mod.w * m.mod.h / 1e6 };
  });
  const nW = Math.max(1, Math.min((navigator.hardwareConcurrency || 4) - 1, tri.length > 9e6 ? 3 : 6, Math.ceil(mdata.length / 20)));
  const chunks = Array.from({ length: nW }, () => []);
  mdata.forEach((m, i) => chunks[i % nW].push(m));
  let done = 0;
  const t0 = performance.now();
  const workers = chunks.map(() => new Worker(new URL('./simworker.js', import.meta.url)));
  ctx._simWorkers = workers;
  const outs = await Promise.all(workers.map((wk, k) => new Promise((resolve, reject) => {
    wk.onmessage = (ev) => {
      const m = ev.data;
      if (m.type === 'built') wk.postMessage({ type: 'run', mods: chunks[k], bins, hours, opts: { albedo: so.albedo ?? 0.2, horizon: hor, skyRays: res === 'fast' ? 48 : res === 'high' ? 192 : 96 } });
      else if (m.type === 'progress') { done += 25; onProgress(12 + 80 * Math.min(1, done / mdata.length), 'shading'); }
      else if (m.type === 'result') { resolve(m.res); wk.terminate(); }
      else if (m.type === 'error') { reject(new Error(m.error)); wk.terminate(); }
    };
    wk.onerror = (e) => { reject(new Error(e.message || 'worker failed')); wk.terminate(); };
    wk.postMessage({ type: 'scene', tri: tri.slice() });
  })));
  ctx._simWorkers = null;
  onProgress(94, 'losses');
  return assemble(ctx, mods, outs, w, hours, so, { profile: !!profile, horWarn, seconds: (performance.now() - t0) / 1000, triangles: tri.length / 9, res, lat, lon });
}
export function cancelSimulation(ctx) { (ctx._simWorkers || []).forEach(w => w.terminate()); ctx._simWorkers = null; }

function assemble(ctx, mods, outs, w, hours, so, meta) {
  const P = ctx.store.plan, nH = hours.t.length;
  const dcH = new Float64Array(nH), monthlyDC = new Float64Array(12);
  const tot = { poaNom: 0, poaFar: 0, poaShaded: 0, eff: 0, dcStc: 0, lowlight: 0, dc: 0 };
  const perMod = new Array(mods.length);
  for (const o of outs) {
    for (let h = 0; h < nH; h++) dcH[h] += o.hourlyDC[h];
    for (let k = 0; k < 12; k++) monthlyDC[k] += o.monthly[k];
    for (const k of Object.keys(tot)) tot[k] += o.tot[k];
    for (const m of o.mods) perMod[m.i] = m;
  }
  // DC system losses (multiplicative)
  const dcFactor = (1 - so.soiling / 100) * (1 - so.lid / 100) * (1 - so.mismatch / 100) * (1 - so.dcWiring / 100);
  // inverters: Euro efficiency and clipping at the total AC rating
  const inv = (P.inverters || []).map(i => ({ ...ctx.store.inverterTypes().find(x => x.id === i.type), count: i.count || 1 })).filter(i => i.pac);
  const pacTot = inv.reduce((s, i) => s + i.pac * i.count, 0);
  const eta = inv.length ? inv.reduce((s, i) => s + i.etaEu * i.pac * i.count, 0) / pacTot / 100 : 0.98;
  let acRaw = 0, ac = 0;
  const monthlyAC = new Float64Array(12);
  for (let h = 0; h < nH; h++) {
    const p = dcH[h] * dcFactor * eta;           // Wh in this hour = W average
    acRaw += p;
    const pc = pacTot ? Math.min(p, pacTot) : p;
    ac += pc;
    monthlyAC[hours.month[h]] += pc;
  }
  acRaw /= 1000; ac /= 1000;
  const acFactor = (1 - so.acWiring / 100) * (so.availability / 100);
  const eAC = ac * acFactor;
  const kwp = mods.reduce((s, m) => s + m.mod.pstc, 0) / 1000;
  const dcSys = tot.dc * dcFactor;
  const L = (key, kwh) => ({ key, kwh, pct: tot.poaNom ? kwh / tot.poaNom * 100 : 0 });
  const losses = [
    { key: 'nominal', kwh: tot.poaNom, pct: 100 },
    L('far_horizon', tot.poaNom - tot.poaFar),
    L('near_shading', tot.poaFar - tot.poaShaded),
    L('iam_bypass', tot.poaShaded - tot.eff),
    L('low_light', tot.dcStc - tot.lowlight),
    L('temperature', tot.lowlight - tot.dc),
    L('dc_system', tot.dc - dcSys),
    L('inverter', dcSys - acRaw),
    L('clipping', acRaw - ac),
    L('ac_system', ac - eAC),
    { key: 'ac', kwh: eAC, pct: tot.poaNom ? eAC / tot.poaNom * 100 : 0 },
  ];
  const ratio = tot.dc ? eAC / tot.dc : 0;
  // per formation
  const forms = [];
  for (const f of P.formations) {
    const idx = mods.map((m, i) => (m.fid === f.id ? i : -1)).filter(i => i >= 0);
    if (!idx.length) continue;
    const S = ctx.store.surface(f.surface), mod = ctx.store.module(f.module), mount = ctx.store.mount(f.mount);
    const fk = idx.reduce((s, i) => s + mods[i].mod.pstc, 0) / 1000;
    const dc = idx.reduce((s, i) => s + perMod[i].dc, 0), pn = idx.reduce((s, i) => s + perMod[i].poaNom * mods[i].mod.pstc, 0), ps = idx.reduce((s, i) => s + perMod[i].poaSh * mods[i].mod.pstc, 0);
    const c0 = mods[idx[0]].cell;
    forms.push({ id: f.id, name: f.name, surface: S?.name || '', mount: label(mount), module: label(mod), count: idx.length, kwp: fk,
      tilt: c0.tilt, azimuth: c0.az, annual_kwh: dc * ratio, specific: fk ? dc * ratio / fk : 0, shading_pct: pn ? (1 - ps / pn) * 100 : 0 });
  }
  const modules = {};
  mods.forEach((m, i) => { (modules[m.fid] = modules[m.fid] || {})[m.key] = [Math.round(perMod[i].poaSh), Math.round(perMod[i].shade * 1000) / 10]; });
  const ghi = w.ghi.reduce((s, x) => s + x, 0) / 1000, temp = w.temp.reduce((s, x) => s + x, 0) / w.temp.length;
  const area = mods.reduce((s, m) => s + m.mod.w * m.mod.h / 1e6, 0);
  return {
    version: 1, date: new Date().toISOString(), sig: planSignature(ctx),
    weather: { label: w.label, source: w.source, ghi_kwh: ghi, temp_mean: temp, horizon: meta.profile },
    summary: { kwp, modules: mods.length, annual_kwh: eAC, specific: kwp ? eAC / kwp : 0, pr: tot.poaNom ? eAC / tot.poaNom : 0, shading_pct: tot.poaNom ? (1 - tot.poaShaded / tot.poaNom) * 100 : 0, area_m2: area, dc_ac: pacTot ? kwp * 1000 / pacTot : null, poa_kwh_m2: tot.poaNom / kwp },
    monthly: Array.from(monthlyAC, x => x / 1000 * acFactor),
    formations: forms, losses, modules, meta,
  };
}

/* ---------------- yearly shading map ----------------
   Instead of the shadow at one date and time, this shows for every spot on the roof (and other surfaces) how much
   of the sunlight of a whole year is lost to shadows: the year's weather hours are grouped into sun-position bins,
   each bin's beam energy is ray traced against the 3D scene and diffuse light is reduced by the visible sky. */

export function mapSignature(ctx) {
  const P = ctx.store.plan, so = P.sim;
  const s = JSON.stringify([P.surfaces, P.buildings, P.obstacles.map(o => [o.surface, o.st, o.height]), so.source, so.year, so.farHorizon, so.albedo, P.layers?.model?.visible]);
  let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return String(h);
}

export async function yearShadingMap(ctx, onProgress = () => {}) {
  const P = ctx.store.plan, so = P.sim, fr = ctx.project.frame || {};
  const lat = fr.lat ?? ctx.project.location?.lat, lon = fr.lon ?? ctx.project.location?.lon;
  if (lat == null) throw new Error('no_location');
  const surfs = ctx.store.surfaces(ctx.conv).filter(S => !(S.planned && S.kind === 'wall'));   // walls of drawn buildings only clutter the map
  const { cells, spacing } = surfaceCells(surfs, (sid) => ctx.store.obstaclesOf(sid));
  if (!cells.length) throw new Error('no_surfaces');
  onProgress(2, 'weather');
  const w = await get(`/api/weather?lat=${lat}&lon=${lon}&source=${so.source}${so.year ? '&year=' + so.year : ''}`);
  let profile = null, horWarn = null;
  if (so.farHorizon) { try { profile = (await get(`/api/horizon?lat=${lat}&lon=${lon}`)).profile; } catch (e) { horWarn = 'horizon_failed'; } }
  const hor = horizonGrid(profile, ctx.conv);
  onProgress(8, 'sun');
  const { hours } = prepareHours(w, lat, lon, ctx.conv, hor);
  const { sun, diffuse, ghi } = yearSunBins(hours, hor);
  onProgress(10, 'scene');
  await ctx.ensure3D(); await ctx.modelReady;
  const tri = sceneTriangles(ctx, ctx.allModules(), { focus: cells.map(c => c.p), withModules: false });
  const n = cells.length;
  const nW = Math.max(1, Math.min((navigator.hardwareConcurrency || 4) - 1, tri.length > 9e6 ? 3 : 6, Math.ceil(n / 400)));
  const ranges = Array.from({ length: nW }, (_, k) => [Math.floor(n * k / nW), Math.floor(n * (k + 1) / nW)]);
  let done = 0;
  const t0 = performance.now();
  const workers = ranges.map(() => new Worker(new URL('./simworker.js', import.meta.url)));
  ctx._simWorkers = workers;
  const outs = await Promise.all(workers.map((wk, k) => new Promise((resolve, reject) => {
    const [a, b] = ranges[k], pos = new Float32Array((b - a) * 3), nrm = new Float32Array((b - a) * 3);
    for (let i = a; i < b; i++) { pos.set(cells[i].p, (i - a) * 3); nrm.set(cells[i].n, (i - a) * 3); }
    wk.onmessage = (ev) => {
      const m = ev.data;
      if (m.type === 'built') wk.postMessage({ type: 'map', pos, nrm, sun, diffuse, ground: ghi * (so.albedo ?? 0.2), opts: { horizon: hor, skyRays: 64 } });
      else if (m.type === 'progress') { done += m.done; onProgress(12 + 86 * Math.min(1, done / n), 'shading'); }
      else if (m.type === 'result') { resolve(m.res); wk.terminate(); }
      else if (m.type === 'error') { reject(new Error(m.error)); wk.terminate(); }
    };
    wk.onerror = (e) => { reject(new Error(e.message || 'worker failed')); wk.terminate(); };
    wk.postMessage({ type: 'scene', tri: tri.slice() });
  })));
  ctx._simWorkers = null;
  ranges.forEach(([a], k) => { const o = outs[k]; for (let i = 0; i < o.shade.length; i++) { cells[a + i].shade = o.shade[i]; cells[a + i].irr = o.irr[i]; } });
  // per surface: area-weighted means (all cells have the same size)
  const per = new Map();
  for (const c of cells) { const s = per.get(c.sid) || { n: 0, shade: 0, irr: 0 }; s.n++; s.shade += c.shade; s.irr += c.irr; per.set(c.sid, s); }
  const surfaces = [...per].map(([sid, s]) => { const S = ctx.store.surface(sid); return { id: sid, name: S?.name || sid, cls: S?.cls, area: s.n * spacing * spacing, shade_pct: s.shade / s.n * 100, irr: s.irr / s.n }; });
  return { sig: mapSignature(ctx), cells, spacing, surfaces, weather: { label: w.label, ghi_kwh: ghi / 1000 }, meta: { horWarn, seconds: (performance.now() - t0) / 1000, bins: sun.beam.length, triangles: tri.length / 9 } };
}
