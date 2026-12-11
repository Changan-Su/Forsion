# Windows installation cost

`npm run check:installer-speed` runs the production NSIS extraction macro in
isolated, unregistered fixtures on Windows. It compares the original copy path
with directory promotion and verifies every payload byte. Nonempty destinations,
machine scope and custom destinations must retain the copy fallback. An optional
payload directory is read only: `npm run check:installer-speed -- <directory>`.
Add `--benchmark-only` to compare just copy versus promotion with a large payload;
`--build-only` runs the generated installer/new install/upgrade/uninstall chain.
Results and compiled fixtures remain in the printed temporary evidence directory.

Only an empty destination directly under the current user's LocalAppData/Programs
may be replaced with the staged directory. Per-machine/custom paths keep the
original copy behavior so temporary-directory ACLs never replace their security
boundary. Cross-volume or failed renames fall back to the stock retry path.
This promotion is part of the full-install path.

## In-app restart on Windows x64

The x64 Windows release build indexes the final 7z payload by SHA-256. On
`--updated`, a non-elevated installer can reuse a registered per-user install
directly under `LocalAppData\Programs`. Forsion 2.14.5 and 2.14.6 have compatible
uninstall and registration behavior. Subsequent compatible installers write
`ForsionPayloadLayout=1`. Change this protocol before changing cleanup or
registration in ways that need the previous uninstaller to run.

During a registered per-user update the installer queries Win32_Process for
executables in the install tree. A busy tree, query failure or timeout goes
through builder's normal close and retry flow. Up to four readers check
installed bytes and keep matching files open through commit. Builder's 7za
extracts only changed files from the installer into its private temporary
directory. For large files whose length already differs, extraction and SHA-256
verification can run alongside comparison of the remaining files. Each file
is extracted once. Both groups finish verification before NTFS commits replacements,
obsolete-file removal, the new uninstaller and a private success marker together.
Builder then updates its cached installer, registration and shortcuts, and starts
the new app. Windows releases the verification handles when the helper exits.

Machine-wide installs, custom locations, older layouts and machines that cannot
commit the transaction use the full installer. The download feed, blockmaps and
idle-time behavior use the existing updater. The build embeds the helper,
index, decoder and decoder licenses. It excludes node-pty's MSVC object files
and incremental-link intermediates. Cross-builds and custom 7za toolchains
retain the full-install path.

`windows-installer.cjs` generates overrides for builder's extraction and install
headers. The stock NSIS script still generates the signed uninstaller.
`npm run check:installer-speed -- --build-only` exercises install, repair,
automatic relaunch, stable file identity, rollback, retry and uninstall on
Windows. Run it as an ordinary user on NTFS to exercise differential installation.

To measure the full restart on a disposable Windows installation, expose a
loopback CDP port on the old client and on the client started by NSIS (the
fixture's launch shortcut or launcher supplies the new port). Open the main
window with a downloaded update and the restart button available. Run
`npm run check:restart-time -- OLD_PORT NEW_PORT TARGET_VERSION`. The probe
clicks the real button, waits for the old desktop PID to exit, and records
when the expected version has a visible control that can receive input and
its new managed engine answers `/health`. An optional CSS selector can
specify the control. The probe runs only during a benchmark.

Backend dependency pruning removes declaration files and JS/TS/CSS source maps
on every build host (including cross-building Windows). Runtime TS, data `.map`
files, package metadata and license notices remain. Production debugging loses
dependency source-map remapping; executable JS remains byte-identical.
