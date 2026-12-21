// 3D view of the planner: photogrammetry model (or a textured ground plane), surfaces, planned buildings,
// obstacles and modules. Geometry is rebuilt from the plan on every change; modules are one merged mesh.
import { Viewer3D, THREE, toV, fromV, compass } from '../viewer3d.js';
import { buildingFaces } from './buildings.js';
import { triangulate2D, planeBasis, sub, dot, bbox } from './geom.js';
import { SURFACE_COLORS } from './data.js';

// triangulate a planar 3D polygon (optionally with holes) -> flat position array (local coords)
export function polyTris(pts, normal, holes = []) {
  const { u, v } = planeBasis(normal);
  const o = pts[0];
  const p2 = (q) => { const d = sub(q, o); return [dot(d, u), dot(d, v)]; };
  const all = [pts, ...holes];
  const tris = triangulate2D(THREE, pts.map(p2), holes.map(h => h.map(p2)));
  const flat = all.flat();
  const out = [];
  for (const t of tris) for (const i of t) out.push(...flat[i]);
  return out;
}
const toThree = (arr) => { const o = new Float32Array(arr.length); for (let i = 0; i < arr.length; i += 3) { o[i] = arr[i]; o[i + 1] = arr[i + 2]; o[i + 2] = -arr[i + 1]; } return o; };

export class PlanView3D {
  constructor(container, opts = {}) {
    this.v = new Viewer3D(container, { logDepth: true });
    this.compass = compass(this.v, container, opts.convergence || 0);
    this.g = {};
    for (const k of ['model', 'ground', 'surfaces', 'buildings', 'obstacles', 'modules', 'shademap', 'overlay']) { this.g[k] = new THREE.Group(); this.v.world.add(this.g[k]); }
    this.texCache = new Map();
    this.pickables = [];
  }
  async loadModel(url, onProgress) {
    const root = await this.v.loadGLB(url, onProgress);
    this.g.model.clear(); this.g.model.add(root);
    this.modelRoot = root;
    this.fit();
    return root;
  }
  fit() {
    const box = new THREE.Box3();
    for (const k of ['model', 'ground', 'buildings', 'surfaces']) if (this.g[k].children.length) box.expandByObject(this.g[k]);
    if (!box.isEmpty()) this.v.fitTo(box);
  }
  // flat textured ground for projects without a mesh (satellite background or orthophoto only)
  setGround(b, canvas, z = 0) {
    this.g.ground.clear();
    const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    const geo = new THREE.PlaneGeometry(b[2] - b[0], b[3] - b[1]);
    geo.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: tex }));
    m.position.copy(toV((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, z - 0.02));
    m.receiveShadow = true;
    this.g.ground.add(m);
  }
  setLayer(k, visible, opacity) {
    const g = this.g[k]; if (!g) return;
    g.visible = visible;
    if (opacity !== undefined) g.traverse(o => { if (o.material) [].concat(o.material).forEach(mt => { mt.transparent = opacity < 1 || mt.userData.alwaysTransparent; mt.opacity = opacity * (mt.userData.baseOpacity ?? 1); mt.depthWrite = opacity >= 0.99 && !mt.userData.alwaysTransparent; }); });
    this.v.requestRender();
  }
  _clear(g) { g.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) [].concat(o.material).forEach(m => { if (m.map && !m.userData.cachedMap) m.map.dispose(); m.dispose(); }); }); g.clear(); }

  updateSurfaces(surfs, sel, opacity = 0.45) {
    this._clear(this.g.surfaces);
    const byCls = {};
    this.surfTri = [];   // triangle index -> surface id
    for (const s of surfs) {
      if (s.planned) continue;
      let pos;
      try { pos = polyTris(s.outline, s.normal, s.holes || []); } catch (e) { continue; }
      const off = s.normal.map(x => x * 0.04);
      for (let i = 0; i < pos.length; i += 3) { pos[i] += off[0]; pos[i + 1] += off[1]; pos[i + 2] += off[2]; }
      const key = s.id === sel ? '_sel' : s.cls;
      (byCls[key] = byCls[key] || { pos: [], ids: [] });
      byCls[key].pos.push(...pos);
      for (let i = 0; i < pos.length / 9; i++) byCls[key].ids.push(s.id);
    }
    for (const [k, d] of Object.entries(byCls)) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(toThree(d.pos), 3));
      const col = k === '_sel' ? '#ffd04a' : (SURFACE_COLORS[k] || '#888');
      const mat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: k === '_sel' ? Math.max(0.55, opacity) : opacity, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
      mat.userData.baseOpacity = 1; mat.userData.alwaysTransparent = true;
      const m = new THREE.Mesh(geo, mat); m.userData.kind = 'surface'; m.userData.ids = d.ids; m.renderOrder = 2;
      this.g.surfaces.add(m);
    }
    this.v.requestRender();
  }

  // yearly shading map: coloured cells lying just above the surfaces (null removes it)
  setShadeMap(cells, color) {   // color(cell) -> [r, g, b] 0..255
    if (this._shadeCells === cells && this._shadeColor === color) return;
    this._shadeCells = cells; this._shadeColor = color;
    this._clear(this.g.shademap);
    if (cells && cells.length) {
      const pos = new Float32Array(cells.length * 18), col = new Float32Array(cells.length * 18);
      let k = 0;
      for (const c of cells) {
        const rgb = color(c).map(x => x / 255), o = c.n.map(x => x * 0.08), [a, b, cc, d] = c.corners;
        for (const p of [a, b, cc, a, cc, d]) {
          pos[k] = p[0] + o[0]; pos[k + 1] = p[2] + o[2]; pos[k + 2] = -(p[1] + o[1]);
          col[k] = rgb[0]; col[k + 1] = rgb[1]; col[k + 2] = rgb[2]; k += 3;
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      const mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
      const m = new THREE.Mesh(geo, mat); m.renderOrder = 3; m.userData.kind = 'shademap';
      this.g.shademap.add(m);
    }
    this.v.requestRender();
  }

  // buildings: textures = Map(buildingId -> {canvas, bounds}) for roofs
  updateBuildings(buildings, sel, textures = new Map()) {
    this._clear(this.g.buildings);
    for (const b of buildings) {
      const faces = buildingFaces(b);
      const roof = [], wall = [], glaz = [];
      for (const fc of faces) {
        let pos; try { pos = polyTris(fc.pts, fc.normal); } catch (e) { continue; }
        (fc.kind === 'roof' ? roof : fc.kind === 'glazing' ? glaz : wall).push(...pos);
      }
      const grp = new THREE.Group(); grp.userData = { kind: 'building', id: b.id };
      const mk = (pos, mat) => {
        if (!pos.length) return;
        const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(toThree(pos), 3)); geo.computeVertexNormals();
        const tx = mat.map && mat.userData.bounds;
        if (tx) { const uv = new Float32Array(pos.length / 3 * 2); for (let i = 0, j = 0; i < pos.length; i += 3, j += 2) { uv[j] = (pos[i] - tx[0]) / (tx[2] - tx[0]); uv[j + 1] = (pos[i + 1] - tx[1]) / (tx[3] - tx[1]); } geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); }
        const m = new THREE.Mesh(geo, mat); m.castShadow = m.receiveShadow = true; m.userData = { kind: 'building', id: b.id }; grp.add(m);
      };
      const c = b.color || [190, 182, 170];
      const wallMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(`rgb(${c[0]},${c[1]},${c[2]})`), side: THREE.DoubleSide });
      let roofMat;
      const t = textures.get(b.id);
      if (t && b.texture !== 'color') {
        let tex = this.texCache.get(t.canvas);
        if (!tex) { tex = new THREE.CanvasTexture(t.canvas); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; this.texCache.set(t.canvas, tex); }
        roofMat = new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide }); roofMat.userData.bounds = t.bounds; roofMat.userData.cachedMap = true;
      } else roofMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(`rgb(${Math.round(c[0] * 0.7)},${Math.round(c[1] * 0.55)},${Math.round(c[2] * 0.5)})`), side: THREE.DoubleSide });
      mk(roof, roofMat); mk(wall, wallMat);
      mk(glaz, new THREE.MeshLambertMaterial({ color: 0x5a7fa8, side: THREE.DoubleSide }));
      if (b.id === sel) {
        const pts = []; for (const fc of faces) for (let i = 0; i < fc.pts.length; i++) { pts.push(...fc.pts[i], ...fc.pts[(i + 1) % fc.pts.length]); }
        const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.BufferAttribute(toThree(pts), 3));
        grp.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0xffd04a })));
      }
      this.g.buildings.add(grp);
    }
    this.v.requestRender();
  }

  // obstacles: [{outline3: [[x,y,z]...], height, normal}]
  updateObstacles(list, sel) {
    this._clear(this.g.obstacles);
    const pos = [], posSel = [];
    for (const o of list) {
      const P = o.outline3, n = o.normal, h = Math.max(0.05, o.height || 0.5);
      const top = P.map(p => [p[0] + n[0] * h, p[1] + n[1] * h, p[2] + n[2] * h]);
      const arr = o.id === sel ? posSel : pos;
      try { arr.push(...polyTris(top, n)); } catch (e) { /* degenerate */ }
      for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length], c = top[(i + 1) % P.length], d = top[i]; arr.push(...a, ...b, ...c, ...a, ...c, ...d); }
    }
    for (const [arr, col] of [[pos, 0xd04545], [posSel, 0xffd04a]]) {
      if (!arr.length) continue;
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(toThree(arr), 3)); geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: 0.85 }));
      m.castShadow = true; this.g.obstacles.add(m);
    }
    this.v.requestRender();
  }

  // modules: [{fid, key, corners, color?}] ; one merged mesh, faceIndex/2 -> module
  updateModules(mods, selFid) {
    this._clear(this.g.modules);
    this.modList = mods;
    if (!mods.length) { this.v.requestRender(); return; }
    const pos = new Float32Array(mods.length * 18), col = new Float32Array(mods.length * 18);
    const c = new THREE.Color();
    mods.forEach((m, i) => {
      const [a, b, cc, d] = m.corners;
      const q = [a, b, cc, a, cc, d];
      if (m.color) c.set(m.color); else c.set(m.fid === selFid ? '#3d6fb8' : '#1c2c48');
      q.forEach((p, k) => { pos[i * 18 + k * 3] = p[0]; pos[i * 18 + k * 3 + 1] = p[2]; pos[i * 18 + k * 3 + 2] = -p[1]; col[i * 18 + k * 3] = c.r; col[i * 18 + k * 3 + 1] = c.g; col[i * 18 + k * 3 + 2] = c.b; });
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.computeVertexNormals();
    const mat = new THREE.MeshPhongMaterial({ vertexColors: true, side: THREE.DoubleSide, shininess: 60, specular: 0x334455, polygonOffset: true, polygonOffsetFactor: -1 });
    const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = true; mesh.receiveShadow = true; mesh.userData.kind = 'modules';
    this.g.modules.add(mesh);
    // module frames
    const lp = new Float32Array(mods.length * 24);
    mods.forEach((m, i) => { for (let k = 0; k < 4; k++) { const p = m.corners[k], q = m.corners[(k + 1) % 4]; lp.set([p[0], p[2] + 0.005, -p[1], q[0], q[2] + 0.005, -q[1]], i * 24 + k * 6); } });
    const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.BufferAttribute(lp, 3));
    this.g.modules.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x8a9bb0, transparent: true, opacity: 0.6 })));
    this.v.requestRender();
  }
  // Survey control points must ignore planned geometry and detected surfaces.
  pickModel(ev) {
    if (!this.g.model.visible || !this.modelRoot) return null;
    const hit = this.v.pick(ev, [this.modelRoot]);
    return hit ? fromV(hit.point) : null;
  }
  // pick -> {kind, id|fid/key, point(local)}
  pick(ev) {
    const objs = [];
    if (this.g.modules.visible) objs.push(...this.g.modules.children.filter(o => o.isMesh));
    if (this.g.buildings.visible) objs.push(this.g.buildings);
    if (this.g.surfaces.visible) objs.push(...this.g.surfaces.children);
    if (this.g.model.visible) objs.push(this.g.model);
    if (this.g.ground.visible) objs.push(this.g.ground);
    const h = this.v.pick(ev, objs);
    if (!h) return null;
    const point = fromV(h.point);
    let o = h.object;
    if (o.userData.kind === 'modules') { const m = this.modList[Math.floor(h.faceIndex / 2)]; return { kind: 'module', fid: m.fid, key: m.key, point }; }
    if (o.userData.kind === 'surface') return { kind: 'surface', id: o.userData.ids[h.faceIndex], point };
    while (o && !o.userData.kind) o = o.parent;
    if (o && o.userData.kind === 'building') return { kind: 'building', id: o.userData.id, point };
    return { kind: 'ground', point };
  }
  overlay(lines) {   // [{pts:[[x,y,z]...], color, closed}]
    this._clear(this.g.overlay);
    for (const l of lines) {
      const pts = l.pts.map(p => toV(p[0], p[1], (p[2] || 0) + 0.06));
      if (l.closed) pts.push(pts[0]);
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      if (l.markers) {
        const markers = new THREE.PointsMaterial({ color: 0xffd04a, size: 8, sizeAttenuation: false, depthTest: false });
        this.g.overlay.add(new THREE.Points(geo.clone(), markers));
      }
      this.g.overlay.add(new THREE.Line(geo, new THREE.LineBasicMaterial({ color: l.color || 0xffd04a, depthTest: false })));
    }
    this.v.requestRender();
  }
  dispose() { this.compass.remove(); this.v.dispose(); }
}
export { bbox };
