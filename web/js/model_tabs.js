// Step 2 shares the project's blueprint and building tools with PV planning.
import { t, addStrings } from './i18n.js';
import { el } from './ui.js';

addStrings({
  model_mesh: ['Mesh', 'Netz'],
  model_layers: ['Layers', 'Ebenen'],
  model_buildings: ['Buildings', 'Gebäude'],
});

export function modelTabs(active, switchTo) {
  return el('nav.tabs.model-tabs', { 'aria-label': t('step_model') },
    ...['mesh', 'layers', 'buildings'].map(key => el('button', {
      class: active === key ? 'on' : '',
      'aria-current': active === key ? 'page' : null,
      onclick: () => { if (key !== active) switchTo(key); },
    }, t('model_' + key))));
}
