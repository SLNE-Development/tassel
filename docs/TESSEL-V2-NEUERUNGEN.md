# Tessel v2 – Neuerungen (Umsetzung von `tessel_v2_anforderungen.md`)

Zum Weitergeben an eine Session, die Tessel über MCP steuert. Konventionen wie bisher (Y oben, Meter, Euler XYZ
in Grad, `documentId` an jedem Tool). Jede Funktion hat auch eine UI; die Panels lassen sich über **Ansicht › Panels**
und die genannten Kürzel öffnen. Alle Kürzel sind unter **Hilfe › Tastenkürzel** (`?`/`F1`) änderbar.

## 1 Aktivität, Jobs
- Panel „Aktivität“ (`Strg+J`): Renders (Warteschlange, Pause, Abbrechen, Umsortieren, Vorschau, fps, ETA,
  Ordner öffnen, Video abspielen), Batches (Befehl n/N, Fehler), Generatoren, Prüfungen, Updates; Herkunft Agent/Benutzer.
- `render_video { async: true }`, `batch { async: true }` → `{ jobId }`; `jobs_list`, `job_status { jobId }`,
  `job_cancel`, `job_pause`, `job_move`, `jobs_clear_finished`.

## 2 Bedienung
- Header: Menüeinträge mit Häkchen (z. B. „Zeitleiste anzeigen“) reagierten nicht (das Fenster-Ziehen schluckte den
  Klick) – behoben. Neues Menü **Hilfe**.
- Alle Kürzel der Anforderung, u. a. `Strg+W/Shift+T/Tab/1…9`, `Strg+C/V/D`, `F2`, `Strg+T/J/R/Shift+R`,
  `Pos1/Ende`, `Shift+←/→` (±1 s). Kopieren/Einfügen auch zwischen Dokumenten: `scene_paste_from`.

## 3 Assets, Instanzen, Metadaten
- Prefabs: `asset_define`, `asset_place { overrides }`, `asset_reload`, `asset_list_instances`, `asset_replace`, …;
  Asset-Datei ändern → alle Instanzen aktuell (Datei-Polling). Asset-Browser `Strg+Shift+B`.
- Instanz-Sets (ein InstancedMesh): `instances_add`, `instances_select { inside }`, `instances_set`,
  `instances_add_motion { stagger: { from, secondsPerMeter } }`; `anim_evaluate` meldet Sichtbarkeit pro Instanz.
- Metadaten: `scene_set_meta`, `scene_list_objects { where }`, Selektor `"@meta:kind=baum"` überall in `ids`.

## 4 Welt
- `road_network_set` (Profile anlieger…gleis, Kreisel, Wendehammer, Zebrastreifen, Brücke mit Durchfahrtshöhe,
  Autobahnanschluss), `road_nearest`, `road_is_connected`, `road_check`; `anim_follow_road`.
- `terrain_create/paint/height_at`, `water_add { river|lake, bank }`, `building_block`, `world_check`,
  `world_snap_to_terrain`. Panel „Welt“ (`Strg+Shift+W`), Klicks im Viewport setzen Knoten/Punkte.
- Streuen: `area_define`, `scatter { exclude: ["water","roads","buildings",…], seed }` → Instanz-Set.
- Generierte Objekte tragen `meta.kind` (road, water, terrain, building, …).

## 5 Dokumente, Batch, Agenten-Werkzeuge
- Gesperrte Dokumente: `document_new { locked: true }`, `file_open { locked: true }`, `document_lock`. Schließen im UI
  fragt nach; laufende Jobs des Dokuments werden sauber abgebrochen.
- `batch`: `transaction: true` (alles oder nichts, ein Undo-Schritt), Checkpoint-Datei + `resumeFrom`,
  `files: [...]`, `.ndjson/.jsonl`, `.gz`, bis 64 MB pro Datei (1 GB entpackt), 200.000 Befehle.
- `script_run { language: "js" | "python" }`, `scene_add_meshes` (ein Undo-Schritt), `scene_upsert_mesh`,
  `group_sync`, `view_screenshot { frames, labels, saveTo, highlight, annotate }`, `view_survey`,
  `scene_query`, `scene_raycast { rays }`, `view_visible_objects`, `scene_check { rules }`, `app_capabilities`.
- MCP-Token in den Einstellungen anzeigen/kopieren/neu erzeugen.

## 6 Rendern
- Renderer „Studio“ (`quality: "studio"`, `preset: draft|standard|high`): Schatten (Kaskaden), Himmelslicht, GTAO,
  Bloom, Nebel/Dunst ohne Horizontkante, Wolkenebene, Tonemapping, MSAA/TRAA; Umschalter im Viewport-Kopf,
  `render_set_studio`, `view_set_renderer`. Gemessen 45–150 fps bei 1080 × 1920 auf Testszenen.
- Tiefe: Reversed-Z, Near/Far automatisch pro Bild.
- `render_video`: `track` (Bildschirmpositionen als JSON), `depth`, `objectIds`, `aspects: ["9:16","16:9","1:1"]`.
- Partikel: `particles_add { laub|regen|funken|rauch }`, deterministisch pro Frame.

## 7 Animation
- Sichtbarkeit: vor dem ersten Key gilt der statische Wert (`holdBefore`, alte Dateien sehen gleich aus);
  `anim_show`/`anim_hide { from, to }`.
- `anim_preset` (fallen, umkippen, aufploppen, hüpfen, wackeln, schweben), `camera_shots_set` (mit Warnungen
  „Kamera im Objekt“/„Ziel verdeckt“), `anim_timeline`, `anim_check` (Überlappungen, einzelner Sichtbarkeits-Key).

## 8 Neue Dokumenttypen
- **Set** (`set_new`, `set_insert { params }`, Ausgänge, Regeln, Set-Shots), **Karte** (`map_import_geojson`,
  `map_region_set`, Marker, Linien, Berge, `zoom_chain`).
- **Episode** (`episode_new`, `episode_import_timing` mit Satz-Ankern, Shots, Overlays, Audio mit Ducking,
  `episode_render` → fertiges Video), **Serien-Format**, **Storyboard**, **Figur** (Posen, Ausdrücke, Requisiten),
  **Asset-Generator** (`asset_generate`).

## 9/10 Dateien, Installation, Updates
- Kompaktes `.tessel`-Format, ab 1 MB gzip; alte Dateien laden weiter.
- Installer pro Benutzer ohne Adminrechte, `.tessel`-Verknüpfung, eine Instanz (Doppelklick öffnet im laufenden Tessel).
- Auto-Updater: Prüfung beim Start, Kanal stabil/beta, „Jetzt / Beim nächsten Start / Überspringen“, nie während
  Render/Batch/gesperrtem Dokument, Rollback-Angebot; `app_version`.
  Voraussetzung: GitHub-Secret `TAURI_SIGNING_PRIVATE_KEY` mit dem privaten Update-Schlüssel.

## Bekannte Grenzen
- Set-Wechsel in Zoom-Kette/Set-Shots ist ein harter Schnitt; im schnellen Viewport-Video ohne eigenes Set-Licht.
- Episoden-Shots rendern im Viewport-Look (Studio-Anbindung an einer Stelle: `renderShotPicture`).
- Straßenknoten werden im Panel bearbeitet, nicht im Viewport gezogen; Fenster der Blöcke sind ein Objekt pro Block.
- Rollback greift nur, wenn die neue Version noch bis zum Fenster startet.
