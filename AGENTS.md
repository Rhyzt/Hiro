##### Hiro — Estado actual del proyecto (Diciembre 2026)

###### 1\. Reglas de trabajo y convenciones

- **Idioma del proyecto:** Todo texto dentro de la app (UI, mensajes de error y comentarios del código) va en **inglés**.
- **Formato de código:** 4 espacios de indentación en todo el código TypeScript/React/CSS.
- **Uso de herramientas en el workspace:** Antes de planificar o modificar código, lee directamente los archivos relevantes del repositorio (`src/core/smTiming.ts`, `src/core/smTimingEdit.ts`, `src/ui/SmTimingPanel.tsx`, etc.) para trabajar sobre la versión real actual.
- **Entrega de cambios de código:** Mostrar **solo los bloques puntuales que hay que cambiar** indicando dónde y cómo aplicarlos (para evitar mensajes excesivamente largos), salvo al crear archivos nuevos o cuando haya que reemplazar casi todo el archivo.
- **Aplicación y explicación de cambios:** Aplica las ediciones directamente sobre los archivos del disco con parches puntuales y resume en el chat **qué se cambió y por qué**, evitando imprimir archivos completos en la respuesta.
- **Verificación obligatoria:** Tras cada cambio de código, ejecuta `npx tsc --noEmit` y `npm test` (y `cargo check --manifest-path src-tauri/Cargo.toml` si se modifica Rust) para confirmar que todo compila y pasa los tests antes de terminar.
- **Candor arquitectónico:** Si conviene implementar algo de una forma distinta a la propuesta inicialmente (en el momento o al redescubrirlo después), decirlo con franqueza.
  \--------------------------------------------------------------------------------

###### 2\. Identidad y Stack técnico

- **Nombre:** Hiro (`com.rhyzt.hiro`) — editor VSRG multiformato (**osu!mania 1K–18K**, **Quaver**, **StepMania / Etterna**, **osu!lazer**).
- **Entorno:** Tauri v2 (Rust edition 2024; crates/features clave: `rusqlite` bundled, `zip` v2 deflate, `symphonia` 0.5 para decodificación de audio, `mp3lame-encoder` 0.2 para codificación MP3 192 kbps, `tauri` con `protocol-asset` \+ `assetProtocol` habilitado en `tauri.conf.json`, `[profile.dev]` con `opt-level = 1` y dependencias a `opt-level = 3`, WebView2 con `--disable-features=AudioServiceOutOfProcess` y VSync nativo a los Hz del monitor) + TypeScript + React 19 + Vite (Windows). Corre con `npm run tauri dev`, suite de tests unitarios con Vitest (`npm test`, todos en verde) y `cargo test` en Rust (sin warnings).
- **Motor visual y audio:** Canvas 2D API (HiDPI / `devicePixelRatio`, bucles `requestAnimationFrame` dedicados en `Field`, `Minimap`, `PlaytestPane` y `ReferencePane` sin re-renders de React por frame) + Web Audio API (`AudioBuffer` decodificado en memoria, `AudioWorklet` WSOLA para keep-pitch, `OfflineAudioContext` para filtros/bandas de waveform, Web Worker dedicado para STFT de Spectrogram) + streaming nativo `<video>` vía `convertFileSrc` (`assetProtocol`).
- **Guard de WebView2 (** **src/platform/browserGuard.ts** **\+** **browserGuard.test.ts** **):** Intercepta y bloquea en fase _bubble_ atajos nativos de navegador no manejados por Hiro (`Ctrl+P`, `F3`, `Ctrl+F`, `Ctrl+G`, `Ctrl+R`, `Ctrl+Shift+R`, `F5`/`F6` fuera del editor, `F7`, `Ctrl+U`, `Ctrl+J`, `Alt+←/→`, `Ctrl+±/0`, `Ctrl+Wheel` zoom de página y menú contextual nativo fuera de inputs de texto), manteniendo libres DevTools (`F12`, `Ctrl+Shift+I`, `Ctrl+Shift+J`), edición de texto y atajos configurables de Hiro.
  \--------------------------------------------------------------------------------

###### 3\. Arquitectura y módulos implementados (estado estable y testeado)

###### Modelo IR y Formatos Multijuego (.osu, .qua, .sm, .ssc)

- **src/core/model.ts** **:** `Chart` con `keyCount` (1–18), `metadata`, `difficulty?` (`hp`, `od`), `audioFile`, `backgroundFile?`, `videoFile?`, `videoOffsetMs?`, `timingPoints`, `svPoints`, `smTiming?` (`SmTimingData`), `breaks`, `bookmarks?`, `sections?` (`ChartSection[]`), `notes` (`rice`, `ln`, `roll`, `mine`, `lift` con tiempos en ms flotante en memoria, `fake?`, `warped?`, `hitSound?`, `sound?`), `original?` tipado por formato (`osu | qua | sm | ssc`), y helpers `chartFormat`, `isHoldNote`, `noteEnd`, `supportedNoteTypes`, `isNoteTypeSupported`.
- **src/core/formats/chartFormat.ts** **:** Enrutador unificado (`detectChartFormat`, `parseChartText`, `serializeChartText`, `resolvedChartIndex`).
- **src/core/formats/osu.ts** **:** `parseOsu` (rechaza mapas que no sean `Mode: 3`, parsea `Video`/`1` en `[Events]` con `parseVideo`) y `writeOsu` (preserva hitsounds, `LineSound`, breaks, SVs, secciones extra, video y `[Editor] Bookmarks:`, y soporta reemplazo y eliminación limpia del fondo en `[Events]` vía `mergeEventBackground`).
- **src/core/formats/qua.ts** **:** `parseQua` / `parseQuaWithReport` y `writeQua` con soporte completo de minas (`Type: Mine`), LNs, hitsounds/keysounds, SVs negativos/0x, `BPMDoesNotAffectScrollVelocity`, `HasScratchKey`, `SongPreviewTime` y actualización/eliminación de `BackgroundFile`.
- **src/core/formats/sm.ts** **:** Parser y escritor in-place de `.sm` y `.ssc` (`parseSmCharts`, `parseSmChartAt`, `writeSm`, `writeSsc`, `exportSmCharts`, `exportSscCharts`, `appendSmDifficulty`, `appendSscDifficulty`). Soporta múltiples dificultades por archivo, minas (`M`), rolls (`4...3`), lifts (`L`), fakes (`F`), videos desde `#BGCHANGES`/`#ANIMATIONS` convertidos a ms con el reloj de beats, reemplazo/eliminación de `#BACKGROUND`, y parchea por rangos exactos solo el bloque `#NOTES`/`#NOTEDATA` de la dificultad abierta preservando dificultades hermanas, comentarios y tags desconocidos. Incluye conversión in-memory reversible `.sm` → `.ssc` (`convertSmTextToSsc`, `convertSmChartToSsc`, `replaceSmExtensionWithSsc`).
- **src/core/smTiming.ts** **y** **src/core/smTimingEdit.ts** **(+** **smTimingEdit.test.ts** **):** Motor de reloj de beats y gimmicks de StepMania/Etterna (`#OFFSET`, `#BPMS`, `#TIMESIGNATURES`, `#STOPS`, `#DELAYS`, `#WARPS`, `#SCROLLS`, `#SPEEDS`, `#FAKES`, `#TICKCOUNTS`, `#COMBOS`, y _split-timing_ por dificultad en `.ssc`). Incluye `buildChartSvTrack` para Preview SV, marcadores visuales en playfield/minimapa, `isChartNoteUnjudgeable` y `addSmRangeFromSelection`.

###### Persistencia, Edición In-Place, Backups, Autoguardado, Gestión de BG, Metadata en Lote e Historial de Versiones

- **src/core/openMap.ts** **,** **src/core/saveMap.ts** **,** **src/core/backup.ts** **(+** **backupCleanup.test.ts** **),** **src/platform/tauriFs.ts** **,** **src-tauri/src/workspace.rs** **:** Edición in-place completa con guardado atómico (`.hiro-tmp` \+ re-parseo + `rename`), detección de conflictos externos sin mutar estado de React, copia `[original]` y rotación de máximo 10 backups para los 4 formatos (`.osu`, `.qua`, `.sm`, `.ssc`), indexados por `entryKey` (`mapPath#chartIndex` en archivos multi-chart). Resuelve `audioPath`, `backgroundPath` y `videoPath`, con soporte de `forceReadOnly` y `mediaOverride` para fuentes inmutables como osu!lazer.
- **Edición de metadata en lote ampliada (** **src/core/mapMeta.ts** **\+** **mapMeta.test.ts** **,** **src/ui/MapPanel.tsx** **,** **src/ui/BatchMetadataModal.tsx** **):**
- Desde **Editor (** **Inspector → Map → Apply metadata to set…** **)**: soporte multiformato (`.osu`, `.qua`, `.sm`, `.ssc`) sobre archivos hermanos de la carpeta, modos de tags (`Replace` / `Add` / `Remove`), propagación opcional de `HP` y `OD` en `.osu` y omisión automática de campos no soportados por cada formato, con backups atómicos.
- Desde **Library Explorer (** **BatchMetadataModal.tsx** **)**: selección múltiple de sets (`Ctrl+Click`, `Shift+Click`, toggle `Multi-select`, clic derecho en sets y en packs completos) para editar `Artist`, `Mapper`, `Source` y `Tags` (`Add` / `Remove` / `Replace`) en lote con progreso en vivo, deduplicación de `.sm`/`.ssc` multi-chart, omisión segura de `osu!lazer` y mapas sucios abiertos, y escritura agrupada de caché + fingerprints.
- **Gestión de imagen de fondo (BG) (** **src/core/mapBackground.ts** **\+** **mapBackground.test.ts** **,** **copy_background_into_map_dir** **):** Drag &amp; Drop de imágenes (`.jpg`, `.jpeg`, `.png`, `.webp`, `.bmp`) directamente sobre el editor en mapas editables, controles **Change…**, **Remove** y **Apply BG to all diffs** (`.osu`/`.qua`) en **Inspector → Settings → Current map**, con recarga reactiva y Undo/Redo.
- **Limpieza de backups antiguos:** Comandos Rust `scan_backup_cleanup` y `purge_old_backups` accesibles desde **Options (** **Ctrl+O** **) → Library &amp; Workspace → Backups** con selector de antigüedad, vista previa en vivo, confirmación inline y protección estricta de todas las copias `[original]`.
- **Conversión diferida** **.sm** **→** **.ssc** **:** Vive solo en memoria hasta guardar (`Ctrl+S` / _Save &amp; Exit_), manteniendo el `.sm` original intacto en disco.
- **src/core/versionHistory.ts** **(+ tests),** **src/ui/VersionHistoryModal.tsx** **:** Autoguardado configurable, historial de versiones con restauración reversible en Undo/Redo (conservando secciones) y vigilancia de cambios externos cada 4 s y al recuperar foco.
- **src/core/history.ts** **(+** **edit.test.ts** **):** Historial Undo/Redo ilimitado con coalescing de 600 ms (`mergeKey`), `breakMerge` al guardar y snapshots de editor (`EditorSnapshot<C> = { chart, selectedIds }`) mediante `commitChart` y `commitSelection`.
- **Reubicación de audio faltante (** **src/core/relocateAudio.ts** **,** **src/ui/MissingAudioModal.tsx** **,** **copy_audio_into_map_dir** **):** Flujo interactivo con Drag &amp; Drop y candidatos locales cuando falta el audio en un `.osu`, con opción de aplicar a dificultades hermanas.

###### Home, Librerías Externas (osu!stable / osu!lazer / Quaver / StepMania / Hiro), Importación, Creación y Rates

- **src-tauri/src/osu_db.rs** **,** **src-tauri/src/ext_db.rs** **,** **src-tauri/src/lazer_realm.rs** **,** **src-tauri/src/library.rs** **,** **src-tauri/src/lib.rs** **:**
    - Escáner ultrarrápido con `rusqlite` leyendo `osu!.db`, `quaver.db` y `Cache/cache.db`, lector binario puro de `client.realm` para `osu!lazer` (\~88 ms, cero lecturas de `.osu`, filtro de hard links de `osu!stable`), escáner paralelo multiformato de respaldo y **escáner nativo multiformato para Hiro Workspace** (`walk_hiro_workspace_dir`: indexa `.osu`, `.qua`, `.sm` y `.ssc` con deduplicación `.sm` ↔ `.ssc`).
    - Miniaturas híbridas (`read_osu_bt_thumbnail` \+ `resolve_map_background`), preview de audio (`resolve_map_audio_preview`), `open_in_file_manager` y borrado seguro de sets/dificultades.
- **Library Explorer (** **src/ui/LibraryView.tsx** **,** **src/platform/libraryScanner.ts** **):**
    - Navegación por packs, búsqueda y filtros por librería/keymode, ordenamiento persistido (`settings.librarySortBy`), previews independientes de set y dificultad (con fix de `Space` usando ref actualizado y `blur()` en botones para pausar/reanudar sin reiniciar la canción), multi-selección para edición de metadata en lote y acceso directo a **Rates…** en mapas `.osu`.
    - Caché en `library-cache.json` con detección automática de cambios externos por fingerprints, borrado optimista y escritura agrupada (`scheduleSaveLibraryCache`).
- **Importación (** **src-tauri/src/workspace.rs** **,** **src/core/importPackage.ts** **\+** **importPackage.test.ts** **):**
    - Librería integrada **Hiro Workspace** (`appDataDir()/maps`, protegida contra borrado) + destino por defecto configurable.
    - Importación y Drag &amp; Drop global de `.osu`, `.osz`, `.qp`, `.qua`, `.sm`, `.ssc` y `.zip` conservando los formatos nativos sin generar archivos `.osu` duplicados al importar paquetes `.zip`/`.qp` (tanto en `finalizeExtractedPackage` como en `indexImportedChartSource`), detección automática de priming MP3, registro en caché y foco automático en `LibraryView`.
    - **Creación de mapas nuevos y nuevas dificultades:**
- **Nuevo beatmapset (** **Ctrl+N** **,** **src/core/newChart.ts** **,** **src/ui/NewChartModal.tsx** **):** Soporta los 4 formatos (`.osu`, `.qua`, `.sm`, `.ssc`), Drag &amp; Drop de audio/fondo y lectura de tags ID3 en Rust.
- **Nueva dificultad dentro del beatmapset abierto (** **src/core/newDifficulty.ts** **\+** **newDifficulty.test.ts** **,** **src/ui/NewDifficultyModal.tsx** **):** Accesible desde `File ▾ → New difficulty…` e `Inspector → Map`. Soporta `.osu` y `.qua` (escritura atómica de archivo hermano vía `create_sibling_osu_difficulty`) y `.sm` / `.ssc` (anexo seguro de bloque `#NOTES`/`#NOTEDATA` con backups vía `appendSmDifficulty` / `appendSscDifficulty` y soporte de split-timing en `.ssc`), permitiendo elegir independientemente heredar timing, notas, ambas o ninguna (más SVs/gimmicks) y abrirla al instante.
- **Creador de Rates** **.osu** **\+** **.mp3** **(** **src-tauri/src/audio_rate.rs** **,** **src/core/rateChart.ts** **\+** **rateChart.test.ts** **,** **src/ui/RateCreatorModal.tsx** **):**

* Accesible desde **Editor** (`File ▾ → Create rates…`, `Inspector → Map`) y **Library Explorer** (panel derecho `Rates…` y clic derecho en dificultad/set `.osu`).
* Rango por defecto `1.00x – 1.20x` (paso `0.05x`), presets rápidos, rates personalizados libres (`0.25x – 3.00x`), preservación de `HP`/`OD` originales y toggle **Keep original pitch (WSOLA)** (pitch cambia por defecto estilo DT/HT).
* Backend Rust paralelo (`create_rate_audios_mp3`): decodifica el audio fuente una sola vez con `symphonia`, escala en paralelo con resampling cúbico Catmull-Rom o WSOLA offline, codifica a MP3 192 kbps (`mp3lame-encoder` con `set_to_write_vbr_tag(false)` y pre-compensación de 1105 samples de delay encode+decode para sincronización exacta &lt; 3 ms) y reutiliza MP3s ya existentes en la carpeta.

###### Sistema de Exportación Multiformato y Plantillas `.txt`

- **src/core/exportChart.ts** **(+** **exportChart.test.ts** **),** **src/core/templateExport.ts** **(+** **templateExport.test.ts** **),** **src/ui/ExportModal.tsx** **:** Exportación a `.osz`, `.qp`, `.zip` StepMania/Etterna (`.ssc` y `.sm` envueltos en carpeta), archivos sueltos y plantillas `.txt` personalizadas (JSON, CSV, Plain Text, Minimal) accesible desde Editor y Library Explorer.

###### Sistema de Plugins, Paleta de Comandos y Herramientas de Asistencia

- **Paleta de Comandos (** **Ctrl+Shift+P** **,** **src/core/commandPalette.ts** **\+** **commandPalette.test.ts** **,** **src/ui/CommandPalette.tsx** **):** Buscador rápido multi-token y fuzzy configurable en `Keybinds`, contextual por pantalla (Home, Library Explorer, Editor), con historial de comandos recientes (`hiro.recentCommands`), comandos inline en el Editor (`:mm:ss`, `1/X`, `rate X`), y acceso directo a todos los plugins habilitados (`Enter` abre su ventana flotante; `Shift+Enter` ejecuta de inmediato).
- **Sistema de Plugins (** **src/core/plugins/\*** **,** **src/platform/pluginStore.ts** **,** **pluginWorker.ts** **,** **src-tauri/src/plugins.rs** **,** **src/ui/PluginsPanel.tsx** **,** **PluginsModal.tsx** **):**
    - Panel lateral de catálogo a altura completa con navegación por teclado (`↑`/`↓` \+ `Enter`/`Shift+Enter`) y **ventanas flotantes movibles, colapsables y redimensionables** por plugin (`PluginFloatingWindow`) que sobreviven al cerrar el drawer lateral.
    - Plugins integrados activos: **SV Normalizer**, **SV Curve / Ramp Generator**, **SV Stutter &amp; Teleport Generator**, **SV Scale &amp; Cleanup**, **Waveform Lazymapper**, **Per-Column Density**, **Pattern Similarity Detector** y **Difficulty Calculator (SR)**, más plugins `.js` de usuario en Web Worker aislado.
- **Detector automático de BPM (** **src/core/bpmDetector.ts** **,** **src/ui/BpmDetectorSection.tsx** **)** y **Herramienta de Re-snap, Remapeo de BPM y Offset (** **src/core/resnap.ts** **,** **src/ui/ResnapSection.tsx** **)** integrados en `TimingPanel` y `SmTimingPanel`.

###### Audio, Volumen Circular, Hitsounds, Offsets, Videos, Waveform y Spectrogram

- **src/platform/player.ts** **,** **stretchWorklet.ts** **,** **clicks.ts** **,** **hitsoundBank.ts** **,** **metronome.ts** **,** **src/core/hitsounds.ts** **:** Reloj maestro Web Audio, 0.10x–3.00x con Keep Pitch (WSOLA), metrónomo, editor completo de Hitsounds estilo osu! (`HitsoundsSection.tsx` \+ `LineSound` \+ Kiai + importación local).
- **HUD Circular de Volumen (** **src/ui/VolumeOverlay.tsx** **)**, **Offsets de audio por librería/mapa + auto-priming MP3**, **Videos de fondo (** **src/ui/StageVideo.tsx** **)**.
- **Audio Visual excluyente (** **Off | Waveform | Spectrogram** **) en** **src/ui/WaveformSection.tsx** **:**
    - **Waveform (** **waveform.ts** **,** **waveformBuilder.ts** **,** **waveform.test.ts** **):** Mono simétrica Peak + RMS, modos RGB/Solid, Gain, Threshold, filtros LPF/BPF/HPF con Audition y presets.
    - **Spectrogram (** **src/core/spectrogram.ts** **\+** **spectrogram.test.ts** **,** **src/platform/spectrogramWorker.ts** **,** **spectrogramBuilder.ts** **,** **src/render/spectrogram.ts** **):** STFT (FFT Radix-2 + ventana Hann centrada) ejecutada bajo demanda en Web Worker y cacheada por `AudioBuffer`, renderizada a Hz nativos mediante tiles offscreen LRU (y soporte para Preview SV), con orientación izquierda = graves → derecha = agudos, escala Log/Lin, presets de rango Hz (Full/Bass/Melody/Treble), sliders Min/Max Hz, Gain/Contrast (dB), 5 paletas (Magma/Inferno/Viridis/Cyan/Grayscale) y opacidad.

    ###### Rendimiento, Opciones Globales (`Ctrl+O`), Playfield, Skins, Checks, Timing, Patrones, Secciones, Playtest y Referencia

- **Rendimiento y FPS (** **fps.ts** **,** **FpsOverlay.tsx** **,** **svEdit.ts** **,** **render/field.ts** **,** **Field.tsx** **,** **Minimap.tsx** **,** **ReferencePane.tsx** **,** **PlaytestPane.tsx** **):** Bucles `requestAnimationFrame` dedicados directamente a `player.timeMs()` en `Field`, `Minimap`, `PlaytestPane` y `ReferencePane` (con `timeOffsetMs` en el minimapa de referencia), sin re-renders de React por frame.
- **Opciones Globales (** **Ctrl+O** **,** **OptionsModal.tsx** **), Grilla con snaps de colores personalizables (** **snapColors.ts** **), toggle** **showTimingLines** **,** **fieldOpacity** **,** **Shift+Tab** **(** **toggleHidePlayfield** **),** **Tab** **(** **NOTES HIDDEN** **),** **Ctrl+↑/↓** **(** **nudgeNotesBySnap** **), caja de selección en vivo durante Play, Skins personalizadas (** **SkinsModal.tsx** **), Chart Checker (** **ChecksPanel.tsx** **), Timeline NPS + Bookmarks (** **TransportBar.tsx** **), Playtest integrado con modo Auto (** **Tab** **) y Mapa de Referencia multiformato (** **ReferencePane.tsx** **, fluido a Hz nativos y sin badges duplicadas).**
  \--------------------------------------------------------------------------------

###### 4\. Roadmap de features pendientes

- **En foco ahora:**
- **Rediseño completo de la UI + UI personalizable:** Revisión integral de la interfaz de Hiro (posición, orden y diseños visuales de barras, paneles y controles para mayor comodidad del mapper promedio) junto con personalización para redimensionar, plegar o reorganizar paneles y barras.
- **Mapeo colaborativo multijugador P2P (post-versión base):** Edición simultánea entre varios usuarios viendo sus cursores en vivo sin depender de un servidor central.
