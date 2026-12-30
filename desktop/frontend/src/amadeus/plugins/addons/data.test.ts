// @vitest-environment happy-dom
/**
 * 插件拓展第 1 期第 3 步「读数据」(2026-12-05)。真 pluginStore,一个原插件(声明 syncData)+ 一个拓展,拓展经 ctx.base 只读。钉:
 *  ① 快照读:data.read 只走本机读口(readPluginData),不走 ctx.loadData 那条会对账的路 —— 没有联网、没有写,磁盘那份逐字节不变;
 *     没存过 → null;读不出来(读错误 / 坏 JSON)→ reject,不当空;
 *  ② 谁能读:不是本机做的(手放进插件文件夹的、商店装的、本机还装着同一个包的商店版的开发副本)读不到 JSON 和数据文件夹,
 *     库里的文件照常;原插件在封存名单上 → 谁都读不到那两样;ctx.base 上没有 secrets / 账号;
 *  ③ 数据文件夹:跟应用那一层的 readText / list 走本机读口,不存在 = null / [];路径不合法当场拒;
 *  ④ files(glob):笔记 + 其他文件按 glob 筛;清单读失败 → reject(不当空);
 *  ⑤ 读过的字段:只记路径和类型(数组下标并成 []),不记值;按原插件版本分开;本机那份读不出来时不写回去盖掉;
 *     挂接表里每种读只一条。
 * 负对照(12-05 实跑过,各红对应那条):读失败当 null → ① 第二条;addonMadeHere 恒 true → ② 前两条;不查封存名单 → ② 第三条;
 *  清单读失败吞成 [](listCached 那样)→ ④。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import type { PluginContext } from '../types'

const env = vi.hoisted(() => ({
  sources: [] as ExternalPluginSource[],
  data: new Map<string, string>(),
  storage: new Map<string, string>(),
  pages: ['Notes/a.md', 'Decks/x.md'] as string[],
  files: ['Decks/Smoke.deck.md', 'Decks/sub/Two.deck.md', 'img.png'] as string[],
  failList: null as Error | null,
  failRead: null as Error | null,
  calls: [] as string[],
}))
vi.mock('../../api', () => ({
  amadeus: {
    listPlugins: async () => env.sources,
    listPages: async () => { env.calls.push('listPages'); return env.pages },
    listFiles: async () => { env.calls.push('listFiles'); if (env.failList) throw env.failList; return env.files },
    readTextFile: async () => '', statPath: async () => null, writeTextFile: async () => { env.calls.push('writeTextFile') },
    readPluginData: async (id: string) => { env.calls.push(`readPluginData:${id}`); return env.data.get(id) ?? null },
    peekPluginData: async (id: string, addonId?: string) => { if (!addonId) throw new Error('addon-data-denied: no-addon'); env.calls.push(`peekPluginData:${id}`); if (env.failRead) throw env.failRead; return env.data.get(id) ?? null },
    writePluginData: async (id: string) => { env.calls.push(`writePluginData:${id}`) },
    pluginStorage: async (req: { id: string; op: string; path: string; addon?: string }) => {
      if (!req.addon) throw new Error('addon-data-denied: no-addon') // 代拓展读要带上是谁(C3:主进程的闸按它判)
      env.calls.push(`storage:${req.op}:${req.id}:${req.path}`)
      if (env.failRead) throw env.failRead
      if (req.op === 'readText') return env.storage.get(`${req.id}/${req.path}`) ?? null
      if (req.op === 'list') return [...env.storage.keys()].filter((k) => k.startsWith(`${req.id}/`)).map((k) => ({ name: k.split('/').pop(), path: k.slice(req.id.length + 1), kind: 'file', size: 1, mtime: 0 }))
      throw new Error(`unexpected op ${req.op}`)
    },
  },
}))

const { usePluginStore } = await import('../pluginStore')
const { setAddonsEnabledForTest } = await import('./flag')
const { addonHooks } = await import('./hookTable')
const { resetAddonFaultsForTest } = await import('./attribution')
const { AddonDataError, SEALED_BASES, addonBaseDataAllowed, addonDataFields, addonMadeHere, resetAddonDataForTest } = await import('./data')
const { PLUGIN_DATA_UNREADABLE } = await import('../pluginLocalData')

type G = { __ctx: Record<string, PluginContext> }
const g = globalThis as unknown as G
const st = () => usePluginStore.getState()
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
const keep = (id: string): string => `globalThis.__ctx[${JSON.stringify(id)}] = ctx`
const BASE = (id = 'flashcards', over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => src(id, keep(id), { version: '1.3.0', syncData: true, ...over })
const ADDON = (over: Partial<ExternalPluginSource> = {}, base = 'flashcards'): ExternalPluginSource =>
  src('flashcards-anki', keep('flashcards-anki'), { apiVersion: 2, version: '0.1.0', extends: [{ id: base }], dev: true, ...over })
const addon = () => {
  const base = g.__ctx['flashcards-anki'].base!
  if (base.ui) throw new Error('Expected a plugin base')
  return base
}
const reason = async (p: Promise<unknown>): Promise<string> => p.then(() => 'resolved', (e: { code?: string; reason?: string }) => (e.code === 'addon-data-denied' ? `denied:${e.reason}` : e.code ?? String(e)))
const load = async (...sources: ExternalPluginSource[]): Promise<void> => {
  env.sources = sources
  await st().loadExternal()
  expect(st().activeIds).toContain('flashcards-anki')
}

beforeEach(() => {
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  env.sources = []; env.data.clear(); env.storage.clear(); env.calls = []; env.failList = null; env.failRead = null
  g.__ctx = {}
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  setAddonsEnabledForTest(true)
})
afterEach(() => {
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  setAddonsEnabledForTest(undefined)
  resetAddonFaultsForTest()
  resetAddonDataForTest()
  vi.unstubAllGlobals()
})

describe('① 快照读', () => {
  it('data.read 只走本机读口:开了同步的那份,读了没有联网、没有写,磁盘那份逐字节不变', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchSpy)
    const stored = '{"remindedOn":"2026-12-05","deck":{"name":"Smoke","cards":[{"due":1},{"due":2}]}}'
    env.data.set('flashcards', stored)
    await load(BASE(), ADDON())
    env.calls = []
    const saved = await addon().data.read<{ remindedOn: string; deck: { name: string; cards: { due: number }[] } }>()
    expect(saved!.remindedOn).toBe('2026-12-05')
    expect(saved!.deck.cards.map((c) => c.due)).toEqual([1, 2])
    expect(JSON.parse(JSON.stringify(saved))).toEqual(JSON.parse(stored))
    expect(env.calls).toEqual(['peekPluginData:flashcards']) // 只读口;不走 readPluginData(那条读到坏文件会记账)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(env.data.get('flashcards')).toBe(stored)
  })

  it('没存过 → null;读错误 / 坏 JSON → reject(plugin-data-unreadable),不当成空', async () => {
    await load(BASE(), ADDON())
    await expect(addon().data.read()).resolves.toBeNull()
    env.data.set('flashcards', '{"half":')
    expect(await reason(addon().data.read())).toBe(PLUGIN_DATA_UNREADABLE)
    env.data.set('flashcards', '')
    expect(await reason(addon().data.read())).toBe(PLUGIN_DATA_UNREADABLE)
    env.failRead = Object.assign(new Error('EIO'), { code: 'EIO' })
    expect(await reason(addon().data.read())).toBe(PLUGIN_DATA_UNREADABLE)
  })

  it('商店装的原插件(market-<UUID>)按运行身份读它那一份', async () => {
    const market = 'market-11111111-1111-4111-8111-111111111111'
    env.data.set(market, '{"a":1}')
    await load(src(market, keep(market), { packageId: 'flashcards', version: '1.3.0' }), ADDON())
    await expect(addon().data.read()).resolves.toEqual({ a: 1 })
    expect(env.calls).toContain(`peekPluginData:${market}`)
  })
})

describe('② 谁能读另存的 JSON 和数据文件夹', () => {
  it('不是本机做的(手放进插件文件夹的拓展):JSON、数据文件夹都读不到(报错不当空),库里的文件照常', async () => {
    env.data.set('flashcards', '{"a":1}')
    env.storage.set('flashcards/cache.txt', 'x')
    await load(BASE(), ADDON({ dev: undefined }))
    expect(await reason(addon().data.read())).toBe('denied:not-local')
    expect(await reason(addon().storage.readText('cache.txt'))).toBe('denied:not-local')
    expect(await reason(addon().storage.list())).toBe('denied:not-local')
    await expect(addon().files('**/*.deck.md')).resolves.toEqual(['Decks/Smoke.deck.md', 'Decks/sub/Two.deck.md'])
    expect(env.calls.filter((c: string) => c.startsWith('peekPluginData') || c.startsWith('readPluginData') || c.startsWith('storage:'))).toEqual([])
  })

  it('把商店的包复制成本地副本:本机还装着同一个包的商店版时,这份开发副本按商店来的算', async () => {
    const plugins = [{ id: 'flashcards' }, { id: 'market-22222222-2222-4222-8222-222222222222', packageId: 'flashcards-anki' }]
    expect(addonMadeHere({ id: 'flashcards-anki', dev: true }, plugins)).toBe(false)
    expect(addonMadeHere({ id: 'flashcards-anki', dev: true }, plugins.slice(0, 1))).toBe(true)
    expect(addonMadeHere({ id: 'flashcards-anki' }, plugins.slice(0, 1))).toBe(false)
    // 开发副本遮住了一份装着的(主进程这时把那份从清单里拿掉了):看不出那份是不是商店装的,按不是本机做的算
    expect(addonMadeHere({ id: 'flashcards-anki', dev: true, shadowsInstalled: true }, plugins.slice(0, 1))).toBe(false)
    expect(addonMadeHere({ id: 'market-22222222-2222-4222-8222-222222222222', packageId: 'flashcards-anki' }, plugins)).toBe(false)
    env.data.set('flashcards', '{"a":1}')
    await load(BASE(), ADDON(), src('market-22222222-2222-4222-8222-222222222222', '', { packageId: 'flashcards-anki', apiVersion: 2, extends: [{ id: 'flashcards' }], blocked: 'invalid' }))
    expect(await reason(addon().data.read())).toBe('denied:not-local')
  })

  it('宿主自动跑样例的沙箱(12-09):被测拓展照主窗带来的结论放行 / 拒绝,不按开发副本算「本机做的」;那个沙箱里别的拓展一律不给', async () => {
    env.data.set('flashcards', '{"a":1}')
    const self = (baseData: boolean, pluginId = 'flashcards-anki') => vi.stubGlobal('tangu', { sandbox: { self: { pluginId, name: 'x', version: '0.1.0', dir: '/d', appVersion: '0', samples: { baseData } } } })
    self(false)
    await load(BASE(), ADDON()) // 开发副本:平时算本机做的
    expect(await reason(addon().data.read())).toBe('denied:not-local')
    expect(await reason(addon().storage.list())).toBe('denied:not-local')
    self(true)
    await expect(addon().data.read()).resolves.toEqual({ a: 1 })
    self(true, 'someone-else')
    expect(await reason(addon().data.read())).toBe('denied:not-local')
    expect(addonBaseDataAllowed({ id: 'flashcards-anki', dev: true }, [{ id: 'flashcards' }])).toBe(false)
    vi.unstubAllGlobals()
    expect(addonBaseDataAllowed({ id: 'flashcards-anki', dev: true }, [{ id: 'flashcards' }])).toBe(true) // 不在样例沙箱:照旧按本机做的
    expect(addonBaseDataAllowed({ id: 'flashcards-anki' }, [{ id: 'flashcards' }])).toBe(false)
  })

  it('原插件在封存名单上:本机做的拓展也读不到它的 JSON 和数据文件夹;库里的文件照常', async () => {
    expect([...SEALED_BASES]).toContain('server-admin')
    await load(BASE('server-admin'), ADDON({}, 'server-admin'))
    expect(await reason(addon().data.read())).toBe('denied:sealed')
    expect(await reason(addon().storage.readText('token.txt'))).toBe('denied:sealed')
    await expect(addon().files('*.png')).resolves.toEqual(['img.png'])
  })

  it('ctx.base 上没有钥匙串、没有账号请求,也没有任何写的成员', async () => {
    await load(BASE(), ADDON())
    const b = addon() as unknown as Record<string, unknown>
    expect(b.secrets).toBeUndefined()
    expect(b.account).toBeUndefined()
    expect(Object.keys(b.data as object)).toEqual(['read'])
    expect(Object.keys(b.storage as object).sort()).toEqual(['list', 'readText'])
  })
})

describe('③ 数据文件夹', () => {
  it('propagates storage I/O errors and only translates host denials', async () => {
    await load(BASE(), ADDON())
    env.failRead = Object.assign(new Error('I/O error'), { code: 'EIO' })
    await expect(addon().storage.readText('cache.txt')).rejects.toBe(env.failRead)
    await expect(addon().storage.list()).rejects.toBe(env.failRead)
    env.failRead = new Error('addon-data-denied: app-layer-only')
    expect(await reason(addon().storage.list())).toBe('denied:not-allowed')
  })

  it('keeps an IPC I/O error with a denial marker in the path', async () => {
    await load(BASE(), ADDON())
    const prefix = "Error invoking remote method 'plugins:storage': Error: "
    const name = 'addon-data-denied: app-layer-only'
    env.failRead = new Error(`${prefix}EIO: i/o error, open '${name}'`)
    await expect(addon().storage.readText(name)).rejects.toBe(env.failRead)
    env.failRead = new Error(prefix + name)
    expect(await reason(addon().storage.readText(name))).toBe('denied:not-allowed')
  })

  it('readText / list 走跟应用那一层的本机读口;不存在 = null / [];路径不合法当场拒', async () => {
    env.storage.set('flashcards/notes/a.txt', 'hello')
    await load(BASE(), ADDON())
    await expect(addon().storage.readText('notes/a.txt')).resolves.toBe('hello')
    await expect(addon().storage.readText('nope.txt')).resolves.toBeNull()
    const listed = await addon().storage.list()
    expect(listed.map((e) => [e.path, e.isDir])).toEqual([['notes/a.txt', false]])
    await expect(addon().storage.readText('../other/secret')).rejects.toBeInstanceOf(TypeError)
    await expect(addon().storage.readText('vaults/abc/x')).rejects.toBeInstanceOf(TypeError)
    expect(env.calls.filter((c: string) => c.startsWith('storage:'))).toEqual(['storage:readText:flashcards:notes/a.txt', 'storage:readText:flashcards:nope.txt', 'storage:list:flashcards:'])
  })
})

describe('④ 库里的文件', () => {
  it('files(glob):笔记 + 其他文件按 glob 筛、排好序;清单读失败 → reject,不当空', async () => {
    await load(BASE(), ADDON({ dev: undefined }))
    await expect(addon().files('Decks/*')).resolves.toEqual(['Decks/Smoke.deck.md', 'Decks/x.md'])
    await expect(addon().files('**/*.{md,png}')).resolves.toEqual(['Decks/Smoke.deck.md', 'Decks/sub/Two.deck.md', 'Decks/x.md', 'Notes/a.md', 'img.png'])
    await expect(addon().files('./Decks/sub/?wo.deck.md')).resolves.toEqual(['Decks/sub/Two.deck.md'])
    env.failList = new Error('vault closed')
    await expect(addon().files('**/*')).rejects.toBe(env.failList)
    await expect(addon().files('')).rejects.toBeInstanceOf(TypeError)
  })
})

describe('⑤ 读过的字段 / 挂接表', () => {
  it('只记读到的字段:路径 + 类型、数组并成 [],不记值;按原插件版本分开;同一对象回同一个视图', async () => {
    env.data.set('flashcards', JSON.stringify({ deck: { name: 'S', cards: [{ due: 1, front: 'Q' }] }, secretish: 'not read', n: null }))
    await load(BASE(), ADDON())
    const v = await addon().data.read<{ deck: { name: string; cards: { due: number }[] }; n: null }>()
    void v!.deck.name
    void v!.deck.cards[0].due
    void v!.n
    expect(v!.deck).toBe(v!.deck)
    await new Promise((r) => setTimeout(r, 0))
    const rec = addonDataFields('flashcards-anki')!
    expect(rec.base).toBe('flashcards')
    expect(rec.versions['1.3.0']).toEqual({ '$': 'object', '$.deck': 'object', '$.deck.name': 'string', '$.deck.cards': 'array', '$.deck.cards[]': 'object', '$.deck.cards[].due': 'number', '$.n': 'null' })
    expect(JSON.stringify(rec)).not.toContain('not read')
    expect(JSON.stringify(rec)).not.toContain('"S"')
    expect(JSON.parse(localStorage.getItem('amadeus.addon.dataFields.flashcards-anki')!)).toEqual(rec)
  })

  it('原插件的版本号是 __proto__ 也只是一个键,不碰 Object.prototype', async () => {
    env.data.set('flashcards', '{"a":1}')
    await load(BASE('flashcards', { version: '__proto__' }), ADDON())
    void (await addon().data.read<{ a: number }>())!.a
    expect(({} as Record<string, unknown>).$).toBeUndefined()
    expect(Object.keys(addonDataFields('flashcards-anki')!.versions)).toEqual(['__proto__'])
  })

  it('本机那份格式不对(类型那一格不是字符串):当读不出来,只记在内存里,读原插件的数据照常', async () => {
    const bad = JSON.stringify({ base: 'flashcards', versions: { '1.3.0': { '$.a': 7 } } })
    localStorage.setItem('amadeus.addon.dataFields.flashcards-anki', bad)
    env.data.set('flashcards', '{"a":1}')
    await load(BASE(), ADDON())
    expect((await addon().data.read<{ a: number }>())!.a).toBe(1)
    await new Promise((r) => setTimeout(r, 0))
    expect(localStorage.getItem('amadeus.addon.dataFields.flashcards-anki')).toBe(bad)
  })

  it('本机那份读不出来:这次只记在内存里,不写回去盖掉', async () => {
    localStorage.setItem('amadeus.addon.dataFields.flashcards-anki', '{broken')
    env.data.set('flashcards', '{"a":1}')
    await load(BASE(), ADDON())
    void (await addon().data.read<{ a: number }>())!.a
    await new Promise((r) => setTimeout(r, 0))
    expect(localStorage.getItem('amadeus.addon.dataFields.flashcards-anki')).toBe('{broken')
  })

  it('挂接表:每种读只一条(data / storage / files:<glob>);被停的那一处不给读;拓展停用后全撤', async () => {
    env.data.set('flashcards', '{}')
    await load(BASE(), ADDON())
    for (let i = 0; i < 3; i++) { await addon().data.read(); await addon().files('**/*.deck.md'); await addon().storage.list() }
    await addon().files('*.png')
    const rows = addonHooks.byAddon('flashcards-anki', 'data-read')
    expect(rows.map((h) => h.target.name)).toEqual(['data', 'files:**/*.deck.md', 'storage', 'files:*.png'])
    addonHooks.setStatus(rows[0].id, 'paused')
    expect(await reason(addon().data.read())).toBe('denied:paused')
    const b = addon()
    st().disable('flashcards-anki')
    expect(addonHooks.byAddon('flashcards-anki')).toEqual([])
    expect(await reason(b.data.read())).toBe('denied:disposed')
    expect(err(AddonDataError)).toBe('AddonDataError')
  })
})

const err = (C: new (...a: never[]) => Error): string => C.name

it('author restrictions reject saved data and app storage before IPC but leave vault files readable', async () => {
  const market = 'market-11111111-1111-4111-8111-111111111111'
  await load(BASE(market, { packageId: 'sample-base', extensible: { data: false } }), ADDON({}, 'sample-base'))
  env.calls = []
  expect(await reason(addon().data.read())).toBe('denied:author-closed')
  expect(await reason(addon().storage.readText('cache.txt'))).toBe('denied:author-closed')
  expect(await reason(addon().storage.list())).toBe('denied:author-closed')
  expect(env.calls).toEqual([])
  await expect(addon().files('**/*.deck.md')).resolves.toContain('Decks/Smoke.deck.md')
})

it('propagates an author denial from the main process, including when a development copy changes', async () => {
  await load(BASE('sample-base', { extensible: { deep: false } }), ADDON({}, 'sample-base'))
  await expect(addon().data.read()).resolves.toBeNull()
  env.failRead = new Error('addon-data-denied: author-closed')
  expect(await reason(addon().data.read())).toBe('denied:author-closed')
  expect(await reason(addon().storage.list())).toBe('denied:author-closed')
})
