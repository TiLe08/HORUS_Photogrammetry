// Module layout engine. A formation fills zones on one surface with modules according to its mounting system.
// Coordinates: surface plane (s, t) with basis u (horizontal), v (up the slope / up the facade), see geom.js.
import { D2R, st2xyz, xyz2st, dot, add, mul, norm, cross, insideWithGap, polyPolyDist, bbox, pip, prepZone, insideZone, clearOf, polyArea } from './geom.js';

export function moduleDims(mod, orient) {
  const a = mod.w / 1000, b = mod.h / 1000;          // short, long side in m
  return orient === 'landscape' ? { across: b, along: a } : { across: a, along: b };   // across = along the row, along = up the slope
}

export function autoRowGap(slopeLen, tilt, shadeAngle) {
  const h = slopeLen * Math.sin(tilt * D2R);
  return h / Math.tan(Math.max(5, shadeAngle) * D2R);
}
export function defaultShadeAngle(lat) { return Math.max(10, 90 - Math.abs(lat) - 23.44); }

// Resolve the effective parameters of a formation (formation overrides on top of the mount preset)
export function params(f, mount, mod) {
  const p = Object.assign({ tilt: 0, standoff: 0.1, colGap: 0.02, rowGap: 0.02, ridgeGap: 0.05, edgeGap: 0.3, modulesHigh: 1, orient: 'portrait' }, mount);
  for (const k of ['tilt', 'standoff', 'colGap', 'rowGap', 'ridgeGap', 'edgeGap', 'modulesHigh', 'orient', 'modulesWide', 'tableGap', 'rowsPerBlock', 'blockGap']) if (f[k] !== undefined && f[k] !== null && f[k] !== '') p[k] = f[k];
  p.type = mount.type; p.obstacleGap = f.obstacleGap ?? 0.3; p.angle = f.angle || 0; p.azimuth = f.azimuth ?? 180;
  p.shadeAngle = f.shadeAngle ?? 15; p.mod = mod;
  return p;
}

/* Positions along one grid axis with an extra gap after every `every` modules (or table rows).
   `gap` is the full width of that gap, replacing the normal spacing `normal` at block borders.
   pos(i) = start of module i; pos.range(lo, hi) = index range that covers [lo, hi]. */
export function blockAxis(start, pitch, every, gap, normal) {
  const n = every > 0 ? Math.round(every) : 0, extra = n ? (+gap || 0) - (+normal || 0) : 0;
  const pos = (i) => start + i * pitch + (n ? Math.floor(i / n) * extra : 0);
  const pmin = Math.max(1e-3, pitch + (n ? Math.min(0, extra) / n : 0)), pmax = pitch + (n ? Math.max(0, extra) / n : 0);
  pos.range = (lo, hi) => [Math.floor((lo - start) / (lo < start ? pmin : pmax)) - 1 - n, Math.ceil((hi - start) / (hi > start ? pmin : pmax)) + 1 + n];
  return pos;
}

/* layout(surface, formation, mount, module, opts)
   surface: {origin,u,v,normal, st:[[s,t]...], holesSt:[...], terrain:bool}
   opts: {obstacles: [{st:[[s,t]..]}], heightFn(x,y) for terrain, convergence}
   returns {cells:[{key,i,j,k,e,corners:[[x,y,z]x4], st:[[s,t]x4], center, normal, tilt, az}], all: count incl. removed} */
export function layout(S, f, mount, mod, opts = {}) {
  const P = params(f, mount, mod);
  const zones = (f.zones && f.zones.length) ? f.zones : [S.st];
  const removed = new Set(f.removed || []);
  const obst = (opts.obstacles || []).map(o => o.st).concat(S.holesSt || []);
  const { across, along } = moduleDims(mod, P.orient);
  const cells = [];
  let total = 0, anchorOut = null, pitchOut = null, rowGapOut = P.rowGap;
  const Z = zones.map(z => prepZone(z, Math.max(1, Math.sqrt(Math.abs(polyArea(z)) / Math.max(4, z.length)))));
  const obb = obst.map(o => bbox(o));
  const ok = (rect) => Z.some(z => insideZone(z, rect, P.edgeGap)) && obst.every((o, i) => clearOf(rect, o, P.obstacleGap, obb[i]));

  if (P.type === 'parallel') {
    const ph = P.angle * D2R, a = [Math.cos(ph), Math.sin(ph)], b = [-Math.sin(ph), Math.cos(ph)];
    const toG = (p) => [p[0] * a[0] + p[1] * a[1], p[0] * b[0] + p[1] * b[1]];
    const fromG = (g) => [g[0] * a[0] + g[1] * b[0], g[0] * a[1] + g[1] * b[1]];
    const [g0, h0, g1, h1] = bbox(zones.flat().map(toG));
    const sh = f.shift ? toG(f.shift) : [0, 0];
    if (f.gshift) { sh[0] += f.gshift[0]; sh[1] += f.gshift[1]; }
    const anchor = f.anchor || [g0 + P.edgeGap + sh[0], h0 + P.edgeGap + sh[1]];
    anchorOut = anchor;
    const pa = across + P.colGap, pb = along + P.rowGap;
    const xOf = blockAxis(anchor[0], pa, P.modulesWide, P.tableGap ?? 0.3, P.colGap);
    const yOf = blockAxis(anchor[1], pb, P.rowsPerBlock, P.blockGap ?? 0.3, P.rowGap);
    const [iMin, iMax] = xOf.range(g0, g1), [jMin, jMax] = yOf.range(h0, h1);
    const n = S.normal;
    for (let j = jMin; j <= jMax; j++) for (let i = iMin; i <= iMax; i++) {
      const x0 = xOf(i), y0 = yOf(j);
      if (x0 + across < g0 || x0 > g1) continue;
      const rect = [[x0, y0], [x0 + across, y0], [x0 + across, y0 + along], [x0, y0 + along]].map(fromG);
      if (!ok(rect)) continue;
      total++;
      const key = `${i}_${j}`;
      if (removed.has(key)) continue;
      const corners = rect.map(q => add(st2xyz(S, q), mul(n, P.standoff)));
      cells.push({ key, i, j, k: 0, st: rect, corners, normal: n });
    }
  } else {
    // tilted tables on (near) horizontal surfaces; facing azimuth in grid degrees
    const az = (P.type === 'eastwest' ? (f.azimuth ?? 90) : P.azimuth) * D2R;
    const F3 = [Math.sin(az), Math.cos(az), 0];
    const fs = norm([dot(F3, S.u), dot(F3, S.v)]);          // facing direction in st
    const rs = [fs[1], -fs[0]];                               // along the row
    const qs = [-fs[0], -fs[1]];                              // backwards
    const toG = (p) => [p[0] * rs[0] + p[1] * rs[1], p[0] * qs[0] + p[1] * qs[1]];
    const fromG = (g) => [g[0] * rs[0] + g[1] * qs[0], g[0] * rs[1] + g[1] * qs[1]];
    const t = P.tilt * D2R, ct = Math.cos(t), stt = Math.sin(t);
    const nH = Math.max(1, P.modulesHigh | 0), gIn = 0.02;
    const Ls = nH * along + (nH - 1) * gIn, dp = Ls * ct;
    const rowGap = P.rowGap === 'auto' ? autoRowGap(Ls, P.tilt, P.shadeAngle) : +P.rowGap;
    const ew = P.type === 'eastwest';
    const depth = ew ? 2 * dp + P.ridgeGap : dp;
    const pitch = depth + rowGap;
    pitchOut = pitch; rowGapOut = rowGap;
    const [g0, h0, g1, h1] = bbox(zones.flat().map(toG));
    const sh = f.shift ? toG(f.shift) : [0, 0];
    if (f.gshift) { sh[0] += f.gshift[0]; sh[1] += f.gshift[1]; }
    const anchor = f.anchor || [g0 + P.edgeGap + sh[0], h0 + P.edgeGap + sh[1]];
    anchorOut = anchor;
    const pa = across + P.colGap;
    const xOf = blockAxis(anchor[0], pa, P.modulesWide, P.tableGap ?? 0.5, P.colGap);
    // at a block border the clear distance between tables is blockGap, never less than the normal row gap
    const qOf = blockAxis(anchor[1], pitch, P.rowsPerBlock, Math.max(rowGap, P.blockGap ?? rowGap + 1), rowGap);
    const [iMin, iMax] = xOf.range(g0, g1), [jMin, jMax] = qOf.range(h0, h1);
    const up = S.normal[2] > 0 ? S.normal : mul(S.normal, -1);
    const sides = ew ? [0, 1] : [0];
    for (let j = jMin; j <= jMax; j++) {
      const q0 = qOf(j);
      for (let i = iMin; i <= iMax; i++) {
        const x0 = xOf(i);
        if (x0 + across < g0 || x0 > g1) continue;
        // base height for terrain: one height per table (tables are straight)
        let base = null;
        if (opts.heightFn) { const c = st2xyz(S, fromG([x0 + across / 2, q0 + depth / 2])); base = opts.heightFn(c[0], c[1]); }
        for (const e of sides) for (let k = 0; k < nH; k++) {
          let qa, qb, za, zb;
          const s0 = k * (along + gIn);
          if (e === 0) { qa = q0 + s0 * ct; qb = qa + along * ct; za = s0 * stt; zb = za + along * stt; }
          else { qa = q0 + depth - s0 * ct; qb = qa - along * ct; za = s0 * stt; zb = za + along * stt; }
          const foot = [[x0, qa], [x0 + across, qa], [x0 + across, qb], [x0, qb]].map(fromG);
          if (!ok(foot)) continue;
          total++;
          const key = ew ? `${i}_${j}_${k}_${e}` : `${i}_${j}_${k}`;
          if (removed.has(key)) continue;
          const zz = [za, za, zb, zb];
          const corners = foot.map((q, m) => {
            const p = st2xyz(S, q);
            if (base !== null) return [p[0], p[1], base + P.standoff + zz[m]];
            return add(p, mul(up, P.standoff + zz[m]));
          });
          const face = e === 0 ? F3 : mul(F3, -1);
          const normal = norm(add(mul([0, 0, 1], ct), mul(face, stt)));
          cells.push({ key, i, j, k, e, st: foot, corners, normal });
        }
      }
    }
  }
  // order rows front to back for target power trimming
  if (f.targetKwp > 0) {
    const maxN = Math.floor(f.targetKwp * 1000 / mod.pstc);
    cells.sort((a, b) => a.j - b.j || a.i - b.i || a.k - b.k);
    cells.length = Math.min(cells.length, maxN);
  }
  for (const c of cells) {
    c.center = c.corners.reduce((s, p) => add(s, p), [0, 0, 0]).map(x => x / 4);
    const n = c.normal;
    c.tilt = Math.acos(Math.min(1, Math.abs(n[2]))) / D2R;
    c.az = c.tilt < 0.5 ? 180 : ((Math.atan2(n[0], n[1]) / D2R + (opts.convergence || 0)) % 360 + 360) % 360;
  }
  return { cells, total, params: P, anchor: anchorOut, pitch: pitchOut, rowGap: rowGapOut };
}

// Best grid offset (most modules) like PV*SOL's automatic placement: tries n x n sub-pitch offsets.
export function optimizeOffset(S, f, mount, mod, opts = {}, n = 4) {
  const P = params(f, mount, mod), { across, along } = moduleDims(mod, P.orient);
  const pa = across + P.colGap;
  let pb = along + P.rowGap;
  if (P.type !== 'parallel') { const L = layout(S, Object.assign({}, f, { gshift: [0, 0], removed: [], targetKwp: 0 }), mount, mod, opts); pb = L.pitch || pb; }
  let best = null;
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
    const g = [a * pa / n, b * pb / n];
    const L = layout(S, Object.assign({}, f, { gshift: g, removed: [], targetKwp: 0 }), mount, mod, opts);
    if (!best || L.cells.length > best.n) best = { n: L.cells.length, g };
  }
  return best ? best.g : [0, 0];
}

// grid key of the cell containing a surface point (for click-to-toggle on removed cells)
export function cellAt(cellsAll, st) { return cellsAll.find(c => pip(st[0], st[1], c.st)); }
