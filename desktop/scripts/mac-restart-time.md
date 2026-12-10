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

## Results for #1135

On 10 December 2026 an Apple M5 running macOS 27.0.1 (26A434) updated Forsion Desktop 2.14.5 to 2.14.6 with bundled engine 2.14.14. The fixtures used the release binaries with an isolated identifier, Developer ID signature and a loopback website feed. The modified test bundles were signed locally without a fresh notarization ticket. Absolute Launch Services and signature-check times can differ on a production installation.

The baseline served the verified ZIP through electron-updater's loopback HTTP server. The candidate handed the verified ZIP to Squirrel through a local file URL after confirmation and left out 1,180 engine source maps. The timed old candidate used the equivalent feed change in the 2.14.5 release shell. An additional signed update exercised the compiled candidate updater. Both variants kept the original ASAR unpack flags and signed native helpers. The target ZIPs were 500,833,055 and 499,043,623 bytes respectively. The experimental code is in commit `487ef3f32`.

| Seconds | Baseline median | Candidate median |
| --- | ---: | ---: |
| Click to usable main window and healthy engine | 27.00 | 26.84 |
| Range across five trials | 22.62–31.05 | 23.24–33.47 |
| Window unavailable | 18.98 | 19.07 |
| Click to native staging complete | 8.06 | 8.05 |
| Native staging complete to old desktop exit | 0.23 | 0.23 |
| Old desktop exit to new process creation | 14.91 | 15.30 |
| New process creation to actionable main window | 3.07 | 3.53 |
| New process creation to healthy local engine | 2.57 | 3.19 |

The target of 6.75 seconds was missed by 20.09 seconds. The median improvement of 0.16 seconds (0.6%) was smaller than the trial-to-trial variation. Two of five pairs finished faster. Window unavailability increased by 0.09 seconds. The production updater and packaging therefore retain their original behavior.

ShipIt's own baseline log puts 6.61 seconds between beginning installation and the first bundle move, and 5.96 seconds between requesting the new launch helper and that helper processing the request. The corresponding candidate medians were 8.09 and 5.45 seconds. These intervals include filesystem, OS and scheduling time. The logs do not isolate the cost of signature validation. Phase medians are independent, and the UI and engine start concurrently.

Each of the ten completed runs restored the selected calendar workspace and executed an arithmetic command through a real PTY. An additional candidate update preserved both the final keystrokes in an open Markdown file and a saved engine session. Cancellation left the original engine and download in place. Corrupt ZIP, mismatched signature, an unwritable install and a read-only mounted DMG all retained a usable old app and exposed the manual installer action. One debugger connection timed out before clicking and was retried with the same variant. An earlier maps-only pilot also showed no improvement (20.99 to 21.34 seconds). Its differently repacked archives were excluded from the table.

[All ten runs with process IDs, event timestamps and window unavailability](benchmarks/mac-restart-1135.json)
