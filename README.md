<p align="center">
    <img src="src/assets/hiro-icon.svg" alt="Hiro" width="96" />
</p>

<h1 align="center">Hiro</h1>

<p align="center">
    A multi-format chart editor for vertical scrolling rhythm games:
    <b>osu!mania</b>, <b>Quaver</b> and <b>StepMania / Etterna</b>.
</p>

---

## Features

- **Four formats:** edit `.osu`, `.qua`, `.sm` and `.ssc` in place, gimmicks included.
- **Your libraries:** browse osu!stable, osu!lazer, Quaver and StepMania / Etterna.
- **Safe saving:** atomic saves, backups, version history and autosave.
- **Timing tools:** BPM detection, re-snap, offset and SV tools.
- **Audio:** 0.10x–3.00x playback, waveform, spectrogram and hitsound editor.
- **Testing:** built-in playtest, side-by-side reference chart and chart checker.
- **Difficulty calculators:** osu!mania, Quaver, Etterna (MinaCalc) and Sunny's Star Rating.
- **Creating:** new charts and difficulties, rate packs and multi-format export.
- **Mapping together:** edit the same chart live with up to 10 mappers, with
  their cursors, selections, chat and pings. No account or server needed.
- **Workflow:** command palette, custom keybinds, skins and plugins.

## Download

Download the installer (`Hiro_<version>_x64-setup.exe`) from the
[Releases](https://github.com/Rhyzt/Hiro/releases) page.

- Windows 10 or 11, 64-bit.
- The installer is not code-signed yet, so Windows SmartScreen may warn about
  an unknown publisher. Choose **More info → Run anyway** to continue.
- After installing, Hiro updates itself when a new version is out.

## Mapping together

The host opens a map and shares an invite (`HIRO2-…`); the others paste it
in **Home → Join Session**. Everyone in a session needs the same Hiro
version.

- **Peer to peer:** mappers connect directly to the host's computer, with
  [iroh](https://iroh.computer). When a direct connection is not possible
  (strict routers or firewalls), the traffic goes through n0's public relay
  servers, encrypted end to end.
- **What others see:** the mappers in a session see your collab name,
  picture and color, and can see your IP address. The relays see your IP
  address too, but not what you send.
- **Firewall:** the first time you host or join, Windows may ask whether
  Hiro may use the network. Allowing it lets direct connections work; if it
  is blocked, Hiro falls back to the relays, which can be slower.
- **Files:** the host's map files (audio, background, video, hitsounds) are
  downloaded to a session folder. Only the host saves the map; guests can
  **Save a copy** to their Workspace.

## Building from source

Requirements:

- Windows 10 or 11, 64-bit
- [Node.js](https://nodejs.org) 20.19+ or 22.12+
- [Rust](https://rustup.rs) (stable, MSVC toolchain)
- Visual Studio Build Tools with **Desktop development with C++** (MinaCalc
  and LAME are compiled from C/C++)
- [LLVM](https://github.com/llvm/llvm-project/releases) (`libclang`, used to
  generate the MinaCalc bindings)
- [Git](https://git-scm.com) (the MinaCalc build applies a patch with
  `git apply`)

```sh
npm install
npm run tauri dev       # run Hiro in development mode
npm run tauri build     # build the installer (src-tauri/target/release/bundle/nsis)
npm test                # frontend unit tests
cargo test --manifest-path src-tauri/Cargo.toml   # backend tests
```

## License

[MIT License](LICENSE).
Third-party components and
the two source files under other terms are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Credits

- [osu!](https://github.com/ppy/osu) by ppy, for the osu!mania difficulty
  algorithm.
- [Quaver](https://github.com/Quaver/Quaver.API), for its difficulty
  algorithm.
- [Etterna](https://github.com/etternagame/etterna), for MinaCalc, used
  through [minacalc-rs](https://github.com/Glubus/minacalc-rs).
- [[Crz]sunnyxxy](https://github.com/sunnyxxy/Star-Rating-Rebirth), for
  Star-Rating-Rebirth.

Hiro is an independent project and is not affiliated with or endorsed by
osu!, Quaver, StepMania or Etterna.
