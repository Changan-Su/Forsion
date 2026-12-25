#!/usr/bin/env node
// Read-only probe for "Luoshu unavailable" / "some local files are unavailable".
// Runs a Luoshu store against a Tangu home without writing anything and prints
// which agent folders the feed counts or skips, and whether the catalogue
// reports issues (list) or an incomplete projection (activity).
//
// Usage:
//   node desktop/scripts/luoshu-probe.mjs [--home <tangu home>] [--plugin <dir with store.mjs>]
// --home defaults to $TANGU_HOME, else ~/.tangu (the installed app; dev uses ~/.forsion-dev/...).
// --plugin defaults to this checkout's extensions/forsion-luoshu/tangu-plugins/luoshu.
// To test the code the installed app runs, point --plugin at the engine's live copy
// (<home>/plugins/forsion-luoshu/tangu-plugins/luoshu if present) or the seed copy
// in Forsion.app/Contents/Resources/bundled-plugins/forsion-luoshu/tangu-plugins/luoshu.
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
const expand = (p) => resolve(p.replace(/^~(?=$|\/)/, homedir()))
const home = expand(opt('--home', process.env.TANGU_HOME || join(homedir(), '.tangu')))
const plugin = expand(opt('--plugin', join(here, '../../extensions/forsion-luoshu/tangu-plugins/luoshu')))
// 'missing' | 'dir' | 'file' | 'symlink' | 'error:<code>'
const kind = (p) =>
  lstat(p).then(
    (s) => (s.isSymbolicLink() ? 'symlink' : s.isDirectory() ? 'dir' : 'file'),
    (e) => (e.code === 'ENOENT' ? 'missing' : 'error:' + e.code),
  )

console.log('home  ', home)
console.log('plugin', plugin)
const agents = join(home, 'agents')
let entries = []
try {
  entries = await readdir(agents, { withFileTypes: true })
} catch (e) {
  console.log('agents/ unreadable:', e.code || e.message)
}
for (const e of entries) {
  if (!e.isDirectory() || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(e.name)) continue
  const base = join(agents, e.name)
  const config = await kind(join(base, 'config.toml'))
  const plugins = await kind(join(base, 'plugins'))
  const data = plugins === 'dir' ? await kind(join(base, 'plugins', 'forsion-luoshu')) : '-'
  // Mirrors agentKeys() in store.mjs: skip only when certain there is nothing of ours.
  const skip = config === 'missing' && (plugins === 'missing' || (plugins === 'dir' && data === 'missing'))
  if (config !== 'file' || data !== '-')
    console.log(' ', e.name.padEnd(28), skip ? 'skip' : 'scan', 'config:', config.padEnd(8), 'plugins:', plugins.padEnd(8), 'luoshu:', data)
}
console.log('human luoshu data:', await kind(join(home, 'human', 'plugins', 'forsion-luoshu')))

const { createStore } = await import(pathToFileURL(join(plugin, 'store.mjs')).href)
const store = createStore(home)
try {
  const list = await store.request({ op: 'list' })
  console.log('list.issues        ', list.issues, '(> 0 shows "Some local files are unavailable")')
  console.log('people             ', list.people.map((p) => p.key).join(', ') || '-')
  console.log('posts              ', list.posts.length)
} catch (e) {
  console.log('list failed        ', e?.message || e)
}
try {
  const activity = await store.request({ op: 'activity' })
  console.log('activity.incomplete', activity.incomplete, '(true shows "Luoshu unavailable. Retry")')
  console.log('null inboxes       ', activity.recipients.filter((r) => r.events === null).map((r) => r.key).join(', ') || '-')
} catch (e) {
  console.log('activity failed    ', e?.message || e)
}
