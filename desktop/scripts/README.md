# Validation scripts

`scripts/*.check.cjs`, `*.e2e.cjs`, `*.electron.cjs` and similar files drive the real app (Electron) or the web harness and print `PASS` / `FAIL` lines. Most have an `npm run check:*` / `e2e:*` alias in `package.json`.

## Write a new check as its own file

Several large scripts (`unified-canvas.check.cjs`, `addon-smoke.electron.cjs`, `unified-page.check.cjs`, …) run as one sequence: each step continues from the screen the previous step left. A step appended at the end can only be checked by replaying every earlier step, so these files may not grow. `scripts/lib/script-size.test.cjs` runs on every PR. It holds them to the line caps in `scripts/lib/script-size-caps.json` and keeps every other validation script under 1000 lines. The scan covers `scripts/` recursively, except `lib/`. When a listed file gets shorter, run `node scripts/lib/script-size.cjs --update` to lower its cap. Never raise a cap or add an entry by hand. The test cannot tell a hand-edited cap from a generated one, so review catches that.

Write a new check as its own file instead, and register each item as a named case with `scripts/lib/check-cases.cjs`. Copy `scripts/example-cases.check.cjs`:

```js
const electron = require('./lib/launch-electron.cjs')
const { runCases } = require('./lib/check-cases.cjs')

runCases({
  setup: async () => electron.launchOrAttach({ args: [...], env: { ...process.env, TANGU_HOME: tmp } }), // once per run
  fresh: async (s) => { if (!s.attached) await s.win.reload(); /* wait until ready */ return { win: s.win } }, // before every case
  cases: {
    'ribbon-spaces': async ({ win }, t) => { t.check('Ribbon shows a space', (await win.locator('.rb-slot[data-id^="space:"]').count()) > 0) },
  },
  teardown: (s) => s?.close(),
})
```

- `fresh` is required. Each case starts from it, never from what an earlier case left behind, which is what lets you run a case alone. A reload resets the page but not `localStorage` or main-process state. If a case changes those, restore them in `fresh` or launch a new instance for that case.
- `t.check(label, ok, detail)` records a result. A case that throws anything is a `FAIL`, and the remaining cases still run. Passing an unawaited Promise to `t.check`, or recording a result after the case has returned, also counts as a `FAIL`.
- Each case's `PASS` / `FAIL` line ends with `[timing] <seconds>`. The summary line gives the run time and the time since the process started.

### Web harness checks

Some checks, such as `unified-page.check.cjs` and `unified-canvas.check.cjs`, run in Chromium against the web harness page (`harness.html`) instead of Electron. Use the same helper:

```js
const { chromium } = require('playwright-core')
const { findChromium } = require('./lib/find-chromium.cjs')
const URL = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'

runCases({
  setup: () => chromium.launch({ executablePath: findChromium(), headless: true }),
  fresh: async (browser) => { const page = await browser.newPage({ locale: 'zh-CN' }); await page.goto(`${URL}?upage`); return page },
  cleanup: (page) => page.close(),
  cases: { 'my-case': async (page, t) => { /* … */ } },
  teardown: (browser) => browser?.close(),
})
```

Run it through the harness wrapper, which starts vite when needed and passes unknown arguments through: `node scripts/e2e-editor.cjs --check=<name> --only <case>`. A new page per case gives a clean state, so `--attach` does not apply here. Attach only works for Electron checks.

## Run one case

```bash
npm run build                                                   # launch mode runs the built out/ code
node scripts/example-cases.check.cjs --list                     # case names; does not start the app
node scripts/example-cases.check.cjs --only ribbon-spaces       # one case (comma-separate several)
node scripts/example-cases.check.cjs                            # all cases
```

A misspelled or empty `--only` name exits with code 2 and lists the valid names, with or without `--list`. The commands above do not take any lock themselves. If your workspace has a dev lock for GUI runs, wrap them in it.

## Attach to a running app instead of starting one

`launchOrAttach` (in `scripts/lib/launch-electron.cjs`) connects over CDP when you pass `--attach[=port]` (default 9333) or set `FORSION_ATTACH_CDP=<port>`. `plan-live.e2e.cjs` attached the same way before this helper existed. If no Electron answers on that port, it starts a fresh isolated instance as usual. An invalid port value is an error. If it connects but finds no Forsion main window, that is also an error. Start the instance you want to reuse with a debugging port:

```bash
npm run dev -- -- --remote-debugging-port=9333                  # or the built app: electron . --remote-debugging-port=9333
node scripts/example-cases.check.cjs --attach --only ribbon-spaces
```

- In attach mode, `close()` only disconnects and the app stays open. The next run attaches again, with no restart.
- The attached process runs its own code. A dev instance started from another checkout is not your worktree's code. The script prints the attached window URL, so check it.
- An attached instance uses its own real data, not a temporary `TANGU_HOME`. Cases that may run attached must only read or change UI state that is not saved. Anything that writes needs launch mode. Do not reload an attached window either: a reload saves the user's unsaved edits. The example's `fresh` skips the reload when attached.
- The connection uses Playwright's `noDefaults`, so it leaves the instance's download handling and focus and media emulation unchanged.
- `launch()` is unchanged, and existing scripts keep starting their own instance. Only scripts that call `launchOrAttach` can attach.
