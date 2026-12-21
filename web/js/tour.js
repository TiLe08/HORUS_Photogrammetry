// Guided tour: a few highlighted steps per screen. F1 or "?" starts the tour for the current screen.
// Together the screens explain the whole workflow in about ten minutes.
import { lang } from './i18n.js';
import { el, $ } from './ui.js';

const T = (en, de) => (lang() === 'de' ? de : en);

const TOURS = {
  home: () => [
    { sel: '#logo', title: T('Welcome to HORUS', 'Willkommen bei HORUS'), text: T('HORUS turns drone photos into a scaled, textured 3D model and plans PV systems on it: surfaces, modules, shading, yield, report and PV*SOL export. Everything runs on this computer; projects never leave it.', 'HORUS macht aus Drohnenfotos ein maßstäbliches, texturiertes 3D-Modell und plant darauf PV-Anlagen: Flächen, Module, Verschattung, Ertrag, Bericht und PV*SOL-Export. Alles läuft auf diesem Rechner, Projekte verlassen ihn nie.') },
    { sel: '#home .pcard.new', title: T('1. New project', '1. Neues Projekt'), text: T('Start here. Right-click a project card (or use its ⋮ menu) to rename, duplicate, archive, export or delete it. Deleted projects go to the recycle bin first.', 'Hier beginnen. Rechtsklick auf eine Projektkarte (oder ⋮) zum Umbenennen, Duplizieren, Archivieren, Exportieren oder Löschen. Gelöschte Projekte landen erst im Papierkorb.') },
    { sel: '#steps', title: T('The six steps', 'Die sechs Schritte'), text: T('Inside a project you work from left to right: 1 site & images, 2 model, 3 surfaces, 4 PV planning, 5 simulation, 6 report & export. Keys 1 to 6 jump between them.', 'Im Projekt arbeitet man von links nach rechts: 1 Standort & Bilder, 2 Modell, 3 Flächen, 4 PV-Planung, 5 Simulation, 6 Bericht & Export. Tasten 1 bis 6 springen dorthin.') },
    { sel: '#btnUndo', title: T('Undo everywhere', 'Überall rückgängig'), text: T('Ctrl+Z / Ctrl+Y undo and redo every change, including model edits like smoothing. Plans are saved automatically.', 'Strg+Z / Strg+Y machen jede Änderung rückgängig, auch Modellbearbeitungen wie Glätten. Pläne werden automatisch gespeichert.') },
    { sel: '#langSel', title: T('Language', 'Sprache'), text: T('Switch between German and English at any time. The PDF report language is chosen separately in step 6.', 'Jederzeit zwischen Deutsch und Englisch wechseln. Die Sprache des PDF-Berichts wird in Schritt 6 gewählt.') },
    { sel: '#btnSettings', title: T('Settings', 'Einstellungen'), text: T('Company name and logo for reports, photogrammetry engine (CPU or NVIDIA GPU), weather data, system check and updates.', 'Firmenname und Logo für Berichte, Photogrammetrie (CPU oder NVIDIA-GPU), Wetterdaten, Systemprüfung und Updates.') },
    { sel: '#btnHelp', title: T('Help', 'Hilfe'), text: T('Press F1 or ? on any screen for the tour of that screen.', 'F1 oder ? zeigt auf jedem Bildschirm die passende Einführung.') },
  ],
  site: () => [
    { sel: '.stage', title: T('Project area', 'Projektfläche'), text: T('Search the address, then draw the project area as a polygon on the map. Only this area (plus a margin) is modelled, which saves a lot of time.', 'Adresse suchen und die Projektfläche als Polygon auf der Karte zeichnen. Nur diese Fläche (plus Rand) wird modelliert, das spart viel Zeit.') },
    { sel: '.side', title: T('Drone images', 'Drohnenbilder'), text: T('Drop images here or import a whole folder (also 1000+ images). Images outside the area can be switched off automatically. The 3D preview shows camera positions before you model.', 'Bilder hier ablegen oder einen ganzen Ordner importieren (auch 1000+ Bilder). Bilder außerhalb der Fläche lassen sich automatisch abwählen. Die 3D-Vorschau zeigt die Kamerapositionen vor dem Modellieren.') },
    { sel: '#btnProcess', title: T('Start modelling', 'Modellierung starten'), text: T('Choose quality and start. HORUS estimates the time; you can keep planning other projects meanwhile. Without drone images you can still plan on a satellite image.', 'Qualität wählen und starten. HORUS schätzt die Dauer; währenddessen kann an anderen Projekten geplant werden. Ohne Drohnenbilder kann auf einem Satellitenbild geplant werden.') },
  ],
  model: () => [
    { sel: '.model-tabs', title: T('Layers and buildings', 'Ebenen und Gebäude'), text: T('Import plans under Layers. Under Buildings, trace a footprint in 2D or click corners on the 3D scan. Mesh returns to scan editing.', 'Unter Ebenen Pläne importieren. Unter Gebäude den Grundriss in 2D zeichnen oder Ecken im 3D-Modell anklicken. Netz öffnet die Modellbearbeitung.') },
    { sel: '.stage', title: T('Check the model', 'Modell prüfen'), text: T('Left mouse rotates, right mouse pans, wheel zooms. Bridges and overhangs are kept as real 3D geometry for shading.', 'Linke Maustaste dreht, rechte verschiebt, Mausrad zoomt. Brücken und Überhänge bleiben als echte 3D-Geometrie für die Verschattung erhalten.') },
    { sel: '.side', title: T('Clean up', 'Bereinigen'), text: T('Select with the lasso (L) or a top-view polygon (P), then delete, smooth or flatten. Crop to the project area and simplify for PV*SOL. Every step is a version: Ctrl+Z goes back.', 'Mit Lasso (L) oder Polygon von oben (P) auswählen, dann löschen, glätten oder ebnen. Auf die Projektfläche zuschneiden und für PV*SOL vereinfachen. Jeder Schritt ist eine Version: Strg+Z geht zurück.') },
  ],
  surfaces: () => [
    { sel: '.side .btn.primary', title: T('Automatic detection', 'Automatische Erkennung'), text: T('Finds pitched and flat roofs, facades and open areas, including chimneys and skylights as obstacles.', 'Findet Schräg- und Flachdächer, Fassaden und Freiflächen, inklusive Kaminen und Lichtkuppeln als Hindernisse.') },
    { sel: '.side .list', title: T('Correct it', 'Korrigieren'), text: T('Click a surface to change its class or delete it. Draw missing roofs, open areas or facades yourself. No new photogrammetry is needed.', 'Fläche anklicken, um die Klasse zu ändern oder sie zu löschen. Fehlende Dächer, Freiflächen oder Fassaden selbst zeichnen. Keine neue Photogrammetrie nötig.') },
    { sel: '.toolbar', title: T('2D and 3D', '2D und 3D'), text: T('Tab switches between top view and 3D. Right mouse or Space + drag pans, M measures, F fits the view.', 'Tab wechselt zwischen Draufsicht und 3D. Rechte Maustaste oder Leertaste + Ziehen verschiebt, M misst, F passt die Ansicht ein.') },
  ],
  plan: () => [
    { sel: '.side .tabs', title: T('Three tabs', 'Drei Reiter'), text: T('Modules: module and mounting system for new arrays (per roof type), then fill or draw arrays. Buildings: draw new buildings with flat, mono-pitch, gable, hip, pyramid or saw-tooth roofs. Layers: opacity and blueprints.', 'Module: Modul und Montagesystem für neue Felder (je Dachart), dann belegen oder Felder zeichnen. Gebäude: neue Gebäude mit Flach-, Pult-, Sattel-, Walm-, Zelt- oder Sheddach zeichnen. Ebenen: Deckkraft und Pläne.') },
    { sel: '.side .col', title: T('Place modules', 'Module platzieren'), text: T('Click a surface and fill it, draw an area, or fill all suitable surfaces at once. Gaps, obstacles and edge distances are respected automatically.', 'Fläche anklicken und belegen, ein Feld zeichnen oder alle geeigneten Flächen auf einmal belegen. Abstände, Hindernisse und Randabstände werden automatisch eingehalten.') },
    { sel: '.stage', title: T('Edit arrays', 'Felder bearbeiten'), text: T('Drag an array to move it, Q / E rotate, Del removes the clicked module. In the array card: mounting system, tilt, row gap, split, combine, and save your own presets.', 'Feld ziehen zum Verschieben, Q / E drehen, Entf entfernt das angeklickte Modul. In der Feldkarte: Montagesystem, Neigung, Reihenabstand, teilen, verbinden und eigene Vorlagen speichern.') },
    { sel: '.side .tabs', title: T('Blueprints', 'Pläne'), text: T('Layers → import a PDF or image, then "Align with reference points": click a point on the plan, then the same point on the orthophoto, twice or more. Fine-tune by dragging.', 'Ebenen → PDF oder Bild importieren, dann „Mit Passpunkten ausrichten“: Punkt auf dem Plan, dann denselben Punkt im Orthofoto klicken, zwei Mal oder öfter. Feinjustage durch Ziehen.') },
  ],
  sim: () => [
    { sel: '.side .btn.primary', title: T('Simulate', 'Simulieren'), text: T('Uses real weather data for the site (PVGIS), ray-traced shading from the 3D model, buildings and module rows, and bypass-diode effects.', 'Nutzt echte Wetterdaten für den Standort (PVGIS), Verschattung per Raytracing aus 3D-Modell, Gebäuden und Modulreihen sowie den Effekt der Bypassdioden.') },
    { sel: '.stage', title: T('Heatmap and sun study', 'Heatmap und Sonnenstudie'), text: T('After the run, modules are coloured by irradiation. The sun study shows shadows in 3D for any date and time, or the average shading of the whole year on every roof.', 'Nach dem Lauf sind die Module nach Einstrahlung eingefärbt. Die Sonnenstudie zeigt Schatten in 3D für jedes Datum und jede Uhrzeit oder die durchschnittliche Verschattung des ganzen Jahres auf allen Dächern.') },
  ],
  out: () => [
    { sel: '.side .btn.primary', title: T('PDF report', 'PDF-Bericht'), text: T('Choose German or English, add notes, create. Pictures of the plan, 3D view and irradiation are captured automatically.', 'Deutsch oder Englisch wählen, Anmerkungen ergänzen, erstellen. Bilder von Plan, 3D-Ansicht und Einstrahlung werden automatisch erzeugt.') },
    { sel: '.side', title: T('Exports', 'Exporte'), text: T('3D model with your planned buildings as one OBJ for PV*SOL (kept under its limits), orthophoto and elevation models, and the module layout as DXF, GeoJSON or CSV.', '3D-Modell mit den geplanten Gebäuden als eine OBJ für PV*SOL (innerhalb der Grenzen), Orthofoto und Höhenmodelle sowie die Modulbelegung als DXF, GeoJSON oder CSV.') },
  ],
};

export function startTour(screen) {
  const steps = (TOURS[screen] || TOURS.home)().filter(s => $(s.sel));
  if (!steps.length) return;
  document.querySelectorAll('.tour,.tour-hl').forEach(e => e.remove());
  const hl = el('div.tour-hl'), box = el('div.tour');
  document.body.append(hl, box);
  let i = 0;
  const close = () => { hl.remove(); box.remove(); document.removeEventListener('keydown', key, true); };
  const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); next(); } else if (e.key === 'ArrowLeft') { e.stopPropagation(); show(Math.max(0, i - 1)); } };
  const next = () => (i < steps.length - 1 ? show(i + 1) : close());
  function show(k) {
    i = k;
    const s = steps[i], tgt = $(s.sel), r = tgt.getBoundingClientRect(), pad = 5;
    Object.assign(hl.style, { left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + 2 * pad + 'px', height: r.height + 2 * pad + 'px' });
    box.innerHTML = '';
    box.append(el('div.row', {}, el('b.grow', {}, s.title), el('span.dim', {}, `${i + 1} / ${steps.length}`)),
      el('p', { style: { margin: '8px 0 12px', lineHeight: 1.5 } }, s.text),
      el('div.row', {}, el('button.btn.small', { onclick: close }, T('Close', 'Schließen')), el('span.grow'),
        i > 0 ? el('button.btn.small', { onclick: () => show(i - 1) }, '←') : null,
        el('button.btn.small.primary', { onclick: next }, i < steps.length - 1 ? T('Next', 'Weiter') + ' →' : T('Done', 'Fertig'))));
    // place the box next to the highlight, inside the window
    const bw = 360, bh = box.offsetHeight || 170;
    let x = r.right + 14, y = r.top;
    if (x + bw > innerWidth - 10) x = r.left - bw - 14;
    if (x < 10) { x = Math.min(innerWidth - bw - 10, Math.max(10, r.left)); y = r.bottom + 14; }
    if (y + bh > innerHeight - 10) y = Math.max(10, r.top - bh - 14);
    if (y < 10) y = 10;
    Object.assign(box.style, { left: x + 'px', top: y + 'px' });
  }
  document.addEventListener('keydown', key, true);
  show(0);
}
