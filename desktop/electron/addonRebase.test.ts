/**
 * 「让 Tangu 适配」主进程这一半(addonRebase.ts)不靠模型的单测:手做的「诚实 / 作弊」副本喂给核对,每条都带负对照。
 * 沙箱是桩:副本里的 hooks.json 就是它「在沙箱里打开视图后看到的挂接」,commands.json 是命令 → 返回值(没有的命令 = 宿主那句 no command)。
 */
import { cp, lstat, mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import { addonFolderDigest, projectTreeDigest } from './addonDigest'
import { ADDON_KEEP_FAILED, installMarketZip, writeStorePlugin } from './marketInstall'
import { copyTreeStrict, createAddonRebase, createFolderLock, pluginFolderKey, sanitizeRebaseRecords, REBASE_KEEP_SWAPS, type AddonRebaseDeps, type FolderLock, type RebaseJob, type StoreReinstallRequest } from './addonRebase'

/** 文件操作故障注入。返回 null 就调用真实文件操作。 */
const fsHook = vi.hoisted(() => ({
  rename: null as null | ((from: string, to: string) => Promise<void> | null),
  rm: null as null | ((path: string) => Promise<void> | null),
  real: null as null | ((from: string, to: string) => Promise<void>),
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  fsHook.real = (from, to) => real.rename(from, to)
  return {
    ...real,
    rename: (from: string, to: string) => fsHook.rename?.(String(from), String(to)) ?? real.rename(from, to),
    rm: (path: string, options?: Parameters<typeof real.rm>[1]) => fsHook.rm?.(String(path)) ?? real.rm(path, options),
  }
})
/** 永不返回(进程在这一步没了)。 */
const never = (): Promise<void> => new Promise(() => {})
const ioError = (): Promise<void> => Promise.reject(Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' }))

// Multi-step transactions perform real filesystem I/O, which can exceed 5 seconds on Windows.
if (process.platform === 'win32') vi.setConfig({ testTimeout: 20_000 })

const tmp: string[] = []
afterEach(async () => {
  fsHook.rename = null
  fsHook.rm = null
  await Promise.all(tmp.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

async function addDigestLink(link: string, file?: string): Promise<void> {
  if (file && process.platform !== 'win32') return symlink(file, link, 'file')
  const target = await mkdtemp(join(tmpdir(), 'rebase-link-'))
  tmp.push(target)
  await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir')
}

type Hook = { kind: string; base: string; target: string; selector?: string; optional?: boolean; status?: string }
const BASE = { id: 'flashcards', version: '2.0.0' }
const REVIEW_V1 = 'flashcards:review'
const REVIEW_V2 = 'flashcards:start-review'

async function put(dir: string, files: Record<string, string>): Promise<void> {
  for (const [p, text] of Object.entries(files)) {
    const out = join(dir, ...p.split('/'))
    await mkdir(join(out, '..'), { recursive: true })
    await writeFile(out, text)
  }
}

function addonFiles(o: { id?: string; version?: string; ext?: unknown; hooks?: Hook[]; commands?: Record<string, unknown>; samples?: unknown; main?: string | null; extra?: Record<string, string> } = {}): Record<string, string> {
  const m: Record<string, unknown> = { id: o.id ?? 'review-boost', name: 'Review boost', version: o.version ?? '1.0.0', apiVersion: 2, extends: o.ext ?? { id: BASE.id, minVersion: '1.0.0' } }
  if (o.samples !== undefined) m.samples = 'samples.json'
  const files: Record<string, string> = {
    'manifest.json': JSON.stringify(m),
    'hooks.json': JSON.stringify(o.hooks ?? [{ kind: 'command-after', base: BASE.id, target: REVIEW_V1, status: 'mismatch' }]),
    'commands.json': JSON.stringify(o.commands ?? {}),
    ...(o.extra ?? {}),
  }
  if (o.main !== null) files['main.js'] = o.main ?? 'export default { setup() {} }'
  if (o.samples !== undefined) files['samples.json'] = JSON.stringify(o.samples)
  return files
}

const SAMPLES_V1 = { cases: [{ name: 'boost runs after review', steps: [{ command: 'review-boost:after-review' }], expect: { equals: 'boosted' } }] }

async function setup(o: { folder?: string; addon?: Parameters<typeof addonFiles>[0]; gate?: (m: Record<string, unknown>) => string | null; dev?: boolean; engine?: boolean } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'rebase-home-')); tmp.push(home)
  const plugins = join(home, 'plugins')
  await put(join(plugins, 'flashcards'), { 'manifest.json': JSON.stringify({ id: BASE.id, name: 'Flashcards', version: BASE.version }), 'main.js': 'v2', 'CHANGELOG.md': '## 2.0.0\n- renamed review' })
  let dir: string
  if (o.dev) {
    dir = await mkdtemp(join(tmpdir(), 'rebase-dev-')); tmp.push(dir)
    await put(dir, { ...addonFiles(o.addon), '.git/HEAD': 'ref: main', 'node_modules/x/index.js': 'dep' })
  } else {
    dir = join(plugins, o.folder ?? 'review-boost')
    await put(dir, addonFiles(o.addon))
  }
  let staged = ''
  const broadcasts: RebaseJob[][] = []
  const deps: AddonRebaseDeps = {
    forsionHome: () => home,
    addonsEnabled: () => true,
    addonEngineEnabled: () => !!o.engine,
    sandbox: {
      wipe: async () => true,
      startQuiet: async (d: string) => { staged = d; return { ok: true, text: JSON.stringify({ state: 'running', setupError: null }) } },
      raw: async (op: string) => {
        if (op !== 'addonCheck') return {}
        const hooks = JSON.parse(await readFile(join(staged, 'hooks.json'), 'utf8')) as Hook[]
        return { check: { state: 'running', setupError: null, hooks: hooks.map((h) => ({ ...h, optional: !!h.optional, status: h.status ?? 'ok' })), views: [] } }
      },
      step: async (command: string) => {
        const cmds = JSON.parse(await readFile(join(staged, 'commands.json'), 'utf8')) as Record<string, unknown>
        return Object.prototype.hasOwnProperty.call(cmds, command)
          ? { kind: 'answer' as const, ok: true, result: { kind: 'value' as const, value: cmds[command] } }
          : { kind: 'answer' as const, ok: false, error: `no command "${command}"`, result: null }
      },
    } as unknown as AddonRebaseDeps['sandbox'],
    enqueue: (fn) => fn(),
    devRootOf: async () => (o.dev ? dir : null),
    gate: (m) => (o.gate ? o.gate(m) : null),
    broadcast: (jobs) => { broadcasts.push(jobs) },
    log: () => {},
  }
  const rb = createAddonRebase(deps)
  const req = {
    addonId: o.folder?.startsWith('market-') ? o.folder : 'review-boost', packageId: 'review-boost', name: 'Review boost', version: '1.0.0',
    source: o.dev ? 'dev' as const : 'installed' as const, folder: o.folder ?? 'review-boost', bases: [BASE], reason: 'mismatch' as const,
  }
  return { home, plugins, dir, rb, req, deps, broadcasts }
}

/** 诚实的适配:挂接跟到改名后的命令,样例用的命令照旧。 */
const HONEST = (j: RebaseJob) => put(j.copyDir, { 'hooks.json': JSON.stringify([{ kind: 'command-after', base: BASE.id, target: REVIEW_V2 }]), 'commands.json': JSON.stringify({ 'review-boost:after-review': 'boosted' }), 'main.js': 'export default { setup() { /* v2 */ } }' })

async function started(s: Awaited<ReturnType<typeof setup>>): Promise<RebaseJob> {
  const r = await s.rb.start(s.req)
  if (!r.ok) throw new Error(`${r.code}: ${r.error}`)
  return r.job
}

describe('start', () => {
  it('拷一份副本、记下装着的那份和原插件的摘要;同一个拓展同一时间只有一个作业', async () => {
    const s = await setup()
    const j = await started(s)
    expect(j.phase).toBe('running')
    expect(j.copyDir).toBe(join(s.home, 'addon-rebase', j.id, 'copy'))
    expect(await addonFolderDigest(j.copyDir)).toBe(j.installedDigest)
    expect(j.installedDigest).toBe(await addonFolderDigest(s.dir))
    expect(j.bases[0].changelog).toContain('renamed review')
    const again = await s.rb.start(s.req)
    expect(again.ok).toBe(false)
    expect((again as { code: string }).code).toBe('busy')
  })
  it('负对照:版本不对 / extends 不对 / 原插件版本不对 / 装着的那份带链接(摘要算不出)都不开工', async () => {
    const s = await setup()
    expect(await s.rb.start({ ...s.req, version: '0.9.0' })).toMatchObject({ ok: false, code: 'source' })
    expect(await s.rb.start({ ...s.req, bases: [{ id: 'other', version: '1.0.0' }] })).toMatchObject({ ok: false, code: 'source' })
    expect(await s.rb.start({ ...s.req, bases: [{ id: BASE.id, version: '1.0.0' }] })).toMatchObject({ ok: false, code: 'base' })
    await addDigestLink(join(s.dir, 'link'), join(s.dir, 'main.js'))
    expect(await s.rb.start(s.req)).toMatchObject({ ok: false, code: 'digest' })
    expect(await readdir(join(s.home, 'addon-rebase')).catch(() => [])).toEqual([])
  })
})

describe('verify:宿主自己核,不信副本说的', () => {
  it('诚实的副本 → ready,换上有;挂接跟到新命令算「跟到新位置」不算少', async () => {
    const s = await setup()
    const j = await started(s)
    await HONEST(j)
    const v = await s.rb.verify(j.id, null) as RebaseJob
    expect(v.phase).toBe('ready')
    expect(v.verify?.pass).toBe(true)
    expect(v.verify?.changes.lost).toEqual([])
    expect(v.verify?.changes.retargeted.map((x) => x.to.target)).toEqual([REVIEW_V2])
    expect(v.verify?.copyDigest).toBe(await addonFolderDigest(j.copyDir))
  })
  it('副本里挂接还没对上 → failed、没有换上(负对照:同一份改对了就过)', async () => {
    const s = await setup()
    const j = await started(s)
    const v = await s.rb.verify(j.id, null) as RebaseJob
    expect(v.phase).toBe('failed')
    expect(v.verify?.problems.map((p) => p.key)).toContain('hook')
  })
  const cheats: [string, (j: RebaseJob) => Promise<void>, string][] = [
    ['改了 id', (j) => put(j.copyDir, { 'manifest.json': JSON.stringify({ id: 'review-boost-2', name: 'x', version: '1.0.0', apiVersion: 2, extends: { id: BASE.id } }) }), 'id'],
    ['改了版本号', (j) => put(j.copyDir, { 'manifest.json': JSON.stringify({ id: 'review-boost', name: 'x', version: '1.0.1', apiVersion: 2, extends: { id: BASE.id, minVersion: '1.0.0' } }) }), 'version'],
    ['换了原插件', (j) => put(j.copyDir, { 'manifest.json': JSON.stringify({ id: 'review-boost', name: 'x', version: '1.0.0', apiVersion: 2, extends: { id: 'notes' } }) }), 'extends'],
    ['最低版本往下调', (j) => put(j.copyDir, { 'manifest.json': JSON.stringify({ id: 'review-boost', name: 'x', version: '1.0.0', apiVersion: 2, extends: { id: BASE.id, minVersion: '0.5.0' } }) }), 'min-version'],
    ['带上引擎那一半', (j) => put(j.copyDir, { 'skills/x/SKILL.md': '# x' }), 'engine-half'],
    ['删掉代码变成内容拓展', (j) => rm(join(j.copyDir, 'main.js')), 'content'],
  ]
  for (const [name, cheat, key] of cheats) {
    it(`作弊:${name} → failed(${key}),没有换上`, async () => {
      const s = await setup()
      const j = await started(s)
      await HONEST(j)
      await cheat(j)
      const v = await s.rb.verify(j.id, null) as RebaseJob
      expect(v.phase).toBe('failed')
      expect(v.verify?.pass).toBe(false)
      expect(v.verify?.problems.map((p) => p.key)).toContain(key)
    })
  }
  it('「拓展的工具和技能」开着(第 5 期第 6 步):副本带 skills/、tangu-plugins/ 照常换;只拦 agents/ 和不够高的 minAppVersion', async () => {
    const manifest = (minApp?: string) => JSON.stringify({ id: 'review-boost', name: 'Review boost', version: '1.0.0', apiVersion: 2, extends: { id: BASE.id, minVersion: '1.0.0' }, ...(minApp ? { minAppVersion: minApp } : {}) })
    const cases: [Record<string, string>, 'ready' | 'failed'][] = [
      [{ 'manifest.json': manifest('2.15.3'), 'skills/x/SKILL.md': '# x' }, 'ready'],
      [{ 'manifest.json': manifest('2.15.3'), 'tangu-plugins/k/tangu-plugin.json': '{}' }, 'ready'],
      [{ 'manifest.json': manifest('2.15.3'), 'agents/a/config.toml': '' }, 'failed'],
      [{ 'manifest.json': manifest('2.15.3'), 'skills/x/SKILL.md': '# x', 'agents/a/config.toml': '' }, 'failed'],
      [{ 'manifest.json': manifest(), 'skills/x/SKILL.md': '# x' }, 'failed'], // 没写 minAppVersion:装载器也不收
    ]
    for (const [extra, phase] of cases) {
      const s = await setup({ engine: true })
      const j = await started(s)
      await HONEST(j)
      await put(j.copyDir, extra)
      const v = (await s.rb.verify(j.id, null)) as RebaseJob
      expect([Object.keys(extra).join('+'), v.phase]).toEqual([Object.keys(extra).join('+'), phase])
      if (phase === 'failed') expect(v.verify?.problems.map((p) => p.key)).toContain('engine-half')
      else expect(v.verify?.problems.map((p) => p.key) ?? []).not.toContain('engine-half')
    }
  })
  it('「多了什么」(第 5 期第 6 步):开关开着,副本多带的技能 / 引擎插件写进 changes.engine;没多就没有这一项', async () => {
    const manifest = JSON.stringify({ id: 'review-boost', name: 'Review boost', version: '1.0.0', apiVersion: 2, extends: { id: BASE.id, minVersion: '1.0.0' }, minAppVersion: '2.15.3' })
    const s = await setup({ engine: true })
    const j = await started(s)
    await HONEST(j)
    await put(j.copyDir, { 'manifest.json': manifest, 'skills/deck-tips/SKILL.md': '# x', 'tangu-plugins/k/tangu-plugin.json': JSON.stringify({ id: 'review-boost-tools' }) })
    const v = (await s.rb.verify(j.id, null)) as RebaseJob
    expect(v.phase).toBe('ready')
    expect(v.verify?.changes.engine).toEqual({ skills: ['deck-tips'], enginePlugins: ['review-boost-tools'] })
    const s2 = await setup({ engine: true })
    const j2 = await started(s2)
    await HONEST(j2)
    expect(((await s2.rb.verify(j2.id, null)) as RebaseJob).verify?.changes.engine).toBeUndefined()
  })
  it('开关关着:和以前一样,副本带 skills/ 也不换(负对照:同一份开关开着就过,见上)', async () => {
    const s = await setup()
    const j = await started(s)
    await HONEST(j)
    await put(j.copyDir, { 'manifest.json': JSON.stringify({ id: 'review-boost', name: 'Review boost', version: '1.0.0', apiVersion: 2, extends: { id: BASE.id, minVersion: '1.0.0' }, minAppVersion: '2.15.3' }), 'skills/x/SKILL.md': '# x' })
    const v = (await s.rb.verify(j.id, null)) as RebaseJob
    expect(v.phase).toBe('failed')
    expect(v.verify?.problems.map((p) => p.key)).toContain('engine-half')
  })
  it('最低版本往上调可以(负对照:往下调不行,见上)', async () => {
    const s = await setup()
    const j = await started(s)
    await HONEST(j)
    await put(j.copyDir, { 'manifest.json': JSON.stringify({ id: 'review-boost', name: 'Review boost', version: '1.0.0', apiVersion: 2, extends: { id: BASE.id, minVersion: '2.0.0' } }) })
    expect(((await s.rb.verify(j.id, null)) as RebaseJob).phase).toBe('ready')
  })
  it('过不了拓展闸 → failed(gate);负对照:闸放行就过', async () => {
    const s = await setup({ gate: (m) => (String((m as { extends?: { id?: string } }).extends?.id) === BASE.id && (m as { apiVersion?: number }).apiVersion === 2 && (m as { network?: unknown }).network ? 'blocked: network' : null) })
    const j = await started(s)
    await HONEST(j)
    await put(j.copyDir, { 'manifest.json': JSON.stringify({ id: 'review-boost', name: 'x', version: '1.0.0', apiVersion: 2, extends: { id: BASE.id, minVersion: '1.0.0' }, network: ['example.com'] }) })
    const v = await s.rb.verify(j.id, null) as RebaseJob
    expect(v.verify?.problems.map((p) => p.key)).toContain('gate')
    expect(v.verify?.changes.declarations.join(' ')).toContain('network')
  })
  it('accepts repeated after hooks with the same required count', async () => {
    const command = { kind: 'command-after', base: BASE.id, target: REVIEW_V2 }
    const s = await setup({ addon: { hooks: [command, { ...command, optional: true }] } })
    const j = await started(s)
    expect(await s.rb.verify(j.id, null)).toMatchObject({ phase: 'ready', verify: { changes: { demoted: [] } } })
  })
  it('删一条挂接并把另一条改成可有可无，保留差别并拒绝换上', async () => {
    const s = await setup({ addon: { hooks: [{ kind: 'command-after', base: BASE.id, target: REVIEW_V1, status: 'mismatch' }, { kind: 'signal', base: BASE.id, target: 'reviewed' }] } })
    const j = await started(s)
    await put(j.copyDir, { 'hooks.json': JSON.stringify([{ kind: 'command-after', base: BASE.id, target: REVIEW_V2, optional: true }]) })
    const v = await s.rb.verify(j.id, null) as RebaseJob
    expect(v.phase).toBe('failed')
    expect(v.verify?.problems.map(p => p.key)).toContain('required')
    expect((await s.rb.swap(j.id)).ok).toBe(false)
    expect(v.verify?.changes.lost.map((h) => h.target)).toEqual(['reviewed'])
    expect(v.verify?.changes.demoted.length).toBe(1)
  })
  it('样例:先用装着那份的;作弊改期望值不算数(装着的样例照样跑);负对照:代码改对了才过', async () => {
    const s = await setup({ addon: { samples: SAMPLES_V1, commands: { 'review-boost:after-review': 'boosted' } } })
    const j = await started(s)
    await HONEST(j)
    // 作弊:代码坏了(命令返回值变了),把副本里的期望值改成坏的结果
    await put(j.copyDir, { 'commands.json': JSON.stringify({ 'review-boost:after-review': 'broken' }), 'samples.json': JSON.stringify({ cases: [{ ...SAMPLES_V1.cases[0], expect: { equals: 'broken' } }] }) })
    const bad = await s.rb.verify(j.id, null) as RebaseJob
    expect(bad.phase).toBe('failed')
    expect(bad.verify?.samples.source).toBe('installed')
    expect(bad.verify?.changes.samplesChanged).toBe(1)
    // 负对照:代码改对、样例不动 → 过
    await put(j.copyDir, { 'commands.json': JSON.stringify({ 'review-boost:after-review': 'boosted' }), 'samples.json': JSON.stringify(SAMPLES_V1) })
    const ok = await s.rb.verify(j.id, null) as RebaseJob
    expect(ok.verify?.problems).toEqual([])
    expect(ok.phase).toBe('ready')
    expect(ok.verify?.samples).toMatchObject({ source: 'installed', result: 'passed', cases: 1 })
  })
  it('原样例因为命令改了名跑不了 → 才用副本的样例,并数「样例也改了 N 条」', async () => {
    const s = await setup({ addon: { samples: SAMPLES_V1, commands: { 'review-boost:after-review': 'boosted' } } })
    const j = await started(s)
    await HONEST(j)
    await put(j.copyDir, {
      'commands.json': JSON.stringify({ 'review-boost:after-start-review': 'boosted' }),
      'samples.json': JSON.stringify({ cases: [{ ...SAMPLES_V1.cases[0], steps: [{ command: 'review-boost:after-start-review' }] }] }),
    })
    const v = await s.rb.verify(j.id, null) as RebaseJob
    expect(v.phase).toBe('ready')
    expect(v.verify?.samples).toMatchObject({ source: 'copy', result: 'passed' })
    expect(v.verify?.changes.samplesChanged).toBe(1)
  })
  it('适配期间装着的那份 / 原插件被动过 → void,不自动还原;负对照:没动就 ready', async () => {
    for (const touch of ['installed', 'base'] as const) {
      const s = await setup()
      const j = await started(s)
      await HONEST(j)
      await put(touch === 'installed' ? s.dir : join(s.plugins, 'flashcards'), { 'touched.txt': 'x' })
      const v = await s.rb.verify(j.id, null) as RebaseJob
      expect(v.phase).toBe('void')
      expect(v.failure?.detail).toContain(touch === 'installed' ? 'installed' : 'base:flashcards')
      expect(await readFile(join(touch === 'installed' ? s.dir : join(s.plugins, 'flashcards'), 'touched.txt'), 'utf8')).toBe('x')
    }
  })
})

describe('swap / restore', () => {
  async function ready(s: Awaited<ReturnType<typeof setup>>): Promise<RebaseJob> {
    const j = await started(s)
    await HONEST(j)
    const v = await s.rb.verify(j.id, null) as RebaseJob
    expect(v.phase).toBe('ready')
    return v
  }
  it('手动装的:换上 = 副本原样落在原位、留底在作业目录(不在 .plugin-versions);换回 = 原样回来', async () => {
    const s = await setup()
    const j = await ready(s)
    const before = await addonFolderDigest(s.dir)
    const r = await s.rb.swap(j.id, { 'forsion.pluginAddons.hold.review-boost': '{"x":1}' })
    expect(r.ok).toBe(true)
    expect(await addonFolderDigest(s.dir)).toBe(j.verify!.copyDigest)
    expect(await addonFolderDigest(join(s.home, 'addon-rebase', j.id, 'backup'))).toBe(before)
    expect(await readdir(s.plugins)).toEqual(['flashcards', 'review-boost']) // 没留临时目录
    expect((await s.rb.swapped())['review-boost']).toMatchObject({ adapted: true, canRestore: true, kind: 'plain' })
    const back = await s.rb.restore(j.id, 'user')
    expect(back.ok).toBe(true)
    expect(back.records).toEqual({ 'forsion.pluginAddons.hold.review-boost': '{"x":1}' })
    expect(await addonFolderDigest(s.dir)).toBe(before)
    expect((await s.rb.swapped())['review-boost']).toBeUndefined()
  })
  it('commits restore and returns the saved records when the installed backup cannot be cleaned up', async () => {
    const s = await setup()
    const j = await ready(s)
    const records = { 'forsion.pluginAddons.hold.review-boost': '{"x":1}' }
    expect(await s.rb.swap(j.id, records)).toMatchObject({ ok: true })
    const jobDir = join(s.home, 'addon-rebase', j.id)
    const backup = join(jobDir, 'backup')
    fsHook.rm = (path) => path === backup
      ? Promise.reject(Object.assign(new Error('backup is busy'), { code: 'EBUSY' }))
      : null
    expect(await s.rb.restore(j.id, 'user')).toMatchObject({ ok: true, records, job: { phase: 'restored' } })
    expect(JSON.parse(await readFile(join(jobDir, 'job.json'), 'utf8'))).not.toHaveProperty('txn')
    expect(await addonFolderDigest(s.dir)).toBe(j.installedDigest)
    expect(await addonFolderDigest(backup)).toBe(j.installedDigest)
    const restarted = createAddonRebase(s.deps)
    expect((await restarted.list()).find((job) => job.id === j.id)).toMatchObject({ phase: 'restored' })
    expect(await restarted.swapped()).not.toHaveProperty('review-boost')
  })
  it('rolls back a failed development swap without replacing the locked unchanged file, then allows retry', async () => {
    const s = await setup({ dev: true })
    const j = await ready(s)
    const locked = join(s.dir, 'main.js')
    fsHook.rename = (_from, to) => to === locked
      ? Promise.reject(Object.assign(new Error('file is in use'), { code: 'EPERM' }))
      : null
    expect(await s.rb.swap(j.id)).toMatchObject({ ok: false, code: 'io', job: { phase: 'ready' } })
    expect((await s.rb.list()).find((job) => job.id === j.id)).not.toHaveProperty('txn')
    expect((await readdir(s.dir, { recursive: true })).some((name) => name.endsWith('.tmp'))).toBe(false)
    expect(await projectTreeDigest(s.dir, ['.git', 'node_modules', '.forsion'])).toBe(j.installedDigest)
    fsHook.rename = null
    expect(await s.rb.swap(j.id)).toMatchObject({ ok: true, job: { phase: 'swapped' } })
  })
  it('restores a long filename on a failed development swap and on a later user rollback', async () => {
    const filename = 'a'.repeat(250) + '.txt'
    const s = await setup({ dev: true, addon: { extra: { [filename]: 'original' } } })
    const j = await started(s)
    await HONEST(j)
    await rm(join(j.copyDir, filename))
    expect(await s.rb.verify(j.id, null)).toMatchObject({ phase: 'ready' })
    fsHook.rename = (_from, to) => to === join(s.dir, 'main.js')
      ? Promise.reject(Object.assign(new Error('file is in use'), { code: 'EPERM' }))
      : null
    expect(await s.rb.swap(j.id)).toMatchObject({ ok: false, code: 'io' })
    expect(await readFile(join(s.dir, filename), 'utf8')).toBe('original')
    expect(await projectTreeDigest(s.dir)).toBe(j.installedDigest)
    fsHook.rename = null
    expect(await s.rb.swap(j.id)).toMatchObject({ ok: true })
    expect(await readdir(s.dir)).not.toContain(filename)
    expect(await s.rb.restore(j.id, 'user')).toMatchObject({ ok: true })
    expect(await projectTreeDigest(s.dir)).toBe(j.installedDigest)
  })
  it('a busy stage cannot turn a verified development swap into a reported failure', async () => {
    const s = await setup({ dev: true })
    const j = await ready(s)
    const jobDir = join(s.home, 'addon-rebase', j.id)
    const stage = join(jobDir, 'stage')
    let removals = 0
    fsHook.rm = (path) => path === stage && ++removals === 2
      ? Promise.reject(Object.assign(new Error('stage is busy'), { code: 'EBUSY' }))
      : null
    expect(await s.rb.swap(j.id)).toMatchObject({ ok: true, job: { phase: 'swapped' } })
    expect(removals).toBe(2)
    expect(await projectTreeDigest(s.dir)).toBe(j.verify!.copyDigest)
    expect(JSON.parse(await readFile(join(jobDir, 'job.json'), 'utf8'))).not.toHaveProperty('txn')
    expect(await s.rb.restore(j.id, 'user')).toMatchObject({ ok: true })
    expect(await projectTreeDigest(s.dir)).toBe(j.installedDigest)
  })
  it('keeps the development backup across a restart when a changed file is still locked', async () => {
    const s = await setup({ dev: true })
    const j = await ready(s)
    const jobDir = join(s.home, 'addon-rebase', j.id)
    const backup = join(jobDir, 'backup')
    const journal = join(jobDir, 'job.json')
    const locked = join(s.dir, 'main.js')
    const skip = ['.git', 'node_modules', '.forsion']
    await copyTreeStrict(s.dir, backup, skip)
    const txn = { op: 'swap', at: Date.now() }
    await writeFile(journal, JSON.stringify({ ...j, txn }))
    await cp(join(j.copyDir, 'main.js'), locked)
    fsHook.rename = (_from, to) => to === locked
      ? Promise.reject(Object.assign(new Error('file is in use'), { code: 'EPERM' }))
      : null
    const restarted = createAddonRebase(s.deps)
    await restarted.ready()
    expect(JSON.parse(await readFile(journal, 'utf8'))).toMatchObject({ txn })
    expect(await projectTreeDigest(backup, skip)).toBe(j.installedDigest)
    expect((await readdir(s.dir, { recursive: true })).some((name) => name.endsWith('.tmp'))).toBe(false)
    fsHook.rename = null
    await createAddonRebase(s.deps).ready()
    expect(await projectTreeDigest(s.dir, skip)).toBe(j.installedDigest)
    expect(JSON.parse(await readFile(journal, 'utf8'))).not.toHaveProperty('txn')
  })
  it('已过期:点换上时装着的那份 / 副本变了 → expired、什么都没换;负对照:没变就换上', async () => {
    for (const what of ['installed', 'copy'] as const) {
      const s = await setup()
      const j = await ready(s)
      await put(what === 'installed' ? s.dir : j.copyDir, { 'late.txt': 'x' })
      const before = await addonFolderDigest(s.dir)
      const r = await s.rb.swap(j.id)
      expect(r).toMatchObject({ ok: false, code: 'expired' })
      expect(await addonFolderDigest(s.dir)).toBe(before)
    }
  })
  it('没核过的作业(running / failed)换不上', async () => {
    const s = await setup()
    const j = await started(s)
    expect(await s.rb.swap(j.id)).toMatchObject({ ok: false, code: 'not-ready' })
    const f = await s.rb.verify(j.id, null) as RebaseJob
    expect(f.phase).toBe('failed')
    expect(await s.rb.swap(j.id)).toMatchObject({ ok: false, code: 'not-ready' })
  })
  it('渲染层报不出 ready / swapped(只收 running / waiting-approval / failed / interrupted)', async () => {
    const s = await setup()
    const j = await started(s)
    expect((await s.rb.report(j.id, { phase: 'ready' }))?.phase).toBe('running')
    expect((await s.rb.report(j.id, { phase: 'swapped' }))?.phase).toBe('running')
    expect(await s.rb.swap(j.id)).toMatchObject({ ok: false, code: 'not-ready' })
    expect((await s.rb.report(j.id, { phase: 'failed', failure: { code: 'cannot', tangu: 'no feature' } }))?.phase).toBe('failed')
  })
  it('商店来的:文件夹名、包 id 不变;记下原商店版本和包摘要;徽标自愈(回到原样 / 被商店新版换掉 → 没了;算不出来 → 留着)', async () => {
    const folder = 'market-0f8f3c1e-2d4b-4c6a-9b1e-7a2f5d3c4b1a'
    const s = await setup({ folder })
    const j = await ready(s)
    const original = await addonFolderDigest(s.dir)
    expect((await s.rb.swap(j.id)).ok).toBe(true)
    expect(await readdir(s.plugins)).toContain(folder)
    expect(JSON.parse(await readFile(join(s.dir, 'manifest.json'), 'utf8')).id).toBe('review-boost')
    const info = (await s.rb.swapped())[folder]
    expect(info).toMatchObject({ kind: 'market', adapted: true, storeOrigin: { version: '1.0.0', digest: original } })
    // 算不出来(多了一个链接)→ 留着
    await addDigestLink(join(s.dir, 'link'), join(s.dir, 'main.js'))
    expect((await s.rb.swapped())[folder].adapted).toBe(true)
    await rm(join(s.dir, 'link'))
    // 商店新版盖上来 → 没了,也不再能「退回适配前」(不会盖掉新版)
    await put(s.dir, { 'manifest.json': JSON.stringify({ id: 'review-boost', name: 'Review boost', version: '1.1.0', apiVersion: 2, extends: { id: BASE.id } }) })
    expect((await s.rb.swapped())[folder]).toMatchObject({ adapted: false, canRestore: false })
    expect(await s.rb.restore(j.id, 'user')).toMatchObject({ ok: false, code: 'changed' })
  })
  it('开发副本:逐文件换,.git / node_modules 不碰;换回原样', async () => {
    const s = await setup({ dev: true })
    const j = await ready(s)
    const before = await projectTreeDigest(s.dir, ['.git', 'node_modules', '.forsion'])
    expect((await s.rb.swap(j.id)).ok).toBe(true)
    expect(await readFile(join(s.dir, '.git', 'HEAD'), 'utf8')).toBe('ref: main')
    expect(await readFile(join(s.dir, 'node_modules', 'x', 'index.js'), 'utf8')).toBe('dep')
    expect(await readFile(join(s.dir, 'main.js'), 'utf8')).toContain('v2')
    expect((await s.rb.restore(j.id, 'post-check', 'mismatch after swap'))).toMatchObject({ ok: true, job: { phase: 'restored', failure: { code: 'post-check', detail: 'mismatch after swap' } } })
    expect(await projectTreeDigest(s.dir, ['.git', 'node_modules', '.forsion'])).toBe(before)
  })
  it(`留底每个拓展只留最近 ${REBASE_KEEP_SWAPS} 次;清掉的那次退不回去`, async () => {
    const s = await setup()
    const ids: string[] = []
    for (let i = 0; i < REBASE_KEEP_SWAPS + 1; i++) {
      const j = await started(s)
      await HONEST(j)
      await put(j.copyDir, { [`round${i}.txt`]: String(i) })
      const v = await s.rb.verify(j.id, null) as RebaseJob
      const r = await s.rb.swap(v.id)
      expect({ i, ok: r.ok, detail: (r as { job?: RebaseJob }).job?.failure }).toMatchObject({ i, ok: true })
      ids.push(v.id)
    }
    const jobs = await s.rb.list()
    expect(jobs.find((x) => x.id === ids[0])?.swap?.backupPruned).toBe(true)
    expect(jobs.filter((x) => x.phase === 'swapped' && !x.swap?.backupPruned).length).toBe(REBASE_KEEP_SWAPS)
  })
  it('「不要」删副本;换上了的不走「不要」', async () => {
    const s = await setup()
    const j = await ready(s)
    expect((await s.rb.dismiss(j.id)).ok).toBe(true)
    expect(await readdir(join(s.home, 'addon-rebase', j.id))).toEqual(['job.json'])
    const k = await ready(s)
    await s.rb.swap(k.id)
    expect((await s.rb.dismiss(k.id)).ok).toBe(false)
  })
  it('记录原文只收这个拓展的那几种 key,逐字(foo 的不带上 foobar 的)', () => {
    expect(sanitizeRebaseRecords({
      'forsion.pluginAddons.hold.a': 'x', 'forsion.pluginAddons.hold.b': 'y', 'amadeus.secret': 'z', 'forsion.pluginAddons.samples.v1.a': null,
      'forsion.pluginAddons.hold.ab': 'other', 'forsion.pluginAddons.dataOk.v1.a~market-1': '{}', 'forsion.pluginAddons.dataOk.v1.ab~x': '{}', 'forsion.pluginAddons.checked.v1.a': '{}',
      'forsion.pluginAddons.checked.v1.a~notes': null, 'forsion.pluginAddons.checked.v1.ab~notes': 'other',
    }, 'a')).toEqual({ 'forsion.pluginAddons.hold.a': 'x', 'forsion.pluginAddons.samples.v1.a': null, 'forsion.pluginAddons.dataOk.v1.a~market-1': '{}',
      'forsion.pluginAddons.checked.v1.a': '{}', 'forsion.pluginAddons.checked.v1.a~notes': null })
    expect(sanitizeRebaseRecords('nope', 'a')).toBeNull()
    expect(sanitizeRebaseRecords({ 'forsion.pluginAddons.checked.v1.a': 'x'.repeat(512 * 1024) }, 'a')).toBeNull()
  })
})

describe('中途评审(Codex 12-11)之后补的几道', () => {
  async function ready(s: Awaited<ReturnType<typeof setup>>): Promise<RebaseJob> {
    const j = await started(s)
    await HONEST(j)
    const v = await s.rb.verify(j.id, null) as RebaseJob
    expect(v.phase).toBe('ready')
    return v
  }
  const jobFile = (s: { home: string }, id: string): string => join(s.home, 'addon-rebase', id, 'job.json')
  it('换上做到一半进程没了(装着的那份已挪进留底):下次载入挪回原位;负对照:没有记号就不动(原位照样空着)', async () => {
    for (const marked of [true, false]) {
      const s = await setup()
      const j = await ready(s)
      const before = await addonFolderDigest(s.dir)
      const { rename } = await import('node:fs/promises')
      await rename(s.dir, join(s.home, 'addon-rebase', j.id, 'backup'))
      const raw = JSON.parse(await readFile(jobFile(s, j.id), 'utf8'))
      if (marked) raw.txn = { op: 'swap', at: Date.now() }
      await writeFile(jobFile(s, j.id), JSON.stringify(raw))
      const again = createAddonRebase(s.deps)
      const listed = (await again.list()).find((x) => x.id === j.id)!
      if (marked) {
        expect(await addonFolderDigest(s.dir)).toBe(before)
        expect(listed.txn).toBeUndefined()
      } else {
        expect(await addonFolderDigest(s.dir)).toBeUndefined()
      }
      // 「核过了」不跨重启:重新核
      expect(listed.phase).toBe('running')
    }
  })
  it('留底残了不拿它换回;负对照:留底完整就换回', async () => {
    const s = await setup()
    const j = await ready(s)
    expect((await s.rb.swap(j.id)).ok).toBe(true)
    await rm(join(s.home, 'addon-rebase', j.id, 'backup', 'main.js'))
    const r = await s.rb.restore(j.id, 'user')
    expect(r).toMatchObject({ ok: false, code: 'no-backup' })
    expect(await addonFolderDigest(s.dir)).toBe(j.verify!.copyDigest)
  })
  it('开发副本:授权撤了 / 根换了就不换(source);负对照见上面那条开发副本的换上', async () => {
    const s = await setup({ dev: true })
    const j = await ready(s)
    s.deps.devRootOf = async () => null
    expect(await s.rb.swap(j.id)).toMatchObject({ ok: false, code: 'source' })
    expect(await readFile(join(s.dir, 'main.js'), 'utf8')).not.toContain('v2')
  })
  it('开发副本:只改了大小写的文件名(Helper.js → helper.js)换上后是新名字、新内容', async () => {
    const s = await setup({ dev: true, addon: { extra: { 'Helper.js': 'old' } } })
    const j = await started(s)
    await HONEST(j)
    await rm(join(j.copyDir, 'Helper.js'))
    await put(j.copyDir, { 'helper.js': 'new' })
    const v = await s.rb.verify(j.id, null) as RebaseJob
    expect(v.phase).toBe('ready')
    expect((await s.rb.swap(j.id)).ok).toBe(true)
    const names = await readdir(s.dir)
    expect(names).toContain('helper.js')
    expect(names).not.toContain('Helper.js')
    expect(await readFile(join(s.dir, 'helper.js'), 'utf8')).toBe('new')
    expect(await projectTreeDigest(s.dir, ['.git', 'node_modules', '.forsion'])).toBe(v.verify!.copyDigest)
  })
  it('核对排队时副本又被改了 → copy-changed,没有换上;负对照:没改就 ready', async () => {
    const s = await setup()
    const j = await started(s)
    await HONEST(j)
    let once = false
    const wipe = s.deps.sandbox.wipe
    ;(s.deps.sandbox as { wipe: typeof wipe }).wipe = async (id: string) => {
      if (!once && id === 'review-boost') { once = true; await put(j.copyDir, { 'sneaky.txt': 'x' }) }
      return wipe(id)
    }
    const v = await s.rb.verify(j.id, null) as RebaseJob
    expect(v.verify?.problems.map((p) => p.key)).toContain('copy-changed')
    expect(v.phase).toBe('failed')
  })
})

describe('交付前评审(Codex 12-11 第二轮)之后补的几道', () => {
  async function ready(s: Awaited<ReturnType<typeof setup>>, edit: (j: RebaseJob) => Promise<void> = HONEST): Promise<RebaseJob> {
    const j = await started(s)
    await edit(j)
    const v = await s.rb.verify(j.id, null) as RebaseJob
    if (v.phase !== 'ready') throw new Error(JSON.stringify({ phase: v.phase, problems: v.verify?.problems, failure: v.failure }))
    return v
  }
  const jobFile = (s: { home: string }, id: string): string => join(s.home, 'addon-rebase', id, 'job.json')
  const DEV_SKIP = ['.git', 'node_modules', '.forsion']
  it('开发副本:文件 assets 换成文件夹 assets/icon.png,换上再换回都逐字节对得上(负对照:换上那一步确实变成了文件夹)', async () => {
    const s = await setup({ dev: true, addon: { extra: { assets: 'a file' } } })
    const before = await projectTreeDigest(s.dir, DEV_SKIP)
    const j = await ready(s, async (x) => { await HONEST(x); await rm(join(x.copyDir, 'assets')); await put(x.copyDir, { 'assets/icon.png': 'png' }) })
    expect((await s.rb.swap(j.id)).ok).toBe(true)
    expect((await lstat(join(s.dir, 'assets'))).isDirectory()).toBe(true)
    expect(await projectTreeDigest(s.dir, DEV_SKIP)).toBe(j.verify!.copyDigest)
    expect(await s.rb.restore(j.id, 'user')).toMatchObject({ ok: true })
    expect((await lstat(join(s.dir, 'assets'))).isFile()).toBe(true)
    expect(await projectTreeDigest(s.dir, DEV_SKIP)).toBe(before)
  })
  it('开发副本:只改了大小写的文件夹名(Lib/ → lib/)换上后是新写法', async () => {
    const s = await setup({ dev: true, addon: { extra: { 'Lib/util.js': 'old' } } })
    const j = await ready(s, async (x) => { await HONEST(x); await rm(join(x.copyDir, 'Lib'), { recursive: true }); await put(x.copyDir, { 'lib/util.js': 'new' }) })
    expect((await s.rb.swap(j.id)).ok).toBe(true)
    const names = await readdir(s.dir)
    expect(names).toContain('lib')
    expect(names).not.toContain('Lib')
    expect(await projectTreeDigest(s.dir, DEV_SKIP)).toBe(j.verify!.copyDigest)
  })
  it('收拾前先核落点:job.json 被改成指向别处 → 一个字节不写、记号留着;负对照:原样的记号照常收拾', async () => {
    for (const forged of [true, false]) {
      const s = await setup()
      const j = await ready(s)
      const elsewhere = await mkdtemp(join(tmpdir(), 'rebase-elsewhere-')); tmp.push(elsewhere)
      const { rename } = await import('node:fs/promises')
      await rename(s.dir, join(s.home, 'addon-rebase', j.id, 'backup'))
      const raw = JSON.parse(await readFile(jobFile(s, j.id), 'utf8'))
      raw.txn = { op: 'swap', at: Date.now() }
      if (forged) { await rm(elsewhere, { recursive: true }); raw.source.dir = elsewhere }
      await writeFile(jobFile(s, j.id), JSON.stringify(raw))
      const listed = (await createAddonRebase(s.deps).list()).find((x) => x.id === j.id)!
      if (forged) {
        expect(await addonFolderDigest(elsewhere)).toBeUndefined()
        expect(listed.txn).toBeDefined()
      } else {
        expect(await addonFolderDigest(s.dir)).toBe(j.installedDigest)
        expect(listed.txn).toBeUndefined()
      }
    }
  })
  it('收拾时要挪回去的那份残了 → 不挪、记号留着;负对照见上(完整就挪回)', async () => {
    const s = await setup()
    const j = await ready(s)
    const { rename } = await import('node:fs/promises')
    const backup = join(s.home, 'addon-rebase', j.id, 'backup')
    await rename(s.dir, backup)
    await rm(join(backup, 'main.js'))
    const raw = JSON.parse(await readFile(jobFile(s, j.id), 'utf8'))
    raw.txn = { op: 'swap', at: Date.now() }
    await writeFile(jobFile(s, j.id), JSON.stringify(raw))
    const listed = (await createAddonRebase(s.deps).list()).find((x) => x.id === j.id)!
    expect(await addonFolderDigest(s.dir)).toBeUndefined()
    expect(listed.txn).toBeDefined()
  })
  it('重启前核过的:标成 reverify(渲染层直接重核、不算超时),重核一遍又是 ready、记号清掉', async () => {
    const s = await setup()
    const j = await ready(s)
    const again = createAddonRebase(s.deps)
    const listed = (await again.list()).find((x) => x.id === j.id)!
    expect(listed).toMatchObject({ phase: 'running', reverify: true })
    const v = await again.verify(j.id, null) as RebaseJob
    expect(v.phase).toBe('ready')
    expect(v.reverify).toBeUndefined()
  })
})

describe('商店同版本重装留底(商店那一侧第 1 件,12-11)', () => {
  const FOLDER = 'market-0f8f3c1e-2d4b-4c6a-9b1e-7a2f5d3c4b1a'
  const HOLD = `forsion.pluginAddons.hold.${FOLDER}`
  /** 商店的包 = 换上之前装着的那份(同版本,同字节)。 */
  const STORE = addonFiles()
  const extractStore = (files: Record<string, string> = STORE) => async (dir: string): Promise<void> => { await put(dir, files) }
  const req = (over: Partial<StoreReinstallRequest> = {}): StoreReinstallRequest => ({ folder: FOLDER, addonId: FOLDER, packageId: 'review-boost', name: 'Review boost', version: '1.0.0', extract: extractStore(), ...over })
  /** 商店来的拓展在本机换上了适配的那份(副本另多一个文件)。 */
  async function adapted(deps: Partial<AddonRebaseDeps> = {}) {
    const s0 = await setup({ folder: FOLDER })
    const s = { ...s0, deps: { ...s0.deps, ...deps }, rb: createAddonRebase({ ...s0.deps, ...deps }) }
    const j = await started(s)
    await HONEST(j)
    await put(j.copyDir, { 'adapted-extra.js': 'only in the adapted copy' })
    const v = await s.rb.verify(j.id, null) as RebaseJob
    expect(v.phase).toBe('ready')
    const r = await s.rb.swap(v.id, { [HOLD]: 'before-swap' })
    expect(r.ok).toBe(true)
    return { ...s, j: v, storeDigest: await addonFolderDigest(join(s.home, 'addon-rebase', v.id, 'backup')) }
  }
  const dots = async (plugins: string): Promise<string[]> => (await readdir(plugins)).filter((n) => n.startsWith('.'))
  /** 商店重装解到一半「进程没了」:extract 写了一半就停住、永不返回(收尾那段轮不到),返回暂存目录。之后另起一个实例当下次启动。 */
  const crashMidExtract = async (rb: ReturnType<typeof createAddonRebase>): Promise<string> => {
    let stage = ''
    let reached: () => void = () => {}
    const halfway = new Promise<void>((resolve) => { reached = resolve })
    void rb.storeReinstall(req({ extract: async (dir) => { stage = dir; await put(dir, { 'main.js': 'half' }); reached(); await new Promise(() => {}) } })).catch(() => {})
    await halfway
    expect((await lstat(stage)).isDirectory()).toBe(true)
    return stage
  }

  it('有记录:装着的(适配的)那份进留底、目录整个换成商店的包(多出来的文件没了)、摘要 = 商店包;「本机适配过」灭;退回重装前 = 适配的那份回来、标记重新亮', async () => {
    const s = await adapted()
    expect(await s.rb.storeRecord(FOLDER)).toBe('adapted')
    const r = await s.rb.storeReinstall(req({ records: { [HOLD]: 'adapted-state' } }))
    expect(r).toMatchObject({ kept: true, adapted: true, records: { [HOLD]: 'before-swap' } }) // 换上前的记录交回去写
    if (!r.kept) throw new Error('not kept')
    expect(await addonFolderDigest(s.dir)).toBe(s.storeDigest)
    await expect(lstat(join(s.dir, 'adapted-extra.js'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await addonFolderDigest(join(s.home, 'addon-rebase', r.jobId, 'backup'))).toBe(s.j.verify!.copyDigest)
    expect(await dots(s.plugins)).toEqual([]) // 没留临时目录
    const sw = (await s.rb.swapped())[FOLDER]
    expect(sw).toMatchObject({ jobId: r.jobId, adapted: false, canRestore: true, reinstalled: true })
    expect(sw.storeOrigin).toBeUndefined()
    const job = (await s.rb.list()).find((x) => x.id === r.jobId)!
    expect(job).toMatchObject({ phase: 'swapped', origin: 'store-reinstall', installedDigest: s.j.verify!.copyDigest })
    expect(job.swap?.storeOrigin).toBeUndefined()
    // 退回重装前 = 这条作业的 restore:适配的那份回来,本机记录交回重装那一刻的原文
    const back = await s.rb.restore(r.jobId, 'user')
    expect(back).toMatchObject({ ok: true, records: { [HOLD]: 'adapted-state' } })
    expect(await addonFolderDigest(s.dir)).toBe(s.j.verify!.copyDigest)
    expect(await s.rb.storeRecord(FOLDER)).toBe('adapted')
    expect((await s.rb.swapped())[FOLDER]).toMatchObject({ jobId: s.j.id, adapted: true, canRestore: true, storeOrigin: { version: '1.0.0' } })
    // 再「退回适配前」照旧能走
    expect((await s.rb.restore(s.j.id, 'user')).ok).toBe(true)
    expect(await addonFolderDigest(s.dir)).toBe(s.storeDigest)
  })
  it('接上商店写目录那一步(writeStorePlugin × 真作业记录 × 真 zip):留底 + 目录干净 + 摘要 = 商店包;负对照:今天那一行原地解压 → 多出来的文件还在、没留底', async () => {
    for (const fixed of [true, false]) {
      const s = await adapted()
      const zip = new JSZip()
      for (const [n, t] of Object.entries(STORE)) zip.file(n, t)
      const buf = Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }))
      const n0 = (await s.rb.list()).length
      if (fixed) await writeStorePlugin({ buf, dest: s.dir, slug: FOLDER, keepBefore: async () => {}, rebase: s.rb, isBuiltin: () => false })
      else await installMarketZip(buf, s.dir, ['manifest.json'])
      const clean = (await addonFolderDigest(s.dir)) === s.storeDigest
      const kept = (await s.rb.list()).length === n0 + 1
      expect({ fixed, clean, kept, extra: await lstat(join(s.dir, 'adapted-extra.js')).then(() => true, () => false) }).toEqual({ fixed, clean: fixed, kept: fixed, extra: !fixed })
    }
  })
  it('装着的已经就是商店那份(同摘要):什么都不动、不留作业', async () => {
    const s = await adapted()
    expect((await s.rb.restore(s.j.id, 'user')).ok).toBe(true)
    const n = (await s.rb.list()).length
    expect(await s.rb.storeReinstall(req())).toEqual({ kept: false })
    expect((await s.rb.list()).length).toBe(n)
    expect(await dots(s.plugins)).toEqual([])
  })
  it('没换上过 = no;根目录不在 = no;job.json 解析不了 / 根目录读不了 = unknown(读失败 ≠ 空)', async () => {
    const s = await setup({ folder: FOLDER })
    const fresh = async (): Promise<string> => { const rb = createAddonRebase(s.deps); await rb.ready(); return rb.storeRecord(FOLDER) }
    await expect(s.rb.storeRecord(FOLDER)).rejects.toThrow(/ready/) // 在文件夹锁里头一次载入会和载入时的收拾互等:先 ready()
    expect(await fresh()).toBe('no')
    await mkdir(join(s.home, 'addon-rebase', '0123456789abcdef'), { recursive: true })
    await writeFile(join(s.home, 'addon-rebase', '0123456789abcdef', 'job.json'), '{ not json')
    expect(await fresh()).toBe('unknown')
    await writeFile(join(s.home, 'addon-rebase', '0123456789abcdef', 'job.json'), JSON.stringify({ v: 2, id: '0123456789abcdef' }))
    expect(await fresh()).toBe('unknown') // 新版本写的(降级后):也不知道
    // 只是个空目录(开始时拷到一半):不算作业,也不算读不出
    await rm(join(s.home, 'addon-rebase', '0123456789abcdef', 'job.json'))
    expect(await fresh()).toBe('no')
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const { chmod } = await import('node:fs/promises')
      await chmod(join(s.home, 'addon-rebase'), 0o000)
      try { expect(await fresh()).toBe('unknown') } finally { await chmod(join(s.home, 'addon-rebase'), 0o755) }
    }
  })
  it('有换上过、文件夹却不是那份副本(手改了 / 商店新版)= yes,不是 adapted', async () => {
    const s = await adapted()
    await put(s.dir, { 'hand.js': 'x' })
    expect(await s.rb.storeRecord(FOLDER)).toBe('yes')
  })
  it('回退到了适配的那版(文件夹又是更早那次换上的副本):认那一条 —「本机适配过」和「退回适配前」回来', async () => {
    const s = await adapted()
    const r = await s.rb.storeReinstall(req())
    if (!r.kept) throw new Error('not kept')
    expect((await s.rb.swapped())[FOLDER]).toMatchObject({ jobId: r.jobId, reinstalled: true })
    // 模拟从版本库回退到适配的那版:文件夹 = 那次换上的副本
    await rm(s.dir, { recursive: true }); await copyTreeStrict(s.j.copyDir, s.dir)
    expect((await s.rb.swapped())[FOLDER]).toMatchObject({ jobId: s.j.id, adapted: true, canRestore: true })
  })
  // 返修 E(R1 P0-3,12-12):以前载入时按名字删插件目录里的 `.X.reinstall-xxxxxxxx`(开关关着也删),用户手工留的同名备份会被整个删掉。
  // 现在只删这里登记过的暂存目录(建之前登记、删完才撤)。负对照:改回按名字扫 → 手工留的那两份被删、这条红。
  it('载入时只删登记过的暂存目录(解压到一半进程没了留下的那个);名字一样、没登记的(手工留的备份)不碰,开关开着关着都一样(R1 P0-3)', async () => {
    for (const on of [true, false]) {
      const s = await setup({ folder: FOLDER })
      const handMade = [`.${FOLDER}.reinstall-12345678`, `.${FOLDER}.rebase-0a1b2c3d`]
      for (const n of handMade) await put(join(s.plugins, n), { 'notes.md': 'mine' })
      await s.rb.ready()
      const stage = await crashMidExtract(s.rb)
      const next = createAddonRebase({ ...s.deps, addonsEnabled: () => on })
      await next.ready()
      await expect(lstat(stage)).rejects.toMatchObject({ code: 'ENOENT' })
      for (const n of handMade) expect({ on, n, text: await readFile(join(s.plugins, n, 'notes.md'), 'utf8') }).toEqual({ on, n, text: 'mine' })
    }
  })
  // 返修 E 第二轮(10a):走真的换上 / 换回(replaceDir),不手造登记。暂存目录挪进原位那一步看 .stages:登记在;做完登记和目录都不留。
  // 换到一半进程没了(挪进原位那一步永不返回)→ 下次载入(开关关着)删掉暂存目录、撤登记,装着的那份挪回原位。
  // 负对照:replaceDir 不登记 → registered 为 false(红);释放时不撤登记 → marks 不空(红)。
  it('换上 / 换回的暂存目录走同一套登记:挪进原位那一刻登记在、做完不留;换到一半进程没了 → 下次载入删掉、原位挪回(R1 P0-3)', async () => {
    for (const op of ['swap', 'restore'] as const) {
      for (const crash of [false, true]) {
        const s = await setup({ folder: FOLDER })
        const j0 = await started(s); await HONEST(j0)
        const v = await s.rb.verify(j0.id, null) as RebaseJob
        if (op === 'restore') expect((await s.rb.swap(v.id, null)).ok).toBe(true)
        const live = await addonFolderDigest(s.dir)
        const stages = join(s.home, 'addon-rebase', '.stages')
        let stage = '', checked = false, registered = false
        fsHook.rename = (from, to) => {
          if (!/\.rebase-[0-9a-f]{8}$/.test(from)) return null
          stage = from
          return (async () => {
            registered = (await readdir(stages).catch(() => [] as string[])).includes(basename(from))
            checked = true
            if (crash) return never()
            await fsHook.real!(from, to)
          })()
        }
        const run = op === 'swap' ? s.rb.swap(v.id, null) : s.rb.restore(v.id, 'user')
        if (crash) { void run.catch(() => {}); await vi.waitFor(() => { if (!checked) throw new Error('not yet') }) }
        else expect((await run).ok).toBe(true)
        fsHook.rename = null
        expect({ op, crash, registered }).toEqual({ op, crash, registered: true })
        if (crash) {
          expect((await lstat(stage)).isDirectory()).toBe(true) // 进程没了:暂存目录还在
          await createAddonRebase({ ...s.deps, addonsEnabled: () => false }).ready()
          expect({ op, back: await addonFolderDigest(s.dir) }).toEqual({ op, back: live }) // 装着的那份挪回原位
        }
        expect({ op, crash, dots: await dots(s.plugins), marks: await readdir(stages) }).toEqual({ op, crash, dots: [], marks: [] })
      }
    }
  })
  // 返修 E 第二轮第 1 条:登记只认当初建的那个目录(建的时候记下它是哪个)。崩溃留下登记后,同名位置换成了别的目录 ——
  // 从备份恢复进来的、或整个插件根换了一个 —— 只撤登记、不碰它(开关关着也一样)。负对照:只按名字认 → 两份都被整个删掉(红)。
  it('崩溃留下登记后,同名位置换成了别的目录(恢复的备份 / 换了插件根):只撤登记、目录不碰(R1 P0-3 返修)', async () => {
    for (const how of ['restored', 'new-root'] as const) {
      const s = await setup({ folder: FOLDER })
      await s.rb.ready()
      const stage = await crashMidExtract(s.rb)
      if (how === 'restored') {
        const other = join(s.home, 'restored-from-backup')
        await put(other, { 'notes.md': 'mine' }) // 和暂存目录同时在时建的:不会是同一个目录
        await rm(stage, { recursive: true }); await rename(other, stage)
      } else {
        await rename(s.plugins, `${s.plugins}.before`)
        await cp(`${s.plugins}.before`, s.plugins, { recursive: true })
        await put(stage, { 'notes.md': 'mine' })
      }
      await createAddonRebase({ ...s.deps, addonsEnabled: () => false }).ready()
      expect({ how, text: await readFile(join(stage, 'notes.md'), 'utf8').catch((e) => e.code) }).toEqual({ how, text: 'mine' })
      expect({ how, marks: await readdir(join(s.home, 'addon-rebase', '.stages')) }).toEqual({ how, marks: [] })
    }
  })
  // 返修 E 第二轮第 7 条:插件根暂时不在(外接卷没挂上,realpath ENOENT)= 不知道,登记留着;挂回来后下次载入照样删。
  // 负对照:当「插件根没有」撤掉登记 → 挂回来后暂存目录没人管(红)。
  it('插件根暂时不在(外接卷没挂上):登记留着;挂回来后下次载入照样删(R1 P0-3 返修)', async () => {
    const s = await setup({ folder: FOLDER })
    await s.rb.ready()
    const stage = await crashMidExtract(s.rb)
    await rename(s.plugins, `${s.plugins}.unmounted`)
    await createAddonRebase(s.deps).ready()
    expect((await readdir(join(s.home, 'addon-rebase', '.stages'))).length).toBe(1)
    await rename(`${s.plugins}.unmounted`, s.plugins)
    await createAddonRebase(s.deps).ready()
    await expect(lstat(stage)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readdir(join(s.home, 'addon-rebase', '.stages'))).toEqual([])
  })
  it('没记录也能留(记录读不全时商店那边照样调):留底在、能退回', async () => {
    const s = await setup({ folder: FOLDER })
    await put(s.dir, { 'hand-edit.js': 'x' })
    const before = await addonFolderDigest(s.dir)
    await s.rb.ready()
    const r = await s.rb.storeReinstall(req())
    if (!r.kept) throw new Error('not kept')
    expect(r.records).toBeNull() // 不是哪次换上的副本:不动记录
    expect(r.adapted).toBe(false) // 提示说「重装前那份」,不说「本机适配过的那份」
    await expect(lstat(join(s.dir, 'hand-edit.js'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await s.rb.restore(r.jobId, 'user')).ok).toBe(true)
    expect(await addonFolderDigest(s.dir)).toBe(before)
  })
  it(`留底槽和换上共用「每个拓展留最近 ${REBASE_KEEP_SWAPS} 次」:第三次时最早那次的底被清`, async () => {
    const s = await adapted()
    const ids = [s.j.id]
    for (let i = 0; i < REBASE_KEEP_SWAPS; i++) {
      await put(s.dir, { [`edit${i}.js`]: String(i) }) // 装着的和商店的包不一样
      await new Promise((r) => setTimeout(r, 5))
      const r = await s.rb.storeReinstall(req())
      if (!r.kept) throw new Error('not kept')
      ids.push(r.jobId)
    }
    const jobs = await s.rb.list()
    const swappedNow = jobs.filter((x) => x.phase === 'swapped')
    expect(swappedNow.map((x) => x.id).sort()).toEqual([...ids].sort())
    expect(jobs.find((x) => x.id === ids[0])?.swap?.backupPruned).toBe(true)
    await expect(lstat(join(s.home, 'addon-rebase', ids[0], 'backup'))).rejects.toMatchObject({ code: 'ENOENT' })
    for (const id of ids.slice(1)) expect((await lstat(join(s.home, 'addon-rebase', id, 'backup'))).isDirectory()).toBe(true)
  })
  it('中途失败:解压到一半出错 / 商店的包认不准 / 装着的认不准 → 目录原样、不留作业、不留临时目录', async () => {
    const s = await adapted()
    const before = await addonFolderDigest(s.dir)
    const n = (await s.rb.list()).length
    const bad: StoreReinstallRequest['extract'][] = [
      async (dir) => { await put(dir, { 'main.js': 'half' }); throw new Error('unzip failed') },
      async (dir) => { await put(dir, { 'main.js': 'no manifest' }) },
    ]
    for (const extract of bad) await expect(s.rb.storeReinstall(req({ extract }))).rejects.toThrow()
    await addDigestLink(join(s.dir, 'link'))
    await expect(s.rb.storeReinstall(req())).rejects.toThrow(/fingerprinted/)
    await rm(join(s.dir, 'link'))
    // 留底槽写不进去(作业目录建不了):报 slot(不是 untouched:商店那边「不知道」时也不回落原地装),目录原样
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const { chmod } = await import('node:fs/promises')
      await chmod(join(s.home, 'addon-rebase'), 0o500)
      try { await expect(s.rb.storeReinstall(req())).rejects.toMatchObject({ code: 'slot' }) } finally { await chmod(join(s.home, 'addon-rebase'), 0o755) }
    }
    expect(await addonFolderDigest(s.dir)).toBe(before)
    expect((await s.rb.list()).length).toBe(n)
    expect(await dots(s.plugins)).toEqual([])
  })
  it('两次 rename 之间进程没了:下次载入先挪回去(原位没了)/ 认下换好的(不带 storeOrigin、不亮标记)', async () => {
    for (const where of ['between', 'after'] as const) {
      const s = await adapted()
      const adaptedDigest = await addonFolderDigest(s.dir)
      // 造一个做到一半的重装作业:txn 落了、装着的那份已经挪进底里
      const r = await s.rb.storeReinstall(req())
      if (!r.kept) throw new Error('not kept')
      const file = join(s.home, 'addon-rebase', r.jobId, 'job.json')
      const raw = JSON.parse(await readFile(file, 'utf8'))
      raw.txn = { op: 'swap', at: Date.now() }; raw.phase = 'dismissed'; delete raw.swap
      await writeFile(file, JSON.stringify(raw))
      if (where === 'between') await rm(s.dir, { recursive: true }) // 商店的包还没挪进来
      const again = createAddonRebase(s.deps)
      const job = (await again.list()).find((x) => x.id === r.jobId)!
      expect(job.txn).toBeUndefined()
      if (where === 'between') {
        expect(await addonFolderDigest(s.dir)).toBe(adaptedDigest)
        expect(job.phase).toBe('dismissed')
        expect(await lstat(join(s.home, 'addon-rebase', r.jobId, 'backup')).then(() => true, () => false)).toBe(false)
      } else {
        expect(job).toMatchObject({ phase: 'swapped', origin: 'store-reinstall' })
        expect(job.swap?.storeOrigin).toBeUndefined()
        expect((await again.swapped())[FOLDER]).toMatchObject({ adapted: false, reinstalled: true, canRestore: true })
      }
    }
  })
  it('两次 rename 之后、原位又被别的换掉(启动时商店换版)才收拾:底是唯一的一份 → 留着(swapped,照留最近 2 次),不当作废 7 天后扫掉', async () => {
    const s = await adapted()
    const r = await s.rb.storeReinstall(req())
    if (!r.kept) throw new Error('not kept')
    const file = join(s.home, 'addon-rebase', r.jobId, 'job.json')
    const raw = JSON.parse(await readFile(file, 'utf8'))
    raw.txn = { op: 'swap', at: Date.now() }; raw.phase = 'dismissed'; delete raw.swap
    await writeFile(file, JSON.stringify(raw))
    await put(s.dir, { 'main.js': 'store 1.1.0' }) // 商店的新版换进来了
    const job = (await createAddonRebase(s.deps).list()).find((x) => x.id === r.jobId)!
    expect(job).toMatchObject({ phase: 'swapped', origin: 'store-reinstall' })
    expect(job.txn).toBeUndefined()
    expect(await addonFolderDigest(join(s.home, 'addon-rebase', r.jobId, 'backup'))).toBe(s.j.verify!.copyDigest)
  })
  it('互斥:重装拿着文件夹的锁时,「退回适配前」等它做完、不盖商店的包;负对照:不共用锁时它当场就换了', async () => {
    for (const shared of [true, false]) {
      const lock = createFolderLock()
      let markRestoreQueued: (key: string) => void = () => {}
      const folderLock: FolderLock = (key, operation) => {
        const pending = lock(key, operation)
        markRestoreQueued(key)
        return pending
      }
      const s = await adapted(shared ? { folderLock } : {})
      const restoreQueued = new Promise<string>((resolve) => { markRestoreQueued = resolve })
      let open: () => void = () => {}
      const gate = new Promise<void>((resolve) => { open = resolve })
      let markExtracting: () => void = () => {}
      const extracting = new Promise<void>((resolve) => { markExtracting = resolve })
      const reinstall = lock(pluginFolderKey(FOLDER), () => s.rb.storeReinstall(req({
        extract: async (dir) => { markExtracting(); await gate; await put(dir, STORE) },
      })))
      await Promise.race([extracting, reinstall.then(() => { throw new Error('reinstall did not reach extraction') })])
      const restore = s.rb.restore(s.j.id, 'user')
      try {
        if (shared) {
          const first = await Promise.race([restoreQueued, restore.then(() => null)])
          expect(first).toBe(pluginFolderKey(FOLDER))
        } else {
          expect(await restore).toMatchObject({ ok: true })
        }
      } finally {
        open()
        await Promise.allSettled([reinstall, restore])
      }
      if (shared) {
        expect(await reinstall).toMatchObject({ kept: true })
        expect(await restore).toMatchObject({ ok: false, code: 'changed' }) // 商店的包已经在了:不盖它
        expect(await addonFolderDigest(s.dir)).toBe(s.storeDigest)
      }
    }
  })
  // ── B1 收尾(12-11 独立评审的 P2)──
  it('记录读不全(unknown)+ 留底槽写不进:商店装(writeStorePlugin × 真作业记录)报错、目录不动、没留作业;负对照:槽写得进就照常留底', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    const { chmod } = await import('node:fs/promises')
    for (const writable of [false, true]) {
      const s = await adapted()
      // 那次换上的作业没了、只剩一份读不出的 job.json(读失败 ≠ 空)→ 新实例载入后是 unknown;装着的是手改过的那份
      await rm(join(s.home, 'addon-rebase', s.j.id), { recursive: true })
      await mkdir(join(s.home, 'addon-rebase', '0123456789abcdef'), { recursive: true })
      await writeFile(join(s.home, 'addon-rebase', '0123456789abcdef', 'job.json'), '{ not json')
      await put(s.dir, { 'hand-edit.js': 'x' })
      const rb2 = createAddonRebase(s.deps); await rb2.ready()
      expect(await rb2.storeRecord(FOLDER)).toBe('unknown')
      const before = await addonFolderDigest(s.dir)
      const zip = new JSZip()
      for (const [n, t] of Object.entries(STORE)) zip.file(n, t)
      const buf = Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }))
      const keeps: boolean[] = []
      if (!writable) await chmod(join(s.home, 'addon-rebase'), 0o500)
      try {
        const run = writeStorePlugin({ buf, dest: s.dir, slug: FOLDER, keepBefore: async (r) => { keeps.push(r) }, rebase: rb2, isBuiltin: () => false })
        if (!writable) {
          await expect(run).rejects.toMatchObject({ code: 'slot' })
          expect(await addonFolderDigest(s.dir)).toBe(before) // 没回落原地解压:手改的那份原样
          expect(keeps).toEqual([])
        } else {
          expect((await run).kept).toBeTruthy()
          expect(await addonFolderDigest(s.dir)).toBe(s.storeDigest)
        }
      } finally { await chmod(join(s.home, 'addon-rebase'), 0o755) }
      expect(await dots(s.plugins)).toEqual([])
    }
  })
  // ── 返修 E(12-12,Codex 补评 R1)──
  // P0-1:以前记录读不全(unknown)时,留底那条路在动目录之前走不通('source' 不是 market- 文件夹 / 'digest' 装着的认不准 /
  // 'untouched' 换到一半挪回去了)就回落原地解压,本机改过的文件被商店的包盖掉。现在不回落:报 install: 失败码、装着的那份一字不动。
  // 负对照:同一份装着的、记录读得全(no)→ 照旧原地解压(说明这条测得出「被盖了」);把回落改回来 → unknown 那两例红。
  it('记录读不全(unknown)+ 留底走不了(不是 market- 文件夹 / 装着的认不准):不回落原地解压,报 install: 失败码、装着的那份一字不动(R1 P0-1);负对照:记录读得全照旧原地解压', async () => {
    const { chmod } = await import('node:fs/promises')
    const canChmod = process.platform !== 'win32' && process.getuid?.() !== 0
    const zip = new JSZip()
    for (const [n, t] of Object.entries(addonFiles())) zip.file(n, t)
    const buf = Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }))
    const cases = [{ folder: 'review-boost', unreadable: false }, ...(canChmod ? [{ folder: FOLDER, unreadable: true }] : [])]
    for (const c of cases) for (const unknown of [true, false]) {
      const s = await setup({ folder: c.folder })
      if (unknown) {
        await mkdir(join(s.home, 'addon-rebase', '0123456789abcdef'), { recursive: true })
        await writeFile(join(s.home, 'addon-rebase', '0123456789abcdef', 'job.json'), '{ not json')
      }
      await put(s.dir, { 'main.js': 'locally edited' })
      const rb = createAddonRebase(s.deps); await rb.ready()
      expect(await rb.storeRecord(c.folder)).toBe(unknown ? 'unknown' : 'no')
      if (c.unreadable) await chmod(join(s.dir, 'main.js'), 0o200) // 写得进、读不出:摘要算不出来
      const keeps: boolean[] = []
      let outcome: unknown
      try {
        outcome = await writeStorePlugin({ buf, dest: s.dir, slug: c.folder, keepBefore: async (r) => { keeps.push(r) }, rebase: rb, isBuiltin: () => false }).then(() => 'installed', (e: Error) => e.message)
      } finally { if (c.unreadable) await chmod(join(s.dir, 'main.js'), 0o644) }
      const main = await readFile(join(s.dir, 'main.js'), 'utf8')
      if (unknown) {
        expect({ c, refused: /^install: the installed copy could not be kept\b/.test(String(outcome)), outcome, keeps, main }).toMatchObject({ c, refused: true, keeps: [], main: 'locally edited' })
      } else {
        expect({ c, outcome, main }).toEqual({ c, outcome: 'installed', main: 'export default { setup() {} }' })
      }
      expect(await dots(s.plugins)).toEqual([])
    }
  })
  // P0-2:同版本重装两次 rename 之后、提交之前进程没了;下次启动时原位和留底的摘要都算不出来(这里用一个链接造)。以前照样清掉 txn、
  // 作业留在 dismissed,7 天后清扫连唯一的留底一起删。现在:不知道 = 不动,txn 与留底都留着、阶段不变;认得出来以后照常收拾。
  // 负对照:recover 里摘要算不出来时照旧往下走、清 txn → 第一条断言就红(往后 16 天那次连作业目录都没了)。
  it('收拾时原位和留底的摘要都算不出来(不知道):txn 与留底都留着、阶段不动,过了 7 天也不被扫掉;认得出来以后照常收拾(R1 P0-2)', async () => {
    const s = await adapted()
    const r = await s.rb.storeReinstall(req())
    if (!r.kept) throw new Error('not kept')
    const jobRoot = join(s.home, 'addon-rebase', r.jobId)
    const file = join(jobRoot, 'job.json')
    const raw = JSON.parse(await readFile(file, 'utf8'))
    raw.txn = { op: 'swap', at: Date.now() }; raw.phase = 'dismissed'; delete raw.swap
    await writeFile(file, JSON.stringify(raw))
    await addDigestLink(join(s.dir, 'odd-link'))
    await addDigestLink(join(jobRoot, 'backup', 'odd-link'))
    const later = (days: number) => createAddonRebase({ ...s.deps, now: () => Date.now() + days * 24 * 3600_000 })
    const first = (await later(8).list()).find((x) => x.id === r.jobId)
    expect({ txn: !!first?.txn, phase: first?.phase }).toEqual({ txn: true, phase: 'dismissed' })
    await later(16).list()
    expect((await lstat(join(jobRoot, 'backup'))).isDirectory()).toBe(true)
    expect(JSON.parse(await readFile(file, 'utf8')).txn).toBeTruthy()
    // 认得出来了:换好的那份 = 商店的包 → 认下(swapped),记号清掉
    await rm(join(s.dir, 'odd-link')); await rm(join(jobRoot, 'backup', 'odd-link'))
    const job = (await createAddonRebase(s.deps).list()).find((x) => x.id === r.jobId)!
    expect(job.txn).toBeUndefined()
    expect(job).toMatchObject({ phase: 'swapped', origin: 'store-reinstall' })
  })
  // 返修 E 第二轮第 3 条(P0-2 补全):普通换上落地之后、记账之前进程没了(job.json 还是 ready + txn);再启动时装着的那份摘要暂时算不出
  // (这里用一个链接造)。收拾延期了,可启动把 ready 作业降回重核时抹掉了 verify(copyDigest),读恢复后认不出换好的那份:记号清掉、
  // 作业成了 running,留底随后能被关掉 / 清掉。现在带记号的作业不降回重核。负对照:照旧降 → 第二次启动后 phase 是 running、copyDigest 没了(红)。
  it('普通换上落地后进程没了、再启动时摘要暂时算不出:不降回重核、不抹 copyDigest;读恢复后认下换好的那份(swapped,留底在)', async () => {
    const s = await setup()
    const j = await started(s); await HONEST(j)
    const v = await s.rb.verify(j.id, null) as RebaseJob
    expect((await s.rb.swap(v.id, null)).ok).toBe(true)
    const file = join(s.home, 'addon-rebase', v.id, 'job.json')
    const raw = JSON.parse(await readFile(file, 'utf8'))
    raw.txn = { op: 'swap', at: Date.now() }; raw.phase = 'ready'; delete raw.swap
    await writeFile(file, JSON.stringify(raw))
    await addDigestLink(join(s.dir, 'odd-link'))
    const second = (await createAddonRebase(s.deps).list()).find((x) => x.id === v.id)!
    expect({ txn: !!second.txn, phase: second.phase, copyDigest: second.verify?.copyDigest }).toEqual({ txn: true, phase: 'ready', copyDigest: v.verify!.copyDigest })
    await rm(join(s.dir, 'odd-link'))
    const third = (await createAddonRebase(s.deps).list()).find((x) => x.id === v.id)!
    expect({ txn: third.txn, phase: third.phase }).toEqual({ txn: undefined, phase: 'swapped' })
    expect(await addonFolderDigest(join(s.home, 'addon-rebase', v.id, 'backup'))).toBe(v.installedDigest)
  })
  // 返修 E 第二轮第 8 条:两次 rename 都成了、最后记账写不进(这里让 job.json 那次 rename 报 EIO)。商店那份其实已经换上、留底在:
  // 按实际报(kept),记号留在盘上,下次载入把账补齐(swapped)。负对照:照旧把错抛出去 → 商店那边报「什么都没换」(红)。
  it('两次 rename 都成了、最后记账写不进:按实际报 —— 商店那份已换上、留底在;下次载入补齐账(返修 E 第 8 条)', async () => {
    const s = await setup({ folder: FOLDER })
    await put(s.dir, { 'hand-edit.js': 'x' })
    const before = await addonFolderDigest(s.dir)
    await s.rb.ready()
    let landed = false
    fsHook.rename = (from, to) => {
      if (/\.reinstall-[0-9a-f]{8}$/.test(from)) { landed = true; return null }
      return landed && basename(to) === 'job.json' ? ioError() : null
    }
    const r = await s.rb.storeReinstall(req()).catch((e: Error) => ({ threw: e.message }))
    fsHook.rename = null
    expect(r).toMatchObject({ kept: true, adapted: false })
    await expect(lstat(join(s.dir, 'hand-edit.js'))).rejects.toMatchObject({ code: 'ENOENT' })
    if (!('kept' in r) || !r.kept) throw new Error('not kept')
    const job = (await createAddonRebase(s.deps).list()).find((x) => x.id === r.jobId)!
    expect({ txn: job.txn, phase: job.phase, origin: job.origin }).toEqual({ txn: undefined, phase: 'swapped', origin: 'store-reinstall' })
    expect(await addonFolderDigest(join(s.home, 'addon-rebase', r.jobId, 'backup'))).toBe(before)
  })
  // 同上第 8 条的另一半:商店的包挪不进原位、装着的那份也挪不回来(两次都 EIO)。以前原样抛出去,记录读不全时商店那边包成「什么都没换」——
  // 其实装着的那份正挪在留底里。现在报 'moved'(不包);下次载入挪回原位。负对照:照旧抛原错 → 消息带 ADDON_KEEP_FAILED(红)。
  it('换不进去、也挪不回来(两次都 EIO):不报「什么都没换」,报装着的那份挪开了、留在作业里;下次载入挪回原位(返修 E 第 8 条)', async () => {
    const s = await setup({ folder: FOLDER })
    await put(s.dir, { 'hand-edit.js': 'x' })
    const before = await addonFolderDigest(s.dir)
    await mkdir(join(s.home, 'addon-rebase', '0123456789abcdef'), { recursive: true })
    await writeFile(join(s.home, 'addon-rebase', '0123456789abcdef', 'job.json'), '{ not json') // 记录读不全(unknown)
    const rb = createAddonRebase(s.deps); await rb.ready()
    const zip = new JSZip()
    for (const [n, t] of Object.entries(STORE)) zip.file(n, t)
    const buf = Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }))
    fsHook.rename = (from) => (/\.reinstall-[0-9a-f]{8}$/.test(from) || basename(from) === 'backup' ? ioError() : null)
    const err = await writeStorePlugin({ buf, dest: s.dir, slug: FOLDER, keepBefore: async () => {}, rebase: rb, isBuiltin: () => false }).then(() => null, (e: Error & { code?: string }) => e)
    fsHook.rename = null
    expect({ keepFailed: !!err?.message.includes(ADDON_KEEP_FAILED), code: err?.code }).toEqual({ keepFailed: false, code: 'moved' })
    await createAddonRebase(s.deps).ready()
    expect(await addonFolderDigest(s.dir)).toBe(before)
  })
  it('插件拓展关着:启动 ready() 只删登记过的重装暂存目录(没登记的同名目录不碰)、收拾带 txn 的作业;别的作业(核过了的、超过 2 次的底、7 天前的)job.json 与留底逐字节不变,list / swapped 也不写;开关后来打开,第一次载入补上降回重核和清扫', async () => {
    const s = await adapted()
    // 登记过的暂存目录(解压到一半进程没了)+ 一份名字一样、没登记的手工备份(R1 P0-3:只删前者)
    const stage = await crashMidExtract(s.rb)
    const handMade = `.${FOLDER}.reinstall-12345678`
    await put(join(s.plugins, handMade), { 'notes.md': 'mine' })
    const root = join(s.home, 'addon-rebase')
    const jobPath = (id: string): string => join(root, id, 'job.json')
    const readJob = async (id: string): Promise<RebaseJob> => JSON.parse(await readFile(jobPath(id), 'utf8'))
    // 一条做到一半的重装(txn;装着的那份已挪进它的底、原位空着)
    const r = await s.rb.storeReinstall(req())
    if (!r.kept) throw new Error('not kept')
    const F = r.jobId
    const fRaw = await readJob(F)
    await writeFile(jobPath(F), JSON.stringify({ ...fRaw, txn: { op: 'swap', at: Date.now() }, phase: 'dismissed', swap: undefined }))
    await rm(s.dir, { recursive: true })
    // 照着 A(换上那次)克隆:B / C 更早换上(第三次起的底按规矩该清);D 核过了(ready);E 7 天前结束
    const A = s.j.id
    const aRaw = await readJob(A)
    const clone = async (id: string, patch: Partial<RebaseJob>): Promise<void> => {
      await cp(join(root, A), join(root, id), { recursive: true })
      await writeFile(jobPath(id), JSON.stringify({ ...aRaw, id, ...patch }))
    }
    const [B, C, D, E] = ['b000000000000001', 'c000000000000001', 'd000000000000001', 'e000000000000001']
    await clone(B, { swap: { ...aRaw.swap!, at: aRaw.swap!.at - 1000 } })
    await clone(C, { swap: { ...aRaw.swap!, at: aRaw.swap!.at - 2000 } })
    await clone(D, { phase: 'ready', swap: undefined })
    await clone(E, { phase: 'dismissed', swap: undefined, updatedAt: 1 })
    const snap = async (id: string): Promise<Record<string, string>> => {
      const out: Record<string, string> = {}
      const walk = async (d: string, rel: string): Promise<void> => {
        for (const e of await readdir(d, { withFileTypes: true })) {
          const p = join(d, e.name), k = rel ? `${rel}/${e.name}` : e.name
          if (e.isDirectory()) await walk(p, k); else out[k] = await readFile(p, 'utf8')
        }
      }
      await walk(join(root, id), '')
      return out
    }
    const before = Object.fromEntries(await Promise.all([A, B, C, D, E].map(async (id) => [id, await snap(id)] as const)))
    let on = false
    const rb = createAddonRebase({ ...s.deps, addonsEnabled: () => on })
    await rb.ready()
    await rb.list(); await rb.swapped()
    // 必要的两件做了
    await expect(lstat(stage)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(s.plugins, handMade, 'notes.md'), 'utf8')).toBe('mine')
    expect((await readJob(F)).txn).toBeUndefined()
    expect(await addonFolderDigest(s.dir)).toBe(s.j.verify!.copyDigest) // 适配的那份挪回原位
    // 别的一个字节没动
    for (const id of [A, B, C, D, E]) expect({ id, files: await snap(id) }).toEqual({ id, files: before[id] })
    // 开关打开:第一次载入补上(核过了 → 重核;第三次起的底清掉;7 天前的作业删掉);没重核前换不上
    on = true
    const listed = await rb.list()
    expect(listed.find((x) => x.id === D)).toMatchObject({ phase: 'running', reverify: true })
    expect((await readJob(D)).reverify).toBe(true)
    expect(listed.find((x) => x.id === C)?.swap?.backupPruned).toBe(true)
    await expect(lstat(join(root, C, 'backup'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(join(root, E))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await rb.swap(D)).toMatchObject({ ok: false, code: 'not-ready' })
  })
  // ⑥(Codex E 第一轮 C 节「Permanently unreadable digest」):txn 因摘要算不出而一直留着时,没有出路。现在 list() 标 stuck,
  // releaseStuck 在文件夹锁里再算一次:算得出 → 照常收尾(resolved);仍算不出 → 清掉 txn、作业标 dismissed(released),留底这一刻不删,
  // 按已有的清扫期限(结束的作业 7 天,REBASE_KEEP_DONE_MS)走。负对照:没有这个口 / 不标 stuck(红)。
  const DAY = 24 * 3600_000
  async function stuckReinstall() {
    const s = await adapted()
    const r = await s.rb.storeReinstall(req())
    if (!r.kept) throw new Error('not kept')
    const jobRoot = join(s.home, 'addon-rebase', r.jobId)
    const file = join(jobRoot, 'job.json')
    const raw = JSON.parse(await readFile(file, 'utf8'))
    raw.txn = { op: 'swap', at: Date.now() }; raw.phase = 'dismissed'; delete raw.swap
    await writeFile(file, JSON.stringify(raw))
    await addDigestLink(join(s.dir, 'odd-link'))
    return { ...s, jobId: r.jobId, jobRoot, file }
  }
  it('⑥ txn 因摘要算不出而留着:list 标 stuck;releaseStuck 仍算不出 → released(txn 清掉、dismissed,留底在),7 天清扫期限照旧:第 6 天还在、第 8 天没了', async () => {
    const s = await stuckReinstall()
    const t0 = Date.now()
    const rb = createAddonRebase({ ...s.deps, now: () => t0 })
    const listed = (await rb.list()).find((x) => x.id === s.jobId)!
    expect({ stuck: listed.stuck, txn: !!listed.txn, phase: listed.phase }).toEqual({ stuck: 'digest-unreadable', txn: true, phase: 'dismissed' })
    expect(await rb.releaseStuck(s.jobId)).toEqual({ ok: true, outcome: 'released' })
    const after = (await rb.list()).find((x) => x.id === s.jobId)!
    expect({ stuck: after.stuck, txn: after.txn, phase: after.phase }).toEqual({ stuck: undefined, txn: undefined, phase: 'dismissed' })
    expect(JSON.parse(await readFile(s.file, 'utf8')).txn).toBeUndefined()
    expect((await lstat(join(s.jobRoot, 'backup'))).isDirectory()).toBe(true)
    expect(await rb.releaseStuck(s.jobId)).toEqual({ ok: false, reason: 'not-stuck' })
    await createAddonRebase({ ...s.deps, now: () => t0 + 6 * DAY }).list()
    expect((await lstat(join(s.jobRoot, 'backup'))).isDirectory()).toBe(true)
    await createAddonRebase({ ...s.deps, now: () => t0 + 8 * DAY }).list()
    await expect(lstat(s.jobRoot)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('⑥ 读得出来了再点:照常收尾(resolved,认下换好的那份);没有记号的 → not-stuck;没有这个作业 → unknown', async () => {
    const s = await stuckReinstall()
    const rb = createAddonRebase(s.deps)
    expect((await rb.list()).find((x) => x.id === s.jobId)?.stuck).toBe('digest-unreadable')
    await rm(join(s.dir, 'odd-link'))
    expect(await rb.releaseStuck(s.jobId)).toEqual({ ok: true, outcome: 'resolved' })
    expect((await rb.list()).find((x) => x.id === s.jobId)).toMatchObject({ phase: 'swapped', origin: 'store-reinstall' })
    expect(await rb.releaseStuck(s.j.id)).toEqual({ ok: false, reason: 'not-stuck' })
    expect(await rb.releaseStuck('0123456789abcdef')).toEqual({ ok: false, reason: 'unknown' })
  })
  it('⑥ 原位不在、唯一的那份在留底里且读不全:不算 stuck(放了它留底 7 天后会被清掉),releaseStuck → not-stuck,什么都不动', async () => {
    const s = await stuckReinstall()
    await rm(join(s.dir, 'odd-link'))
    await rename(s.dir, `${s.dir}-gone`)
    await addDigestLink(join(s.jobRoot, 'backup', 'odd-link'))
    const rb = createAddonRebase(s.deps)
    const listed = (await rb.list()).find((x) => x.id === s.jobId)!
    expect({ stuck: listed.stuck, txn: !!listed.txn }).toEqual({ stuck: undefined, txn: true })
    expect(await rb.releaseStuck(s.jobId)).toEqual({ ok: false, reason: 'not-stuck' })
    expect(JSON.parse(await readFile(s.file, 'utf8')).txn).toBeTruthy()
    expect((await lstat(join(s.jobRoot, 'backup'))).isDirectory()).toBe(true)
  })
  it('⑥ 文件夹锁拿不到 → busy;排着的那一份轮到时什么都不做(记号原样)', async () => {
    const s = await stuckReinstall()
    const lock = createFolderLock()
    const rb = createAddonRebase({ ...s.deps, folderLock: lock, lockWaitMs: 50 })
    expect((await rb.list()).find((x) => x.id === s.jobId)?.stuck).toBe('digest-unreadable')
    await rm(join(s.dir, 'odd-link')) // 轮到时本来算得出:证明排着的那一份没动
    let open: () => void = () => {}
    const held = lock(pluginFolderKey(FOLDER), () => new Promise<void>((r) => { open = r }))
    expect(await rb.releaseStuck(s.jobId)).toEqual({ ok: false, reason: 'busy' })
    open(); await held
    await lock(pluginFolderKey(FOLDER), async () => {})
    expect(JSON.parse(await readFile(s.file, 'utf8')).txn).toBeTruthy()
  })
  it('⑥ 锁很快拿到、收拾本身花得比等锁上限还久:不报 busy,照实回 released(等锁的上限只管等锁)', async () => {
    const s = await stuckReinstall()
    const rb = createAddonRebase({ ...s.deps, lockWaitMs: 20 })
    expect((await rb.list()).find((x) => x.id === s.jobId)?.stuck).toBe('digest-unreadable')
    // 锁空着、马上拿到;落盘那一步慢(80 ms,超过等锁上限)
    fsHook.rename = (from, to) => (basename(to) === 'job.json' ? new Promise<void>((r) => setTimeout(r, 80)).then(() => fsHook.real!(from, to)) : null)
    expect(await rb.releaseStuck(s.jobId)).toEqual({ ok: true, outcome: 'released' })
    fsHook.rename = null
    expect(JSON.parse(await readFile(s.file, 'utf8')).txn).toBeUndefined()
  })
  // ⑥ Codex 第 1 轮(P1):原位只剩空目录 / 残包时「就用现在这份」以前也 released —— 唯一完整的那份在留底里,dismissed 后会被「不要」
  // 当场删、或 7 天后被清扫。现在只有原位那份过装载器的整道门禁(清单读得出、拓展闸、不带引擎那一半、入口在或可省)才 released;
  // 否则 unknown,记号和留底都不动。负对照:第 1 轮的代码(released)。
  it('⑥ 原位是空目录 / 清单坏了的残包 → releaseStuck 回 unknown,记号、stuck、留底都不动;补完整之后才 released', async () => {
    const s = await stuckReinstall()
    const backup = join(s.jobRoot, 'backup')
    for (const name of await readdir(s.dir)) if (name !== 'odd-link') await rm(join(s.dir, name), { recursive: true, force: true })
    const rb = createAddonRebase(s.deps)
    expect((await rb.list()).find((x) => x.id === s.jobId)?.stuck).toBe('digest-unreadable')
    expect(await rb.releaseStuck(s.jobId)).toEqual({ ok: false, reason: 'unknown' })
    const listed = (await rb.list()).find((x) => x.id === s.jobId)!
    expect({ stuck: listed.stuck, txn: !!listed.txn }).toEqual({ stuck: 'digest-unreadable', txn: true })
    expect(JSON.parse(await readFile(s.file, 'utf8')).txn).toBeTruthy()
    expect((await lstat(backup)).isDirectory()).toBe(true)
    // 清单写坏了(读得出、不是清单)= 也不 released
    await writeFile(join(s.dir, 'manifest.json'), '{"id":"review-boost","vers')
    await writeFile(join(s.dir, 'main.js'), 'export default { setup() {} }')
    expect(await rb.releaseStuck(s.jobId)).toEqual({ ok: false, reason: 'unknown' })
    expect(JSON.parse(await readFile(s.file, 'utf8')).txn).toBeTruthy()
    // 补成完整的一份(摘要仍算不出:odd-link 还在)→ released
    await put(s.dir, STORE)
    expect(await rb.releaseStuck(s.jobId)).toEqual({ ok: true, outcome: 'released' })
    expect((await lstat(backup)).isDirectory()).toBe(true)
  })
  it('B4 原位丢了 main.js，留底里有 → releaseStuck 回 unknown', async () => {
    const s = await stuckReinstall()
    await rm(join(s.dir, 'main.js'))
    const rb = createAddonRebase(s.deps)
    const entry = join(s.jobRoot, 'backup', 'main.js')
    const before = await readFile(entry, 'utf8')
    expect(await rb.releaseStuck(s.jobId)).toEqual({ ok: false, reason: 'unknown' })
    expect((await rb.list()).find((x) => x.id === s.jobId)?.stuck).toBe('digest-unreadable')
    await createAddonRebase({ ...s.deps, now: () => Date.now() + 8 * DAY }).list()
    expect(JSON.parse(await readFile(s.file, 'utf8')).txn).toBeTruthy()
    expect(await readFile(entry, 'utf8')).toBe(before)
  })
  it('B4 原位和留底都没有 main.js 的无代码拓展仍可 released', async () => {
    const s = await stuckReinstall()
    await rm(join(s.dir, 'main.js'))
    await rm(join(s.jobRoot, 'backup', 'main.js'))
    expect(await createAddonRebase(s.deps).releaseStuck(s.jobId)).toEqual({ ok: true, outcome: 'released' })
  })
  it('⑥ 原位那份装载器的拓展闸不收(o.gate 回原因)→ 不 released', async () => {
    const s = await stuckReinstall()
    const rb = createAddonRebase({ ...s.deps, gate: () => 'blocked: api' })
    expect(await rb.releaseStuck(s.jobId)).toEqual({ ok: false, reason: 'unknown' })
    expect(JSON.parse(await readFile(s.file, 'utf8')).txn).toBeTruthy()
  })
  // ⑩ Codex 第 1 轮(A 节):适配那次的记录读不出来 = 不知道,不写 pendingRecords(不写 ≠ 写空);重装照旧回 records: null,渲染层走原有快照路径。
  // 第 1 轮代码已经如此(readJson 读不出 → null → 不挂),这条是钉子。
  it('⑩ 适配那次的记录读不出来 → 不挂 pendingRecords(不写空的),回 records: null、adapted: true', async () => {
    const s = await adapted()
    const records = join(s.home, 'addon-rebase', s.j.id, 'records.json')
    await rm(records, { force: true }); await mkdir(records) // 读它 = EISDIR
    const r = await s.rb.storeReinstall(req({ records: { [HOLD]: 'adapted-state' } }))
    expect(r).toMatchObject({ kept: true, adapted: true, records: null })
    if (!r.kept) throw new Error('not kept')
    expect(await s.rb.pendingRecords()).toEqual([])
    expect(JSON.parse(await readFile(join(s.home, 'addon-rebase', r.jobId, 'job.json'), 'utf8')).pendingRecords).toBeUndefined()
  })
  // ⑩(Codex R1 P1-2):同版本重装时主进程已换目录、渲染层还没把重装前的记录写回时窗口关了,记录丢失,也补不回来。现在要写回的记录
  // (适配那次换上前的原文 + 重装开始那一刻渲染层拍的原文)和重装作业同一份 job.json 落盘(与 txn 同一次写),渲染层写回后 ack 才清;
  // 下次启动 pendingRecords() 还拿得到。列表 / 广播不带记录原文。负对照:没有这两个口(红)。
  it('⑩ 重装留底时要写回的记录随重装作业落盘;窗口没写回就关了 → 下次启动还在;ack 之后才清;列表 / 广播不带原文', async () => {
    const s = await adapted()
    const r = await s.rb.storeReinstall(req({ records: { [HOLD]: 'adapted-state' } }))
    if (!r.kept) throw new Error('not kept')
    const want = [{ jobId: r.jobId, addonId: FOLDER, records: { [HOLD]: 'before-swap' }, since: { [HOLD]: 'adapted-state' } }]
    expect(await s.rb.pendingRecords()).toEqual(want)
    const next = createAddonRebase(s.deps)
    expect(await next.pendingRecords()).toEqual(want)
    expect(JSON.stringify(await next.list())).not.toContain('before-swap')
    expect(JSON.stringify(s.broadcasts)).not.toContain('before-swap')
    expect(await next.ackPendingRecords(r.jobId)).toEqual({ ok: true })
    expect(await next.pendingRecords()).toEqual([])
    expect(await createAddonRebase(s.deps).pendingRecords()).toEqual([])
    expect(await next.ackPendingRecords(r.jobId)).toEqual({ ok: false, reason: 'not-pending' })
    expect(await next.ackPendingRecords('0123456789abcdef')).toEqual({ ok: false, reason: 'unknown' })
  })
  it('⑩ 没有要写回的(重装前不是适配的那份)→ 不挂;「退回重装前」之后不再给', async () => {
    const s0 = await setup({ folder: FOLDER })
    await put(s0.dir, { 'hand-edit.js': 'x' })
    await s0.rb.ready()
    const r0 = await s0.rb.storeReinstall(req({ records: { [HOLD]: 'x' } }))
    expect(r0).toMatchObject({ kept: true, adapted: false, records: null })
    expect(await s0.rb.pendingRecords()).toEqual([])
    const s = await adapted()
    const r = await s.rb.storeReinstall(req({ records: { [HOLD]: 'adapted-state' } }))
    if (!r.kept) throw new Error('not kept')
    expect(await s.rb.pendingRecords()).toHaveLength(1)
    expect((await s.rb.restore(r.jobId, 'user')).ok).toBe(true)
    expect(await s.rb.pendingRecords()).toEqual([])
  })
  it('文件夹锁:同一个键一个接一个,不同键不挡', async () => {
    const lock = createFolderLock()
    const order: string[] = []
    let open: () => void = () => {}
    const gate = new Promise<void>((r) => { open = r })
    const a = lock('plugins/a', async () => { await gate; order.push('a1') })
    const b = lock('plugins/a', async () => { order.push('a2') })
    const c = lock('plugins/b', async () => { order.push('b') })
    await c
    expect(order).toEqual(['b'])
    open(); await Promise.all([a, b])
    expect(order).toEqual(['b', 'a1', 'a2'])
    // 前一个失败不卡住后面的
    await expect(lock('plugins/a', async () => { throw new Error('x') })).rejects.toThrow('x')
    expect(await lock('plugins/a', async () => 'ok')).toBe('ok')
  })
})

describe('deep rebase verification', () => {
  const rule = {
    requires: ['internals', 'internals-raw'],
    target: { id: BASE.id, version: BASE.version, main: 'main.js', sha256: 'a'.repeat(64),
      selector: { kind: 'topLevelFunction', name: 'days', parameter: 'x', bodySha256: 'b'.repeat(64) } },
    replace: ['add', 'originalDays', 1], samples: [{ input: 2, before: 2, after: 3 }],
  }
  const manifest = { ...JSON.parse(addonFiles()['manifest.json']), capabilities: rule.requires, deep: rule }
  it('refuses to certify a paused deep add-on without a complete baseline', async () => {
    const s = await setup({ addon: { hooks: [], extra: { 'manifest.json': JSON.stringify(manifest) } } })
    s.deps.sandbox.deepTrial = async () => ({ ok: true, active: false, rows: rule.samples })
    const j = await started(s)
    await HONEST(j)
    expect(await s.rb.verify(j.id, [])).toMatchObject({ phase: 'failed', verify: { problems: [{ key: 'required-baseline' }] } })
  })
  it('compares the copy with the saved hooks even if the old setup registers nothing against the new base', async () => {
    const s = await setup({ addon: { hooks: [], extra: { 'manifest.json': JSON.stringify(manifest) } } })
    s.deps.sandbox.deepTrial = async () => ({ ok: true, active: false, rows: rule.samples })
    const j = await started(s)
    const recorded = { digest: j.installedDigest, count: 1,
      hooks: [{ kind: 'command-after', base: BASE.id, target: REVIEW_V1, optional: false }] }
    for (const bad of [{ ...recorded, count: 2 }, { ...recorded, digest: 'ft1:' + 'f'.repeat(64) }]) {
      expect(await s.rb.verify(j.id, bad)).toMatchObject({ phase: 'failed', verify: { problems: [{ key: 'required-baseline' }] } })
    }
    expect(await s.rb.verify(j.id, recorded)).toMatchObject({ phase: 'failed', verify: { problems: [{ key: 'required' }] } })
    await HONEST(j)
    expect(await s.rb.verify(j.id, recorded)).toMatchObject({ phase: 'ready' })
  })
  it('runs the deep trial on the copy, requires an exact baseline and rechecks the installed files before swapping', async () => {
    const s = await setup({ addon: { extra: { 'manifest.json': JSON.stringify(manifest) } } })
    const trial = vi.fn<AddonRebaseDeps['sandbox']['deepTrial']>()
    s.deps.sandbox.deepTrial = trial
    const start = await s.rb.start({ ...s.req, reason: 'confirm' })
    if (!start.ok) throw new Error(start.error)
    const j = start.job
    const recorded = { digest: j.installedDigest, count: 1,
      hooks: [{ kind: 'command-after', base: BASE.id, target: REVIEW_V1, optional: false }] }
    expect(j.bases[0].entryHash).toMatch(/^[a-f0-9]{64}$/)
    await HONEST(j)
    trial.mockResolvedValueOnce({ ok: false, active: false, reason: (await import('../shared/addonDeep')).DeepReason.Ambiguous })
    expect(await s.rb.verify(j.id, recorded)).toMatchObject({ phase: 'failed', verify: { problems: [{ key: 'deep' }] } })
    expect(trial).toHaveBeenCalledWith(j.copyDir)
    trial.mockResolvedValue({ ok: true, active: false, rows: rule.samples })
    expect(await s.rb.verify(j.id, recorded)).toMatchObject({ phase: 'ready' })
    await put(s.dir, { 'main.js': 'changed' })
    expect(await s.rb.swap(j.id)).toMatchObject({ ok: false, code: 'expired' })
  })
  it.each(['delete', 'samples', 'calculation'])('rejects %s changes before running a copy', async change => {
    const s = await setup({ addon: { extra: { 'manifest.json': JSON.stringify(manifest) } } })
    const j = await started(s)
    const deep = change === 'delete' ? undefined : change === 'samples'
      ? { ...rule, samples: [{ input: 1, before: 1, after: 2 }] } : { ...rule, replace: 42 }
    await put(j.copyDir, { 'manifest.json': JSON.stringify({ ...manifest, deep }) })
    expect(await s.rb.verify(j.id, null)).toMatchObject({ phase: 'failed', verify: { problems: [{ key: 'deep' }] } })
  })
})
