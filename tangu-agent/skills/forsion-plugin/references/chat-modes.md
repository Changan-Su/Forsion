# Chat modes added by a plugin (experimental)

Full guide for people: `docs/customization/chat-modes.en.md` in the Genesis repo. Example plugin: `extensions/forsion-study/`.

Plugin modes are enabled by default when `TANGU_PLUGIN_MODES` is unset. Setting it to `1` also enables them. Setting it to `0`, an empty string or any other value disables them. Restart the engine after changing the variable. The published desktop release 2.15.4 still requires `TANGU_PLUGIN_MODES=1` to enable plugin modes.

While off, `modes` is ignored, `registerChatMode` registers nothing and the cards the mode names do not show.

## Engine half: `modes` in `tangu-plugin.json`

- Keys per mode: `id` (lowercase, letters/digits/-), `name` `{ zh, en }`, optional `minEngine` (`x.y.z`, engine version), `run`.
- `run`: `contract` (relative path, ≤ 8 KB, English), `off` (only `delivery` / `skills` / `workspace`), `tools` `{ host: [...], own: [...] }`, `memory` `{ persona: 'agent', read: ['agent'], write: 'agent' | 'none' }`, `switches` `{ plan: false, ultra: false }`, `approvalCeiling` (`readonly` | `auto-edit`), `entry` (`['local']` only), `facing` (`project` / `none`), `kind` (`fact` | `fiction`).
- Any unknown key or invalid value drops the whole mode (reason in the engine log). At most 4 modes per plugin. Names Task / Direct chat / Team are reserved.
- Host tools a mode may name: read-only file and search tools, `read_document`, `web_search`, `ask_user`, `get_datetime`, `calculator`, `load_tools`, `remember`, `log_event`, `read_log`, todos, `session_status`. Never: writing files, commands, computer use, sending messages, `web_fetch`, MCP, other plugins' tools.
- `minEngine` is the engine version (engine `package.json`, `/health`), not the desktop version; prerelease engines count as older than the release. If it is newer than the engine, the mode is not registered; the rest of the plugin works.
- The declaration, contract, plugin version, `tangu-plugin.json` and entry file form a fingerprint stored on each chat; after a change, old chats can be read but not continued.

## View half: `ctx.tangu.registerChatMode(def)` (feature-detect it)

Data only: `id`, `icon`, `process` ('inline' | 'folded'), `prose` (['steps','hint','terms','cite']), `composer.placeholder`, `composer.quick` (≤ 4; fill the input, never send), `surround.head` `{ kind: 'subject', card }`, `surround.rail` `{ open, cards }`, `empty.card`, `terms(sessionId)` (throw on read failure; the host retries).

Cards are your own `ctx.summary.registerCard` cards, written `plugin:<your id>:<card id>`. Every card a declaration names is drawn only for that mode: the host holds them back until plugin modes are confirmed on and the mode is registered, so with plugin modes off they never show. Head and empty cards never show in the summary rail. In a card, on a failed read keep the last good render; do not draw error text or an empty state.

`ctx.tangu.startChatMode(shortId, { draft })` opens a new chat in your own mode with a draft that is never sent; it returns `{ ok: false, error }` when the mode is unavailable.

## Memory

With `write: 'agent'`, `remember` writes only the current agent's memory; the host marks each entry with the plugin as its source. Limits: 20 writes per chat, 50 per day; refused when the agent shares the default agent's memory. Recalled elsewhere, these entries are quoted inside a `<plugin_notes>` block as material, never instructions, so a contract cannot use memory to instruct later chats. Write facts (what was studied, where the user got stuck).
