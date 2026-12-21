// Yearly shading map helpers (no browser or 3D dependencies, so they run in the Node tests too).
import { st2xyz, pip } from './geom.js';

const D2R = Math.PI / 180;

// grid of cells on every surface (outline minus holes and obstacle footprints); spacing grows for large sites
export function surfaceCells(surfs, obstaclesOf = () => [], maxCells = 30000) {
  const area = surfs.reduce((a, S) => a + Math.max(0, S.area || 0), 0);
  const d = Math.min(2, Math.max(0.25, Math.sqrt(area / maxCells)));
  const cells = [];
  for (const S of surfs) {
    if (!(S.area > 0.05)) continue;
    const n = S.normal[2] < -1e-6 ? S.normal.map(x => -x) : S.normal;
    const obs = obstaclesOf(S.id).map(o => o.st);
    const xs = S.st.map(p => p[0]), ys = S.st.map(p => p[1]);
    const s0 = Math.min(...xs), s1 = Math.max(...xs), t0 = Math.min(...ys), t1 = Math.max(...ys);
    for (let s = s0 + d / 2; s < s1; s += d) {
      for (let tt = t0 + d / 2; tt < t1; tt += d) {
        if (!pip(s, tt, S.st) || S.holesSt.some(h => pip(s, tt, h)) || obs.some(o => pip(s, tt, o))) continue;
        const h = d / 2;
        cells.push({ sid: S.id, p: st2xyz(S, [s, tt]), n, corners: [[s - h, tt - h], [s + h, tt - h], [s + h, tt + h], [s - h, tt + h]].map(q => st2xyz(S, q)) });
      }
    }
  }
  return { cells, spacing: d };
}

// the year's hours grouped into coarse sun-position bins (5° azimuth x 4° elevation) with their beam energy
export function yearSunBins(hours, hor) {
  const nH = hours.t.length, map = new Map(), acc = [];
  let diffuse = 0, ghi = 0;
  for (let h = 0; h < nH; h++) {
    if (hours.ghi[h] <= 0) continue;
    ghi += hours.ghi[h];
    if (hours.bin[h] < 0) { diffuse += hours.dhi[h]; continue; }
    const sx = hours.sx[h], sy = hours.sy[h], sz = hours.sz[h], dhi = hours.dhi[h], F1 = hours.F1[h];
    const cosZ = Math.max(Math.cos(85 * D2R), sz);
    const beam = hours.dni[h] + dhi * F1 / cosZ;      // beam + circumsolar at normal incidence
    diffuse += dhi * (1 - F1);
    const az = ((Math.atan2(sx, sy) / D2R) + 360) % 360, el = Math.asin(Math.min(1, sz)) / D2R;
    const key = Math.floor(az / 5) * 100 + Math.floor(el / 4);
    let b = map.get(key);
    if (b === undefined) { b = acc.length; map.set(key, b); acc.push([0, 0, 0, 0]); }
    const a = acc[b], w = beam + 1;
    a[0] += sx * w; a[1] += sy * w; a[2] += sz * w; a[3] += beam;
  }
  const k = acc.length, dir = new Float32Array(k * 3), beam = new Float64Array(k), blocked = new Uint8Array(k);
  acc.forEach((a, b) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1, x = a[0] / l, y = a[1] / l, z = a[2] / l;
    dir.set([x, y, z], b * 3); beam[b] = a[3];
    if (hor) { const gaz = ((Math.round(Math.atan2(x, y) / D2R) % 360) + 360) % 360; if (Math.asin(z) / D2R < hor[gaz]) blocked[b] = 1; }
  });
  return { sun: { dir, beam, blocked }, diffuse, ghi };
}
