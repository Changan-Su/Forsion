---
title: Plugin development
description: Write desktop plugins and engine plugins for Forsion: layout, list sources, approvals, host parts, cards and other extension points.
---
# Plugin development

For plugin authors. Installing plugins, bundles and the security model are covered in [Plugins](./plugins.md).

## Getting started

Plugins are written in JavaScript / TypeScript, with official type definitions and templates. The built-in "Forsion extension development" skill lets the agent scaffold a plugin, theme, Space or agent straight from the official templates; see [Skills](../agents/skills.md).

A plugin can add a mode to Tangu's Chat (experimental, enabled by default). For the declaration format, what a mode can and cannot do, and the memory rules, see [Adding a Chat mode](chat-modes.en.md). In its own mode a plugin can also prepare video cards, show a picture form and read finished clips and pictures with `ctx.media`; see "Video and pictures: `ctx.media`" on the same page.

Engine plugins can expose live, read-only external skills through `registerSkillProvider` without copying them into the user's skills directory. See the [external skill provider contract](plugin-skill-providers.en.md).

To link what your plugin produces with the native notes panel, use `ctx.app.openNote`: an Amadeus panel with the same `reuseKey` switches to the new note in place, and `activate:false` keeps the user's focus on the plugin panel. Combined with `split:"right"` / `split:"down"` on a Space's main-area entries, your plugin doesn't need to copy a document editor or chat interface into its own DOM.

```js
ctx.app.openNote(path, { reuseKey, activate })
```

A view your plugin draws needs motion: a new page, a result, a change in progress should each move a little. When, how, and an example to copy: [Motion](#motion-every-view-you-draw-needs-it-2026-12-24), below.

Lay plugin views out in native panels instead of drawing sidebars or bottom bars inside one view: lists in the left workspace (`registerListSource`), the subject in main, properties and inspectors on the right (or in an Extend View), and full-width content such as timelines, logs or consoles in the bottom panel (`layout.bottom` in a Space recipe, or `ctx.openView(id, { location: 'bottom' })`). A recipe's `layout.bottomSpan` picks the columns the bottom panel spans: `right` (default; main and right sidebar), `left`, `full` or `main` (main only). Older hosts and mobile have no bottom panel: check `ctx.viewLocations?.includes('bottom')` first and fall back to drawing it in the view. To switch layouts the way Coding Studio does (navigation on the left until a project is open, then the project's own content), swap your own views in place with `ctx.replaceView?.('nav', 'media')`. If it returns 0, don't fall back to `openView`: that would expand a panel the person collapsed. Swap back on the way out to the launcher, then call `ctx.closeView?.('timeline')` to close the bottom panel. Side panels work the same way: when one page doesn't need the right panel and only other pages show details there (like Penzor Cloud's overview), call `ctx.closeView?.('info', { collapse: true })` on that page. If the panel holds nothing but that view, it folds away (the view waits in the stash and comes back when the person reopens the panel or on your next `openView`) instead of showing an empty placeholder; with other views in the panel it closes as usual. If the panel was folded until your `openView` unfolded it, it folds again, unless the person has moved on to another view in it (hosts after 2.15.15). Older hosts ignore the option and leave the placeholder (2026-10-18+). To keep the navigation reachable at all times, mark it `"pinned": true` in the recipe (a pinned view: its panel always keeps one, it cannot be closed or dragged out of that panel). The same `replaceView('nav', 'media')` then leaves the navigation in place and opens `media` as a second tab beside it, in front; swapping back only removes `media`. The plugin code stays the same. To have people land on one view every time they enter the Space (like the built-in Home), set `"mainPage": true` on that item in the recipe's `layout.main` (the default main page, at most one). Switching to the Space, launching into it, or clicking its icon again while already in it then brings that view to the front, with other tabs kept behind it. Without it, the Space restores the way it was last left. Usually pair it with `"pinned": true`. Side-panel tabs show an icon only: give any view that shares a side panel with another an `icon` when registering it (a name from the plugin icon vocabulary, such as `list-view` or `image`), or the tabs all show the same generic icon. Jumping into and out of a project layout makes the host remount the main view. Keep temporary state that must survive that jump at module scope, and clear it only once the person has actually used it (not the first time it is handed to the UI). When closing a project, first clear whatever a new mount would reopen the project from (the view's params, the module's current item, the saved last-opened project — await the save), then tear down the UI and swap the layout.

The right panel follows the main view (2026-10-20+): it holds the Space's pinned views, the group the front main view brings along, and whatever the person opened there themselves. Give a view `rightCompanions` when you register it (an array of full view types, written the same way as in space.json: your own as `plugin:<plugin id>:<view id>`, host views by name such as `chat-panel`, `outline`, `tangu-details` or `workspace`). When that view comes to the front of the main area, the right panel switches to that group and its first entry comes to the front; switching away retires the entries the next group does not have. Opening another file in the same kind of view changes nothing, a collapsed right panel only has its stash updated and does not pop open, and a new tab does not count. A view without `rightCompanions` uses the recipe's `layout.right`, so when your Space opens a host note, chat or PDF (they bring their own groups), `layout.right` steps aside and comes back when you return to your view; mark an entry `"pinned": true` to keep it from stepping aside. Only views that can live in a side panel belong in a group: the main-area `chat`, the note editor and PDF are dropped, so ask for `chat-panel` to get a chat on the right (older recipes with `chat` in `layout.right` are opened as `chat-panel`). At most 4 entries; keep it to 3 or fewer. A group says what this kind of view usually needs; details and forms that open from one row belong in an Extend View. Views the person opens or drags into the right panel themselves are never closed by these rules. Older hosts ignore `rightCompanions`, so keep the right-panel views that matter in `layout.right` too. The left panel does not follow the main view: it belongs to the Space, and its first entry is usually the Space's workspace view, marked `"pinned": true`.

The left-sidebar list (`registerListSource`) can be hierarchical, drawn like the folders of the notes tree. Rows stay one flat array: give a row `parent` (the `key` of the row above it) and mark that row `kind: 'folder'`. Clicking a folder folds or unfolds it instead of calling `open()`; the host remembers which folders are open and unfolds the one holding the currently open row. Search shows matching rows flat, without folders. Static section headings (`group`) fold too. An action marked `primary` in `itemMenu(folder)` becomes the `+` button at the end of the row. To let people rearrange by dragging, mark rows `draggable: true` and add `'items'` to `drop.accepts`; `onDrop({ items }, { item, position })` then tells you which rows moved and whether they landed `before` or `after` a row or `into` a folder, and `canDrop` can refuse a spot by returning false. The host only draws the hint and never moves anything for you: update your own data, then notify the subscriber. Renaming in place works the same way: mark rows `renamable: true` and declare `rename(item, title)` on the source; the host owns the menu entry, the input and the keys (Enter commits, Escape cancels, F2 starts). Older hosts have none of these three. Check `ctx.listCapabilities` and keep emitting flat rows when it is missing, otherwise a folder shows up as an ordinary row.

```js
ctx.listCapabilities?.includes('tree' | 'items' | 'rename')
```

When a folder is also something to select (a parent tag, say), set `opensOnClick: true` on the folder row and detect it with `ctx.listCapabilities?.includes('folderOpen')`. Clicking the name calls `open()` and unfolds the row, only the leading arrow folds it, and the row highlights when `activeKey` points at it. Older hosts ignore the field and a click only folds, so keep a child row when the capability is missing.

To group rows by whose they are (senders, accounts, sources), also set `folderStyle: 'group'` on the top-level folders: each is drawn like the first-level rows for agents and projects in the Tangu sidebar, led by an avatar (`iconUrl`), an icon in a tile (`icon`) or the first letter of the title, with `hint` as a small pill at the end (good for an unread count). Rows inside a group give up their own icon and keep only the unread dot; a group lists five rows first and puts the rest behind "View more". These groups remember their fold state only until the app restarts: a group with `defaultOpen: true` is open (say, while it holds something unread) and the host reopens it each time the flag turns from false to true; without the flag it starts folded. Groups appear in the order of your array. Search shows no hierarchy, so return flat rows when `query` is set. On a phone, a list whose only level is these group heads stays a full-screen list, and rows inside a group can still be swiped. Check `ctx.listCapabilities?.includes('group')`; hosts without it draw a plain folder.

On a desktop, while the pointer is over a list row, the actions from `itemMenu()` that carry an `icon` line up as icon buttons at the end of the row, next to the "more" menu that still lists every action. They are the same actions, in the same order, as the ones behind the left swipe on a phone, so put the most used ones first and give them icons; an action without an `icon` appears only in the menu. Older hosts show the "more" menu alone.

A list row can have a second line: set `subtitle` and the host draws one dim line under the title (one line only, cut with an ellipsis) — good for "who sent it · first sentence" or a status. Rows without it stay one line high. It takes plain text only, folder rows do not show it, and older hosts ignore the field. The `hint` on the right and the leading icon stay aligned with the first line. The icon vocabulary also gains three source icons: `cloud`, `workflow` and `agent`.

On a phone (the Android native shell) a flat list source — no folder rows, no `parent` — is drawn as the phone's full-screen list, the same parts the session and notes lists use: `groups()` become a row of category chips; a row is an icon block, the title and `hint` on one line, `subtitle` on the next; search sits behind the search button at the top and a pull-down; the actions from `itemMenu()` sit behind a left swipe as round, icon-only buttons; the `primary` action is the main button at the bottom right, with the other `actions` in its long-press menu. So an action may carry an `icon` (a name from the icon vocabulary): a row action without one is left out of the swipe tray (it stays in the long-press menu), and a primary action without one is drawn as a plus sign; give paired actions each their own icon. The vocabulary gained `mail`, `mail-open`, `archive`, `unarchive`, `trash` and `refresh` for this. Sources with a hierarchy stay a tree on a phone (except a list with only one level of group heads, see above). Older hosts ignore `icon`.

When a plugin's bundled Space is missing from the ribbon, check the plugin's card in Settings first: a **Space hidden** badge opens to the Space's name and what it is missing — a view that was never registered, or a newer Forsion version. The most common cause is a plugin that loads without an error yet registers no views: an unclosed function in `main.js` swallowed the `ctx.registerView` calls after it. For a development copy, the Sandbox panel in Coding Studio lists the views the current load registered. You can also ask the agent: the built-in "Forsion extension development" skill ships a plugin checker (`tools/check-plugin.mjs`) that runs `main.js` the way the host does, reconciles the views each Space needs, and points to the line range of registration code that never ran. The checker executes the plugin's code, so use it only on plugins you trust.

Trying a plugin in the sandbox (2026-10-23+, desktop): when you ask the agent to write a desktop plugin, it runs it in the **plugin sandbox** first instead of installing it straight into your Forsion. The sandbox is a separate Forsion on your computer with its own empty vault, signed out and without the Tangu engine, where only this plugin is loaded (as a development copy that reloads when its files are saved). The agent looks at screenshots, reads the plugin's own console and runs the commands it registered. You can try it yourself with **Open sandbox window** on the sandbox card in the chat; if something is off, use **Report a problem** at the top of that window and what you write lands in the input box of the chat that started it. When you are happy with it, **Install in my Forsion** asks you once, then copies the plugin into your plugins folder (without `node_modules`); add-ons usually skip this step, see "Turning it on" under "Have Tangu write an add-on"; only an add-on that brings Tangu tools or skills takes it, and only with "Add-on tools and skills" turned on (see "Tools and skills an add-on brings to Tangu"). The sandbox has no engine, so a bundle's engine plugins, agents and skills are tried after installing. Only one sandbox runs at a time, and it stops by itself after 15 minutes without use while its window is not in front. The Sandbox panel in Coding Studio has the same two tiers: **Isolated sandbox** (the default) and **My Forsion**, the earlier loader that puts the development copy straight into the Forsion you are using and is not isolated.

Since 2026-11-03 the sandbox also works like this: only this plugin is loaded, and of the built-in plugins only those it lists in `requiresPlugins` (list Forsion Extend there if you depend on it). The ribbon shows only this plugin's Spaces and the window opens on its first Space; the window title reads "Forsion sandbox · plugin name". The agent can use the plugin the way a person does: read which buttons and fields are on screen, click, type, press keys, scroll and switch Spaces, looking at a screenshot and at the console lines and toasts after each step. When something needs a file, it prepares test files from the plugin folder first, so clicking **Choose file** does not open the system picker. The chat that started the sandbox also gets a sandbox card in the summary panel on the right: the thumbnail is the agent's latest screenshot (click it to open the sandbox window), with the number of views, the Space, console errors and the last step below it. When the sandbox stops the card turns grey; **Start again** brings it back.

Since 2026-11-15 (with a desktop from the same release): when the agent reads the sandbox window it sees whether a toggle is pressed and whether a field or note is read-only (a note in reading mode, for example), and checks a toggle's state before clicking it; when a notification covers what it wants to click, the notifications are closed first; when a plugin command opens its own dialog and is still running, the agent doesn't run it again but reads the window and carries on in the dialog; and the agent can open this plugin's page in Settings (a separate settings window in the sandbox: its page under Settings → Plugin settings when it has settings, otherwise its detail page under Settings → Plugins) to fill in settings and press Save.

An engine plugin tool declares whether the user is asked first with `capabilities.approval`. Leave it out for read-only tools (never asked). `'edit'` (2026-11-26+) puts the tool in the same class as editing a file: asked only in "Ask for approval" mode, and done directly in "Approve for me" and "Full access". Use it for write tools that only change the plugin's own data and take no path (saving a draft, exporting a picture); older engines don't know it and treat it as left out (never asked), so check `ctx.toolCapabilities?.approvalEdit` first and declare `'command'` when it is missing, or the tool writes without asking in "Ask for approval" on an older engine. `'command'` puts the tool in the same class as running a command: asked every time in "Ask for approval" and "Approve for me", and no longer asked once the user picks "always allow" or turns on full access. `'always'` means the user confirms every single call on the approval card themselves: full access, "always allow" and the user's own allow rules cannot skip it, chat and cloud sessions show the card as well, and automations, Muse background runs and remote sessions are refused outright. Use `'always'` for actions that spend something the user owns or send something out on their behalf. Split reading and writing into two tool names and declare it only on the writing one. The card shows the arguments of that call, so keep one call to one action.

When a tool needs a model to look at a picture, read text or make a judgement, use `ctx.askModel` (2026-12-27+). Declare `capabilities.hostModel: true` on the tool, and during execution it can run one completion with the model of the current conversation: `await ctx.askModel({ instructions, text, images, thinking: 'low', maxTokens, onText, signal })` returns `{ text }`, and `onText` receives it as it is written. The plugin configures no model or key and never sees them; the cost belongs to the conversation, under the same quota and cost limit. The conversation history and the Agent's prompts are not included (the thinking level and fast mode are those of the conversation), so put everything needed in `instructions` and `text`; `text` cannot be empty. Images are JPEG, PNG or WebP base64 data URLs, at most 4 per request. By default, one tool call can ask 60 times, and an unfinished request stops when the tool returns or is stopped; after that `askModel` no longer works. It throws `model_has_no_vision` (images sent to a model that cannot read them), `images_always_transcribed` (the user set image recognition to "always", so pictures never go to the conversation's model), `token_quota_exceeded`, `run_cost_limit`, or the provider's error. Treat streamed text as provisional. A refusal or cut-off reply rejects the request. Concurrent requests reserve estimated costs until settlement. Older engines don't have it, so check `ctx.askModel` first. Images go to the provider of the conversation's model; say so in your setting's help text.

To accept text while a tool runs, declare `capabilities.liveInput: true`. Check for `ctx.liveInput` and `ctx.say` on older engines. Call `const input = ctx.liveInput.open()` and read one message at a time with `await input.next(ctx.signal)`. Only one reader can be open per run. Call `input.close()` in `finally`. Closing the reader, returning from the tool, reaching its timeout or stopping the run rejects any pending read. Use `capabilities.defaultTimeoutMs: 1_800_000` for up to 30 minutes.

Each read returns `{ text, final, seq }`. Use drafts (`final: false`) only for preparation. Send up to 2,000 characters to `POST /agent/runs/:id/partial` as `{ readerId, utteranceId, text, seq }`. Use the current `live_input` status event’s reader ID, a unique utterance ID and increasing nonnegative sequence numbers. Send the same IDs with the final to `/steer`, or send `withdraw: true` with the IDs and sequence to `/partial` to discard a draft. The engine keeps only the newest draft in memory and rejects stale or unaddressed drafts.

The engine saves a direct final and notifies subscribers before the tool reads it. The receipt includes `delivered: "tool"` and `userMessageId`. Unread finals return to the queue. New topics, media settings and attachments close the reader and use ordinary steering. Every correction cancels outstanding approvals and revokes other tools’ `userTurnSignal`. The optional `ctx.liveInput.voice` indicates whether the initial request or last final read came from a chat-model call. It does not guarantee playback. The optional `ctx.liveInput.said` lists what the user sent in this run, oldest first. Tool arguments are the model's wording. Decide from `said` whether the user asked for an action such as sending.

`ctx.say(text)` does nothing for tools with `persistPlaceholder`. Other tools publish `tool_say` with `{ callId, text }` and append the lines to the tool result. Warn mode leaves text unchanged. Masking covers detected values only. Keep private material out of speech. Clients decide whether to read lines aloud. Blank text, more than 400 characters or more than 60 calls per tool invocation throw. With `hostModel` also enabled, reading a final renews the allowance of 60 model requests while the reader is open. Drafts and reopening give no extra requests. The maximum is 600 per tool call.

In `execute(args, ctx)`, pass `ctx.signal` to cancellable operations such as file reads and network requests. When the user presses Stop, the engine immediately stops waiting for tools with `capabilities.sideEffect` set to `'read'` or `'none'`. Other tools, including those with no declared side effect, have up to about three seconds to clean up and report a result. If only `capabilities.defaultTimeoutMs` expires, every tool gets that grace period. The engine discards results that arrive after it stops waiting. Tool code can still run and keeps any write lock it holds until it finishes.

Four things are for official plugins only (2026-10-27+): `ctx.cloud` (calls Forsion with the user's Forsion account, limited to three endpoints: the Store's "my listings", submitting an update, and submitting a new listing with `POST /api/market/submit`, which also takes `?dryRun=1`; any other path returns 403 `path_not_allowed`. The new-listing endpoint can upload the package with `multipart: { fields, file? }` instead of `body`, up to 50 MB), a tool's `capabilities.approvalPreview` (the plugin writes the text on its own approval card), a tool's `capabilities.preflight` (checks the arguments before the card shows: return a non-empty string to skip the card and send that string back to the model as the error result; throwing or returning a non-string shows the card as usual), and the tool surface of Chat sessions. Official means the plugin sits in a bundle signed by Forsion: the bundle's root `SIGNATURE` verifies against a public key built into the engine, and the plugin's manifest and entry file are covered by it. For third-party plugins `ctx.cloud` is `undefined`, `approvalPreview` and `preflight` are ignored (the card shows the call's arguments and always appears), and their tools stay out of Chat sessions.

An engine plugin tool can call `ctx.presentDesk` while it runs to put one of its views on the Agent Desk. It does the same as the model calling `desk_present`, without relying on the model to remember. Present once per run and track it with `ctx.runId` (fall back to `ctx.sessionId` when it is missing). A view without a `name` gets the view title it was registered with. `presentDesk` doesn't exist where there is no Desk, so call it with optional chaining. After the user closes the Desk it won't pop up again until their next message.

```js
ctx.presentDesk?.({ views: [{ type: 'view', view: 'plugin:<plugin id>:<view id>' }], size: 'half' })
```

Parts the host draws for plugins (2026-10-26+): no more copying host CSS, positioning overlays by hand, or strings frozen at registration.

- Dialogs: `ctx.ui.confirm` returns `Promise<boolean>`, and `ctx.ui.openDialog` gives you the host's frame — centered, the host's card look, Escape / backdrop / focus handled by the host; a dangerous action gets a red main button with focus starting on Cancel, and Android shows the native confirmation.

```js
ctx.ui.confirm({ title, body, danger })
ctx.ui.openDialog({ title, body, mount(el), actions })
```

- For a segmented switch or a select in a view head or toolbar, use `ctx.ui.mountControl`: the segmented switch is the same one view modes use, and the select is a 28px text button that opens a list in the menu style (with search from six options on; the native drawer on Android). Settings parts are full rows and don't belong in a toolbar.

```js
ctx.ui.mountControl(el, { type: 'segmented' | 'select', value, options, onChange })
```

- Rows of `ctx.ui.contextMenu` take an `icon` and a `shortcut`, the list takes `{ separator: true }` and `{ section: 'Heading' }`, the first argument can be `{ anchor: button, align: 'end' }`. Older hosts silently drop these fields. Android uses the native sheet for single picks. With `keepOpen`, the host renders a web menu. Calling `update` while the sheet is open switches to the web menu and discards any late sheet result.
- For a small panel under a button use `ctx.ui.popover(button, { mount(el) })`.
- Icons come from one vocabulary: `space.json`'s `icon`, lists, menus, settings, view tabs, controls and empty states all take the same names, and `ctx.ui.icon(name, { size })` gives your own buttons an `<svg>` (on a name's first use its paths arrive in a microtask, so call it again for each copy rather than cloning); a wrong name is reported once in the console with the closest match.
- A list source can declare `empty: { icon, title, line, action }`: inside your own Space the sidebar then stops saying "Nothing here yet", and the full-screen phone list draws that empty state directly; draw the same one in the main area with `ctx.ui.mountEmptyState(el, …)`.
- A card about a web page (a published link, a local file, a running service) uses `ctx.ui.mountWebCard` (2026-10-28+): the host takes the thumbnail, and the card is the same one the host draws for HTML files and local services.

```js
ctx.ui.mountWebCard(el, { name, status, address, note, thumbnail, actions, menu })
```

- When your plugin runs a local service with its own web UI (the DSH fusion plugin's workbench), `ctx.ui.mountWebSurface(el, { url })` (2026-11-15+, desktop only) puts that page in your view: a top-level page Forsion owns, so the service's own sign-in cookie works. It loads only loopback addresses, keeps cookies in your plugin's own partition, moves only within its own origin and gets no Forsion API. The returned `navigate('#…')` only changes the fragment of the page's current address (same page, no reload).
- For agents that run on an external engine, `ctx.registerEngineHarness?.({ engineId, rows, sessionActions })` (2026-11-15+, desktop) adds rows to the Harness card (runtime, update channel and so on) and items to those conversations' right-click menu; Forsion itself draws only "Runs on". Those menu items can also be the button of an engine notice: when a resident engine (`ctx.registerResidentEngine`) sends the `_forsion/notice` ACP extension notification, Forsion puts the sentence in the conversation's approval tray and the item whose id matches `action.id` becomes its button (the DSH fusion plugin's "DSH is waiting for your approval in the workbench" + "Open the workbench"). A resident engine can also provide `modelSeesImages(model)` (2026-11-16+): it answers whether the session's current model takes images, and computer control handed to the engine runs only when it answers `true`; otherwise Forsion tells the model that this model cannot see the screen. `registerEngineHarness` can also take `railView` (2026-11-16+): the id of a view you register. While the conversation in the main area runs on that engine, Forsion adds the view to the right sidebar after Details, Files and Outline; it does not take the front tab and closes when the user moves to a conversation that runs elsewhere. The view follows the active conversation with `ctx.tangu.subscribeAgentStatus`, so a main tab pinned to another conversation does not get it (the DSH fusion plugin's DSH page in the right sidebar).
- `ctx.ui.setViewHead(el, { title })` gives a view its head row (title on the left, buttons on the right) without needing view modes first.
- Add stylesheets with `ctx.addStyle(css)`; the host removes them on disable and reload.
- `ctx.i18n.define({ zh, en })` returns `t(key, vars)`, and list-source titles, action names, view titles, menus, dialogs, controls and empty states take `() => t('key')` or `{ zh, en }`, so what the host draws for you is recomputed when the user switches language (a plain string is still frozen when you register it).
- Plugins written with React or Vue never get the host's components: mount host parts on a ref with `ctx.ui.mount(name, el, props)` (`menu`, `popover`, `dialog`, `segmented`, `select`, `emptyState`, `webCard`, `icon`, with typed props) rather than bundling copies of the host's menus, overlays, dialogs, icons or i18n.

None of these exist on older hosts, so check with optional chaining.

## Where host UI data comes from (2026-11-23)

Before a plugin mounts a host surface or calls a host API, know four things about it. When Tangu writes a plugin it hands in a one-page plan first, and this table is the source for the plan's "host data it depends on" part (the skill carries the same table as `references/host-data-sources.md`). For every host surface or mount your plugin uses, it answers four questions: what it reads, what it does to the user's data or sessions, whether it exists in the plugin sandbox and the demo stage (and how to seed demo data there), and whether it needs the **local managed engine**. Checked against desktop source on 2026-11-23; paths are in the Genesis repo, `FE` = `desktop/frontend/src`, `PS` = `FE/amadeus/plugins/pluginStore.ts`.

Source categories: **vault** (the user's open note library), **engine `human/`** (files in the Tangu engine's home, served by `/agent/human/*`), **plugin data** (`ctx.loadData` / `saveData`, and the plugin data folder `ctx.storage`), **host memory** (state inside the running app, gone on restart), **cloud** (the user's Forsion account).

### The local managed engine gate

The desktop runs the Tangu engine either itself ("managed", the default install) or connects to one started elsewhere ("external"). Some plugin APIs only work with the managed engine on this computer. There are two separate checks:

- **The desktop's gate** `hostExecution()` (`FE/tanguProbe.ts:553`): `window.tangu.executionCapabilities.host ?? (desktopConfig.mode === 'managed')`. On the desktop only the mode decides; web and mobile hosts set `host` themselves (mobile: `false`). The methods below stay present on `ctx`; they are only **callable** when the gate passes.
- **The engine's own authorization** of some routes (its `hostExec` and whether the request is remote). It applies whatever the desktop's mode, so an engine that is not local refuses even a correct call.

| API | Gate | When refused |
|---|---|---|
| `ctx.tangu.request(...)` | desktop gate, then the engine's route check | **throws** `A local engine is required` (before waiting for the engine) or `Local engine is unavailable` after the wait (PS:3003, :3011); the engine itself answers 403 `Local plugin routes only` for a non-local or remote request (`tangu-agent/src/plugins/bootstrap.ts:217-229`) |
| `ctx.tangu.connectChannel(...)` | desktop gate | returns `{ ok: false, error }` with the same two messages, never throws (PS:3023-3044) |
| `ctx.app.hostPath(rel)` | desktop gate | returns `null` silently; also `null` with no open vault, a cloud vault, or an absolute / `..` path (`FE/amadeus/plugins/hostPaths.ts:2-9`) |
| `ctx.storage.hostPath(path)` (2026-11-26+) | desktop gate | resolves `null` (also on mobile and after the plugin is turned off); an invalid path still rejects |
| `ctx.tangu.startChat({ folder })` | via `hostPath` | the folder is **dropped silently** and the chat gets the normal workspace selection (work mode may still pick a default project) (PS:3131-3132) |
| `ctx.tangu.mountChat(el, { folder })` | via `hostPath` | with no engine connected: `engine is not connected` first; with an engine but no host path: `folder is not available on this host: <folder>` in `ready.error`, and the mount shows a localized message; no session is made (`FE/views/pluginChat.tsx:48-53`) |
| personal calendar `human://CALENDAR.db` | the engine (calendar I/O goes straight to the configured engine, not through the desktop gate) | a non-local real engine answers 404 `HUMAN_LOCAL_ONLY` → `myCalendar: 'absent'`; no engine reachable → `'unknown'` (`FE/amadeus/store/humanCalendarIo.ts:44-60`, `tangu-agent/src/routes/human.ts:80-93`). The stage's scripted engine serves it although the stage is in external mode |

**The gate itself logs nothing** (no console line, no diagnostics entry); only an error that escapes your `setup` is recorded, as a setup error. A polling loop that swallows the error leaves only an empty view. So: catch the error, show its message in your view, and say in your plan and README that the engine half needs the local managed engine. `workPath` does not exist; `ctx.app.workFolder()` always returns a string (the user's choice, `Plugins/<id>`, or an existing legacy `Plugins/<display name>` folder), even with no vault, so it is not an availability probe.

### Surfaces and mounts

| API | Reads | Side effects | Sandbox / stage | Managed engine? |
|---|---|---|---|---|
| `ctx.tangu.mountChat(el, { agent, folder, title, mode, onSession })` | an **engine session**, one per (plugin, absolute working folder, mode). The slot → session id map is in localStorage `tangu.pluginChats`. On mount it resumes that session; if it was deleted (404) or archived it **creates a new real session** (`FE/views/pluginChat.tsx:35-103`) | creates sessions that appear in the user's chat list; writes localStorage. **You cannot inject messages**: the handle can add a quote with `quote()` (the app-wide quote slot), fill the draft with `prefill()` and start another chat with `renew()`; the user sends. To write history use `ctx.tangu.importSessions` (capability `agentImport`), which makes separate sessions | sandbox: no engine → after 15 s `engine is not connected`. Stage with `engine: 'scripted'`: works without `folder`; sessions live in the replay engine's memory, and it does not reproduce the deleted-session recovery (an unknown id gets a 200 without a session, not a 404). With `folder` it fails (no host path) | engine: yes; managed engine: only with `folder` |
| `ctx.tangu.mountComposer` | Tangu's new-chat composer; `prefill` fills the new-chat draft only if empty (`FE/tanguProbe.ts:467-492`) | the host sends, your `draft()` is read-only | unverified | no |
| `ctx.tangu.startChat` | host app state; opens a visible new chat; `send: true` only for an Agent your plugin seeded, otherwise it prefills (PS:3114-3143) | changes what the user sees in the main area; an allowed `send: true` sends the prompt and **starts a run** (`FE/tanguProbe.ts:405`) | `folder` dropped (see the gate) | only for `folder` |
| `ctx.ui.mountChatBox` | with `modelPicker: false` it **still subscribes** to the host's default model and the Agent list, then ignores them: the model you get is `options.modelId ?? ''` (`FE/amadeus/plugins/chatBoxSurface.tsx:235-260`). `@page` mentions read the vault's page list | none; `onSubmit` is yours | works wherever there is a DOM | no |
| `ctx.ui.mountRecord` | a **vault `.db` table**; needs capability `databases` and throws unless the path is a table in the **open vault** (PS:2453-2492). `human://CALENDAR.db` also needs `calendar` | edits the row in the user's table | the table must already be **loaded**, not just written: wait until it shows up in `ctx.databases.subscribe` before mounting. Sandbox: the vault starts empty. Stage: fixture tables, after they load | only for the personal calendar |
| `ctx.ui.mountMarkdown` (read-only) | the chat Markdown renderer. Every `[[name]]` in prose becomes a link that **subscribes to the vault's page list** to resolve it, and may also point at chat sessions and files (`FE/components/ChatWikiLink.tsx:40-53`); clicking opens the target. Code spans stay inert | none on data; links into the user's notes | links show unresolved with no vault | no |
| `ctx.ui.mountMarkdownEditor` | default: no vault (no `[[` completion, links inert). `vault: true`: completes and opens links from the current vault (PS:2493-2532) | only `onChange`; you store the text | fine without a vault | no |
| any plugin view (`registerView` mount) | on mount the host calls `ensureAmadeusReady()`, which **reopens the user's last vault** (`FE/pluginViews.tsx:74-78`, `FE/amadeusPlugins.ts:160-171`) | may open the last vault; it restores asynchronously, so `vaultRoot()` can still be `null` right after mount | sandbox: its own empty `vault/`; stage: the copied fixture vault | no |
| `ctx.calendar` / "My calendar" | members and colours: host config keyed by vault (`ensureMember` waits for a vault); the personal calendar is **engine `human/CALENDAR.db`** via `GET/PUT /agent/human/CALENDAR.db`, never a vault file (`FE/amadeus/store/humanCalendarIo.ts:15-60`) | `ensureMember` writes calendar config; subscribing starts overlay refreshes and may save default colours and migrate members; `ctx.databases` / `mountRecord` writes to the personal calendar need both `calendar` and `databases`, but `ctx.calendar.events` can remove or reschedule its rows with `calendar` alone (`FE/amadeus/plugins/pluginCalendarEvents.ts:43`); a real engine write may also update the old vault mirror of the calendar | sandbox and stage with `engine: 'none'`: `myCalendar: 'unknown'`. Stage with `engine: 'scripted'`: serves `<fixture>/human/CALENDAR.db` (see "Demo stage: `ctx.stage`" below); absent = empty calendar; edits stay in that stage | the real engine: yes; the stage's replay engine: no gate |
| `ctx.databases` | every vault `.db` and folder note view; plus the personal calendar when `calendar` is declared. Capability `databases` | writes cells / rows like the UI does | sandbox: empty; stage: fixture tables | only for the personal calendar |
| `ctx.noteTasks` | `@` task marks in vault Markdown. Capability `noteTasks` | `update` rewrites that line of the note | vault-dependent | no |
| `ctx.table.mount` | only the spec you pass (read-only rows in memory) | none | works | no |
| `ctx.dashboard` | `mount`: an in-memory page store, never the vault; layout comes back through `onLayout`. `source`: compiles the recipe (and optional `existingFileText` you pass) into `.dashboard.md` text, no vault I/O; writing that file is up to you | `mount`: none | `mount` works with no vault | no |
| `ctx.ui.mountBoard` | only your `scene` / `viewport` | none | works | no |
| `ctx.loadData` / `saveData` | plugin data: `<forsion home>/plugins-data/<id>.json` in the main process; `syncData: true` plugins also sync through the cloud. Unreadable data **rejects** (`plugin-data-unreadable`), never-saved gives `null` (PS:2390-2429) | writes the file; may sync | sandbox: its own empty home; stage: plugin data is **not** copied in | no |
| `ctx.storage` (2026-11-26+) | the plugin data folder, outside the vault: desktop `~/.forsion/tangu/plugin-data/<plugin ID>/` (the same folder as a same-ID engine plugin's `paths.dataDir`); `vault()` is a per-library subfolder `vaults/<key>/`. Not synced. Missing file → `null` / `[]`, any other read failure **rejects** | writes files there; nothing in the vault | sandbox and stage run with their own home, so the folder starts empty; the user's plugin data is not copied in | no |
| `ctx.widgets` | rows your plugin provides; cards declared in manifest `widgets` (host memory) | none | works | no |
| `ctx.home` | only for the plugin that owns the home page; layout in localStorage, widget list from the engine (`GET /agent/widgets`) | writes the home layout | not for normal plugins | engine for the widget list |
| `ctx.spaces` | host Space and Ribbon state. Capability `spaces` | changes the user's Ribbon | works | no |
| `ctx.desk` / `ctx.summary` | host memory (registered companions / cards); desktop with Tangu only | adds UI | unverified | no |
| `ctx.tts` | the voice model the user picked; errors `tts_unavailable` / `tts_no_model` | plays audio | unverified | no |
| `ctx.account` | **cloud**: the user's Forsion account | sign in / out | signed out in the sandbox and the stage | no |
| `ctx.agent` | engine Muse endpoints; only for an Agent's own Space plugin (today only Muse) | patches its to-dos | unverified | engine yes |
| `ctx.internals` | frozen copies of host state; `internals-raw` = live host modules; Electron desktop only | raw: anything | the sandbox counts as desktop | no |
| `ctx.net` | requests made by the main process, allowed by manifest `network` | network requests; `download` creates files in the current local vault | the sandbox reads `network` from your dev manifest | no |
| `ctx.sites` | the main process; websites the user allowed one by one in a window of Forsion's own, kept per plugin on this computer, not synced. Needs `userSites` in the manifest; desktop only | opens the permission window and hidden pages, network requests | asks again inside the sandbox | no |
| `ctx.ui.mountVideoPlayer` | video read by the main process, which checks the `ctx.sites` permission on every read | plays; stores no progress | asks again inside the sandbox | no |

### Identity and routes

- A view's type is `plugin:<plugin id>:<view id>`, where the plugin id is the install folder name for store installs (`market-<UUID>`), otherwise the manifest `id`, and the folder name when the manifest id is missing or invalid (`desktop/shared/products.ts:19-28`).
- Your bundle's **engine routes** hang off the **install folder name**, not the manifest id. The engine mounts them under the folder's actual spelling and matches case-insensitively; `ctx.tangu.request` calls `/extensions/<folder lowercased>/<engine plugin id>/<path>` (`FE/amadeus/plugins/engineRequest.ts:32-43`). The lowercased folder name must match `^[a-z0-9][a-z0-9-]{0,63}$`, or the call throws.

### Wiki links in rendered text

`mountMarkdown` (and `mountMarkdownEditor` with `vault: true`) treat `[[…]]` as links into the user's vault. The Markdown parser decodes character entities before wiki links are found, so entity-encoded brackets (`&#91;&#91;x&#93;&#93;`) in prose **also become links** (checked 2026-11-23 against the installed parser); a plugin filter that strips literal `[[` does not stop them. If the text is not the user's own note (model output, imported data, demo content) and must not link into the vault, render it as plain text or code rather than filtering `[[` yourself.

### The sandbox and the demo stage

| | Plugin sandbox (`plugin_sandbox`) | Demo stage (`ctx.stage`) |
|---|---|---|
| Engine | none (points at a dead port); external mode | `engine: 'none'`: none. `engine: 'scripted'`: a local replay engine from `engine.json`; still **external mode**, so the desktop-gated APIs above are refused (the personal calendar is the exception: the replay engine serves it) |
| Vault | its own, starts empty, kept between starts, wiped by `reset` | a copy of `<fixture>/vault/`, wiped on every open |
| Plugin data | its own, starts empty | not copied in |
| Account | signed out | signed out |
| Personal calendar | `myCalendar: 'unknown'` | from `<fixture>/human/CALENDAR.db` with `engine: 'scripted'` |
| Who can use it | the dev copy you are writing | only an **installed** plugin that declares `stage` (the sandbox is refused). A dev copy that shadows an installed plugin with the same id can call it, but the stage loads the **installed** package and its fixtures, not your working copy |

Demo data for the stage:

```
<plugin>/<fixture>/vault/…              → the stage's vault (notes, .db tables)
<plugin>/<fixture>/engine.json          → required for engine: 'scripted' ({ "runs": [] } if you only need the calendar)
<plugin>/<fixture>/human/CALENDAR.db    → "My calendar": a regular database table, ≤ 8 MB
```

Then `ctx.stage.open({ fixture, engine: 'scripted', clock, plugins, includeSelf })`.

Not verified yet:

- Whether `ctx.tangu`, `ctx.desk` and `ctx.tts` are present at all in the sandbox and the stage.
- `ctx.account` at runtime in the sandbox (signed out is derived from its isolated home).

## Motion: every view you draw needs it (2026-12-24+)

In Forsion's own interface, whatever just changed moves a little, so people see where the change happened. A view your plugin draws should do the same. Data-only themes, plugins that only add commands, and views made entirely of host parts need nothing extra.

### When something should move

| Moment | How it moves | Written with |
|---|---|---|
| The next page, the next question | the new content fades in and rises a little; the old one is simply gone | `data-motion="enter"` when it arrives as one block (4px), `"list"` when it is a list (8px) |
| A list appearing row by row (because of what the user just did) | the same, each row 25ms after the one before; rows after the fifth arrive with the fifth | `data-motion="list"` on the container |
| Right, wrong, done, failed | the colour fades to its new value and the check mark fades in; a wrong row shakes sideways once (±4px) | `data-motion="shake"` for the shake, keyframes for the rest |
| The same thing moving from one place to another | it slides from the old position to the new one, instead of vanishing here and appearing there | `ctx.ui?.slideFrom?.(el, was)` |
| Progress | from the previous length to the new one | keep the node, use `transition` |
| An image or content that arrives late | its place is reserved, then it fades in; nothing around it jumps | `data-motion="enter"` |
| Opening and closing a block | it expands and collapses | `data-motion="collapse"` and `"chevron"` |
| Playing, processing | the small icon for it loops, and stops when the work stops | looping keyframes |

What stays still: content that is there when the view opens, is restored or scrolls in; the root of the view (the host already fades views in when switching); host parts such as menus, tooltips and dialogs (they bring their own motion, don't wrap them in more).

### Use what the host has first

The host animates `data-motion="enter"`, `"list"`, `"shake"`, `"collapse"` and `"chevron"`, `ctx.ui.slideFrom`, native `<details>` / `<dialog>` / `popover`, and the menus, dialogs, tooltips and segmented controls of `ctx.ui`. How to write them: [Reusable UI components](./ui-components.en.md), "Motion the host applies for you". Write your own keyframes only for what the host lacks: a colour fading to its new value, a check mark fading in, "now playing".

`"list"`, `"shake"` and `ctx.ui.slideFrom` were added on 2026-12-26; 2.15.16 and earlier don't have them. There the view looks the same and these moments simply don't move, so you don't need a second version.

### Rules for your own motion

- Durations and easings come from the host: `--duration-instant` / `--duration-fast` / `--duration-base` / `--duration-slow` (100 / 150 / 200 / 250ms); `--ease-surface` for appearing, `--ease-exit` for leaving, `--ease-calm` for colour and opacity, `--ease-drawer` for large layout moves.
- One change takes at most 250ms from start to rest, delays included. Loops such as "playing" are the exception.
- Never block input: keys and clicks work while something is still moving; don't wait for an animation to finish.
- Only the thing that just happened moves. Ticking a row moves that row, not the page.
- Animate opacity, `translate`, `scale` and colour, not width, height or margins. To animate a custom property itself (a rolling number, the strength of a tint), register its type with `@property` first.
- Two animations on one element must not write the same property: the later one replaces the earlier one, they don't add up. The host's `shake` can run together with the entrance of `enter` or `list`; neither replaces the other. An `animation` you write on that element replaces the host's altogether.
- No settings for motion strength or for turning motion off. The user picks the motion style in Forsion's appearance settings; a plugin neither reads nor writes `data-motion-theme` and `data-motion-fade` on `<html>`.

### Two common traps

1. **A `transition` does nothing across a full redraw.** `el.innerHTML = …` replaces the nodes. The new ones start out in their final state, so the `transition` has nothing to start from. The usual victim is a progress bar: it says `transition: width .3s`, every click redraws the page, and it has never moved. Either build things that change continuously (a progress bar) once, outside the part you redraw, then change only their style and use `transition`; or, where you must redraw, use keyframes and attach them only when the change has just happened. The same goes for `data-motion`: hard-coded in the template it lands on new nodes at every redraw, and plays every time. When a redraw lands in the middle of a motion, letting the new node start at its final state is fine; to carry on instead, read `row.getAnimations()[0]?.currentTime` before the redraw and subtract it from the delay afterwards (delays may be negative). Don't work it out from a clock: it jumps ahead by a frame.
2. **Under reduced motion, a delay you wrote yourself shows up late.** The host's `data-motion` values and `ctx.ui.slideFrom` take care of it; you don't check anything. It matters only for your own keyframes with a delay: when the user turns on the system's reduced motion or Forsion's "Fade only", 2.15.16 and earlier cut durations to almost zero but leave delays alone, so the content stays invisible until the delay is over. Attach none of it when `ctx.app.motion?.().reduce` is true (it covers both switches; without it, look at `prefers-reduced-motion`). Later versions drop delays in plugin views too. A delay that is there to avoid a flash (a progress ring that appears after 300ms) stays if you write `animation-delay: 300ms !important`.

### Smallest example

A list with pages, check marks and a progress bar that avoids both traps. Copy it as it is:

```js
ctx.addStyle(`
.pk-bar { height: 6px; border-radius: var(--radius-pill); background: var(--overlay-medium); overflow: hidden; }
.pk-bar i { display: block; height: 100%; background: var(--accent); transform-origin: 0 0; transition: scale var(--duration-slow) var(--ease-surface); }
`)
ctx.registerView({ id: 'packing', title: { zh: '行李清单', en: 'Packing list' }, mount(el) {
  const items = Array.from({ length: 12 }, (_, i) => ({ name: `Item ${i + 1}`, done: false }))
  const root = el.appendChild(document.createElement('div'))
  root.innerHTML = '<div class="pk-bar"><i></i></div><div class="pk-list"></div><button class="btn sm pk-next">Next page</button>'
  const bar = root.querySelector('i'), list = root.querySelector('.pk-list')
  let page = 0, just = null                       // just: what has just happened; the next redraw uses it up

  function draw() {
    const now = just; just = null                 // cleared at once: drawing the same page again replays nothing
    bar.style.scale = `${items.filter((x) => x.done).length / items.length} 1` // always the same node, so a transition is enough
    list.innerHTML = items.slice(page * 5, page * 5 + 5)
      .map((x) => `<div class="pk-row"><button class="btn ghost sm">${x.done ? '✓' : '○'}</button> ${x.name}</div>`).join('')
    list.dataset.motion = now === 'page' ? 'list' : '' // new page: one row after another; any other redraw clears it
    list.querySelectorAll('.pk-row').forEach((row, i) => {
      if (now === i) row.firstChild.dataset.motion = 'enter' // ticked: only this mark
      row.onclick = () => { const x = items[page * 5 + i]; x.done = !x.done; just = i; draw() }
    })
  }
  root.querySelector('.pk-next').onclick = () => { page = (page + 1) % 3; just = 'page'; draw() }
  draw()
  return () => root.remove()
} })
```

For the same thing changing place (a word sliding from the question to its card), measure once before the redraw and hand it to the host afterwards. It slides from the old position to the new one in 250ms; the host handles interface zoom and reduced motion. An inline element (`<span>`) needs `display: inline-block` to slide:

```js
const was = box.querySelector('.pk-word')?.getBoundingClientRect() // still sliding from last time? this is where it is now, and it goes on from there
redraw()
ctx.ui?.slideFrom?.(box.querySelector('.pk-word'), was)            // does nothing when there is no old place or it did not move
```

A shake for a wrong answer, only on the redraw right after it:

```js
if (now === 'wrong') row.dataset.motion = 'shake' // 4px each way, 240ms; the host takes the attribute off when it is over
```

An icon that pulses while sound plays has no host version:

```css
@keyframes pk-pulse { 50% { opacity: 0.3; } }
.pk-speaker[data-playing] { animation: pk-pulse calc(var(--duration-slow) * 3) var(--ease-calm) infinite; } /* remove the attribute when it ends, fails or the page changes */
```

### Before you ship

- Go through every action that changes what is shown: previous, next, filter, tick, delete, data arriving. Each one takes three steps: change the data, set `just`, call the same `draw()`. Without `just` the content is still swapped at once; patching only the clicked row instead of calling `draw()` leaves the progress bar and the count behind.
- `check-plugin.mjs --style` only sees whether there is any motion in the code, not which moment is missing. It doesn't replace this step.
- Look at the HTML you redraw: is the progress bar in there, or anything else with a `transition` on its size or position? It never moves. Take it out and build it once.
- Change one small thing (tick a row, rename it): do other rows move again?
- Turn on "Fade only" in Settings › Appearance: is the content there at once when you turn the page?
- Click "Next page" quickly several times: does it stall or lose a click?

## Tool validation errors should name the field (writing advice, from 2026-11-23)

When an engine plugin tool's arguments, or a document your code is about to save, fail validation, put **the field path and what is wrong** into the tool result, for example `data.example: missing "zh"`, instead of one generic line such as "does not match the format". The model can only fix what the error shows it: Showcase's `showcase_save_deck` once answered only "The deck does not match the Showcase v1 schema." The validator knew the problem was `data.example` missing `zh`, yet the agent editing the deck kept getting it wrong.

Keep one negative case in `check.mjs`: break one field on purpose and assert that the error names that field. If someone later turns the error back into a generic line, the check fails.

The host does not need to change for this; it is how the plugin itself is written.

## Store identity and install folders

The Store gives every listing an ID that never changes. New listings install into `plugins/market-<ID>/`, unrelated to the display name, so display names may repeat. A plugin in such a folder runs under the folder name: engine plugins inside a bundle still mount their routes under it, a standalone engine plugin's id becomes `market-<ID>` with its data under `plugin-data/market-<ID>/`, and the host rewrites its tool names to unique hashed names (two plugins sharing an id never replace each other). A bundled Space recipe keeps naming its own views by your manifest `id` (`plugin:<id>:<view>`); under `market-<ID>` the host maps them to the runtime id (from 2.13.8; on earlier versions such a Space does not appear). Other plugins can still list your manifest `id` in `requiresPlugins` as long as only one copy is installed; for a one-click install from the Store they also need `market: "market-<ID>"`, because the Store matches the exact slug and never guesses from the display name. These listings need a desktop version after 2.13.4; older versions ask the person to update Forsion first. Older listings keep the folder name derived from their display name; for those, a bundle with an engine plugin whose folder name differs from its manifest `id` cannot reach that engine plugin from its pages on desktop 2.13.3 and earlier (every call returns 404, with no error shown).

## Publishing and updates

When you submit, you can add tags (up to 8), a long description, supported platforms (`desktop` / `macos` / `windows` / `linux` / `android` / `ios` / `web`) and a Forsion version range: the minimum is inclusive, the maximum exclusive. `minAppVersion`, `maxAppVersion` and `platforms` in the package manifest take precedence over the form. The Store home filters on them, and desktop and phone check the package manifest again before installing: a version or platform that does not fit is never downloaded or written to disk. On phones a plugin is only the JS that runs in the page, so one that lists `android` also counts as supported on iPhone and iPad. One that lists only `ios` does not count as supporting Android. Every listing has a public comment section. New comments reach your inbox (the submitting account) and replies also notify the person replied to; you can turn off comment messages for all your plugins or for one, and the comments stay public.

To ship a new version or change the Store details, select your item under Submissions: drop a new ZIP, or for GitHub and npm publish the new version there first and choose "Check for a new version". The version is only ever read from the package or upstream (for skills, `version` or `metadata.version` in SKILL.md) and must be higher than the Store's current one. The package is checked before anything is submitted: you see the type, version, icon and README that were read, and it is submitted only after you confirm. Summary, tags, long description and version requirements can be edited on their own, without a package. Every change to a published item is reviewed; until it passes, the Store keeps showing the current one, and the review result goes to your inbox. For GitHub items, the Store records the hash of the release package it approved and checks it at install time: don't replace the release asset under the same tag after approval (installs will be refused); publish a new tag and choose "Check for a new version" instead.

On the user side (desktop 2.13.8 and later), Store plugins **auto-update by default**: a new version downloads in the background and applies the next time Forsion starts. Users can turn this off for everything on the Updates page, or for one plugin on its page. Before a version is replaced, the desktop keeps the old one on the device (the 2 most recent per plugin, under `~/.forsion/.plugin-versions/`), so users can roll back in one click. Rolling back, or installing an older version from the Versions tab, pins the plugin at that version until the user chooses "Resume auto-update". **Rolling back only swaps your plugin's files; your data (work folder, `plugin-data`, settings) stays as it is.** When a new version changes a data format, make sure an older version can still read it (ignore unknown fields, never rewrite old data in place into a shape the old version cannot read), or write the new format to a new file. Core plugins (Extend, Calendar, Computer Use) follow the desktop version and are not affected.

## Store sources (from 2026-11-08)

A plugin can add an entry to the store's **Sources** group in the left column, pointing at a catalog you maintain, `forsion-store.json`. **A source only supplies the catalog**: the store draws the cards and details and handles download, checks, install, updates and uninstall as usual. You don't draw any UI, and you don't get a page slot in the store (`registerStoreView` is still Extend-only). Users can also click + next to Sources and paste an address themselves, no plugin needed.

Declare it in the manifest (up to 4 per plugin):

```json
"storeSources": [
  { "id": "main", "title": { "zh": "图片 Skills 大全", "en": "Image skills" }, "index": "github:pixel-lab/image-skills", "icon": "image" }
]
```

- `id`: unique within the plugin, `^[a-z0-9][a-z0-9-]{0,31}$`. `title` is a string or `{ zh, en }`. `icon` is optional: pick one of `image` / `sparkles` / `palette` / `wrench` / `bot` / `package` / `globe` / `crown` / `coins`. Anything else gets a default icon for the address type.
- `index`: where the catalog lives. `github:owner/repo` reads `forsion-store.json` at the root of the default branch; `https://github.com/owner/repo/tree/<ref>/<folder>` picks a branch and folder. `npm:<package>` reads `forsion-store.json` at the package root of the `latest` version, checked against the registry's sha512. An `https://` address points straight at the JSON. `forsion-git:owner/repo` is a private repository on Forsion Git (it reads `forsion-store.json` at the root of the default branch; `https://git.forsion.net/owner/repo/src/branch/<ref>/<folder>` picks a branch and folder). The Forsion server reads it as the signed-in account, so only repositories that person can read will open. Signed out, the source page offers "Sign in to Forsion"; a repository that can't be read says it doesn't exist or there is no read access (the two are kept together on purpose); a server without Forsion Git says it isn't available yet. Private catalogs are kept in memory per account only, never in the disk cache, and are read again after switching accounts.
- The source appears while your plugin is turned on and goes away when it's turned off or uninstalled. Users can switch your source off from "⋯" on the source page. When a source is gone, what was installed from it stays, but no longer updates automatically.

`forsion-store.json`:

```json
{
  "schema": 1,
  "title": { "zh": "图片 Skills 大全", "en": "Image skills" },
  "author": "Pixel Lab",
  "description": "Posters, product shots, covers…",
  "items": [
    {
      "id": "poster", "type": "skill", "version": "1.2.0",
      "name": { "zh": "海报排版", "en": "Poster layout" },
      "summary": "Lays out an event poster by size and hierarchy rules.",
      "tags": ["poster", "layout"], "icon": "icons/poster.png", "readme": "# Poster layout\n…",
      "minAppVersion": "2.13.8",
      "package": { "github": "pixel-lab/image-skills", "ref": "v1.2.0", "commit": "3b1f0c9e5a7d2e4b6c8a0f1e3d5b7a9c2e4f6a8b", "path": "skills/poster" }
    }
  ]
}
```

- `type` uses the same set as store submissions: `skill` / `amadeus-plugin` / `plugin` / `agent` / `space` / `theme`. `id` is unique within the catalog, `^[a-z0-9][a-z0-9-]{0,47}$`. **Don't change it once published**: the local install folder and updates are both keyed on it.
- `package` is one of: `{ "github", "ref", "path"? }` downloads the repository archive at that ref, and `path` keeps just one folder of it. `{ "npm", "version", "integrity"? }` must match the item's `version`; without `integrity`, the registry's sha512 for that version is used. `{ "url", "sha256" }` requires the sha256. `{ "forsionGit": "owner/repo", "ref", "path"? }` is a private Forsion Git repository: the server downloads the archive at that ref as the installing user, and `path` keeps just one folder of it. That user must be signed in and able to read the repository. `ref` is a branch, tag or commit; a missing one reports that the branch, tag or commit isn't there.
- **Pinning a commit (`commit`, 2026-11-21+)**: GitHub and Forsion Git packages can add `commit`, a full 40-character lowercase hex commit id. With it, the app downloads that commit and checks it against the commit id the archive carries (the one `git archive` writes as the zip comment), and doesn't install on a mismatch. A `ref` that is itself a full commit id pins too. Without `commit`, one push to the branch or tag changes what new installs get while the catalog's version stays the same, so write it when you publish. `ref` is still required: older app versions don't know `commit` and install from `ref`. A malformed `commit` (a short id, not a string) skips the item; it never falls back to `ref`. For an unpinned item, the commit actually installed is recorded with where it came from; if the same version number later comes from another commit, automatic updates stop and wait for the user. This check catches "not the commit named", it isn't a checksum against forged archives.
- A relative `icon` resolves against where the catalog lives. npm sources and private Forsion Git repositories have no public location, so use a full `https://` address there. Up to 1000 items and 64 KB of README per item are read; a broken item is skipped without affecting the rest. Version and platform requirements in the package manifest still apply, the same as for store items.
- Updates: change the item's `version` and `package` in the catalog. The store updates it according to the user's auto-update settings. **If the package's origin changes (another repository, npm package name or download host), the automatic update stops** and waits for the user to click.
- The local identity is `src-<source hash>-<item id>`, so the `market` field in `requiresPlugins` can't point at source items. The store asks once in the detail sidebar before the first install from a source, and before each item that runs code (plugins, Agents, Spaces). Source items are marked "Not reviewed by Forsion".

### Collected skills (skills.sh) and Tangu's store results (2026-11-23+)

The store has one built-in source, `skills.sh` (source id `25aae625`): the source page shows the leaderboard and supports live search. Selecting a skill verifies its repository, pins the commit, reads the security audits, and labels the result "Collected by Forsion · Not manually reviewed". Card ids are `src_25aae625_<item id>`; the local install folder is `src-25aae625-<item id>`.

Results of Tangu's `search_marketplace` / `get_marketplace_plugin` / `recommend_marketplace_plugin` (the data behind the store card in chat) carry two more fields per entry. Older servers don't send them, so treat both as optional:

| Field | Shape | Meaning |
|---|---|---|
| `origin` | `{ kind: 'forsion', publisher: 'official' \| 'developer' }` or `{ kind: 'collected' \| 'source', sourceId, sourceTitle }` | Where the entry comes from. Absent = a Forsion developer submission. `collected` = collected by Forsion (skills.sh), not manually reviewed |
| `requirements` | `{ cli, apiKeys, desktopOnly, scripts, auditWarn }` | Needs a command-line tool, which API keys (variable names), desktop only, how many scripts, an outside security audit rated it medium |

A malformed `origin` or `requirements` drops just that field, never the entry. The store and Tangu search Forsion skills first. On a miss Tangu returns candidates in `skillsSh` with their repository, skill name, and directory ID (`skills.sh/owner/repo/skill`). Pass that ID to `get_marketplace_plugin` for details, then use the returned store card ID to recommend installation. The user still decides on the card whether to install.

Two related conventions for skill authors:
- `disable-model-invocation: true` in SKILL.md frontmatter (same meaning as in Claude Code) = use only when the user names it: the skill stays out of the skills list Agents see, an Agent's own `use_skill` call is refused, and it loads only in a turn where the user picked it with `/skill`. Settings and the skill picker still list it.
- `.forsion-adapt.md` in a skill folder is a reserved file name: the "adaptation note" of a collected skill (how the parts written for Claude Code / Codex map to Tangu). The installer writes it and `use_skill` puts it before the instructions in local sessions (up to 1200 characters). It only counts for skills installed from a store source (folder `src-<source id>-…`); a file of that name shipped inside a package is deleted on install, and one in a project or plugin-package skill is ignored.

## Platform accounts and sign-ins (desktop 2.13.8+)

Some content only loads for signed-in users (members-only, HD or rate-limited Bilibili videos). `ctx.app.platformAccounts` lets a plugin use **the account the user signed in to in the built-in browser**. Your plugin never stores the sign-in itself:

```js
const acc = ctx.app.platformAccounts            // missing on web, mobile and older hosts → show no account UI
const st = await acc?.status('bilibili')        // { state: 'connected' | 'expired' | 'none', name? }
await acc.connect('bilibili')                   // call only from a click: opens Bilibili's own sign-in page (QR code) and closes when done
const cookie = await acc.cookie('bilibili')     // the Cookie header; null if not signed in or the user declined
```

- Only `bilibili` for now (`platforms()` lists what this host supports). The host owns the platform list; you cannot pass arbitrary domains.
- The sign-in lives in the built-in browser only (shared with the built-in browser's own sign-in state). It never goes into the vault and never syncs. `pasteCookie(platform, text)` is an advanced fallback that also writes into the built-in browser. `disconnect` signs the built-in browser out of that platform and withdraws every plugin's permission.
- Permission is per plugin and platform: when the user connects or pastes from your plugin, your plugin is allowed. A plugin that was never allowed gets a host dialog the first time it calls `cookie()`.
- **Never write the sign-in to the vault, logs, plugin data or a prompt.** To hand it to a script the agent runs, put it in `secret_env` on `POST /agent/runs` (for example `{ "BLUEBIRD_COOKIE": cookie }`). It stays in memory and only that run's `run_bash` processes see it. If the script prints it, the value is replaced with `[REDACTED:NAME]` before the model sees the output. Remote runs drop it. Names must be upper case (`^[A-Z][A-Z0-9_]{2,63}$`), at most 8, and reserved names such as `PATH`, `TANGU_*` and `FORSION_*` are refused. Older engines ignore the field, so the fetch simply runs without the sign-in. In the prompt, only tell the model that the variable is already set and must not be printed.
- Only `run_bash` gets `secret_env`; processes started with `run_background` do not. Cookie-style values (`a=b; c=d`) are also redacted item by item. Redaction stops accidental printing. The value still goes to a shell the model can program, so deliberate encoding can get past it: only pass what a script you trust needs.
- Plugins run inside the host renderer. Per-plugin permission is a consent prompt for the user, not an isolation boundary between plugins.
- Only send the sign-in to a local engine (`127.0.0.1` / `localhost`), never to an external engine. Check the **real hostname** before handing it over, and have the script send the cookie only to that platform's hosts.

## Plugin settings (from 2026-11-18)

Every installed plugin that has settings is listed under Settings › Extensions › Plugin settings: one item per plugin, sorted by display name. With more than 8, only the 5 most recently opened are shown, followed by "N more…", which opens a list of all of them with a filter. Disabled plugins stay in the list, greyed out; their page is a "Disabled · Enable" card, and their stored values are kept. Settings search finds a plugin by its name and by the keywords you give.

Each plugin's page starts with an identity card the host draws (icon, name, `version · Built-in / Store / Local`, an "Open plugin" button when the plugin has a Space, and the on/off switch). Below it come the plugin's settings, **drawn only with the host's settings parts**. Uninstall and auto-update stay on the Plugins page; the plugin's detail page there no longer draws the settings a second time, it has a "Settings" button that opens this page.

For a new settings page, describe the whole page as data with `ctx.registerSettingsPage` and let the host draw it:

```js
ctx.registerSettingsPage?.({ title, keywords, mount(page) { page.update({ groups }); return cleanup } })
```

- `mount` runs when the page opens. Call `page.update({ groups })` (or `{ state }`) in it; the parts and rules are the same as `ctx.ui.mountSettingsPage` (a stable `id` per group and item, `update` replaces the whole description, a rejected switch or select callback flips back, `custom` blocks for anything else). The cleanup you return runs when the page closes or your plugin is disabled or reloaded; callbacks from the old page are not called after that.
- `title` can be a function so it follows the language; re-call `update` from `ctx.subscribeLocale` for the text on the page. `keywords` are search aliases in either language. `id` defaults to `'main'`; registering the same id again replaces the page.
- The older interfaces keep working, authors change nothing, and they land on the same page: `ctx.registerSetting` rows go into a "General" group (a switch, a stepper for a number with a small range, a text field otherwise; values stay in localStorage `plugin.<plugin id>.<key>`); each `ctx.registerSettingsView` panel becomes its own group after "General", as a custom block. Engine plugins' manifest `settings.fields` are converted too: a section starts a group, toggle is a switch, select is a select, number is a stepper or a text field, text is a text field (`secret` is a password field), textarea and image-list are custom blocks, note is a line of text, and link is an "Open" button. Switches and selects save at once and text fields save when they lose focus, as before.
- If your `registerSettingsView` panel only calls `ctx.ui.mountSettingsPage`, switch to `registerSettingsPage`.
- **Plugins must not imitate the host's `.settings-*` styles**: the parts belong to the host, lay out per device and follow host changes; a copy breaks on phones and drifts. For the host's look inside a `custom` block, mount parts there with `ctx.ui.mountSettingsItem`.
- Hosts before 2026-11-18 don't have `registerSettingsPage`: feature-detect it and fall back to `registerSettingsView` + `ctx.ui.mountSettingsPage` (the built-in Voice input plugin does exactly this).

## Secret settings

Engine plugin text settings can declare `secret: true`, and the host renders a password input (a `textarea` also becomes a single-line password input). This masks the UI only: values still use the existing local plugin settings store and the authenticated settings API; no encryption is added. Older hosts ignore this optional field.

## Mini Panel extensions

A Space inside a plugin can declare a dedicated Mini view that offers only quick actions for its current capability; the host's "Show in main panel" carries the current entity parameters. Spaces that haven't opted in don't appear in Mini, and an adapter is withdrawn automatically when its plugin is disabled. See [Mini Panel development](./mini-panel-development.md).

A plugin can also skip the full Space and open a registered compact view directly with `ctx.openMiniPanel?.(viewId, options)`; `mainViewId` sets where "Show in main panel" goes. Since 2.13.8 several Mini windows can be open on desktop: opening the same `viewId` again brings up its open window, and a stable `key` gives different content its own window; at 6 the host tells the user itself. See "Several Mini windows" in [Mini Panel development](./mini-panel-development.md). For a wide standalone tool page, use `ctx.openFloatingPanel?.(viewId, options)`. The host adds the plugin namespace automatically and owns the window lifecycle. See [Floating Panel development](./floating-panel-development.md).

### One way to open views: `ctx.workspace.open` (2.13.8+)

**Links in a view.** Call `ctx.workspace.open({ view: 'board', params: { id } }, { event })` from a click handler. The workbench renders your existing main view in an editable preview. It keeps one local back/forward history and passes the latest view parameters on to the selected destination. A preview is temporary and stays out of saved Space layouts.

To choose a destination, pass `{ mode: 'split', event }`. The modes are `preview`, `current`, `newTab`, `split` and `newWindow`. Pass the click event to let Cmd/Ctrl-click take precedence. Without a mode, the user’s **Preview links first** setting applies. Turning it off restores the previous dock behavior. Explicit `layer` or `form` requests also keep their existing behavior. Do not combine them with `mode`.

Only your own registered views can open this way. The view must support `main`. A preview reports `layer.float === 'space'` and `form === 'main'`. A split needs a desktop layout and a view that can be copied. A new window needs a desktop window host. Handle `ok: false` for unavailable destinations. Older hosts may ignore `mode`.

The ways to open a view above (`openView` docked, `openMiniPanel` small window, `openFloatingPanel` panel window) are now forms of one entry point that writes **where** (`layer`) apart from **what it looks like** (`form`). The three old calls keep working and go through it inside the host; new code can call it directly:

```js
const open = ctx.workspace?.open
if (open) {
  await open('board', { layer: { dock: 'right' } })                              // = openView('board', { location: 'right' })
  await open({ view: 'board', params: { id } }, { layer: { float: 'desktop' } }) // = openMiniPanel; the compact view comes from forms
  await open('board', { layer: { float: 'desktop', pin: true }, form: 'main' })  // = openFloatingPanel, kept on top
  const r = await open('board', { layer: { float: 'space' } })                   // a card floating over the current Space
  if (r.ok) r.close?.()
} else ctx.openView('board')                                                     // older hosts
```

| `layer` | Where it goes |
|---|---|
| `{ dock: 'main' \| 'left' \| 'right' \| 'bottom' }` | Docked in the workbench, like `openView`'s `location`; the place sets the look (either side panel is `side`) |
| `{ float: 'desktop', pin? }` | A small system window: `form: 'mini'` (default) is the Mini Panel (on top by default; `pin: false` keeps it level with other windows and it no longer folds away at the screen edge; several at once, reused by `key`, position and size remembered per entity across restarts); `'main'` is the Floating Panel (not on top unless `pin: true`) |
| `{ float: 'desktop', pin? }` + `form: 'bare'` (2026-11-26+) | A desktop window: transparent, no frame or title row, floating above other apps, drawn entirely by the view (desktop pets and the like). Declare `desktopWindow` in the manifest; the host asks the person once on first use. When it cannot open one it falls back to a card in the window, also without a title row. See [Desktop window development](./desktop-window-development.en.md) |
| `{ float: 'space', anchor? }` | A card floating over the current Space; hidden while another Space is shown, back as it was on return |
| `{ float: 'window', anchor? }` | A card floating over the whole window; stays across Space switches |
| `{ float: 'view', host, anchor? }` | A card floating inside one element (`host`) of your view |

The last three are the same floating layer as `ctx.ui.float` (six anchors, the person can drag the card to another corner). The difference is that the card holds your whole registered **view**, not DOM you draw: the host draws the card head (title, "Show in main panel", close) and your view's `mount` gets its `view` as usual (`surface` is `'mini'` or `'floating'`; `showInMainPanel()` opens the main area with the current params and closes the card). Cards close when your plugin is disabled or reloaded, when the view is unregistered, when you call `close()`, or when the person closes them. Opening the same view with the same `key` again brings up that card with the new params; params never count as identity.

Where cards are remembered (2.13.8+):
- `space`: the cards open in a Space (view, current params including those your view changed with `view.setParams`, look, `key`, anchor) are saved with that Space's layout. They come back after a restart, when the person returns to that Space, and when they undo "Reset layout". If your plugin loads after the layout, the card opens as soon as its view registers. "Reset layout" closes them. A card closed and opened again goes back to the corner the person last dragged it to in that Space. Cards closed because the plugin was disabled do not come back when it is enabled again.
- `window`: the anchor is remembered on this device per view + `key`; the card itself does not survive a restart.
- `view`: the card belongs to your view, which opens it again each time it mounts; the anchor is remembered on this device per view + `key` and is not written into the host view's params.

**Declare looks with `forms`**: pass `forms` to `registerView` to say which looks the view supports:

```js
ctx.registerView({ id: 'board', title, mount, forms: { main: true, side: true, mini: { view: 'board-mini' } } })
```

Without `forms` every look works, as before. With it, anything left out is unsupported. `mini: { view }` names a compact view of this plugin (relative id): whenever `board` opens in the Mini look (desktop Mini, floating card), `board-mini` is what shows, and "Show in main panel" goes back to `board`. This replaces the half of a Space recipe's `mini` that pairs a compact view with its main view; the recipe's `mini` keeps working. `bare: true` (2026-11-26+) says the view can go without the card head and draw everything itself; check `ctx.workspace.forms?.includes('bare')` first, older hosts don't know it.

**Fallback rules** (when the asked-for look is unsupported):

1. Docked: the place sets the look; `form` is ignored. Unsupported → the next place on the ladder: main → right → bottom; left / right → main → bottom; bottom → right → main. Hosts without a bottom panel (phones, satellite windows) use right for bottom. A view with no docked look at all (only `mini`) floats over the current Space instead; with no `mini` either (for example `forms: {}`) the result is `'unsupported'`.
2. Floating: `form` defaults to `'mini'`; `'side'` / `'bottom'` count as `'main'`. `mini` unsupported → `main`; the view itself unsupported → `mini`.
3. The Mini look shows `forms.mini.view` (the view itself if that one is not registered, or when `mini` is not an object). Only compact views of your own plugin count. A view without `forms` opened with `openMiniPanel` behaves as in 2.13.7: the Mini shows the view itself.
4. Web has no Mini window: the Mini look of `{ float: 'desktop' }` becomes a card floating in the window. On phones it is a half-height sheet along the bottom, and the main look docks in the main area (a panel filling the phone screen is the main area). Space cards on phones sit just above the bottom bar.
5. Windows without a workbench (Mini windows, Floating Panel windows) cannot open the `space` / `window` / `view` layers.
6. `bare` (2026-11-26+): a view that does not declare `bare` is treated as `mini`. When the desktop layer cannot open a desktop window (no `desktopWindow` capability, the person said no, web, phones) it falls back to a `bare` card on the `window` layer; the three in-window layers open a `bare` card in that layer directly (no card head either way, and `view.surface` is `'floating'`).

The result `{ ok: true, layer, form, close? }` says where the view actually went after the fallback rules (Mini / Floating Panel system windows have no `close`; `bare` desktop windows do). When it cannot open you get `{ ok: false, reason }`: `'unknown-view'` (not one of your registered views), `'unsupported'` (none of the declared looks can be used), `'unavailable'` (this window cannot open it), `'limit'` (too many Mini windows, which the host already told the person about, or this plugin already has 3 desktop windows open, which it does not; `limit` is the cap), or `'disabled'` (your plugin is disabled). Malformed options throw a `TypeError` at once. Plugins can only open their own views. Apart from `form: 'bare'`, `{ float: 'desktop' }` is only another way to write Mini / Floating Panel; the component float `ctx.ui.float` still has no desktop scope.

When a View needs an input box with model selection, use `ctx.ui.mountChatBox`; it reuses the host component, and the plugin handles submission explicitly. Pass `modelPicker: false` to drop the model selection, `toolbar` for controls in the bottom row, `suggest` for completion such as `#` (since 2026-11-02 it can be a list, for example one for `#` and one for `[[`; pass a list only when `ctx.ui.chatBoxCapabilities` includes `'suggestMany'`; when the box sits in the lower half of the window the suggestions open upward), and call `insertText` to insert at the caret. For the `@` date / note panel from notes, pass `mentions` and handle picks in `onMention` (since 2026-11-20; check for `'mentions'` in the capabilities first). For bold, lists and other formatting, pass `format: 'inline' | 'basic'`: the value becomes Markdown, and `ctx.ui.parseInlineMarkdown` reads it back for display (since 2026-11-21; capability `'format'`). See [Reusable UI components](./ui-components.md).

Settings-like pages (account, quota and credits, diagnostics, preferences) hand the host a description of the whole page through `ctx.ui.mountSettingsPage(el, { groups })`: each group has an icon, title, description, top-right buttons and items (switch, value, buttons, input, segmented, select, pick-to-run choice, stepper, code with copy, usage meters, empty / loading / error, custom block). The plugin supplies only the text, values and callbacks; the host draws them with its own settings parts and lays them out per device — on phones switches, values and single buttons stay at the right, inputs, steppers and two or more buttons move to the next line, and a pick-to-run choice becomes one button and a half sheet. Put anything outside that list in a `custom` block and mount single parts there with `ctx.ui.mountSettingsItem`. Stop copying the host's settings CSS; hosts before 2026-10-17 lack both methods, so feature-detect and keep your own page there. See [Reusable UI components](./ui-components.md).

To handwrite or circle things on your own content (PDF pages, images), use `ctx.ui.mountBoard` to mount the host whiteboard engine as a transparent layer, and `ctx.ui.boardToSvg` for a static image when you're not handwriting; the viewport and saving belong to the plugin. See [Reusable UI components](./ui-components.md).

A file type that takes over `.pdf` with `override: true` receives every "open this PDF" entry: the file tree, recent items, `[[x.pdf]]` note links, and jumps that carry a page or a quote (`[[x.pdf#page=3]]`, chat citations). Those jumps reach the plugin through `file.onGoto?.(cb)` on `mount(el, file)` as `{ page, quote? }` (desktop versions after 2.13.2; earlier versions send note links and such jumps to the built-in reader). The callback can arrive while the file is still loading or just as a background tab comes back to the front, so hold the target until you can scroll. `![[x.pdf]]` embeds and "Open with the built-in reader" are not taken over.

When a tab goes to the background the host detaches the view's DOM from the document (the view is not unmounted and keeps its state) and re-attaches it when the tab comes back; sizes and scroll positions read as 0 while detached. Desktop versions after 2.13.3 write every scroll container's position in the view back on return, so a plugin does not need to remember it (earlier versions always come back at the top). In the same versions, Cmd / Ctrl + click on the file tree, wikilinks and chat citations opens a file-type view in a new tab, and while the view is shown in the main area the side chat automatically references that file.

To "Ask Tangu" about selected text, call `ctx.tangu.askInChat(text)` first (from 2026-11-15): the quote is attached above the composer of the native side chat, the same panel notes use for Ask Tangu, without sending it or touching the draft. Append the source yourself; write a vault file as `[[path]]` (optionally with `#page=N`). It returns `false` when this window has no side chat (detached windows, Mini, floating panels); then fall back to `file.extendView` + `mountChat` or copy to the clipboard. Older hosts lack the method: `ctx.tangu?.askInChat?.(text)`.

Plugins that need a full, persistent chat inside a view (for example the right panel of a creative Space) use `ctx.tangu.mountChat`; the host pins the native chat to one session per plugin and folder (and `mode`), and files the Agent generates land in that folder. See [Reusable UI components](./ui-components.md). To keep the chat in one of your own modes, pass `mode`; see [Chat modes](./chat-modes.en.md).

A plugin that wants a "type here, send to a new Tangu chat" box, as Home has, uses `ctx.tangu.mountComposer`: the host mounts the full new-chat composer from Home (attachments, modes, projects, run location, voice and calls included), and when the user presses Send the host creates the session, switches to Tangu and sends it; the plugin can read the draft (`draft()`) but cannot change what is sent. From 2026-11-09 a plugin can put a sentence into an empty composer and focus it (`prefill(text)`); a half-written draft is left alone, and the user still presses Enter.

When a plugin only needs the model to return a piece of text, use `ctx.tangu.complete` (a one-shot call: no tools, no session, on the current chat model). For translation use `ctx.tangu.translate({ text, language })`: the same channel, but on the model the user picked under Settings → Models → Translation. When none is picked, a machine translation model is used if the account has one, and the chat model otherwise (desktop versions up to 2.13.3 go straight to the chat model when none is picked). High-volume work such as sentence-by-sentence translation belongs here; it returns the translation only. Older versions have no `translate`, so feature-detect and fall back to `complete`. When calling it from a selection action's `run`, pass `cx.signal` through as `signal` (2026-11-22+): the result card then names the model that answered (the first call in that run), like the built-in translate. The same goes for `complete`. The selection's surroundings (the note text before and after it, page instructions) are added only to the host's core translation plugin's `translate` requests, never to other plugins'.

For suggestions at the cursor as the user types (ghost text), use `ctx.tangu.fim({ before, after })` (2026-10-26+): the text before and after the cursor goes verbatim to a completion model (FIM, fill-in-the-middle) with no prompt, and you get the raw model text back (not trimmed) plus the `model` that was used. The model is the one the user picked under Settings → Models → Completion, or the account's first completion model. `maxTokens` is clamped to 1..512 (default 64); `stop` takes up to 4 strings of at most 32 characters. When there is no completion model, or the model or engine cannot do FIM, it rejects with `Error('fim_unavailable')`: fall back to `complete` and remember not to retry for the rest of the session. If the cloud catalog could not be fetched this time it rejects with `Error('fim_catalog_unreachable')` instead: that one is transient, so try `fim` again next time. Together with `complete` and `translate` it is limited to 3 requests in flight per user, so abort the previous request on every keystroke. Older versions have no `fim`; feature-detect it.

To find existing pictures by text, use `ctx.tangu.searchImages({ query, count })` (2026-12-25+): it returns 0–8 pictures (`count` defaults to 4), each with `dataUrl`, `mime`, `name`, `title` and the source page `pageUrl`, and sometimes `site` and `alt`. The host has already downloaded the pictures, so `dataUrl` works directly as an `<img src>`; store the bytes yourself if you need to keep them. Show the source page next to a picture you display: pictures belong to their owners. Each search is billed, on the user's own DeepSeek search key or on Forsion cloud search. When no picture search is configured it rejects with `Error('image_search_unavailable')`; do not keep retrying. At most 2 requests per user run at once. Older versions have no such method, so feature-detect.

Several views of the same thing (Transcript / Notes / Summary, Document / Canvas and so on) are drawn by the host: `ctx.ui?.setViewModes`, where `el` is the element `mount()` received and `modes` is 2–4 `{ id, label, labelEn?, icon? }`. The host draws the switch at the left end of the view's head row and owns ⌥⌘V (Windows / Linux: Ctrl+Alt+V) to the next mode, one "View: X" command per mode in the command palette, icons only when the view is narrower than 480px, a dropdown below 320px, and the top bar on phones. The handle's `actions` is the empty slot at the right end of the same row: move your toolbar buttons there so the whole view keeps one head row; `set(id)` switches from the plugin side (without calling `onChange`). Remember which mode is shown per record or file yourself; the host stores nothing. 2.13.4 and earlier lack the method, so feature-detect and keep your own tabs. See [Reusable UI components](./ui-components.md).

```js
ctx.ui?.setViewModes?.(el, { modes, value, onChange })
```

Hover hints on buttons and icons use the host tooltip: `ctx.ui?.attachTooltip` — it appears after 300ms, neighbours hand the open tooltip over without replaying it, keyboard focus shows it at once, the same look as the host's own buttons. `content` is one or several lines of text; the handle is `{ update, dispose }`, and the host disposes it on plugin disable. Keep `aria-label` on icon buttons and drop their `title`; older hosts lack the method, so keep using `title` there. See [Reusable UI components](./ui-components.md).

```js
ctx.ui?.attachTooltip?.(el, content, { side })
```

Drag-to-reorder and drag-into indicators use the host's too: `ctx.ui?.dropIndicator?.()` returns `{ line, zone, hide, dispose }` taking viewport coordinates; moving to another drop point fades out and in where they are, in the theme's colour, a `key` keeps a scroll from counting as a new drop point, and the host disposes it on plugin disable. Older hosts lack it, so keep drawing your own there. See [Reusable UI components](./ui-components.md). After a drop, `drop.land?.(row or a function that finds it, release point)` glides the dragged row from where it was let go into its new place (2026-10-25+, 160ms; instant with reduced motion).

The selection bar — the strip that appears over selected text — is open to plugins in two halves. First, adding actions: entries from `ctx.registerSelectionAction` are listed under "⋯ → Plugins" on the bar, and the markdown `run(cx)` returns goes to the host's result card (in a note nothing is written until the user picks Replace or Insert below; elsewhere the card is read-only). Without `scope` an action appears in notes only; `scope: 'all'` lists it in every view that has the bar (notes, chat, plugin views that opted in), `'own'` only in the plugin's own views, and an array names views. `when({ view, editable, length })` filters by view and length, and `output: 'none'` means the plugin handles the result itself. Second, using the bar in your own view: `ctx.ui?.mountSelectionBar` gives the view Ask Tangu, Translate and "⋯" from the host next to the tools the plugin declares (icon buttons or colour swatches); a view that does not call it gets no bar. Both halves exist only in desktop versions after 2.13.3. Earlier versions list actions in notes only (under "AI ▾ → Plugins") and have no `mountSelectionBar`, so feature-detect and keep your own menu there. Since 2026-11-08 the bar and its result card follow the text on scroll and zoom and hide while it is off screen; a `watch: false` view that reports its own selection passes `getRect` to `show()` to get the same. Since 2026-11-21 an action can sit on the bar itself (`placement: 'bar'`; at most three plugin actions fit, and the user's pin / "Move to ⋯" / Settings choice always wins), can declare that it supports running right after a selection (`auto: true`; the switch belongs to the user and starts off; when on, the result card opens as soon as the selection rests and `run` gets `cx.auto`; the switch is a user-facing setting, not a security boundary, since plugins run in the same renderer as the host, so don't flip it yourself; notes never run actions automatically, so an action whose `scope` only reaches notes gets no switch), and can have the host draw a target-language picker (`cx.language`), the original text and speaker buttons on its result card (`card`); `title` also takes `{ zh, en }`. The bar gains **Read aloud**; to read text yourself use `ctx.tts?.speak(text)` (the user's read-aloud model; with none set the host points to Settings, never a system voice). The host's own Translate gives way to a plugin with id `translation` when that plugin is a core plugin the host ships or preinstalls (even while disabled), or when it is enabled and has registered a selection action; it then keeps the placement the user chose for the host's Translate. See [Reusable UI components](./ui-components.md).

```js
ctx.registerSelectionAction({ id, title, run, placement, auto, card })
ctx.ui?.mountSelectionBar?.(root, { tools, source, ask, watch })
await ctx.tts?.speak(text, { signal })
```

A "hold a tool and work" view (PDF annotation and the like) switches tools with the host's tool island: `ctx.ui?.mountToolIsland?.(root, { tools, active, onPick, slots })` sits centred at the top (docked at the bottom below 520 px), selection is controlled (call `setActive` from `onPick`), and the handle's `row` is the row under the island for you to fill. On older hosts draw your own bar. See "The tool island" in [Reusable UI components](./ui-components.en.md).

For something that floats (a transfer progress card, an "export finished" strip, a recording timer capsule) use `ctx.ui?.float?.({ scope, anchor, role, id })`: `scope` says what it floats over (`view` your view / `space` the whole Space, hidden while another is open / `window` the whole window). Put your content in the handle's `el`; placement, stacking, motion and drag-to-snap belong to the host, so don't write your own `position: fixed` + z-index. On older hosts keep drawing your own. See "Floats" in [Reusable UI components](./ui-components.en.md).

## Tables and note tasks

Calendar, to-do and habit plugins need to read and edit the tables in your vault and the dated tasks in your notes (`- [ ] Send report @2026-10-20`). A plugin gets them only if its manifest declares `databases` (tables) or `noteTasks` (note tasks); plugins that do not declare them cannot see this data. Once granted, a plugin changing a cell or ticking a task goes the same way as your own edit in the table or the note: open tables update at once, and note-view properties are written into that note. A plugin can undo deleting a row from a classic table; a note-view row is a note, so a plugin can only move it to the recycle bin. The plugin's detail page lists what it declared in one line, "This plugin can: …" (reading the front window through `activeWindow` is listed there too). Since 2026-11-02, `- [ ]` lines indented under a task with an `@` date reach plugins as its subtasks (up to two levels; a subtask without its own `@` never shows up as a separate task), and every task carries the `#tags` on its line. Plugins can also read and write a table row's record body (the same text as "Open record", checked against what is there before writing) and add a column to a table (for example a multi-select "Tags" column the first time tags are used). Since 2026-11-04 a plugin can also change a whole table in one go (rename columns, add options, reorder rows, create views) through the same write path the table itself uses: open tables update at once and edits not yet saved are kept. The first column, autonumbers and created / edited times stay with the host, and a change that breaks the rules is refused as a whole. Since 2026-11-15, tasks written as `- [ ] Buy groceries @todo` in a note reach plugins too: they have no date (`due` is an empty string and there is no `parentId`), meaning the task belongs in the task list but is not scheduled yet. When a plugin gives one a date, the host replaces `@todo` with it; clearing a task's date (`due` set to an empty string) puts `@todo` back, so it stays in the task list. Dated callout and fold titles no longer carry the leading `[!fold]-` marker in the text plugins receive. API details are in the `ctx.databases` / `ctx.noteTasks` section of the plugin development skill.

### Calendar overlays and calendar settings

A calendar plugin also needs the read-only sources the host calendar layers in: Agent schedules, the .ics subscriptions you added, and tables in the vault on the other side (Local↔Cloud), plus your calendar settings (which tables are in the calendar and which columns they use for the date and the done checkbox, colours, hidden sources, and the table new events go into by default). A plugin gets them only if its manifest declares `calendar`; plugins that do not declare it can still only add their own table to the calendar. Once granted, a plugin changing a colour or adding or removing a table in the calendar changes the same settings as the "Calendars" list in the calendar's left panel, for the current vault only; overlays can be read but not changed. While a plugin is subscribed, the host refreshes these sources on schedule for it (.ics subscriptions go online; the timer is shared with an open calendar, so nothing is fetched twice). The same capability lets a plugin add, remove, rename and immediately refresh .ics subscriptions or import a local .ics text; it is the same list as "Subscriptions" in the calendar settings. Since 2026-12-24 it can also replace the content of an imported calendar in place (`ctx.calendar.ics.replaceText`), keeping its name, color and visibility; subscriptions with an address cannot be replaced this way. The detail page line gains "read Agent schedules, .ics subscriptions and calendars in the vault on the other side, manage .ics subscriptions and change calendar settings". Plugins can also open a note and jump straight to a heading (`ctx.app.openNote(path, { heading })`); add `preview: true` to open it in the link preview card first (the same card as clicking `[[note#heading]]` in a note, with Expand, New tab and Split in its header, the last two not on phones; when the person has link previews off, it opens as usual), put one button (such as Undo) on a notification, and, if they declare `databases`, mount the field list from the host's event card (title, time, properties) into their own card with `ctx.ui.mountRecord`; edits go straight back to the table. Dashboard cards and a plugin's own scheduled reminders are not open yet. Since 2026-11-15, an .ics subscription or imported calendar whose events have a location, description or link gains `location`, `description` and `url` columns (named in the interface language); an event without that item leaves the cell empty. Older hosts only have the name and date columns. API details are in the section on the `calendar` tier of `ctx.calendar` in the plugin development skill. A plugin that declares `calendar` can also take over the calendar and to-do sources in Muse cards with `ctx.calendar.registerSourceOpener`: when you click such a source, the host hands the plugin whether it is an event or a to-do, the linked words, the date if there is one and where you clicked, and the plugin shows a small card for that item in place (⌘ / Ctrl-click, or an entry with no click position such as the home suggestion card, switches to the calendar on that day instead). If the plugin can't tell which item it is, it opens the calendar on that day itself; if it returns false, the host only switches to the calendar, as before.

With `ctx.calendar.ics`, an ID from `importText(name, text, onSaved?)` or `true` from `replaceText(id, text, onSaved?)` means the events are available in this window. Both methods call the optional `onSaved(saved)` callback synchronously after applying the events to report whether the changes were saved. A `null` import result or a `false` replacement result leaves the content unchanged and skips the callback. Older hosts ignore the callback. Treat the save status as unknown if you receive no result.

`refresh(id)` returns `true` only when this request's updates were applied and saved. It returns `false` if another refresh supersedes it, the calendar was removed, it has no subscription URL, or fetching or saving failed. If saving fails, the host warns the user. Events remain available in this window and may be lost when it closes. The snapshot field `icsSubscriptions[].error` reports fetch errors only.

### Spaces and the Ribbon shelf

Set `"autoDesktopShortcut": true` in a bundled Space’s `spaces/<slug>/space.json` to create a shortcut on the system desktop when the installed desktop app first registers the Space for an enabled plugin. Moving or deleting the shortcut is respected across plugin reloads, updates, and app restarts. Users can create it again from the Space menu. Older hosts ignore the field.

Launcher and home-style plugins can list your Spaces, open one with a click, show their icons and a status line (continue a chat, the latest note, the next event, unread count), and rearrange the order of Spaces and the shelf folders on the Ribbon from their own view. A plugin gets this only if it declares `spaces`; it changes the Ribbon's own order, so a drag in the plugin moves the Ribbon too, and the other way round. When a Space's icon changes (say its plugin updates), the icon drawn in the plugin changes with it. From 2026-11-09, right-clicking a Space in a plugin opens the same menu as on the Ribbon and Home (`ctx.spaces.contextMenu`, with room for a few items of the plugin's own at the end), a plugin can ask whether clicking a Space opens it in its own window (`opensElsewhere`), and the Store and Achievements tiles are followed by first-party Ribbon entries such as the activity center. The detail page gains "open Spaces and rearrange the order of Spaces and shelf folders on the Ribbon". API details are in the `ctx.spaces` section of the plugin development skill.

Three smaller pieces: plugins can read the signed-in name (`ctx.app.watchAccountName`, the nickname if there is one; the name only, never a token), get Bing's daily wallpapers (`ctx.wallpaper.bing`, fetched by Forsion), and open a right-click menu styled like Forsion's own (`ctx.ui.contextMenu`). Long menus scroll when the window is short, and a checklist menu can stay open after a click so you can tick several items in one go. Plugins can also read the motion preference (`ctx.app.motion`, from 2026-11-09): when the system asks for reduced motion, or the user picked fade only in Settings, skip movement and scaling, the same rule Forsion's own interface follows.

After a first-party bundled plugin uses a reset card, it can call `ctx.app.showResetCardCeremony?.({ before, after, remainingCards, cardType })` to show the same card animation as the account menu. Calls from other plugins do nothing. Pass `before` and `after` exactly as the quota fields from the server's `/token-quota/my`. `cardType` is optional (from 2026-12): pass the card type from the server's card-use receipt (`reset_card`, `reset_card_plus`, `reset_card_pro`, `reset_card_max`, `reset_card_ultra`) and the animation names the card that was used. If it is missing or unknown, the animation just says "reset card". Older hosts ignore the field.

After a first-party bundled plugin uses a card or changes the quota on its own page, it can call `ctx.app.accountQuotaChanged?.()` (from 2026-12, no arguments) to tell the host the quota changed. The host reads `/token-quota/my` again, and the account menu and the quota notice in chat update. Plugins can't write the host's quota state directly; they can only trigger a re-read, and reads sent before it can't overwrite the new result. Calls from other plugins do nothing, and older hosts don't have this method.

The core plugin that takes over Home gets a set of Home-only APIs (`ctx.home`: the host draws card contents into the plugin's slots, reads and writes the Home layout, and passes on the Edit Home command). Other plugins don't get it and can't ask for it.

## Creating agents and importing chats (2026-11-16+)

A "move from another AI" plugin can create an agent for you and write the old chats from an export file as sessions under it: opening one shows the original chat, and you can keep talking. The plugin must declare `agentImport` in its manifest to get `ctx.tangu.createAgent` / `ctx.tangu.importSessions`; the plugin's detail page then lists "create agents and import chats".

- **Which device**: on desktop they go into the local engine, on phone and web into the cloud. Nothing syncs across devices: chats imported on the desktop do not show up on the phone, so import again on the phone to use them there.
- **Append only**: the same chat from the same source a second time comes back as "exists" and the session is left as it is, so anything you added by continuing it is never overwritten.
- **Kept as they were**: original titles and times; they sort by their own dates instead of jumping to the top, show no unread dot, and no background job (titles, memory tidying) runs on them.
- **Session shape**: the same as a new Chat (no project), under the given agent, not in its private chat.
- Times are milliseconds. Pass as many chats as you like; the host batches them and reports progress after each batch. Errors are returned, not thrown: `{ ok: false, error, results }`, with the batches already written listed in `results`.

See the capability table of the plugin development skill (the `ctx.tangu.createAgent` / `ctx.tangu.importSessions` row) for the details.

## Bundled MCP servers, hooks and file events

A plugin can ship its own MCP servers (only ones that run on this computer). Once it is installed and enabled, Tangu gains those tools; disabling the plugin stops them. Settings → MCP lists them with the plugin they come from; to turn them off, disable the plugin in plugin settings. Like MCP servers the user adds, these tools load on demand by default: each request carries one catalog line per tool (its name and the first line of its description), and the AI loads a tool before calling it. Make the first line of each description say on its own what the tool does. For a server needed on every turn, set `"deferLoading": false` in its declaration to keep its tools loaded. A plugin can also ship hooks that are notified when a session starts, when a tool has run and when an answer ends, for auditing or archiving. These hooks only watch: they cannot block anything or add to the conversation. Settings → Hooks lists them too, marked "Observe only".

Plugins can also receive file events in your vault: files created, deleted, renamed or moved in Forsion, changed by another program or by Tangu, and switching vaults. Backlink and tidy-up plugins use this to keep up with changes without rescanning the vault again and again. For the API, see the plugin development skill's sections on bundled MCP servers and hooks and on vault file events (`ctx.app.onVaultEvent`); how a plugin command hands query results back to Tangu is in the "`invoke`" section.

## Plugins in multi-account mode (2026-11-21+)

The local engine can run in "multi-account mode": several accounts on one machine share one engine process, and each account's chats, agents, memory, skills and files live in that account's own folder. In this mode the engine takes only two things from a plugin bundle, both read-only: the agent personas in `agents/` and the skills in `skills/`. It does not load the engine code in `tangu-plugins/`, and it does not start the plugin's own MCP servers or hooks. If a plugin should work in this mode, put its core abilities in personas and skills rather than in an engine plugin. The default single-user mode is unchanged and still loads everything.

### Scripts in skills (2026-11-23+)

Multi-account mode has no `run_bash`, so the agent cannot start arbitrary commands. When a skill needs to run code, such as transcribing audio, put the script in the skill folder, for example `skills/<skill>/scripts/transcribe.py`. The agent runs it with the `run_plugin_script` tool and passes three things: the skill name, the script's path inside the skill folder, and a list of arguments. Say in the skill's `SKILL.md` how to fill in all three. The rules:

- **Only the original in the plugin bundle runs.** Copies of the skill in the account folder do not run, and neither do scripts the agent wrote. A file in the bundle that links outside the bundle does not run either. If the agent passes the absolute path of the account copy, the engine runs the bundle original instead.
- **Supported types:** `.py` (python3), `.js` / `.mjs` / `.cjs` (the engine's own Node), and `.sh` (sh). There is no shell: arguments are passed as a list, exactly as given, with no quoting, globbing or variable expansion.
- **Where files go:** the script starts in the turn's working directory, which is inside the account folder. Any argument that looks like a path (absolute, or containing `..`) must point inside the account folder. Values that start with `~` are refused; URLs are not checked. Keep input and output files in the account folder.
- **Environment:** only `PATH` and the language and time zone variables are passed through. `HOME`, `TMPDIR` and `XDG_CACHE_HOME` point to a temporary folder for this run, whose path is also in `FORSION_SCRIPT_SCRATCH`, and that folder is deleted afterwards. Scripts get no sign-in details and no API keys, so do not rely on either. Python does not write `.pyc` files or read the user's site-packages: dependencies must be installed on the machine or shipped in the bundle.
- **Limits:** only one script runs at a time on the whole engine, and the rest wait in a queue. By default a script may run for 5 minutes, use 2 GB of temporary space and print 1 MB to stdout. A script that goes over is stopped together with any processes it started. What the script writes into the account folder counts toward that account's disk limit.
- **Afterwards:** symlinks the script left in the account folder are removed. Hard links shared with a file outside the account folder are broken: a name the script created is removed, and an existing file keeps a copy of its own. The model gets back the exit code, stdout and stderr. Any exit code other than 0 counts as a failure.
- **Only the skill folder counts:** code elsewhere in the bundle, such as `tangu-plugins/`, never runs as a script, not even through a symlink. The tool is not available on Windows hosts.
- **Scripts may run as a separate user (2026-11-25+):** some deployments run scripts as a separate system user instead of the engine's own. The script can then read and write only this account's folder (except the account database, `state.db*`), the temporary folder for this run, and files on the machine that everyone can read. Other accounts' folders and the engine's own files are out of reach. When the script ends, every process it started ends too, including ones that left its process group. So do not assume the script runs as root, do not write outside the account folder and the temporary folder, and make sure dependencies shipped in the bundle are readable by everyone. If such an engine cannot switch users, it does not run the script and the tool returns an error.

Single-user mode does not have this tool; the agent runs the same script with `run_bash` there. Write both ways into the skill: use `run_plugin_script` when it is available, otherwise `run_bash`.

**Transcribing audio a script hands back** (2026-11-25+): have the agent call `transcribe_audio` with the script's audio path in the same turn. The temporary folder is deleted when the turn ends, so a later turn cannot find the file, and the plugin's UI cannot reach files on that machine either. In multi-account mode the tool only uses Forsion cloud transcription, billed by audio length, and only reads files in the current account folder, including this turn's temporary folder. Cloud transcription takes 16-bit PCM mono WAV (16 kHz) up to 20 minutes and the engine splits it itself; other formats are refused, so convert to that WAV in the script. Single-user mode is unchanged: with the desktop app running, the desktop's speech recognition does it.

**How the UI half knows to use this path:** when the host declares `window.tangu.executionCapabilities.pluginScripts === true` (with `host` false), the engine has no shell and only runs scripts that ship inside the plugin. Switch the task text to `run_plugin_script` and do not save media into the vault (a script can only write the account folder). With `host` true, keep using `run_bash`. With neither, only do work that needs no script. On device pages the token in the config can be an empty string or the placeholder `tunnel`; then send engine requests without `Authorization` and let the page carry the identity.

## Folders, file times, renaming and moving in the vault (2026-11-16+)

Plugins can create folders, read a file's size and times, and rename or move files in the vault, the same way you do it in the file tree: renaming or moving a note rewrites the `[[links]]` to it across the vault, editors that have it open follow, and its subnotes move with it. All of these need an open vault; older hosts don't have them, so check with optional chaining.

```js
await ctx.app.createFolder?.('Plugins/my-plugin/Archive')
const info = await ctx.app.stat?.('Notes/Idea.md')        // { kind, size, mtime, ctime } or null
const moved = await ctx.app.movePath?.('Notes/Idea.md', 'Plugins/my-plugin/Archive')
const renamed = await ctx.app.renamePath?.(moved, 'Idea (done)')
```

- `stat` tells you whether the path is a file or a folder, its size in bytes, and when it was modified and created (milliseconds; `ctime` is `null` where the file system doesn't record it). A missing path, or no open vault, gives `null`. The web version has no file times, so the method is absent there.
- `renamePath` takes the new name without a folder; a missing suffix such as `.md` or `.db` is added back, and a rename can't change the file type. The destination folder of `movePath` must already exist; an empty string means the vault root. Both return the new path.
- A plugin's own things are changed directly: files in its work folder, and files and folders the plugin itself created during this run (new files written with `writeFile` or `writeBytes`, folders made with `createFolder`). Before changing any other file, Forsion asks you once (Allow / Cancel, with Cancel focused); if you cancel, the plugin gets a `user_declined` error and nothing changes.
- Not done: moving a table (`.db`) or a folder that contains one, renames that change the file type, renaming images and PDFs, moving a note's subnote folder (`.fd`) on its own, and moving into a folder that doesn't exist. If the file was moved but the links could not all be updated, the error says where the file is now.

## Choosing a folder and listing local vaults (2026-11-27+, desktop only)

Backup and export plugins need the user to pick a folder outside the vault, and need to know which vaults are on this computer. Both methods exist only in the desktop app; on web, mobile and older versions they are absent, so check with optional chaining and don't draw the button when they're missing.

```js
const dest = await ctx.app.pickFolder?.({ title: 'Where should backups go?', defaultPath: lastDest })
if (dest) { /* the user picked a folder (absolute path) */ }

const vaults = (await ctx.app.vaults?.()) ?? []
for (const v of vaults) console.log(v.name, v.root, v.current ? 'open' : '', v.cloud ? 'cloud' : '')
```

- `pickFolder` opens the system "choose folder" dialog, where new folders can be created, and resolves with the absolute path the user picked, or `null` if they cancel. `title` is for display only (shown in the dialog on macOS, truncated when long); `defaultPath` is used only when it is an absolute path. Call it only when the user clicks a button.
- Picking a folder **grants nothing**: it does not become a local project, the device page can't browse it because of this, and the vault-path methods on `ctx.app` still only work on the open vault.
- `vaults` lists the vaults on this computer, each as `{ root, name, current, cloud }`. `root` is the absolute path, `name` the folder name, `current` marks the one that is open (all `false` when none is), and `cloud` marks the local mirror used in Penzor Cloud's cloud mode (it appears only while it is open). Vaults whose folder was moved, or that sit on an external drive that isn't plugged in, are still listed: handle failures yourself before reading or writing by path, and don't treat "can't read it" as "the vault was deleted".
- **A read failure is not an empty list**: when Forsion can't read its vault settings (a damaged file, no permission), `vaults()` rejects instead of returning an empty array; `[]` means there really are no vaults. Before using the list for cleanup decisions such as deleting old backups, treat a rejection as "unknown".
- After startup quarantines damaged settings and rebuilds the default vault, `vaults()` still rejects with `amadeus-config-unreadable` until valid settings are restored or the user successfully adds or removes a local vault.
- Like `vaultRoot()`, `root` can contain the user name and similar details; don't store or report it by default.
- After the plugin is turned off (including while the dialog is still open), both methods reject with `Error('plugin-disposed')`.

## Clipboard, pasting into the previous app, and files in and out (2026-12-24+, desktop only)

All three exist only in the macOS and Windows desktop app. On web, mobile, the device page and older versions the objects are absent: check with optional chaining and don't draw the button when they're missing.

### Clipboard: `ctx.clipboard`

Present only when the manifest declares `"capabilities": ["clipboard"]`; add `"pasteToApp"` to use `pasteToLastApp`.

```js
startButton.onclick = async () => {
  const w = await ctx.clipboard?.watch(onCopy, { ask: true, excludeApps: settings.excluded })
  if (!w?.ok) showWhy(w?.reason)      // 'unsupported' | 'undeclared' | 'needs-permission' | 'denied'
}
function onCopy(e) {
  if (e.type === 'text') add(e.text, e.app?.name)        // e.app = { id, name } or null
  else if (e.type === 'image') addImage(e.png, e.width, e.height)
  else if (e.type === 'files') addFiles(e.paths)         // absolute paths
  else if (e.type === 'skipped') note(e.reason)          // 'concealed' | 'too-large' | 'excluded', no contents
}
```

- **The user agrees first**: the dialog appears only with `ask: true`, so pass it only from a button the user pressed. At startup call `watch` without `ask`: it resumes if the user agreed before, and otherwise returns `needs-permission` and shows nothing. The user can take the permission back in Settings › Extensions › Plugins.
- **Contents marked "don't record" never reach a plugin**: Forsion checks the marks password managers and similar apps put on the clipboard (nspasteboard Concealed / Transient / AutoGenerated on macOS, `ExcludeClipboardContentFromMonitorProcessing` and others on Windows) before reading, and doesn't read marked copies.
- Copies made in `excludeApps` (compared with `e.app.id`, ignoring case) aren't handed over either. Change the list of a running watch with `setExcludedApps(list)`; `false` means nothing is being watched, or the value wasn't a list of strings (the old list stays). Keep the list in your own settings, and if you can't read it, don't start recording: an unreadable list is not an empty one.
- **The source app is inferred**: the system doesn't say who made a copy. Forsion looks at which app is in front about every 0.4 seconds and treats the apps it saw around the copy as possible sources; `app` is the earliest of them. If any of them is on the list, or one can't be told while the list isn't empty, the copy isn't handed over (`skipped`, `reason: 'excluded'`). An app the user went to and left again between two looks isn't seen, so the list can't stop a copy made there. With an empty list the copy is handed over, with `app` null when it can't be told.
- A copy that came from another device, such as a phone or tablet, carries a system mark on macOS: it is handed over with `app` null, whatever the list says. On Windows the mark isn't recognised, and the copy counts as made in the app in front.
- All windows of your plugin share one list, and the latest one given counts. `watch` without `excludeApps` keeps the list in effect. You can change the list while `watch` is still waiting for the user; it takes effect once `watch` succeeds. The list is gone once every window has stopped, so pass it again with the next `watch`.
- When the user dictates into another app with Forsion's voice input, the clipboard is borrowed for a second or two, and copies made then aren't reported.
- Every Forsion window runs its own copy of your plugin. Each copy goes to **one** of them (the main window when it is open), so call `watch` in every window and share what you store.
- Text is plain text only; images are PNG and larger than 20 MB aren't delivered. What was on the clipboard before, and what you `write` yourself, isn't reported.
- The clipboard is private: encrypt what you store, keep it on this computer, and give the user a way to pause and to delete.

`ctx.clipboard.write(item)` puts something on the clipboard: `{ text }`, `{ image: Uint8Array }` (PNG) or `{ files: [absolute paths] }`. After writing `files`, pasting in Finder / Explorer gives the files themselves.

`ctx.clipboard.pasteToLastApp?.(item)` writes the clipboard, brings back the app the user was in before Forsion, and pastes there:

```js
const r = await ctx.clipboard.pasteToLastApp?.({ text })
if (r && !r.ok && r.copied) toast('Copied. Press ⌘V there.')   // not pasted, but it is on the clipboard
```

When it can't paste, `reason` is `no-permission` (Accessibility is off on macOS; `requestPastePermission()` opens the system setting), `no-target`, `target-changed` (the window order leads to another app than the one last seen in front, for example because that one was minimized or closed; or the front changed while pasting), `no-field` (the window behind is Forsion's own and has nothing to type into), `failed`, `unsupported` or `undeclared`.

Forsion learns the last app in front by looking about every 0.4 seconds while some plugin is watching. When an app is minimized or closed and the system brings the next one forward, that next one counts as the last app. While no plugin is watching, or before another app has been seen, only the window order is used, without this comparison, and the item can land in the app behind.

### Files in and out: `ctx.files`

Nothing to declare. These are files on the user's computer, not in the vault.

```js
el.addEventListener('drop', (e) => {
  e.preventDefault()
  const paths = [...e.dataTransfer.files].map((f) => ctx.files?.pathOf(f)).filter(Boolean)
})
card.addEventListener('dragstart', (e) => {
  e.preventDefault()                                      // replaced by a system drag
  void ctx.files?.startDrag({ paths: selectedPaths })     // several at once is fine
})
```

- `pathOf(file)` returns the absolute path of a dropped file or folder, or `null` for a picture dragged from a web page, which has none. Call it synchronously in the `drop` handler.
- `startDrag({ paths })` drags real files, as if from Finder / Explorer; the originals don't move. Paths that are gone are left out and returned in `missing`. It only starts while the mouse button is down: if the user let go first, the reply has `released: true` and there is nothing to tell them. For contents that have no file yet use `startDrag({ data: [{ name, bytes }] })`: Forsion writes temporary files for the drag and removes them later. The system doesn't say whether the user dropped them anywhere, so don't report "delivered".
- `stat(paths)` takes up to 200 paths. `state` is `ok`, `missing` (nothing is there) or `unknown` (no permission or a disk error); **don't treat `unknown` as a deleted file**.
- `thumbnail(path, size?)` returns a preview or the file's icon as a data URL, and `reveal(path)` shows it in Finder / Explorer.

### Hand files to another plugin: `ctx.handoff`

Available in desktop versions after 2.15.15; check first: `ctx.handoff?.…`. Absent on web, mobile and older versions.

One plugin makes some files and another takes them further, such as finished clips going to an editor. The user presses a button the host draws, the host copies the files into a new folder of the open library, and the receiving plugin writes the document that uses them and opens it. Only the user can start it: there is no method that starts it, a script clicking the button does nothing, and the agent cannot reach it.

**The sender** places the button:

```js
const send = ctx.handoff?.mountButton(el, {
  to: { id: 'my-editor', name: 'My Editor', minVersion: '1.2.0', market: 'market-…' }, // as in requiresPlugins in the manifest
  receiver: 'video-project',
  sessionId,                                        // the chat the clips are in; leave it out for library files only
  files: [{ video: ticketId, clip: 0, title: 'Sea' }, { path: 'Trips/map.png', title: 'Map' }],
  title: 'Tidal hours',
  data: { width: 1920, height: 1080 },              // whatever the receiver documents: JSON, up to 64 KB
  label: { zh: '去剪辑', en: 'Edit' }, icon: 'scissors', look: 'main',
  note: { zh: '带 2 个镜头，跳过 1 个', en: '2 shots, 1 skipped' },
})
send?.update(next); send?.dispose()
```

- `files` takes up to 200 entries of two kinds: a finished clip from `ctx.media` (its chat must be in a mode your plugin adds), or a file of the open library. A clip of another chat or a file outside the library is refused, and nothing is written. With no files the button is there but cannot be pressed, and a missing plugin is not mentioned yet.
- `title` is the name for what is made; without one the title of that chat is used.
- Use `note` to say what goes along and what is left out. The user should see it before pressing.
- The button is drawn in two parts: `[data-part="send"]` (the `note` and the button) and `[data-part="said"]` (when it did not work: which files, and why).
- While the other plugin is not installed, turned off, too old, or has no such `receiver`, the note says what is missing and the button takes the user to the plugin store or to that plugin's settings page. You need no check of your own. Do not list the plugin in `requiresPlugins`: your whole plugin would not run without it.

**The receiver** registers in `setup`:

```js
ctx.handoff?.receive({
  id: 'video-project',
  open: async (delivery) => {
    const { name } = await delivery.newFolder(ctx.app.workFolder(), delivery.title || 'Untitled')
    for (const [i, f] of delivery.files.entries()) await delivery.save(i, `media/${i + 1}-${f.name}`)
    const path = await delivery.finish(`${name}.myedit.md`, projectText(delivery))
    ctx.app.openFile(path)
  },
})
```

- `newFolder(parent, name)` always makes a new folder. Characters a file system refuses are dropped and a taken name gets a number, so use the returned `name`. `parent` cannot be the library root and is made when missing. Call it once per delivery; after that you can only write inside the new folder.
- `save(index, relativePath)` copies one file; the original stays as it is. `files[i].name` can be used as a file name as it is, but two files may have the same one. Where a file came from is not told.
- `finish(fileName, text)` writes the document last; `text` cannot be empty. The handoff is over once it is written, and an error while you open your view does not undo it. It refuses when a file was not copied or a copy has been changed since, so there is never a document with files missing.
- If `open` throws, returns before `finish`, or takes no step for 60 seconds, the host removes what this delivery wrote and tells the user. Files that were in the library before, and anything that may not be from this delivery, stay. If the app quits halfway, that happens at the next start.
- Online libraries are not supported; the button says so.

In your README, name the `receiver`, the files it takes and what it reads from `data`, so senders can fill it in.

## Templates and new notes (2026-11-16+)

Forsion has templates of its own: the notes in the vault's `templates/` folder, with `{{date}}`, `{{date:format}}`, `{{time}}` and `{{title}}` filled in on insert (formats from `.obsidian/templates.json`); the daily note's folder, name and template come from Settings or `.obsidian/daily-notes.json`. A Templater-style plugin, or one that gives new notes in a folder a template, should plug into these rather than ship a second template picker.

A template processor gets the template's raw text before Forsion fills in its variables; processors run one after another in registration order. Returning `null` leaves the text unchanged; throwing cancels that insert, and the notice names the plugin; if the plugin is disabled or reloaded halfway, that processor counts as unchanged and the next ones still run. If the library, the pane or the note changed while waiting, nothing is inserted. `folders()` adds folders to the template picker. It covers two flows: inserting a template picked in the template picker (`kind` is `'insert'`), and creating a daily note (`'daily'`).

```js
const off = ctx.registerTemplateProcessor?.({
  id: 'tp',
  name: 'Templater',
  folders: () => ['Templates'],
  process: async (source, { templatePath, targetPath, kind }) => render(source, targetPath),
})
```

A new note's first content: when someone creates an empty note, Forsion asks plugins for its content before writing it. The first plugin that answers with something other than `null` has its content written together with the new note, so the editor opens on it. It is asked for every "New note" entry point (including a plugin calling `ctx.app.createPage()`, whose own provider is asked too), a new note in a folder, child notes, creating a note from the quick switcher, opening a `[[link]]` to a note that doesn't exist yet, and a new daily note when no daily-note template is set. It is only not asked for files plugins write themselves with `writeFile`, `writeBytes` or a file creator, rows added to a table, and files that arrive through sync. A plugin may ask the user something; if it takes a while, Forsion shows "<plugin> is preparing this note…" with Cancel. On Cancel, or with no answer after 10 minutes, the note is created empty as before.

- `signal` aborts when Forsion stops waiting for the plugin: Cancel, the 10-minute limit, a library switch, the plugin being disabled or reloaded, or the note having been created. When it fires, the plugin should close its prompt; an answer that arrives later is ignored.
- A library switch while waiting: the note is not created, and a notice says why.
- If you moved to another pane or note while waiting, the note is still created but you are not taken back to it: "New note" shows a "Created …" notice with an Open button, and a child note's link is still inserted into its parent.

```js
ctx.registerNoteBirth?.({
  id: 'folder-templates',
  initial: async ({ path, folder, signal }) => (folder.startsWith('Journal') ? render(journalTemplate, path) : null),
})
```

Both methods return a function that removes the registration, and Forsion removes it too when the plugin is disabled. Older hosts don't have them. Don't replace them with "wait for the file-created event, then `writeFile` into the note": measured, the open editor never sees that write, and once the user types and saves, the template is moved into a "conflict" copy.

## Inserting into a note (2026-11-16+)

`ctx.app.insertMarkdownAt` inserts Markdown into the current note and does three things the older `insertMarkdown` can't: `where: 'caret'` inserts inside the line the caret is on (when the content is a single paragraph; selected text is replaced, as typing would); `cursorMarker` is a marker string you put in the content, which Forsion removes after inserting and puts the caret there; and when nothing could be inserted, it tells you why. Every insert is its own undo step.

```js
const page = ctx.app.getPage()
const r = ctx.app.insertMarkdownAt?.(page.token, 'Hello {{cursor}}', { where: 'caret', cursorMarker: '{{cursor}}' })
// r = { ok: true } or { ok: false, reason: 'stale-token' | 'no-note' | 'empty' | 'read-only' | 'no-editor' }
```

- `read-only`: the note is in reading mode or locked, and nothing was inserted; you can ask the user to switch back to editing. `no-editor`: the editor isn't ready yet, or it is in source mode. `stale-token`: the user has switched to another note, or the plugin was disabled or reloaded.
- A marker in front of syntax at the start of a line, such as `#` or `-`, would change the Markdown structure; then the content is inserted as written and the caret is not placed.
- Older block notes have no caret, so `'caret'` falls back to the end of the note. On hosts without the method, fall back to `insertMarkdown`.

Editor extensions (`ctx.registerEditorExtension`) receive the Forsion editor's own ProseMirror, so besides handling keys and adding decorations they can change text and move the caret (the LaTeX Suite plugin jumps the caret between placeholders this way). But if all you need is "insert a template at the caret and put the caret on a marker", use `insertMarkdownAt` above first: parsing, undo and the read-only check are handled for you.

## Network access and third-party libraries

The desktop app's Content Security Policy (CSP) blocks loading **scripts** from other sites, so bundle third-party libraries into the plugin's own `main.js` (there is no size limit). **Network requests are not limited by the CSP**: it allows `https:` and `wss:`, and when an API sends cross-origin headers (`Access-Control-Allow-Origin`) the plugin can call it with `fetch` directly. When an API doesn't send that header, the request fails (`TypeError: Failed to fetch`) because of the browser's cross-origin rules (CORS), not the CSP.

For those APIs use `ctx.net.request`, which Forsion's main process sends on the plugin's behalf (2026-11-16+, desktop only; web, mobile and older hosts have no `ctx.net`, so check before using it). The plugin first lists the hosts it will reach in the manifest's `network` array:

```json
{ "network": ["api.example.com", "*.cdn.example.com"] }
```

```js
const res = await ctx.net.request('https://api.example.com/v1/items', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify(query) })
if (res.status === 200) render(res.json())
```

- Write host names only, with no scheme, port or path. `*.example.com` covers subdomains at any depth but not `example.com` itself; list both if you need both. The main process reads this list from the manifest on disk for every request. The plugin's detail page, the store facts of an installed plugin and the sandbox install confirmation show "Accesses: …"; it is not shown before a store install yet.
- Only https on the default port (443). Hosts written as IP addresses, or that resolve at connect time to local, private or reserved addresses, are refused; at most 5 redirects, and every hop is checked against the list again. Forsion's cookies and sign-in are never attached: send your own `Authorization` header if the API needs one.
- The response is at most 10 MB after decompression; `timeoutMs` defaults to 30 seconds and is capped at 60; each plugin can have at most 8 requests in flight; requests still pending when the plugin is disabled fail.
- `res` has `status`, `headers` (lower-case names), `bytes`, `url` (the final URL after redirects), `text()` and `json()`. 4xx and 5xx responses resolve normally; only transport problems reject, with an error whose `code` is `net_domain_not_declared` (not in your list), `net_blocked_address`, `net_timeout`, `net_too_large`, `net_bad_url`, `net_bad_request` or `net_failed`.
- https APIs that send cross-origin headers can still be called with plain `fetch`.

### Downloading large files into the vault: `ctx.net.download` (2026-12-24+)

`ctx.net.request` reads the whole response into memory and stops at 10 MB. For larger files use `ctx.net.download`, which writes to the open local vault as the data arrives:

```js
if (ctx.net?.download) {
  const { path, bytes, contentType } = await ctx.net.download(fileUrl, 'Attachments/video.mp4', {
    onProgress: ({ bytes, total }) => show(total ? `${Math.round(bytes / total * 100)}%` : `${bytes} B`),
    signal: controller.signal,
  })
}
```

- The method exists only on desktop while a local vault is open; it is absent on online vaults, web, mobile and older hosts. Switching vaults changes the answer, so check right before each use.
- The hosts you can reach, https only and the check on every redirect are the same as for `ctx.net.request`. It always sends a GET, and you cannot add request headers.
- `path` is relative to the vault, and missing folders are created. If something already exists there it fails with `net_exists`; nothing is overwritten.
- The file appears at `path` only when it is complete. When it is cancelled, the connection drops, the disk is full or the vault is switched, the call fails and leaves no partial file and no empty folders.
- `maxBytes` is the largest size to accept: 1 GiB by default, 5 GiB at most. There is no limit on the total time; 60 seconds without new data fails with `net_timeout`. A plugin can run 3 downloads at once, all plugins together 6; any more fail immediately, so queue them yourself.
- `onProgress` is called about five times a second; `total` is `null` when the server does not say how large the file is. `contentType` is what the server sent, or `null`.
- Cancelling through `signal` throws an `AbortError`. For other failures read `err.code`: in addition to the codes above there are `net_exists` and `net_write_failed` (the network was fine but the file could not be saved: disk full, no permission, or the vault was closed or switched; retrying the same link will not help). A 4xx or 5xx answer is `net_failed` with the status in `err.status`; an expired signed link is usually 403, so fetch a new link and try again.

The web and mobile versions have different CSPs; test there separately.

## Websites the user adds, and playing video from them: `ctx.sites`, `ctx.ui.mountVideoPlayer` (2026-12-27+)

When you know the hosts in advance, `network` is enough. A plugin whose websites are added by the user while using it (subscriptions, rules, a self-hosted service) puts `"userSites": true` in its manifest and asks for each one with `ctx.sites`. Desktop only, so check `if (ctx.sites)`.

```js
const { allowed, refused } = await ctx.sites.request([{ host: 'www.example.com', reason: 'Search and episodes' }])
if (allowed.includes('www.example.com')) {
  const res = await ctx.net.request('https://www.example.com/search?q=…')
}
```

- Forsion's main process draws the permission window, out of the plugin's reach. It lists each host with your `reason` (one line, up to 80 characters), and the user can allow only some of them. Ask for up to 20 at a time.
- Hosts already answered are not asked about again, so call `request` before every use. Closing the window is not a refusal, but the same host is not asked about again during this run; after 3 windows in a row without a yes no more open until the plugin restarts.
- Permission covers the exact hostname and excludes its subdomains. Omit the port when requesting permission. `ctx.net.request` still requires HTTPS on port 443, rejects private addresses and checks every redirect. A redirect to a host that was not allowed fails with `net_domain_not_declared`, and `err.host` names it so you can ask the user.
- In Settings → Plugins → your plugin the user sees every website they answered about and can take each one back. That applies to the next request at once and cuts video that is playing. `ctx.sites.subscribe(cb)` tells you when answers change, `list()` reads them, and `forget(hosts)` gives up websites you no longer need (refusals stay).
- Permission belongs to this plugin on this computer and is removed when the plugin is uninstalled.

### Finding the video of a page: `ctx.sites.findVideo`

On many websites the video address only appears after the page's scripts ran. `findVideo` opens the page in a hidden, separate browser session and reports the video addresses it asked for, playlists first:

```js
const [video] = await ctx.sites.findVideo('https://www.example.com/play/1-1', { timeoutMs: 20000, signal })
// { id, url, referer, kind: 'hls' | 'file' }
```

- Top-level pages in `findVideo` and `openCheck` require HTTPS on port 443. Pages may load scripts and embedded players from other public hosts. HTTPS and WSS requests within the page may use port 443 or ports 1024–65535, except the ports browsers block, such as 6000.
- You get addresses, never the page's content or cookies. The page starts signed out unless the user completed an `openCheck` on that website, in which case it uses the state left by the check. It cannot open windows, download or ask for permissions, and is destroyed afterwards. It waits 25 seconds by default, 45 at most. Each plugin can open up to 2 pages at a time.
- On failure read `err.code`: `sites_not_allowed` (`err.hosts` are the hosts the user still has to allow), `sites_no_video`, `sites_timeout`, `sites_busy`, `sites_check_needed` (the website answered 401, 403, 429 or 503), `sites_bad_request`, `sites_unreadable` (the saved permissions cannot be read, so nothing counts as allowed), `sites_failed`.
- When a website wants to check that a person is there, `ctx.sites.openCheck(page)` shows the page in a window. The user completes the check and closes the window, then you try again. What the check left behind is used only for this plugin's later access to that website and goes away when the plugin stops. Forsion never completes a check for the user.

### Playing it: `ctx.ui.mountVideoPlayer`

```js
const player = ctx.ui.mountVideoPlayer(el, {
  source: { found: video.id },            // or { url, referer }; the host must be allowed
  startAt: 312,
  next: { label: 'Next episode', run: playNext },
  onState: ({ phase, position, duration }) => {},
  onError: async (e) => {
    if (e.reason === 'not-allowed') {
      const { allowed } = await ctx.sites.request(e.hosts, { videosFrom: 'www.example.com' })
      if (allowed.length) player.update({ source: { found: video.id }, startAt: e.position })
    }
  },
})
```

- This is Forsion's own player and controls. It plays HLS (m3u8) and single files the browser supports (mp4, webm and so on). Give `el` a height.
- Pass `source: { found: video.id }` to play a video found by `findVideo`. These videos can use HTTPS on port 443 or ports 1024–65535. If you supply `source: { url }` directly, the initial URL must use HTTPS on port 443.
- For either source, child playlists, segments, keys and media redirects may use HTTPS on port 443 or ports 1024–65535. The main process sends the Referer the website's own player used. It checks permission by hostname for every URL and redirect and rejects IP literals and private addresses.
- Video is often stored on another host, and that host changes. Ask with `videosFrom` and the window also offers to play this website's videos from other addresses later without asking. That covers only videos `findVideo` saw on that website's pages, and a host the user refused stays refused. With `videosFrom`, every host must be one that `findVideo` or the player's `not-allowed` reported; anything else rejects with `sites_bad_request`.
- The `reason` passed to `onError` can be `not-allowed` (see `hosts`), `expired` (call `findVideo` again after a 401, 403, 404 or 410), `unsupported` (the format or its encryption) or `network` (an interrupted read). Opening a fifth player in one activation stops the oldest one with `network`. Pass the position where playback stopped (`position`) back as `startAt`. Without `onError` the player shows the reason itself.
- `phase` is `opening`, `playing`, `paused`, `buffering` or `ended`, reported about once a second while playing. Storing the position is up to the plugin.
- `update({ source })` switches to another video, or retries the same one; `play()`, `pause()`, `seek(seconds)`, `state()` and `dispose()` do what they say.
- Check `if (player.capture)` first. `await player.capture({ maxWidth: 640 })` returns `{ bytes: Uint8Array, mime: 'image/jpeg', width, height, position }` without a source address or read handle. `position` is the playback time in seconds at capture. The image contains only video pixels, without controls or subtitle overlays. Black frames are valid.
- `player.capture()` defaults to a width limit of 1280 pixels. The player clamps `maxWidth` to 160–1920, limits height to 1920 pixels and scales down only, preserving the aspect ratio. JPEG quality is 0.85.
- Capture waits up to 3 seconds for a seek to finish. It rejects with `err.code === 'player_no_frame'` on timeout, missing frame, playback error, unconfirmed or withdrawn permission, player eviction, source change, retry or unmount (including `dispose()`). Unreadable pixels and encoding failures reject with `player_capture_failed`.
- The player does not support DRM or offer an API to download a whole video.

## Secrets and translation services: `ctx.secrets`, `ctx.registerTranslationEngine` (2026-11-24+)

### Storing API keys: `ctx.secrets`

Desktop only (check `if (ctx.secrets)` first). Values are encrypted with the system keychain and stored on this computer, separately per plugin; they are not synced, not part of plugin data and not in diagnostic snapshots. Uninstalling the plugin without "Keep settings" deletes them.

```js
await ctx.secrets.set('svc.deepl', JSON.stringify({ key }))
const saved = JSON.parse(await ctx.secrets.get('svc.deepl') || 'null')
```

- Methods: `get(key)` (`null` if never set), `set(key, value)`, `delete(key)`, `has(key)`, `keys()`. `has` and `keys` do not decrypt.
- Keys match `^[a-z0-9][a-z0-9._-]{0,63}$`, values are at most 8192 characters, at most 64 keys per plugin.
- Failures carry `err.code`: `secrets_bad_key`, `secrets_too_large`, `secrets_too_many`, `secrets_unavailable` (no system encryption on this computer; nothing was stored, never plaintext), `secrets_locked` (stored but cannot be decrypted right now, e.g. a locked keychain; **not** "never set": don't treat it as empty or overwrite it), `secrets_failed`.
- Never put a saved key back into an input; show "Saved, leave empty to keep it".
- Plugins share the renderer process with the host: per-plugin separation keeps things tidy, it is not a security boundary.

### Offering a translation service to the whole app: `ctx.registerTranslationEngine`

Same gate as `ctx.tangu.translate`. Once registered, users can pick it in the result card's service menu and in Settings → Models → Default models → Translate; when it is chosen, editor Translate, selection-bar translation and other plugins' `ctx.tangu.translate` calls without a `modelId` all go through it.

```js
const off = ctx.registerTranslationEngine({
  id: 'deepl',                       // ^[a-z0-9][a-z0-9-]{0,31}$; registering the same id again replaces it
  name: 'DeepL',                     // a string or { zh, en }
  ready: () => hasKey,               // cheap and synchronous; false hides it from the choices
  translate: async ({ text, to, before, signal }) => callDeepL(text, to, before, signal),
})
```

- `to` is an English language name (`'Chinese (Simplified)'`, `'English'`, `'Japanese'`, `'Korean'`, `'French'`, `'German'`, `'Spanish'`, `'Russian'`; more may be added); map it to the vendor's codes yourself.
- Formulas, code and link targets in `text` have been replaced with markers like `ZXQ1a2b3c4d_0QXZ`; keep them unchanged in the translation. The host restores and checks them; if markers are lost it retries once with the same engine, then fails with `translation_format_lost`.
- `before` is the passage before the selection, for disambiguation only (e.g. DeepL's `context`); don't translate it into the result.
- On failure reject with a human-readable message ("DeepL didn't translate: the key was rejected (HTTP 403)"); that is what the user sees on the card, with the code `translation_engine_failed`. If the chosen service's `ready()` is false the call fails with `translation_engine_unavailable`; the host **never switches services silently**, and the card offers "Retry with Forsion models".
- Disabling or reloading the plugin unregisters it. A choice whose engine is not registered (plugin disabled, web and mobile) counts as no choice and uses Forsion models.
- The choice is stored on this computer and not synced (the keys stay on this computer too).

### The current choice: `ctx.translation`

- `current()` returns `{ engine: { pluginId, id, name } | null, model: { id?, name } }`; `engine: null` means Forsion models (the Translate slot).
- `use(id | null)`: switch to one of **your own** engines, or back to Forsion models; other plugins' engines are refused.
- `subscribe(cb)`: called when the choice or the set of registered engines changes (in any window); returns an unsubscribe function.

### Service menu on the result card: `card.service`

Add `service: true` to `card` in `registerSelectionAction` (only for `output: 'preview'`): the card head's "Machine translation · …" line becomes a small dropdown with the current service, listing every available engine, "Forsion models · <model>" and, when the plugin registered a settings page, "Translation settings…". Picking one changes this computer's choice and reruns immediately. When the action fails the card adds "Retry with Forsion models" (this time only: that run gets `cx.noEngine === true` and its `ctx.tangu.translate` calls skip the engine; if you keep a cache, don't serve this run from the engine's entries or store its result under the engine) and "Open settings". This only matters when `run` translates through `ctx.tangu.translate`.

Write each vendor adapter from the vendor's official API docs, list the API hosts in the manifest's `network`, and call them with `ctx.net.request`.

## Loading package files on demand: `ctx.assets` (2026-12-18+)

`main.js` is read on every launch. Keep multi-MB code chunks, wasm and fonts out of it: ship them under `assets/` in your package and load them when needed. `main.js` is not a module and has no top-level `await`, so load inside an async function and handle failures:

```js
async function loadEngine() {
  const url = ctx.assets?.url('assets/engine.js')
  if (!url) return null // older host, unsupported platform, unsigned package: degrade
  try { return await import(url) } catch { return null } // a URL does not guarantee the load succeeds
}
async function loadCore() {
  const wasm = ctx.assets?.url('assets/core.wasm')
  return wasm ? (await WebAssembly.instantiateStreaming(fetch(wasm))).instance : null
}
```

- Pass `ctx.assets.url(relativePath)` the full path inside your package, `assets/` prefix included. It returns a URL from the host's last verified listing, or `null`, and never throws. You get `null` on older hosts (no `ctx.assets`), outside the local desktop app (mobile and the device page are not supported yet), for packages without an official signature, for files not listed in `SIGNATURE` or not under `assets/`, and once the plugin is disabled. Loading can still fail after you get a URL (the package changed on disk, an update just replaced it), so handle that.
- For now only packages whose root `SIGNATURE` verifies against a key pinned in the app (official packages) get URLs. Only signed files under `assets/` are served, each checked against its sha256 on every request; `manifest.json`, `SIGNATURE` and your entry `main.js` are never served.
- What is deferred is the signature digest check of files under `assets/`: for a package without a main-process half that loads assets through `ctx.assets`, handing out asset URLs checks only `manifest.json` and your entry (the same bytes given to the page), and a file under `assets/` is checked against its sha256 when its URL is fetched. Installing, copying and version snapshots may still read those bytes; packages with a main-process half still check every file when seeded, updated and loaded. Keep your entry out of `assets/`: a package whose entry sits under `assets/` gets no asset URLs.
- For an official plugin to use this, its id and signing public key must be pinned in the app (`desktop/electron/pinnedPluginKeys.json`, or the signing key in the built-in bundle list). Pinning a key only decides whether asset URLs are handed out; it does not ship the plugin with the app or change which app opens a file type by default.
- URLs carry the installed version. After an update old URLs stop resolving; call `url()` again.
- Workers must be same-origin: `fetch` the script and start it from a `blob:` URL. Inside such a worker, relative `import` / `fetch` no longer resolve against your package; pass it absolute URLs from `ctx.assets.url()`.
- Assets are not secret: other plugins in the same window can read them too. Never put credentials in your package.

## Internal APIs: `ctx.internals` (2026-11-16+)

When the public APIs are missing something and you don't want to wait for a Forsion release, internal APIs let you read Forsion's own state or take its internal modules directly. **They are not stable**: everything in them follows Forsion's internals and can be renamed, reshaped or removed in any version, without notice and without counting as a breaking change. Desktop only: on web, mobile and older hosts `ctx.internals` is `undefined`, so always check before use.

There are two levels, both declared in the manifest's `capabilities`:

```json
{ "capabilities": ["internals"], "internalsVerified": ["2.14"] }
```

**Level one, `internals`**: read only. You get frozen copies of the data with no functions in them, so they can't change Forsion.

```js
const k = ctx.internals
if (!k) return
k.stores()                                            // what you can read: page, app, workspace, spaces, commands, ui…
const path = k.read('page', (s) => s.activePage)      // page is the active panel
const off = k.subscribe('page', (s) => s.activePage, (now, prev) => { /* … */ })
k.host.mainWindow                                      // each window runs its own copy of the plugin; do your own vault writes in the main window only
```

- Copies drop functions and class instances; a `Date` becomes milliseconds, a `Map` an array of `[key, value]` pairs, a `Set` an array. The `selector` gets a copy too.
- `subscribe` handles several changes in one turn once, and only calls you when the selected data changed. The host unsubscribes when the plugin is turned off.
- To write, use the public APIs: renaming, moving, folders and file writes are in "Folders, file times, renaming and moving in the vault" above, which ask the user before touching files your plugin didn't create.

**Level two, `internals-raw`**: the real objects of Forsion's internal modules, for reading and writing. Declare it together with `internals`.

```json
{ "capabilities": ["internals", "internals-raw"] }
```

```js
const ids = await ctx.internals.raw.modules()          // which modules you can take
const { usePageStore } = await ctx.internals.raw.import('host:desktop/frontend/src/amadeus/store/pageStore.ts')
```

- Only modules registered in Forsion's shared module table are available (page state, chat state, the layout engine, React and others); unregistered modules and variables private to a function are not.
- **At your own risk**: writing something wrong may not throw; objects you took can't be taken back when the plugin is turned off, so the user is asked to save and reload the window. If you change one of Forsion's own actions, undo it yourself when the plugin is turned off.
- For note files, still prefer the public APIs: Forsion's writes check for conflicts, rewrite links and record deletions for sync, and going around them loses data.

**How the plugin page and the store show it**: plugins that declare internal APIs carry a badge in Settings → Plugins (a stronger one for level two), and the detail page states the risk. Use `internalsVerified` to list the Forsion versions you checked (minor versions only, such as `"2.14"`). When the user's version isn't listed, the detail page says it wasn't checked on this version. That is a label, not a block.

**When it fails**: errors that a plugin declaring internal APIs doesn't catch are counted against it. Three within a minute and Forsion turns it off and tells the user, who can turn it back on in the plugin page. A copy loaded for development in the sandbox is never turned off this way; its errors go to the console as usual.

**Store listing**: level one is reviewed as usual. Level two needs an application: in the submission's internal APIs reason field, say which modules you need and why the public APIs are not enough. Review is per version, so each new version is reviewed again before users get it. The desktop app won't install an unapproved version from the official store. Development loads, manual installs and third-party store sources aren't affected.

Check it with `node check-plugin.mjs <plugin folder>`: it reports use without declaring, declaring level two alone and reaching into React's internals, and lists the level-two modules the plugin takes.

## Access the host through `ctx.host`

In `setup(ctx)`, `ctx.host` refers to Forsion. An add-on’s `ctx.base` refers to the plugin it extends. Both organize capabilities into five groups, with different methods for each target. Existing calls still work. For example, `ctx.host.commands.registerCommand === ctx.registerCommand`, so register each command once.

| Host group | Common members | Corresponding base API |
| --- | --- | --- |
| `ctx.host.commands` | `registerCommand`, `runCommand`, template and new note processors | `ctx.base.commands` |
| `ctx.host.signals` | `subscribeLocale`, `onVaultEvent`, `subscribePage`, `subscribeMotion` | `ctx.base.on` |
| `ctx.host.data` | `loadData`, `saveData`, `storage`, `app`, network, secrets, package assets (`assets`) and account | `ctx.base.data.read()`, `ctx.base.storage` |
| `ctx.host.ui` | `registerView`, `mountChatBox`, `widgets` | `ctx.base.view(id)`, `ctx.base.style` |
| `ctx.host.menu` | `contextMenu`, `spaceContextMenu`, `registerFileCreator` | `ctx.base.menu(match).add` |

`ctx.host.ui.surface === ctx.ui`. Each mount function keeps its original identity. The five groups are read-only and shallowly frozen. Command restrictions, permissions and cleanup rules still apply. Mount controls when the view mounts, release them on unmount and unsubscribe when the plugin stops.

```js
const commands = ctx.host?.commands ?? ctx
const signals = ctx.host?.signals ?? ctx
const storage = ctx.host?.data.storage ?? ctx.storage
const refresh = () => console.log(signals.getLocale?.(), Boolean(storage))
const remove = commands.registerCommand({ id: 'refresh', title: 'Refresh', run: refresh })
const unsubscribe = signals.subscribeLocale?.(() => refresh())
return () => { unsubscribe?.(); remove() }
```

Use `ctx.host.data.loadData` and `ctx.host.data.saveData` for small settings, `storage` for private files and `ctx.host.data.app.workFolder()` for files the user opens in the vault. Check for missing members on older hosts. If a read fails, preserve the original and treat its contents as unknown. Never overwrite it with defaults or retry a failed write through an alias.

**Migrate direct calls.** Replace global bridge calls that supply your own ID with the members above. To read a base plugin’s data, replace direct `peekPluginData` and storage calls targeting another ID with the add-on’s read-only APIs. An adapter uses `ctx.bases[packageId]` and honors each base’s grant separately. Let users choose access in Settings. Avoid writing `addonDataAccess` directly. An add-on’s `ctx.host.data.account` also omits `request`.

Desktop issues an identity when a plugin starts. Disabling or reloading the plugin revokes it. Use the fresh `ctx` on the next activation. If the host cannot issue an identity, `ctx.host` remains available and its methods work as usual. Requests for that activation use the legacy bridge and may appear in legacy access records even when made through `ctx`.

Plugins still share a JavaScript environment. Web and mobile expose the same groups with platform-specific members and no desktop identity. The reserved `hostApi` field has no effect. Keep using the existing manifest `apiVersion` rules.

**Developer notices.** Desktop keeps local records of legacy attempts separately for each instance. Existing allow and deny rules still apply. In developer mode or for a dev copy, plugin details show counts by operation. Counts include failed attempts. Stack attribution is an estimate. Unknown callers appear only in the aggregate developer log and are never attributed to the target. Records omit data contents, paths, raw stacks and grant values.

## Plugin add-ons: adding features to an installed plugin (`extends` and `ctx.base`)

An add-on is an ordinary plugin that sits on top of another installed plugin (its base): it doesn't change a single file of the base, the base keeps getting its updates, and the add-on starts and stops with it. To add a button to someone else's plugin, run a step after one of its actions or export its data, write an add-on instead of copying the base and editing it.

What an add-on can and can't do comes in three rings:

1. **The steady ring**: run steps before or after the base's commands, listen to what it tells the host, read its data, and bring commands and views of its own. These keep working when the base changes its UI.
2. **The UI ring**: add to the base's views, add items to its menus, style its views. These follow the base's UI: when its author changes that block, the add-on needs adapting (the host marks that hook "no longer matches" and pauses it).
3. **Changing what the base already computes or saves** (how it calculates, an action's own steps, replacing an action): not possible in this version. Anything new after its events or next to its views (a notice, a badge, an export) isn't in this ring: the first two rings do it. When the base itself must change, either do something close with the first two rings (for example, compute your own value by your rule after each of its events and show it next to its result), or make your own copy of the base under a new id (which no longer gets the base's updates).

Starting with Forsion 2.15.1, plugin add-ons are on by default on desktop. The Plugin add-ons switch (`pluginAddonsEnabled`) under Settings › Plugins › Installed plugins controls whether this device loads add-ons. The Store uses the server switch `market_addons`.

**Where it runs**: the desktop app only, while the Plugin add-ons setting is on. A change takes effect after restarting Forsion: the host reads the switch once at startup, and flipping it while Forsion runs doesn't change that session. With the switch off, and on the device page, the web app and older Forsion versions, an add-on package is listed as "incompatible API version" and its code is never read. Store auto-updates skip add-on packages while the desktop switch is off. **Phones never install add-on packages**: the phone store refuses them, and one put there any other way is listed as "incompatible API version".

**Prefer to start from source?** [Two runnable desktop projects](../../examples/addons/README.md#english) include a sample deck, local setup, a ZIP builder and submission checks. You can test them before the store accepts submissions.

### Customize the Forsion interface

The desktop app reserves the ID `forsion` for its own always-running base. A local add-on can target ordinary elements on existing and future pages without a named extension point. Each window applies its own rules, including to sidebars, settings and portals.

1. Copy the [local clock example](../../examples/builtin-addons/session-clock) into your local plug-in directory, normally `~/.forsion/plugins/session-clock/`, or load an authorized local development project. Review the code first. Desktop add-ons share the app's script environment.
2. Restart the desktop app. Enable plug-in add-ons in Settings under installed plug-ins. Open **Forsion UI add-ons**, check that you trust every enabled entry, then turn off **Original only**. This device starts with the original interface. After opting in, enabled UI add-ons you place in that directory later can also run.
3. Open a chat or show the current space in the status bar to see the local time. Turn **Original only** back on to remove all UI contributions while keeping individual switches unchanged. If the window is unusable, quit completely, launch once with `FORSION_DISABLE_BUILTIN_ADDONS=1`, turn on **Original only** and restart normally.

Declare `"apiVersion": 2`, `"minAppVersion": "2.15.19"` or later, and `"extends": { "id": "forsion" }`. Optional `maxAppVersion` sets the first unsupported version. Outside that range, the entry does not load. The previous switch choices apply again on a compatible version. Only a single base is supported. Store installs, archive imports, the plug-in sandbox, web and mobile are unsupported. Omit `market`, `uses`, `overlay`, `deep`, `samples` and bundled engine tools, skills or agents.

The built-in `ctx.base` exposes the app identity, version and `ui`. Call `ctx.base.ui.mount(rule)` in `main.js` to register a rule and get a function that removes it. This example adds a label below each chat composer.

```js
const remove = ctx.base.ui.mount({
  id: 'composer-label',
  selector: '[data-guide-anchor="chat-composer"]',
  guard: 'div[data-ui-component="chat-box"]',
  position: 'after',
  each: true,
  render(target, signal) {
    const label = document.createElement('span')
    label.textContent = ctx.getLocale() === 'en' ? 'Draft' : '草稿'
    return label
  },
})
```

- Give each rule a unique `id`. The `selector` supports tags, classes, IDs, attributes, descendants, direct children and comma-separated groups. Positional selectors, pseudo-classes, pseudo-elements and sibling combinators are rejected because insertion could change subsequent matches. Prefer semantic attributes. Private class names may change.
- An unmatched rule waits. A single-target rule pauses on multiple matches and resumes when unique. Use `each: true` for a separate contribution per eligible element. For recycled list rows, specify a record ID attribute as `keyAttribute` to remount when that value changes. An optional `guard` checks the matched element's type or context. Failed checks suspend the rule.
- Choose `before`, `after`, `start`, `end` or `replace` for `position`. Several additions can coexist. Replacement hides the original only after mounting succeeds. Overlapping replacements withdraw at the conflicting targets, leaving the current originals visible. Disabling one retries the other. Independent rules can continue.
- Return a fresh, detached HTML element synchronously from `render(target, signal)`. Leave the target and its handlers intact. Use the signal's `abort` event to clear timers and listeners on removal, loss of eligibility, revocation or disable. Text changes alone do not rerun `render`.
- Use `minVersion` and `maxVersion` for app versions or `minTanguVersion` and `maxTanguVersion` for the window's Tangu UI version. Lower bounds are inclusive and upper bounds exclusive. Read the loaded UI package version from `ctx.base.ui.tanguVersion`. A statically bundled interface uses the app version. Rules are checked again after upgrades and rollbacks. Authors must still check for semantic changes that leave the same selectors and guards intact.
- Rules operate on ordinary HTML in this document. Protected regions, plug-in views, editable content and recognized account, approval and recovery controls are excluded. Native controls, embedded documents, canvas contents and private business logic are outside this API. These checks help prevent mistakes and cannot isolate untrusted scripts.

### Base plugin declarations

All fields are optional. Set `"extensible": false` in the base manifest to stop its add-ons without changing the user's switches. With `"extensible": { "data": false }`, reads through `ctx.base.data.read()` and `ctx.base.storage` reject even if the user granted access. Vault file access stays unchanged. The host records `{ "deep": false }` as an opt-out of deep changes. Switches and declarations are host policy at the same level as installing and enabling plugins. They provide no security isolation.

Declare named positions in the `extensionPoints` array, for example `[{"name":"cards","kind":"data","version":1}]`. Each name must be unique within the package and match `[a-z0-9][a-z0-9._-]{0,63}`. The supported kinds are `menu`, `mount`, `collection` and `data`. Only data uses a positive integer version, which defaults to 1. The host skips invalid entries and reports the reasons in `extensionPointProblems`.

Check for `ctx.ext` first. On desktop, enable both plugin add-ons and named positions. Base plugins register positions by name. Add-ons use `ctx.base.point(name)`, or `ctx.bases[packageId].point(name)` for an adapter. Runtime-only positions work, but only manifest declarations are available before an update.

- Call `ctx.ext.mount(name, element, subject)` inside your own view. An add-on calls `.add(subject => newButton, { id })` to create a fresh element per view. The host restores it when you redraw the contents. Call `mount` again if you replace the target element. The host header exposes `view.<viewId>.actions`.
- Name a single menu with `ctx.ui.contextMenu(at, items, { point, subject })`. Add-ons append an item with `.add({ id, label, run(subject) {} })`. Both menus and mounts pass frozen copies of the subject.
- Register an append-only list with `const formats = ctx.ext.collection(name)`. Add-ons append plain data with `.add({ id, value })`. Call `formats.items?.()` for the current read-only list of entries containing `addonId`, `id` and `value`.
- Register a local snapshot with `ctx.ext.data(name, read)`. The provider must never write or start a sync. Add-ons call `await ctx.base.point(name).read()` for a frozen `{ version, data }`. Sealed plugins, author opt-outs and user grants follow the same rules as saved plugin data. Access denial, provider errors and timeouts reject the read.

All three `ctx.ext` registrations and `.add()` return disposers. The host also revokes them on unload. With named positions off, `ctx.ext` returns inert disposers, menus open as usual and `ctx.base.point(name)` throws `addon-not-implemented`. Add-ons list position names in `extends[].uses.points` and command IDs in `extends[].uses.replace`, up to 32 per list per base. Using either requires a top-level `minAppVersion`. Calling `ctx.base.commands.replace(id, …)` still throws `addon-not-implemented`.

Add-ons list position names in `extends[].uses.points` and command IDs in `extends[].uses.replace`, up to 32 per list per base. Using either requires a top-level `minAppVersion`. Desktop command replacement is off by default. While it is off, `ctx.base.commands.replace(id, …)` throws `addon-not-implemented`.

### Trying one calculation in the desktop sandbox

Put one `deep` object alongside `extends` for a single external base. Declare both `internals` and `internals-raw` in `deep.requires` and the manifest’s `capabilities`. Raw access to host modules requires per-version store review. A trial changes only an in-memory copy. It never writes to either installation or activates the change. Checks and explicit trials remain available with `pluginAddonDeepEnabled` off.

The base entry uses a constant and a helper. Save these three lines with LF separators and no trailing newline.

```js
const CAP = 90
const asNumber = (n, fallback) => Number.isFinite(n) ? n : fallback
const interval = (amount) => Math.min(CAP, Math.round(asNumber(amount, 1)))
```

```json
{
  "id": "adjust-reminders",
  "name": "Adjust reminders",
  "version": "1.0.0",
  "apiVersion": 2,
  "extends": [{ "id": "reading" }],
  "capabilities": ["internals", "internals-raw"],
  "deep": {
    "requires": ["internals", "internals-raw"],
    "target": {
      "id": "reading", "version": "1.2.0", "main": "main.js",
      "sha256": "59b72f2ed07a49f34922c3d62fd10e9dd1d2cc36a44bdcab2f32f9291e111890",
      "selector": {
        "kind": "topLevelConstArrow", "name": "interval", "parameter": "amount",
        "bodySha256": "f7f54395b8d888796f9d447815095a8ff404da23c2a58864b86432d1248f145c"
      }
    },
    "replace": ["round", ["mul", "originalDays", 0.8]],
    "samples": [{ "input": 10.6, "before": 11, "after": 9 }]
  }
}
```

- `target` pins the base manifest ID, version and entry path. Use lowercase hexadecimal SHA-256 for the complete file bytes (`sha256`) and the exact UTF-8 return expression including parentheses (`bodySha256`). Changed bytes require a new check even at the same version.
- `selector.kind` also accepts `topLevelFunction` for a top-level function declaration with just one `return`. Both forms take a single named numeric parameter. The original expression runs once in its own scope. It may use top-level constants and helpers. Reassigning a captured binding or redeclaring a helper blocks the trial (`mutable-closure`). Duplicate names, unrecognizable bundles or minified code, signed or sealed packages, `extensible: false` and `extensible.deep: false` all block a trial.
- `replace` accepts JSON only. Use `originalDays` for the original result, finite numbers, unary `round`, `floor`, `ceil` and binary `add`, `sub`, `mul`, `div`, `min`, `max`. Use at most 64 nodes and 12 levels of nesting. Provide 1–64 numeric cases in `deep.samples`, separate from the top-level samples file. Every `before` and `after` must match exactly and at least one result must change.
- Use unminified source with spaces around `=>` and the opening `{` of a function body. Each manifest and entry file may be up to 2 MiB. Keep entry lines within 1,024 characters and the function within 4,096 characters before and after the edit. The sandbox loads the complete base entry once per version. A private probe calls the target with each `input` and compares its numeric return value with `before` for the original and `after` for the edit. No test export is needed. Failed setup or an unreachable probe gives `samples-not-callable`.
- Each version runs in its own temporary sandbox. A timeout ends that process. Changes made through `ctx.saveData` and `ctx.storage` are discarded. Vault writes fail. If the full `deep` declaration changes during the trial, the host discards the result (`declaration-changed`).

### Have Tangu write an add-on

The quickest way is to say it in a conversation, for example "Add a read-aloud button to Flashcards". Tangu (built-in skill forsion-plugin 1.156.0+):

1. finds the base among your installed plugins (under `~/.forsion/plugins/`; a store install's folder is `market-<UUID>`, matched by the id and name in its manifest), reads its manifest and code, and finds its command ids, view ids, what it reports to the host and the class names it draws. **It only reads; it never edits the base's files**: the next update or reinstall of an installed plugin overwrites them, and a built-in plugin fails its signature check after an edit.
2. picks hooks as in "Choosing hooks" below and shows you a plan, ending with a "New creation" card. When you click the card, it creates the add-on in Creations (`~/Forsion/Project/<creation name>`) and the conversation's working folder moves there.
3. writes `manifest.json` (a new English id such as `flashcards-read-aloud`; `"apiVersion": 2`; `extends` with the base's id and the version you have installed) and `main.js`.
4. tries it in the plugin sandbox when it has one (see "Trying an add-on in the plugin sandbox").
5. tells you in plain words where it hooks, which of those hooks follow the base's UI, which of the base's data it reads, how to turn it on and how to turn it off.

**Turning it on.** If you turned off Plugin add-ons, turn it back on under Settings › Plugins › Installed plugins and restart Forsion. Click "Load into Forsion" in this project's Sandbox panel in Coding Studio. Use this button for local development. A copy installed with "Install in my Forsion" doesn't qualify for the local development exemption. See "Reading the base's data" below for the access rules. **Turning it off.** In Settings › Plugins › the base plugin › Add-ons, switch off its row or turn on "Original only".

When something can't be done (the third ring), Tangu says why first, then offers two ways: something close built from the first two rings, or your own copy of the base under a new id. You choose; neither way edits the installed base.

Writing one yourself works the same way: follow the manifest and examples below, keep it in a creation in Creations, and run it with "Load into Forsion".

### Manifest

```json
{
  "id": "flashcards-anki",
  "name": "导出到 Anki", "nameEn": "Export to Anki",
  "version": "0.1.0",
  "apiVersion": 2,
  "main": "main.js",
  "extends": { "id": "flashcards", "minVersion": "1.3.1" }
}
```

- `extends` requires `"apiVersion": 2`: older Forsion versions block 2 as incompatible. An add-on written with apiVersion 1 is refused everywhere (older versions would run it as an ordinary plugin).
- `extends.id` is the base's package name (manifest id). A base installed from the store (runtime id `market-<UUID>`) is recognised too. `market` and `minVersion` are optional.
- One base, or two (an adapter, 2026-12-09+): `"extends": [{ "id": "<a>" }, { "id": "<b>" }]`, see "Add-ons on two plugins: adapters" below. Three or more are refused with a reason. An add-on cannot extend another add-on.
- A data-only add-on without `main.js` may leave out `main`; it loads with empty code.
- Engine half: only where this Forsion has **add-on tools and skills** on (2026-12-18+, experimental, off by default) may the package carry a top-level `tangu-plugins/` (tools for Tangu) and `skills/`; how, and the limits, are in "Tools and skills an add-on brings to Tangu" below. Otherwise a top-level `tangu-plugins/`, `skills/` or `agents/` folder (any case, anything inside) makes the desktop refuse the add-on, and the store refuses it before unpacking. `agents/` is never accepted.
- The store won't turn an installed ordinary plugin into an add-on in place (files from the old version would survive the unpack): publish the add-on under a new id, or have users uninstall the old plugin first. The phone store refuses add-ons.
- `samples` (optional, 2026-12-09+): the path of a samples file inside the package, such as `"samples": "samples.json"`. After the base changes version, the host runs it before turning the add-on on; see "Samples that ship with an add-on" below.

### Lifecycle and the add-on's ctx

**Lifecycle**: `extends` counts as a prerequisite (like `requiresPlugins`). The base starts first; disabling, uninstalling or updating the base stops the add-on first, and it comes back with the base. Turning the add-on on or off, or its setup failing, never re-runs the base's setup or closes the base's open tabs.

**The add-on's ctx**: it gets `ctx.base` (the base's runtime `id`, package `packageId`, installed `version`, `commands`, described in "Hooking the base's commands", `view` / `style` / `menu`, described in "Adding to the base plugin's UI", and `on` / `files` / `data` / `storage`, described in "Listening to what the base tells the host" and "Reading the base's data"). An adapter on two bases uses `ctx.bases["<base id>"]` instead (one per base, with the same members as `ctx.base`; on a one-base add-on the single entry in `ctx.bases` is `ctx.base`). Its `ctx.account` has **no `request`**: an add-on cannot call Forsion's cloud with the user's account. Everything else is the add-on's own: its own data, its own `network` list, its own working folder `Plugins/<add-on id>`. It never inherits the base's permissions.

### Choosing hooks

Start from what the user wants to happen, then take the first row that does it. The first five rows talk to the host and keep working when the base redraws or restyles its UI; the last three follow the base's UI, so tell the user.

| The user wants… | Hook | Follows the base's UI? |
|---|---|---|
| something to happen before / after one of its actions (confirm, back up, log, chain another step) | `ctx.base.commands.before` / `.after('<command id>', …)` | no |
| a command renamed, given another default key, or hidden | manifest `overlay.commands` (no code) or `ctx.base.commands.overlay` | no |
| to react when the base did something (a round ended, a file was saved, settings changed) | `ctx.base.on('activity:<event>' \| 'achievement:<id>' \| 'data' \| 'file:<glob>', …)` | no |
| to use the base's data (export, statistics, search) | `ctx.base.files(glob)` + `ctx.app.readFile`; `ctx.base.data.read()`, `ctx.base.storage.*` (Store add-ons need the user's permission, see below) | no |
| a new action or a panel of its own | the add-on's own `ctx.registerCommand` / `ctx.registerView` (grouped under the base on the New tab page) | no |
| a button, badge or line **inside** one of the base's views | `ctx.base.view('<view id>').insert(selector, el)`; `.on()` to listen to its clicks, `.text()` to read what it shows | **yes** |
| an item in a menu the base opens | `ctx.base.menu({ has: '<an existing item's text>' }).add(…)` | **yes** |
| its views to look different | `ctx.base.style(css)` | **yes** |

- Find the ids in the base's `main.js`: `registerCommand({ id })`, `registerView({ id })`, `ctx.activity.log('<event>')` (also listed in its manifest `events`), `ctx.achievements.track('<id>')`. Use the short ids, never `amadeus:<plugin>:<id>`. A bundled `main.js` (very long lines) still carries these as strings: search it for `registerCommand`, `registerView`, `class="`, `className`.
- Selectors: the base's own stable class names and `data-*` attributes, not positions (`:nth-child`) or generated names. Several narrow hooks beat one broad one: each can stop matching on its own.
- A signal isn't always the moment you think it is: read the code around the `ctx.activity.log` call. Flashcards logs `review` when a round ends **and** when the review page closes midway after some cards were graded, so "a round finished" = `'activity:review'` while its done block (`.fc-cele`) is on screen (example 3).
- Prefer activity names the base **declares** in its manifest `events` (Flashcards declares `review`). After the base updates, the host's checkup only judges those: a declared name, or one this version actually logged, still matches; a name it used to declare and this version neither declares nor logs is marked "no longer matches". A name it never declared is not judged at all: if the base stops logging it, the hook just goes quiet and nobody is told.
- Mark a hook the add-on can live without as optional (`{ optional: true }`, see "Optional hooks" below), so a later base version that drops it skips just that hook instead of pausing the whole add-on.

### Hooking the base's commands: `ctx.base.commands`

Name a command by the base's own short id (the `id` it passed to `registerCommand`, e.g. `flashcards-open` for Flashcards), without the `amadeus:<plugin>:` prefix. Every call returns an undo function; the host undoes them all when the add-on stops. Wherever the command is started from (command palette, shortcut, Ribbon, the phone "⋯" menu, the plugin's settings page, the Agent, Coding Studio's Publish, the sandbox), the same rules apply.

```js
const base = ctx.base
// Ask first: only an explicit false cancels this run. To wait for the user, use the host's confirm dialog.
base.commands.before('export', () => ctx.ui.confirm({ title: { zh: '导出前先备份？', en: 'Back up before exporting?' } }))
// Add a step after: runs only when the base's action succeeded, with what it returned
base.commands.after('export', (args, receipt) => { /* back up */ })
// Change how it looks: title, default key, hidden
base.commands.overlay('export', { title: { zh: '导出卡组', en: 'Export deck' }, hotkey: 'Mod+Shift+E' })
```

- Returning `false` (or resolving to `false`) from `before` cancels the run, including the replacement, the base action and all `after` steps. A cancelled run started by a person ends quietly. An Agent call gets an error naming the add-on that cancelled it. Any other return value, including no value, lets dispatch continue. If your step throws or hasn't answered within 5 seconds, the host records the error against your add-on and continues dispatch. The timer pauses while `ctx.ui.confirm` is open and restarts when the dialog closes.
- `after`: runs only after the base's action finished successfully; the second argument is what the action returned (for an Agent call, its receipt). The caller doesn't wait for it; if it fails, the error is booked and the action's result is unchanged. After 5 seconds the host stops waiting and moves on to the next add-on's step. It doesn't run when the action failed.
- The host runs each set of `before` and `after` steps in hook order. Add-ons receive frozen copies of the arguments and receipt.
- Register a candidate with `ctx.base.commands.replace(id, (args, { original, yieldBack }) => …, options)`. Each add-on can register once per base and command. List the command in that base's `extends[].uses.replace`. Only the add-on the user selects on this device takes over. With no selection or an inactive selection, the base handles the command. A `before` step can still cancel the run.
- Return your own result, use `await original()` to process the base's result, or use `return yieldBack()` to hand the command back to the base. The two functions share a single use. Repeated or expired calls throw. Only a successful base action triggers `after`. The host never starts the base action as a fallback if your handler throws, times out, stops or returns nothing. The handler gets 20 seconds. The timer pauses while the base runs and starts a fresh 20 seconds when it finishes. Pass `{ agent: true }` to opt in to Agent calls.
- Agent: the base allowing the Agent to run its command doesn't mean your step runs too. By default your step runs only when a person starts the command; pass `{ agent: true }` to run it on Agent calls as well. `{ optional: true }` means: if a new version of the base drops this command, skip only this hook instead of pausing the whole add-on.
- `overlay`: `title` is a string, `{ zh, en }` or a function returning a string; `hotkey` changes the default key (same spelling as `registerCommand`'s `hotkey`), `null` removes the base's default; it must include `Mod` (in code a bad key throws `TypeError`, in the manifest only that field is dropped with a console warning), and a key the user set always wins; `hidden: true` keeps the command out of the command palette, shortcuts, the Ribbon, the phone "⋯" menu and the Agent's command list (buttons in the base's own UI still work). For the same field, the overlay registered last wins. Undoing it brings the title and key back exactly.
- Changing only how commands look needs no code: put it under `overlay` in the manifest; such an add-on installs without `main.js`.
- An overlay can be optional too: `overlay(id, patch, { optional: true })` in code, or `"optional": true` on that entry in the manifest (literal `true` only; an entry with `optional` and no change is still dropped). If a new version of the base drops the command, only this overlay is skipped ("1 not matched") instead of pausing the whole add-on. If it is the only hook your add-on has on the base, skipping it means the add-on is effectively paused, and Settings says so.

```json
"overlay": {
  "commands": {
    "export": { "title": { "zh": "导出卡组", "en": "Export deck" }, "hotkey": "Mod+Shift+E" },
    "start-review": { "hidden": true }
  }
}
```

### Adding to the base plugin's UI: anchors, menus, styles

**View anchors, `ctx.base.view(viewId)`**: point at a block that already exists in one of the base plugin's views and say "put it here". `viewId` is the short id the base passed to `registerView` (the flashcards review desk is `review`). Registering while the view is closed is fine; the host attaches when it opens. Only the base's own views count; there is no window-wide anchor.

```js
const review = ctx.base.view('review')
const btn = document.createElement('button')
btn.className = 'fc-btn ghost sm'          // reuse the base's own classes so it looks native
btn.textContent = 'Speak'
review.insert('.fc-hdr', btn, { id: 'speak' })            // end of the header row; position may also be start / before / after
review.on('.fc-flip .fc-btn', 'click', (e, match) => {    // hear clicks on "Show answer"
  speak(review.text('.fc-card .fc-face'))                 // the text the card shows right now (your own nodes excluded)
})
```

- The host does four things for you: keeps everything inside the base's view (selectors only match inside the view root; `:scope` is the view root); re-attaches after the base redraws, so each anchor exists exactly once; charges callback errors to your add-on without affecting the base; removes everything (nodes, listeners, styles) when the add-on stops. Every call returns an undo function; registering the same `id` again replaces the old one.
- When a selector matches several blocks, only the first (document order) is used, and `on()` only hears events inside that first one. Your element is wrapped in a `display: contents` container carrying `data-forsion-addon`. When several add-ons attach at the same place, they follow the add-on order in Settings, fixed for the time the view is open.
- `insert` only takes an element you created (not one already on the page), with no `<style>`, `<link>` or `<script>` inside (use `ctx.base.style` below for CSS). This guards against mistakes; it is not a sandbox, since add-ons run in the same JS environment as the base.
- Listen, don't block: `on()` is delegated on the view root in the capture phase; `stopPropagation` / `preventDefault` have no effect, and the base still reacts as usual.
- A block that only appears after the user does something (the rating row after flipping a card) is "not shown yet" until it appears, then attaches. It is marked **mismatch** only after **3 opens of the view in a row** without it, and only if it was never seen under the base's current version (the base changed its classes or structure, so the add-on needs adapting). An open where the base drew nothing doesn't count. Seeing it once clears the mark.
- If the same view is open twice in one window, an inserted element goes into the one opened first (an element can only be in one place) and moves to the next when that closes; `on()` listens in both.
- If the base redraws every time it sees a foreign node and fights the host, the host stops that one anchor after 200 re-attachments in one task and records an error.
- A broken selector, a missing `id` or an unknown position throws right away and registers nothing.

**Styles, `ctx.base.style(css)`**: CSS that applies only inside the base's views; returns an undo function and is removed when the add-on stops. The host has the browser parse it and wraps the parsed rules in `@scope` (the base's view root). Only plain rules and `@media` / `@supports` / `@container` are accepted; no outside resources (`url()` must be `data:`, `image-set()` and similar are refused); backslash escapes only inside strings. Anything else throws `addon-style-rejected`.

**Menus, `ctx.base.menu({ has }).add(item)`**: add an item to a menu the base asks the host to open (`ctx.ui.contextMenu`). It goes at the end, after a separator.

```js
ctx.base.menu({ has: { zh: '导出卡组', en: 'Export deck' } })
  .add({ id: 'anki', label: { zh: '导出到 Anki', en: 'Export to Anki' }, run: () => exportToAnki() })
```

- Menu items have no stable names, so a menu is recognized by the **whole text** of an item (or section title) already in it: "Export" doesn't match "Export deck"; surrounding spaces, a trailing "…" and letter case are ignored. Both `{ zh, en }` texts are recognized.
- The host adds your item only on a unique match. You can give `has` an array, and every text must match. If all texts are present but one matches two entries, or if the hook matches two different menus in the same UI language, the host marks the hook as "no longer matches". The host identifies a menu by its set of item labels and section titles. Order and separators don't affect the match.
- When a menu lacks the text in `has`, the host skips your item for that opening. A missing label alone doesn't mark the hook as "no longer matches". For example, if the base author renames "Export deck", the add-on's menu item stops appearing.
- After the UI language changes, the item is either still added to the right menu or not added; never to another menu. If the base writes its items as `{ zh, en }`, the item keeps being added; if the base translates plain strings itself, it is skipped while the language differs and comes back when you switch back.
- When the menu updates its rows (`update`), the host adds your item again only if the rows still match the recognized menu. This leaves the hook's status as it was. Errors in your item's `run` are charged to your add-on. When the add-on stops, an open menu drops its item at once.

**Views of your own**: views the add-on registers with `ctx.registerView`, like any plugin, are grouped under the base plugin's tile on the New tab page.

### Listening to what the base tells the host: `ctx.base.on`

The host is present every time the base calls a host API, so an add-on can hear what the base got done without the base's author sending anything. There are four routes, and **you name the route you listen to**; there is no "listen to everything":

| Signal | When it fires | What the event carries |
|---|---|---|
| `'activity'` / `'activity:<name>'` | the host accepted the base's `ctx.activity.log(name, detail)` | `name`; `detail` is a sanitised copy (same rules as the activity log: valid keys only, values as strings cut to 80 characters, `text` cut to 40) |
| `'achievement'` / `'achievement:<id>'` | the base's `ctx.achievements.track(id, n)` actually raised the counter | `name`; `count` = how much it went up |
| `'data'` | the base's `ctx.saveData(…)` reached disk | no value; read it with `ctx.base.data.read()` |
| `'file'` / `'file:<vault path or glob>'` | the base's `ctx.app.writeFile(path, …)` reached disk | `name` = the normalised vault-relative path |

```js
const off = ctx.base.on('activity:review', (e) => { /* a review round ended: e.detail.count cards */ })
ctx.base.on('file:**/*.deck.md', (e) => { /* e.name was just written */ })
```

- **Only calls that went through the host and succeeded**: a failed write, a base that was already turned off, an activity the host drops (invalid event name; a detail that isn't plain data — getters, functions, `Date` and the like are not reported) or a counter that didn't move (`n` ≤ 0, capped) are not reported. What this side of the host can't see is not checked: if the activity log is turned off in Settings or fails to write, the event is still reported. The base's own event bus and functions its buttons call directly are invisible; watch its view instead.
- Plugins like Flashcards log one activity per review round but track one achievement per card: `'activity:review'` fires once per round, while listening to everything would fire dozens of times — so naming is required. An empty name after `'<route>:'`, `'*'`, an unknown route or `'data:…'` throws `TypeError` right away.
- Events are delivered in a later task, after the base's call has settled: if your listener throws or is slow, the base's write result and timing don't change, and the error is recorded against the add-on. `on` returns an unsubscribe function; the host removes everything when the add-on stops.
- While some add-on listens on a route, the promise the base's `saveData` / `writeFile` returns is a different object that settles one microtask later (same value, same failure reason). With nobody listening on that route, nothing changes.

### Reading the base's data, read-only

```js
const decks = await ctx.base.files('**/*.deck.md')   // files in the vault: vault-relative paths
const text = await ctx.app.readFile(decks[0])          // read contents with ctx.app.readFile as usual
const saved = await ctx.base.data.read()               // the JSON the base stored with ctx.saveData
const cache = await ctx.base.storage.readText('cache/index.json')
const entries = await ctx.base.storage.list()          // its data folder
```

- **A snapshot of what is on disk right now**, not the base's own read path: for a blob declared `syncData`, the base's own read reconciles with the cloud; the add-on's read doesn't.
- **A failed read rejects; it is never "empty"**: `data.read()` returns `null` when nothing was ever saved, `readText` returns `null` for a missing file, `list()` returns `[]` for a missing folder; read errors reject, and for `data.read()` an unreadable file or broken JSON has `err.code === 'plugin-data-unreadable'`.
- **No writes**: the base keeps its data in memory and writes the whole blob back, so an outside write would be overwritten or would overwrite its unsaved changes. To change its data, edit the files it keeps in the vault, or run its commands.
- `files(glob)` lists files in the vault (notes plus the other files the file tree shows; dot files and dot folders are skipped): `**` crosses folders, `*` matches within one segment, `?` one character, `{a,b}` alternatives. If the listing itself can't be read (no vault open, for example) it rejects; a folder in the vault that can't be read is missing from the list, as in the file tree.
- **Local development.** A Creations project run with "Load into Forsion" can read an unsealed base's saved JSON and data folder without separate user permission. The exemption does not apply if the development copy shadows an installed copy or if a Store copy of the same package is installed on this device. Reads fail for both kinds of development copy and for add-ons placed in the plugins folder by hand (`err.code === 'addon-data-denied'`, `err.reason === 'not-local'`). After publication, Store installs need permission for each base. Use `files(glob)` and `ctx.app.readFile` above for vault files.
- **Sealed bases.** The host checks a list of plugin IDs. No add-on can read the saved JSON or data folder of a listed base (`err.reason === 'sealed'`). The list includes Server admin, Health and the Obsidian bridge. It also includes Extend and Business as a precaution.
- An add-on can use its own `ctx.secrets` when the desktop host provides the keychain bridge. Neither `ctx.base` nor `ctx.bases[...]` exposes the base's keychain. The host removes `ctx.account.request` from the add-on.
- `data.read()` returns a view that records access. The host stores field paths and types locally without storing values. It also marks enumerated objects and probed keys so the format check won't report those keys as missing. See "When the base's data format changes" below. Before sending the view through `postMessage` or storing it in IndexedDB, copy it with `JSON.parse(JSON.stringify(x))`.
- **Data format changed after the base updated**: the host compares the fields you read with the JSON the new version saved, and only on a definite change pauses your reads of that JSON (`err.reason === 'data-changed'`) until the user confirms. How it decides, what the user sees and how to avoid false alarms: see "When the base's data format changes" below.

### How Store add-ons read the base plugin's data (experimental)

Store add-ons need the user's permission to read the base's saved JSON (`ctx.base.data.read()`) or data folder (`ctx.base.storage`). Both interfaces are read-only. Without permission, the read rejects with an `AddonDataError` (`err.code === 'addon-data-denied'`, `err.reason === 'not-allowed'`). The error points to Settings › Plugins › the base plugin › Add-ons.

- The subscription confirmation card shows one row per base plugin, `Read the data "{name}" saves (read-only)`. The card uses the account's choice first, then the device's. It checks the box by default only when the permission state is known and neither has a choice. Content add-ons have no row. Sealed bases show an explanation in place of the checkbox.
- After installation, the user can change "Read data" on the add-on's row in Settings › Plugins › the base plugin › Add-ons. Their choice applies to the next read. An adapter has a switch on each base plugin's page. A call to `ctx.bases[packageId].data.read()` can succeed for one base and be denied for the other.
- When restoring an add-on on another device, the host keeps that device's choice for each base the account hasn't made a choice about. In that case, access is denied only if the device has no valid grant. An explicit refusal stays off. Settings shows "Your call" when the host can confirm that the user hasn't chosen yet.

The main process checks the user's choice again when it reads on the add-on's behalf. This permission relies on add-ons following the API contract, and their code still runs in the host's JavaScript environment. Use `ctx` for these reads and avoid calling the host bridge directly.

`data.read()` returns the JSON the base saved with `saveData`. Add-ons can use `storage` only on the app layer. It has no `vault()`. Neither direct paths nor symlinks let you read files or list folders in the vault layer (`vaults/`). Catch read errors and never treat a failed read as empty data. The same rules apply to adapters reading through `ctx.bases[...]`.

- If the first path segment is `vaults` in any letter case, including `vaults` alone, `storage.readText()` and `storage.list()` return a Promise that rejects with `TypeError`. Use `await` inside `try/catch` or attach `.catch()`.
- The main process checks the resolved path. It rejects requests that resolve to the vault layer or outside the base's data folder, and requests with `vault !== undefined` (even for the current vault). The error message is `addon-data-denied: app-layer-only`.

### Add-ons on two plugins: adapters (2026-12-09+)

When the user wants two installed plugins joined ("log a glass of water whenever the timer finishes", "check in a habit after each review round"), write **one** add-on that sits on both: not two add-ons, and not just one of the two bases. Read both bases' manifests and code, and check every command, view and activity name against the plugin it belongs to.

```json
{
  "id": "flashcards-habits",
  "name": "复习打卡", "nameEn": "Review check-in",
  "version": "0.1.0",
  "apiVersion": 2,
  "main": "main.js",
  "extends": [{ "id": "flashcards", "minVersion": "1.3.0" }, { "id": "habits", "name": "Habits" }]
}
```

```js
const cards = ctx.bases['flashcards']   // keyed by the id written in extends; any member of ctx.base throws on an adapter
const habits = ctx.bases['habits']
cards.on('activity:review', async () => {
  const saved = await habits.data.read()      // read-only, as for any add-on
  ctx.notify?.(`Streak: ${saved?.streak ?? 0} days`)
})
```

- **Manifest**: two entries in `extends`, each like the one-base form (`id` required, `market` and `minVersion` optional), plus an optional `name`: what Settings shows while that base is missing. Three or more are refused. An adapter can't use the manifest `overlay` (refused with a reason): to change a command's title or key, call `ctx.bases["<id>"].commands.overlay(...)` in code.
- **Code**: `ctx.bases["<id>"]` holds one object per base, with exactly the members of `ctx.base` (`commands`, `view`, `style`, `menu`, `on`, `files`, `data`, `storage`). On an adapter, touching any member of `ctx.base` throws (`addon-use-bases`): every hook goes through `ctx.bases`.
- **When it runs**: only while both bases are installed and on. With one missing, its row in Settings says "Waiting for “<that base's name>”" (the `name` written in `extends`, else the id): not an error, no failure count, no inbox message; it starts as soon as that base is installed. Uninstalling one base keeps the adapter, now waiting for it; only when both are uninstalled does it go to the Trash with them (development copies never do).
- **Each side counts on its own**: when one base changes version, only the hooks on that base are checked; a required hook that no longer matches pauses that base's hooks only. While the other side still runs, the add-on runs in part; it is paused as a whole only when no hook is left running. Check records, data format baselines and the notes in the upgrade summary are kept per side, and the summary counts an adapter once. In the check before a swap it appears in each base's own check.
- **In Settings**: the "Add-ons" sections of both bases list it, with the small line "Works with “<the other>”". There is one switch: off on one page is off on both. **Original only** on either base pauses the whole adapter (half an adapter makes no sense), and its row says which base turned it on.
- **Reading data**: allowed or refused per base. Being able to read one side doesn't mean you can read the other.
- **No loops**: every event carries `cause`, the chain of add-ons that led to it (oldest first; absent when the user or the base itself did it). The host never hands an adapter an event it caused itself: whatever the other base does while your `on()` callback runs, until the promise it returned settles (10 seconds at most) and for 300 ms after, counts as yours (you make B log an activity while handling A's event: that event from B doesn't come back to you), so a user action on that base in that moment doesn't reach you either (command steps and view or menu callbacks don't count). It stops delivering along a chain that already has 4 add-ons on it. When an adapter is woken by its two bases in turn 8 times in a row, each within 1.5 seconds of its previous callback ending (4 or more in a row from one base start the count over), the host holds its signals; only events that keep switching sides extend the hold, and it lifts 1.5 seconds after the last switch. Don't build loops on purpose, and don't rely on these guards: a base that reacts long after your callback returned is only caught by the last one.
- **Samples** are recorded per "add-on version @ both base versions" and run again when either base changes version. The samples sandbox and the development plugin sandbox both copy both bases, and the status has a line for each.

### Trying an add-on in the plugin sandbox

When the plugin sandbox (the Sandbox panel in Coding Studio, or Tangu's `plugin_sandbox` tool) tests an add-on:

- it copies the base from your Forsion into the sandbox: the package only, keeping its `market-<UUID>` folder name, none of its data (the sandbox's vault and the base's saved JSON start empty, so create the data the base needs first, e.g. a `.deck.md` deck for Flashcards);
- it turns "Plugin add-ons" on inside the sandbox, only when the plugin under test is an add-on; the switch in your own Forsion is left alone;
- it lands on the base's Space or view, and running commands in the sandbox reaches the base's commands too;
- its status says whether the base was found and whether "Plugin add-ons" is on in your own Forsion. With no base installed in your Forsion, the add-on has nothing to sit on and doesn't start: check that `extends.id` is the id in the base's manifest;
- The development sandbox applies local development permissions to reads of the base's saved data. Sealed bases stay sealed. The sandbox starts with empty data.
- the sandbox's logs hold the add-on's own console output only, not the base's;
- none of the sandbox card, the top bar of the sandbox window and the **Isolated sandbox** tier of Coding Studio's Sandbox panel offers "Install in my Forsion"; they say which base the add-on sits on. When the project is in Creations, the sandbox card in the chat and the panel's **Isolated sandbox** tier offer "Load into Forsion" (the same as the button in the **My Forsion** tier); otherwise they say in one line to load it from a Creations project. When the base was not found, they only say that the add-on won't start and why, with no load button. The top bar offers "How to load", which opens the same explanation. When "Plugin add-ons" is off in your Forsion, the card and the panel add a line saying so.

The sandbox for an ordinary plugin is unchanged: only that plugin (plus the built-in plugins it names in `requiresPlugins`), and no add-on switch written.

When you run a command in the sandbox (`command` in `plugin_sandbox_inspect`), the result includes what the command function returned. Only plain data comes back (objects, arrays, strings, numbers, booleans and `null`, as JSON can hold them), up to 16 KB. The result says so when the command returned `undefined`, when the value was too large, or when it was not plain data (a `Map`, a `Date`, a class instance, a function, a cycle).

### Tools and skills an add-on brings to Tangu (2026-12-18+, experimental, off by default)

An add-on can also bring Tangu a tool (an engine plugin in `tangu-plugins/<id>/`) or a skill (`skills/<name>/SKILL.md`). First sort out which one the user wants:

- **Tangu should be able to do something new** ("let me ask how many of this plugin's cards are due today"): write a tool.
- **Tangu should know how to use the plugin** (which command does what, what its data means, when to suggest it): write a skill.
- **The base plugin's own Tangu tools should behave differently**: that can't be done, in any version. An add-on never changes, wraps or replaces another plugin's tools; it can add a new tool under another name.

**Is it on here?** It is a separate switch, off by default (experimental, not in Settings yet). While it is off, an add-on with `tangu-plugins/` or `skills/` is blocked on the desktop and in the plugin sandbox with `add-ons cannot carry engine content (tangu-plugins/, skills/, agents/) yet`. While it is on, the desktop tells Tangu so (the plugin sandbox's `addon_engine` query, no sandbox needed): Tangu asks before writing one, and when it is off it tells the user plainly that this Forsion can't put an add-on's tools and skills into Tangu yet, and offers the add-on without them.

**Rules** (otherwise the add-on is refused, with the reason in its status):

- The manifest declares `"minAppVersion": "2.15.3"` or later (older Forsion versions would install the engine code as an ordinary plugin's).
- Only `tangu-plugins/` and `skills/`; never `agents/`.
- On a name clash the add-on's one is not installed: a tool, engine plugin id or skill with the same name as one Tangu already has (built in, another plugin, the user's own, an add-on installed earlier) gives way; there is no override. Start names with the add-on id (`flashcards_due_count`).
- The engine plugin is written like a bundle's: `tangu-plugins/<id>/tangu-plugin.json` (`entry` names the entry file), a `package.json` with `{"type":"module"}`, and a plain ESM entry with no build step and no `node_modules`.
- Data: the tool runs in the engine and has no `ctx.base`. Two ways to get the data. (1) Prefer a summary: the UI half reads from the base (vault files; saved data under the access rules above) and writes a small summary into its own data folder (`ctx.storage` in the UI half, `ctx.paths.bundleDataDir` in the engine half; the same folder), and the tool reads that summary. When there is no summary yet, the tool says so instead of guessing. (2) When the tool needs the base's saved data, the tool reads it itself (`<Forsion home>/plugins-data/<base runtime id>.json`). The engine does not gate this, so these are rules for authors and for Tangu, not a host check: read only the few files the tool needs, read-only; never read a base on the sealed list (`server-admin`, `forsion-health`, `forsion-plugin-obsidian-bridge`, `forsion-extend`, `forsion-business`), the keychain, or anything else in the Forsion home (the host keeps account data there).
- An add-on whose UI half needs the base's saved data and that also brings a tool: settle the trade-off before writing anything. To reach Tangu it has to be installed; once installed, its UI half can't read that data, so the tool reads it (and writes a summary into the shared data folder if the UI should show it). Or keep it loaded only, without the tool.

**Only "Install in my Forsion" puts them into Tangu.** The engine reads only the copy installed in the plugins folder; "Load into Forsion" loads the UI half only. With the switch on, the sandbox card, the sandbox window and Coding Studio's Sandbox panel offer "Install in my Forsion" for such an add-on, and the confirmation says it brings tools or skills into Tangu. When it installs:

- The main process checks the copy about to be installed (the exact bytes that go in) against the add-on gate, and refuses when an ordinary plugin with the same id is installed (uninstall it first). Anything it can't read means no install. The whole folder is replaced; no file of the previous version stays.
- The add-on's development copy is taken down and the installed copy takes over (otherwise the development copy keeps covering it and its tools and skills can't be named to the engine). Installing an ordinary plugin still leaves its development copy alone.
- An installed add-on does not count as made on this device: its UI half can no longer read the base plugin's saved JSON or data folder; vault files still work. Reading the saved data is left to the tool (way 2 under Data above).
- After changing the code, install again (the button then reads "Update"). The engine rescans: it swaps in the new code when it can; when it can't, Settings › Plugins shows "takes effect after restart" on that row. It never keeps running the old code silently.

After installing, have Tangu call the tool once in a new chat and look at what it returns (for a skills-only add-on, ask it to use the skill). Installed files alone don't mean Tangu can use it yet. If it isn't there, the add-on's row under Settings › Plugins › <base> › Add-ons says why (not installed, name taken, restart needed). The switch and the naming are host policy, not a security boundary, at the same level as the existing install-plugin and enable-plugin interfaces.

**Publishing to the Store** (2026-12-19+). An add-on with tools and skills can be submitted and is listed under its base like any other add-on.

- The Store checks the package it will hand out (on the submission check, on submit, on update and at review): `agents/` at the package root is refused; with `tangu-plugins/` or `skills/`, the manifest's `minAppVersion` must be written as `x.y.z` (no `v`) and be at least `2.15.3`, otherwise it is refused.
- Review is the same as for a plain plugin with engine code: engine code can read and write files on this computer, so it is reviewed as code with full permissions. A skills-only add-on counts as having code too.
- On the install card and the Store page, one more line sits under the permission line: "This add-on carries engine code that runs in the Tangu engine; the choices about reading the original plugin's data don't apply to it." A skills-only add-on says it carries skills that change how Tangu works. Phones don't show it (phones don't load this half of an add-on).
- Older Forsion versions show the version they need in the Store, going by `minAppVersion`, and can't install it.
- Where "Add-on tools and skills" is off, installing such an add-on from the Store is refused before unpacking, with the reason in the error. Where it is on, the host has the engine rescan and then names it, the same path as **Install in my Forsion**. Turning it off or uninstalling it in Settings › Plugins takes its tools and skills away.
- A subscribed add-on of this kind is not installed in the background when the user signs in on another computer: they click **Install here** under **Subscribed add-ons** in the Store and see the install card first.
- Updating and reinstalling (2026-12-19+): with "Add-on tools and skills" on, auto-update, **Update** and **Reinstall** replace the whole install folder (nothing from the previous version is left, so tools and skills the new version dropped are gone). The new copy passes the same check as an install first; when the version changes, the installed version is kept as an old version (not for a same-version reinstall, or a folder over the size limit for kept versions). After a manual update the engine rescans and names it again; an auto-update is swapped in the next time Forsion starts. With the switch off, a downloaded update waits for the first launch with it on. A new version that is no longer an add-on (no `extends`) still needs an uninstall first.

**Declare which of the base's tools it uses** (2026-12-19+, optional). When the add-on's skill or tool works together with tools the base's own engine plugin registers, list them in its `extends` entry, by the names the base's author wrote:

```json
"extends": { "id": "flashcards", "minVersion": "1.3.0", "uses": { "tools": ["flashcards_due_today"] } }
```

- After the base changes version, the host asks Tangu's engine which tools the new version registers. When one listed here is gone (renamed or removed), the summary for that launch (in the inbox, no startup card) names the add-on and the missing tool: “Anki sync” uses tools this version no longer has: flashcards_due_today. The add-on may need an update.
- It only reports: the add-on keeps running and is never paused, removed or rewritten because of it.
- Not listed = not checked (the host doesn't guess what the add-on uses). When the host can't tell, it says nothing and does not treat the tool as gone: the engine didn't answer, the base's engine plugin isn't running or needs a restart to load its new code, or the package listing can't be read.
- For a base installed from the Store, the engine gives its tools other names; write the author's names anyway, the host matches them the same way the engine names them.
- An add-on on two plugins puts `uses` in the entry of the base whose tools it uses.
- Checked only where this Forsion has add-on tools and skills on; otherwise the field is not read and the summary is unchanged.

**Updating it.** A copy from "Let Tangu adapt" may change `tangu-plugins/` and `skills/` too (`agents/` is still refused, and `minAppVersion` follows the rules above); the inbox card lists the skills and engine plugins the copy adds. After **Use it**, the host has the engine rescan: new code is swapped in on the spot where it can be, otherwise the add-on's row in Settings › Plugins says it takes effect after a restart. Tools are registered when an engine plugin runs, so their names can't be known before the swap: the card lists engine plugins, and the tools show in the add-on's row in Settings afterwards.

### When the base changes version: what the host checks (2026-12-08+)

The base belongs to someone else and can update at any time: the command ids your add-on hooks, the class names in its views and the data fields you read may all change in a new version. Instead of waiting for your add-on to break, the host checks for you in this order, and only bothers the user when something is wrong:

1. **Before the swap** (store auto-updates only): the new version is downloaded to a staging area first and applied at the next launch. Meanwhile the host reads the new version's manifest, tells the user in advance about anything it can tell will stop, and the user can hold the update. See "Checking before the swap, and holding updates" below.
2. **After the swap, once the base is running**: every hook is checked again. A required hook that's gone pauses all of the add-on's hooks on that base ("Paused · no longer matches"); an optional hook that's gone is skipped on its own ("1 not matched"). See "Optional hooks".
3. **Add-ons that read the base's data**: the fields you read are compared with the JSON the new version saved, and only a definite change pauses your reads of that JSON until the user confirms. See "When the base's data format changes".
4. **Add-ons with samples**: the samples run in a separate sandbox first, and the add-on turns on once they pass. See "Samples that ship with an add-on".
5. **Once things settle**: one summary in the inbox (below).
6. **Add-ons that no longer match, hit a data format change or failed their samples**: their row in Settings offers "Let Tangu adapt". See "When the base changes: Let Tangu adapt".

"Changed version" means the base's version now differs from the one recorded at this add-on's last check, upgrade or rollback alike. The host still checks hooks on a development copy of the base. It skips that copy when recording the base's hooks and events by version, recording version changes for the summary, and running samples automatically. Editing the base's code with the same version number doesn't trigger a data format check.

**Rolling back resumes on its own**: hook results are not saved, so when the base comes back to a version that matches (for example, the user rolls it back), the hooks resume. The data check remembers the base version under which your reads were last allowed, and samples remember the "add-on version @ base version" pair, so rolling back to a version that was allowed or passed resumes those too. An add-on paused for repeated errors stays paused until the user clicks "Turn back on".

**The summary**: after a base changes version and things settle (the base and the add-ons on it have settled, and the data check and samples have results; samples get up to 10 minutes), the user gets one message in the inbox. There is a paragraph per base that changed, for example "Flashcards moved from 1.4.2 to 1.5.0: 2 working as usual (“A”, “B”); 1 running with a hook skipped (“C”); 1 paused because they no longer match (“D”).". The groups are working as usual / running with a hook skipped / paused because they no longer match / waiting for you to confirm a data format change / paused because their samples failed / still checking their samples / not running, and more than 3 names become "and others". Hooks in the base's screens, which are only checked once the user opens that view, get a separate sentence ("Hooks in screens get checked when you open them"). Add-ons the user turned off, or paused with Original only, are left out.

- At most one summary per launch, with every base that changed in the same one; what the summary said is not sent again as a separate "some add-ons no longer match" message for that base version.
- After the summary has gone out, a later version change in the same run, or a result found later (for example, a screen hook missing after 3 openings), still gets a "{base}: some add-ons no longer match" message per base, once per result.
- When only the add-on changed version (not the base) and its samples fail, the user gets that per-base message too.
- The host includes an optional `idempotencyKey` (1–128 ASCII letters, digits or `_ . : -`) when sending add-on notifications to the local engine via `POST /agent/inbox`. While the original message is stored, engines that support this field return its ID for retries with the same user, sender and key without delivering or forwarding it again.

### Optional hooks (2026-12-08+)

Hooks are **required** by default: if what a hook points at is gone in a new version of the base, the host pauses all of the add-on's hooks on that base (the add-on's own commands, views and data keep working). Some hooks are only extras (a badge, one more menu item, a different shortcut) and the add-on is still useful without them. Mark those **optional**: if one is gone, only that hook is skipped and the rest keep running.

**How to write it**: there are two ways. In code, add `optional: true` when you register; where it goes depends on the member:

| Hook | How |
|---|---|
| Before / after a command | `ctx.base.commands.before(id, step, { optional: true })`, same for `.after` |
| Changing how a command looks | `ctx.base.commands.overlay(id, patch, { optional: true })` |
| Listening to the base | `ctx.base.on(signal, fn, { optional: true })` |
| View anchors | `view.insert(selector, el, { id, optional: true })`, `view.on(selector, event, fn, { optional: true })` |
| Menus | `ctx.base.menu({ has }).add(item, { optional: true })` |

In the manifest, only command overlays can be optional: `"optional": true` on an `overlay.commands.<command>` entry (literal `true` only; an entry with `optional` and no change is still dropped). Adapters can't use the manifest `overlay`, so they only have the code way. `view.text`, `ctx.base.style` and data reads (`files` / `data` / `storage`) take no such option: they are never judged gone in the first place (see the table below).

```js
const review = ctx.base.view('review')
review.insert('.fc-hdr', speakBtn, { id: 'read-aloud' })                    // the reason the add-on exists: required
review.insert('.fc-cele', roundNote, { id: 'round-note', optional: true })  // one more line when a round ends: can go
ctx.base.commands.overlay('export', { hotkey: 'Mod+Shift+E' }, { optional: true })
```

**When the host decides a hook is gone**: it checks every hook after the base restarts or changes version. Only a definite "gone" counts; "not registered yet" and "can't tell yet" don't:

| Hook | Gone when |
|---|---|
| Before / after a command, command overlays | the base has started and its setup has settled this launch, and the command still isn't registered (until then it is "waiting for it to register": commands registered later at runtime are not an error) |
| `on('activity:<name>')` | the base's current version neither declares the name in manifest `events` nor has logged it on this device, while an earlier version was seen declaring it |
| View anchors (`insert` / `on`) | 3 opens of the view in a row without it, and never seen under the base's current version |
| Menus | An ambiguous match counts as gone. This happens if a text matches two items in one menu, or matches two different menus in the same UI language. The host can't tell when it has never seen a match or when the menu no longer matches after a language change. When the menu only changes the text you match on, your item stops appearing and the checkup doesn't count that alone as gone. |
| Styles, data reads, the other `on` routes, activity names the base never declared | can't be judged, so never marked "no longer matches" |

**What the user sees**:

- A required hook is gone: the row says "Paused · no longer matches", names what is gone in which version, and offers "Let Tangu adapt"; the summary counts it as paused because it no longer matches.
- An optional hook is gone: the row says "1 not matched" and the add-on keeps running; the summary counts it as running with a hook skipped. If that was the only hook your add-on has on the base, skipping it leaves the add-on doing nothing, and the row says "That was all it hooked into, so it does nothing for now."
- Adapters count each side on its own: a required hook gone on one side pauses only that side; while the other side still runs, the add-on shows "N not matched", and it is "Paused · no longer matches" only when no hook is left running.

**Which to choose**: keep the hook your add-on exists for required: without it the add-on should stop and wait to be adapted. Mark decorations, shortcuts and nice-to-have hints optional. Optional doesn't mean hidden: the user still sees in Settings and in the summary what was skipped, and when "Let Tangu adapt" turns required hooks into optional ones, the card says so separately.

### When the base's data format changes (2026-12-08+)

If a new version of the base changes the format of the JSON it stores with `ctx.saveData` (renames a field, turns a number into text), an add-on that reads it the old way reads it wrong, and the hook checkup can't tell. The host checks this for you, based on the fields you actually read.

**What gets recorded.** `ctx.base.data.read()` returns a view that records access. For each existing field you read, the host stores its path and type locally by base version. It stores no values. Reading a missing key leaves no field record. The host marks objects you enumerate with `Object.keys`, `Object.entries`, `for…in` or spread syntax. `JSON.stringify` adds an enumeration marker only when it enumerates the object's keys. `JSON.stringify(x, ['count'])` reads only the specified key and skips enumeration. The host marks keys you probe with `in`, `hasOwnProperty` or `Object.hasOwn`.

**When it checks**: when the base's version now differs from the version under which your reads were last allowed (upgrade or rollback alike). Once that base version has started and settled, the main window reads the JSON on disk and compares it, without waiting for you to call `data.read()`; it compares again whenever you call `data.read()`.

**How it decides**: it pauses only on a definite change:

- the object holding a field is still there, but the field is gone;
- the field is still there, but its type is none of the types you read before (`null` doesn't count: a cleared value or a first assignment is not a format change).

Anything it can't tell doesn't pause: no file yet, an unreadable or very large file; nothing read under the last allowed version; a field gone from inside array items (an item whose own type changed still counts); keys that don't look like field names (only letters, `_` and `$`, up to 40 characters, count as field names; keys with digits, dots, slashes, dashes or spaces are treated as data, such as card ids, dates and file names); keys inside objects you enumerated, and keys you probed. When nothing changed, the host moves the allowed version up to this one. When something changed it doesn't, so a restart without confirming stays paused, and a later version is still compared with the fields read under the last allowed version.

**What it pauses**: only your reads of this JSON. `data.read()` rejects with `err.code === 'addon-data-denied'` and `err.reason === 'data-changed'`, and the message names the fields; your other hooks, the data folder (`storage`) and vault files (`files`) keep working. If you read the data in setup and the add-on fails to load because of it, its row still offers "Turn on anyway", which runs setup again.

**What the user sees**: the row in Settings shows "Data format changed · Needs your OK", names what changed (up to 3 fields, for example “settings.limit” is gone), says that its reads of the base's data are paused while everything else keeps running, and offers "Turn on anyway" and "Let Tangu adapt"; the summary counts it as waiting for the user to confirm a data format change. "Turn on anyway" means the user confirms it copes with the new format: the choice is saved per add-on and base version and survives a restart; the next base version is compared again; rolling the base back to the allowed version resumes reads on its own.

Add-ons made on this device and Store add-ons with permission can both leave field records and encounter this check. An adapter keeps separate records for each side, and the host checks permission for the base whose data it reads.

**Writing reads that don't trip it**:

```js
const saved = (await ctx.base.data.read()) ?? {}
// An optional field a new version might drop: probe before reading. If it goes away, that's not a format change (a new type still is)
const goal = 'goal' in saved ? Number(saved.goal) || 0 : 0
// A table keyed by id: enumerate it, so keys coming and going don't count
for (const [id, deck] of Object.entries(saved.decks ?? {})) { /* … */ }
```

- Read only the fields you need: every field you read counts as something you depend on.
- When the host can't compare it treats the data as unchanged, so your add-on should still cope with missing fields and wrong types.

### Checking before the swap, and holding updates (2026-12-09+)

Store auto-updates download a new version of the base to a staging area (`.market-updates`) first and apply it at the next launch, before any window opens. In between, the main window checks the bases that have add-ons on them: it reads only the staged package's manifest (and the start of its `CHANGELOG.md`), never runs the new version's code and never scans its source.

**Only three things count as "will stop" in advance**:

- an `'activity:<name>'` you listen to is declared in the base's current `events` but missing from the new version's `events`: a required hook stops, an `optional` one is skipped (that doesn't count as stopping);
- this Forsion can't run the new version (`apiVersion`, `minAppVersion` or the store's platform requirements): the base itself won't start after the swap, so every add-on on it that is turned on will stop;
- the pending change is a rollback to a version below your `extends.minVersion`: the add-on stops because the base is too old.

Commands, views, screen anchors, menus, styles, data, the other `on` routes and activity names the manifest never declared are only known once the base runs; they are only counted and reported as "checked after the update is applied". What can't be judged doesn't count as stopping either: a staged manifest that can't be read (it is retried every 30 seconds, up to 3 more times in this run), a current manifest that isn't available, or an add-on that isn't running this time (the events it names are unknown, so only the last two checks apply). For an adapter whose other side is still running, a required activity gone on this side only counts as a hook skipped.

**What the user sees**: they are only told when something will stop (a skipped hook or "checked after the update is applied" alone says nothing). The inbox gets "Some add-ons will stop when Flashcards 1.5.0 is applied", listing the add-ons and why (for example "the activity “review” it listens to is gone in the new version") and how many other hooks can only be checked after the update; when the base's `CHANGELOG.md` has a section whose heading contains this version, the message carries it ("What's new in this version", squeezed into one line, up to 300 characters). It is sent once per staged version, and the same line appears at the top of the "Add-ons" section on the base's page. What actually happens after the swap is still reported by the summary in the previous section.

**"Hold updates when an add-on won't match"**: the last row of the "Add-ons" section on the base's page, one switch per base, off by default; only for bases installed from the store, which auto-updates can reach.

- Off: the update is applied as usual, and add-ons that no longer match pause after the swap.
- On, with something that will stop: this version is not applied. The message title becomes "Flashcards 1.5.0 is on hold", and the line on the base's page gets "Update anyway", which applies the version at the next launch; the add-ons that stop pause after the swap.
- It is checked again at every launch and whenever an add-on is turned off, uninstalled or updated, or its hooks change: once nothing will stop, the version is released. What can't be judged doesn't release it: an add-on recorded as "will stop" that hasn't started this time still counts.
- A rollback is never held (the user asked for it); a newer staged version voids the old result and is checked again; with "Plugin add-ons" off, nothing is held.

A manual "Update" from the store overwrites in place without staging: there is no check before the swap and the switch doesn't apply; only the checkup after the swap runs.

**What authors can do**: base authors list the activities they log in manifest `events`, and give each version a section in `CHANGELOG.md` saying which command ids, class names and activity names changed; add-on authors prefer listening to declared activity names. Nothing else can be checked before the swap.

### Samples that ship with an add-on

The checkup only checks that anchors are still there. If a new base version changes a field from seconds to milliseconds and keeps its name and type, the checkup can't tell. Samples cover that: the add-on package carries a few cases, each saying "do this, and you should get this". When the base changes version, the host first runs the samples in a separate sandbox and turns the add-on on only once they pass. Ship a sample or two when your add-on reads the base's data or depends on the result of one of its commands.

**How to write them**: put `"samples": "samples.json"` in the manifest (a relative path inside the package; `.json` only; letters, digits, `.`, `_`, `-` and `/` only, no `..`, no leading `/`, up to 120 characters. A path that breaks these rules is treated as if it weren't there: the add-on counts as having no samples, not as "samples can't be read"). The host doesn't look for a `samples.json` on its own; the manifest has to name it. The file:

```json
{
  "cases": [
    {
      "name": "After one review round, the next review is a day later",
      "steps": [
        { "command": "sample-review", "args": { "rating": 3 } },
        { "command": "next-review" }
      ],
      "expect": { "contains": { "days": 1 } }
    }
  ]
}
```

- Each case runs a few registered commands in order and compares **the last step's return value** with the expectation. A command is looked up in the add-on first, then in the base; use the short id (the full `amadeus:<plugin>:<id>` works too); `args` may be left out. Use the earlier steps to set up the moment you want to check (for example, let the new base version write a record itself); the last step is usually one of the add-on's own commands that reads the value to check and `return`s it.
- Write a sample for a workflow when the base has a command that can produce the result you want to check. Run the base's command first, then get the result through one of your add-on's commands. You can check the base command's receipt (the second argument of `commands.after`) or use your add-on command to read a vault file the base wrote. Design each case to pass even without permission to read the base's saved JSON and data folder. Check the final command and its helpers for dependencies on those reads. Samples can't trigger actions that only happen after a click or on a timer. The host reports an empty `cases` array as "samples can't be read".
- If a step's command throws or isn't found, that case fails (what came back reads `error: …`). When the host runs them automatically, cases run in order and stop at the first one that fails; the `samples` action in the sandbox reports every case.
- Cases can only run commands: no clicking and no reading files. The sandbox's vault and plugin data start empty, so a case creates the data it needs. The host waits until both the add-on's and the base's setup have finished before it runs the first step.
- When the host runs samples automatically, every system dialog (open file, pick a folder, Save as, message boxes) and the page's `alert` / `confirm` / `prompt` is answered on the spot as if the user cancelled; nothing appears (an `<input type=file>` gets a `cancel` event). The command carries on with whatever it gets back after the cancel. Don't make a case depend on a choice made in a dialog.
- Ordinary automatic samples use the user's Store permissions to read the base's saved JSON and data folder. The host checks each side of an adapter separately. Add-ons placed in the plugins folder by hand have no access. Even with permission, reads see only data the base generates in the sandbox. Each case must prepare the data it needs. When Tangu runs the `samples` action in the development sandbox, local development permissions apply.
- `expect` takes one of two forms: `equals` must match exactly; `contains` compares only the keys you wrote (the same goes for nested objects; arrays must have the same length and match item by item; other values must be equal). Values are JSON.
- Return values must be plain data, as above.
- Limits: 64 KB per file, at most 10 cases, at most 8 steps per case, 80 characters per case name, 160 per command id, 4 KB for each step's `args` and each expectation as JSON, and 20 seconds per step. A step still running after 20 seconds counts as "can't run" with the reason "they took too long" (usually stuck on a dialog of its own), not as a failure.
- A file that can't be used (missing, not JSON, a case in the wrong shape, over a limit) counts as "samples can't be read". The host treats that neither as having no samples nor as a failure; it is handled like "can't run" below.

**When they run**: when the base's version differs from the one recorded at this add-on's last check (upgrade or rollback alike), or when the add-on itself changes version. A newly installed add-on has no record yet, so nothing runs. The host remembers the result for each "add-on version @ base version" pair and never runs the same pair twice. Development copies (the one you are editing in Creations) are not run automatically and never paused for this. Run their samples with Tangu in the sandbox: the `samples` action of `plugin_sandbox_inspect` reports each case as passed or failed, with the step, what was expected and what came back.

**Where they run**: the host opens a separate sandbox just for samples; it never displaces the development sandbox you have open, and that one never displaces it. The host copies the user's installed base and your add-on package into it and runs one add-on at a time, with no screenshots, its window behind the others and no focus taken. When done, it stops that sandbox and clears its folder. Whatever is written through the plugin interfaces (vault files, the work folder, plugin data) lands in that sandbox's own folder and never reaches the user's own copy. One add-on gets 3 minutes at most.

**Results**:

- Passed: the add-on turns on as usual.
- Failed: the add-on stays off and the base works as usual. Its row in Settings shows "Paused · Samples failed", names the case, what was expected and what came back, and offers "Turn on anyway". That choice is saved for this pair and survives a restart; if the user rolls the base back to the version of the last check, the add-on comes back by itself.
- Can't run (the sandbox didn't start, the base is a development copy, there's no installed base in the user's Forsion, the installed base isn't the version being checked, time ran out, or the samples can't be read): the add-on turns on as usual, and its row gets a small line, "Samples couldn't be checked automatically", with the reason, which also goes to the developer log. The same pair isn't retried at every launch.

While the samples run, the add-on stays off and Settings shows "Checking samples". The summary after a version change waits for the samples (up to 10 minutes), and failed add-ons go under "paused because their samples failed". When only the add-on changed version (not the base) and its samples fail, the user gets a "some add-ons no longer match" message for that base.

### When the base changes: Let Tangu adapt (2026-12-11+, experimental)

When an add-on's row says "Paused · no longer matches", "Data format changed · Needs your OK", or "Paused · Samples failed", when an adapter has a required hook that no longer matches on one side, or when the add-on failed to load because a data read in its setup was stopped by a data format change, the row gets a "Let Tangu adapt" button next to "Turn on anyway". Clicking it:

1. The host copies the installed add-on and starts a background session for Tangu. The session joins the session list, but the window doesn't switch to it. Tangu gets the material: how the base's surface changed between the two versions, the hooks that no longer match, the data fields that changed, the samples and their last result, and the start of the base's `CHANGELOG.md` when there is one. Anything written by authors is passed as material, never as instructions. Tangu edits only the copy. The session uses your default approval mode, capped at "Approve for me": if you normally use "Full access" or a custom mode, this session drops to "Approve for me", so any write outside the copy needs your approval. Meanwhile the row says "Adapting…"; click it to open the session, or click "Cancel" to stop and delete the copy.
2. When the session ends, the host checks the copy itself and ignores what the session claims:
   - the copy's `id`, `version` and the plugins in `extends` must not change; `minVersion` may only go up;
   - no `tangu-plugins/`, `skills/` or `agents/`, no turning into a content add-on without code, and it must pass the add-on gate;
   - Before the swap, the host checks the copy against the new base in the samples sandbox. During this check the add-on cannot read the base's saved JSON or data folder. Every required hook must attach.
   - the host uses the installed add-on's samples first. It can use the copy's samples if it can't read the installed samples or if an original sample step can't find its command. The card reports how many samples changed.
3. A card arrives in the inbox:
   - Checks passed: "is adapted". The card lists what the host found: hooks gone, hooks made optional, hooks added, permissions, network or dependencies newly requested in the manifest, and how many samples changed. A hook that followed a renamed command to its new name is only noted, not counted as gone. The important ones go into the title: "is adapted, but 1 hook(s) are gone", "… but 1 hook(s) became optional", "… and its manifest asks for 1 more item(s)". Buttons: "Use it", "See changes", "Discard".
   - Checks failed, Tangu said it can't, the session failed, or it ran over 30 minutes: "Couldn't adapt", with the reason and no "Use it".
   - The session stopped on an approval: "waiting for you". Forsion restarted before it finished: "was interrupted", with "Start over" or "Discard".
   - If the installed add-on or the base changed during the adaptation, the result is discarded and nothing is replaced.
4. "Use it" checks again: the installed add-on and the base must match what they were at the start, and the copy must match what was checked; otherwise the card says "Expired" and offers "Adapt again". After that the host keeps a backup and swaps: a hand-installed or store add-on has its whole folder replaced; a development copy (your project in Creations) is written back file by file, and `.git`, `node_modules` and `.forsion` are neither copied nor touched. After the swap, the host reloads the add-on with its normal permissions and checks its running state in the main window. If that check fails, it puts the previous copy back and sends a message. After a swap the row shows "Adapted here" with "Undo adaptation".

What authors can do:

- Ship a sample file and name its path in `samples` in the manifest (see the previous section). The host uses it to tell whether Tangu's change works. Without samples, it can only check that the hooks attach.
- Base authors: say in `CHANGELOG.md` which command ids, class names and activity names changed in each version. Tangu reads it first when adapting.
- Get required versus optional hooks and your samples' expectations right. An adaptation can't pass by doing less: removing hooks that no longer match, turning required hooks into optional ones and changing a sample's expectation are all counted by the host against the installed copy and shown on the card.
- A store add-on keeps its folder, package id and version after a swap, and its access to the base's data is judged the same way (editing it here doesn't make it "made on this device"). When the author publishes a new version, the user clicks "Update" in the store to switch to the author's copy.

The backup lives in `~/.forsion/addon-rebase/<job>/backup`, not in `.plugin-versions`. The last 2 swaps per add-on keep a backup; it is deleted when used by "Undo adaptation" or when the job is cleared.

### Reinstalling a locally adapted Store add-on (experimental)

When reinstalling the same version of a Store add-on previously adapted on this device by Tangu, the host first compares the digests of the installed folder and the unpacked Store package. If the digests match, the host skips both replacement and backup. If they differ, it backs up the currently installed copy outside the version store and replaces the entire folder with the unpacked package. Your add-on should work without any files left over from earlier installs.

Settings › Plugins › the base plugin › Add-ons shows "Undo reinstall" on the add-on's row only if that reinstall created a backup, the backup still exists and the current folder digest still matches the digest recorded at reinstall.

When a newer Store version is available, the user can choose "Update" as usual. If the adapted copy is still installed, the host keeps it in the version store. When that copy can be saved, it replaces any kept copy with the same version number. Users can also open "Versions" on the Store listing, choose a compatible older version and click "Roll back to this version". The host uses a kept copy if it has one, or installs that version from the Store.

### Building the whole add-on into the base plugin (experimental)

When a new version of the base includes all of an add-on's features, declare `absorbs` in the new version's `manifest.json`. Each entry names the package ID from the add-on's manifest and the folder digest of the release you built in. For example, use `"absorbs": [{ "addon": "anki-export", "digest": "ft1:…" }]` with the full digest in place of the example value. This release supports merging the whole add-on at once.

If someone proposed the add-on to you, open your base plugin under "My submissions" and find "Proposals received". If a "Package digest" is shown, choose "Copy digest". From this repository's TypeScript code you can also import `addonFolderDigest` from `desktop/electron/addonDigest.ts` and call `addonFolderDigest(dir)` with the unpacked plugin root for that release. It returns `ft1:` followed by 64 lowercase hexadecimal digits, or `undefined` if it can't compute a digest.

1. Recursively list regular files under the unpacked plugin root. Empty directories are skipped. Exclude any path with a segment named `__MACOSX`, `.DS_Store`, `Thumbs.db` or `desktop.ini` regardless of case, and any file whose name starts with `._`.
2. Join relative path segments with `/`, normalize to Unicode NFC and sort by the paths' UTF-8 bytes. The root must have exactly one `manifest.json` (case-insensitive). The digest is unavailable if normalized paths collide, including across case, or if there are links, special files, read errors, more than 5,000 files or more than 200 MiB of content.
3. Feed SHA-256 `ft1\n` first (with a trailing newline). For each file in order, feed its path length in bytes as a 4-byte unsigned big-endian integer, its UTF-8 path bytes, its content length as an 8-byte unsigned big-endian integer, then its raw content. Prefix the lowercase hexadecimal result with `ft1:`.

This local check uses only the desktop "Plugin add-ons" switch and applies to installed copies of the add-on and base.

- A matching digest makes the host turn off the add-on and keep its files and the user's switch as they were. The "Add-ons" section shows "Built into the original" with "Remove…" and "Turn on anyway". The first opens the add-on's own details page. The second lets it keep running on this base version. The checkup summary after a version change also says it was built into this version.
- When the digest differs, for example because the user edited or adapted the copy, the host just says the base already has a similar feature. An unreadable manifest, unrecognized digest prefix or unavailable digest doesn't cause an automatic pause or a mismatch notice.
- If the base goes back to an older version without that `absorbs` entry, an add-on turned off by that entry comes back automatically. The user's own off switch still applies. A matching declaration from either base turns off the whole adapter unless the user has allowed it to keep running for that declaration.

### Sending a proposal to the base plugin's author (experimental)

In the Store's "My submissions", choose "New submission". Upload the add-on ZIP, choose "Propose to the author" and click "Send to the author". The base plugin's author gets an "Add-on proposal" card in the Inbox, with where the add-on hooks in, the proposer's note and the label "Not reviewed by Forsion".

- The author can choose "Recommend", "Plan for next version" or "Decline…". Declining requires a short note the proposer can see. "Plan for next version" records the author's plan. Once the add-on has been built in, declare `absorbs` in the new version's manifest.
- The author can also choose "Stop proposals from this person" to stop receiving that person's proposals for this plugin. "Undo" starts accepting them again.
- Reply and block actions become available once the Inbox fetches this proposal's details from the server and identifies the signed-in account. When it can't fetch the details, the card shows what was in the message. "View in Store" can still open the submissions page. The proposer gets a read-only card with the author's decision and a "View in Store" action.

The Inbox only shows proposal information. To try the add-on, open "Proposals received" on the submissions page, use "Download in the web account center" to get the package and try it in the plugin sandbox. Older engines display the proposal as a regular message.

### Collection subscriptions (experimental)

When users subscribe to your collection, they can see the add-ons you put in it later under Store › Installed › Subscribed collections, marked "N new". Servers that support account-level collection subscriptions show the list and the new items on other devices signed in to the same account. New add-ons install only after users choose "Review" and opt in. Choosing "Unsubscribe" for the collection keeps their existing add-on subscriptions.

### Complete examples

The first two projects target Flashcard 1.3.1. The third illustrates the event API available in 1.3.0. Its manifest id is `flashcards`; its review desk view is `review`: header `.fc-hdr`, card `.fc-card` with the question in the first `.fc-face` and, after flipping, the answer in `.fc-divider + .fc-face`, and `.fc-cele` when the round is done. Decks are `*.deck.md` vault files: each card is a `<!-- card:ID -->` line followed by a `Q:` block and an `A:` block.

**1. Read the visible face on the review board**

[Manifest](../../examples/addons/flashcards-read-aloud/manifest.json) · [Entry point](../../examples/addons/flashcards-read-aloud/main.js)

This example requires Flashcard 1.3.1 or later. Insert one button into the review header with a stable hook ID. Read the answer when revealed, otherwise the question. The add-on uses local English or Chinese voices and stops playback when the visible text changes or the add-on is unloaded.

**2. Export decks to Anki**

[Manifest](../../examples/addons/flashcards-anki/manifest.json) · [Entry point](../../examples/addons/flashcards-anki/main.js)

The export command lists vault decks with `ctx.base.files('**/*.deck.md')`. It exports all readable decks, including private ones. It uses the configured work folder and `writeFileScoped` with `create: true` to preserve existing exports. Anki text contains questions and answers only. See the [import steps and test deck](../../examples/addons/README.md#english).

**3. Note each finished review round (steady ring + one UI check)**

```js
// manifest: "id": "flashcards-rounds", "extends": { "id": "flashcards" }, "apiVersion": 2
const review = ctx.base.view('review')
ctx.base.on('activity:review', async (e) => {
  // Flashcards also logs `review` when the page closes midway: only a round whose done block is showing counts
  if (review.text('.fc-cele') == null) return
  const saved = (await ctx.loadData()) || {}
  const rounds = Array.isArray(saved.rounds) ? saved.rounds : []
  rounds.push({ at: new Date().toISOString(), cards: Number(e.detail?.count) || 0 })
  await ctx.saveData({ ...saved, rounds })
})
```

What to tell the user: it listens to the "review" activity Flashcards reports (steady) and checks the review desk's done block (follows the UI); it keeps its own list in its own data, not the base's.

### Where the user sees it, and how it gets stopped

Only while the experimental switch is on:

- **Settings › Plugins › the base plugin's page** has an **Add-ons** section: one row per add-on with its name, source (Mine / Subscribed), what it touches and a switch, plus a status label only when something is wrong. "What it touches" is read straight from the hook table: it lists what you registered through `ctx.base`, nothing you do around it. The user can drag rows to reorder; when several add-ons hook the same place, they run in that order. The base's card in the plugin list says "N add-ons", and your own page says which plugin you extend.
- **Original only** (one switch per base): pauses every add-on on that plugin without touching their own switches, so the user can tell whether a problem comes from the base or an add-on. Turning it off restores each add-on as it was.
- **Failure cut-off**: only errors the host can pin on you count, that is, a step the host runs for you through `ctx.base` that throws or rejects. 3 within 60 seconds pause your add-on only (the base and other add-ons keep running). The row says "Paused · kept failing" with the last errors and a "Turn back on" button; the user's switch stays on. The pause is tied to your version, so publishing a fixed version lifts it; so does "Turn back on", or the user switching it off and on again anywhere. Errors in the base itself and in timers you start yourself don't count. Development copies are never paused (as with `ctx.internals`); errors go to the console, and a pause left by the installed copy of the same id and version does not apply to them.
- **Checkup after the base restarts or changes version**: the host checks each hook again (is this command, view or menu still there?) and marks the ones that are gone as "no longer matches". If a required hook is gone, your other hooks on the base pause too (the add-on itself keeps running; its own commands and data are unaffected); an optional one is skipped on its own. A version change also brings the data check, samples and one summary, and store auto-updates are checked before the swap as well. The whole sequence is under "When the base changes version: what the host checks" and the sections after it.
- Pausing an add-on can't undo what it already did (files written, requests sent).

## Demo stage: `ctx.stage` (2026-11-20+, experimental)

To make demo images or videos of a feature (store screenshots, release notes, promo material), you can ask Forsion to start a **demo stage**: a separate, isolated copy of Forsion that only holds the demo content your plugin package ships and the plugins you name. It is not signed in and never touches the user's vault or plugin data. You drive it step by step, then take full-resolution screenshots or record video. Desktop only; declare it in the manifest:

```json
{ "capabilities": ["stage"] }
```

```js
const stage = await ctx.stage?.open({
  fixture: 'fixtures/calendar-demo',  // folder in your plugin package: vault/ becomes the stage's vault, engine.json drives chat replay, human/CALENDAR.db is My calendar
  plugins: ['calendar'],              // installed plugins to bring in (package only, not their data)
  theme: 'light', locale: 'en',
  window: [1440, 900, 2],             // 1440×900 content at density 2: captures are 2880×1800 whatever the user's screen
  clock: '2026-11-20T10:00',          // where "now" starts in the stage (local time), so dates look the same every take
  engine: 'scripted',                 // optional: replay chats from engine.json, no model quota; default is no engine
})
await stage.space('calendar')
await stage.click('Friday')            // a reference from read (e12), css:<selector>, or the control's visible text
await stage.type('Launch event'); await stage.press('Enter')
const { outline } = await stage.read()
const shot = await stage.capture({ selector: 'main' })   // { bytes, width, height, mime: 'image/png' }
const rec = await stage.record({ fps: 30 })               // records this window; a pointer moves to each click first
await stage.click('New event')
await rec.pause?.(); await stage.press('Mod+P'); await rec.resume?.()   // the paused part is left out of the video
const video = await rec.stop()                             // { bytes, mime, width, height, durationMs }
await stage.close()
```

- **The first `open` asks the user** for permission; once allowed it does not ask again. If they decline → `denied`.
- There is one stage per computer at a time: while another plugin has it open → `busy`. Opening again from your own plugin closes the previous one first. The host closes it when your plugin is disabled or reloaded; after 5 idle minutes it stops on its own.
- Every `open` starts fresh from the demo content; tabs and settings from the last run are not carried over.
- `fixture` only accepts a relative path inside your plugin package, and symlinks in it are not copied. Only installed plugins can open a stage (not the copy running in the plugin sandbox).
- Screenshot pixels = window size × density; `rect` is in CSS pixels. Recordings are at most 3840 pixels wide and 120 seconds long (they stop on their own at the limit and `stop()` still returns them). The default is mp4; pass `format: 'webm'` for WebM.
- Recordings can pause (2026-11-26+): what happens between `rec.pause()` and `rec.resume()` is left out of the video, so you can cut setup steps and waits. Paused time counts toward neither `durationMs` nor the 120-second limit. Pausing while paused or resuming while not paused rejects, and calling either after `stop()` rejects with `closed`. `pause()` / `resume()` skip the queue: an action (click, key press) returns only once the window has settled, about 1.5 s later, and you can pause during that time. To keep just the start of each step, start the action without awaiting it, pause a few hundred milliseconds later, and resume once it returns. Older versions don't have these methods: write `rec.pause?.()` or check for them first.
- `engine.json`: `{ "models": [...], "runs": [{ "match": "text from the user's message (optional)", "events": [{ "type": "token", "payload": { "delta": "…" }, "delay": 40 }] }] }`. Each message sent in the stage replays the first matching entry in `runs`.
- The personal calendar (My calendar) is not in the vault: the calendar asks the engine for `human/CALENDAR.db`. To film a calendar with events, put `human/CALENDAR.db` in the fixture and use `engine: 'scripted'` (for a calendar-only shot, `engine.json` can be `{ "runs": [] }`). The replay engine serves it in place of the file in the real engine home. The format is the same as the real one, a plain database table up to 8 MB; every column needs `id` / `name` / `type` and every row `id` / `cells`, and in a table with a checkbox column every row is drawn as a to-do with a tick box: `{ "version": 2, "name": "My calendar", "columns": [{ "id": "name", "name": "Name", "type": "text" }, { "id": "date", "name": "Date", "type": "calendarDate" }, { "id": "done", "name": "Done", "type": "checkbox" }], "rows": [{ "id": "ev1", "cells": { "name": "Launch review", "date": "2026-11-20T14:00/2026-11-20T15:00" } }] }`. Edits to the calendar on the stage stay in that stage only. Without the file the stage shows an empty personal calendar; with `engine: 'none'` there is no engine, so the personal calendar can't be loaded. A link, something that is not a file, or a bad format makes `open` fail with `fixture-invalid`.
- Every failure rejects with an error that has a `code`: `unsupported`, `invalid`, `denied`, `busy`, `fixture-invalid`, `plugin-missing`, `timeout`, `closed`, `error`.
- **Publishing**: plugins that declare `stage` must pass store review before the official store installs them (the same per-version review as `internals-raw`). Dev loading and manual installs are not affected.
- ⚠️ `window.tangu.pluginSandbox` and `window.tangu.pluginStage` are internal host channels. Do not call them from a plugin; use `ctx.stage`.

## Removing commands and default shortcuts

`ctx.registerCommand` returns a function that removes exactly this registration (2026-11-16+). Registering the same `id` again from the same plugin replaces the earlier command in place (title, action and shortcut all updated), and the replaced registration's remover no longer does anything. So a plugin can add and remove commands while it runs (one per enabled template, say) without being reloaded. Disabling the plugin still removes all of its commands. Older hosts return `undefined` and add a duplicate when an `id` is registered again, so write `off?.()` and register each `id` only once there.

```js
const off = ctx.registerCommand({ id: 'my-plugin-insert-daily', title: 'Insert daily template', hotkey: 'Mod+Shift+Y', run: insertDaily })
off?.()
```

`hotkey` is the command's default shortcut, and only a suggestion:

- It must include `Mod` (⌘ on macOS, Ctrl elsewhere). With `Shift`, pair it with a letter, `[`, `]` or a named key such as `ArrowUp`, `F5` or `Enter` (Shift with a digit or punctuation types a different character and never matches); `Space` is not supported. Anything else is ignored with a console warning.
- It takes effect only while nothing else uses the key: Forsion's own commands, system and editor shortcuts, a key you set for another command, or another plugin's default for the same key (then neither plugin gets it). A key you set for this command always wins.
- An inactive default is marked in Settings → Shortcuts with "Plugin default {key} conflicts with “{other}” — not active", and switches on by itself once the key is free. You can always set a key for the command there yourself.
- Older hosts ignore `hotkey`.

## IM channels

An engine plugin can bring in another chat app (WeCom, for example) and reuse everything the built-in WeChat, Telegram and QQ channels have: a fresh session on connect, remote approvals, commands such as `/new` and `/model`, inbox forwarding, and the channel folder in the sidebar. Once installed, Settings → Channels shows a card for it; fill in the credentials the plugin asks for and click Connect. Disabling the plugin stops the channel and keeps the sessions it was bound to. For the API, see `ctx.registerChannel` in the engine plugin section of the plugin development skill; the WeCom plugin is a working example.

For a single-contact channel, the owner sends the six-digit code displayed on their computer to the bot in a direct message. Pass the message to the engine unchanged without logging the code. The engine handles pairing and keeps the code out of agent conversations. Unless you enable `multiPeer`, your driver must prefix each group chat’s `peerId` with `group:` so the engine can reject group bindings and messages.

If the platform limits proactive messages, set `ChannelDriver.proactiveWindowHours` to a positive number of hours. With `24`, for example, the engine sends desktop task reminders only if the owner sent a direct message less than 24 hours ago. It skips the channel if that time is unknown. Omit the field for no time limit. Channels with `multiPeer` enabled never receive these reminders.

One account can also serve many contacts: with `multiPeer: true`, each contact gets its own binding, session and working folder, so their conversations stay apart. They all use the same agent under the same account, so agent memory is shared, and these sessions have no project memory. The working folder only keeps files apart and is not a sandbox: tools running on the host can still read other folders, so be careful about who may talk and how tools are approved. The driver decides who may talk. These contacts do not own the channel, so `/stop` is the only command, inbox messages are not forwarded, and the desktop cannot switch the connected session. Older engines silently ignore the key, so check `ctx.channelCapabilities?.multiPeer` first. An inbound message can carry `agentSlug` to pin an agent for that contact.

For unattended deployments with credentials in the config, use `selfConnect: true` with `multiPeer: true`. The first incoming message starts the connection for an account that has never connected. An account the user disconnected stays disconnected.

When a driver implements `sendApproval`, approvals stop being text cards: the driver receives the tool name, arguments and preview, draws them itself, and answers through `respond`. Chat text can neither approve nor dismiss such a card, and it is rejected after 10 minutes with no answer. Implement `settleApproval` to learn how a card ended. A plugin's UI can fill in and connect a channel from its own bundle with `ctx.tangu.connectChannel(kind, fields, { modelId })`. This is desktop only, and other plugins' channels are refused. `modelId` becomes the channel's default model when it has none yet; a model the user chose stays.

A successful call returns `{ ok: true, accountId, label, sessionId, pairing?: { code: string, expiresAt: number } }`. When `pairing` is present, show the six-digit `code` locally, including any leading zeros. Ask the user to send it to the bot in a direct message within 10 minutes. The expiry time `expiresAt` is in Unix milliseconds. Never store, log or forward the code. Older hosts, older engines and `multiPeer` channels omit `pairing`. If your plugin does not show the code, the user can get a new one in Settings → Channels.

A driver can let someone else's request be worked on in a folder of the owner. Check `ctx.channelCapabilities?.workspace`, add `workspace: { root, autonomy, requester, taskKey }` to the inbound message, and implement `onTaskEvent` to receive progress and the result. The driver decides who may use which folder, from the owner's settings on this computer; the host takes the field as the owner's permission. A git repository is worked on in a separate copy that holds committed content only. Any other folder is worked on in place, one task at a time. Pushes go to new branches only. Pushing, deleting existing files and going online each ask the owner through `sendApproval`; those cards carry `ownerOnly`, and the person who asked for the work must not be able to answer them. A push card has to show the owner the remote address, branch, commit id and commit message in `change`. Implement `workspaceStillGranted` too: the engine asks once more right before work starts, so read the owner's settings again and return `true` only if they still allow it. Throwing from `onTaskEvent` means "send it again later", so return normally when an event can never be delivered. `ctx.channelWorkspace` checks a folder, reports whether this computer has a command line for such work, and cancels or continues a task. A `taskKey` is worked on once.

The work can also happen on another computer. Check `ctx.channelCapabilities?.remoteWorkspace`, send `workspace` with `remote: true` instead of `root`, and implement `openRemoteWorkspace`. It returns an object that runs commands, reads and writes files and switches the network on that computer; the engine still does the queueing, the time limit, progress, cancelling and what is left after a restart. No tool of such work opens a file of this computer. Commands are offline by default. When one needs the network, the engine first sends a card with `action: 'network'` and `minutes`, and lets that one command online only after it is approved. With `chatFiles` on the object, the agent can take files from the chat the work came from and post finished files back. Code cannot be pushed, and the result says so.

## Automation triggers

A plugin can add its own "when" to automations: register it with `ctx.automation.registerTrigger`, then call `ctx.automation.emit` when the event happens. Once registered it appears in the "External and plugins" group of the automation canvas trigger node. Users write the rules themselves and can restrict them by hours, weekdays, cooldown and a daily limit. "Remind me directly" costs no budget; "Wake Muse" goes through the usual budget checks.

You can only register inside your own namespace: `id` is a key, and the host builds `plugin:<plugin id>:<key>`. Names need both zh and en. When the plugin is disabled or uninstalled the trigger is unregistered; its rules are kept, paused with a stated reason, and resume once it is back. Events are not saved to disk, so an engine restart loses any a rule has not seen yet. Engine plugins use the same methods on `ctx.sdk.automation`. See `references/tangu-host-apis.md` in the plugin development skill for the code.

## Bundled automation templates

A plugin can ship ready-made automation rules that users choose to turn on. Put them in `automations/` inside the plugin folder (the package root for UI plugins), one rule per file; the file name is the key (lowercase letters, digits and hyphens). Each plugin can ship at most 16 valid templates, each file at most 32 KB. Both UI and engine plugins are supported; templates inside add-on packages (a manifest with `extends`) are ignored, so put them in the main plugin package. Files must be plain JSON without comments.

```json
{
  "formatVersion": 1,
  "name": { "zh": "新订单提醒", "en": "Remind me of new orders" },
  "description": { "zh": "订单表新增一行时提醒", "en": "Notify when a row is added to the order table" },
  "params": [
    { "key": "table", "type": "db", "name": { "zh": "订单表", "en": "Order table" } },
    { "key": "perDay", "type": "number", "name": { "zh": "每天至多", "en": "At most per day" }, "default": 20 }
  ],
  "rule": {
    "cond_type": "db_changed",
    "path": "{{param.table}}",
    "event": "row_added",
    "max_per_day": "{{param.perDay}}",
    "actions": [{ "type": "notify", "title": "New order", "body": "{{row.Customer}}: {{row.Quantity}}" }]
  }
}
```

- **Format**: `name` needs both zh and en, one line of at most 60 characters; `description` is optional, at most 200 characters; `rule` holds the automation rule fields, without the description, the on/off switch or observe mode.
- **Parameters**: at most 8. `type` is `db` (a `.db` table in the library), `file`, `folder`, `number`, `text` or `agent`, with an optional `default`. `{{param.<key>}}` is replaced only inside strings; a string that is exactly one number parameter becomes a number. Placeholders such as `{{row.X}}` are left for the engine. Using a parameter you did not declare makes the template invalid. The trigger type, the named agent and action types cannot use parameters. If a field gets too long after filling in the parameters, the template can't be turned on; nothing is cut short.
- **Off by default**: installing the plugin adds no rules. A rule with the id `plugin:<plugin id>:<key>` is created only when the user turns the template on and fills in its parameters, and each template has at most one. The rule remembers the library it was created in and stays on it when the user switches libraries. The switches are in the "Automations" group of the plugin's settings page on desktop (only plugins with templates get the group, and a plugin with no other settings still shows up under Plugin settings because of it). Templates without parameters turn on with the switch; templates with parameters use "Set up…" to fill them in place and then "Turn on"; templates that need review (see below) open as a draft in the automation editor and count as on only after the user saves. Rules that are on get a "View in Automations" link; the automation detail shows the plugin name under "From", and offers "See changes / Use new version" when the user edited the rule and the plugin has a newer version.
- **Action limits**: `tool_call` can only call tools of this plugin that declare `automationSafe`; if the tool found at run time does not belong to the plugin, it is not called and the rule is turned off. Templates with `agent_run`, `send_message` or a named agent only give the user a draft; once the user has looked it over, it is saved as an ordinary rule. The template it came from is only recorded and grants no extra permissions.
- **User edits are kept**: when a plugin update changes a template, rules the user has not edited switch to the new version automatically. Rules the user edited are left alone and only show that an update is available; the user restores the template themselves. If the new version adds a parameter, changes a parameter's type, becomes invalid or is removed, rules already on are not deleted, changed or turned off; they only show that an update is available and why. Broken files are still listed with the reason and do not affect other templates.
- **Rules created from templates belong to the user**: your code's `ctx.automation.ensure`, `save` and `remove` can't change or delete them. When the plugin is disabled these rules are turned off; when it is enabled again, only the ones the user did not turn off are turned back on.
- If your code already uses the same rule id through `ctx.automation.ensure`, the template with that key cannot be turned on, so keep keys distinct. Once the user edits the content of an `ensure` rule in the automation panel, reloading the plugin no longer writes the content back.

See `references/tangu-host-apis.md` in the plugin development skill for details.

## Notifications (`ctx.notify`)

`ctx.notify(message, { level, title, action, key, undo, urgent })` shows a card in the top-right corner on desktop. On a phone (a window narrower than 640) it is a banner under the status bar: it covers the row of capsules at the top, never the page's content, and shows one card at a time while the rest wait. The source and the message take one line each and are cut at the end when they do not fit; the button and × sit on the same line at the right. On a phone, tapping the message does what the button does, and swiping up or tapping × dismisses it.

- How long it stays: on desktop, 8 seconds with a button, otherwise by level. On a phone, 5 seconds, 10 seconds while a screen reader is on; `error` and `sticky: true` stay until dismissed.
- `key`: a later card with the same key replaces the earlier one. On a phone the words and the button change in place, and the time counts from when the card first appeared, without starting again.
- Throttling on a phone: after a card from your plugin goes away, the host shows no more of your cards for a while (30 seconds when it timed out, 2 minutes when the person swiped it away or tapped ×). `ctx.notify` still returns normally and does not throw, so keep counts or state in your own interface (numbers in a list, a badge on a tab) for when the person comes back. System notifications while the app is in the background are never throttled.
- `undo: true` (since 2026-11-15): this card is the way back from something the person just did (Undo after a delete). On a phone it stays 8 seconds and is never throttled.
- A card with a button that you show synchronously while handling the person's tap or key press (an Undo right after a delete) is treated the same way on a phone, even without `undo`: 8 seconds, never throttled. If you show it from a callback, after waiting for a file or the network, the host cannot tell it came from what the person just did, so pass `undo: true` yourself.
- While the app is in the background, a phone shows no banner, only the system notification. The cards wait and come one at a time once the person is back, with the same throttling, but not as a whole backlog. The card on screen when the app goes to the background (unless it is sticky) is taken back too: it comes first once the person is back (waiting `urgent` cards still go before it), for its full time, and never times out in the background. These always stay: cards with `undo`, sticky cards, `error` cards, the card that was on screen, and cards whose system notification could not be posted (for example when the person turned system notifications off or never allowed them; these come one by one once the person is back, without the per-plugin cooldown). Of the rest, `urgent` cards keep the newest one per plugin and key, and all of them stay (separate approvals all stay; the system notifications are cleared from the shade once the person is back, so none are dropped). Other cards keep the newest one per plugin and fill whatever is left of 3 slots, newest first; when there are already 3 or more `urgent` cards, none of them stay. The system notifications for the ones left out have already been posted; keep the numbers in your own interface.
- While a native sheet from the bottom of a phone's screen (a menu, a text prompt, a confirmation) is open, no banner shows either: the cards wait, without counting down, the card on screen (unless it is sticky) is taken back as well, and they come once it closes, each for its full time.
- System notifications: a plugin keeps only its latest one, except cards with both `urgent: true` and a `key`, which get their own notification per plugin and key (a later one with the same key replaces it). So give cards like approvals `urgent: true` and their own key, and your later ordinary cards will not replace them.
- `urgent: true` (since 2026-11-15): someone, a person or an agent, is stopped and waiting for the person (an approval, for example). On a phone it is never throttled and goes ahead of cards that can wait. It is not sticky; it stays as long as any other card.
- Both only count when they are `true`, and older hosts ignore them, so you can pass them without checking the host version. Give a card that skips the throttle its own `key` (such as `approval:<id>`) instead of sharing one with ordinary cards; otherwise it replaces them.

## When plugin data can't be read

Since 2026-11-17, `ctx.loadData()` tells "never saved" apart from "saved but unreadable". It returns `null` when nothing was ever saved (or when the saved value is `null`). When the data exists but can't be read (a read error, an empty file, a write cut off halfway, a hand edit that broke it), it rejects with an error whose `code` is `plugin-data-unreadable`. Before, the host treated that case as never saved too, so the plugin started from defaults and its next `saveData` overwrote everything the user had.

When you get this error, don't carry on with defaults and save. Turn off the feature that needs the data, tell the user, and try again on the next load. The host never changes the original file. If a plugin catches the error and saves anyway, the desktop and phone apps first copy the original to `<id>.json.unreadable-<time>`, and refuse the save when even the original can't be copied. For a plugin with `"syncData": true`, if the local file's content is broken and there is a copy in the cloud, the host restores the cloud copy and `loadData` returns normally. Data the plugin saves after a failed read is not uploaded and can't replace the cloud copy until the host has checked with the cloud, even if a later read succeeds or the app restarts. Once a read has failed, this applies to every save the plugin makes until it is reloaded. The next time the cloud is reachable, the cloud copy replaces it if there is one, and the local data it replaces is first copied to `<id>.json.replaced-<time>`. If the cloud has no copy, the local data is uploaded, unless another device uploads one first, in which case that copy wins. If you `await` it in `setup` without catching it, the plugin fails to load and the plugin list shows "Failed to load". Older hosts still return `null` when the data can't be read.

Since 2026-12-08, a plugin's data on a Unit device page in the browser is limited to 1 MB, counted as the UTF-8 JSON that is sent (a CJK character is 3 bytes, and escaped quotes and backslashes count too). Above that, `ctx.saveData()` rejects with an error whose `code` is `plugin-data-too-large`; `limitBytes` is the limit and `bytes` the size of this save. Nothing is sent and the stored copy stays as it was. Before, the whole copy was uploaded first and then refused, and the error only said `Plugin data HTTP 413`. Cap anything that keeps growing (run logs, history) yourself, and when you get this error, shrink the data before saving again rather than retrying the same copy. The desktop and phone apps have no such limit.

Since 2026-11-18, `ctx.saveData()` rejects a value that turns into nothing as JSON (a function, a `toJSON` that returns `undefined`) and writes nothing. Before, such a value was written as empty content, which the next load then couldn't read. A BigInt or a circular reference already made it reject.

## Plugin data sync across devices

A plugin that sets `"syncData": true` in its manifest has the data it saves with `ctx.saveData` synced to your other computers and phones through your Forsion account. When you are signed out or offline, the data stays on this device as before and is uploaded once you are back online. If two devices both changed it, the later change wins. The plugin's detail page has a "Sync plugin data across devices" switch to turn it off on one device. If someone uninstalls the plugin without ticking "Keep settings", the copy in the cloud is cleared too; restoring from the Trash uploads this device's copy again, and any other device that still has the plugin uploads its copy as well. The web version does not sync yet. For the API, see the `loadData/saveData` notes in the editor section of the plugin development skill.

## Online vaults

- `ctx.app.vaultKind ?? 'local'` reports whether the vault open in this window is local or online. Older hosts may omit the field.
- `ctx.app.vaultRoot?.()` returns `null` with no open vault. It returns an absolute path for a local vault, `cloud://<vaultId>` for a default or independent online vault, and `cloud://<vaultId>/<libraryId>` for a legacy online library. Online roots identify the vault. Pass vault-relative paths to file APIs and use `ctx.app.hostPath?.(path)` when you need a filesystem path. It returns `null` online.
- On desktop, the online vault’s `ctx.storage.vault()` layer stays on this computer. That layer’s `hostPath()` returns `null` online. The app layer continues to follow the engine’s host path capability. `importFromVault()` on either layer rejects with `Plugin storage import needs a local vault` online. Keep the migration pending and retry once a local vault is open.

## Plugin data folder: `ctx.storage` (2026-11-26+)

Plugins used to have only the one JSON blob of `ctx.loadData` / `saveData`, so a plugin that stored images, drafts, caches or indexes had to write them into the user's vault under `Plugins/<plugin ID>/`: the vault kept growing, and all of it synced along with the notes. Now every plugin has a **plugin data folder outside the vault**, `ctx.storage`, for text or binary files of any size. The skill carries the same description in `references/plugin-storage.md`.

### What goes in the vault, what goes in plugin data

- **In the vault** (through `ctx.app.workFolder()`): notes the plugin saves for the user (things they open from the file tree), the files those notes embed, and finished exports the user asked to save there.
- **In `ctx.storage`**: everything that belongs to the plugin itself: settings and state beyond the JSON blob, indexes, caches, drafts, trial versions, intermediate output, logs, job records, undo copies, version snapshots, window captures, renders, bundled scripts and tools.
- **Self-check**: after uninstalling this plugin, would the user still want this in their vault? Yes → vault. No → `ctx.storage`.
- **The one exception**: a small index (a few KB) that only makes sense next to the notes, such as "which note was clipped from which URL", may stay a dot-file in the work folder. Anything large or ever-growing (snapshots, undo copies, one sidecar per image, renders, window captures, tool scripts) goes into `ctx.storage`.

| Example | Where |
|---|---|
| Clipped articles, meeting minutes, transcripts, quick notes, literature notes, weekly reports, card decks, whiteboards, mind maps, video project files | vault |
| Images, audio and video embedded in those notes; a PDF or mp4 the user chose to export | vault (beside the note, or where the user chose) |
| Trial drafts, the image of every render, window captures | `ctx.storage`; give the user a "Save to vault" button for the one they want to keep |
| Indexes, caches, job records, undo copies, version snapshots, raw output of a failed model call | `ctx.storage` (per-library ones in the `vault()` layer) |
| Scripts, tools, music and notes the plugin keeps for itself | `ctx.storage`, or ship them in the plugin package |
| Recordings, imported 3D models, dropped-in reference originals | either: the vault when a note links or embeds it, `ctx.storage` when only the plugin uses it |
| A few-KB index that matches notes to their sources | may stay a dot-file in the work folder |

The host does not block vault writes. A dev copy that writes a dot-file, or a single non-note file (not `.md` / `.db`) over 5 MB, into the vault gets one console hint; installed plugins get none. The work folder's default is unchanged (`Plugins/<plugin ID>`, and a folder the user set still wins); its meaning narrows to "where the plugin saves notes for the user". A plugin that saves no notes never creates its folder in the vault.

### API

Paths are relative to the layer and `/`-separated; `..`, absolute paths (a leading `/`) and drive letters throw a `TypeError`. After the plugin is turned off, the read and write methods reject (`plugin-disposed`) and `url()` / `vault()` return `null`.

```js
const store = ctx.storage
if (store) {
  await store.write('exports/c1.png', pngBytes)          // atomic, creates parent folders
  img.src = store.url('exports/c1.png')                   // an address for <img> / <video>
    ?? URL.createObjectURL(new Blob([await store.readBytes('exports/c1.png')], { type: 'image/png' }))
  const files = await store.list('exports')               // [{ name, path, kind, size, mtime }]
}
```

- `readText(path)` / `readBytes(path)`: `null` when the file does not exist; **any other read failure rejects**. Never treat it as empty and write defaults over it.
- `write(path, data)`: temp file + rename, replaces an existing file. A plugin's write-type calls (`write` / `append` / `remove` / `move` / `importFromVault`) share one queue and run in call order, so while a long `importFromVault` runs, that plugin's later writes wait for it. `append(path, data)` appends (creating the file when missing), for writing large output such as recordings in chunks; it is not atomic.
- `list(folder?)`, `stat(path)`: `[]` / `null` when missing. `remove(path)` deletes permanently (this is the plugin's own data: no trash). `move(from, to)` moves within the same layer and rejects when the target exists.
- `usage()`: bytes of the whole folder (both layers) and of its `cache/` folders.
- `url(path)`: a synchronous address for `<img>` / `<video>` / `fetch`, read in byte ranges (videos can seek). `null` where the host cannot give one: then read the bytes and make a Blob URL.
- `hostPath(path?)`: the absolute path of a file or folder in this layer on the computer (omitted = the layer root), for handing to the Agent or a script (a `cwd`, a script path). Async; it has a value only when the engine runs on this computer (the same gate as `ctx.app.hostPath`), and is `null` on mobile and after the plugin is turned off. It only computes the path: it does not create the folder or check that it exists, so write into it first. Older hosts lack it: `await ctx.storage?.hostPath?.('tools')`.

### Two layers

- `ctx.storage` follows the app: it survives switching vaults and works with no vault open.
- `ctx.storage.vault()` is a layer per library (`vaults/<library key>/` in the same folder), for indexes and caches derived from one vault's notes. `null` with no library open; the methods are the same. It is also `null` while the library is still being restored at startup: call `vault()` when you need it rather than keeping the one you got at startup. The key comes from the library folder's path: a library moved outside Forsion gets a fresh, empty layer, and the old one stays and still counts in `usage()`. After the user switches libraries, operations on the old library's layer reject: call `vault()` again.
- `cache/` in either layer is the plugin's to rebuild at any time: "Clear cache" in the Data section of the desktop plugin page empties only that.
- Reserved names (any letter case): the top-level `vaults/` on the app layer and the top-level `.forsion-imports/` (import records) on a vault layer; writes there are refused.

### Where it lives, where it exists

| Host | `ctx.storage` |
|---|---|
| Desktop | `~/.forsion/tangu/plugin-data/<plugin ID>/` (dev: `~/.forsion-dev/…`; Store installs use `market-<uuid>` as the plugin ID), the same folder as a same-ID engine plugin's `paths.dataDir` |
| Mobile app | the app's private data folder (`Data/plugin-data/<plugin ID>/`). `url()` returns `null` until the app has resolved its file address at startup. `importFromVault` rejects on a cloud vault (nothing is written) and works on a local vault; uninstalling keeps this folder (like the JSON blob) |
| Web, shared pages, older hosts | absent: write `ctx.storage?.…` |

⚠️ Don't confuse it with `~/.forsion/plugins-data/<id>.json` (with an s): that is the `ctx.loadData` / `saveData` blob. Hard-code neither path.

Not synced with the account (`syncData` covers only the JSON blob), not in the vault, no library needed. When the plugin is uninstalled on desktop, its data folder goes to Forsion's trash together with its settings; ticking "Keep settings and data for a reinstall" keeps it.

When the host has no `ctx.storage` (web, older versions), keep doing what you did before (small state in the JSON blob, files in the work folder), or turn the feature off and say why; don't push large data into `localStorage`.

### Old data already in the vault

The host never moves or deletes old files in the vault. For old data the plugin recognises, copy it in with `importFromVault`; the originals stay in the vault for the user to delete or keep (the Data section of the plugin page says how many files the work folder still holds).

```js
const v = ctx.storage?.vault()                      // needs an open library
if (v) {
  const r = await v.importFromVault({
    id: 'index-v1',                                   // [a-z0-9][a-z0-9._-]{0,63}; once per library
    from: `${ctx.app.workFolder()}/.my-index.json`,   // vault-relative
    to: 'index.json',                                 // optional; default: the layer root
  })
  // r.status: 'complete' / 'already-done' → read the copy in v from now on
  //           'missing' → nothing there, nothing recorded; call again later (sync may deliver it)
  // r.skipped: targets that already existed with different content, left alone
}
```

- `from` must be inside your work folder, `Plugins/<plugin ID>` or `Plugins/<display name>` (the default before 2026-10-21); anything else rejects.
- Copy, never move: every file is checked against its original. A second call with the same `id` returns `already-done`; a completion record that cannot be read or recognised rejects, so don't treat that as "not copied yet".
- Call `ctx.storage.importFromVault` for data that follows the app and the `vault()` layer's for per-library data; both need an open local library.
- Don't delete the vault originals yourself after copying; tell the user they can.
- This is not `ctx.app.migrateWorkFolder`: that one moves **notes** from an old folder into the new English-ID work folder.

### The engine half

`ctx.paths.dataDir` is still `<TANGU_HOME>/plugin-data/<engine plugin ID>/`. An engine plugin inside a Forsion plugin bundle also gets `ctx.paths.bundleDataDir` (2026-11-26+): the bundle's plugin data folder `<TANGU_HOME>/plugin-data/<bundle plugin ID>/`, which is what the desktop half sees as `ctx.storage` (the `market-<uuid>` folder name for Store installs, the bundle manifest `id` otherwise); it equals `dataDir` when the two IDs match. Older engines lack it: `ctx.paths.bundleDataDir ?? ctx.paths.dataDir`. The two halves share one folder only when the engine runs on this computer (the local managed engine); with an engine on another computer they are separate. The engine half also leaves the top-level `vaults/` alone and expects `cache/` to be emptied.

## Startup and icons

Settings → Appearance → Startup and icons lets you upload a brand icon and animated startup artwork, choose Default / Breathing / Spinning / Still, and preview or restore the defaults. The brand icon updates in the app at once; desktop also writes it to the system so it stays after quitting (the Finder / Dock / Launchpad icon on macOS, the Start menu, desktop and taskbar shortcuts on Windows; on Linux only while running). The startup screen takes effect at the next launch, and the installer icon doesn't change. The default startup screen is the built-in Tree shadow (window light and branch shadows on a wall, with one classical verse); it does not follow the app icon and yields only when the user picks startup artwork. The original animated tree logo is under Startup artwork → Built-in → Classic logo, which still follows the app icon. Web and Mobile share the in-app settings; on Android the home screen icon follows built-in icons only (the system only allows switching between icons shipped in the app, and the switch happens after the app is left), uploaded images and plugin icons show only inside the app, and the phone's system launch screen is not part of this entry.

Plugins contribute optional image choices through `ctx.registerAppearance`. The artwork is embedded in the plugin package and cached once selected, so launching needs no network and doesn't wait for the plugin to run; disabling or removing the plugin falls back to the default. A complete sample is in `tangu-agent/skills/forsion-plugin/samples/forsion-sample-appearance/`.

```js
ctx.registerAppearance?.({ id, label, labelEn, icon, splash })
```

Plugin tasks, read-only external engines, isolated Git workspaces, native schedules and the Desktop MCP seams are covered in [Task SDK](./plugin-tasks.md).

## Pictures and videos of your own UI (since 2026-11-19, desktop)

A plugin can take a PNG of **its own** UI (`ctx.ui.capture`) or record a video of it (`ctx.ui.record`) — for feature screenshots and demo videos made automatically. The host reads the real pixels on screen, so host parts mounted inside your view (Chat Box, editor, table, chat), canvases and web surfaces come out exactly as drawn — a DOM-to-image copy can't do that. Desktop app only; on web, mobile and older versions both are `undefined`, so call them with optional chaining.

```js
const shot = await ctx.ui.capture?.(el)            // { bytes: PNG, mime: 'image/png', width, height, scale }
const rec = await ctx.ui.record?.(el, { fps: 30, maxSeconds: 30 })  // the first frame is already in when this resolves
/* … run the demo … */
const video = await rec.stop()                      // { bytes, mime, width, height, durationMs, frames, stoppedBy }
```

Rules:

- **Only your own elements**: the element must be inside a surface the host gave your plugin — your views, `ctx.ui.float` floats, your own `openDialog` / `confirm` / `popover` / `contextMenu`. Host elements and other plugins' views are refused (`not-owned`). Tool result cards, settings pages and embed renderers don't count yet.
- **Only what is on screen**: the whole element must be visible — not scrolled out of its scroll container, not cut by a panel edge, not under someone else's layer (`clipped` / `covered`). Your own floats, dialogs, popovers and `ctx.ui.contextMenu` menus on top are fine. For a picture bigger than a panel, stage it in a window-scope `ctx.ui.float`, or shrink it with a CSS transform.
- **Pixel density follows the screen**: 2× on Retina / 200% Windows scaling, 1× on a standard display. `scale` only lowers it — it never invents pixels (the result's `scale` is what you got).
- The host waits two frames so your last DOM change is painted; wait for your own fonts and images first (`document.fonts.ready`, `img.decode()`).
- **No mouse cursor**; a minimized / hidden window can't be captured (`window-hidden`).
- **Recording**: the rules above are checked once at the start. The frame size is fixed at the start (even numbers, fitted into 3840 × 2160); it follows the element once it has moved (frames taken while it is moving are dropped, so a dragged or scrolling element holds its last frame until it settles), and holds the last frame while the element is off screen, smaller than that frame, or the window is minimized — nothing else gets recorded instead. Menus or host notices that appear over it later are in the video. One recording per window at a time (`busy`); no audio. MP4 / H.264 by default (plays in WeChat, CapCut, QuickTime), WebM where that isn't available; pass `mimeType: 'video/webm;codecs=vp9'` for WebM. The video stays in memory until `stop()`; `maxSeconds` counts from the first frame, default 60, at most 300. When `maxSeconds` ends it, `stop()` still returns that video; `cancel()` throws it away. Disabling / reloading the plugin cancels it; if the encoder fails the recording is dropped and `done` / `stop()` give `null`.
- Failures reject with an error named `PluginCaptureError` whose `code` is one of `not-owned` / `detached` / `empty` / `clipped` / `covered` / `window-hidden` / `busy` / `unsupported` / `unavailable` / `disposed` / `failed`; a non-element throws a TypeError synchronously.

Measured on macOS Retina: a 480 × 300 element gives a 960 × 600 PNG; a whole plugin view (2162 × 1728 pixels) recorded at 30 fps gets about 29 fps. These two calls keep plugins to their own UI by contract — they are not a sandbox: plugins run in the same renderer as the host.

## Tool result cards

A plugin with an engine half can give the tools it registers a result card: after Tangu calls such a tool successfully, the chat shows the plugin's card instead of the generic one-line tool record. The card is drawn right in the Forsion interface and follows the theme and text size. Only tools the plugin's own engine half registered can get a card; built-in tools and other plugins' tools cannot (the one exception is hard-coded in the host: the signed Forsion Extend can draw cards for the two built-in tools that publish web pages and list my web pages). From 2026-10-28 a `match` can take only some of a tool's calls (for example when one argument has a certain value). While the tool is still running, when it failed or is waiting for your approval, and while the plugin is disabled or reloading, the generic record shows as before. Cards are still there when you reopen an old conversation.

A card sits in the chat by default, with "Open in Desk" at its top right. A plugin can also declare that a card goes straight into the Agent Desk (for whiteboards and boards that need room); the chat then keeps a placeholder card that says "Showing in Desk", and "Back to chat" moves it back. The ⋯ menu at the top of the Desk has "Move back to chat" too. The plugin keeps state such as zoom and scroll position across moves. On phones, with the Agent Desk turned off, or when the window is too narrow for the Desk, cards always show in the chat. A card can quote part of its content above the chat input, the same as selecting text in a reply and quoting it, and you decide whether to send it; cards cannot write files or send messages for you. For the API, see the "Tool result cards" section of the plugin development skill.

## Widgets you draw

A result card lives in one reply. From 2026-12-19 a plugin can register a **widget** with `ctx.registerWidget?.(…)`: registered once, used in several places. When one of its tool calls succeeds, the widget shows at the end of that stretch of tool records (same place and frame as a result card, and it can also open in the Desk); under its header a second row reads "Widget · Add to cards / Save to dashboard / Put on Home / ⋯", which pins it there. A widget that declares `library` also shows in the dashboard and Home widget libraries.

A registration gives the name (Chinese and English), the dashboard sizes it allows, how to draw it with `mount(el, { params, surface, size, call, state, markDeleted })`, and which tool calls map to it:

```js
ctx.registerWidget?.({
  id: 'post',
  title: { zh: '帖子', en: 'Post' },
  sizes: ['md', 'wide', 'lg', 'full'],
  tools: [{ tool: 'local_feed', match: (call) => call.args?.action === 'post', params: (call) => ({ id: JSON.parse(call.result).id }) }],
  mount(el, w) { /* read the post by w.params.id, then draw; call w.markDeleted() only when the read says it is gone */ },
})
```

A few rules:

- **A pin is a reference**: plugin id + widget id + params, not a snapshot of the card. Every place mounts the widget again and the plugin reads again, so changes to the object show up everywhere. Put ids in params (plain JSON, up to 1 KB), not content. The same params are the same widget: in one reply only the last call with those params gets a card and earlier ones fall back to a tool record; past 5 widgets in one reply, the rest fold into "N more".
- **Ownership is the same as for result cards**: only tools your own engine half registered, and nothing while the tool list is unknown. Register either a widget or a result card for a tool, not both. `registerToolResultRenderer` still works and counts as a widget that only goes to chat and cannot be pinned.
- **Deleted is not unreadable**: call `markDeleted()` only when your own read says the object is gone. The chat card is then marked "Deleted" and its pin buttons are turned off, and pinned copies show "The original was deleted" with "Remove from here". A failed read, an unfinished sync or being offline is not deletion.
- **Plugin not running**: while the plugin is disabled, reloading or not installed, the chat shows a tool record; pinned copies keep their place and show "This widget's plugin isn't running", then come back when it runs again. Nothing is lost.
- **Check params**: pinned params may come from a dashboard file synced from another device, so validate them in `mount` (id format and so on). Only chat and the Desk pass `call` (the tool call); pinned copies don't.
- **Phone**: the phone has no card rail and no Home widgets, so the pin row is desktop only; in chat the widget draws where it can, otherwise the call stays a tool record.

### Two faces: drawn and data (2026-12-19+)

A widget can have two faces; give at least one:

- **Drawn face** `mount(el, w)`: the one above, where the plugin draws into `el` itself. Use it for interactive or unusual cards.
- **Data face** `data({ params, size, surface }, { signal })`: the plugin returns plain JSON that names a layout, and the host draws it the same way it draws Home cards. It may return a Promise.

The host knows four layouts (all text is plain; the host never parses Markdown):

| `layout` | Fields | Look |
|---|---|---|
| `list` | `rows[]`, `footer?`, `empty?` (rows as in Home list cards) | Same as a list card, cut to the size |
| `stat` | `value` (a string you format), `unit?`, `label`, `delta?`, `tone?` | A big number and a line; `delta` in the signal color, `tone: 'warn'` in the warning red (as list rows) |
| `progress` | `done`, `total`, `label`, `meta?` | A ring and a percentage on the small size, a bar and "6 / 10" on medium, plus `meta` on large |
| `item` | `title`, `text?`, `source?`, `time?`, `thumb?` | The summary of one thing; small shows the title and source, medium a 56 px thumbnail and two lines, large the picture above the text |

Each can carry `url` (only `forsion://`; a click opens it; without one the card isn't clickable, and a manifest card opens its `space` as before). `thumb` must be a picture under your package's `assets/` (full relative path such as `assets/cover.png`, as for `ctx.assets.url`; png / jpg / webp, drawn on desktop only) or a `data:image/png|jpeg|webp` URL of at most 64 KB; external links are never drawn. Return `{ deleted: true }` when the object is gone, which is the same as calling `markDeleted()` in a drawn face; when a read fails, throw as before, and never return an empty value.

When the host asks and what happens when a read fails work as for Home list cards: on mount, on `ctx.widgets?.invalidate(widget id)`, and when the window comes back after 30 s or more; one call at a time per card, size and place. No answer in 10 s, an error or an invalid value shows "Couldn't load right now" and keeps the last good value; it never counts as empty. A layout the host doesn't know (or a newer `layoutVersion`) shows "Update Forsion to show this". `private: true` only affects system desktop widgets (they show the title and a count); the app shows the widget as usual.

The host picks the face; people can't switch it in this version:

- Chat, the Agent Desk, the card rail, and md / wide / lg / full on dashboards and Home: the drawn face first, the data face when there is none (medium size in chat).
- Small `sm` cards on dashboards and Home, and dashboards in the phone app: the data face first, the drawn face when there is none.
- System desktop widgets (a later version): the data face only; widgets without one aren't offered.

**Write only `data`** when the card is a few numbers, a progress or a summary with nothing to interact with. It is the least work and also works on the phone and system desktop. **Write both** when a large card needs interaction (expand, tick, page) and you also want a clean summary on small cards and the phone. A widget with only `data` can't register on versions before 2026-12-19 (`mount` was required then): to support them, give a `mount` too, or set `minAppVersion` in the manifest.

```js
ctx.registerWidget?.({
  id: 'post',
  title: { zh: '帖子', en: 'Post' },
  sizes: ['sm', 'md', 'wide', 'lg'],
  library: { params: {} },
  async data({ params, size }, { signal }) {
    const id = typeof params.id === 'string' && /^[a-z0-9-]{1,40}$/.test(params.id) ? params.id : null
    const post = id ? await readPost(id, { signal }) : await readLatestPost({ signal })
    if (post === 'gone') return { deleted: true }
    return {
      layout: 'item', title: post.title, text: post.excerpt, source: 'Sample posts', time: post.ago,
      ...(size !== 's' && post.cover ? { thumb: 'assets/cover.png' } : {}),
      url: `forsion://open?view=demo-post&id=${post.id}`,
    }
  },
})
```

Home cards declared in the manifest (`widgets`) can use `"layout": "stat" | "progress" | "item"` too; `ctx.widgets.provide` then returns an object with that same `layout`. Return the layout you declared; a mismatch shows "Couldn't load right now".

**Opening a Space at a target**: `ctx.app.openSpace?.(id, { target })` can carry a string of up to 512 characters to the window that ends up showing the Space, including a Space locked to a window of its own. Receive it in `ctx.app.onOpenTarget?.((e) => …)` (only your own targets, dropped after 15 seconds) and do the positioning there, not after `openSpace` resolves. Older versions have no `onOpenTarget`: open, then position yourself as before. For the API, see the "Widgets you draw" section of the plugin development skill.

## Process-row sentences

Tangu folds a reply's tool calls into one process row; expanded, each call is one line. A plugin tool's line reads "plugin name · tool name" plus its first argument by default. A plugin with an engine half can call `ctx.registerToolLabel?.(…)` to describe its own tools in plain language instead, such as "Clicking “Send” in Chatter" or "Typed “See you tomorrow” in Chatter", optionally with the icon of the app being worked on. Claiming works like tool result cards: only tools the plugin's own engine half registered are handed to it.

The host calls the plugin's `describe` whenever it draws that line, passing the call's arguments, its result, its phase (running, done or error), the interface language, and the plugin's own earlier calls in the same reply (up to 40, so app and button names from earlier results can be reused). While the tool runs, the folded process row rolls through each step's sentence; once everything finished, the folded row keeps its summary and each line of the expanded list shows the "done" sentence. The current-step line in the Tangu summary panel uses the same sentence. Lines are rebuilt when you reopen an old conversation or switch the interface language. If `describe` throws or gives no sentence, the line shows as before; the sentences go away when the plugin is disabled or reloaded. App icons show only in the desktop app on macOS; elsewhere the usual tool icon shows. Only this line for people changes: what the model sees (tool descriptions and results) stays the same.

The host remembers each sentence: it asks again only when the call itself, its phase, the interface language or the earlier calls change. Write `describe` as a function of the data passed in, with no side effects. If a sentence or icon also depends on something else (an app icon you only learn later, for example), add `revision()` returning a number or string that changes along with it; the host asks again when it differs.

```js
ctx.registerToolLabel?.({ tool: ['act_ui', 'observe_ui'], describe(call) { return { text, icon: { appBundleId } } } })
```

## Stopping a run and following a run's status

`ctx.tangu.agentStatus` / `subscribeAgentStatus` take a session. From 2026-11-13 they also take `{ runId }`, which means the session that is running that run right now. That suits views that know a `runId` but not the session (such as the Computer Use live view). When no session is running it, the status is idle with an empty `runId`.

`ctx.tangu.stop?.(…)` stops a run the same way the stop button in the chat input does: with no argument it stops the current session in the main area, with a session id that session, and with `{ runId }` the session running that run. If the run cannot be found or the session is not running, nothing is stopped and it returns `false`; it never stops another session instead. Older versions and setups without chat do not have it, so do not show a stop button there. For the API, see the "Agent status" section of the plugin development skill.

```js
const ok = await ctx.tangu?.stop?.({ runId })
```

## Summary panel cards

The Tangu summary panel is a stack of cards that desktop versions have had since 2.13.8-beta.1. In versions after 2.15.1 it lives in the Summary tab of the right sidebar; before that it sat on the right of the chat (cards follow the width of where they sit, about 230px in the right sidebar, so do not lay out for a fixed width): Progress, Background, Outputs, Sources, Scope and the Agent Desk. A plugin adds a card with `ctx.summary?.registerCard`. It sits in the same stack as the built-in cards; plugin cards start out above the Agent Desk, and the host remembers the order people drag them into. Cards open and close with their content: a card opens by itself when its `count` goes up. When someone opens or collapses a card by hand, that lasts until the current chat turn ends and is not remembered. `defaultCollapsed` decides whether the card stays collapsed while nothing new arrives. When the panel runs out of room, the host first collapses the card that has gone longest without anything new, or makes the last card's body shorter, so do not count on a 240px body. `mount` runs once in each chat's summary panel (switching chats unmounts and mounts again), and `host.sessionId` is the chat this copy belongs to. `host.update({ count, hidden })` sets the count in the card header or hides the card for now. The body is at most 240px tall (less when the panel is short), and the host scrolls anything longer. Only desktop Tangu has the summary panel, so use optional chaining; earlier versions have no `ctx.summary`. For the API, see the summary panel plugin card section of the plugin development skill.

```js
ctx.summary?.registerCard({ id, title: { zh, en }, defaultCollapsed, mount(el, host) })
```

## Home widgets (since 2026-11-07)

Home is a dashboard that holds widgets. A plugin can add its own cards: the plugin declares the card in its manifest and supplies the data, and the host draws it in the same style as the built-in Inbox and Recent notes cards. People add cards from Home → Edit layout → Add widget, where plugin cards sit in the Content group. When a plugin is turned off, its card shows a placeholder; when it is uninstalled, the card is not drawn (the placement is kept and comes back if the plugin does).

This version supports **list cards** only: each row has a time or a checkbox on the left, a title, and a short note on the right, rows can be grouped (for example "Tomorrow"), and there can be a footer line. Cards are read-only. Clicking the header or a row opens the Space you declare; the first version cannot check items off or write back.

List the card folders in your manifest. Each folder holds a `manifest.json`, the same folder layout as widgets made by agents:

```json
// manifest.json
"widgets": ["widgets/today"]

// widgets/today/manifest.json
{ "schemaVersion": 1, "id": "today", "title": "Today", "titleEn": "Today", "layout": "list", "icon": "date", "space": "calendar" }
```

- `id` is unique within your plugin (lowercase letters, digits, hyphens) and is stored in the Home layout as `plugin:<plugin id>/<id>`. `title` is required (your canonical name, usually Chinese); `titleEn` is shown in the English UI.
- `icon` is a name from the plugin icon vocabulary (the same list as `registerView`'s `icon`). Without it, the card uses your icon.png.
- `space` is the Space id opened when the header or a row is clicked; leave it out to stay on Home. Up to 8 cards; a broken one is dropped on its own.

Supply the data with `ctx.widgets.provide`. The host asks while the card is on Home; return an array of rows or `{ rows, footer, empty }`.

```js
ctx.widgets?.provide('today', async (_params, { signal }) => ({
  rows: [{ id: 'e1', time: '10:00', title: 'Book club', meta: 'In 1 h', tone: 'accent', now: true },
         { id: 'e2', time: '10:00', title: 'Product weekly', group: 'Tomorrow' }],
  footer: '1 of 3 done today',
  empty: 'Nothing on today',
}))
ctx.widgets?.invalidate('today') // data changed: ask the host to fetch again
```

- A row can have `title` (required), `time` (left column), `meta` (short note on the right), `tone` (`accent` / `warn` / `muted`), `done` (any value draws a checkbox; `true` strikes the row through), `now` (filled dot) and `group` (a small heading above the row when it changes). Up to 50 rows. Give the text in the language from `ctx.getLocale()`; the host fetches again when the language changes.
- The host asks when the card mounts, when you call `invalidate`, and when the window comes back to the front (at least 30 seconds after the last time). Only one request per card runs at a time, and a newer one aborts the older `signal`. If you take longer than 10 seconds or throw, the card says it couldn't load. It is never treated as an empty list.
- The host stops asking when the card is not on Home (or an open dashboard), so don't poll outside `provide`. For time-based text such as "In 1 h", call `invalidate` on a timer after you've been asked, and stop when you haven't been asked for a few minutes.
- Older hosts ignore `widgets` and have no `ctx.widgets`, so always use `?.`. API details are in the plugin development skill, section "Home widgets"; the Today and To-dos cards of the core Calendar plugin are the reference.

### Small, medium and large, and on dashboards (since 2026-12-19)

Cards can also go on dashboards, including a dashboard used as Home: edit the dashboard → Add widget, in the Content group. On a dashboard the card asks for one of three sizes: `sm` is small, `md` / `wide` is medium, and `lg` / `full` is large. A Home drawn by a plugin has no sizes: it asks for medium and draws the whole list.

The first argument of the `provide` callback is `{ size, surface }`. `size` is `'s'`, `'m'` or `'l'`; `surface` is `'home'` or `'dashboard'`. When the same card is in two places or at two sizes, the host calls once for each and keeps each result separately. Older hosts pass `{}`: treat that as medium.

```js
ctx.widgets?.provide('today', async ({ size = 'm', surface } = {}, { signal }) => {
  const events = await readToday(signal)
  // A Home drawn by a plugin (surface 'home', or none on older hosts) draws the whole list: shape rows by size only on dashboards
  if (surface !== 'dashboard') return { rows: events }
  if (size === 's') return { rows: events.slice(0, 1), footer: `${Math.max(0, events.length - 1)} more` }
  return { rows: events.slice(0, size === 'l' ? 12 : 4) }
})
```

A card's `manifest.json` can have two more fields:

```json
{ "id": "today", "title": "今天", "titleEn": "Today", "layout": "list", "sizes": ["s", "m", "l"], "defaultSize": "m" }
```

- `sizes`: the sizes this card supports. All three by default. A card with one size offers only that size in the dashboard's card menu.
- `defaultSize`: the size a newly placed card gets. If it's missing or not in `sizes`, the card gets `m`; if `m` isn't supported either, the first entry of `sizes`.
- **With `sizes`**, you shape the rows for each `size` yourself and the host draws them as given (group headings included; extra rows scroll inside the card). **Without it**, the host trims for you: small draws the first row (enlarged) plus "N more", medium draws the first 4 rows without group headings, large draws up to 12 rows with groups and the footer. The first row of a small card is always drawn enlarged.
- On dashboards the list card comes first: don't give a `ctx.registerWidget` widget the same id as a list card.
- The host only asks while the card is on Home or on an open dashboard; the "don't poll outside `provide`" rule above still applies.

## Intelligent UI cards

A plugin can open an existing list source as a native card in chat by adding an `intelligent` declaration to `registerListSource`. The host renders the list; `items` / `subscribe` / `open` remain the single data and navigation implementation (see the sample code below).

- The host assigns the card ID `plugin:<manifestId>:<sourceId>`; `viewId` resolves only inside the same plugin. Write `description` in English (it is for model discovery) and keep it under 400 characters; older hosts ignore `intelligent`.
- For a list that declares `search: true`, the card can carry an optional `query` (up to 200 characters). The model cannot pass arbitrary props, HTML, CSS, handlers or component names. The compact list shows the first six items; the rest are in the full view.
- The host draws the card frame, so there is nothing to style. The header shows your plugin's icon, `plugin name · list name` (manifest `nameEn` in the English interface; when one name already contains the other, only the longer one is shown), a "Live" dot, and a button that opens the full view; a title the model writes for the block is not shown. Each row shows the item's `title` and `hint`, and its leading icon uses the item's own `iconUrl`, falling back to `icon` and then a generic link icon, exactly as in the sidebar list — set both so rows stay recognisable.
- Agents discover the current catalog with `list_intelligent_cards`, then reference it with an `app-card` block in `intelligent_ui`. The request carries metadata only: showing a card does not send its records to the model and does not save generated plans; analysis and writes still go through authorized domain tools and skills, and the native plan approval flow is unchanged.
- Subscribe on mount and read again once the vault is available; notify on data changes and return an unsubscribe function. Cards resubscribe when the vault changes. Disabling the plugin removes the source from the catalog, unmounts existing cards and shows "Unavailable"; unknown or disabled cards are never replaced with generated content, and an exception in the plugin only affects that one card. A card is a live view of the current vault (including when an old conversation is reopened), not a historical snapshot or a cross-device copy of the data.

```js
ctx.registerListSource({
  id: 'library-list',
  title: t('viewLibrary'),
  search: true,
  intelligent: {
    description: 'Live saved bookmarks. Optional title/author search. Opens existing entries; does not save or analyze links.',
    viewId: 'folder',
  },
  items: ({ query } = {}) => cachedItems.filter(item => matches(item, query)),
  subscribe: listener => subscribeAndReload(listener),
  open: item => openExistingEntry(item.key),
})
```

### Cloud settings groups

First-party built-in bundles' `registerSettingsView` pages may set `parent` to a top-level page ID in the same plugin. The host lists only the parent in the sidebar, and tabs above the content switch between the parent page and its children. The parent is the default tab, and `tabTitle` supplies its tab label while `title` remains the sidebar page name. Both labels may be functions so they follow the language. `aliases` maps old page IDs, with real IDs taking priority; `keywords` supplies Chinese and English search aliases for settings search. Missing, cross-plugin or cyclic parents remain standalone entries rather than being hidden silently. The mount/unmount contract is unchanged, and switching tabs still calls the existing mount / dispose. Older hosts ignore these optional metadata fields and keep showing flat pages.

```js
registerSettingsView({ category: 'forsion', ... })
```

### Seams used by the Guide

Since 2026-10-17 the host offers a few more seams (added with the Guide Space in Forsion Extend):

- `ctx.app.openSpace?(id)` switches to a Space and resolves once its layout is built; an unknown id returns `false`. From 2.13.8 it behaves like clicking the Space in the Ribbon: in a Space window locked to another Space, it opens that Space in its own window and leaves this window where it is. If the window is locked and can't open a new one, it returns `false`. From 2026-12-19 it takes `{ target }`, delivered by `ctx.app.onOpenTarget?.(cb)` in the window that shows the Space; see the end of "Widgets you draw".
- `ctx.app.openLink?(url)` opens a `forsion://` link inside the app. It only navigates, never runs anything. `forsion://` links in plugin pages, inbox letters and note text are already handled inside the app without going through the system.
- `ctx.app.runCommand?(id)` runs an existing command-palette command. **First-party built-in bundles only**; for any other plugin it returns `false`.
- `ctx.app.spotlight?` (since 2026-10-19, **first-party built-in bundles only**) rings one spot the host has marked in the real interface (anchors: `ribbon-spaces`, `chat-composer`, `note-new`, `note-body`, `note-canvas`, `agent-new`) and shows a small card beside it with the step and what to do. It doesn't dim the screen or block clicks, and only one spot shows at a time; if the target sits in a collapsed sidebar, the host opens that sidebar first. The returned promise gives the result: `ok` (Got it / Esc), `mute` (Don't show again; the plugin should remember it and not ring it again), `gone` (the target disappeared), `missing` (unknown anchor, still not on screen after 2 seconds, or not a first-party bundle) or `replaced` (a newer spotlight took over); pass `null` to close it, which gives `closed`. Older hosts don't have the method, so call it with `?.` and fall back to the old behaviour.

```js
ctx.app.spotlight?({ anchor, title, body?, step? })
```

- `ctx.achievements.count?(event, { own? })` / `subscribe?(cb)` / `isClaimed?(id)` / `claim?(id)` read achievement counters (official events by default, read-only; other plugins' counters can't be read), call back when counters or claims change, and read or claim achievements in your own series.
- `ctx.inbox` (**first-party built-in bundles only**): `post({ title, body })` sends a local system message, `archive(id)` archives one, and `registerCard({ sender, mount })` draws your own card under your letters and sets the sender's display name.
- The list icon vocabulary gains `circle` (not done), `circle-check` (done) and `lock` (locked) for progress lists. `todo` is the block menu's to-do icon and already shows a tick, so don't use it for "not done".

### Seams used by the cloud drive

Since 2026-10-18 (added with the cloud drive in Forsion Extend's Penzor Cloud):

- `ctx.app.setSpaceProgress?(spaceId, progress)` draws a progress ring around your own Space's icon in the Ribbon. It only accepts a Space bundled with your plugin; for anyone else's or a built-in Space it returns `false`. `progress` is `0`–`1`; pass `null` to remove it. The host draws whole percents, so frequent updates don't re-render the Ribbon. An unread badge on that Space is shown first, and the host clears the ring for you when your plugin is disabled. A Space tucked into a Ribbon folder or the "⋯" overflow shows no ring.
- The list icon vocabulary gains `hard-drive` for drive and storage rows. Older hosts lack this icon: tell old from new by whether `ctx.app.setSpaceProgress` exists, and fall back to `archive` on old ones.

### Penzor Cloud's icon

Since 2026-10-23:

- The `icon` library for `space.json` gains `cloud`; the full list of 30 is in the forsion-plugin skill's `samples/forsion-sample-space/README.md`. Older hosts don't know it and fall back to the boxes icon.
- The list icon vocabulary gains `penzor`, Penzor Cloud's own icon (an auspicious cloud), for Penzor Cloud's views. Other plugins shouldn't use it to mean anything else. Older hosts fall back to the default icon.

### Seams used by Server Admin

Since 2026-10-19 (added when Server Admin started flagging the feedback center):

- `ctx.app.setSpaceDot?(spaceId, on)` puts an attention dot on the top-right of your own Space's icon in the Ribbon, in the same red as the inbox unread badge. Pass `true` to show it and `false` to remove it, or pass how many things are waiting for the user (0 removes it). The Ribbon draws only the dot, never the number; the number is used in an organization's Unit, where Personal's avatar panel shows it on that organization's row. Older hosts treat a count above 0 as `true`. If you can't read what is waiting, don't call it and the last value stays; pass 0 only when there is really nothing. It only accepts a Space bundled with your plugin; for anyone else's or a built-in Space it returns `false`. If the Space has both a dot and a progress ring, only the dot is drawn; an unread badge is shown first. The host clears the dot for you when your plugin is disabled. While the dot is shown, the icon's accessible name says it has new activity.
- Unread rows in a list still use `ListItem.unread` (the shared unread dot, drawn in the theme's indicator colour rather than red). To make it noticeable from other Spaces too, pair it with `setSpaceDot`.
- `ctx.app.sync?` (since 2026-10-20, **first-party built-in bundles only**; used by Penzor Cloud's Sync page) reads and changes this computer's three cloud sync items. `get()` returns a snapshot (whether the vault, agents & memory, and plugin data are each on, first-sync progress, and the pending merge question when the cloud already holds a copy from a second computer); `subscribe(fn)` notifies on change; `refresh()` re-reads; `set(kind, on)` turns one item on or off (`notes` / `agents` / `plugins`); `resolveNotes('merge' | 'cloud' | 'skip')` answers the merge question; `runNow()` syncs once right away. Since 2026-11-27 the snapshot also carries `sealed: { agents, plugins }`: a kind marked `true` is paused and not syncing for now (`agents.on` / `plugins.on` still report the stored choice); `set` on it answers `ok` but writes nothing, and the page should lock it and say "Not syncing for now". Older hosts omit the field, which means nothing is sealed. The host owns the switches and the sync engines; the plugin only draws the page. For ordinary plugins, on phones and on the web, the whole member is absent.

### Popup queue

Since 2026-10-19 (added when Extend's announcements, the host's terms update notice and What's new could pile up):

- `ctx.app.queuePopup?()`: a popup your plugin opens on its own (a startup announcement, a reminder and the like, not a panel the user just clicked open) should queue first. Only one popup shows in the app at a time: the terms update notice and What's new go first, plugin popups come after them, and popups at the same level show in arrival order. Nothing shows while the full-screen onboarding is open.
- It returns `{ ready, done }`. Show your popup after `await ready`, and call `done()` when it closes to make way for the next one. If you decide not to show it after all (the account changed, the data is stale), call `done()` too: that withdraws it, and `ready` never resolves.
- Until you call `done()` your popup holds the queue and nothing after it can show; the host clears it for you when your plugin is disabled. Older hosts don't have this method: show the popup straight away, as before.

```js
const turn = ctx.app.queuePopup?.()
if (turn) await turn.ready
showMyDialog({ onClose: () => turn?.done() })
```

### First-use tips (since 2026-11-02)

When someone reaches a feature of your plugin, the host shows a one-time tip on how to use it, and stops once they have used it. You declare tips in the manifest; the host decides when they show, so you don't track "seen" yourself.

```json
"guide": {
  "tips": [
    {
      "id": "drag-to-calendar",
      "at": "todo-row",
      "style": "ring",
      "platform": "desktop",
      "when": { "visible": ["calendar-grid"] },
      "done": ["todo.schedule"],
      "title": "拖到日历上排时间",
      "text": "按住这条待办拖进日历的时间格，就排成那半小时。",
      "en": { "title": "Drag onto the calendar to schedule", "text": "Drop it on a time slot to book half an hour." }
    }
  ]
}
```

- `at`: the `data-guide-anchor="<name>"` of an element in one of your own views. The host only looks inside your views, so names can't clash with other plugins. A tip can only show while that element is on screen.
- `style`: `line` puts one line on the anchor's top edge (good for inputs); `ring` rings the anchor with a small card beside it and needs a `title`.
- `when`, one of: `{ "open": "<view id>", "times": 1 }` how often that view has been opened; `{ "count": "<event>", "atLeast": 3 }` a counter reached a number; `{ "visible": ["<anchor>", …] }` these anchors are on screen together. No `when` = it only shows when you call `ctx.guide.show(id)`.
- `done`: once any of these counters is ≥ 1 the tip counts as learned and never shows again. Counters are `ctx.achievements.track('<event>')`: report it once when the user actually does the thing. Bare names are your own tracked events; an `app:` prefix reads an official host event (for example `app:note.wikilink`).
- `platform`: `desktop` / `mobile`; leave it out for both. Dragging, hovering and shortcuts have no phone equivalent, so mark those `desktop`.
- Text: Chinese `title` / `text` plus the `en` mirror. **In an English interface a tip without `en` doesn't show** rather than falling back to Chinese. Keep titles to about 16 Chinese characters and bodies to about 40.
- Ids use lowercase letters, digits and `-`; up to 12 tips. A malformed tip is dropped on its own and the rest still work.

The host sets the pace: one tip at a time across the whole app (shared with the user guide's spotlight); at most 3 a day; a tip waits 2 seconds after its anchor appears and 1.5 seconds after the user stops typing; at most one per view opening; it waits while a popup is queued or open, or while first-run onboarding is open. Got it / × / Esc marks a tip as seen; "Don't show again" turns off all of your plugin's tips; Settings → Notifications → Tips turns tips off or resets them. Seen and turned-off state is stored on this device only.

**When a new version adds a feature**, give it a tip with a **new id**. Tips are recorded per plugin id + tip id, so people who upgrade see the new one when they get there, while old tips they have seen stay hidden. Don't rename an existing tip's id; that makes everyone see it again.

At runtime:

```js
inputEl.dataset.guideAnchor = 'todo-input'   // mark an anchor
ctx.achievements.track('todo.tag')            // the user really did the thing
ctx.guide?.show('tags')                        // ask for a tip when its condition can't be written in the manifest (pace and records still apply)
ctx.guide?.state('tags')                       // 'waiting' | 'seen' | 'learned' | 'muted' | 'off'
```

**Examples in an empty state**: `ctx.ui.mountEmptyState` now takes `examples` (up to 3). Clicking one should usually put that sentence into your input so people watch it get recognised and send it themselves, rather than creating something for them:

```js
ctx.ui.mountEmptyState(el, {
  icon: 'list-todo', title: 'No to-dos yet', line: 'Just type one below.',
  examples: [{ label: 'Tomorrow 3pm send weekly report #work', note: 'Dates and tags work as you type', run: () => box.insertText('Tomorrow 3pm send weekly report #work') }],
})
```

To see tips again while developing, run "Reset tips" from the command palette or use Settings → Notifications → Tips → Reset, then call `ctx.guide.show(id)` to bring up a specific tip. If a tip never shows, check in the developer tools that the element carries `data-guide-anchor` and sits inside your own view, and that its condition actually holds.

How this differs from the requirement gate (manifest `onboarding.requires`): a gate means the plugin can't work until something is done; a tip means it works and here is a trick. Older hosts ignore `guide` and show nothing; always call `ctx.guide` with `?.`.

## Chat parts (2026-12-28+)

When your plugin shows a conversation, use the pieces the host's own chats are made of: the message list, conversation rows, the contact bar, the hero at the start, and the card behind an avatar. You pass data and callbacks; the host draws them and redraws on a language or theme change; for a new picture, `update` with its address. They work for people, groups, bots and comment threads.

```js
const T = (zh, en) => ({ zh, en })
const openCard = (person, anchor, from, mine) => ctx.ui.openProfileCard?.(anchor, {
  name: person.name, avatar: person.avatarUrl, subtitle: person.title, from, side: mine ? 'left' : 'right',
  rows: [{ id: 'city', label: T('城市', 'City'), value: person.city }],
  actions: [{ id: 'chat', icon: 'message-circle', label: T('私聊', 'Message'), run: () => openChat(person.id) }],
})

const list = ctx.ui.mountMessageList?.(listEl, {          // listEl: flex: 1; min-height: 0
  items: messages.map((m) => ({
    id: m.id, side: m.mine ? 'right' : 'left', at: m.at,
    author: { id: m.from.id, name: m.from.name, avatar: m.from.avatarUrl },
    text: m.text, foot: m.read ? T('已读', 'Read') : undefined,
    actions: [{ id: 'reply', icon: 'reply', label: T('回复', 'Reply') }],
  })),
  names: isGroup,
  onProfile: (m, anchor, from) => openCard(person(m.author.id), anchor, from, m.side === 'right'),
  onAction: (m, id) => { if (id === 'reply') reply(m.id) },
  onReady: () => { list.scroller.scrollTop = list.scroller.scrollHeight },
})
list?.patchItem(lastId, { foot: T('已读', 'Read') })      // redraws that message only

const bar = ctx.ui.mountContactBar?.(barEl, { name: 'Launch', icon: 'hash', status: { label: T('5 人', '5 people') },
  action: { icon: 'users', label: T('成员', 'Members'), run: toggleMembers } })
const rows = ctx.ui.mountConversationList?.(sideEl, { items: chats, selected: currentId, onOpen: open })
rows?.update({ selected: nextId })
return () => { for (const part of [list, bar, rows]) part?.dispose() }   // the view's cleanup
```

- Feature-detect each method on its own; older hosts, and hosts without the chat interface, lack them. A wrong shape throws `TypeError` at the call. Every handle has `update(patch)` and `dispose()`; once `dispose()` returns, your elements are out and the handle and any button you kept do nothing. The host disposes for you when the view, dialog, popover or float around the part closes, when something else is mounted on the same element, and when the plugin is disabled.
- **Avatar addresses**: only `blob:`, `data:image/` (png, jpeg, gif, webp, avif, bmp) and `https:` are drawn; anything else counts as no picture, so the icon or the first letter shows. An `https:` picture is fetched by the viewer's own computer, so the image host learns their network address; if that matters, download it first and pass a `blob:`.
- Text is a `PluginText` and is always drawn as text, never parsed as HTML. Icons are names from the icon vocabulary (`hash`, `users`, `at-sign`, `square-user`, `reply`, `ellipsis` and so on).
- **Message list.** Items are messages, `{ id, kind: 'note', text }` (a centred grey line) or `{ id, kind: 'block', content }` (a row of your own). The host works out the time lines (a gap of 5 minutes, the day on the first one) and the grouping (same `author.id`, nothing in between). `text` is plain text; `before`, `content` and `below` take your own elements, which the host only moves in and takes out; one element has one place. Actions are drawn only when you pass `onAction`: beside the bubble on hover, and always visible under the attachment and the small text on touch screens.
- **Several bubbles, one message.** When someone writes a few short paragraphs, pass `bubbles: [{ text }, { content: el }]` instead of `text` / `content`, one entry per bubble. `ctx.ui.splitChatText?.(raw)` gives the strings the host's own chats would split into: blank lines separate bubbles, and text with code, a table, a heading, a quote or a formula stays whole. The quote (`before`) goes into the first bubble; actions, small text, picture and time are drawn once.
- Rebuilding `items` from scratch is fine: the host compares by id and value and redraws what changed. Elements compare by identity, so keep passing the same one while nothing changed. Texts written as functions are read again on every update.
- `el` needs a definite height. The host never scrolls: use `handle.scroller`, which is there as soon as you mount. After `onReady`, `update()` and `patchItem()` return with the DOM up to date, so you can measure right away (not from inside a React effect: the draw then happens a moment later).
- **Profile card.** One at a time, the host's own cards included. It closes when its anchor leaves the page, and `onClose` runs once the card is off the page. Calling it again for the same anchor while it is open closes it, so `onProfile` can call it every time. An action closes the card unless `run` returns `false`. On a phone it is a bottom sheet.
- **Conversation rows** keep the order you give. The "more" button and right-click appear only when you pass `onContextMenu(id, at, anchor)`; hand `at` to `ctx.ui.contextMenu(at.x, at.y, entries)`.

## On-demand native main companions

`registerView` can declare `mainCompanions`. `amadeus-editor` / `chat-panel` are supported, keys start with the plugin id plus `-`, and there are at most three entries. `view.setCompanionsVisible?.(true)` on the view's mount context expands them on demand; `false` folds these native views into this view's tab group, keeping the document content, chat drafts and split sizes. Narrow windows and phones use native tabs. Other views are never closed or rewritten, and the Space is not rebuilt. Older hosts lack this method, so important reading layouts can still stay in the Space recipe.

```js
mainCompanions: [{ type: 'amadeus-editor', key: 'my-plugin-document', split: 'right' }]
```

Local hosts may also provide `ctx.app.writeFileScoped`: it validates the active vault inside the main process's file lock and rejects writes from an old task after a vault switch; with `create:true` it returns false for an existing file and never overwrites it. A normal write returns true. When the method is absent, the plugin must recheck the vault at every async boundary and must not claim main-process scope protection.

```js
ctx.app.writeFileScoped?.(path, text, expectedRoot, {create:true})
```

`ctx.app.migrateWorkFolder?` is a one-time local upgrade migration into the plugin's default `Plugins/<plugin ID>` folder. The plugin owns the schema and path rewrites; the host owns validation, exclusive copying, committing after comparing the index, and recovery from interruptions; the original folder stays as a backup. A request supplies an upgrade `id`, the captured `expectedRoot`, the legacy vault-root or `Plugins/<previous name>` `source`, the default `target`, and an optional `plan`: the exact index text `before`/`after`, source text edits (`path`, `before`, `after`) and the referenced nonempty `requiredFiles`. Without a plan it only queries / reconciles the per-vault journal. The plugin validates its own schema and refuses when both sides hold data; the host validates snapshots, rejects symlinks and path traversal, copies without overwriting, verifies hashes, then publishes the index under the shared text lock. A completed journal never re-imports deleted entries. A manually set work folder rejects automatic migration; unsupported hosts (web, mobile, cloud) omit this method, so the plugin must keep an explicit recovery entry.

Default folders use the stable English plugin ID and don't change with the display name or language. External manifest IDs must match `^[a-z0-9][a-z0-9-]{0,63}$`; use English words for new IDs and keep published IDs stable. Store installs use the immutable `market-<UUID>` as the effective ID, which may differ from the manifest ID or a historical install-folder alias; call `workFolder()` rather than building the identity folder yourself. Plugins without migration support keep reading their existing display-name folders. To migrate, first feature-detect both APIs, get the new default folder with `workFolder({ preferId: true })`, validate your own data, then wait for the migration to finish. A folder the user set manually always takes precedence.

Since 2026-11-26 the work folder holds only the notes the plugin saves for the user (plus the files those notes embed and exports the user asked to save there). The plugin's own indexes, caches, snapshots and drafts go in `ctx.storage`, and old data already in the vault is copied out with `ctx.storage.importFromVault`; see "Plugin data folder: `ctx.storage`" above. `migrateWorkFolder` only moves notes into the new work folder.

A status query without a plan can reconcile the migration journal of the previous display-name folder; write plans for an old target are still rejected, and manual preferences and vault / revocation checks still apply. Before migrating, bare media links are resolved against the original vault as they actually resolve there, keeping user-added attachments where they are (beside notes) instead of assuming an `assets/` location.

### Updating a database with a version check

Use `ctx.app.mutateDb(path, fn)` with a vault-relative path to update an existing `.db` file on desktop, in a phone's local vault, or in a cloud vault. After a version conflict, the host rereads the file before calling `fn` again. It retries up to three times, for at most four calls including the first. Use a pure function and return `null` to skip the write.

If the host detects a change of vault or online account during the operation, it stops and returns `{ ok: false, error }`. If the first read included a `tableId` and that ID changes or disappears on a later read, the host returns the same result without calling `fn` again. Older tables with no ID on the first read still use the file path for retries.

If the write throws, the host returns `{ ok: false, error }` without retrying. The write may already have succeeded. Reread the file before trying again to avoid duplicate entries. Never overwrite the file with `writeFile` after receiving `ok: false`.

Use `ctx.databases.mutate(path, fn)` to include unsaved edits from the UI. Declare `databases` in the plugin manifest's `capabilities`. The target must be a loaded, writable classic table. A return value of `true` only means the host queued the change for saving. The save may still be pending.

### Personal calendar (Desktop 2.13.6+)

Plugins that declare both `databases` and `calendar` receive `human://CALENDAR.db` when the local engine provides a personal calendar. Calendar members list it first and hide its old vault mirror. Pass this opaque reference unchanged to `ctx.databases`, `ctx.ui.mountRecord` and `ctx.app.mutateDb` (for schema / name changes); never hand it to filesystem read/write APIs. Membership and the date / done column mapping are managed by the host: `setMember` / `removeMember` return false, and hiding uses `setHidden`. Plugins with only the `databases` capability cannot access it; remote or mobile hosts without this source don't list it. Writes reuse the host's CAS and conflict replay.

When you subscribe to the calendar, `myCalendar` in the snapshot tells you how the personal calendar read went (hosts from 2026-11-10 on; older hosts leave the field out, so keep your existing check there): `ok` means it was read (a file that doesn't exist yet counts too; the first write creates it); `absent` means the host confirmed it has none (an older engine or server, or a device page showing someone else's device), so fall back to the behaviour you had without a personal calendar; `unknown` means this read failed (engine not running, network error, server error, damaged file), and `loading` means it is still being read. In the last two cases, don't create another table to stand in for it just because it isn't among the members: a failed read is not the same as no calendar. Ask the user to try again shortly and keep what they typed; the host pushes a new snapshot once the read succeeds. Treat values you don't recognise as `unknown`.

### Shared account

Desktop (with Forsion Extend loaded), Unit web account hosts and the mobile app all provide `ctx.account`, so the same plugin code runs on all three. Check that it exists before using `status()`, `login()`, `logout()`, `request(path, init)` and `subscribe(listener)`. `request` only reaches the account API and accepts no other origin; the host supplies credentials and preserves FormData/Blob file uploads. Switching accounts cancels old requests and makes reads from old response bodies fail; plugins must still cancel their own deferred tasks and clear the previous account's UI. The optional `saveDownload(blob, name)` returns `{ ok, cancelled?, error? }`: Android saves to the system Downloads, iOS asks the user where to save, and browsers save a download file. `cancelled: true` (with `ok: false`) means the user closed that sheet without saving; do not report it as an error. Never store, import or forward account tokens. `login()` resolving does not mean the user signed in: on desktop it also resolves when they close the dialog, and on mobile it resolves as soon as the dialog opens. It rejects when another sign-in, an account switch or a sign-out takes over. `subscribe` tells you when the account really changed; read `status()` then.

On desktop, `request` is sent by the main process, which brings a few limits: request bodies must be JSON strings (FormData and Blob throw; use a presigned URL for large files), responses are JSON only, custom headers do not travel, each call has a 120-second cap, and DELETE sends no body. `abort` rejects at once, but a request already sent runs to completion and its result is dropped. Desktop `status()` has no `userId`. Paths are always relative to `/api`.

### Account entitlements

When a plugin needs the user to hold an entitlement, write `"requires": { "entitlement": "<name>" }` in the manifest. The array form still works. The plugin activates as usual and draws its own onboarding page: `ctx.account.entitlements()` returns `{ granted }`, where `true` means they have it, `false` means the server said they do not, and `null` means unknown (offline, signed out, an older server). Do not treat `null` as no. With nothing declared it returns `true`. The real gate is on the server. `requires.plugins` is Unit's package dependency list; desktop and mobile prerequisites stay in `requiresPlugins`. A store tag `entitlement:<name>` shows as a badge on the card and does not block installing.

### Space ribbon position and phone layout

In `space.json`, `"ribbon": { "after": "<spaceId>" }` places the icon after that Space the first time it appears, and leaves any position the user already chose alone. `"mobile": { "listFirst": true }` opens the left list first on phones, and picking an item opens the main view. Use it only when the left panel really is such a list; by default the main view comes first and the left panel is a drawer. When the main view takes over the native header, use `ctx.ui.claimHeader?.({ title, back, onBack, toList: true })`: back slides the list in, following the finger on an edge swipe, and `onBack` runs once the list is showing. A cancelled swipe calls nothing. Without `toList` the system back gesture and the header arrow only call `onBack`, which suits an overlay.

### External PDF file views (2026-10-29, feature branch)

Set both `external: true` and `override: true` to handle external PDFs opened with the operating system's Open With action on desktop hosts that support this API. Default opener preferences still apply. Cold startup waits for initial plugin loading. Older hosts and plugins without `external` keep the built-in preview.

For an external PDF, `mount(el, file)` receives `file.io`: `readBytes(path)` reads this PDF or its adjacent `.<filename>.annot.json`; `writeBytes(path, bytes)` writes only that annotation sidecar or a `.broken-<timestamp>` recovery copy. The source PDF remains read-only. `saveCopy(name, bytes)` shows the native Save As dialog, returns the saved name or `null` on cancellation, and refuses to overwrite the source. The general `ctx.app` file APIs remain vault-scoped. Surface write failures when the source directory is read-only.

A file-type cleanup may return `Promise<void>`. Closing a tab waits for its final save before revoking `file.io`; disabling the plugin still revokes immediately. When multiple tabs share a document, discard the handle belonging to a closed tab. External files are not imported into a vault or sent through note storage.

### Word, Excel and PowerPoint files (2026-12-19+, desktop)

`.docx`, `.xlsx` and `.pptx` are not built-in types. Claim them directly, without `override`:

```js
ctx.registerFileType({ id: 'docx', extensions: ['.docx'], external: true, mount })
```

Once claimed, these files in the vault open in your view. Without a claiming plugin they still open in the system app, and the file tree's context menu always keeps "Open with the system app". Settings → Plugins → Installed → "Default openers" lists the three suffixes (Automatic / No plugin / a specific plugin). With "No plugin", files in the vault open in the system app and files outside it open in the built-in preview. Names in the tree and on tabs keep the suffix (`Report.docx`) whether or not a plugin is enabled.

Set `external: true` to also take these files from outside the vault (the operating system's Open With action, file references in chat, local files on the Agent desk). Outside the vault `file.io` is read-only: `readBytes(path)` reads only this file and rejects files over the host's size cap (128 MB); `writeBytes` always rejects and there is no `saveCopy`. The host never writes to the Office original or creates files next to it.

When your view cannot show a file (damaged, macro-enabled, encrypted), offer an "Open with the system app" button that calls `file.openWithSystem?.()` from `mount(el, file)`. It opens only this file and takes no path. In and outside the vault only `.pdf` / `.docx` / `.xlsx` / `.pptx` are accepted (the host checks the real target, so claiming another suffix does not make it openable), and a vault file must still resolve inside the vault. It resolves `true` only when the system accepted the request, `false` when it could not or the view has closed. Only a desktop local vault offers it; web, mobile, a desktop online vault and older hosts don't have it, so hide the button there:

```js
if (file.openWithSystem) button.onclick = () => file.openWithSystem().then((ok) => { if (!ok) showError() })
else button.hidden = true
```

The external gate applies to every suffix: outside the vault only `.pdf` and these three reach a plugin view. Any other suffix (including the macro formats `.docm` / `.xlsm` / `.pptm` and `.csv`) opens in the built-in preview even when the plugin declares `external`. Older hosts without this API always use the built-in preview for external Office files.

#### Writing back to the original: conditional commit (2026-12-19+, desktop local vault)

To write an original document in the vault (`.docx` / `.xlsx` / `.pptx`, or any file you write back in place) use `ctx.app.commitBytes`, not `writeBytes`. Read the bytes, their version (the content's sha256) and the document id with `readVersioned`, then commit with them. The host re-reads and compares inside the same per-path lock cloud sync downloads take, and writes nothing when they differ:

```js
if (!ctx.app.commitBytes || !ctx.app.readVersioned) return showReadOnly()   // web / mobile / older hosts: read-only
const r = await ctx.app.readVersioned(path)          // { ok, bytes, version, docId } | { ok:false, reason }
if (!r.ok) return showReadOnly(r.reason)             // missing / unreadable / no-vault / unsupported; unreadable is not empty
const out = await ctx.app.commitBytes(path, edited, { expected: r.version, docId: r.docId })   // { expected: null } for a new file
if (out.ok) remember(out.version)
else if (out.reason === 'verify-failed') reload()    // your bytes were written, then someone changed it right away; out.current is its version now
else if (out.reason === 'open-elsewhere') offerSaveAsCopy(out.lockFile)   // Word / Excel / PowerPoint / LibreOffice has it open
else rebaseOrAsk(out.current)                        // version-mismatch / not-same-document / vault-changed: nothing was written
```

- `ok: false` means nothing was written, except `verify-failed` (`written: true`). The host never writes the old bytes back (that would be a blind write over the other version); the replaced version is in the backups. Don't retry the same bytes after `version-mismatch`: re-read and re-apply, or ask the user. With `docId`, identical bytes in another vault, or a copy put in its place, return `not-same-document`.
- Before every overwrite the host keeps the bytes being replaced, outside the vault: up to 20 per document; past 1 GB for one document the oldest go, but at least 3 stay; nothing expires by age; bytes identical to the newest backup are not stored twice. It compares once more right before writing, keeps the original's permissions and reads back. `listVersions(path)` lists backups newest first (an entry's `path` is where the document was then, not where to restore). `readVersion(path, id)` returns the bytes and rejects a damaged backup instead of handing it out. To restore, read one and `commitBytes` it as usual; the current version is backed up in turn. If the backup cannot be stored, the write fails and the original is untouched.
- Once a document has an id (`readVersioned`, `commitBytes` or `documentId` touched it), `writeBytes` / `writeFile` can no longer overwrite it; only `commitBytes` can. Files nobody claimed behave as before.
- `documentId(path)` gives the document a stable id. It survives renames and moves in Forsion (including moving the whole folder) and renames in Finder when the content didn't change. A copy gets a new id. A different file later created at the same path does not inherit it, except within 3 seconds of the delete, which is how some programs save. Key proposals and review state by it, not by the path. The id is local to this device (not synced), and renames made while the app was closed are not recognised.
- These methods exist only on a desktop local vault. Web, mobile, Unit remote and older hosts don't have them; with an online vault open on desktop `readVersioned` returns `reason: 'unsupported'` and the others reject. Stay read-only there and don't fall back to `writeBytes` for originals. Calls reject once the plugin is disabled. Symbolic links are not written through.
- External changes: `watchFile(path, cb)` also reports these three types. That includes Word / Excel "temp file + rename over" saves, and a file appearing at or disappearing from the path: re-read, and `missing` means it's gone. It does not compare content. Your own commit comes back at least once, possibly before `commitBytes` resolves; compare `readVersioned`'s `version` with what you committed and skip the reload when equal.
- The host cannot stop a program that doesn't take its lock (Word, scripts, a second Forsion with the same vault open) from saving exactly between the compare and the write. The second compare before writing, `open-elsewhere` and the change notification are the mitigations.

## Coordinated View layout

LCL keeps split Views side by side. When space runs out, the workspace content scrolls while the Ribbon, top chrome and status stay fixed. Panels and splits share a geometry transition without whole-page fading or text scaling. Collapsing a sidebar retains its mounted content; explicitly closing the View, disabling its plugin or replacing the workspace layout disposes it.

Use `ctx.registerView({ layout: { minWidth: 360, minHeight: 200 }, ... })` to declare minimum dimensions in logical CSS pixels. Existing Views inherit defaults: main 320 × 180, left 220 × 180, right 240 × 180 and bottom 240 × 140. A tab group takes the largest minimum among its tabs, so switching tabs does not repeatedly squeeze neighbouring Views.

In `mount(el, view)`, `view.getLayout?.()` returns `{ width, height, visible, compact, phase }`. `view.onLayout?.(callback)` sends an immediate snapshot and subsequent size, visibility or phase changes, and returns an unsubscribe function. `phase` is `transition` or `settled`; `compact` means content width below 480px. Expensive PDF, canvas or terminal adapters can update cheap chrome during transitions and refit when `settled && visible`. Do not remount content or reset document zoom merely because the window narrows. The host removes outstanding subscriptions when the View is disposed. Older hosts lack these methods; use `ResizeObserver` as a fallback.

`view.setTitle?.(title)` (2026-12-28+) renames this view's own tab, for example after the conversation it shows. It takes a string, a function or `{ zh, en }` (the last two follow a language switch); `null` or empty text brings back the registered `title`. The name is not saved with the layout, so call it on every mount. The host resets it when the view closes. Cards floating inside the window keep the registered title.

Optional `preferredWidth` / `preferredHeight` seed allocation weights for new splits and the initial size of a sidebar that the user has not resized. Saved user ratios and sidebar sizes take precedence.


### Temporary panels for file views

Feature-detect `file.extendView` in `registerFileType.mount(el, file)`. It follows the same contract as `view.extendView`: `file.extendView?.open({ id: "ask", title: "Tangu", side: "right", mount(el) { /* ctx.tangu.mountChat(el) */ } })`. Main and detached file windows retain the document; file views in side panels get an overlay with Back. Reopening the same id retains content. Closing, navigating or disabling the file plugin closes the extension and revokes the old controller. On older hosts without this field, do not replace the document with a main-area chat as a contextual fallback.


## Agent settings and settings-page anchors

Use [`ctx.registerAgentSettings`](plugin-agent-settings.en.md) to expose effective values explicitly. UI and engine plugins share the contract; secrets expose configured status only.

Cloud settings pages can accept optional `mount(el, { anchor })` context. A `forsion/fx:<pluginId>:<pageId>#<anchor>` deep link supplies the section anchor. Scroll/focus the section after loading; ordinary mounts must not steal focus. Existing mount(el) implementations remain compatible.

### Note reading renderers

Use `ctx.registerNoteRenderer` to replace the read-only note surface while the host retains document and persistence ownership. See [Note reading renderers](./note-renderers.en.md) for the contract, failure fallback and lifecycle.

### Styling hooks for formula source in notes (since 2026-11-15)

While the caret is inside a formula (inline `$…$` or display `$$…$$`, single or multi-line), its source is shown and the host adds the
`math-source` class to the whole source, `$` included. It looks like Obsidian: monospace, italic, inline-code size. Each token also gets
a kind class: `math-source-dollar` (`$` / `$$`), `math-source-command` (commands such as `\frac` and escaped symbols such as `\{`),
`math-source-script` (`_ ^ &`), `math-source-letter`, `math-source-number` and `math-source-bracket` (`( ) [ ] { }`). Spaces,
operators and `%` comments keep the text color. Formulas the caret is not in, rendered output and the preview never carry these classes.

- **The classes sit on the same span**, not on a wrapper: write `.math-source.math-source-bracket`, not `.math-source .math-source-bracket`.
- **The host's token colors have zero specificity** (the selectors are wrapped in `:where()`), so a plain class selector on the class your
  plugin adds to a bracket, `$` or placeholder wins, whatever the stylesheet order. Host colors come from the `--math-src-*` variables
  and follow light/dark; give your own colors a light and a dark value too.
- Selected characters drop their token classes (the native selection color wins); `math-source` stays, so the font does not jump.
- `math-source-delimiter` is the older umbrella class (`$`, brackets, `_ ^`), kept for compatibility; the host no longer colors it.
- **A selection inside a formula** (both ends between the `$` signs, such as a placeholder selected with Tab) keeps the preview (the
  floating bubble above the line for inline formulas, with the caret mark at the selection end; below the source for display formulas)
  and gets no formatting toolbar, so selection actions listed under "⋯ → Plugins" on that toolbar do not appear there. A selection that
  crosses out of the formula, or takes the whole formula with its `$` signs, still gets the toolbar and no preview.

### Official cloud inbox channel

The locked first-party `forsion-extend` package can provide the account inbox through `ctx.app.provideInboxChannel?.(channel)`.
The channel implements `list(filter)`, `unreadCount()`, `patch(id, { read, archived })`, `readAll()`, `remove(id)` and `claim(id, client)`.
Optional `importLegacy(messages)` adopts owned desktop read/archive flags only when no cloud state exists.
Cloud message IDs start with `cloud:` and lists use the existing `InboxMessage` fields. Unread results may include
`revision` and `latestCreatedAt`, allowing reward and archive changes to refresh even when the unread count is unchanged.
Credentials remain in Extend's account adapter. The host merges this channel with native Agent/system letters and
filters duplicate legacy official broadcasts. Pass `null` to revoke the provider. The host also revokes it on disable/reload;
provide a fresh channel when the account changes. Older hosts omit this optional API.

The legacy desktop mailbox has no per-message cloud owner. Adoption binds that device cache once to the currently verified upgrade account; later account switches cannot import it again. Unowned legacy mobile caches are not imported.


### Split selection tools and shape corners (2026-11-12)

Desktop `registerSelectionAction` contributions with `output: 'none'` can set `secondaryTitle: PluginText`. Both buttons share a slot and remain available in ⋯. In `run(cx)`, `cx.trigger.secondary` identifies the arrow. Anchor a popover with `ctx.ui.popover(trigger.anchor, opts)` and close it when `trigger.signal` aborts. Call `trigger.confirm(shortLabel, tooltip)` on completion to show a check and a short label while the button and the current selection remain visible. Older hosts omit `trigger` and run the primary action. Use `ctx.app.openPluginSettings?.()` to open your settings by installation ID.

A `mountSelectionBar` tool may declare `menu: { title, open(sel, anchor) }`. The primary button still calls `run(sel)`. Its separate arrow calls `menu.open` with the actual button element, ready for `ctx.ui.popover(anchor, ...)`; never find anchors by inspecting host DOM. ArrowRight on the primary also opens its menu; Enter/Space operate either button. A child menu consumes Escape before the bar closes. Supply `title` in the current locale. Older hosts ignore menu, so retain a usable primary action or a fallback menu entry. Capture selection data when opening a menu that consumes it, and dispose menus when the view unloads or the plugin stops; never apply a stale selection.

```js
{ id: 'underline', title: t('underline'), icon: 'underline',
  run: (sel) => underline(sel),
  menu: { title: t('colors'), open: (sel, anchor) => openColors(sel, anchor) } }
```

`mountBoard` and `handle.update` accept optional `roundness: 'sharp' | 'round'`, forwarded to the engine's next-shape `currentItemRoundness`. Omission preserves the existing default. It never rewrites elements already in the scene. To edit an existing rectangle, preserve its complete element data and explicitly update the scene; do not normalize old scenes to a new corner style.

## Publish a read-only database source

Call the optional `ctx.registerDatabaseSource` during setup. Users can choose the source under Sources in a combined view. Each subscription publishes a full initial snapshot and subsequent replacements and returns a cleanup function. Multiple views can subscribe concurrently. Disabling the plugin removes the source and preserves references to it.

```js
ctx.registerDatabaseSource?.({
  id: 'reading',
  title: 'Reading plan',
  subscribe(publish) {
    publish([{ id: 'paper-1', title: 'Read paper', date: '2026-12-14', done: false }])
    return () => {}
  }
})
```

Use a stable source ID unique within the plugin with lowercase letters, digits and hyphens. Each record needs a stable unique string `id` and string `title`. Optional fields are a local `date` (YYYY-MM-DD or YYYY-MM-DDTHH:mm) and boolean `done`. Publish an empty array for an empty result and `null` when unavailable. Publish only content visible in the current workspace. Combined views store references and layouts without copying snapshots. Registration grants no access to other sources.
