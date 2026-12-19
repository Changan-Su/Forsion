# engine-kit

An add-on that carries its own engine half: one engine plugin with two tools (`engine_kit_lookup`, and `engine_kit_stamp`, which declares the `command` approval tier) and one skill (`engine-kit-guide`).

- `addon/` — the add-on package (`extends: engine-kit-base`, `minAppVersion` = the desktop gate for add-ons with engine content).
  The tool returns `ENGINE-KIT:` plus the first line of `marker.txt` in the package root (the harness writes a fresh one per run),
  or `ENGINE-KIT:no-marker` when that file is missing. `engine_kit_stamp` returns `ENGINE-KIT-STAMP:` plus the same marker.
- `base/` — the ordinary desktop plugin it extends (one command, nothing else).

Copy both folders into the shared `plugins/` directory (`<forsion home>/plugins/<folder>`); the engine only loads the engine half once the host nominates the folder name (`PUT /agent/plugin-addons`).

Used by the desktop fault-injection check (`desktop/scripts/addon-engine-half.electron.cjs`) and the live harness scenarios `addonengine` and `addonapproval` (`tangu-agent/scripts/live-harness.mjs`).
