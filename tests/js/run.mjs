// Planner geometry tests (Node 18+):  node tests/js/run.mjs
import assert from 'node:assert/strict';
const P = new URL('../../web/js/plan/', import.meta.url).href;
const { layout, optimizeOffset } = await import(P + 'layout.js');
const { buildingFaces, defaultBuilding } = await import(P + 'buildings.js');
const { makeSurface, planeBasis, rect3 } = await import(P + 'geom.js');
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
console.log(`${n} tests passed`);
