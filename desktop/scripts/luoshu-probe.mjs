#!/usr/bin/env node
// Read-only probe for "Luoshu unavailable" / "some local files are unavailable".
// Runs a Luoshu store against a Tangu home without writing anything and prints
// which agent folders the feed counts, which it skips, and whether the
// catalogue reports issues (list) or an incomplete projection (activity).
//
// Usage:
//   node desktop/scripts/luoshu-probe.mjs [--home ~/.tangu] [--plugin <dir with store.mjs>]
// Default plugin: this checkout's extensions/forsion-luoshu. To probe the
// installed app instead pass
//   --plugin /Applications/Forsion.app/Contents/Resources/bundled-plugins/forsion-luoshu/tangu-plugins/luoshu
import { lstat, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const here = dirname(fileURLToPath(import.meta.url))
const home = resolve(opt('--home', join(homedir(), '.tangu')).replace(/^~(?=$|\/)/, homedir()))
const plugin = resolve(opt('--plugin', join(here, '../../extensions/forsion-luoshu/tangu-plugins/luoshu')))
const exists = (p) => lstat(p).then((s) => (s.isSymbolicLink() ? 'symlink' : true), () => false)

console.log('home  ', home)
console.log('plugin', plugin)
const agents = join(home, 'agents')
for (const e of (await readdir(agents, { withFileTypes: true }).catch(() => []))) {
  if (!e.isDirectory()) continue
  const config = await exists(join(agents, e.name, 'config.toml'))
  const data = await exists(join(agents, e.name, 'plugins', 'forsion-luoshu'))
  if (!config || data)
    console.log(' ', e.name.padEnd(28), 'config:', String(config).padEnd(7), 'luoshu data:', data)
}
console.log('human luoshu data:', await exists(join(home, 'human', 'plugins', 'forsion-luoshu')))

const { createStore } = await import(pathToFileURL(join(plugin, 'store.mjs')).href)
const store = createStore(home)
const list = await store.request({ op: 'list' })
const activity = await store.request({ op: 'activity' })
console.log('list.issues       ', list.issues, '(> 0 shows "Some local files are unavailable")')
console.log('activity.incomplete', activity.incomplete, '(true shows "Luoshu unavailable. Retry")')
console.log('people            ', list.people.map((p) => p.key).join(', ') || '-')
console.log('posts             ', list.posts.length)
