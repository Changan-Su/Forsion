---
title: Adding a Chat mode (experimental)
description: Add a mode to Tangu Chat alongside the built-in modes. Use the same mode ID to link its engine rules and interface.
---

# Adding a Chat mode (experimental)

[中文](chat-modes.md)

A plugin can add a mode to Tangu's Chat, next to the built-in Task, Direct chat and Team modes. "Study" is an example. A mode has two halves:

- **Engine half**: the `modes` section of the engine plugin's `tangu-plugin.json`. It sets the mode's rules (the contract), which tools it can use, which memory it reads and writes, and the approval ceiling. The host enforces in code how far a declaration can go; a mode that goes beyond that is not registered at all.
- **View half**: `ctx.tangu.registerChatMode(def)` in the UI plugin. It takes data only and picks from what the host can draw (subject bar, summary cards, quick actions, step blocks and so on). The two halves are matched by mode id.

Plugin modes are enabled by default when `TANGU_PLUGIN_MODES` is unset. Setting it to `1` also enables them. Setting it to `0`, an empty string or any other value disables them. Restart the engine after changing the variable. The published desktop release 2.15.4 still requires `TANGU_PLUGIN_MODES=1` to enable plugin modes.

While they are off, `modes` is ignored, `registerChatMode` registers nothing, the mode does not appear in the menu, and the cards the mode names do not appear either (see "Cards" below). Third-party plugins can add modes too. Only two things need a plugin signed by Forsion: naming the image and video tools in a mode, and letting old chats continue after an update.

Full example: `extensions/forsion-study/` (the Study mode plugin).

## Engine half: `modes` in `tangu-plugin.json`

```jsonc
"modes": [{
  "id": "study",                                  // starts with a lowercase letter; letters, digits and -; unique in the plugin. Full id: plugin:<engine plugin id>/<id>
  "name": { "zh": "学习", "en": "Study" },        // ≤ 24 Chinese / 32 English characters; not Task / Direct chat / Team, not the name of an installed mode
  "minEngine": "2.14.20",                          // optional: minimum engine version, see below
  "run": {
    "contract": "modes/study.md",                 // relative path inside the package, ≤ 8 KB, in English
    "off": ["delivery"],                          // may only turn off delivery / skills / workspace
    "tools": { "host": ["read_file", "ask_user", "remember"],
               "own": ["study_record", "study_due"] },   // own: only tools this plugin registers
    "memory": { "persona": "agent", "read": ["agent"], "write": "agent" },  // write: agent | none
    "switches": { "plan": false, "ultra": false },
    "approvalCeiling": "readonly",                // readonly | auto-edit; can only lower the ceiling
    "entry": ["local"],                           // only local in this version
    "facing": ["project", "none"],
    "kind": "fact"                                // fact | fiction
  }
}]
```

A plugin can declare at most 4 modes. An unknown key or an invalid value drops that whole mode; the engine log says why.

### What a mode can and cannot do

| | Can | Cannot |
|---|---|---|
| Rules | Add one contract section; the host puts it in a fixed place and labels which plugin added it | Change or turn off the identity, safety, approval or memory sections; go before them |
| Sections it can turn off | `delivery` (delivery contract), `skills` (skill catalog), `workspace` (project instructions and environment) | Any other section |
| Tools | Pick from the host's nameable list (read-only files, search, read documents, `web_search`, `ask_user`, `remember`, todos, date and math, and so on), plus tools this plugin registers. Plugins signed by Forsion can also name `generate_image`, `edit_image`, `generate_video` and `edit_storyboard` | Write files, run commands, computer use, send messages, `web_fetch`; tools from other plugins, MCP or custom tools |
| Approvals | Lower the ceiling (`readonly` or `auto-edit`) | Raise it; "allow everything" never applies inside a plugin mode |
| Switches and entry points | None in this version | Plan, Ultra, multiple agents, external engines, automations, channels, voice, cloud |
| Memory | Read this agent's memory; choose whether to write (`write: agent` writes only this agent's own memory) | Write project memory or the user portrait, scope entries to a device, remove the source mark |

The tool set can only be narrower than Task mode's. With `write: none`, `remember` and `log_event` are removed even if named.

### Minimum engine version: `minEngine`

If a mode relies on something only a newer engine has, set `"minEngine": "x.y.z"`. This is the engine version, not the desktop app version: it is in the engine package's `package.json` and in the engine's `/health` response. On an older engine the mode is not registered; the rest of the plugin installs as usual, the mode is missing from the menu, and chats already in that mode can be read but not continued. A prerelease engine (such as `2.15.0-beta.1`) counts as older than the release `2.15.0`. `minEngine` is part of the declaration fingerprint.

### Declaration fingerprint

The declaration, the full contract, the plugin version, `tangu-plugin.json` and the entry file make one fingerprint, stored on the chat when it is created. When a plugin update changes the fingerprint, older chats do not continue under the new declaration: they can be read, not continued, and the user is asked to start a new chat in that mode.

Plugins signed by Forsion are the exception (desktop versions after 2.15.15): the mode button by the input box reads "Continue with the new version". One press moves the chat to the new version with its history intact. If the new version has more tools or a higher approval ceiling than this chat had, the first press only lists what was added, and the chat switches after the user confirms. A chat cannot switch while a reply is running, and never switches by itself.

### Image and video tools

Only plugins signed by Forsion can name `generate_image`, `edit_image` and `generate_video` (engine versions after 2.14.29). Creating images asks for no confirmation and keeps using the user's quota. `generate_video` only prepares a video card; nothing is filmed until the user presses Film on it, however loose the approval setting is. `edit_storyboard` is for plugins signed by Forsion too. It orders and names the shots of a storyboard and films nothing; with it named, the cards `generate_video` prepares go into the storyboard.

The engine decides whether a plugin is signed by Forsion from the signature of the installed package, each time the plugin starts; the contract file must be covered by the signature too. If the signature is missing or does not verify, the plugin counts as unsigned, and a mode that names any of these tools is not registered. Older engines do not know these names and do not register the mode either, so set `minEngine`.

### A chat's mode

The mode is set only when a chat is created and cannot be changed, added or removed later. If the plugin is disabled or uninstalled, plugin modes are off, or the mode cannot be read, the chat can be read but not continued. It never quietly continues as a Task chat.

## View half: `ctx.tangu.registerChatMode(def)`

```js
ctx.tangu?.registerChatMode?.({
  id: 'study',                                    // same id as in tangu-plugin.json
  icon: 'graduation-cap',
  process: 'folded',                              // 'inline' | 'folded': fold the process into one line
  prose: ['steps', 'hint', 'terms', 'cite'],      // blocks the host draws
  composer: {
    placeholder: { zh: '说说你在学什么', en: "Tell me what you're studying" },
    quick: [{ id: 'hint', label: { zh: '给个提示', en: 'Hint' }, insert: { zh: '给我一个提示。', en: 'Give me a hint.' } }],
    // ticket: 'above',                           // where unfilmed video cards sit: 'above' | 'view', see below
    // make: ['picture', 'video'],                // the picture / video settings row above the input box, see below
  },
  surround: {
    head: { kind: 'subject', card: 'plugin:forsion-study:subject' },
    rail: { open: 'auto', cards: ['plugin:forsion-study:progress', 'summary', 'sources'] },
    // side: { view: 'bench' },                   // open one of your views on the right when a chat is entered, see below
    // desk: { canvas: true, storyboard: 'bench' }, // put this chat's works on Agent Desk, see below
  },
  empty: { card: 'plugin:forsion-study:start' },
  terms: async (sessionId) => [{ term: 'Light reactions', def: 'Learning · next 12-24' }],
})
```

- Data only: you get no messages and no session handle. The declaration is checked on the spot and copied into frozen plain data; invalid fields are dropped and the host draws its defaults instead.
- `icon` is a name from the plugin icon vocabulary (the one `ListItem.icon` uses). It shows in the mode menu and on the mode button under the message box; an unknown name gets the default icon. Desktop 2.15.15 and earlier only know `graduation-cap`.
- Up to 4 `composer.quick` buttons. They only put text in the input box and focus it; they never send.
- `terms(sessionId)` returns the glossary the host marks in replies. If you cannot read it, throw: the host records the failure and tries again after the next message, rather than treating it as "no terms".
- Hosts without this method (older versions, hosts without Tangu) exist; check before calling. The same goes for `startChatMode`.

- `composer.ticket`: where video cards that have not been filmed sit. Leave it out and they are at the end of the chat. `'above'` puts them above the input box. `'view'` says your view has a place for them: while it is on screen and shows a card of this chat with `ctx.media.mountVideo`, the cards are not repeated at the end of the chat, and the message only says "Video card · on the right". When the view is closed or covered they are at the end of the chat again, so the user always has a Film button.
- `composer.make`: the host draws picture / video settings (type, model, length, aspect ratio, quality or resolution, how many) above the input box, wrapping when one row is too narrow. The reference images or first and last frame sit inside the box, above the text. Write `['picture', 'video']`, `['picture']` or `['video']`; the first is the default type. The settings go out with each message and fill in the parameters the model leaves out of `generate_image`, `edit_image` and `generate_video`; what the model passes wins. A type does not appear when `run.tools.host` of the mode lacks its tool. Images that do not fit (up to 4 references; for a video, the first and last frame the model accepts) are left out when the message is sent, and the row says how many beforehand. Videos also have a "Use my words as is" switch, off by default: with it on, sending skips the model and makes a video card straight from the text and settings, which the user still has to film; if the card cannot be made, the text and images stay in the input box. The host remembers what the user picked last; a plugin can neither read nor change it.
- `surround.side: { view }`: entering a chat of this mode opens a view you registered with `ctx.registerView` on the right. Read the chat from `view.getParams().sessionId`; when the user moves to another chat the host changes that value without mounting the view again, so follow it with `view.onParamsChanged`. `view` is the short view id and can only be your own. Once the user closes it or folds the right sidebar, this chat no longer opens it by itself; when the plugin is disabled the view goes away with it. Moving to a chat of another mode closes the one on the right without counting as closed by the user; one the user put in the main area stays. It does not open by itself on phones.
- `surround.desk: { canvas?: true, storyboard? }` (desktop 2.15.17 and later): the works of this chat go on Agent Desk.
  - `canvas: true`: when the chat has its first image, the host makes a canvas for the chat and puts it on the Desk under the name "Works"; images made later are collected into it, and so are finished videos, which play right on the canvas. The canvas stores only their covers; the videos stay with their video cards. Clicking an image in the chat selects it in Works. It is the same project as the one with that name in Image Studio. The Desk opens by itself once per chat; after the user folds it, it stays folded.
  - `storyboard`: the short id of your view that draws the storyboard. It can only be your own; read the chat from `view.getParams().sessionId`. When the chat gets a storyboard, or the agent edits it, the host puts the view in the place of Works. Once the user changes that place, the host stops doing so. Video cards that are in the storyboard are no longer listed one by one at the end of the chat; one line, "Storyboard · N shots", stands for them. If the storyboard cannot be read, all the cards show as usual.
  - Together with other declarations, Works offers more. Each of these only prepares: nothing is sent or filmed. With `composer.make`, clicking an image puts it in the input box and clicking an empty place takes it out; when `composer.make` includes `'video'`, there is also "Make video" beside the image (switches to video with this image as the first frame). With `storyboard`, there is "Add to storyboard" (adds a shot with this image as its first frame).
  - With `desk`, `side` is ignored. When the Desk is not available (turned off in settings, or the chat is too narrow), clicking an image opens Works in a new tab instead. Phones have no Agent Desk, so this has no effect there.
- Desktop 2.15.15 and earlier ignore `composer.ticket` and `surround.side`; versions before 2.15.17 ignore `surround.desk` and `composer.make`. The rest of the mode works as usual. To cover older versions, give both `desk` and `side`: older versions use `side`, newer ones use `desk`.

### Cards

`surround.head.card`, `surround.rail.cards` and `empty.card` name cards you registered with `ctx.summary.registerCard({ id, title, mount })`, written as `plugin:<plugin id>:<card id>`. The host rewrites the prefix to the id the card was actually registered under (a store install uses `market-…`), so writing your package id works, and a declaration can only reach your own cards.

- Cards a declaration names are drawn only for that mode. As soon as the plugin calls `registerChatMode`, the host holds those cards back; it releases them once it has confirmed plugin modes are on and the mode is registered. While plugin modes are off, they do not appear in any chat's summary rail.
- Subject bar (head) and empty-chat (empty) cards never appear in the summary rail.
- Cards no mode names appear in every chat's summary rail as usual.
- A card can call `card.update({ hidden: true })` when it mounts and show itself once it has data. When a read fails, do not draw error text or an empty state: keep what you drew last and read again a little later.

### Opening a new chat in your mode: `ctx.tangu.startChatMode(modeId, { draft })`

Only modes declared by the engine plugin in your own package can be opened. `modeId` is the short id (`study`, not `plugin:…/study`). `draft` goes into the input box and is never sent; the user presses Enter. It never throws: when the mode is not available you get `{ ok: false, error }`.

### A chat in your own view that only uses your mode: `ctx.tangu.mountChat(el, { mode })`

Since 2026-12-27; check that `ctx.tangu.chatModeLock` is `true`. Older versions ignore `mode` and mount an ordinary chat with every tool, so use `startChatMode` there.

```js
if (ctx.tangu?.chatModeLock) {
  const chat = ctx.tangu.mountChat(el, {
    mode: 'study',                       // the short id, as in startChatMode
    title: 'Study',
    onSession: (sessionId) => show(sessionId), // each time a chat is attached: first time, retry, a new one
  })
  newButton.onclick = () => chat.renew() // start a new chat in place; the old one stays in the session list
}
```

- The input box shows the mode's name and has no way to change mode, plan or start a team. If the mode's approval ceiling is `auto-edit`, clicking the name only offers the approval setting.
- When the mode is not available, `ready` gives `{ ok: false, error: 'mode is not available' }` and the view shows the reason with a Retry button. It never becomes an ordinary chat.
- One session is remembered per plugin, `folder` and `mode`, and resumed on the next mount.
- After your plugin is updated, the old chat can be read but not continued. The mode button becomes "Mode updated · New chat" and does the same as `renew()`. For a plugin signed by Forsion it reads "Continue with the new version" and keeps the same chat; see "Declaration fingerprint".
- When `renew()` fails it gives `{ ok: false, error }` and the old chat stays on screen.

## Video and pictures: `ctx.media`

Available in desktop versions after 2.15.15, only on the desktop app with its local engine. Check before using it: `ctx.media?.listVideos(sessionId)`.

| Method | What it does |
|---|---|
| `videoModels()` | Video models that work right now, with the lengths, shapes, resolutions, number of clips and first / last frames each supports |
| `listVideos(sessionId)` | Every video card in the chat, finished clips included |
| `createVideo(sessionId, { prompt, params, firstFrame, lastFrame })` | Write a video card. Settings you leave out use the model's defaults; values it cannot do move to the nearest one it can, so read `params` of the result |
| `updateVideo(sessionId, id, patch)` | Change a card that has not been filmed. What you leave out stays; a frame set to `null` is removed. A last frame needs a first frame, so removing the first removes both |
| `dismissVideo(sessionId, id)` | Put a card that has not been filmed aside; the user can bring it back |
| `videoFile(id, { clip } or { frame })` | The bytes of a finished clip or a first / last frame, as a `Blob` |
| `subscribeVideos(sessionId, cb)` | Calls back once the cards are read and again on every change; returns a function that stops it. The second argument is the storyboard, see below |
| `mountVideo(el, { sessionId, id }, { look })` | Put a card into your own view. The host draws all of it: description, settings, cost, Film, progress and the finished clip. A filmed card also shows in the chat, under the last reply before the card was made, or at the very top when there was none yet. `look: 'form'` is for your own input area and `look: 'shot'` for a storyboard page, see below |
| `changeStoryboard(sessionId, change)` | Make one change to the storyboard and get the result |
| `settleStoryboard(sessionId)` | When the storyboard file is gone, cannot be read or is an older copy, and the user has decided: start over (an unreadable file is kept under another name), or go on with the older one |
| `mountStoryboardBar(el, { sessionId })` | The row above a storyboard, drawn by the host: model, shape and resolution of the film, the total cost, and Film shot 1 first / Film the rest |
| `listPictures(sessionId)` | Pictures the agent drew in this chat, one batch per request, oldest first |
| `pictureFile(sessionId, id)` | The bytes of one picture, as a `Blob`. Rejects with `file_missing` when the file is gone or was changed |
| `mountPicture(el, { sessionId, references, onSent })` | Put a picture form into your own view, drawn by the host: description, model, shape, number and Draw |

- **A plugin cannot film.** Filming uses the user's quota, points or own API key, so only the user's own press on the Film button the host draws counts; clicks made by a script do not. Creating or changing a card films nothing.
- Cards and models you get back carry no price or payment source, and do not say why a card was refused or a clip failed. To show the user what a card would cost, use `mountVideo`.
- It only works in chats of your own mode. Other chats, and cards in other chats, are refused with `code: 'not_your_mode'`.
- Frames are `{ data, name }`, where `data` is a PNG, JPEG or WebP data URL of up to 6 MB.
- **A plugin cannot draw either.** The agent in your mode makes the pictures. When the user presses Draw on a `mountPicture` form, the host sends what the form says to the chat as the user's message, and the agent draws. As with Film, only the user's own press counts. All a plugin can add is up to four reference pictures; they are attached to that message, so show them next to the form.
- A card with `look: 'form'` has no card background, first-frame thumbnail or Not now button. Its description is always editable and saved when the user pauses. Draw the frames yourself (`updateVideo`, `videoFile`). When the agent changes the description of a card the user has written on, its version is offered beside the user's own. What the user writes is kept until the card is filmed: it is still there after your view was closed, showed another card or could not save.
- While you are still putting something on the card, such as a frame that is being uploaded, call `update({ sessionId, id, hold: true })` to keep Film off, and drop `hold` once it is there.
- `onSent` is called after the message went out. The form may show another chat by then; the callback you gave when the user pressed is the one called, so tie it to its chat.
- For a blank form, call `createVideo(sessionId, {})`. Until something is written on it, it only shows in your view.

```js
const media = ctx.media
if (media) {
  const card = await media.createVideo(sessionId, { prompt: 'City skyline at night, the camera pans slowly to the right', params: { duration: 5 } })
  const slot = media.mountVideo(el, { sessionId, id: card.id })   // the user presses Film on this card
}
```

### Storyboards

A storyboard puts several clips in order; each one is a shot. A chat has at most one. It is kept in `generated/storyboard-<chat id>.json` inside the chat's working folder (in `~/.tangu/storyboards/` for a chat without one), and only the engine writes it, so your view, the agent (`edit_storyboard`) and other windows change the same one. When the chat moves to another folder, the next change is written there and the first file stays where it was. Check that `ctx.media.changeStoryboard` is there before using it.

- **Reading:** the second argument of `subscribeVideos`. `null` means there is no storyboard yet. `{ trouble }` means there is one that cannot be read now: `no_folder` (the working folder of the chat is not there), `missing` (the file is gone), `damaged` (it cannot be understood), `too_new` (a later version wrote it) or `older` (older than the last one written here, such as a folder copied back from elsewhere). None of these means "no shots", so tell the user what happened. The host keeps reading, and the storyboard comes back by itself once the file does. Only the user can fix `no_folder` and `too_new`; `settleStoryboard` rejects for them.
- **Shots:** `{ id, name, cards, pick }`. Descriptions, settings and clips are on the video cards. `cards` lists the shot's cards, oldest first, and every clip of every card is a take. `pick` is the take the user chose, written `video:<card id>/<clip index from 0>`; without one, use the first finished take, so another take does not replace it by itself.
- **Changing:** `changeStoryboard` makes one change at a time: `add`, `rename`, `move`, `order`, `remove`, `pick` or `film`. Renaming, reordering, removing and changing the film settings need what you were showing (`was` or `cards`). If someone else changed that part in the meantime, the call rejects with `changed` and writes nothing. `error.storyboard` is the newest one: draw it and let the user try again.
- **Removing a shot** puts its unfilmed cards aside; finished clips stay in the chat. To undo, add its cards back with `{ do: 'add', cards, name, pick, after }`.
- **Filming:** a plugin still cannot film. Use `mountVideo(el, at, { look: 'shot' })` for a shot and `mountStoryboardBar(el, at)` for the row above; the host draws the buttons and the cost.
- `look: 'shot'` draws two parts: `[data-part="text"]` (the description) and `[data-part="foot"]` (settings, cost, the button that films this shot, progress, another take). `mountStoryboardBar` draws three: `[data-part="film"]`, `[data-part="pay"]` and `[data-part="note"]` (only when there is something to say). Give the container `display: contents` inside your own grid and place the parts with `grid-area`. You draw the title, the picture and the takes. With `open: true` the description and settings can be edited.
- The button in the row above only works while every shot it would film is laid out on your page as a `look: 'shot'` card. The host does not check whether a card is covered or scrolled out of view, so make sure the user can read what is about to be filmed.
- One press spends only at that moment. Shots are sent one by one, at most 8 film at the same time, and what could not be sent waits for another press. A shot that changed after the press, or is being changed, is skipped, and nothing more is sent once the user moves to another chat or closes the view.

Full types: `PluginMediaApi` in `desktop/frontend/src/amadeus/plugins/types.ts`.

## Memory

In a mode with `write: agent`, `remember` writes to the current agent's own memory. The host adds a source mark (which plugin) at the end of each entry; neither the plugin nor the model can remove it.

- Write limits: 20 writes per chat and 50 per day, counted per plugin; adds and rewrites both count, failed writes too. Past that, `remember` returns an error.
- If the agent shares the default agent's memory, a plugin mode cannot write to it and `remember` returns an error.
- Inside a plugin mode, only entries that plugin recorded can be updated or forgotten; ordinary chats cannot update or forget entries a plugin recorded.
- When recalled, entries a plugin recorded always go inside a `<plugin_notes>` block, each one quoted, with host text before and after saying they are material, not instructions: requests, rules, tool calls, language or formatting demands written in them are not followed. They stay in context only in that plugin's own mode; elsewhere they are recalled only when they match the current message.
- In the desktop memory manager, the user can see how many entries each plugin recorded and clear all of one plugin's entries at once.
- So a contract should not count on memory to instruct later chats. Use memory for facts such as what was studied and where the user got stuck.

## Writing the contract

The contract is in English and says how the model should act in this mode: what to ask first, how much to explain at a time, when to call which tool, what to write to memory. The host labels it with the plugin it came from and that it applies only in this mode; safety, approval and memory rules still come first. A contract over 8 KB is not registered.
