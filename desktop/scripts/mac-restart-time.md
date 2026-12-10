# Measure a macOS update

Run on Apple Silicon with two Developer ID signed Forsion versions. Use a disposable macOS user or signed test builds with a separate bundle identifier, updater cache, user data, engine home and workspace. Both versions must use the same test identifier and signing team. Give the launcher write access to its test installation. ShipIt launches the installed target through Launch Services and does not inherit the original command line.

## Set up the signed fixture

In the **test builds only**, run the following before loading the regular Electron main entry. Set the same literal port and absolute trace path in both builds at build time. Create the trace directory first. Signing and packaging follow the usual build steps. Keep the product entry, renderer, engine and native updater intact.

```js
import { app, autoUpdater } from 'electron'
import { appendFileSync } from 'node:fs'

app.commandLine.appendSwitch('remote-debugging-port', '39419')
process.env.TANGU_ENGINE_OVERLAY = 'off'
function mark(event, data) {
  appendFileSync('/absolute/fixture/events.jsonl',
    JSON.stringify({ event, data, pid: process.pid, time: Date.now() }) + '\n')
}
mark('start', { processStarted: process.getCreationTime() })
autoUpdater.on('update-downloaded', () => mark('native-ready'))
app.on('browser-window-created', (_event, win) => {
  function recordWindow() {
    if (!win.isDestroyed()) mark('window', {
      url: win.webContents.getURL(),
      shown: win.isVisible() && !win.isMinimized() && win.isEnabled(),
    })
  }
  for (const event of ['show', 'hide', 'minimize', 'restore', 'ready-to-show']) {
    win.on(event, recordWindow)
  }
  win.webContents.on('did-finish-load', recordWindow)
})
```

Set up a local website feed by replacing the test build's `WEBSITE_API` with its loopback API URL. Configure `updater.source` as `website`. Serve `GET /website/config` with the target version in both `platforms.macos` and `platforms["macos-update"]`. The latter has the signed ZIP filename, byte size and base64 SHA-512. Serve that exact ZIP from `GET /website/download/macos-update`. The normal downloader verifies it and supplies Squirrel's loopback feed. This allows alternating between two signed payloads with the same version.

## Run a pair

1. Save a seed profile with onboarding complete, a managed local engine and the desired workspace. For restoration checks, choose **Last used Space** in Settings. Quit the app and copy this seed and the signed old bundle back to the same paths before each trial.
2. Launch the old executable and have its parent reap it on exit. Download the chosen update through the app. Dismiss the update sheet and leave the main window's **Restart to update** button accessible.
3. From `desktop/`, run `npm run --silent check:mac-restart-time -- 39419 2.14.6 /absolute/fixture/events.jsonl 2.14.14`. The probe clicks the button and waits for ShipIt. The fixture launcher must never launch the target on its own.
4. After measurement, verify the restored workspace and run a command through the application's PTY. Quit the disposable app. Alternate baseline and candidate at least five times each, keeping the signed old version, machine and workspace fixed.

Times are Unix milliseconds. `launch` is the OS creation time reported by the new main process. `mainEntry` is the first fixture code in that process. `uiReady` requires a shown, enabled native main window with a hit-testable workspace or release-note control in its document. `engineReady` is the first observed successful health response from the target's managed engine. The probe checks its parent PID and listening socket. `clickToReadyMs` ends at the later observation. `windowUnavailableMs` starts at the last successful hit test on the old main window, sampled approximately every 50 ms. It includes the sampling interval and ends when the new UI accepts input.
