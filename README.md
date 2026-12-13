# Factorio Achievement Fix

[![CI](https://github.com/dazzo31/factorio-achievement-fix/actions/workflows/ci.yml/badge.svg)](https://github.com/dazzo31/factorio-achievement-fix/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)

Re-enables achievements in **Factorio 2.0.x (Space Age)** saves after console commands were used.

When you run a `/c` command, Factorio permanently disables achievements for that save and shows a warning on the achievements screen. This tool removes that flag from the save file. **Verified working in-game on Factorio 2.0.x Space Age saves (July 2026).**

## Usage

Requires [Node.js](https://nodejs.org/) 20 or newer (tested on v22/v26).

```
npm ci --ignore-scripts
node fix.mjs <SaveName>              # save in %APPDATA%\Factorio\saves
node fix.mjs path\to\mysave.zip      # or an explicit path
node fix.mjs <SaveName> --check      # inspect only, change nothing
```

## Testing

```
npm test
```

The tool never modifies the original save. It writes a new save named `<SaveName>-fixed.zip` next to the original. Load `<SaveName>-fixed` in Factorio and check the achievements screen — the "achievements disabled" warning should be gone.

## How it works

A Factorio save zip contains the map as `level.dat0..N` chunks — a single serialized stream, zlib-compressed per chunk, split at 1 MB boundaries. Near the end of that stream is a player-flags structure marked by the bytes `50 46` ("PF") followed by a fixed header:

```
... [flag] 00 [??] [tick u64 LE] ff ff ff ff ff ff ff ff ff ff ff ff ff ff ff ff  50 46 ...
     PF-27          PF-24                                                          marker
```

| Field | Offset (from `PF`) | Clean value | After a command |
|---|---|---|---|
| command-used flag | −27 (1 byte) | `00` | `01` |
| last-command tick | −24 (u64 LE) | `ff ff ff ff ff ff ff ff` (never) | tick number |

The tool locates the structure (scanning chunks from the last one backwards, so it's fast), sets the flag back to `00` and the tick back to "never", recompresses the chunk, and rezips the save.

The command *history* entries stored elsewhere in the save (`command-ran`, `command-will-disable-achievements`, ...) are just a log and are left untouched — the game only checks the flag.

### How the flag was found

Older tools searched for the `command-ran` string and patched bytes near it, which stopped working in newer 2.0.x builds. This flag location was instead found **empirically**:

1. Create a fresh save (`clean`), save immediately.
2. Load it, run a single `/c game.player.print("x")`, save again (`dirty`).
3. Diff the two saves' decompressed level.dat streams with insertion-aware alignment (the command chat-log entries are variable-length insertions that shift all later offsets, so a naive positional diff only shows noise).
4. After filtering tick counters, RNG state, and fluid-simulation noise, the only meaningful state change was the flag byte + tick field before the `PF` marker.

If a future Factorio version changes the format, the same clean/dirty differential method can be repeated to re-locate the flag.

## Troubleshooting

| Message | Meaning |
|---|---|
| `Save is already clean` | Achievements are not disabled in this save — nothing to do. |
| `PF structure not found` | Save format changed (or not a 2.0.x save). Open an issue with your Factorio version. |
| `unexpected flag value` | Structure layout changed — open an issue rather than force-patching. |
| `structure spans a chunk boundary` | Rare 1-in-a-million chunk split placement. Open an issue. |

## Acknowledgments

- [0x796935/factorio-achievement-restore](https://github.com/0x796935/factorio-achievement-restore) and the research of u/KimJonhUnsSon on [Reddit](https://www.reddit.com/r/factorio/comments/rlprxh/text_tutorial_for_reenabling_achievements_after/) — the prior art this project started from.

## Disclaimer

Not affiliated with or supported by Wube Software. Use at your own risk and keep a backup of your original save (the tool never touches it, but still).

## License

GNU General Public License v3.0 — see [LICENSE](LICENSE).
