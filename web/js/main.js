// HORUS app shell: routing between the project manager and the workflow steps.
import { t, setLang, lang, applyDom, addStrings, onLang } from './i18n.js';
import { el, $, toast, errToast } from './ui.js';
import { get, onJob } from './api.js';
import { app } from './app.js';

addStrings({ status_ready: ['Ready', 'Bereit'] });

const STEPS = [
  { id: 'site', key: 'step_site', load: () => import('./site.js') },
  { id: 'model', key: 'step_model', load: () => import('./model.js') },
  { id: 'surfaces', key: 'step_surfaces', load: () => import('./planner.js') },
  { id: 'plan', key: 'step_plan', load: () => import('./planner.js') },
  { id: 'sim', key: 'step_sim', load: () => import('./planner.js') },
  { id: 'out', key: 'step_out', load: () => import('./planner.js') },
];
app.STEPS = STEPS;
window.HORUS = app;   // for debugging in the browser console
let current = null;   // { step, view }
let routing = Promise.resolve();

function stepsBar() {
  const nav = $('#steps');
  nav.innerHTML = '';
  if (!app.project) return;
  const p = app.project;
  const hasModel = !!(p.rasters && (p.rasters.ortho || p.rasters.basemap)) || ['modelled', 'planned'].includes(p.status);
  STEPS.forEach((s, i) => {
    const enabled = i === 0 || (i === 1 ? true : hasModel);
    const b = el('button', { disabled: !enabled, onclick: () => go(p.id, s.id), title: enabled ? '' : t('need_model', 'Needs a model or a satellite background first') },
      el('span.n', {}, String(i + 1)), t(s.key));
    if (current && current.step === s.id) b.classList.add('on');
    nav.append(b);
  });
}
addStrings({ need_model: ['Needs a 3D model or a satellite background first (step 1)', 'Benötigt zuerst ein 3D-Modell oder ein Satellitenbild (Schritt 1)'] });

export function go(pid, step) { location.hash = pid ? `#/p/${pid}/${step || 'site'}` : '#/'; }
app.go = go;

async function route() {
  const m = location.hash.match(/^#\/p\/([\w-]+)\/?(\w+)?(?:\/(\w+))?/);
  if (current && current.view && current.view.unmount) { try { await current.view.unmount(); } catch (e) { console.error(e); } }
  current = null;
  const main = $('#main');
  main.innerHTML = '';
  if (!m) {
    app.project = null;
    $('#pname').textContent = '';
    stepsBar();
    const home = await import('./home.js');
    current = { step: 'home', view: await home.mount(main, app) };
    updateUndo();
    return;
  }
  const [, pid, stepId = 'site', section] = m;
  try {
    if (!app.project || app.project.id !== pid) {
      app.project = await get('/api/projects/' + pid);
      app.plan = null;
    }
  } catch (e) { errToast(e); go(null); return; }
  $('#pname').textContent = app.project.name;
  const step = STEPS.find(s => s.id === stepId) || STEPS[0];
  current = { step: step.id };
  stepsBar();
  try {
    const mod = await step.load();
    current.view = await mod.mount(main, app, step.id, step.id === 'model' ? section : undefined);
  } catch (e) { errToast(e); }
  updateUndo();
}
window.addEventListener('hashchange', () => { routing = routing.then(route); });

export function updateUndo() {
  const v = current && current.view;
  $('#btnUndo').disabled = !(v && v.canUndo && v.canUndo());
  $('#btnRedo').disabled = !(v && v.canRedo && v.canRedo());
}
app.updateUndo = updateUndo;
app.refreshSteps = stepsBar;
app.reloadProject = async () => { app.project = await get('/api/projects/' + app.project.id); $('#pname').textContent = app.project.name; stepsBar(); return app.project; };

$('#btnUndo').onclick = () => current?.view?.undo?.();
$('#btnRedo').onclick = () => current?.view?.redo?.();
$('#logo').onclick = () => go(null);
$('#langSel').value = lang();
$('#langSel').onchange = (e) => setLang(e.target.value);
onLang(() => { stepsBar(); if (current?.view?.relang) current.view.relang(); else routing = routing.then(route); });
$('#btnSettings').onclick = async () => (await import('./settings.js')).openSettings(app);
$('#btnHelp').onclick = async () => (await import('./tour.js')).startTour(current ? current.step : 'home');

document.addEventListener('keydown', (ev) => {
  const tag = (ev.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  const v = current && current.view;
  const mod = ev.ctrlKey || ev.metaKey;
  if (mod && ev.key.toLowerCase() === 'z' && !ev.shiftKey) { ev.preventDefault(); v?.undo?.(); return; }
  if (mod && (ev.key.toLowerCase() === 'y' || (ev.key.toLowerCase() === 'z' && ev.shiftKey))) { ev.preventDefault(); v?.redo?.(); return; }
  if (ev.key === 'F1') { ev.preventDefault(); $('#btnHelp').click(); return; }
  if (mod && ev.key.toLowerCase() === 's') { ev.preventDefault(); v?.save?.(); return; }
  if (!mod && !ev.altKey && /^[1-6]$/.test(ev.key) && app.project && !(v && v.toolActive && v.toolActive())) {
    const s = STEPS[+ev.key - 1]; const b = $('#steps').children[+ev.key - 1];
    if (s && b && !b.disabled) { go(app.project.id, s.id); return; }
  }
  v?.onKey?.(ev);
});

// status bar: running jobs
const running = new Map();
onJob(j => {
  if (j.state === 'running' || j.state === 'queued') running.set(j.id, j); else running.delete(j.id);
  const box = $('#stJobs'); box.innerHTML = '';
  for (const r of running.values()) box.append(el('span.job', {}, t('job.' + r.kind, r.kind), el('span.pbar', {}, el('i', { style: { width: r.progress + '%' } })), Math.round(r.progress) + '%'));
});
app.status = (msg) => { $('#stMsg').textContent = msg || ''; };

(async () => {
  setLang(lang());
  applyDom();
  try { const s = await get('/api/system'); app.system = s; $('#stVer').textContent = 'HORUS ' + s.version; } catch (e) { toast('Server not reachable', 'err'); }
  try { app.settings = await get('/api/settings'); } catch (e) { app.settings = {}; }
  routing = routing.then(route);
  await routing;
  if (!localStorage.getItem('horus.toured')) {
    localStorage.setItem('horus.toured', '1');
    (await import('./tour.js')).startTour('home');
  }
})();
