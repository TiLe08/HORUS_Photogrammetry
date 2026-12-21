// Planner geometry tests (Node 18+):  node tests/js/run.mjs
import assert from 'node:assert/strict';
const P = new URL('../../web/js/plan/', import.meta.url).href;
const { layout, optimizeOffset } = await import(P + 'layout.js');
const { buildingFaces, defaultBuilding } = await import(P + 'buildings.js');
const { makeSurface, planeBasis, rect3, alignedBox, edgeNear, gridFrame, nearestQuarter, polyArea } = await import(P + 'geom.js');
const { blockAxis } = await import(P + 'layout.js');
const { prepSurface } = await import(P + 'store.js');
const { MOUNTS, MODULES } = await import(P + 'data.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };

const flat = (w, h) => prepSurface(Object.assign({ id: 's', cls: 'flat_roof', outline: [[0, 0, 5], [w, 0, 5], [w, h, 5], [0, h, 5]], holes: [] }, makeSurface([0, 0, 1], [[0, 0, 5], [w, 0, 5], [w, h, 5], [0, h, 5]])));
const mount = (id) => MOUNTS.find(m => m.id === id);

ok('parallel fill count', () => {
  const L = layout(flat(20, 12), { removed: [] }, mount('k2-crossrail'), MODULES[0]);
  assert.ok(L.cells.length >= 80 && L.cells.length <= 110, String(L.cells.length));
});
ok('removed modules', () => {
  const S = flat(20, 12), a = layout(S, { removed: [] }, mount('k2-crossrail'), MODULES[0]);
  const b = layout(S, { removed: [a.cells[0].key, a.cells[1].key] }, mount('k2-crossrail'), MODULES[0]);
  assert.equal(b.cells.length, a.cells.length - 2);
});
ok('south tables face south', () => {
  const L = layout(flat(20, 12), { removed: [], azimuth: 180 }, mount('k2-sdome610'), MODULES[0]);
  assert.ok(L.cells.length > 30);
  const c = L.cells[0]; assert.ok(Math.abs(c.az - 180) < 1 && Math.abs(c.tilt - 10) < 0.5, `${c.az} ${c.tilt}`);
});
ok('east-west pairs', () => {
  const L = layout(flat(20, 12), { removed: [], azimuth: 90 }, mount('k2-ddome610'), MODULES[0]);
  const az = new Set(L.cells.map(c => Math.round(c.az)));
  assert.ok(az.has(90) && az.has(270));
});
ok('obstacle avoided', () => {
  const S = flat(20, 12), ob = [{ st: [[8, -2], [12, -2], [12, 2], [8, 2]] }];
  const a = layout(S, { removed: [] }, mount('k2-crossrail'), MODULES[0]);
  const b = layout(S, { removed: [] }, mount('k2-crossrail'), MODULES[0], { obstacles: ob });
  assert.ok(b.cells.length < a.cells.length);
});
ok('offset optimisation never loses modules', () => {
  const S = flat(17.3, 9.1), f = { removed: [] };
  const a = layout(S, f, mount('k2-crossrail'), MODULES[0]).cells.length;
  const g = optimizeOffset(S, f, mount('k2-crossrail'), MODULES[0]);
  assert.ok(layout(S, { removed: [], gshift: g }, mount('k2-crossrail'), MODULES[0]).cells.length >= a);
});
ok('roof types produce outward faces', () => {
  for (const type of ['flat', 'mono', 'gable', 'hip', 'tent', 'shed']) {
    const b = defaultBuilding(rect3([0, 0], [12, 0], [12, 8]), 0); b.roof.type = type; b.roof.dir = 180;
    const F = buildingFaces(b);
    assert.ok(F.filter(f => f.kind === 'roof').every(f => f.normal[2] > 0), type);
    assert.ok(F.filter(f => f.kind === 'wall').length >= 4, type);
  }
});
ok('plane basis orthonormal', () => {
  const { u, v } = planeBasis([0.3, -0.4, 0.866]);
  assert.ok(Math.abs(u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) < 1e-9 && Math.abs(u[2]) < 1e-9);
});
// The panel registers translations at import time.
globalThis.localStorage = { getItem: () => 'en' };
const { fitBlueprint, drawOnScan } = await import(P + 'panel_plan.js');
ok('blueprint pixels align to local survey coordinates', () => {
  const { tf, residual } = fitBlueprint([
    { px: [0, 0], w: [12, -9] },
    { px: [100, 0], w: [12, 1] },
    { px: [0, 50], w: [17, -9] },
  ]);
  assert.ok(Math.abs(tf.scale - 0.1) < 1e-12 && Math.abs(tf.rot - 90) < 1e-12);
  assert.ok(Math.abs(tf.tx - 12) < 1e-12 && Math.abs(tf.ty + 9) < 1e-12);
  assert.ok(residual < 1e-12);
});
ok('3D building picks preserve local XY and first elevation', () => {
  let overlay, created;
  const ctx = {
    v3: { overlay: lines => { overlay = lines; } },
    setMode: mode => assert.equal(mode, '3d'),
    selectTool: () => ({ name: 'select' }),
    setTool(tool) { this.tool?.cancel?.(); this.tool = tool; },
  };
  drawOnScan(ctx, (fp, base) => { created = { fp, base }; });
  ctx.tool.pickModel([10, -5, 3.4561]);
  ctx.tool.pickModel([11, -4, 7]);
  ctx.tool.key({ key: 'Backspace' });
  ctx.tool.pickModel([15, -5, 4]);
  ctx.tool.pickModel([15, -5, 4]);
  ctx.tool.pickModel([15, 2, 5]);
  assert.equal(overlay[0].closed, true);
  ctx.tool.key({ key: 'Enter' });
  assert.deepEqual(created, { fp: [[10, -5], [15, -5], [15, 2]], base: 3.456 });
  assert.deepEqual(overlay, []);
  assert.equal(ctx.tool.name, 'select');
  drawOnScan(ctx, () => assert.fail('cancelled drawing was committed'));
  ctx.tool.pickModel([0, 0, 0]);
  ctx.setTool(ctx.selectTool());
  assert.deepEqual(overlay, []);
});

// ---- yearly shading map ----
const { surfaceCells, yearSunBins } = await import(P + 'yearmap.js');
ok('yearly map grid covers the surface and skips holes and obstacles', () => {
  const S = flat(10, 6), { cells, spacing } = surfaceCells([S], () => []);
  assert.equal(spacing, 0.25);
  assert.equal(cells.length, 40 * 24);
  const H = prepSurface(Object.assign({}, S, { holes: [[[2, 2, 5], [4, 2, 5], [4, 4, 5], [2, 4, 5]]] }));
  const withHole = surfaceCells([H], () => []).cells.length;
  assert.equal(withHole, 40 * 24 - 64);
  const st = H.st, ob = [{ st: [[st[0][0] + 6, st[0][1] + 1], [st[0][0] + 7, st[0][1] + 1], [st[0][0] + 7, st[0][1] + 2], [st[0][0] + 6, st[0][1] + 2]] }];
  assert.equal(surfaceCells([H], () => ob).cells.length, withHole - 16);
  // large sites get a coarser grid instead of too many points
  const big = surfaceCells([flat(400, 300)], () => []);
  assert.ok(big.cells.length <= 31000 && big.spacing > 1, `${big.cells.length} ${big.spacing}`);
});
ok('yearly sun bins keep the beam energy', () => {
  const n = 4, H = { t: new Float64Array(n), ghi: Float32Array.from([500, 600, 0, 100]), dni: Float32Array.from([400, 500, 0, 0]), dhi: Float32Array.from([100, 100, 0, 100]),
    F1: new Float32Array(n), sx: Float32Array.from([0, 0, 0, 0]), sy: Float32Array.from([-0.7, -0.7, 0, 0]), sz: Float32Array.from([0.714, 0.714, 0, 0]), bin: Int32Array.from([0, 0, -1, -1]) };
  const B = yearSunBins(H, null);
  assert.equal(B.sun.beam.length, 1);
  assert.equal(B.sun.beam[0], 900);
  assert.equal(B.diffuse, 300);
  assert.equal(B.ghi, 1200);
});
// run the worker code in this process
const msgs = [];
{
  globalThis.self = { postMessage: (m) => msgs.push(m) };
  await import(P + 'simworker.js?map');
  const wall = [-20, 0, 0, 20, 0, 0, 20, 0, 6, -20, 0, 0, 20, 0, 6, -20, 0, 6];   // east-west wall, 6 m high, at y = 0
  self.onmessage({ data: { type: 'scene', tri: new Float32Array(wall) } });
  const sunDir = [0, -Math.cos(40 * Math.PI / 180), Math.sin(40 * Math.PI / 180)];   // noon sun in the south, 40° high
  self.onmessage({ data: { type: 'map', pos: Float32Array.from([0, 2, 0, 0, -2, 0]), nrm: Float32Array.from([0, 0, 1, 0, 0, 1]),
    sun: { dir: Float32Array.from(sunDir), beam: Float64Array.from([1000]), blocked: new Uint8Array(1) }, diffuse: 0, ground: 0, opts: { skyRays: 16 } } });
}
ok('yearly map: a wall shades the ground north of it, not south of it', () => {
  const r = msgs.find(m => m.type === 'result').res;
  assert.ok(r.shade[0] > 0.99, 'north of the wall: ' + r.shade[0]);
  assert.ok(r.shade[1] < 0.01, 'south of the wall: ' + r.shade[1]);
});
ok('gaps every x modules across and every y rows', () => {
  const S = flat(30, 20), m = mount('k2-crossrail');
  const L = layout(S, { removed: [], modulesWide: 4, tableGap: 1.0, rowsPerBlock: 3, blockGap: 0.8, gshift: [0, 0] }, m, MODULES[0]);
  const xs = [...new Set(L.cells.map(c => +c.st[0][0].toFixed(3)))].sort((a, b) => a - b);
  const ys = [...new Set(L.cells.map(c => +c.st[0][1].toFixed(3)))].sort((a, b) => a - b);
  const w = MODULES[0].w / 1000, h = MODULES[0].h / 1000;
  const gx = xs.slice(1).map((x, i) => +(x - xs[i] - w).toFixed(3)), gy = ys.slice(1).map((y, i) => +(y - ys[i] - h).toFixed(3));
  assert.deepEqual(gx.slice(0, 8), [0.02, 0.02, 0.02, 1, 0.02, 0.02, 0.02, 1]);
  assert.deepEqual(gy.slice(0, 6), [0.02, 0.02, 0.8, 0.02, 0.02, 0.8]);
  const plain = layout(S, { removed: [], gshift: [0, 0] }, m, MODULES[0]);
  assert.ok(L.cells.length < plain.cells.length && L.cells.length > 0.6 * plain.cells.length);
});
ok('gaps between table rows never shrink the row distance', () => {
  const S = flat(30, 30), m = mount('k2-sdome610');
  const a = layout(S, { removed: [], azimuth: 180, rowsPerBlock: 2, blockGap: 2.0, gshift: [0, 0] }, m, MODULES[0]);
  const qs = [...new Set(a.cells.map(c => +c.st[0][1].toFixed(3)))].sort((x, y) => x - y);
  const d = qs.slice(1).map((q, i) => +(q - qs[i]).toFixed(3));
  assert.ok(Math.abs(d[1] - d[0] - (2.0 - 0.15)) < 1e-3, d.join());
  const b = layout(S, { removed: [], azimuth: 180, rowsPerBlock: 2, blockGap: 0, gshift: [0, 0] }, m, MODULES[0]);
  assert.equal(b.cells.length, layout(S, { removed: [], azimuth: 180, gshift: [0, 0] }, m, MODULES[0]).cells.length);
});
ok('block axis covers the range with negative indices', () => {
  const x = blockAxis(5, 1.1, 3, 2, 0.1), [i0, i1] = x.range(-20, 30);
  assert.ok(x(i0) <= -20 && x(i1) >= 30);
});
ok('frames follow a rotated roof edge', () => {
  const ang = 30 * Math.PI / 180, roof = rect3([0, 0], [10 * Math.cos(ang), 10 * Math.sin(ang)], [10 * Math.cos(ang) - 6 * Math.sin(ang), 10 * Math.sin(ang) + 6 * Math.cos(ang)]);
  const ed = edgeNear([3, 1.2], [roof]);
  assert.ok(Math.abs(ed.ang - ang) < 1e-9);
  const box = alignedBox([1, 1.5], [6, 5], ed.ang);
  const e01 = Math.atan2(box[1][1] - box[0][1], box[1][0] - box[0][0]);
  assert.ok(Math.abs(Math.sin(e01 - ang)) < 1e-9);
  assert.ok(Math.hypot(box[2][0] - 6, box[2][1] - 5) < 1e-9);
  assert.ok(Math.abs(polyArea(box)) > 1);
  assert.equal(nearestQuarter(118, 0), 28); assert.equal(nearestQuarter(-80, 0), 10);
});
ok('module frame runs along the rows of a turned array', () => {
  const L = layout(flat(20, 20), { removed: [], angle: 25 }, mount('k2-crossrail'), MODULES[0]);
  const F = gridFrame(L.cells);
  assert.ok(Math.abs(F.ang * 180 / Math.PI - 25) < 1e-6);
  for (const c of L.cells) { const g = F.toG(c.center); const h = F.hull.map(F.toG); assert.ok(g[0] >= h[0][0] - 1e-6 && g[0] <= h[1][0] + 1e-6); }
});
ok('every mounting preset fills a flat area', () => {
  const ids = new Set();
  for (const m of MOUNTS) {
    assert.ok(!ids.has(m.id), 'duplicate id ' + m.id); ids.add(m.id);
    assert.ok(['parallel', 'south', 'eastwest'].includes(m.type), m.id);
    if (m.faces.every(c => c === 'facade')) continue;
    const L = layout(flat(40, 30), { removed: [], azimuth: m.azimuth ?? (m.type === 'eastwest' ? 90 : 180) }, m, MODULES[0]);
    assert.ok(L.cells.length > 50, `${m.id}: ${L.cells.length}`);
    assert.ok(Math.abs(L.cells[0].tilt - (m.tilt || 0)) < 0.5, m.id);
    const az = new Set(L.cells.map(c => Math.round(c.az)));
    if (m.type === 'eastwest') assert.ok(az.has(90) && az.has(270), m.id);
  }
  assert.ok(MOUNTS.filter(m => m.type === 'eastwest').length >= 15);
});
ok('vertical east/west fence faces east', () => {
  const m = mount('gen-vertical-ew'), L = layout(flat(40, 30), { removed: [], azimuth: m.azimuth }, m, MODULES[0]);
  assert.ok(L.cells.every(c => Math.abs(c.tilt - 90) < 0.5 && Math.round(c.az) === 90));
});
console.log(`${n} tests passed`);
