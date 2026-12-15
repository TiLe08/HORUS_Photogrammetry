// Project manager: create, open, rename, duplicate, delete (to trash), restore, archive import/export.
import { t, addStrings } from './i18n.js';
import { el, $, modal, prompt, confirmDlg, ctxMenu, toast, errToast, download } from './ui.js';
import { get, post, patch, del, api } from './api.js';

addStrings({
  home_title: ['Projects', 'Projekte'], home_sub: ['Drone photogrammetry and PV planning', 'Drohnen-Photogrammetrie und PV-Planung'],
  open: ['Open', 'Öffnen'], dup_with_model: ['Duplicate with model', 'Mit Modell duplizieren'],
  dup_plan_only: ['Duplicate without model (images and plan only)', 'Ohne Modell duplizieren (nur Bilder und Planung)'],
  export_archive: ['Export project archive (.zip)', 'Projektarchiv exportieren (.zip)'],
  export_archive_img: ['Export archive with images', 'Archiv mit Bildern exportieren'],
  import_archive: ['Import archive', 'Archiv importieren'], trash: ['Trash', 'Papierkorb'],
  restore: ['Restore', 'Wiederherstellen'], empty_trash: ['Empty trash', 'Papierkorb leeren'],
  del_confirm: ['Move "{name}" to the trash? It can be restored from there.', '"{name}" in den Papierkorb verschieben? Von dort lässt es sich wiederherstellen.'],
  purge_confirm: ['Permanently delete all projects in the trash?', 'Alle Projekte im Papierkorb endgültig löschen?'],
  archive: ['Archive', 'Archivieren'], unarchive: ['Unarchive', 'Aus Archiv holen'], show_archived: ['Show archived', 'Archivierte zeigen'],
  sort_mod: ['Last modified', 'Zuletzt geändert'], sort_name: ['Name', 'Name'],
  'status.new': ['New', 'Neu'], 'status.images': ['Images imported', 'Bilder importiert'], 'status.processing': ['Processing…', 'Wird berechnet…'],
  'status.modelled': ['Model ready', 'Modell fertig'], 'status.planned': ['Planned', 'Geplant'],
  no_projects: ['No projects yet. Create your first one.', 'Noch keine Projekte. Lege das erste an.'],
  project_name: ['Project name', 'Projektname'], create: ['Create', 'Anlegen'], trash_empty: ['The trash is empty.', 'Der Papierkorb ist leer.'],
});

export async function mount(root, app) {
  let list = [], q = '', sort = localStorage.getItem('horus.sort') || 'mod', showArch = false;
  const grid = el('div.grid');
  const search = el('input', { placeholder: t('search') + '…', style: { width: '240px' }, oninput: (e) => { q = e.target.value.toLowerCase(); render(); } });
  const sortSel = el('select', { onchange: (e) => { sort = e.target.value; localStorage.setItem('horus.sort', sort); render(); } },
    el('option', { value: 'mod', selected: sort === 'mod' }, t('sort_mod')), el('option', { value: 'name', selected: sort === 'name' }, t('sort_name')));
  const archChk = el('label.row', {}, el('input', { type: 'checkbox', onchange: (e) => { showArch = e.target.checked; render(); } }), t('show_archived'));
  const fileIn = el('input', { type: 'file', accept: '.zip', hidden: true, onchange: importArchive });
  const box = el('div', { id: 'home' },
    el('div.head', {}, el('div', {}, el('h2', { style: { fontSize: '20px' } }, t('home_title')), el('div.dim', {}, t('home_sub'))),
      el('span.grow'), search, sortSel, archChk,
      el('button.btn', { onclick: () => fileIn.click() }, '⤓ ', t('import_archive')),
      el('button.btn', { onclick: showTrash }, '🗑 ', t('trash')),
      el('button.btn.primary', { id: 'btnNew', onclick: newProject }, '+ ', t('new_project')), fileIn),
    grid);
  root.append(box);

  async function load() { list = await get('/api/projects'); render(); }
  function render() {
    grid.innerHTML = '';
    grid.append(el('div.pcard.new', { onclick: newProject }, '+ ' + t('new_project')));
    let items = list.filter(p => (showArch || !p.archived) && (!q || [p.name, p.customer, p.address].join(' ').toLowerCase().includes(q)));
    items.sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) : (b.modified || '').localeCompare(a.modified || ''));
    if (!list.length) grid.append(el('div.empty', {}, t('no_projects')));
    for (const p of items) {
      const pv = el('div.pv', {}, p.has_preview ? '' : '⌖');
      if (p.has_preview) pv.style.backgroundImage = `url(/api/projects/${p.id}/preview.jpg?${encodeURIComponent(p.modified)})`;
      const card = el('div.pcard', { onclick: () => app.go(p.id, p.status === 'planned' || p.status === 'modelled' ? 'plan' : 'site'),
        oncontextmenu: (ev) => { ev.preventDefault(); menu(ev, p); } },
        pv, el('div.pb', {}, el('div.pn', {}, p.name), el('div.pm', {}, [p.customer, p.address].filter(Boolean).join(' · ') || ' '),
          el('div.row', { style: { marginTop: '6px' } }, el('span.tag' + (p.status === 'planned' ? '.ok' : p.status === 'modelled' ? '.acc' : ''), {}, t('status.' + p.status, p.status)),
            p.image_count ? el('span.tag', {}, p.image_count + ' 📷') : null, p.archived ? el('span.tag', {}, t('archive')) : null,
            el('span.grow'), el('span.faint', { style: { fontSize: '11px' } }, (p.modified || '').replace('T', ' ').slice(0, 16)))),
        el('button.icon.menu', { onclick: (ev) => { ev.stopPropagation(); menu(ev, p); } }, '⋯'));
      grid.append(card);
    }
  }
  function menu(ev, p) {
    ctxMenu(ev.clientX, ev.clientY, [
      { label: t('open'), action: () => app.go(p.id, 'site') },
      { label: t('rename'), action: async () => { const n = await prompt(t('rename'), t('project_name'), p.name); if (n) { await patch('/api/projects/' + p.id, { name: n }); load(); } } },
      { label: t('dup_with_model'), action: () => dup(p, true) },
      { label: t('dup_plan_only'), action: () => dup(p, false) },
      { label: p.archived ? t('unarchive') : t('archive'), action: async () => { await patch('/api/projects/' + p.id, { archived: !p.archived }); load(); } },
      '-',
      { label: t('export_archive'), action: () => download(`/api/projects/${p.id}/archive`) },
      { label: t('export_archive_img'), action: () => download(`/api/projects/${p.id}/archive?images=true`) },
      '-',
      { label: t('delete'), danger: true, action: async () => { if (await confirmDlg(t('delete'), t('del_confirm', null, { name: p.name }), t('delete'), true)) { await del('/api/projects/' + p.id); toast(t('done')); load(); } } },
    ]);
  }
  async function dup(p, withModel) {
    const n = await prompt(t('duplicate'), t('project_name'), p.name + ' (2)');
    if (!n) return;
    try { await post(`/api/projects/${p.id}/duplicate`, { name: n, include_model: withModel }); load(); } catch (e) { errToast(e); }
  }
  async function newProject() {
    const f = { name: '', customer: '', address: '' };
    const inputs = ['name', 'customer', 'address'].map(k => {
      const i = el('input', { style: { width: '100%' }, oninput: (e) => f[k] = e.target.value });
      return el('label.col', {}, el('span.dim', {}, t(k === 'name' ? 'project_name' : k)), i);
    });
    const r = await modal(t('new_project'), el('div.col', {}, ...inputs), [{ label: t('cancel') }, { label: t('create'), primary: true, value: true }], { enter: true });
    if (!r) return;
    try { const p = await post('/api/projects', { name: f.name || t('new_project'), customer: f.customer, address: f.address }); app.project = null; app.go(p.id, 'site'); } catch (e) { errToast(e); }
  }
  async function importArchive(ev) {
    const f = ev.target.files[0]; if (!f) return;
    const fd = new FormData(); fd.append('file', f);
    try { toast(t('loading')); await api('/api/projects/import', { method: 'POST', body: fd }); load(); } catch (e) { errToast(e); }
    ev.target.value = '';
  }
  async function showTrash() {
    const items = await get('/api/projects/trash');
    const body = el('div.list', {}, ...(items.length ? items.map(it => el('div.item', {}, el('span.grow', {}, it.name), el('span.faint', {}, (it.modified || '').slice(0, 16)),
      el('button.btn.small', { onclick: async () => { try { await post(`/api/projects/trash/${it.trash_id}/restore`); toast(t('done'), 'ok'); load(); document.querySelector('.modal-bg')?.remove(); } catch (e) { errToast(e); } } }, t('restore'))))
      : [el('div.empty', {}, t('trash_empty'))]));
    modal(t('trash'), body, items.length ? [{ label: t('empty_trash'), danger: true, action: async () => { if (await confirmDlg(t('empty_trash'), t('purge_confirm'), t('delete'), true)) { await del('/api/projects/trash'); } } }, { label: t('close') }] : []);
  }
  await load();
  return {};
}
