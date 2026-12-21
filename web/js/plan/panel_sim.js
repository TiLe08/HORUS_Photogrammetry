// Step 5: shading and yield simulation, heatmap, sun study.
import { t, addStrings, lang } from '../i18n.js';
import { el, toast, errToast, fmt, field } from '../ui.js';
import { get, put } from '../api.js';
import { simulate, cancelSimulation, planSignature, sunPos, sunVec, yearShadingMap, mapSignature } from './sim.js';

addStrings({
  si_title: ['Simulation', 'Simulation'], si_weather: ['Weather data', 'Wetterdaten'],
  src_pvgis_tmy: ['PVGIS typical year (recommended)', 'PVGIS typisches Jahr (empfohlen)'], src_openmeteo: ['Open-Meteo, real year', 'Open-Meteo, reales Jahr'],
  src_synthetic: ['Offline estimate (no internet, not for quotes)', 'Offline-Schätzung (ohne Internet, nicht für Angebote)'],
  si_year: ['Year', 'Jahr'], si_losses: ['Losses and settings', 'Verluste und Einstellungen'],
  si_albedo: ['Ground reflectance (albedo)', 'Bodenreflexion (Albedo)'], si_soiling: ['Soiling', 'Verschmutzung'], si_lid: ['LID / LeTID', 'LID / LeTID'],
  si_mismatch: ['Mismatch', 'Mismatch'], si_dcw: ['DC cabling', 'DC-Verkabelung'], si_acw: ['AC cabling', 'AC-Verkabelung'], si_avail: ['Availability', 'Verfügbarkeit'],
  si_far: ['Far horizon (mountains) from PVGIS', 'Fernhorizont (Berge) von PVGIS'], si_res: ['Accuracy', 'Genauigkeit'],
  res_fast: ['Fast (1 point per module)', 'Schnell (1 Punkt pro Modul)'], res_normal: ['Normal (6 points, bypass diodes)', 'Normal (6 Punkte, Bypassdioden)'], res_high: ['High (12 points)', 'Hoch (12 Punkte)'],
  si_inverters: ['Inverters', 'Wechselrichter'], si_add_inv: ['Add inverter', 'Wechselrichter hinzufügen'], si_count: ['Count', 'Anzahl'],
  si_dcac: ['DC/AC ratio', 'DC/AC-Verhältnis'], si_no_inv: ['No inverter chosen: 98 % efficiency, no clipping.', 'Kein Wechselrichter gewählt: 98 % Wirkungsgrad, keine Abregelung.'],
  si_run: ['Run simulation', 'Simulation starten'], si_running: ['Simulating…', 'Simuliert…'], si_cancel: ['Cancel', 'Abbrechen'],
  si_outdated: ['The plan has changed since this result. Run the simulation again.', 'Der Plan wurde seit diesem Ergebnis geändert. Simulation erneut starten.'],
  si_results: ['Results', 'Ergebnisse'], si_annual: ['Annual yield', 'Jahresertrag'], si_specific: ['Specific yield', 'Spezifischer Ertrag'],
  si_pr: ['Performance ratio', 'Performance Ratio'], si_shading: ['Shading loss', 'Verschattungsverlust'], si_monthly: ['Monthly yield', 'Monatlicher Ertrag'],
  si_losses_t: ['Energy flow', 'Energiefluss'], si_per_f: ['Per array', 'Pro Modulfeld'], si_heat: ['Colour modules by', 'Module einfärben nach'],
  heat_off: ['Off', 'Aus'], heat_irr: ['Irradiation incl. shading', 'Einstrahlung inkl. Verschattung'], heat_shade: ['Shading loss', 'Verschattungsverlust'],
  si_sun: ['Sun and shadow study', 'Sonnen- und Schattenstudie'], si_date: ['Date', 'Datum'], si_time: ['Time (UTC + longitude)', 'Uhrzeit (Ortszeit)'],
  si_sun_now: ['Sun: azimuth {az}°, elevation {el}°', 'Sonne: Azimut {az}°, Höhe {el}°'], si_below: ['Sun below the horizon', 'Sonne unter dem Horizont'],
  si_need_modules: ['Plan modules first (step 4).', 'Zuerst Module planen (Schritt 4).'],
  si_weather_failed: ['Weather data could not be loaded. Check the internet connection, or use the offline estimate.', 'Wetterdaten konnten nicht geladen werden. Internetverbindung prüfen oder die Offline-Schätzung verwenden.'],
  si_use_offline: ['Use offline estimate', 'Offline-Schätzung verwenden'], si_horizon_failed: ['Far horizon could not be loaded and was ignored.', 'Fernhorizont konnte nicht geladen werden und wurde ignoriert.'],
  si_took: ['{s} s, {n} triangles', '{s} s, {n} Dreiecke'], si_next: ['Continue: report & export', 'Weiter: Bericht & Export'],
  stage_weather: ['loading weather', 'Wetterdaten laden'], stage_sun: ['sun positions', 'Sonnenstände'], stage_scene: ['preparing 3D scene', '3D-Szene vorbereiten'],
  stage_shading: ['ray tracing shading', 'Verschattung berechnen'], stage_losses: ['losses', 'Verluste'],
  loss_nominal: ['Irradiation on modules × STC power', 'Einstrahlung auf Module × STC-Leistung'], loss_far_horizon: ['Far horizon', 'Fernhorizont'],
  loss_near_shading: ['Near shading (objects, rows)', 'Nahverschattung (Objekte, Reihen)'], loss_iam_bypass: ['Reflection and partial shading (bypass diodes)', 'Reflexion und Teilverschattung (Bypassdioden)'],
  loss_low_light: ['Low irradiance', 'Schwachlicht'], loss_temperature: ['Module temperature', 'Modultemperatur'],
  loss_dc_system: ['Soiling, LID, mismatch, DC cabling', 'Verschmutzung, LID, Mismatch, DC-Kabel'], loss_inverter: ['Inverter efficiency', 'Wechselrichter-Wirkungsgrad'],
  loss_clipping: ['Inverter clipping', 'Wechselrichter-Abregelung'], loss_ac_system: ['AC cabling, availability', 'AC-Kabel, Verfügbarkeit'], loss_ac: ['Energy fed in (AC)', 'Eingespeiste Energie (AC)'],
  months_short: ['Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sep,Oct,Nov,Dec', 'Jan,Feb,Mär,Apr,Mai,Jun,Jul,Aug,Sep,Okt,Nov,Dez'],
  sun_mode: ['Show', 'Anzeigen'], sun_moment: ['One date and time', 'Ein Datum und eine Uhrzeit'], sun_year: ['Whole year (average)', 'Ganzes Jahr (Durchschnitt)'],
  yr_hint: ['Colours show how much of a whole year’s sunlight each spot loses to shadows (chimneys, trees, neighbouring buildings, far horizon). Uses the weather data chosen below.', 'Die Farben zeigen, wie viel des Sonnenlichts eines ganzen Jahres jede Stelle durch Schatten verliert (Kamine, Bäume, Nachbargebäude, Fernhorizont). Nutzt die unten gewählten Wetterdaten.'],
  yr_calc: ['Calculate yearly shading', 'Jahresverschattung berechnen'], yr_recalc: ['Recalculate', 'Neu berechnen'], yr_running: ['Calculating yearly shading…', 'Jahresverschattung wird berechnet…'],
  yr_outdated: ['Surfaces, buildings, obstacles or weather settings changed since this map was calculated.', 'Flächen, Gebäude, Hindernisse oder Wettereinstellungen wurden seit der Berechnung geändert.'],
  yr_show: ['Colour by', 'Einfärben nach'], yr_shade: ['Yearly shading loss', 'Jährlicher Verschattungsverlust'], yr_irr: ['Yearly irradiation incl. shading', 'Jahreseinstrahlung inkl. Verschattung'],
  yr_info: ['{n} points every {d} m · {s} s', '{n} Punkte alle {d} m · {s} s'], yr_surface: ['Surface', 'Fläche'], yr_none: ['No surfaces yet. Detect or draw surfaces first (step 3).', 'Noch keine Flächen. Zuerst Flächen erkennen oder zeichnen (Schritt 3).'],
  'err.no_surfaces': ['No surfaces yet. Detect or draw surfaces first.', 'Noch keine Flächen. Zuerst Flächen erkennen oder zeichnen.'],
  'err.no_modules': ['Plan modules first (step 4).', 'Zuerst Module planen (Schritt 4).'], 'err.no_location': ['The project has no location.', 'Das Projekt hat keinen Standort.'],
});

let running = null, heatMode = 'off';
const sun = { doy: 172, hour: 12, mode: 'moment' };
// yearly shading map: kept per project while the program runs (recalculating takes seconds to a minute)
const yr = { maps: new Map(), busy: null, show: 'shade' };

export async function init(ctx) {
  try { const r = await get(`/api/projects/${ctx.pid}/results`); ctx.results = r && r.summary ? r : null; } catch (e) { ctx.results = null; }
  applyHeat(ctx);
}
export function unmount(ctx) {
  ctx.heat = null; ctx.shadeMap = null; ctx.legendEl.hidden = true;
  if (running || yr.busy) { cancelSimulation(ctx); running = null; yr.busy = null; }
  ctx.v3?.setShadeMap(null);
}

function ramp(v) {   // 0..1 -> blue..green..yellow..red
  const stops = [[0, [44, 62, 160]], [0.35, [40, 170, 160]], [0.65, [240, 210, 60]], [1, [230, 70, 50]]];
  let i = 0; while (i < stops.length - 2 && v > stops[i + 1][0]) i++;
  const [a, ca] = stops[i], [b, cb] = stops[i + 1], f = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return `rgb(${ca.map((c, k) => Math.round(c + (cb[k] - c) * f)).join(',')})`;
}
// module colours for a result: mode irr (irradiation incl. shading) or shade (shading loss)
export function makeHeat(R, mode) {
  const vals = [];
  for (const f of Object.values(R.modules)) for (const v of Object.values(f)) vals.push(mode === 'irr' ? v[0] : v[1]);
  vals.sort((a, b) => a - b);
  const q = (f) => vals[Math.min(vals.length - 1, Math.floor(vals.length * f))] ?? 0;
  const lo = mode === 'irr' ? q(0.02) : 0, hi = mode === 'irr' ? q(0.98) : Math.max(5, q(0.98));
  return { lo, hi, color: (fid, key) => { const v = R.modules[fid]?.[key]; if (!v) return '#333'; const x = ((mode === 'irr' ? v[0] : v[1]) - lo) / ((hi - lo) || 1); return ramp(mode === 'irr' ? x : 1 - x); } };
}
function applyHeat(ctx) {
  const R = ctx.results;
  ctx.heat = (!R || heatMode === 'off' || !R.modules) ? null : makeHeat(R, heatMode);
  ctx.shadeMap = sun.mode === 'year' ? makeShadeMap(yr.maps.get(ctx.pid), yr.show) : null;
  // legend: the yearly map when it is shown, else the module colours
  const L = ctx.shadeMap ? { ...ctx.shadeMap, mode: yr.show, title: yr.show === 'irr' ? 'yr_irr' : 'yr_shade' } : ctx.heat ? { ...ctx.heat, mode: heatMode, title: heatMode === 'irr' ? 'heat_irr' : 'heat_shade' } : null;
  if (!L) { ctx.legendEl.hidden = true; ctx.redraw(); return; }
  const { lo, hi, mode } = L, irr = mode === 'irr';
  const unit = irr ? ' kWh/m²' : ' %';
  ctx.legendEl.hidden = false; ctx.legendEl.innerHTML = '';
  const bar = el('div', { style: { width: '180px', height: '10px', borderRadius: '3px', background: `linear-gradient(90deg, ${[0, 0.35, 0.65, 1].map(x => ramp(x)).join(',')})` } });
  ctx.legendEl.append(el('div', {}, t(L.title)), bar,
    el('div.row', { style: { justifyContent: 'space-between' } }, el('span', {}, fmt(irr ? lo : hi, irr ? 0 : 1) + unit), el('span', {}, fmt(irr ? hi : lo, irr ? 0 : 1) + unit)));
  ctx.redraw();
}
// colours for the yearly shading map (same scale direction as the module colours: warm = sunny)
function makeShadeMap(M, mode) {
  if (!M) return null;
  const vals = M.cells.map(c => mode === 'irr' ? c.irr : c.shade * 100).sort((a, b) => a - b);
  const q = (f) => vals[Math.min(vals.length - 1, Math.floor(vals.length * f))] ?? 0;
  const lo = mode === 'irr' ? q(0.02) : 0, hi = mode === 'irr' ? q(0.98) : Math.max(10, Math.ceil(q(0.98) / 5) * 5);
  const cache = new Map();
  const rgb = (c) => {
    let r = cache.get(c); if (r) return r;
    const x = Math.min(1, Math.max(0, ((mode === 'irr' ? c.irr : c.shade * 100) - lo) / ((hi - lo) || 1)));
    r = ramp(mode === 'irr' ? x : 1 - x).match(/\d+/g).map(Number); cache.set(c, r); return r;
  };
  return { cells: M.cells, rgb, lo, hi };
}

async function runYear(ctx) {
  yr.busy = { p: 0 };
  ctx.renderPanel();
  try {
    const M = await yearShadingMap(ctx, (p, s) => {
      if (!yr.busy) return; yr.busy.p = p; yr.busy.stage = s;
      const pe = ctx.side.querySelector('.yrprog'); if (pe) { pe.querySelector('i').style.width = p + '%'; pe.nextSibling.textContent = `${Math.round(p)}% · ${t('stage_' + s)}`; }
    });
    if (!yr.busy) return;
    yr.maps.set(ctx.pid, M);
    if (M.meta.horWarn) toast(t('si_horizon_failed'), 'err');
    applyHeat(ctx);
  } catch (e) {
    if (String(e.message).startsWith('weather_failed')) toast(t('si_weather_failed'), 'err', 9000); else if (yr.busy) errToast(e);
  }
  yr.busy = null;
  ctx.renderPanel();
}

function yearStudy(ctx) {
  const box = el('div.col');
  const M = yr.maps.get(ctx.pid);
  box.append(el('div.dim', { style: { fontSize: '11px' } }, t('yr_hint')));
  if (!ctx.store.surfaces(ctx.conv).length) { box.append(el('div.card.warn', { style: { fontSize: '12px' } }, t('yr_none'))); return box; }
  if (yr.busy) {
    box.append(el('div.card.col', {}, el('b', {}, t('yr_running')), el('div.pbar.yrprog', { style: { width: '100%' } }, el('i', { style: { width: yr.busy.p + '%' } })), el('span.dim', {}, `${Math.round(yr.busy.p)}%`),
      el('button.btn.small', { onclick: () => { cancelSimulation(ctx); yr.busy = null; ctx.renderPanel(); } }, t('si_cancel'))));
    return box;
  }
  if (!M) { box.append(el('button.btn', { onclick: () => runYear(ctx) }, '☀ ' + t('yr_calc'))); return box; }
  if (M.sig !== mapSignature(ctx)) box.append(el('div.card.warn', { style: { fontSize: '12px' } }, '⚠ ' + t('yr_outdated')));
  const hs = { m: yr.show };
  box.append(field(t('yr_show'), hs, 'm', { options: [['shade', 'yr_shade'], ['irr', 'yr_irr']].map(([v, l]) => ({ value: v, label: t(l) })), onchange: v => { yr.show = v; applyHeat(ctx); } }));
  const tb = el('table.t', {}, el('tr', {}, el('th', {}, t('yr_surface')), el('th', {}, 'm²'), el('th', {}, 'kWh/m²'), el('th', {}, t('si_shading'))));
  for (const S of M.surfaces.slice().sort((a, b) => b.irr - a.irr)) {
    tb.append(el('tr', { style: { cursor: S.id.startsWith('b:') ? '' : 'pointer' }, onclick: () => { if (!S.id.startsWith('b:')) ctx.select({ kind: 'surface', id: S.id }); } },
      el('td', {}, S.name || '–'), el('td.mono', {}, fmt(S.area, 0)), el('td.mono', {}, fmt(S.irr, 0)), el('td.mono', {}, fmt(S.shade_pct, 1) + ' %')));
  }
  box.append(tb, el('div.row', {}, el('span.dim', { style: { fontSize: '11px' } }, `${M.weather.label} · ` + t('yr_info', '', { n: fmt(M.cells.length, 0), d: fmt(M.spacing, 2), s: fmt(M.meta.seconds, 0) })), el('span.grow'),
    el('button.btn.small', { onclick: () => runYear(ctx) }, t('yr_recalc'))));
  return box;
}

function chart(monthly) {
  const c = el('canvas.chart'); const W = 290, H = 150, d = devicePixelRatio || 1;
  c.width = W * d; c.height = H * d; c.style.width = W + 'px'; c.style.height = H + 'px';
  const g = c.getContext('2d'); g.scale(d, d);
  const max = Math.max(...monthly, 1), names = t('months_short').split(','), bw = (W - 30) / 12;
  g.fillStyle = '#8a9aab'; g.font = '9px sans-serif'; g.textAlign = 'center';
  monthly.forEach((v, i) => {
    const h = (H - 34) * v / max, x = 26 + i * bw;
    g.fillStyle = '#e0a33a'; g.fillRect(x + 2, H - 18 - h, bw - 4, h);
    g.fillStyle = '#8a9aab'; g.fillText(names[i], x + bw / 2, H - 6);
  });
  g.textAlign = 'right'; g.fillText(fmt(max / 1000, max > 10000 ? 0 : 1) + ' MWh', 60, 10);
  return c;
}

async function run(ctx) {
  if (!ctx.allModules().length) { toast(t('si_need_modules'), 'err'); return; }
  running = { p: 0, stage: '' };
  ctx.renderPanel();
  try {
    const res = await simulate(ctx, (p, s) => { if (!running) return; running.p = p; running.stage = s; const pe = ctx.side.querySelector('.simprog'); if (pe) { pe.querySelector('i').style.width = p + '%'; pe.nextSibling.textContent = `${Math.round(p)}% · ${t('stage_' + s)}`; } });
    if (!running) return;
    ctx.results = res;
    await put(`/api/projects/${ctx.pid}/results`, res);
    if (res.meta.horWarn) toast(t('si_horizon_failed'), 'err');
    if (heatMode === 'off') heatMode = 'irr';
    applyHeat(ctx);
  } catch (e) {
    if (String(e.message).startsWith('weather_failed')) toast(t('si_weather_failed'), 'err', 9000); else if (running) errToast(e);
  }
  running = null;
  ctx.renderPanel();
}

function sunStudy(ctx) {
  const fr = ctx.project.frame || {};
  const box = el('div.col');
  const info = el('div.dim', { style: { fontSize: '11px' } });
  const apply = async () => {
    const year = 2025, t0 = Date.UTC(year, 0, 1) / 1000 + (sun.doy - 1) * 86400 + (sun.hour - (fr.lon || 0) / 15) * 3600;
    const sp = sunPos(t0, fr.lat || 50, fr.lon || 10);
    info.textContent = sp.el > 0 ? t('si_sun_now', '', { az: fmt(sp.az, 0), el: fmt(sp.el, 0) }) : t('si_below');
    await ctx.setMode('3d');
    ctx.v3.v.setSun(sp.az - ctx.conv, Math.max(-5, sp.el), ctx.v3.v.sun.shadow.camera.right / 0.6);
  };
  const d = new Date(Date.UTC(2025, 0, sun.doy));
  const dateIn = el('input', { type: 'date', value: d.toISOString().slice(0, 10), onchange: e => { const q = new Date(e.target.value + 'T00:00:00Z'); sun.doy = Math.round((q - Date.UTC(q.getUTCFullYear(), 0, 1)) / 864e5) + 1; apply(); } });
  const lbl = el('span.mono', {}, fmtH(sun.hour));
  const timeIn = el('input', { type: 'range', min: 4, max: 21, step: 0.25, value: sun.hour, style: { width: '100%' }, oninput: e => { sun.hour = +e.target.value; lbl.textContent = fmtH(sun.hour); apply(); } });
  box.append(el('label.field', {}, el('span', {}, t('si_date')), dateIn), el('div.row', {}, el('span.dim', {}, t('si_time')), el('span.grow'), lbl), timeIn, info,
    el('div.row', {}, ...[[80, '21.3.'], [172, '21.6.'], [355, '21.12.']].map(([doy, l]) => el('button.btn.small', { onclick: () => { sun.doy = doy; dateIn.value = new Date(Date.UTC(2025, 0, doy)).toISOString().slice(0, 10); apply(); } }, l))));
  return box;
}
const fmtH = (h) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;

export function render(ctx, side) {
  const { store } = ctx, P = store.plan, so = P.sim;
  const setSim = (k) => (v) => store.commit(Q => { Q.sim[k] = v; }, 'sim ' + k);
  side.append(el('h2', {}, t('si_title')));
  // results first when they exist
  const R = ctx.results;
  if (running) {
    side.append(el('div.card.col', {}, el('b', {}, t('si_running')), el('div.pbar.simprog', { style: { width: '100%' } }, el('i', { style: { width: running.p + '%' } })), el('span.dim', {}, `${Math.round(running.p)}%`),
      el('button.btn.small', { onclick: () => { cancelSimulation(ctx); running = null; ctx.renderPanel(); } }, t('si_cancel'))));
  } else {
    side.append(el('button.btn.primary', { onclick: () => run(ctx) }, '☀ ' + t('si_run')));
  }
  if (R) {
    if (R.sig !== planSignature(ctx)) side.append(el('div.card.warn', { style: { fontSize: '12px' } }, '⚠ ' + t('si_outdated')));
    const s = R.summary;
    side.append(el('h3', {}, t('si_results')), el('div.kpi', {},
      el('div', {}, el('b', {}, fmt(s.annual_kwh / 1000, s.annual_kwh > 1e5 ? 0 : 1) + ' MWh'), el('span', {}, t('si_annual'))),
      el('div', {}, el('b', {}, fmt(s.specific, 0)), el('span', {}, t('si_specific') + ' kWh/kWp')),
      el('div', {}, el('b', {}, fmt(s.pr * 100, 1) + ' %'), el('span', {}, t('si_pr'))),
      el('div', {}, el('b', {}, fmt(s.shading_pct, 1) + ' %'), el('span', {}, t('si_shading')))),
    el('div.dim', { style: { fontSize: '11px' } }, `${R.weather.label} · ${fmt(R.weather.ghi_kwh, 0)} kWh/m² · ${fmt(s.kwp, 1)} kWp · ` + t('si_took', '', { s: fmt(R.meta.seconds, 0), n: fmt(R.meta.triangles, 0) })));
    const hs = { m: heatMode };
    side.append(field(t('si_heat'), hs, 'm', { options: [['off', 'heat_off'], ['irr', 'heat_irr'], ['shade', 'heat_shade']].map(([v, l]) => ({ value: v, label: t(l) })), onchange: v => { heatMode = v; applyHeat(ctx); } }));
    side.append(el('h3', {}, t('si_monthly')), chart(R.monthly));
    const tb = el('table.t', {}, el('tr', {}, el('th', {}, ''), el('th', {}, 'kWh'), el('th', {}, '%')));
    for (const l of R.losses) tb.append(el('tr', {}, el('td', { style: { fontWeight: ['nominal', 'ac'].includes(l.key) ? 600 : 400 } }, t('loss_' + l.key)), el('td.mono', {}, (['nominal', 'ac'].includes(l.key) ? '' : '−') + fmt(l.kwh, 0)), el('td.mono', {}, fmt(l.pct, 1))));
    side.append(el('h3', {}, t('si_losses_t')), tb);
    const ft = el('table.t', {}, el('tr', {}, el('th', {}, ''), el('th', {}, 'kWp'), el('th', {}, 'kWh/kWp'), el('th', {}, t('si_shading'))));
    for (const f of R.formations) ft.append(el('tr', { style: { cursor: 'pointer' }, onclick: () => ctx.select({ kind: 'formation', id: f.id }) }, el('td', {}, f.name), el('td.mono', {}, fmt(f.kwp, 1)), el('td.mono', {}, fmt(f.specific, 0)), el('td.mono', {}, fmt(f.shading_pct, 1) + ' %')));
    side.append(el('h3', {}, t('si_per_f')), ft);
  }
  // settings
  side.append(el('h3', {}, t('si_weather')),
    field(t('si_weather'), so, 'source', { options: ['pvgis_tmy', 'openmeteo', 'synthetic'].map(v => ({ value: v, label: t('src_' + v) })), onchange: setSim('source') }),
    so.source === 'openmeteo' ? field(t('si_year'), so, 'year', { step: 1, onchange: setSim('year') }) : null,
    field(t('si_far'), so, 'farHorizon', { check: true, onchange: setSim('farHorizon') }),
    field(t('si_res'), so, 'resolution', { options: ['fast', 'normal', 'high'].map(v => ({ value: v, label: t('res_' + v) })), onchange: setSim('resolution') }));
  // inverters
  const kwp = ctx.stats().kwp, pac = P.inverters.reduce((s, i) => s + (store.inverterTypes().find(x => x.id === i.type)?.pac || 0) * (i.count || 1), 0) / 1000;
  const inv = el('div.col');
  P.inverters.forEach((iv, k) => inv.append(el('div.row', {},
    el('select', { style: { flex: 1 }, onchange: e => store.commit(Q => { Q.inverters[k].type = e.target.value; }, 'inverter') }, ...store.inverterTypes().map(x => el('option', { value: x.id, selected: x.id === iv.type }, `${x.maker} ${x.name}`))),
    el('input', { type: 'number', min: 1, step: 1, value: iv.count || 1, style: { width: '50px' }, title: t('si_count'), onchange: e => store.commit(Q => { Q.inverters[k].count = Math.max(1, +e.target.value | 0); }, 'inverter') }),
    el('button.icon', { onclick: () => store.commit(Q => { Q.inverters.splice(k, 1); }, 'inverter') }, '✕'))));
  side.append(el('h3', {}, t('si_inverters')), inv,
    el('div.row', {}, el('button.btn.small', { onclick: () => store.commit(Q => { Q.inverters.push({ type: suggestInverter(store, kwp), count: 1 }); }, 'inverter') }, '＋ ' + t('si_add_inv')),
      el('span.grow'), el('span.dim', {}, pac ? `${t('si_dcac')} ${fmt(kwp / pac, 2)}` : '')),
    P.inverters.length ? null : el('div.dim', { style: { fontSize: '11px' } }, t('si_no_inv')));
  side.append(el('h3', {}, t('si_losses')),
    field(t('si_albedo'), so, 'albedo', { step: 0.05, onchange: setSim('albedo') }),
    field(t('si_soiling'), so, 'soiling', { unit: '%', step: 0.5, onchange: setSim('soiling') }),
    field(t('si_lid'), so, 'lid', { unit: '%', step: 0.5, onchange: setSim('lid') }),
    field(t('si_mismatch'), so, 'mismatch', { unit: '%', step: 0.5, onchange: setSim('mismatch') }),
    field(t('si_dcw'), so, 'dcWiring', { unit: '%', step: 0.5, onchange: setSim('dcWiring') }),
    field(t('si_acw'), so, 'acWiring', { unit: '%', step: 0.5, onchange: setSim('acWiring') }),
    field(t('si_avail'), so, 'availability', { unit: '%', step: 0.5, onchange: setSim('availability') }));
  const sm = { m: sun.mode };
  side.append(el('h3', {}, t('si_sun')),
    field(t('sun_mode'), sm, 'm', { options: [['moment', 'sun_moment'], ['year', 'sun_year']].map(([v, l]) => ({ value: v, label: t(l) })), onchange: v => {
      sun.mode = v; applyHeat(ctx); ctx.renderPanel();
      if (v === 'year' && !yr.maps.get(ctx.pid) && !yr.busy && ctx.store.surfaces(ctx.conv).length) runYear(ctx);
    } }),
    sun.mode === 'year' ? yearStudy(ctx) : sunStudy(ctx));
  side.append(el('div.sp'), el('button.btn.primary', { onclick: () => ctx.app.go(ctx.pid, 'out') }, t('si_next') + ' →'));
}
function suggestInverter(store, kwp) {
  const list = store.inverterTypes().slice().sort((a, b) => a.pac - b.pac);
  return (list.find(x => x.pac / 1000 >= kwp / 1.25) || list[list.length - 1]).id;
}
export function onKey() {}
