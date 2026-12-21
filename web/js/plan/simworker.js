// Shading + yield worker. Builds its own BVH over the scene triangles (model, planned buildings, obstacles and
// all modules), then for its share of the modules computes
//   1. beam shading per sun-position bin at sample points on each bypass-diode substring
//      (electrical effect after Martinez-Moreno et al. 2010),
//   2. sky view factors (isotropic sky and horizon band) by hemisphere ray casting,
//   3. the hourly energy chain: Perez transposition, IAM (Martin & Ruiz), Faiman temperature, temperature and
//      low-light losses, summed per module, per month and per hour (DC, for the inverter step on the main thread).
/* eslint-env worker */

// ---------------- BVH ----------------
function buildBVH(tri) {
  const n = tri.length / 9;
  const cen = new Float32Array(n * 3), bmin = new Float32Array(n * 3), bmax = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++) {
      const v0 = tri[i * 9 + a], v1 = tri[i * 9 + 3 + a], v2 = tri[i * 9 + 6 + a];
      bmin[i * 3 + a] = Math.min(v0, v1, v2); bmax[i * 3 + a] = Math.max(v0, v1, v2);
      cen[i * 3 + a] = (v0 + v1 + v2) / 3;
    }
  }
  const idx = new Uint32Array(n); for (let i = 0; i < n; i++) idx[i] = i;
  const maxNodes = 2 * n + 8;
  const nb = new Float32Array(maxNodes * 6), nl = new Int32Array(maxNodes), nc = new Int32Array(maxNodes);   // nc>0: leaf count, else nl = left child (right = left+1)
  let count = 1;
  const stack = [[0, 0, n]];
  while (stack.length) {
    const [node, s, e] = stack.pop();
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    let cx0 = Infinity, cy0 = Infinity, cz0 = Infinity, cx1 = -Infinity, cy1 = -Infinity, cz1 = -Infinity;
    for (let k = s; k < e; k++) {
      const i = idx[k];
      x0 = Math.min(x0, bmin[i * 3]); y0 = Math.min(y0, bmin[i * 3 + 1]); z0 = Math.min(z0, bmin[i * 3 + 2]);
      x1 = Math.max(x1, bmax[i * 3]); y1 = Math.max(y1, bmax[i * 3 + 1]); z1 = Math.max(z1, bmax[i * 3 + 2]);
      cx0 = Math.min(cx0, cen[i * 3]); cy0 = Math.min(cy0, cen[i * 3 + 1]); cz0 = Math.min(cz0, cen[i * 3 + 2]);
      cx1 = Math.max(cx1, cen[i * 3]); cy1 = Math.max(cy1, cen[i * 3 + 1]); cz1 = Math.max(cz1, cen[i * 3 + 2]);
    }
    nb.set([x0, y0, z0, x1, y1, z1], node * 6);
    const cnt = e - s;
    const ex = [cx1 - cx0, cy1 - cy0, cz1 - cz0];
    const ax = ex[0] > ex[1] ? (ex[0] > ex[2] ? 0 : 2) : (ex[1] > ex[2] ? 1 : 2);
    if (cnt <= 4 || ex[ax] < 1e-6) { nl[node] = s; nc[node] = cnt; continue; }
    // median split (nth_element via partial sort on the axis)
    const mid = (s + e) >> 1;
    select(idx, s, e - 1, mid, cen, ax);
    const left = count; count += 2;
    nl[node] = left; nc[node] = 0;
    stack.push([left, s, mid], [left + 1, mid, e]);
  }
  return { tri, idx, nb, nl, nc };
}
function select(idx, lo, hi, k, cen, ax) {   // quickselect
  while (hi > lo) {
    const pv = cen[idx[(lo + hi) >> 1] * 3 + ax];
    let i = lo, j = hi;
    while (i <= j) {
      while (cen[idx[i] * 3 + ax] < pv) i++;
      while (cen[idx[j] * 3 + ax] > pv) j--;
      if (i <= j) { const t = idx[i]; idx[i] = idx[j]; idx[j] = t; i++; j--; }
    }
    if (k <= j) hi = j; else if (k >= i) lo = i; else return;
  }
}
const stk = new Int32Array(256);
function occluded(B, ox, oy, oz, dx, dy, dz, tmax = 1e9) {
  const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz, { nb, nl, nc, tri, idx } = B;
  let sp = 0; stk[sp++] = 0;
  while (sp) {
    const n = stk[--sp], o = n * 6;
    let t0 = (nb[o] - ox) * ix, t1 = (nb[o + 3] - ox) * ix;
    let tmin = Math.min(t0, t1), tmx = Math.max(t0, t1);
    t0 = (nb[o + 1] - oy) * iy; t1 = (nb[o + 4] - oy) * iy;
    tmin = Math.max(tmin, Math.min(t0, t1)); tmx = Math.min(tmx, Math.max(t0, t1));
    t0 = (nb[o + 2] - oz) * iz; t1 = (nb[o + 5] - oz) * iz;
    tmin = Math.max(tmin, Math.min(t0, t1)); tmx = Math.min(tmx, Math.max(t0, t1));
    if (tmx < Math.max(tmin, 0) || tmin > tmax) continue;
    const c = nc[n];
    if (c > 0) {
      for (let k = nl[n], e = nl[n] + c; k < e; k++) {
        const t = idx[k] * 9;
        const ax = tri[t], ay = tri[t + 1], az = tri[t + 2];
        const e1x = tri[t + 3] - ax, e1y = tri[t + 4] - ay, e1z = tri[t + 5] - az;
        const e2x = tri[t + 6] - ax, e2y = tri[t + 7] - ay, e2z = tri[t + 8] - az;
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (det > -1e-12 && det < 1e-12) continue;
        const inv = 1 / det, sx = ox - ax, sy = oy - ay, sz = oz - az;
        const u = (sx * px + sy * py + sz * pz) * inv; if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv; if (v < 0 || u + v > 1) continue;
        const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (tt > 1e-4 && tt < tmax) return true;
      }
    } else { stk[sp++] = nl[n]; stk[sp++] = nl[n] + 1; }
  }
  return false;
}

// ---------------- radiation models ----------------
const D2R = Math.PI / 180;
const PEREZ = { // allsitescomposite1990
  F11: [-0.0083117, 0.1299457, 0.3296958, 0.5682053, 0.873028, 1.1326077, 1.0601591, 0.677747],
  F12: [0.5877285, 0.6825954, 0.4868735, 0.1874525, -0.3920403, -1.2367284, -1.5999137, -0.3272588],
  F13: [-0.0620636, -0.1513725, -0.2210958, -0.295129, -0.3616149, -0.4118494, -0.3589221, -0.2504286],
  F21: [-0.0596012, -0.0189325, 0.055414, 0.1088631, 0.2255647, 0.2877813, 0.2642124, 0.1561313],
  F22: [0.0721249, 0.065965, -0.0639588, -0.1519229, -0.4620442, -0.8230357, -1.127234, -1.3765031],
  F23: [-0.0220216, -0.0288748, -0.0260542, -0.0139754, 0.0012448, 0.0558651, 0.1310694, 0.2506212],
};
const EPS = [1.065, 1.23, 1.5, 1.95, 2.8, 4.5, 6.2];
function perezF(dhi, dni, zen, doy) {
  if (dhi <= 0) return [0, 0];
  const Z = zen * D2R, I0 = 1367 * (1 + 0.033 * Math.cos(2 * Math.PI * doy / 365));
  const am = 1 / (Math.cos(Z) + 0.50572 * Math.pow(Math.max(0.1, 96.07995 - zen), -1.6364));
  const eps = ((dhi + dni) / dhi + 1.041 * Z ** 3) / (1 + 1.041 * Z ** 3);
  const delta = dhi * am / I0;
  let b = 0; while (b < 7 && eps >= EPS[b]) b++;
  const F1 = Math.max(0, PEREZ.F11[b] + PEREZ.F12[b] * delta + PEREZ.F13[b] * Z);
  const F2 = PEREZ.F21[b] + PEREZ.F22[b] * delta + PEREZ.F23[b] * Z;
  return [F1, F2];
}
const AR = 0.16;
const iamBeam = (c) => c <= 0 ? 0 : (1 - Math.exp(-c / AR)) / (1 - Math.exp(-1 / AR));
function iamDiffuse(beta) {   // Martin & Ruiz diffuse approximations
  const c1 = 4 / (3 * Math.PI), c2 = -0.074, b = Math.max(1e-3, Math.min(Math.PI - 1e-3, beta)), sb = Math.sin(b), cb = Math.cos(b);
  const xs = sb + (Math.PI - b - sb) / (1 + cb), xg = sb + (b - sb) / (1 - cb);
  return [1 - Math.exp(-(c1 * xs + c2 * xs * xs) / AR), 1 - Math.exp(-(c1 * xg + c2 * xg * xg) / AR)];
}

// hemisphere directions (equal area, Fibonacci)
function hemi(n) {
  const out = [], ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) { const z = 1 - (i + 0.5) / n, r = Math.sqrt(1 - z * z), a = i * ga; out.push([r * Math.cos(a), r * Math.sin(a), z]); }
  return out;
}

let B = null;
self.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'scene') { const t0 = performance.now(); B = buildBVH(m.tri); self.postMessage({ type: 'built', ms: performance.now() - t0 }); return; }
  if (m.type === 'run') {
    try { self.postMessage({ type: 'result', res: run(m) }); } catch (e) { self.postMessage({ type: 'error', error: String(e && e.stack || e) }); }
  }
  if (m.type === 'map') {
    try { const res = yearMap(m); self.postMessage({ type: 'result', res }, [res.shade.buffer, res.irr.buffer]); } catch (e) { self.postMessage({ type: 'error', error: String(e && e.stack || e) }); }
  }
};

/* Yearly shading map: for points on surfaces, the share of a whole year's irradiation that is lost to shadows.
   m.pos / m.nrm: Float32Array(3n) points and their upward/outward normals.
   m.sun: { dir: Float32Array(3k) sun directions of the year's sun-position bins, beam: Float64Array(k) beam
   + circumsolar energy at normal incidence per bin [Wh/m²], blocked: Uint8Array(k) bins behind the far horizon },
   m.diffuse: isotropic sky energy on a horizontal plane [Wh/m²], m.ground: GHI x albedo [Wh/m²].
   Returns shade (0..1) and irr (kWh/m² per year incl. shading) per point. */
function yearMap(m) {
  const { pos, nrm, sun, opts } = m, n = pos.length / 3, K = sun.beam.length;
  const sky = hemi(opts.skyRays || 64), off = opts.offset ?? 0.2;   // about module height: above the scan's surface noise
  const shade = new Float32Array(n), irr = new Float32Array(n);
  const hor = opts.horizon;
  const horEl = (dx, dy) => { if (!hor) return -90; let a = Math.atan2(dx, dy) / D2R; a = ((Math.round(a) % 360) + 360) % 360; return hor[a]; };
  for (let i = 0; i < n; i++) {
    const nx = nrm[i * 3], ny = nrm[i * 3 + 1], nz = nrm[i * 3 + 2];
    const ox = pos[i * 3] + nx * off, oy = pos[i * 3 + 1] + ny * off, oz = pos[i * 3 + 2] + nz * off;
    let bNom = 0, bSh = 0;
    for (let k = 0; k < K; k++) {
      const dx = sun.dir[k * 3], dy = sun.dir[k * 3 + 1], dz = sun.dir[k * 3 + 2];
      const c = nx * dx + ny * dy + nz * dz; if (c <= 0) continue;
      const e = sun.beam[k] * c; bNom += e;
      if (!sun.blocked[k] && !occluded(B, ox, oy, oz, dx, dy, dz)) bSh += e;
    }
    let wAll = 0, wVis = 0;
    for (const d of sky) {
      const w = nx * d[0] + ny * d[1] + nz * d[2]; if (w <= 0) continue;
      wAll += w;
      if (Math.asin(d[2]) / D2R > horEl(d[0], d[1]) && !occluded(B, ox, oy, oz, d[0], d[1], d[2], 2000)) wVis += w;
    }
    const svf = wAll ? wVis / wAll : 1, cb = Math.max(-1, Math.min(1, nz));
    const dNom = m.diffuse * (1 + cb) / 2, gr = m.ground * (1 - cb) / 2;
    const nom = bNom + dNom + gr, sh = bSh + dNom * svf + gr;
    shade[i] = nom > 0 ? Math.max(0, 1 - sh / nom) : 0;
    irr[i] = sh / 1000;
    if ((i + 1) % 500 === 0) self.postMessage({ type: 'progress', done: 500 });
  }
  return { shade, irr };
}

function run(m) {
  const { mods, bins, hours, opts } = m;
  // mods: [{n:[3], pts:[[x,y,z]... grouped by substring], subs:k, pstc, gamma, u0, u1, area, horizonEl(fn) no}]
  const NB = bins.dir.length / 3;
  const hor = opts.horizon;   // Float32Array(360) far horizon elevation per grid azimuth degree (or null)
  const horEl = (dx, dy, dz) => { if (!hor) return -90; let a = Math.atan2(dx, dy) / D2R; a = ((Math.round(a) % 360) + 360) % 360; return hor[a]; };
  const sky = hemi(opts.skyRays || 96);
  const nH = hours.t.length;
  const out = { mods: [], hourlyDC: new Float32Array(nH), monthly: new Float64Array(12) };
  const tot = { poaNom: 0, poaFar: 0, poaShaded: 0, eff: 0, dcStc: 0, lowlight: 0, temp: 0, dc: 0 };
  let done = 0;
  for (const md of mods) {
    const n = md.n, cb = n[2];      // cos tilt (n is the upward/outward normal)
    const beta = Math.acos(Math.max(-1, Math.min(1, cb)));
    const [iamS, iamG] = iamDiffuse(beta);
    const pts = md.pts, S = md.subs, perSub = pts.length / S;
    const off = 0.03;
    // 1. beam factor per bin (electrical), geometric shaded fraction
    const bf = new Float32Array(NB), gf = new Float32Array(NB);
    for (let b = 0; b < NB; b++) {
      const dx = bins.dir[b * 3], dy = bins.dir[b * 3 + 1], dz = bins.dir[b * 3 + 2];
      const cosI = n[0] * dx + n[1] * dy + n[2] * dz;
      if (cosI <= 0) { bf[b] = 0; gf[b] = 1; continue; }
      if (bins.blocked[b]) { bf[b] = 0; gf[b] = 1; continue; }
      let shadedPts = 0, shadedSubs = 0;
      for (let s = 0; s < S; s++) {
        let any = false;
        for (let k = 0; k < perSub; k++) {
          const p = pts[s * perSub + k];
          if (occluded(B, p[0] + n[0] * off, p[1] + n[1] * off, p[2] + n[2] * off, dx, dy, dz)) { shadedPts++; any = true; }
        }
        if (any) shadedSubs++;
      }
      const Fgs = shadedPts / pts.length;
      gf[b] = Fgs;
      // Martinez-Moreno: P/P0 = (1 - Fgs) * (1 - Nsb / (Nb + 1)) for the beam part
      bf[b] = (1 - Fgs) * (1 - shadedSubs / (S + 1));
    }
    // 2. sky view factors (relative to the unobstructed view of a plane with this tilt)
    const c = md.c;
    let wAll = 0, wVis = 0, hAll = 0, hVis = 0;
    for (const d of sky) {
      const w = n[0] * d[0] + n[1] * d[1] + n[2] * d[2]; if (w <= 0) continue;
      const el = Math.asin(d[2]) / D2R;
      const vis = el > horEl(d[0], d[1], d[2]) && !occluded(B, c[0] + n[0] * off, c[1] + n[1] * off, c[2] + n[2] * off, d[0], d[1], d[2], 2000);
      wAll += w; if (vis) wVis += w;
      if (el < 12) { hAll += w; if (vis) hVis += w; }
    }
    const svf = wAll ? wVis / wAll : 1, hvf = hAll ? hVis / hAll : svf;
    // 3. hourly chain
    let ePoaNom = 0, ePoaFar = 0, ePoaSh = 0, eEff = 0, eStc = 0, eLL = 0, eT = 0, eDC = 0;
    const g = md.gamma / 100, u0 = md.u0, u1 = md.u1, p = md.pstc, A = md.area;
    for (let h = 0; h < nH; h++) {
      const ghi = hours.ghi[h]; if (ghi <= 0) continue;
      const b = hours.bin[h], dni = hours.dni[h], dhi = hours.dhi[h];
      const sx = hours.sx[h], sy = hours.sy[h], sz = hours.sz[h];
      const cosI = Math.max(0, n[0] * sx + n[1] * sy + n[2] * sz);
      const cosZ = Math.max(Math.cos(85 * D2R), sz);
      const F1 = hours.F1[h], F2 = hours.F2[h];
      const beam = dni * cosI;
      const circ = dhi * F1 * cosI / cosZ, iso = dhi * (1 - F1) * (1 + cb) / 2, hb = dhi * F2 * Math.sqrt(Math.max(0, 1 - cb * cb));
      const gr = ghi * opts.albedo * (1 - cb) / 2;
      const far = b >= 0 && bins.blocked[b] ? 0 : 1;
      const poaNom = beam + circ + iso + Math.max(0, hb) + gr;
      const poaFar = (beam + circ) * far + iso + Math.max(0, hb) + gr;
      const fb = b >= 0 ? bf[b] : 0, fg = b >= 0 ? 1 - gf[b] : 0;
      const beamEff = (beam + circ) * (b >= 0 ? fb : 0);
      const poaSh = (beam + circ) * (b >= 0 ? fg : 0) + iso * svf + Math.max(0, hb) * hvf + gr;
      const ia = iamBeam(cosI);
      const eff = beamEff * ia + (iso * svf + Math.max(0, hb) * hvf) * iamS + gr * iamG;
      // module temperature (Faiman) and DC power
      const tc = hours.temp[h] + poaSh / (u0 + u1 * hours.wind[h]);
      const stc = p * eff / 1000;
      const ll = eff > 10 ? Math.min(1, 1 + 0.012 * Math.log(eff / 1000)) : 0.9;
      const dc = Math.max(0, stc * ll * (1 + g * (tc - 25)));
      ePoaNom += poaNom; ePoaFar += poaFar; ePoaSh += poaSh; eEff += eff; eStc += stc; eLL += stc * ll; eDC += dc;
      out.hourlyDC[h] += dc;
      out.monthly[hours.month[h]] += dc;
    }
    // Wh -> kWh
    out.mods.push({ i: md.i, poaNom: ePoaNom / 1000, poaSh: ePoaSh / 1000, dc: eDC / 1000, svf, shade: ePoaNom > 0 ? 1 - ePoaSh / ePoaNom : 0 });
    tot.poaNom += ePoaNom * p / 1e6; tot.poaFar += ePoaFar * p / 1e6; tot.poaShaded += ePoaSh * p / 1e6; tot.eff += eEff * p / 1e6;
    tot.dcStc += eStc / 1000; tot.lowlight += eLL / 1000; tot.dc += eDC / 1000;
    if (++done % 25 === 0) self.postMessage({ type: 'progress', done });
  }
  out.tot = tot;
  return out;
}
