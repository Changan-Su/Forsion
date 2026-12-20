import { lstat, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

export type ModeNotice = {
  changed?: boolean
  key: string
  name: { zh: string; en: string }
  host: string[]
  own: string[]
  memory: string
  approval: string
  contract: string
  settings: string
}

async function exists(path: string) {
  try {
    const stat = await lstat(path)
    if (stat.isSymbolicLink()) throw new Error('install: linked mode file')
    return stat
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function declarations(root: string, bundle: boolean) {
  const rows: ModeNotice[] = []
  if (!await exists(root)) return rows
  const base = join(root, 'tangu-plugins')
  const folders = !bundle ? [root] : await exists(base)
    ? (await readdir(base)).map(name => join(base, name)) : []
  for (const folder of folders) {
    if (!(await exists(folder))?.isDirectory()) continue
    const file = join(folder, 'tangu-plugin.json')
    if (!await exists(file)) continue
    const spec = JSON.parse(await readFile(file, 'utf8'))
    for (const mode of spec.modes ?? []) {
      const run = mode.run
      let path = folder
      for (const part of run.contract.split(/[\\/]/)) {
        if (part === '.') continue
        if (!part || part === '..' || part.includes(':')) throw new Error('install: invalid mode contract path')
        path = join(path, part)
        if (!await exists(path)) throw new Error('install: missing mode contract')
      }
      const info = await exists(path)
      if (!info?.isFile() || info.size > 8192) throw new Error('install: invalid mode contract')
      const tools = (list: unknown = []): string[] => {
        if (!Array.isArray(list) || list.some(t => typeof t !== 'string')) throw new Error('install: invalid mode tools')
        return list
      }
      const key = spec.id + '/' + mode.id
      if (rows.some(row => row.key === key)) throw new Error('install: duplicate mode')
      rows.push({ key, name: mode.name, host: tools(run.tools?.host), own: tools(run.tools?.own),
        settings: JSON.stringify({ ...run, tools: undefined, contract: undefined, minEngine: mode.minEngine, name: mode.name }),
        memory: run.memory?.write ?? 'none', approval: run.approvalCeiling ?? 'readonly',
        contract: await readFile(path, 'utf8') })
    }
  }
  return rows
}

export async function modeChanges(next: string, installed: string, bundle: boolean) {
  const incoming = await declarations(next, bundle)
  if (!incoming.length) return []
  // Missing comparison data requires review of every incoming declaration.
  const previous = await declarations(installed, bundle).catch(() => [])
  return incoming.flatMap((row): ModeNotice[] => {
    const old = previous.find(p => p.key === row.key)
    if (!old) return [row]
    const host = row.host.filter(t => !old.host.includes(t))
    const own = row.own.filter(t => !old.own.includes(t))
    if (!host.length && !own.length && old.memory === row.memory && old.approval === row.approval && old.contract === row.contract && old.settings === row.settings) return []
    return [{ ...row, changed: true, host, own }]
  })
}
