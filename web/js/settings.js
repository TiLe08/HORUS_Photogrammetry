// Settings dialog: language, company data for reports, photogrammetry engine, weather, system check, updates.
import { t, addStrings, setLang, lang } from './i18n.js';
import { el, modal, toast, errToast, field } from './ui.js';
import { get, put, post, api } from './api.js';

addStrings({
  st_test: ['Test engine', 'Rechenkern testen'], st_testing: ['Testing… (up to a minute)', 'Teste… (bis zu einer Minute)'],
  st_test_ok: ['OpenDroneMap starts correctly.', 'OpenDroneMap startet korrekt.'], st_test_fail: ['The engine does not start:', 'Der Rechenkern startet nicht:'],
  st_install: ['Install / repair OpenDroneMap', 'OpenDroneMap installieren / reparieren'],
  st_install_started: ['The installer runs in its own window (download about 2 GB, no clicks needed). Test the engine when it says "ready".', 'Der Installer läuft in einem eigenen Fenster (Download ca. 2 GB, keine Klicks nötig). Danach den Rechenkern testen.'],
  st_install_manual: ['On this system install OpenDroneMap with Docker: docker pull opendronemap/odm', 'Auf diesem System OpenDroneMap über Docker installieren: docker pull opendronemap/odm'],
  st_wsl: ['Docker may use {m} of memory (Windows default: half). Big flights then get killed instead of swapping.', 'Docker darf {m} Arbeitsspeicher nutzen (Windows-Standard: die Hälfte). Große Flüge werden dann abgebrochen statt auszulagern.'],
  st_wsl_fix: ['Give Docker 80 % of the memory plus swap', 'Docker 80 % des Speichers plus Auslagerung geben'],
  st_wsl_done: ['Saved. Restart Docker Desktop (or run "wsl --shutdown") to apply.', 'Gespeichert. Docker Desktop neu starten (oder "wsl --shutdown"), damit es wirkt.'],
  st_general: ['General', 'Allgemein'], st_engine: ['Photogrammetry', 'Photogrammetrie'], st_weather: ['Weather data', 'Wetterdaten'],
  st_system: ['System', 'System'], st_company: ['Company (for reports)', 'Firma (für Berichte)'], st_author: ['Author', 'Bearbeiter'],
  st_logo: ['Logo', 'Logo'], st_logo_upload: ['Upload logo…', 'Logo hochladen…'],
  st_mode: ['Engine', 'Rechenweg'], mode_auto: ['Automatic', 'Automatisch'], mode_native: ['OpenDroneMap installed on this PC', 'OpenDroneMap auf diesem PC'],
  mode_docker: ['Docker', 'Docker'], mode_nodeodm: ['Processing node (NodeODM, network)', 'Rechenknoten (NodeODM, Netzwerk)'],
  st_native: ['OpenDroneMap folder', 'OpenDroneMap-Ordner'], st_image: ['Docker image', 'Docker-Image'], st_gpu: ['Use NVIDIA GPU if available', 'NVIDIA-GPU nutzen, falls vorhanden'],
  st_conc: ['Max. CPU threads (0 = all)', 'Max. CPU-Threads (0 = alle)'], st_node: ['Node URL', 'Knoten-URL'],
  st_om_key: ['Open-Meteo API key (optional, commercial use)', 'Open-Meteo-API-Schlüssel (optional, gewerbliche Nutzung)'],
  st_weather_note: ['PVGIS (EU JRC) is free and recommended for yield forecasts. Open-Meteo provides real historical years; commercial use needs a key.', 'PVGIS (EU JRC) ist kostenlos und für Ertragsprognosen empfohlen. Open-Meteo liefert reale historische Jahre; gewerbliche Nutzung braucht einen Schlüssel.'],
  st_cpus: ['CPU threads', 'CPU-Threads'], st_ram: ['Memory', 'Arbeitsspeicher'], st_gpu_found: ['NVIDIA GPU', 'NVIDIA-GPU'], st_odm: ['OpenDroneMap', 'OpenDroneMap'],
  st_docker: ['Docker', 'Docker'], st_disk: ['Free disk space', 'Freier Speicherplatz'], st_engine_used: ['Engine in use', 'Verwendeter Rechenweg'],
  st_none: ['not found', 'nicht gefunden'], st_ok: ['ready', 'bereit'],
  st_no_engine: ['No photogrammetry engine found. Run HORUS.bat once with internet: it installs OpenDroneMap. Planning on satellite images works without it.', 'Keine Photogrammetrie gefunden. HORUS.bat einmal mit Internet ausführen: es installiert OpenDroneMap. Planen auf Satellitenbildern geht auch ohne.'],
  st_updates: ['Updates', 'Updates'], st_check: ['Check for updates', 'Nach Updates suchen'], st_uptodate: ['HORUS is up to date ({v}).', 'HORUS ist aktuell ({v}).'],
  st_behind: ['{n} update(s) available. Close HORUS and run Update.bat (your projects are not touched).', '{n} Update(s) verfügbar. HORUS schließen und Update.bat ausführen (Projekte bleiben unberührt).'],
  st_offline: ['GitHub could not be reached.', 'GitHub ist nicht erreichbar.'], st_nogit: ['This copy was not installed with git; download the new version from GitHub.', 'Diese Kopie wurde nicht mit git installiert; neue Version von GitHub laden.'],
  st_workspace: ['Projects are stored in', 'Projekte liegen in'], st_saved: ['Settings saved', 'Einstellungen gespeichert'],
  st_tour_reset: ['Show the welcome tour again', 'Einführung erneut zeigen'],
});

export async function openSettings(app) {
  let s, sys;
  try { [s, sys] = await Promise.all([get('/api/settings'), get('/api/system')]); } catch (e) { errToast(e); return; }
  const tabs = ['general', 'engine', 'weather', 'system'];
  let tab = 'general';
  const body = el('div.col', { style: { minWidth: '520px' } });
  const head = el('div.tabs');
  const draw = () => {
    head.innerHTML = '';
    for (const k of tabs) head.append(el('button', { class: tab === k ? 'on' : '', onclick: () => { tab = k; draw(); } }, t('st_' + k)));
    body.innerHTML = '';
    body.append(head);
    if (tab === 'general') {
      const L = { lang: lang() };
      const logo = el('img', { src: '/api/settings/logo?' + Date.now(), style: { maxHeight: '40px', maxWidth: '200px', background: '#fff', padding: '3px', borderRadius: '4px' }, onerror: (e) => { e.target.hidden = true; } });
      const fileIn = el('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
        const fd = new FormData(); fd.append('file', fileIn.files[0]);
        try { s = await api('/api/settings/logo', { method: 'POST', body: fd }); logo.hidden = false; logo.src = '/api/settings/logo?' + Date.now(); } catch (e) { errToast(e); }
      } });
      body.append(
        field(t('language'), L, 'lang', { options: [{ value: 'de', label: 'Deutsch' }, { value: 'en', label: 'English' }], onchange: v => { setLang(v); document.querySelector('#langSel').value = v; } }),
        el('h3', {}, t('st_company')),
        field(t('name'), s.company, 'name', { text: true }), field(t('address'), s.company, 'address', { text: true }), field(t('st_author'), s.report, 'author', { text: true }),
        el('div.row', {}, el('span.dim.grow', {}, t('st_logo')), logo, el('button.btn.small', { onclick: () => fileIn.click() }, t('st_logo_upload')), fileIn),
        el('div.dim', { style: { fontSize: '11px', marginTop: '8px' } }, `${t('st_workspace')}: ${sys.workspace || ''}`),
        el('button.btn.small', { onclick: () => { localStorage.removeItem('horus.toured'); toast('✓'); } }, t('st_tour_reset')));
    } else if (tab === 'engine') {
      body.append(
        field(t('st_mode'), s.odm, 'mode', { options: ['auto', 'native', 'docker', 'nodeodm'].map(v => ({ value: v, label: t('mode_' + v) })), onchange: draw }),
        ['auto', 'native'].includes(s.odm.mode) ? field(t('st_native'), s.odm, 'native_path', { text: true }) : null,
        ['auto', 'docker'].includes(s.odm.mode) ? field(t('st_image'), s.odm, 'docker_image', { text: true }) : null,
        s.odm.mode === 'nodeodm' ? field(t('st_node'), s.odm, 'node_url', { text: true }) : null,
        field(t('st_gpu'), s.odm, 'use_gpu', { check: true }),
        field(t('st_conc'), s.odm, 'max_concurrency', { step: 1, min: 0 }));
      const res = el('div.col', { style: { fontSize: '12px' } });
      body.append(el('div.row.wrap', {},
        el('button.btn.small', { onclick: async () => {
          await put('/api/settings', { odm: s.odm });
          res.innerHTML = ''; res.append(el('div.dim', {}, t('st_testing')));
          try {
            const r = await get('/api/engine/test');
            res.innerHTML = '';
            res.append(r.ok ? el('div.ok', {}, '✔ ', t('st_test_ok'), r.version ? ` (ODM ${r.version}, ${r.mode})` : ` (${r.mode})`)
              : el('div.crit', {}, t('st_test_fail'), ' ', el('pre', { style: { whiteSpace: 'pre-wrap', maxHeight: '160px', overflow: 'auto' } }, r.detail || '')));
            if (r.wsl) res.append(el('div.warn', {}, t('st_wsl').replace('{m}', r.wsl.memory || '50 %'), ' ',
              el('button.btn.small', { onclick: async () => { try { await post('/api/engine/wsl-memory'); toast(t('st_wsl_done'), 'ok', 9000); } catch (e) { errToast(e); } } }, t('st_wsl_fix'))));
          } catch (e) { res.innerHTML = ''; errToast(e); }
        } }, '✔ ', t('st_test')),
        el('button.btn.small', { onclick: async () => {
          try {
            const r = await post('/api/engine/install', { force: true });
            res.innerHTML = ''; res.append(el('div', {}, r.started ? t('st_install_started') : t('st_install_manual')));
          } catch (e) { errToast(e); }
        } }, '⬇ ', t('st_install'))), res);
    } else if (tab === 'weather') {
      body.append(el('p.dim', { style: { fontSize: '12px' } }, t('st_weather_note')), field(t('st_om_key'), s, 'open_meteo_key', { text: true }));
    } else {
      const ok = (v) => (v ? el('span.ok', {}, typeof v === 'string' ? v : t('st_ok')) : el('span.warn', {}, t('st_none')));
      const upd = el('div.dim');
      body.append(el('table.t', {},
        el('tr', {}, el('td', {}, 'HORUS'), el('td', {}, sys.version)),
        el('tr', {}, el('td', {}, t('st_cpus')), el('td', {}, String(sys.cpus))),
        el('tr', {}, el('td', {}, t('st_ram')), el('td', {}, (sys.ram_gb ?? '?') + ' GB')),
        el('tr', {}, el('td', {}, t('st_gpu_found')), el('td', {}, sys.gpu?.length ? el('span.ok', {}, sys.gpu.join(', ')) : el('span.dim', {}, t('st_none') + ' (CPU)'))),
        el('tr', {}, el('td', {}, t('st_odm')), el('td', {}, ok(sys.odm_native))),
        el('tr', {}, el('td', {}, t('st_docker')), el('td', {}, ok(sys.docker))),
        el('tr', {}, el('td', {}, t('st_engine_used')), el('td', {}, sys.engine ? t('mode_' + sys.engine) : el('span.warn', {}, t('st_none')))),
        el('tr', {}, el('td', {}, t('st_disk')), el('td', {}, (sys.disk_free_gb ?? '?') + ' GB'))),
        sys.engine ? null : el('div.warn', { style: { fontSize: '12px' } }, t('st_no_engine')),
        el('h3', {}, t('st_updates')),
        el('div.row', {}, el('button.btn.small', { onclick: async () => {
          upd.textContent = '…';
          try {
            const r = await get('/api/update/check');
            upd.textContent = !r.git ? t('st_nogit') : !r.online ? t('st_offline') : r.behind ? t('st_behind', '', { n: r.behind }) + '\n' + (r.changes || []).join('\n') : t('st_uptodate', '', { v: r.version });
          } catch (e) { upd.textContent = e.message; }
        } }, t('st_check'))), upd);
      upd.style.whiteSpace = 'pre-wrap'; upd.style.fontSize = '12px';
    }
  };
  draw();
  const r = await modal(t('settings'), body, [{ label: t('cancel'), value: false }, { label: t('save'), primary: true, value: true }], { width: '600px' });
  if (!r) return;
  try {
    app.settings = await put('/api/settings', { company: s.company, report: s.report, odm: s.odm, open_meteo_key: s.open_meteo_key, language: lang() });
    toast(t('st_saved'), 'ok', 2000);
  } catch (e) { errToast(e); }
}
