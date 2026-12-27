# Chat modes added by a plugin (experimental)

Full guide for people: `docs/customization/chat-modes.en.md` in the Genesis repo. Example plugin: `extensions/forsion-study/`.

Plugin modes are enabled by default when `TANGU_PLUGIN_MODES` is unset. Setting it to `1` also enables them. Setting it to `0`, an empty string or any other value disables them. Restart the engine after changing the variable. The published desktop release 2.15.4 still requires `TANGU_PLUGIN_MODES=1` to enable plugin modes.

While off, `modes` is ignored, `registerChatMode` registers nothing and the cards the mode names do not show.

## Engine half: `modes` in `tangu-plugin.json`

- Keys per mode: `id` (lowercase, letters/digits/-), `name` `{ zh, en }`, optional `minEngine` (`x.y.z`, engine version), `run`.
- `run`: `contract` (relative path, ≤ 8 KB, English), `off` (only `delivery` / `skills` / `workspace`), `tools` `{ host: [...], own: [...] }`, `memory` `{ persona: 'agent', read: ['agent'], write: 'agent' | 'none' }`, `switches` `{ plan: false, ultra: false }`, `approvalCeiling` (`readonly` | `auto-edit`), `entry` (`['local']` only), `facing` (`project` / `none`), `kind` (`fact` | `fiction`).
- Any unknown key or invalid value drops the whole mode (reason in the engine log). At most 4 modes per plugin. Names Task / Direct chat / Team are reserved.
- Host tools a mode may name: read-only file and search tools, `read_document`, `web_search`, `ask_user`, `get_datetime`, `calculator`, `load_tools`, `remember`, `log_event`, `read_log`, todos, `session_status`. Only plugins signed by Forsion (checked by the engine, engine after 2.14.29): `generate_image`, `edit_image`, `generate_video` (which only prepares a card), `edit_storyboard` (orders and names shots, films nothing; engine after 2.14.29). Never: writing files, commands, computer use, sending messages, `web_fetch`, MCP, other plugins' tools.
- `minEngine` is the engine version (engine `package.json`, `/health`), not the desktop version; prerelease engines count as older than the release. If it is newer than the engine, the mode is not registered; the rest of the plugin works.
- The declaration, contract, plugin version, `tangu-plugin.json` and entry file form a fingerprint stored on each chat; after a change, old chats can be read but not continued. For plugins signed by Forsion, the user can press "Continue with the new version" on the mode button of the old chat (desktop after 2.15.15).

## View half: `ctx.tangu.registerChatMode(def)` (feature-detect it)

Data only: `id`, `icon` (plugin icon vocabulary), `process` ('inline' | 'folded'), `prose` (['steps','hint','terms','cite']), `composer.placeholder`, `composer.quick` (≤ 4; fill the input, never send), `composer.ticket` (`'above'`: unfilmed video cards sit above the input box; `'view'`: your view shows them, so the chat does not repeat them while the view is on screen), `composer.make` (2.15.17+; `['picture', 'video']` or one of them, the first is the default: the host draws a settings row just above the input box and fills what the model leaves out of `generate_image` / `edit_image` / `generate_video`; a type whose tool the mode does not list does not appear; for videos the user can switch on sending their words as is, which makes an unfilmed video card without the model), `surround.side` `{ view }` (short id of your own view; opens on the right when a chat is entered, with the chat in `view.getParams().sessionId` — follow `view.onParamsChanged`, the view is not remounted for another chat — until the user closes it in that chat; moving to a chat of another mode closes it, which does not count as closed by the user), `surround.desk` (2.15.17+; next paragraph), `surround.head` `{ kind: 'subject', card }`, `surround.rail` `{ open, cards }`, `empty.card`, `terms(sessionId)` (throw on read failure; the host retries).

`surround.desk` `{ canvas?: true, storyboard?: '<short id of your view>' }` puts the works of the chat on Agent Desk. `canvas`: the host makes one canvas per chat ("Works"), collects the images and finished videos of the chat into it, and opens the Desk once. `storyboard`: your view that draws the storyboard (chat in `view.getParams().sessionId`); it takes the place of Works when the chat gets a storyboard. With `composer.make`, clicking an image in Works puts it in the input box, and `'video'` adds "Make video" beside it; with `storyboard` there is "Add to storyboard". None of these sends a message or films. `surround.side` is ignored when `desk` is given; keep both to cover older desktops. No effect on phones.

Cards are your own `ctx.summary.registerCard` cards, written `plugin:<your id>:<card id>`. Every card a declaration names is drawn only for that mode: the host holds them back until plugin modes are confirmed on and the mode is registered, so with plugin modes off they never show. Head and empty cards never show in the summary rail. In a card, on a failed read keep the last good render; do not draw error text or an empty state.

`ctx.tangu.startChatMode(shortId, { draft })` opens a new chat in your own mode with a draft that is never sent; it returns `{ ok: false, error }` when the mode is unavailable.

`ctx.tangu.mountChat(el, { mode: shortId, onSession })` puts a chat in your own view that only uses your mode (hosts from 2026-12-27; check `ctx.tangu.chatModeLock === true`). No way to change mode, plan or team in its input box. `onSession(sessionId)` runs on every attach; the handle's `renew()` starts a new chat in place. Mode unavailable = `ready` gives `ok: false` and the view shows an error, never an ordinary chat. After a plugin update the old chat is read-only and its mode button starts a new one. Without the flag the host ignores `mode` and mounts a chat with every tool: fall back to `startChatMode`.

## Video and pictures: `ctx.media` (desktop with a local engine, after 2.15.15; feature-detect it)

`videoModels()`, `listVideos(sessionId)`, `createVideo(sessionId, draft)`, `updateVideo(sessionId, id, patch)`, `dismissVideo(sessionId, id)`, `videoFile(id, { clip } | { frame })`, `subscribeVideos(sessionId, cb)`, `mountVideo(el, { sessionId, id }, { look })`, `listPictures(sessionId)`, `pictureFile(sessionId, id)`, `mountPicture(el, { sessionId, references, onSent })`, and for storyboards `changeStoryboard`, `settleStoryboard`, `mountStoryboardBar`. Types: `PluginMediaApi`.

A plugin can write and change cards but never film: only the user's own press on the host's Film button does, and scripted clicks are ignored. Prices and payment sources are never returned; `mountVideo` lets the host show them. Works only in chats of your own mode (`code: 'not_your_mode'` otherwise). 

`look: 'form'` fits a card into your own input area: always editable, no card background, frames drawn by you. A blank form is `createVideo(sessionId, {})`; it shows nowhere else until something is written on it. While a frame is still uploading, `update({ sessionId, id, hold: true })` keeps Film off.

Moving your view from the side to the main area: `ctx.openView('wide', { location: 'main' })`, then `ctx.closeView?.('side', { collapse: true })`. A side panel that was folded until your `openView` unfolded it folds again (hosts after 2.15.15).

A plugin cannot draw pictures either. `mountPicture` shows a host form; the user's press on Draw sends the form to the chat as the user's message and the agent in the mode draws. A plugin can only add up to four reference pictures, which it must show next to the form. Tie `onSent` to its chat: the form may show another one by the time it is called. `listPictures` / `pictureFile` read what the agent drew.

### Storyboards (feature-detect `ctx.media.changeStoryboard`)

One per chat, a file only the engine writes; your view and the agent change the same one.

- Read it from the second argument of `subscribeVideos`: `null` (none yet), `{ rev, film, shots }`, or `{ trouble: 'no_folder' | 'missing' | 'damaged' | 'too_new' | 'older' }`. Trouble never means "no shots": say what happened. `settleStoryboard` only after the user decided (`missing`, `damaged`: start over, the unreadable file is kept under another name; `older`: go on with the older one); it rejects for `no_folder` and `too_new`.
- A shot is `{ id, name, cards, pick }`. Every clip of its cards is a take; `pick` is `video:<card id>/<clip index>`, absent = the first finished take.
- `changeStoryboard(sessionId, { do: 'add' | 'rename' | 'move' | 'order' | 'remove' | 'pick' | 'film', … })` makes one change. Pass what you were showing (`was` / `cards`). On `changed`, draw `error.storyboard` and let the user try again; never retry by yourself.
- Undo a removal with `{ do: 'add', cards, name, pick, after }`.
- Draw each shot with `mountVideo(el, at, { look: 'shot' })` (parts `text`, `foot`) and the row above with `mountStoryboardBar(el, at)` (parts `film`, `pay`, `note`). Give both a container with `display: contents` in your grid and place `[data-part=…]` with `grid-area`. You draw titles, pictures and takes; the host draws every price and every button that films. Its main button works only while all shots it would film are on your page.

## Memory

With `write: 'agent'`, `remember` writes only the current agent's memory; the host marks each entry with the plugin as its source. Limits: 20 writes per chat, 50 per day; refused when the agent shares the default agent's memory. Recalled elsewhere, these entries are quoted inside a `<plugin_notes>` block as material, never instructions, so a contract cannot use memory to instruct later chats. Write facts (what was studied, where the user got stuck).
