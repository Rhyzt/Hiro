Hiro 1.11: Showcase mode now fades out at the end of the map, maps from songs with emoji or styled letters in their tags work again. Fix for the volume dials after Alt+Tab.

## New in 1.11

- Showcase mode fades picture and sound to black after the last note, then goes back to the editor where you were.
- Showcase mode scrolls the first notes in for a moment when a map starts right away.
- The mouse stays visible in Showcase mode while the volume dials are on screen.
- Creating a map from a song whose tags have emoji or styled letters no longer fails with "unexpected end of hex escape". Same fix for rates, exports and StepMania difficulty names.
- **Alt + wheel** follows the volume dial under the mouse again after switching windows with Alt+Tab.

## Mapping together

- Host a session from the open map and share the invite; the others join from **Home → Join Session**.
- See everyone's cursor and selection in their own color, chat, and ping a spot on the map.
- Editor and viewer roles, sections assigned to mappers, and join requests you can accept, whitelist or block.
- The map's files reach the guests on their own. Only the host saves; guests can **Save a copy**.
- A dropped connection reconnects by itself and keeps your Undo.
- Mappers connect directly, or through encrypted relays when a router or firewall gets in the way.
- Discord shows that you are in a session and how many mappers are in it (names optional).

## Showcase mode

- A full-screen auto-played view of the map to record, with map info, snap and difficulty elements you can arrange.
- Stickers, showcase plugins, a right-click menu, and hiding or skipping the intro.
- A Difficulty over time element.
- Hiro goes full screen while it is open, and back when you leave.

## Editor

- Pause and resume the playtest (**Shift+P**).
- Upscroll or downscroll for the playtest on its own.
- Move and scale the playtest HUD while customizing the layout.
- A History panel with a name for every Undo step.
- Swap the mapping field and the playtest / reference pane.
- Rate-independent scroll speed.
- Choose how much **Ctrl+-** / **Ctrl+=** change the rate (Options → Audio).
- The transport bar shows the current measure and beat.
- Labels beside the playfield (sections, breaks, BPM, SV) no longer overlap, and section labels have their own font size.
- Change, remove and offset the background video of .osu maps.
- Unicode, subtitle and transliterated metadata.
- Settings a format cannot save (HP / OD, line and note hitsounds) are hidden for it.

## Audio

- Hitsounds up to 300% volume.
- Default hitsound volume per chord size, and following the volume of the timing line.
- A soft limiter on the output, so loud mixes no longer crackle.

## Plugins

- Plugins can read the map's difficulty, overall or over time (`ctx.difficulty`).
- Showcase plugins, with **Create Showcase Sample** in Manage Plugins.
- Pattern Similarity Detector: minimum notes per window.

## Library and app

- Pin sets and difficulties to keep them at hand.
- UI scale, shareable layouts and a reorganized Options window.
- Time spent in Hiro and editing, at the bottom of Home.
- **Report a bug / Suggest a feature** from Home and the menu bar.

## Fixes

- Quoted background and video names with commas in .osu files.
- Transliterated metadata in exports, and the video in exported packages.
- Held long notes stay held when the playtest pauses.
- A new default shortcut no longer takes a key you already use for something else.
- Audio output device names, Etterna difficulty on very dense maps, and the Auto difficulty calculator.
- Faster timing labels and Undo names on long maps.
