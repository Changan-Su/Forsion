# Network requests: CSP, CORS, ctx.net, and websites the user adds (ctx.sites)

SKILL.md, section 库内二进制资源 + 第三方库进包, has the short version: the desktop CSP blocks scripts from other sites, not requests; an https API that sends CORS headers works with plain `fetch`; one without fails because of CORS. This file is the `ctx.net` contract for the second case.

## ctx.net (2026-11-16+)

**`ctx.net` (`PluginNetApi`, 2026-11-16+, desktop only; absent on web, mobile and older hosts → `if (ctx.net)`)**: the main process makes the request for APIs without CORS headers. Manifest: `"network": ["api.example.com", "*.cdn.example.com"]` (host names only, no scheme / port / path; `*.example.com` covers subdomains at any depth but not `example.com` itself; re-read from the manifest on disk for every request; users see "Accesses: …" on the plugin's page, not yet before a store install).

```js
const res = await ctx.net.request('https://api.example.com/v1/items', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify(q), timeoutMs: 20_000 })
if (res.status !== 200) throw new Error(`HTTP ${res.status}`)   // 4xx / 5xx resolve; only transport problems reject
const data = res.json()                                          // also res.text(), res.bytes, res.headers (lower-case), res.url (after redirects)
```

Enforced per hop: https on the default port (443) only; IP literals and names resolving (at connect) to loopback / private / reserved addresses are refused; at most 5 redirects, each re-checked against the list (Authorization / Cookie dropped when the host changes); app cookies, proxy credentials and client certificates are never sent (send your own `Authorization`); response ≤ 10 MB after decompression; `timeoutMs` default 30 s, max 60 s; at most 8 requests in flight per plugin; in-flight requests reject when the plugin is disabled. Failures reject an `Error` with `err.code`: `net_domain_not_declared` / `net_blocked_address` / `net_timeout` / `net_too_large` / `net_bad_url` / `net_bad_request` (unsupported method, body on GET, a header the host sets itself) / `net_failed` (DNS, TLS, more than 5 redirects, too many in flight; see `err.message`).

## ctx.net.download (2026-12-24+)

**`ctx.net.download?(url, path, { onProgress?, signal?, maxBytes? }) → Promise<{ path, bytes, contentType }>`** streams a file into the current vault without the 10 MB limit. Desktop with a **local** vault open only; the method itself is absent on online vaults, web, mobile and older hosts, and switching vaults changes that → test `if (ctx.net?.download)` right before each use. On an older desktop host, files under 10 MB can go through `ctx.net.request` + `ctx.app.writeBytes`; `writeBytes` overwrites, so check `ctx.app.stat` first.

```js
try {
  const r = await ctx.net.download(url, `${folder}/${name}`, { signal: ctl.signal, onProgress: ({ bytes, total }) => bar(bytes, total) })  // total may be null
} catch (e) {
  if (e.name === 'AbortError') return                       // cancelled; the partial file is already gone
  if (e.code === 'net_exists') { /* already there, untouched: keep it or pick another name */ }
  else if (e.code === 'net_failed' && e.status === 403) { /* signed link expired: get a fresh one, retry */ }
  else if (e.code === 'net_write_failed') throw e            // disk full / no permission / vault switched: stop the whole job
  else { /* net_bad_request = this path cannot be a file (name too long …); others: this one file failed */ }
}
```

- Same host rules as `request` (manifest `network`, https, every redirect re-checked). GET only, no custom headers.
- `path` is vault-relative; missing folders are created; never overwrites. The file shows up only when complete; on any failure nothing is left behind.
- `maxBytes` default 1 GiB, at most 5 GiB (`net_too_large`). No total time limit; 60 s without data → `net_timeout`.
- At most 3 at once per plugin, 6 for all plugins; the next one rejects with `net_failed` (no `status`) → run your own queue.
- Any non-file answer (4xx, 5xx, 204, 206) → `net_failed` with `err.status`. `contentType` is the raw header or null; use it to choose an extension before the next download, not as proof of what the bytes are.
- Disabling the plugin or opening another vault stops its downloads.

## ctx.sites and ctx.ui.mountVideoPlayer (2026-12-27+)

For websites that are **not known in advance** because the user adds them (subscriptions, rules, a self-hosted service). Known hosts stay in `network`. Manifest `"userSites": true`; desktop only → `if (ctx.sites)`. Don't ship a list of video websites, and say in your own UI that the user judges whether they may use a site.

```js
const { allowed } = await ctx.sites.request([{ host: 'www.example.com', reason: 'Search and episodes' }])  // Forsion's own window; ≤ 20 hosts; exact host names
if (allowed.length) await ctx.net.request('https://www.example.com/search?q=…')                              // allowed hosts work here
const [v] = await ctx.sites.findVideo('https://www.example.com/play/1-1', { timeoutMs: 20_000, signal })     // { id, url, referer, kind: 'hls' | 'file' }
const player = ctx.ui.mountVideoPlayer(el, { source: { found: v.id }, startAt: 312, onState, onError })      // give el a height
```

- Request permission by exact hostname, omitting the port. `request` skips hosts already answered, so call it before every use. Three windows in a row without a yes stop further prompts until the plugin restarts. Never loop on it.
- `ctx.net` and top-level pages in `findVideo` and `openCheck` require HTTPS on port 443. Embedded players and other in-page HTTPS or WSS requests may also use ports 1024–65535.
- Play a discovered video with `source: { found: v.id }` to use HTTPS on port 443 or ports 1024–65535. A direct `source: { url }` must start on HTTPS port 443. For either source, child playlists, segments, keys and media redirects may use HTTPS on 443 or 1024–65535. Each read and redirect checks hostname permission and rejects IP literals and private addresses.
- A redirect to a host that was not allowed: `ctx.net.request` rejects `net_domain_not_declared` with `err.host`. Ask for that host, then retry.
- The user takes sites back in Settings → Plugins → the plugin; it applies to the next request and cuts playing video. `subscribe(cb)` + `list()` keep your UI in step; `forget(hosts)` when the user removes a site from your plugin.
- `findVideo` loads the page signed out (after an `openCheck` on that site: with what the check left behind) in a hidden window and reports addresses only, never content or cookies. ≤ 2 pages at a time, 25 s default, 45 s max. Codes on `err.code`: `sites_not_allowed` (`err.hosts`), `sites_no_video`, `sites_timeout`, `sites_busy`, `sites_check_needed`, `sites_bad_request`, `sites_unreadable`, `sites_failed`.
- `sites_check_needed`: offer a button that calls `ctx.sites.openCheck(page)` (a visible window; resolves when the user closes it), then retry once. Don't try to fill captchas in.
- Player `onError.reason`: `not-allowed` → `ctx.sites.request(e.hosts, { videosFrom: pageHost })` (only hosts reported by `findVideo` or the player; others reject `sites_bad_request`), then `player.update({ source, startAt: e.position })`; `expired` → `findVideo` again; `unsupported` / `network` → tell the user, offer the page in the browser. Without `onError` the player shows the reason.
- `onState` reports `{ phase, position, duration }` about once a second. Store the position yourself. `next: { label, run }` adds a button. `dispose()` when the view goes away. Supports HLS and single files. No DRM or whole-video download API.
- Check `if (player.capture)`. `await player.capture({ maxWidth: 640 })` returns `{ bytes: Uint8Array, mime: 'image/jpeg', width, height, position }` without an address or read handle. Video pixels only, including black frames. `position` is playback time in seconds at capture.
- JPEG quality 0.85. `maxWidth` defaults to 1280, clamped to 160–1920 px. Scales down proportionally, height ≤1920 px.
- `err.code` is `player_no_frame` for no frame, seek timeout (~3 s), playback error, lost permission, eviction, source change, retry or unmount, and `player_capture_failed` for unreadable pixels or encoding failure.
