// Language switch (English / German). Every module registers its strings as key: [en, de].
const D = {};
let cur = localStorage.getItem('horus.lang') || (navigator.language || 'de').slice(0, 2);
if (!['en', 'de'].includes(cur)) cur = 'en';
const subs = new Set();

export function addStrings(obj) { Object.assign(D, obj); }
export function lang() { return cur; }
export function setLang(l) {
  cur = l; localStorage.setItem('horus.lang', l);
  document.documentElement.lang = l;
  applyDom(); subs.forEach(f => f(l));
}
export function onLang(fn) { subs.add(fn); return () => subs.delete(fn); }
export function t(key, fallback, params) {
  const e = D[key];
  let s = e ? (e[cur === 'de' ? 1 : 0] ?? e[0]) : (fallback ?? key);
  if (params) for (const [k, v] of Object.entries(params)) s = s.replaceAll('{' + k + '}', v);
  return s;
}
// translate into a given language (PDF report language can differ from the UI language)
export function tIn(l, key, fallback) { const e = D[key]; return e ? (e[l === 'de' ? 1 : 0] ?? e[0]) : (fallback ?? key); }

// elements with data-i18n="key" (text) or data-i18n-title="key"
export function applyDom(root = document) {
  root.querySelectorAll('[data-i18n]').forEach(e => { e.textContent = t(e.dataset.i18n); });
  root.querySelectorAll('[data-i18n-title]').forEach(e => { e.title = t(e.dataset.i18nTitle); });
}

addStrings({
  ok: ['OK', 'OK'], cancel: ['Cancel', 'Abbrechen'], close: ['Close', 'Schließen'], save: ['Save', 'Speichern'],
  delete: ['Delete', 'Löschen'], rename: ['Rename', 'Umbenennen'], duplicate: ['Duplicate', 'Duplizieren'],
  yes: ['Yes', 'Ja'], no: ['No', 'Nein'], apply: ['Apply', 'Übernehmen'], reset: ['Reset', 'Zurücksetzen'],
  undo: ['Undo (Ctrl+Z)', 'Rückgängig (Strg+Z)'], redo: ['Redo (Ctrl+Y)', 'Wiederholen (Strg+Y)'],
  settings: ['Settings', 'Einstellungen'], help: ['Help and tour', 'Hilfe und Einführung'], language: ['Language', 'Sprache'],
  projects: ['Projects', 'Projekte'], new_project: ['New project', 'Neues Projekt'], name: ['Name', 'Name'],
  customer: ['Customer', 'Kunde'], address: ['Address', 'Adresse'], notes: ['Notes', 'Notizen'],
  search: ['Search', 'Suchen'], loading: ['Loading…', 'Lädt…'], saved: ['Saved', 'Gespeichert'],
  step_site: ['Site & images', 'Standort & Bilder'], step_model: ['Model', 'Modell'], step_surfaces: ['Surfaces', 'Flächen'],
  step_plan: ['PV planning', 'PV-Planung'], step_sim: ['Simulation', 'Simulation'], step_out: ['Report & export', 'Bericht & Export'],
  cancelled: ['Cancelled', 'Abgebrochen'], done: ['Done', 'Fertig'], error: ['Error', 'Fehler'],
  'err.odm_not_found': ['OpenDroneMap was not found. Install it with HORUS.bat (Setup) or set its path in the settings.', 'OpenDroneMap wurde nicht gefunden. Mit HORUS.bat (Einrichtung) installieren oder den Pfad in den Einstellungen setzen.'],
  'err.too_few_images': ['At least 5 geotagged images must be selected.', 'Mindestens 5 Bilder mit GPS müssen ausgewählt sein.'],
  'err.busy': ['This task is already running.', 'Diese Aufgabe läuft bereits.'],
  'err.no_model': ['No 3D model yet. Run the photogrammetry first.', 'Noch kein 3D-Modell. Zuerst die Photogrammetrie starten.'],
  'err.no_dsm': ['No surface model (DSM) available.', 'Kein Oberflächenmodell (DSM) vorhanden.'],
  'err.no_mesh_in_polygon': ['No model surface inside the drawn polygon.', 'Innerhalb des Polygons liegt keine Modelloberfläche.'],
  'err.weather_failed': ['Weather data could not be loaded (internet connection?).', 'Wetterdaten konnten nicht geladen werden (Internetverbindung?).'],
  'err.no_aoi': ['Draw the project area on the map first.', 'Zuerst die Projektfläche auf der Karte zeichnen.'],
  'err.folder_not_found': ['Folder not found.', 'Ordner nicht gefunden.'], 'err.no_images': ['No images found in this folder.', 'Keine Bilder in diesem Ordner gefunden.'],
  'err.odm_out_of_memory': ['Even the smallest settings ran out of memory. Select fewer images (image check, area selection), close other programs, or enlarge the Windows page file. "Resume" continues where it stopped.', 'Selbst mit den kleinsten Einstellungen reichte der Arbeitsspeicher nicht. Weniger Bilder auswählen (Bildprüfung, Flächenauswahl), andere Programme schließen oder die Windows-Auslagerungsdatei vergrößern. "Fortsetzen" macht an der Abbruchstelle weiter.'],
  'err.no_textured_mesh': ['ODM finished without a textured 3D model. See the log.', 'ODM ist ohne texturiertes 3D-Modell fertig geworden. Siehe Protokoll.'],
  'err.scale_check_failed': ['Safety stop: the optimised model would not have exactly the original scale, so nothing was exported. Please send the log to support.', 'Sicherheitsstopp: Das optimierte Modell hätte nicht exakt den ursprünglichen Maßstab, daher wurde nichts exportiert. Bitte das Protokoll an den Support senden.'],
  'err.nothing_to_export': ['Nothing to export.', 'Nichts zu exportieren.'],
});
