# HORUS – Kurzanleitung (10 Minuten)

**Start:** `HORUS.bat` doppelklicken (beim ersten Mal wird alles installiert). HORUS öffnet sich im Browser.
**3D-Engine (OpenDroneMap):** `Install_ODM.bat` doppelklicken. Es prüft, repariert oder installiert ODM, testet es und meldet es bei HORUS an. Bei Problemen `tools\install_odm.log` schicken.
**Update:** `Update.bat` doppelklicken. Es lädt nur das Programm von GitHub; der Ordner `workspace`
mit allen Projekten wird nie hochgeladen oder verändert.

Auf jedem Bildschirm zeigt **F1** eine Einführung. **Strg+Z / Strg+Y** machen überall rückgängig.

## 1. Standort & Bilder
* *Neues Projekt* → Name, Kunde, Adresse.
* Adresse suchen, **Projektfläche** als Polygon zeichnen (nur sie wird modelliert).
* Drohnenbilder hineinziehen oder **Ordner importieren** (Kopieren oder nur verknüpfen).
* *Bilder zur Fläche auswählen* wählt Bilder ohne Bezug zur Fläche ab. Reiter **3D-Vorschau** zeigt die Kameras.
* **Bilder prüfen** markiert unscharfe, falsch belichtete, Start/Landung-, doppelte und überflüssige Bilder.
  Gruppen ankreuzen → *ausschließen*. Es wird nichts automatisch gelöscht.
* Qualität wählen (Vorschau / Standard / Hoch), Arbeitsspeicher *Automatisch*, **Modellierung starten**.
  Reicht der Speicher nicht, rechnet HORUS in Teilen bzw. mit leichteren Einstellungen weiter (dauert nur länger).
* Ohne Drohnenbilder: *Kein Drohnenflug? Auf Satellitenbild planen*.

## 2. Modell

Oben links stehen drei Reiter zur Verfügung.

* **Netz** öffnet die Werkzeuge zum Bearbeiten des Drohnenmodells.
* **Ebenen** → **Plan importieren** öffnet PDF- und Bilddateien. Über **Am 3D-Modell ausrichten**
  mindestens zwei Punktpaare wählen und mit Enter bestätigen. Dann **Gebäude nachzeichnen und extrudieren**.
* **Gebäude** → **Im 3D-Modell zeichnen** legt die Grundhöhe mit dem ersten Klick fest.
  Weitere Ecken wählen und mit Enter abschließen. Alternativ in 2D ein Rechteck oder Polygon zeichnen.
  Höhe und Dachform prüfen und **Kombiniertes Modell exportieren** wählen.

Die Ebenen und Gebäude erscheinen auch in Schritt 4.

### Netz bearbeiten

* Linke Maus drehen, rechte verschieben, Rad zoomen.
* Auswahl mit **Lasso (L)** oder **Polygon von oben (P)**, dann *Löschen*, *Glätten*, *Ebene*.
* *Auf Projektfläche zuschneiden*, *Lose Teile entfernen*, *Löcher füllen*, *Vereinfachen*.
* Jede Bearbeitung ist eine Version – Strg+Z geht zurück.

## 3. Flächen
* **Flächen automatisch erkennen** → Schrägdächer, Flachdächer, Fassaden, Freiflächen, Hindernisse.
* Fläche anklicken → Klasse ändern oder löschen. Fehlende Flächen und Hindernisse zeichnen.

## 4. PV-Planung
* **Module:** Fläche anklicken → *Ausgewählte Fläche belegen*, oder *Modulfeld aufziehen (Rahmen)* /
  *Modulfeld zeichnen (Polygon)*, oder *Alle geeigneten Flächen belegen*. Der Rahmen folgt der
  nächsten Dachkante (nicht der Karte); **R** = nächste Kante, **Q/E** = drehen, **Alt** = Kartennord.
  Die Modulreihen übernehmen die Richtung des Rahmens. In der Feldkarte Modul, Montagesystem
  (K2, T.Werk, generisch), Neigung, Ausrichtung, Abstände, *Lücken im Modulfeld* (Lücke alle x Module
  quer und alle y Reihen, Breite einstellbar). *An Dachkante ausrichten…* → Kante anklicken.
  Feld ziehen = verschieben, **Q/E** = drehen, Modul anklicken + **Entf** = einzelnes Modul entfernen,
  *Einzelne Module* = mehrere an/aus (der Auswahlrahmen läuft entlang der Modulreihen).
  *Teilen*, *Verbinden*, *Als Montage-Vorlage speichern*.
* **Gebäude:** Rechteck (2 Klicks Kante, 3. Klick Tiefe) oder Polygon. Dachform Flach, Pult,
  Sattel, Walm, Zelt, Shed; Höhe, Neigung, Richtung; Textur aus Orthofoto oder Plan.
  Innerhalb eines Gebäudes gezeichnet = Aufbau obendrauf. *Dach mit Modulen belegen*.
* **Ebenen:** Deckkraft, **Plan importieren** (PDF/Bild) → *Mit Passpunkten ausrichten*
  (Punkt im Plan, dann im Orthofoto; mind. 2 Paare; Enter), danach ziehen / Q/E zum Feinjustieren.
  Ohne Passpunkte: *Ausrichten: Linie entlang des Nordpfeils* (Ende, dann Spitze anklicken) und
  *Maßstab: Linie mit bekannter Länge* (Bemaßung anklicken, echte Länge in m/cm/mm eingeben),
  bei PDF-Plänen alternativ *Zeichnungsmaßstab 1:100*.
* **Tab** wechselt 2D ⇄ 3D.

## 5. Simulation
* Wetterdaten **PVGIS** (empfohlen) oder **Open-Meteo** (reales Jahr); Wechselrichter wählen.
* **Simulation starten** → Jahresertrag, spez. Ertrag, PR, Verschattung, Monatswerte, Verlustkette,
  Heatmap auf den Modulen. **Sonnenstudie** zeigt Schatten in 3D für ein Datum und eine Uhrzeit, oder mit „Ganzes Jahr (Durchschnitt)“ die Jahresverschattung auf allen Flächen als Farbkarte (2D und 3D) samt Tabelle pro Fläche.

## 6. Bericht & Export
* **PDF-Bericht** auf Deutsch oder Englisch (Firmenlogo unter ⚙ Einstellungen).
* **3D-Modell** für PV*SOL: Voreinstellung *PV*SOL*, Format OBJ. Unter *PV*SOL-Optimierung* Größe
  (100k–480k Punkte) und Detailzonen wählen, mit **Optimierung ansehen** prüfen.
  *Dächer und Fassaden exakt eben machen* glättet erkannte Flächen (Toleranz z. B. 10 cm);
  Schornsteine & Co. bleiben erhalten. Der Maßstab wird bei jedem Export automatisch geprüft. In PV*SOL unter 3D-Planung
  importieren (`.obj`, `.mtl` und `.jpg` im selben Ordner lassen).
* Orthofoto/DSM/DTM als GeoTIFF oder JPEG, Modulbelegung als DXF/GeoJSON/CSV.
