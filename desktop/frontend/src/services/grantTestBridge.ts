import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, vi } from 'vitest'
import { createAddonDataAccess } from '../../../electron/addonDataAccess'
import type { AddonDataChoices, GrantRead } from '../../../shared/addonDataAccess'

/** GRANT_IO_DELAY_MS=300 makes every grant-file read and write that slow, like a busy CI worker's disk:
 * a test that asserts before the grant and the requests after it have landed fails every time instead of now and then. */
const ioDelay = (): number => {
  const raw = process.env.GRANT_IO_DELAY_MS
  if (!raw) return 0
  const ms = Number(raw)
  if (!Number.isInteger(ms) || ms <= 0 || ms > 10_000) throw new Error(`GRANT_IO_DELAY_MS must be whole milliseconds (1-10000), not ${raw}`)
  return ms
}
const later = () => new Promise((resolve) => setTimeout(resolve, ioDelay()))
type GrantIo = NonNullable<Parameters<typeof createAddonDataAccess>[0]['io']>
function slowIo(): GrantIo | undefined {
  if (!ioDelay()) return undefined
  return {
    writeFile: async (...a: Parameters<GrantIo['writeFile']>) => { await later(); return writeFile(...a) },
    rename,
  }
}

const homes: string[] = []
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }) })

/** Use the same file, validation, serialization and broadcasts in renderer tests as in Electron. */
export function grantTestBridge(initial: AddonDataChoices = {}, io?: Parameters<typeof createAddonDataAccess>[0]['io']) {
  const home = mkdtempSync(join(tmpdir(), 'store-choice-'))
  homes.push(home)
  const listeners = new Set<(r: GrantRead) => void>()
  const store = createAddonDataAccess({
    home: () => home, io: io ?? slowIo(), broadcast: (r) => {
      if (r.ok) {
        for (const key of Object.keys(initial)) delete initial[key]
        Object.assign(initial, r.choices)
      }
      for (const cb of listeners) cb(r)
    },
  })
  writeFileSync(store.file(), JSON.stringify({ v: 1, choices: initial }))
  return {
    ...store, choices: initial, home,
    async otherWindow(addon: string, patch: Record<string, boolean>) {
      await createAddonDataAccess({ home: () => home }).update(addon, patch)
    },
    get: vi.fn(async () => { if (ioDelay()) await later(); return store.read() }), set: vi.fn(store.update), confirm: vi.fn(store.confirm),
    onChanged: (cb: (r: GrantRead) => void) => { listeners.add(cb); return () => { listeners.delete(cb) } },
  }
}

/** The differential runner executes these exact UI scripts twice, changing only
 * the production modules loaded by Vite. Compare the JSON bytes, including key order. */
export function legacyTrace(name: string, requests: Array<{ path: string; method?: string; body?: unknown }>) {
  if (!process.env.ADDON_TRACE_DIR) return
  const lines = requests.map((r) => [r.method ?? 'GET', r.path, r.body === undefined ? null : JSON.stringify(r.body)])
  writeFileSync(join(process.env.ADDON_TRACE_DIR, name + '.json'), JSON.stringify(lines, null, 2))
}
