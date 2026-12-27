# Clipboard and files on the user's computer: `ctx.clipboard`, `ctx.files` (2026-12-24+)

macOS and Windows desktop only. On web, mobile, the device page and older hosts both objects are absent: use optional
chaining and leave out the button. In a plugin sandbox `ctx.clipboard.watch` answers `unsupported`.

## `ctx.clipboard` (manifest `"capabilities": ["clipboard"]`)

```js
startButton.onclick = () => begin({ ask: true })   // the consent dialog belongs to a click
void begin()                                       // at startup: resumes if the user agreed before, shows nothing otherwise

async function begin(opts) {
  const w = await ctx.clipboard?.watch(onCopy, { ...opts, excludeApps })
  if (w?.ok) stop = w.stop
  else show(w?.reason)      // 'unsupported' | 'undeclared' | 'needs-permission' | 'denied'
}
```

Events: `{ type: 'text', text, title?, app, at }`, `{ type: 'image', png, width, height, app, at }`,
`{ type: 'files', paths, app, at }`, `{ type: 'skipped', reason: 'concealed' | 'too-large' | 'excluded', at }`.
`app` is `{ id, name }` or null.

- Copies marked private, temporary or generated (password managers) are not read by Forsion, so no plugin sees them.
- `excludeApps` holds app ids. `setExcludedApps(list)` changes a running watch; `false` means nothing changed. If your
  saved list can't be read, don't start recording: an unreadable list is not an empty one.
- The source app is inferred: Forsion looks at the app in front about every 0.4 s and takes those seen around the copy as
  possible sources (`app` = the earliest). One of them on the list, or one it can't tell while the list isn't empty →
  `skipped` / `excluded`. An app visited and left between two looks is not seen; don't promise users the list is airtight.
- A copy from another device (phone, tablet) arrives on macOS with `app` null and is not subject to the list. On Windows it
  counts as made in the app in front.
- One list for all windows; the latest given counts. `watch` without `excludeApps` keeps the current one. It is gone when
  the last window stops, so pass it with every `watch`. Changed while `watch` still waits, it counts once that succeeds.
- Copies made while Forsion's voice input is writing into another app (a second or two) are not reported.
- Each Forsion window runs its own plugin instance, and a copy goes to one of them (the main window when open). Call
  `watch` in every window; guard shared data with `navigator.locks` and re-read it before writing.
- Plain text only, images up to 20 MB as PNG. Nothing already on the clipboard is reported, nor what you `write`.
- Store what you keep in `ctx.storage` (never the vault, never synced), encrypted with a key from `ctx.secrets`. If the
  key or the history can't be read, stop recording; never write a fresh empty history over it.
- Don't turn clipboard contents into Agent tools or prompts on your own. Send one item, when the user asks for it.

`write(item)`: `{ text }`, `{ image: Uint8Array }` (PNG) or `{ files: [absolute paths] }` → boolean.

`pasteToLastApp?.(item)` (add capability `pasteToApp`): copies, brings back the app the user was in before this Forsion
window, pastes. `{ ok: true, app? }` or `{ ok: false, reason, copied }`. With `copied: true` tell the user it is on the
clipboard. `target-changed` = the window order leads to another app than the one last seen in front (minimized,
closed), or the front changed meanwhile. That comparison needs a plugin that is watching; without one only the window order
is used. An app the system brought forward after a minimize counts as the last one. `no-permission` = macOS Accessibility is off; `requestPastePermission()` opens the setting. `no-field` = the
window behind is Forsion's own and has nothing to type into.

## `ctx.files` (no capability needed)

- `pathOf(file)`: absolute path of a dropped file or folder, null for a picture dragged from a web page. Call it
  synchronously in the `drop` handler.
- `startDrag({ paths })` or `startDrag({ data: [{ name, bytes }] })`: call it in `dragstart` after `preventDefault()`. `released: true` in the reply = the user let go before it could begin; stay quiet.
  Real files leave, as from Finder / Explorer; the originals stay. Returns `{ started, missing }`. The system doesn't say
  whether the drop happened, so don't claim it did.
- `stat(paths)` (max 200): `state` is `ok` (with `kind`, `size`, `mtime`), `missing` or `unknown`. `unknown` = couldn't
  look; don't remove anything because of it.
- `thumbnail(path, size?)` → data URL or null. `reveal(path)` shows it in Finder / Explorer.

## Files to another plugin: `ctx.handoff` (desktop after 2.15.15; feature-detect it, no capability needed)

The user presses a button the host draws; the host copies the files into a new folder of the open library; the receiver writes the document that uses them. Nothing else can start it: no method, no scripted click, no agent.

Sender, in a view: `ctx.handoff?.mountButton(el, offer)` → `{ update(offer), dispose() }`. `offer`:

- `to: { id, name, minVersion?, market? }` (like `requiresPlugins`) and `receiver`: the other plugin and which of its receivers. Its README says what it takes.
- `files` (up to 200): `{ video, clip, title? }` = a finished clip from `ctx.media` in the chat `sessionId` (a chat of your own mode), or `{ path, title? }` = a file of the open library. Anything else is refused before a byte is written. Empty = the button is disabled.
- `label` (a verb), `icon?`, `look?: 'main' | 'plain'`, `note?` (what goes along and what is skipped; the user reads it before pressing), `title?` (name of the result; default: the title of that chat), `data?` (JSON up to 64 KB, defined by the receiver).
- Drawn in two parts you can place in a grid: `[data-part="send"]`, `[data-part="said"]` (what could not be copied and why). Not installed / off / too old / no such receiver: the host changes the note and the button goes to the store or that plugin's settings page. Do not add the other plugin to `requiresPlugins`: yours would stop running without it.

Receiver, in `setup`: `ctx.handoff?.receive({ id: 'video-project', open(delivery) })`. In `open`, in this order:

1. `const { path, name } = await delivery.newFolder(parent, name)`: always a new folder; characters a file system refuses are dropped and a taken name gets a number, so use the returned one. `parent` cannot be the library root. Once per delivery.
2. `await delivery.save(i, 'media/' + file)` for every `delivery.files[i]` (`{ title, name }`; `name` is safe as a file name but may repeat; no source path). The host copies on disk; do not read the bytes yourself.
3. `const doc = await delivery.finish(name + '.ext', text)`: the document, last, not empty. Refused unless every file is there and unchanged. The handoff is over here; opening a view afterwards cannot undo it.
4. Open it.

Throwing, returning before `finish`, or taking no step for 60 seconds makes the host remove what the delivery wrote and tell the user, so do not clean up yourself. Online libraries are not supported (the button says so).
