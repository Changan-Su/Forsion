# Using the plugin sandbox: plugin_sandbox_inspect in detail

For add-ons extending `forsion` use [builtin-ui.md](builtin-ui.md) instead. The isolated sandbox cannot load them.

See the [plugin sandbox contract in Forsion Genesis](https://github.com/Changan-Su/Forsion/blob/main/tangu-agent/docs/plugin-sandbox.md) for the full engine API.

## Start, exercise and hand over

When `plugin_sandbox` is in your tool catalog (the desktop app, a work session on this computer), verify every desktop plugin you write there **before** you tell the user it works, and never install it into their Forsion yourself:

1. `plugin_sandbox` `{"action":"start","path":"<plugin folder with manifest.json>"}` (relative paths resolve against the working folder). You get the load status (registered views, the Space folders it ships and which were shown or hidden and why, setup error, mount errors, the plugin's own console) and a screenshot of the sandbox window, already on the plugin's first Space (or its first view when it ships no Space).
2. Fix what you see in the files. Saving reloads the sandbox by itself; look again with `plugin_sandbox_inspect` (`status`, `screenshot` with an optional `view` id, `logs`).
3. Use it like a person would, with `plugin_sandbox_inspect` (2026-11-03+; never computer use on the sandbox window): `read` gives an outline of the screen with `[e12]` references; `click` / `type` / `press` take a `target` (a reference, `css:<selector>`, or a control's visible text); `scroll` (`amount` pixels, negative = up) and `space` (switch to one of the plugin's Spaces). Each returns a screenshot. Before clicking something that opens a file picker (`<input type="file">` included), call `files` with `paths` inside the plugin folder (put test fixtures there); a native picker cannot be seen or clicked. Commands still work too: `{"action":"command","command":"<command id>","args":{...},"screenshot":true}` runs one the plugin registered with `ctx.registerCommand`.
4. Tell the user it is running in the sandbox. They can open the window from the sandbox card in the chat or the sandbox card in the right-hand summary panel, try it, report a problem back to this chat, and install it with **Install in my Forsion**, which asks them first (for installed-plugin add-ons see step 6 of “Extending a plugin the user installed” in [SKILL.md](../SKILL.md)). Since 2026-11-28 the status also says whether their own Forsion already has this exact copy, an older one (then the button reads **Update**), or the same plugin installed separately (usually from the store, to be uninstalled first); when it already has this copy, don't ask them to install it again.

Since 2026-11-15 (desktops declaring `plugin.sandbox-v2`): `read` marks toggles `(pressed)` / `(not pressed)` and fields that won't take typing `(read-only)`, so check a toggle's state before clicking it; a `command` still running after ~1.5 s returns `pending: true` (don't run it again: read the window and continue there); `settings` opens this plugin's settings page in its own window.

What the sandbox is: a separate Forsion with its own empty vault and data, signed out, **without the Tangu engine**, where only this plugin is loaded, plus the built-in plugins it lists in `requiresPlugins` (others, such as Forsion Extend or Calendar, are not there; declare what you depend on). An add-on gets its base too. The Ribbon shows only this plugin's Spaces. So a bundle's engine half (`plugins/`, `agents/`, `skills/`), anything that needs a signed-in account or cloud sync, and plugins that declare `fileExtensions` (blocked for dev copies) cannot be verified there; say so and test those after the user installs. Only one sandbox runs at a time; `reset` wipes its data and starts fresh; `stop` closes it.

No `plugin_sandbox` (mobile, web, cloud sessions, older desktop builds)? Fall back to `tools/check-plugin.mjs` and ask the user to try it. Coding Studio's Sandbox panel also has a **My Forsion** tier: that one loads the dev copy into the user's real app and real notes and is not isolated.

## Reading the screen

- `read` (optionally `target` to narrow it) gives an outline: one line per visible control with a reference (`[e12] button "Add book" (disabled)`); headings and text blocks are listed without one. References are renumbered on every `read`; after the page changes an old reference is refused with "read again".
- **States follow the name in brackets** (2026-11-15+): `disabled`, `checked`, `selected`, `pressed` / `not pressed` (toggle buttons, `aria-pressed`), `read-only` (a field or editor that will not take typing), `expanded` / `collapsed`, `focused`, `value "…"`.
- A toggle's name says what it controls; its state is `pressed`. The note's reading toggle has a fixed name ("Reading mode" / 「阅读模式」) and is `pressed` while the note is in reading mode. **Check the state before clicking a toggle**: clicking it blindly flips it the wrong way half the time.
- A note in reading mode is `read-only`: typing into it does nothing, and `ctx.app.insertMarkdownAt` returns `{ ok: false, reason: 'read-only' }` there. Switch the toggle off first when the test needs to edit.

## Acting

- `target`: a reference from `read`; `css:<selector>`; or the control's visible text (exact name first, then contains, then any element's text, the smallest match).
- `click` / `type` / `press` are real input events. `type` replaces the field's text unless `append: true`; `press` takes keys such as `Enter`, `Escape`, `ArrowDown`, `Mod+K` (space-separated to press several). Each returns a screenshot after the page settles, plus the plugin's console lines and toasts from meanwhile.
- **Notifications in the way** (2026-11-15+): if a host notification card (including one from `ctx.notify`) covers the target, the host closes the notifications first, waits for them to leave, then acts, and says so ("a notification was covering it"; the notification text comes back as data). If new ones keep appearing for a second, the action is refused rather than landing on a notification's own button (its "Undo", say).
- Before clicking something that opens a file picker, call `files` with `paths` inside the plugin folder; a native picker cannot be seen or clicked.

## Commands that wait (2026-11-15+)

`{"action":"command","command":"<id>","args":{...}}` runs a command the plugin registered. If it is still running after about 1.5 s (typically waiting on a dialog or picker it opened), the result says it **started and is still running** (`pending: true`). Do **not** run it again to "retry": `read` the window (or look at the screenshot) and continue the flow there, e.g. pick the option in the dialog. An error thrown later lands in the plugin's console (`logs`).

When the sandbox can't answer, the result says which: the window is not open, it is still starting, the page did not answer in time (busy or stuck), or the call itself failed (the page may have just reloaded: try again).

## The plugin's settings page (2026-11-15+)

Plugin settings are not in the sandbox's main window: `registerSettingsPage` pages, `registerSetting` rows and `registerSettingsView` panels are drawn in Settings → Plugin settings → this plugin (2026-11-18+; before that Settings → Plugins → this plugin), which is a **separate settings window**. A plugin with no settings opens on its detail page there instead.

- `{"action":"settings"}` opens it there and returns that window's outline and a screenshot; `{"action":"settings","close":true}` closes it.
- `read` / `click` / `type` / `press` / `scroll` / `screenshot` take `window: "main" | "settings"` (default `"main"`). `space` is main-window only.
- References are per window: `e12` in the main window, `s12` in the settings window. A `target` of `sN` without `window` goes to the settings window by itself; a reference from the other window is refused (never "the same number over there").
- `window: "settings"` while the settings window is closed → refused: call `settings` first.

## Older desktops

All of the 2026-11-15 additions need a desktop that declares the client capability `plugin.sandbox-v2`. On older desktops the engine sends none of the new arguments, `command` waits for the command to finish (up to about 10 s) instead of returning `pending`, and `settings` is refused with "this Forsion desktop is older than the tool": ask the user to update Forsion or to check the plugin's settings in the sandbox window by hand.
