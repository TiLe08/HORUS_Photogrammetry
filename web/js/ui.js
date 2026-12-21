// Small DOM toolkit: element builder, dialogs, toasts, context menus, number formatting.
import { t, lang } from './i18n.js';

export function el(tag, attrs = {}, ...kids) {
  const [name, ...cls] = tag.split('.');
  const e = document.createElement(name || 'div');
  if (cls.length) e.className = cls.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k === 'html') e.innerHTML = v;
    else if (k === 'class') e.className += ' ' + v;
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
}
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export function toast(msg, kind = '', ms = 4000) {
  let box = $('#toasts');
  if (!box) { box = el('div', { id: 'toasts' }); document.body.append(box); }
  const n = el('div.toast' + (kind ? '.' + kind : ''), {}, msg);
  box.append(n);
  setTimeout(() => n.remove(), ms);
  return n;
}
export function errToast(e) { console.error(e); toast(t('err.' + (e.message || '').split(':')[0], e.message || String(e)), 'err', 7000); }

export function modal(title, body, buttons = [], opts = {}) {
  return new Promise(resolve => {
    const bg = el('div.modal-bg');
    const close = (v) => { bg.remove(); document.removeEventListener('keydown', key); resolve(v); };
    const foot = el('div.mf', {}, ...buttons.map(b => el('button.btn' + (b.primary ? '.primary' : '') + (b.danger ? '.danger' : ''),
      { onclick: async () => { if (b.action) { const r = await b.action(); if (r === false) return; close(r ?? b.value); } else close(b.value); } }, b.label)));
    const m = el('div.modal', { style: opts.width ? { width: opts.width } : {} },
      el('div.mh', {}, el('h2', {}, title), el('button.icon', { onclick: () => close(undefined), title: t('close') }, '✕')),
      el('div.mb', {}, body), buttons.length ? foot : null);
    bg.append(m);
    bg.addEventListener('mousedown', ev => { if (ev.target === bg && !opts.sticky) close(undefined); });
    const key = (ev) => { if (ev.key === 'Escape') close(undefined); if (ev.key === 'Enter' && opts.enter && ev.target.tagName !== 'TEXTAREA') { const b = buttons.find(x => x.primary); if (b) foot.querySelector('.primary').click(); } };
    document.addEventListener('keydown', key);
    document.body.append(bg);
    const f = m.querySelector('input,select,textarea'); if (f) setTimeout(() => f.focus(), 30);
  });
}
export async function confirmDlg(title, text, okLabel, danger, cancelLabel) {
  return (await modal(title, el('p', {}, text), [{ label: cancelLabel || t('cancel'), value: false }, { label: okLabel || t('ok'), value: true, primary: !danger, danger }], { enter: true })) === true;
}
export async function prompt(title, label, value = '') {
  const inp = el('input', { value, style: { width: '100%' } });
  const r = await modal(title, el('label.col', {}, el('span.dim', {}, label), inp),
    [{ label: t('cancel'), value: null }, { label: t('ok'), primary: true, action: () => inp.value }], { enter: true });
  return r ?? null;
}
export function ctxMenu(x, y, items) {
  document.querySelectorAll('.ctx').forEach(e => e.remove());
  const m = el('div.ctx', { style: { left: x + 'px', top: y + 'px' } },
    ...items.filter(Boolean).map(it => it === '-' ? el('hr', { style: { border: 0, borderTop: '1px solid var(--line2)', margin: '3px 0' } }) :
      el('button', { onclick: () => { m.remove(); it.action(); }, class: it.danger ? 'crit' : '' }, it.label)));
  document.body.append(m);
  const r = m.getBoundingClientRect();
  if (r.right > innerWidth) m.style.left = (innerWidth - r.width - 6) + 'px';
  if (r.bottom > innerHeight) m.style.top = (innerHeight - r.height - 6) + 'px';
  setTimeout(() => document.addEventListener('mousedown', function h(ev) { if (!m.contains(ev.target)) { m.remove(); document.removeEventListener('mousedown', h); } }), 0);
}
export function fmt(v, dec = 0) {
  if (v === null || v === undefined || !isFinite(v)) return '-';
  return Number(v).toLocaleString(lang() === 'de' ? 'de-DE' : 'en-GB', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}
export function fmtTime(sec) {
  if (sec == null) return '';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return h ? `${h} h ${m} min` : m ? `${m} min ${s} s` : `${s} s`;
}
// labelled numeric/select/check field bound to an object property
export function field(label, obj, key, opts = {}) {
  let input;
  const fire = () => opts.onchange && opts.onchange(obj[key]);
  if (opts.options) {
    // options may carry a group: consecutive options of one group are shown under an <optgroup> heading
    const opt = o => el('option', { value: o.value, selected: String(obj[key]) === String(o.value) }, o.label);
    const kids = [];
    for (const o of opts.options) {
      if (!o.group) { kids.push(opt(o)); continue; }
      let g = kids[kids.length - 1];
      if (!g || g.tagName !== 'OPTGROUP' || g.label !== o.group) { g = el('optgroup', { label: o.group }); kids.push(g); }
      g.append(opt(o));
    }
    input = el('select', {}, ...kids);
    input.onchange = () => { obj[key] = opts.number ? +input.value : input.value; fire(); };
  } else if (opts.check) {
    input = el('input', { type: 'checkbox', checked: !!obj[key] });
    input.onchange = () => { obj[key] = input.checked; fire(); };
  } else {
    input = el('input', { type: opts.text ? 'text' : 'number', value: obj[key] ?? '', step: opts.step ?? 'any', min: opts.min, max: opts.max });
    input.onchange = () => { obj[key] = opts.text ? input.value : (input.value === '' ? null : +input.value); fire(); };
  }
  if (opts.title) input.title = opts.title;
  // wide: label above a full-width input (for long names such as modules and mounting systems)
  return el('label.field' + (opts.wide ? '.wide' : ''), {}, el('span', { title: opts.title || '' }, label + (opts.unit ? ` [${opts.unit}]` : '')), input);
}
export function download(url, name) { const a = el('a', { href: url, download: name || '' }); document.body.append(a); a.click(); a.remove(); }
