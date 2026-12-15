// Planned (not yet existing) buildings: footprint polygon extruded to the eave height with a roof.
// Roof types: flat (Flachdach, optional parapet), mono (Pultdach), gable (Satteldach), hip (Walmdach),
// tent (Zeltdach), shed (Sheddach). roof.dir = compass direction (grid) the main roof face looks to.
import { D2R, ccw, clipHalf, convex, polyArea, centroid, norm, cross, sub, longestEdgeAngle } from './geom.js';

export const ROOF_TYPES = ['flat', 'mono', 'gable', 'hip', 'tent', 'shed'];

export function defaultBuilding(footprint, base = 0) {
  const ang = longestEdgeAngle(footprint);
  // default slope direction: perpendicular to the longest edge, towards the sunnier side
  let dir = (90 - ang * 180 / Math.PI + 90 + 360) % 360;
  if (Math.cos((dir - 180) * D2R) < 0) dir = (dir + 180) % 360;
  return { footprint: ccw(footprint), base, height: 6, roof: { type: 'gable', pitch: 30, dir: Math.round(dir), parapet: 0, teeth: 4, overhang: 0 }, texture: 'ortho', color: [190, 182, 170] };
}

// top height of the walls (where a stacked building starts)
export function topOf(b) { return b.base + b.height + (b.roof.type === 'flat' ? (b.roof.parapet || 0) : 0); }

// height of the roof above a footprint point (for display, stacking and module placement)
function roofFn(b) {
  const r = b.roof, p = Math.tan((r.pitch || 0) * D2R), H = b.base + b.height;
  const d = [Math.sin(r.dir * D2R), Math.cos(r.dir * D2R)];       // downslope direction (towards the eave of the main face)
  const s = (q) => q[0] * d[0] + q[1] * d[1];
  const ss = b.footprint.map(s), smin = Math.min(...ss), smax = Math.max(...ss);
  if (r.type === 'flat') return () => H;
  if (r.type === 'mono') return (q) => H + p * (smax - s(q));
  if (r.type === 'gable') { const mid = (smin + smax) / 2, half = (smax - smin) / 2; return (q) => H + p * (half - Math.abs(s(q) - mid)); }
  if (r.type === 'shed') { const n = Math.max(1, r.teeth | 0), per = (smax - smin) / n; return (q) => { const k = Math.min(n - 1, Math.floor((smax - s(q)) / per)); return H + p * ((smax - s(q)) - k * per); }; }
  // hip / tent: equal-pitch skeleton for convex footprints: height = pitch * distance to the nearest edge
  const fp = b.footprint;
  return (q) => {
    let m = Infinity;
    for (let i = 0; i < fp.length; i++) { const a = fp[i], c = fp[(i + 1) % fp.length]; const ex = c[0] - a[0], ey = c[1] - a[1], l = Math.hypot(ex, ey) || 1; m = Math.min(m, ((q[0] - a[0]) * ey - (q[1] - a[1]) * ex) / -l); }
    return H + p * Math.max(0, m);
  };
}

// roof height above a top-view point
export function roofHeightAt(b, q) { return roofFn(b)(q); }

// faces: [{kind: 'roof'|'wall'|'parapet', pts: [[x,y,z]...], normal}] (outward normals)
export function buildingFaces(b) {
  const fp = ccw(b.footprint), r = b.roof, H = b.base + b.height, tp = Math.tan((r.pitch || 0) * D2R);
  const f = roofFn(b);
  const faces = [];
  const d = [Math.sin(r.dir * D2R), Math.cos(r.dir * D2R)];
  const s = (q) => q[0] * d[0] + q[1] * d[1];
  const ss = fp.map(s), smin = Math.min(...ss), smax = Math.max(...ss);
  const roofPoly = (poly2) => poly2.length >= 3 && Math.abs(polyArea(poly2)) > 0.01 ? poly2.map(q => [q[0], q[1], f(q)]) : null;
  if (r.type === 'flat') faces.push({ kind: 'roof', pts: fp.map(q => [q[0], q[1], H]) });
  else if (r.type === 'mono') faces.push({ kind: 'roof', pts: fp.map(q => [q[0], q[1], f(q)]) });
  else if (r.type === 'gable') {
    const mid = (smin + smax) / 2;
    const a = roofPoly(clipHalf(fp, [-d[0], -d[1]], -mid)), c = roofPoly(clipHalf(fp, d, mid));
    if (a) faces.push({ kind: 'roof', pts: a }); if (c) faces.push({ kind: 'roof', pts: c });
  } else if (r.type === 'shed') {
    const n = Math.max(1, r.teeth | 0), per = (smax - smin) / n;
    for (let k = 0; k < n; k++) {
      const hi = smax - k * per, lo = hi - per;
      let pc = clipHalf(fp, d, hi + 1e-9); pc = clipHalf(pc, [-d[0], -d[1]], -lo + 1e-9);
      if (pc.length >= 3) {
        faces.push({ kind: 'roof', pts: pc.map(q => [q[0], q[1], H + tp * (smax - s(q) - k * per)]) });
        // vertical glazing face at the high side of the tooth (towards -d)
        if (k < n - 1 || true) {
          const edge = pc.filter(q => Math.abs(s(q) - lo) < 1e-6);
          if (edge.length >= 2) {
            const [e0, e1] = edge.sort((a2, b2) => (a2[0] * -d[1] + a2[1] * d[0]) - (b2[0] * -d[1] + b2[1] * d[0]));
            const top = H + tp * per;
            if (k < n - 1) faces.push({ kind: 'glazing', pts: [[e0[0], e0[1], H], [e1[0], e1[1], H], [e1[0], e1[1], top], [e0[0], e0[1], top]] });
          }
        }
      }
    }
  } else {
    // hip / tent: face per edge = points closer to this edge than to any other (convex footprints)
    const poly = convex(fp) ? fp : fp;   // non-convex footprints: approximate, faces still cover the footprint
    for (let i = 0; i < poly.length; i++) {
      let face = poly.slice();
      const a = poly[i], c = poly[(i + 1) % poly.length], li = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
      const ni = [(c[1] - a[1]) / li, -(c[0] - a[0]) / li];      // outward normal of edge i (ccw polygon)
      for (let j = 0; j < poly.length; j++) {
        if (j === i) continue;
        const e = poly[j], g = poly[(j + 1) % poly.length], lj = Math.hypot(g[0] - e[0], g[1] - e[1]) || 1;
        const nj = [(g[1] - e[1]) / lj, -(g[0] - e[0]) / lj];
        // inside distances: di = -(ni·q - ni·a); keep di <= dj  ->  (nj - ni)·q <= nj·e - ni·a
        face = clipHalf(face, [nj[0] - ni[0], nj[1] - ni[1]], nj[0] * e[0] + nj[1] * e[1] - (ni[0] * a[0] + ni[1] * a[1]));
        if (face.length < 3) break;
      }
      const rp = roofPoly(face); if (rp) faces.push({ kind: 'roof', pts: rp });
    }
  }
  // walls: one quad-ish polygon per footprint edge, top following the roof
  for (let i = 0; i < fp.length; i++) {
    const a = fp[i], c = fp[(i + 1) % fp.length];
    const top = [];
    // sample the roof along the edge so gable ends get their triangle
    const n = r.type === 'flat' || r.type === 'mono' ? 1 : 24;
    for (let k = 0; k <= n; k++) { const tq = k / n; const q = [a[0] + (c[0] - a[0]) * tq, a[1] + (c[1] - a[1]) * tq]; top.push([q[0], q[1], r.type === 'flat' ? H : f(q)]); }
    const simp = [top[0]];
    for (let k = 1; k < top.length - 1; k++) { const p0 = simp[simp.length - 1], p1 = top[k], p2 = top[k + 1]; const z = p0[2] + (p2[2] - p0[2]) * Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / (Math.hypot(p2[0] - p0[0], p2[1] - p0[1]) || 1); if (Math.abs(z - p1[2]) > 0.01) simp.push(p1); }
    simp.push(top[top.length - 1]);
    faces.push({ kind: 'wall', pts: [[a[0], a[1], b.base], [c[0], c[1], b.base], ...simp.slice().reverse()] , edge: i });
  }
  if (r.type === 'flat' && r.parapet > 0) {
    for (let i = 0; i < fp.length; i++) {
      const a = fp[i], c = fp[(i + 1) % fp.length];
      faces.push({ kind: 'parapet', pts: [[a[0], a[1], H], [c[0], c[1], H], [c[0], c[1], H + r.parapet], [a[0], a[1], H + r.parapet]] });
    }
  }
  for (const fc of faces) {
    const P = fc.pts; let n = [0, 0, 0];
    for (let i = 0; i < P.length; i++) { const a = P[i], c = P[(i + 1) % P.length]; n[0] += (a[1] - c[1]) * (a[2] + c[2]); n[1] += (a[2] - c[2]) * (a[0] + c[0]); n[2] += (a[0] - c[0]) * (a[1] + c[1]); }
    n = norm(n);
    if (fc.kind === 'roof' && n[2] < 0) { fc.pts = P.slice().reverse(); n = n.map(x => -x); }
    if (fc.kind !== 'roof') {   // walls must face outward from the footprint centroid
      const cen = centroid(fp), mid = P.reduce((s2, q) => [s2[0] + q[0] / P.length, s2[1] + q[1] / P.length], [0, 0]);
      if ((mid[0] - cen[0]) * n[0] + (mid[1] - cen[1]) * n[1] < 0) { fc.pts = P.slice().reverse(); n = n.map(x => -x); }
    }
    fc.normal = n;
  }
  return faces;
}
