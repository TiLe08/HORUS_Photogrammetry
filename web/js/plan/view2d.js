// 2D top view on a canvas: orthophoto/satellite tiles, blueprints, and the vector plan on top.
// World coordinates: local metres (x east, y north). Screen: CSS pixels.
const TILE = 512;

export class View2D {
  constructor(container) {
    this.c = document.createElement('canvas');
    this.c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;touch-action:none';
    container.append(this.c);
    this.g = this.c.getContext('2d');
    this.scale = 4; this.cx = 0; this.cy = 0;     // px per metre, view centre
    this.rot = 0;                                   // view rotation (rad), 0 = grid north up
    this.rasters = [];                              // [{key, info, url(z,x,y), opacity, visible}]
    this.blueprints = [];                           // [{id, img, tf:{tx,ty,rot,scale}, opacity, visible}]
    this.tiles = new Map();
    this.drawers = [];                              // functions(g, view) drawn after rasters
    this.onPointer = null;
    this._needs = true;
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(container);
    this.resize();
    this._bind();
    const loop = () => { this.raf = requestAnimationFrame(loop); if (this._needs) { this._needs = false; this.draw(); } };
    loop();
  }
  request() { this._needs = true; }
  resize() { const r = this.c.getBoundingClientRect(); this.w = r.width; this.h = r.height; const d = devicePixelRatio || 1; this.c.width = r.width * d; this.c.height = r.height * d; this.request(); }
  w2s(x, y) {
    const dx = (x - this.cx) * this.scale, dy = (y - this.cy) * this.scale;
    const c = Math.cos(this.rot), s = Math.sin(this.rot);
    return [this.w / 2 + dx * c - dy * s, this.h / 2 - (dx * s + dy * c)];
  }
  s2w(px, py) {
    const dx = px - this.w / 2, dy = -(py - this.h / 2);
    const c = Math.cos(-this.rot), s = Math.sin(-this.rot);
    return [this.cx + (dx * c - dy * s) / this.scale, this.cy + (dx * s + dy * c) / this.scale];
  }
  fit(b, pad = 40) {
    const [x0, y0, x1, y1] = b;
    this.cx = (x0 + x1) / 2; this.cy = (y0 + y1) / 2;
    this.scale = Math.min((this.w - 2 * pad) / Math.max(1, x1 - x0), (this.h - 2 * pad) / Math.max(1, y1 - y0));
    this.request();
  }
  _bind() {
    let drag = null;
    const ev2 = (e) => { const r = this.c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    this.c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const [px, py] = ev2(e), before = this.s2w(px, py);
      this.scale = Math.min(800, Math.max(0.05, this.scale * Math.exp(-e.deltaY * 0.0015)));
      const after = this.s2w(px, py); this.cx += before[0] - after[0]; this.cy += before[1] - after[1]; this.request();
    }, { passive: false });
    this.c.addEventListener('pointerdown', (e) => {
      const [px, py] = ev2(e);
      const pan = e.button === 1 || e.button === 2 || (e.button === 0 && this.spaceDown);
      if (pan) { drag = { px, py, cx: this.cx, cy: this.cy }; this.c.setPointerCapture(e.pointerId); e.preventDefault(); return; }
      this.onPointer?.('down', this.s2w(px, py), e, [px, py]);
    });
    this.c.addEventListener('pointermove', (e) => {
      const [px, py] = ev2(e);
      if (drag) {
        const a = this.s2w(drag.px, drag.py), b = this.s2w(px, py);
        this.cx = drag.cx; this.cy = drag.cy;
        const a2 = this.s2w(drag.px, drag.py), b2 = this.s2w(px, py);
        this.cx = drag.cx - (b2[0] - a2[0]); this.cy = drag.cy - (b2[1] - a2[1]); this.request(); return;
      }
      this.mouse = this.s2w(px, py); this.mousePx = [px, py];
      this.onPointer?.('move', this.mouse, e, [px, py]);
    });
    this.c.addEventListener('pointerup', (e) => { if (drag) { drag = null; return; } const [px, py] = ev2(e); this.onPointer?.('up', this.s2w(px, py), e, [px, py]); });
    this.c.addEventListener('dblclick', (e) => { const [px, py] = ev2(e); this.onPointer?.('dbl', this.s2w(px, py), e, [px, py]); });
    this.c.addEventListener('contextmenu', (e) => { e.preventDefault(); const [px, py] = ev2(e); if (!drag) this.onPointer?.('context', this.s2w(px, py), e, [px, py]); });
    window.addEventListener('keydown', this._kd = (e) => { if (e.code === 'Space' && e.target === document.body) { this.spaceDown = true; this.c.style.cursor = 'grab'; } });
    window.addEventListener('keyup', this._ku = (e) => { if (e.code === 'Space') { this.spaceDown = false; this.c.style.cursor = ''; } });
  }
  tile(r, z, x, y) {
    const k = `${r.key}/${z}/${x}/${y}`;
    let t = this.tiles.get(k);
    if (!t) {
      t = { img: new Image(), ok: false };
      t.img.onload = () => { t.ok = true; this.request(); };
      t.img.onerror = () => { t.bad = true; };
      t.img.src = r.url(z, x, y);
      this.tiles.set(k, t);
      if (this.tiles.size > 600) { const first = this.tiles.keys().next().value; this.tiles.delete(first); }
    }
    return t;
  }
  _drawRaster(g, r) {
    const inf = r.info, [bx0, by0, bx1, by1] = inf.bounds;
    const want = Math.log2(inf.r0 * this.scale * (devicePixelRatio || 1));
    const z = Math.max(0, Math.min(inf.maxz, Math.round(want)));
    const corners = [[0, 0], [this.w, 0], [0, this.h], [this.w, this.h]].map(([a, b]) => this.s2w(a, b));
    const vx0 = Math.min(...corners.map(c => c[0])), vx1 = Math.max(...corners.map(c => c[0]));
    const vy0 = Math.min(...corners.map(c => c[1])), vy1 = Math.max(...corners.map(c => c[1]));
    g.globalAlpha = r.opacity;
    for (let zz = Math.max(0, z - 3); zz <= z; zz++) {
      const mpp = inf.r0 / 2 ** zz, span = TILE * mpp;
      const tx0 = Math.max(0, Math.floor((vx0 - bx0) / span)), tx1 = Math.floor((Math.min(vx1, bx1) - bx0) / span);
      const ty0 = Math.max(0, Math.floor((by1 - vy1) / span)), ty1 = Math.floor((by1 - Math.max(vy0, by0)) / span);
      if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) > 400) continue;
      for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
        const t = zz === z ? this.tile(r, zz, tx, ty) : this.tiles.get(`${r.key}/${zz}/${tx}/${ty}`);
        if (!t || !t.ok) continue;
        const x = bx0 + tx * span, y = by1 - ty * span;
        this._img(g, t.img, x, y, span / TILE);
      }
    }
    g.globalAlpha = 1;
  }
  // draw an image whose top-left pixel sits at world (x, y), pixel size m, rotated by rot (rad, ccw)
  _img(g, img, x, y, m, rot = 0) {
    const [sx, sy] = this.w2s(x, y);
    g.save(); g.translate(sx, sy); g.rotate(-(this.rot + rot)); g.scale(m * this.scale, m * this.scale);
    g.drawImage(img, 0, 0); g.restore();
  }
  draw() {
    const g = this.g, d = devicePixelRatio || 1;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.fillStyle = '#0b1016'; g.fillRect(0, 0, this.w, this.h);
    g.imageSmoothingQuality = 'high';
    for (const r of this.rasters) if (r.visible) this._drawRaster(g, r);
    for (const b of this.blueprints) {
      if (!b.visible || !b.img.complete) continue;
      g.globalAlpha = b.opacity;
      this._img(g, b.img, b.tf.tx, b.tf.ty, b.tf.scale, b.tf.rot * Math.PI / 180);
      g.globalAlpha = 1;
    }
    for (const f of this.drawers) f(g, this);
    this._scaleBar(g);
  }
  _scaleBar(g) {
    const target = 120 / this.scale; const p = 10 ** Math.floor(Math.log10(target));
    const m = [1, 2, 5, 10].map(k => k * p).filter(v => v <= target).pop() || p;
    const L = m * this.scale, x = 14, y = this.h - 16;
    g.fillStyle = 'rgba(10,14,20,.7)'; g.fillRect(x - 6, y - 18, L + 50, 28);
    g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.moveTo(x, y - 5); g.lineTo(x, y); g.lineTo(x + L, y); g.lineTo(x + L, y - 5); g.stroke();
    g.fillStyle = '#fff'; g.font = '11px sans-serif'; g.fillText(m >= 1 ? `${m} m` : `${m * 100} cm`, x + L + 6, y);
  }
  // render a world region into an offscreen canvas (textures for planned buildings)
  async renderRegion(b, px, source) {
    const W = Math.min(4096, Math.max(16, Math.ceil((b[2] - b[0]) / px))), H = Math.min(4096, Math.max(16, Math.ceil((b[3] - b[1]) / px)));
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d'); g.fillStyle = '#9a958c'; g.fillRect(0, 0, W, H);
    const sx = W / (b[2] - b[0]), sy = H / (b[3] - b[1]);
    const place = (img, x, y, m, rot = 0) => { g.save(); g.translate((x - b[0]) * sx, (b[3] - y) * sy); g.rotate(-rot); g.scale(m * sx, m * sy); g.drawImage(img, 0, 0); g.restore(); };
    if (source && source.startsWith('blueprint:')) {
      const bp = this.blueprints.find(x => 'blueprint:' + x.id === source);
      if (bp) { await bp.img.decode().catch(() => {}); place(bp.img, bp.tf.tx, bp.tf.ty, bp.tf.scale, bp.tf.rot * Math.PI / 180); }
    } else {
      const r = this.rasters.find(x => x.visible) || this.rasters[0];
      if (r) {
        const inf = r.info, z = Math.max(0, Math.min(inf.maxz, Math.round(Math.log2(inf.r0 / px))));
        const mpp = inf.r0 / 2 ** z, span = TILE * mpp, [bx0, , , by1] = inf.bounds;
        const jobs = [];
        for (let ty = Math.max(0, Math.floor((by1 - b[3]) / span)); ty <= Math.floor((by1 - b[1]) / span); ty++)
          for (let tx = Math.max(0, Math.floor((b[0] - bx0) / span)); tx <= Math.floor((b[2] - bx0) / span); tx++) {
            const t = this.tile(r, z, tx, ty);
            jobs.push(new Promise(res => { if (t.ok) res(); else { t.img.addEventListener('load', res, { once: true }); t.img.addEventListener('error', res, { once: true }); setTimeout(res, 8000); } }).then(() => { if (t.ok) place(t.img, bx0 + tx * span, by1 - ty * span, span / TILE); }));
          }
        await Promise.all(jobs);
      }
    }
    return cv;
  }
  dispose() { cancelAnimationFrame(this.raf); this.ro.disconnect(); window.removeEventListener('keydown', this._kd); window.removeEventListener('keyup', this._ku); this.c.remove(); }
}

// helpers for drawing polygons in world coordinates
export function pathPoly(g, v, pts, close = true) {
  g.beginPath();
  pts.forEach((p, i) => { const [x, y] = v.w2s(p[0], p[1]); i ? g.lineTo(x, y) : g.moveTo(x, y); });
  if (close) g.closePath();
}
