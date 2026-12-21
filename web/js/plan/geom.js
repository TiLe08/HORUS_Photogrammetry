// Geometry helpers in project-local metres (x east, y north, z up).
export const D2R = Math.PI / 180, R2D = 180 / Math.PI;
export const add = (a, b) => a.map((x, i) => x + b[i]);
export const sub = (a, b) => a.map((x, i) => x - b[i]);
export const mul = (a, s) => a.map(x => x * s);
export const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a) => Math.hypot(...a);
export const norm = (a) => { const l = len(a) || 1; return a.map(x => x / l); };
export const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function polyArea(p) { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; }
export function centroid(p) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < p.length; i++) { const q = p[i], r = p[(i + 1) % p.length], f = q[0] * r[1] - r[0] * q[1]; a += f; cx += (q[0] + r[0]) * f; cy += (q[1] + r[1]) * f; }
  if (Math.abs(a) < 1e-9) return [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length];
  return [cx / (3 * a), cy / (3 * a)];
}
export function ccw(p) { return polyArea(p) < 0 ? p.slice().reverse() : p; }
export function pip(x, y, poly) {
  let ins = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-12) + xi)) ins = !ins;
  }
  return ins;
}
export function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0; t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
export function distToPoly(x, y, poly) { let d = Infinity; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; d = Math.min(d, segDist(x, y, a[0], a[1], b[0], b[1])); } return d; }
function segInter(a, b, c, d) {
  const d1 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d2 = (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
  const d3 = (d[0] - c[0]) * (a[1] - c[1]) - (d[1] - c[1]) * (a[0] - c[0]);
  const d4 = (d[0] - c[0]) * (b[1] - c[1]) - (d[1] - c[1]) * (b[0] - c[0]);
  return (d1 * d2 < 0) && (d3 * d4 < 0);
}
// minimum distance between two polygons (0 if they overlap)
export function polyPolyDist(A, B) {
  if (pip(A[0][0], A[0][1], B) || pip(B[0][0], B[0][1], A)) return 0;
  let d = Infinity;
  for (let i = 0; i < A.length; i++) {
    const a = A[i], b = A[(i + 1) % A.length];
    for (let j = 0; j < B.length; j++) {
      const c = B[j], e = B[(j + 1) % B.length];
      if (segInter(a, b, c, e)) return 0;
      d = Math.min(d, segDist(a[0], a[1], c[0], c[1], e[0], e[1]), segDist(c[0], c[1], a[0], a[1], b[0], b[1]));
    }
  }
  return d;
}
// polygon (cw or ccw) fully inside container with clearance >= gap
export function insideWithGap(poly, container, gap) {
  for (const q of poly) if (!pip(q[0], q[1], container)) return false;
  for (let i = 0; i < container.length; i++) {
    const a = container[i], b = container[(i + 1) % container.length];
    for (let j = 0; j < poly.length; j++) {
      const c = poly[j], e = poly[(j + 1) % poly.length];
      if (segInter(a, b, c, e)) return false;
      if (gap > 0 && (segDist(c[0], c[1], a[0], a[1], b[0], b[1]) < gap - 1e-6 || segDist(a[0], a[1], c[0], c[1], e[0], e[1]) < gap - 1e-6)) return false;
    }
  }
  return true;
}
// Spatially indexed polygon for fast "rectangle inside with clearance" tests (large fields with many vertices)
export function prepZone(poly, cell = 2) {
  const bb = bbox(poly), grid = new Map();
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const x0 = Math.floor(Math.min(a[0], b[0]) / cell), x1 = Math.floor(Math.max(a[0], b[0]) / cell);
    const y0 = Math.floor(Math.min(a[1], b[1]) / cell), y1 = Math.floor(Math.max(a[1], b[1]) / cell);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const k = x * 100003 + y; let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(i); }
  }
  return { poly, bb, grid, cell };
}
export function insideZone(Z, rect, gap) {
  const [rx0, ry0, rx1, ry1] = bbox(rect);
  if (rx0 < Z.bb[0] || ry0 < Z.bb[1] || rx1 > Z.bb[2] || ry1 > Z.bb[3]) return false;
  const c = Z.cell, P = Z.poly, seen = new Set();
  const x0 = Math.floor((rx0 - gap) / c), x1 = Math.floor((rx1 + gap) / c), y0 = Math.floor((ry0 - gap) / c), y1 = Math.floor((ry1 + gap) / c);
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
    const l = Z.grid.get(x * 100003 + y); if (!l) continue;
    for (const i of l) {
      if (seen.has(i)) continue; seen.add(i);
      const a = P[i], b = P[(i + 1) % P.length];
      for (let j = 0; j < rect.length; j++) {
        const q = rect[j], e = rect[(j + 1) % rect.length];
        if (segInter(a, b, q, e)) return false;
        if (gap > 0 && (segDist(q[0], q[1], a[0], a[1], b[0], b[1]) < gap - 1e-6 || segDist(a[0], a[1], q[0], q[1], e[0], e[1]) < gap - 1e-6)) return false;
      }
    }
  }
  return pip(rect[0][0], rect[0][1], P);
}
// distance-or-overlap test with a bounding box shortcut: true if A keeps at least gap from B
export function clearOf(A, B, gap, bbB) {
  const a = bbox(A), b = bbB || bbox(B);
  if (a[0] > b[2] + gap || a[2] < b[0] - gap || a[1] > b[3] + gap || a[3] < b[1] - gap) return true;
  return polyPolyDist(A, B) >= gap - 1e-9;
}

// clip polygon by half-plane n·p <= c  (Sutherland-Hodgman)
export function clipHalf(poly, n, c) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const da = n[0] * a[0] + n[1] * a[1] - c, db = n[0] * b[0] + n[1] * b[1] - c;
    if (da <= 0) out.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) { const t = da / (da - db); out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]); }
  }
  return out;
}
export function bbox(pts) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); } return [x0, y0, x1, y1]; }
export function rot2(p, a, c = [0, 0]) { const s = Math.sin(a), co = Math.cos(a), x = p[0] - c[0], y = p[1] - c[1]; return [c[0] + x * co - y * s, c[1] + x * s + y * co]; }
export function convex(p) { let sign = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length], c = p[(i + 2) % p.length]; const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]); if (Math.abs(z) < 1e-9) continue; if (!sign) sign = Math.sign(z); else if (Math.sign(z) !== sign) return false; } return true; }
export function longestEdgeAngle(p) { let best = 0, ang = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length], l = dist2(a, b); if (l > best) { best = l; ang = Math.atan2(b[1] - a[1], b[0] - a[0]); } } return ang; }
// rectangle from two points of the first edge plus a depth point (SETH rectangle tool)
export function rect3(a, b, c) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
  const nx = -dy / l, ny = dx / l;
  const d = (c[0] - b[0]) * nx + (c[1] - b[1]) * ny;
  return [a, b, [b[0] + nx * d, b[1] + ny * d], [a[0] + nx * d, a[1] + ny * d]];
}

// ---- planes / surfaces ----
// surface: {origin, u, v, normal}. st <-> xyz
export const st2xyz = (s, p) => add(add(s.origin, mul(s.u, p[0])), mul(s.v, p[1]));
export const xyz2st = (s, q) => { const d = sub(q, s.origin); return [dot(d, s.u), dot(d, s.v)]; };
// vertical projection of a top-view point onto the surface plane (non-vertical surfaces)
export function xyOnPlane(s, x, y) {
  const n = s.normal; const z = s.origin[2] - (n[0] * (x - s.origin[0]) + n[1] * (y - s.origin[1])) / (Math.abs(n[2]) > 1e-6 ? n[2] : 1e-6);
  return [x, y, z];
}
export const xy2st = (s, x, y) => xyz2st(s, xyOnPlane(s, x, y));
export function planeBasis(n) {
  let u = cross([0, 0, 1], n);
  if (len(u) < 1e-6) u = [1, 0, 0];
  u = norm(u);
  return { u, v: norm(cross(n, u)) };
}
export function makeSurface(n, pts3) {
  n = norm(n); const { u, v } = planeBasis(n);
  const o = pts3.reduce((a, p) => add(a, p), [0, 0, 0]).map(x => x / pts3.length);
  return { normal: n, origin: o, u, v };
}
export function surfaceTiltAz(n, convergence = 0) {
  const tilt = Math.acos(Math.min(1, Math.abs(n[2]))) * R2D;
  const az = tilt < 0.5 ? 180 : ((Math.atan2(n[0], n[1]) * R2D + convergence) % 360 + 360) % 360;
  return { tilt, az };
}
// triangulate a planar polygon given in 2D (with optional holes) -> index triples; uses earcut via THREE.ShapeUtils
export function triangulate2D(THREE, outer, holes = []) {
  const o = outer.map(p => new THREE.Vector2(p[0], p[1])), h = holes.map(hh => hh.map(p => new THREE.Vector2(p[0], p[1])));
  return THREE.ShapeUtils.triangulateShape(o, h);
}
export const uid = (p = 'x') => p + Math.random().toString(36).slice(2, 9);

// ---- frames aligned with roof edges instead of the map ----
// nearest polygon edge to p (top view). Polygons that contain p win over closer edges of other polygons.
// returns {a, b, ang (rad, direction a->b), d} or null
export function edgeNear(p, polys, maxDist = Infinity) {
  let best = null;
  const scan = (list, lim) => {
    for (const poly of list) for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      if (dist2(a, b) < 0.05) continue;
      const d = segDist(p[0], p[1], a[0], a[1], b[0], b[1]);
      if (d < lim && (!best || d < best.d)) best = { a: [a[0], a[1]], b: [b[0], b[1]], ang: Math.atan2(b[1] - a[1], b[0] - a[0]), d };
    }
  };
  // smallest containing polygon first (a dormer inside a roof, a roof inside its building)
  const inside = polys.filter(q => q.length > 2 && pip(p[0], p[1], q)).sort((x, y) => Math.abs(polyArea(x)) - Math.abs(polyArea(y)));
  if (inside.length) scan([inside[0]], Infinity);
  if (!best) scan(polys, maxDist);
  return best;
}
// rectangle with one corner at p0, the opposite corner at p1 and its sides along angle ang (rad)
export function alignedBox(p0, p1, ang) {
  const c = Math.cos(ang), s = Math.sin(ang), dx = p1[0] - p0[0], dy = p1[1] - p0[1];
  const du = dx * c + dy * s, dw = -dx * s + dy * c;
  return [[p0[0], p0[1]], [p0[0] + c * du, p0[1] + s * du], [p0[0] + c * du - s * dw, p0[1] + s * du + c * dw], [p0[0] - s * dw, p0[1] + c * dw]];
}
// fold an angle (deg) onto the 90° equivalent closest to ref (deg): rows stay rows, only the frame turns
export function nearestQuarter(deg, ref = 0) {
  let x = deg;
  while (x - ref > 45) x -= 90;
  while (x - ref <= -45) x += 90;
  return x;
}
// Frame of a module array in top view: the two grid axes of its first module (a skewed box on a pitched roof).
// toG(p) -> grid coordinates, fromG(g) -> top view; hull = frame around all modules (with pad in metres).
export function gridFrame(cells, pad = 0) {
  if (!cells.length) return null;
  const c = cells[0].corners;
  let a = [c[1][0] - c[0][0], c[1][1] - c[0][1]], b = [c[3][0] - c[0][0], c[3][1] - c[0][1]];
  const la = Math.hypot(...a), lb = Math.hypot(...b);
  if (la < 1e-6 || lb < 1e-6) return null;
  a = [a[0] / la, a[1] / la]; b = [b[0] / lb, b[1] / lb];
  const det = a[0] * b[1] - a[1] * b[0];
  if (Math.abs(det) < 1e-3) return null;     // facade seen edge-on
  const o = [c[0][0], c[0][1]];
  const toG = (p) => { const x = p[0] - o[0], y = p[1] - o[1]; return [(x * b[1] - y * b[0]) / det, (a[0] * y - a[1] * x) / det]; };
  const fromG = (g) => [o[0] + g[0] * a[0] + g[1] * b[0], o[1] + g[0] * a[1] + g[1] * b[1]];
  const G = cells.flatMap(q => q.corners.map(toG));
  const [u0, v0, u1, v1] = bbox(G);
  const hull = [[u0 - pad, v0 - pad], [u1 + pad, v0 - pad], [u1 + pad, v1 + pad], [u0 - pad, v1 + pad]].map(fromG);
  return { toG, fromG, hull, ang: Math.atan2(a[1], a[0]) };
}
