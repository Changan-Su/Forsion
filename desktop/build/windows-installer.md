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

The app has already stopped when verification begins. Up to four readers check
installed bytes and keep matching files open through commit. Builder's 7za
extracts only changed files from the installer into its private temporary
directory. Their SHA-256 hashes are checked again. NTFS commits replacements,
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

Backend dependency pruning removes declaration files and JS/TS/CSS source maps
on every build host (including cross-building Windows). Runtime TS, data `.map`
files, package metadata and license notices remain. Production debugging loses
dependency source-map remapping; executable JS remains byte-identical.
