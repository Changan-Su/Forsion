/**
 * ctx.handoff 的主进程半边:真文件系统 + 假引擎。
 *  ① 成功:新文件夹、内容一致、顺序由收的插件定、原片一个字节不动、临时文件和记录不留;
 *  ② 不覆盖:重名往后编号,已有的文件夹和文件不动;落名时冒出来的同名文件不动;
 *  ③ 来源:别的对话、别的模式、没拍好、文件不在了、智库外面、点开头的都不给,而且一个字节都不写;
 *  ④ 断在一半:空间不够、断流、少字节、换库、文件夹被挪走、窗口没了、应用退出 —— 只收回自己写的;
 *  ⑤ 文档:有一个文件没过去、被改过、被删了,就写不下去。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, promises as fs, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolvesInside } from './amadeus/fs/docCommit'
import { createPluginHandoffs, type HandoffDeps } from './pluginHandoff'

let dir = '', root = '', pending = '', active: string | null = ''
let committed: Array<[string, number]> = []
/** 每次放开换库的那一刻,已经通知过几个。 */
let told: number[] = []
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'handoff-')))
  active = root = path.join(dir, 'vault'); pending = path.join(dir, 'pending')
  mkdirSync(root); writeFileSync(path.join(root, 'note.md'), 'mine')
  committed = []; told = []
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

function snapshot(at = root): Record<string, string | null> {
  const out: Record<string, string | null> = {}
  for (const e of readdirSync(at, { recursive: true, withFileTypes: true })) {
    const abs = path.join(e.parentPath, e.name)
    out[path.relative(at, abs).split(path.sep).join('/')] = e.isDirectory() ? null : readFileSync(abs, 'latin1')
  }
  return out
}
const records = (): string[] => (existsSync(pending) ? readdirSync(pending) : [])

type Body = (send: (s: string) => void) => Promise<void> | void
interface Clip { session: string; body?: string; stream?: Body; length?: number; state?: 'none' | 'lost' }
/** 引擎:单子列表按对话给;取片时和真引擎一样只看插件的模式。 */
const clips: Record<string, Clip> = {
  a: { session: 's1', body: 'first clip' }, b: { session: 's1', body: 'second clip!' }, c: { session: 's1', state: 'none' }, d: { session: 's1', state: 'lost' },
  other: { session: 's2', body: 'another chat' }, chat: { session: 'plain', body: 'not a plugin chat' },
}
let extra: Record<string, Clip> = {}
let asked: string[] = []
const engine: typeof fetch = async (input, init) => {
  const u = new URL(String(input)), all = { ...clips, ...extra }
  asked.push(`${init?.method ?? 'GET'} ${u.pathname}`)
  if ((init?.headers as Record<string, string>).Authorization !== 'Bearer key') return new Response(null, { status: 401 })
  const mine = (session: string): boolean => session !== 'plain' && u.searchParams.get('plugins') === 'studio-engine'
  const list = /^\/agent\/sessions\/([^/]+)\/video-tickets$/.exec(u.pathname)
  if (list) {
    if (!mine(list[1])) return Response.json({ code: 'not_your_mode' }, { status: 403 })
    return Response.json({ tickets: Object.entries(all).filter(([, c]) => c.session === list[1]).map(([id, c]) => ({ id, clips: [{ index: 0, state: 'done', ...(c.state === 'none' ? {} : { file: { name: `${id}.mp4`, bytes: 1 } }) }] })) })
  }
  const one = /^\/agent\/video-tickets\/([^/]+)\/clips\/0$/.exec(u.pathname)!, clip = all[one[1]]
  if (!mine(clip.session)) return new Response(null, { status: 403 })
  if (clip.state === 'lost') return new Response(null, { status: 404 })
  if (init?.method === 'HEAD') return new Response(null)
  if (!clip.stream) return new Response(clip.body, { headers: { 'content-length': String(clip.body!.length) } })
  const body = new ReadableStream<Uint8Array>({
    async start(ctl) {
      init?.signal?.addEventListener('abort', () => { try { ctl.error(init.signal!.reason) } catch { /* 已经关了 */ } })
      try { await clip.stream!((s) => ctl.enqueue(Buffer.from(s))); ctl.close() } catch (e) { try { ctl.error(e) } catch { /* 已经断了 */ } }
    },
  })
  return new Response(body, { headers: clip.length === undefined ? {} : { 'content-length': String(clip.length) } })
}
beforeEach(() => { extra = {}; asked = [] })

function setup(over: Partial<HandoffDeps> = {}) {
  const h = createPluginHandoffs({
    engine: async () => ({ url: 'http://127.0.0.1:1', token: 'key' }), pending, fetch: engine,
    vault: {
      root: () => (active?.startsWith('cloud://') ? null : active),
      resolve: (rel) => {
        const abs = path.resolve(root, rel), r = path.relative(root, abs)
        if (r.startsWith('..') || path.isAbsolute(r)) throw new Error('escapes')
        return { abs, rel: r }
      },
      resolvesInside,
      publish: async (_owner, at, _rel, fn) => { if (active !== at) throw new Error('vault changed'); await fn(); told.push(committed.length) },
      committed: (rel, bytes) => { committed.push([rel, bytes]) },
    },
    ...over,
  })
  const video = (id: string, sessionId = 's1') => ({ source: { sessionId, video: id, clip: 0 }, title: id })
  const start = (files: unknown[], id = 'h1', owner = 1) => h.call(owner, 'start', id, { from: 'studio', to: 'editor', scope: 's1', engines: ['studio-engine'], files }) as Promise<any>
  const op = (name: string, ...a: unknown[]) => h.call(1, name, 'h1', ...a) as Promise<any>
  return { h, video, start, op }
}
const gate = (): { open: () => void; at: Promise<void> } => { let open!: () => void; const at = new Promise<void>((r) => { open = r }); return { open, at } }
const make = async (op: (n: string, ...a: unknown[]) => Promise<any>): Promise<any> => op('folder', 'Work/Video', 'Tide')

describe('① 一次完整的交接', () => {
  it('新文件夹、按收的插件说的名字放好、文档最后写;原来的一个没动,什么都不多留', async () => {
    writeFileSync(path.join(root, 'cover.png'), 'picture')
    const { start, op, video } = setup()
    expect(await start([video('a'), video('b'), { source: { path: 'cover.png' }, title: 'cover' }])).toEqual({ ok: true })
    expect(await make(op)).toEqual({ ok: true, path: 'Work/Video/Tide', name: 'Tide' })
    expect(await op('save', 1, 'media/2.mp4')).toEqual({ ok: true, path: 'Work/Video/Tide/media/2.mp4', bytes: 12 })
    expect(await op('save', 0, 'media/1.mp4')).toMatchObject({ ok: true })
    expect(await op('save', 2, 'cover.png')).toMatchObject({ ok: true })
    expect(records()).toHaveLength(1)
    expect(committed).toEqual([]) // 做完才告诉别人
    expect(await op('finish', 'Tide.doc.md', 'uses both')).toEqual({ ok: true, path: 'Work/Video/Tide/Tide.doc.md' })
    expect(snapshot()).toEqual({
      'note.md': 'mine', 'cover.png': 'picture', Work: null, 'Work/Video': null, 'Work/Video/Tide': null, 'Work/Video/Tide/media': null,
      'Work/Video/Tide/media/1.mp4': 'first clip', 'Work/Video/Tide/media/2.mp4': 'second clip!', 'Work/Video/Tide/cover.png': 'picture', 'Work/Video/Tide/Tide.doc.md': 'uses both',
    })
    expect(committed.map(([p]) => p)).toEqual(['Work/Video/Tide/media/2.mp4', 'Work/Video/Tide/media/1.mp4', 'Work/Video/Tide/cover.png', 'Work/Video/Tide/Tide.doc.md'])
    expect(told.at(-1)).toBe(4) // 放开换库之前就说完了
    expect(records()).toEqual([])
    expect(await op('stop')).toEqual({ left: null }) // 做完之后再叫停,什么都不收
    expect(Object.keys(snapshot())).toHaveLength(10)
  })
  it('拷出来的是另一个文件,不是同一个文件的另一个名字', async () => {
    writeFileSync(path.join(root, 'cover.png'), 'picture')
    const { start, op } = setup()
    await start([{ source: { path: 'cover.png' }, title: 'cover' }]); await make(op); await op('save', 0, 'cover.png'); await op('finish', 'x.md', 'text')
    const [a, b] = await Promise.all(['cover.png', 'Work/Video/Tide/cover.png'].map((p) => fs.stat(path.join(root, p))))
    expect(a.ino).not.toBe(b.ino); expect([a.nlink, b.nlink]).toEqual([1, 1])
  })
})

describe('② 不覆盖', () => {
  it('名字被占就往后编号,已有的一个字节不动', async () => {
    mkdirSync(path.join(root, 'Work/Video/Tide'), { recursive: true }); writeFileSync(path.join(root, 'Work/Video/Tide/Tide.doc.md'), 'the first one')
    writeFileSync(path.join(root, 'Work/Video/Tide 2'), 'a file with that name')
    const { start, op, video } = setup()
    await start([video('a')])
    expect(await make(op)).toEqual({ ok: true, path: 'Work/Video/Tide 3', name: 'Tide 3' })
    await op('save', 0, '1.mp4'); await op('finish', 'Tide 3.doc.md', 'mine')
    expect(snapshot()).toMatchObject({ 'Work/Video/Tide/Tide.doc.md': 'the first one', 'Work/Video/Tide 2': 'a file with that name', 'Work/Video/Tide 3/Tide 3.doc.md': 'mine' })
  })
  it('落名的那一下名字已经有了:不盖,那个文件不算自己的,收拾时留着', async () => {
    const { start, op, video } = setup()
    await start([video('a')]); await make(op)
    writeFileSync(path.join(root, 'Work/Video/Tide/1.mp4'), 'someone else')
    expect(await op('save', 0, '1.mp4')).toMatchObject({ ok: false, code: 'exists', files: [0] })
    expect(await op('stop')).toEqual({ left: 'Work/Video/Tide' })
    expect(snapshot()).toEqual({ 'note.md': 'mine', Work: null, 'Work/Video': null, 'Work/Video/Tide': null, 'Work/Video/Tide/1.mp4': 'someone else' })
  })
  it('上层文件夹读不了:算失败,不当成没有', async () => {
    writeFileSync(path.join(root, 'Work'), 'a file')
    const { start, op, video } = setup()
    await start([video('a')])
    expect(await make(op)).toMatchObject({ ok: false })
    await op('stop')
    expect(snapshot()).toEqual({ 'note.md': 'mine', Work: 'a file' })
  })
})

describe('③ 只能交自己的', () => {
  const refused = async (files: (v: ReturnType<typeof setup>['video']) => unknown[], code: string, at?: number[]): Promise<void> => {
    const { start, op, video } = setup()
    expect(await start(files(video))).toMatchObject({ ok: false, code, ...(at ? { files: at } : {}) })
    expect(await make(op)).toMatchObject({ ok: false, code: 'stopped' })
    expect(snapshot()).toEqual({ 'note.md': 'mine' }); expect(records()).toEqual([])
  }
  it('别的对话里的片子,就算那条对话也是自己的模式', () => refused((v) => [v('a'), v('other')], 'refused', [1]))
  it('不是自己模式的对话', () => refused((v) => [v('chat', 'plain')], 'refused', [0]))
  it('没拍好的、文件已经不在的,一次说全', () => refused((v) => [v('a'), v('c'), v('d')], 'gone', [1, 2]))
  it('智库里没有的文件', () => refused(() => [{ source: { path: 'nope.png' }, title: '' }], 'gone', [0]))
  it.each(['../secret.txt', '/etc/hosts', '.obsidian/app.json', 'a/../../secret.txt'])('智库外面的、点开头的:%s', (p) => refused(() => [{ source: { path: p }, title: '' }], 'bad_request', [0]))
  it('智库里的链接指到外面', async () => {
    writeFileSync(path.join(dir, 'secret.txt'), 'secret'); symlinkSync(path.join(dir, 'secret.txt'), path.join(root, 'link.txt'))
    const { start } = setup()
    expect(await start([{ source: { path: 'link.txt' }, title: '' }])).toMatchObject({ ok: false, code: 'refused' })
  })
  it('智库里的文件在这台机器上叫什么都行;要写的名字得三个系统都能用', async () => {
    const odd = process.platform === 'win32' ? 'day 1.png' : 'Trip: "day" 1?.png'
    writeFileSync(path.join(root, odd), 'picture')
    const { start, op } = setup()
    expect(await start([{ source: { path: odd }, title: '' }])).toEqual({ ok: true })
    expect(await op('folder', 'Work', ' ..Ep 1: 上/下? ')).toEqual({ ok: true, path: 'Work/Ep 1 上 下', name: 'Ep 1 上 下' })
    for (const p of ['CON.mp4', 'a/nul', 'a:b.mp4', 'end.']) expect(await op('save', 0, p)).toMatchObject({ code: 'bad_request' })
    expect(await op('save', 0, 'ok.png')).toMatchObject({ ok: true })
    expect(await op('finish', 'x.md', '')).toMatchObject({ code: 'bad_request' }) // 空文档分不出是写完了还是写到一半
    expect(await op('finish', 'x.md', 'text')).toMatchObject({ ok: true })
  })
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('读不了的文件:不把完整路径说出去', async () => {
    writeFileSync(path.join(root, 'locked.png'), 'x'); chmodSync(path.join(root, 'locked.png'), 0)
    const { start, op } = setup()
    await start([{ source: { path: 'locked.png' }, title: '' }]); await make(op)
    expect(await op('save', 0, 'a.png')).toEqual({ ok: false, code: 'failed', message: 'EACCES', files: [0] })
  })
  it('收的插件只能往新文件夹里写,别的窗口也插不进来', async () => {
    const { h, start, op, video } = setup()
    await start([video('a')])
    expect(await op('save', 0, '1.mp4')).toMatchObject({ code: 'bad_request' }) // 还没有文件夹
    await make(op)
    for (const p of ['../note.md', '/note.md', '.hidden/1.mp4', '']) expect(await op('save', 0, p)).toMatchObject({ code: 'bad_request' })
    expect(await op('finish', '../note.md', 'x')).toMatchObject({ code: 'bad_request' })
    expect(await op('folder', 'Work', 'Second')).toMatchObject({ code: 'bad_request' })
    expect(await h.call(2, 'save', 'h1', 0, '1.mp4')).toMatchObject({ code: 'stopped' })
    expect(await h.call(2, 'stop', 'h1')).toEqual({ left: null })
    expect(await op('save', 0, '1.mp4')).toMatchObject({ ok: true })
  })
  it('没有本机智库(没打开,或者开的是云端的)', async () => {
    for (const at of [null, 'cloud://x']) { active = at; expect(await setup().start([{ source: { sessionId: 's1', video: 'a', clip: 0 }, title: '' }])).toMatchObject({ ok: false, code: 'no_library' }) }
  })
})

describe('④ 断在一半', () => {
  const clean = { 'note.md': 'mine' }
  /** 第一个拷好了,第二个断掉。 */
  const second = async (clip: Partial<Clip>, over: Partial<HandoffDeps> = {}) => {
    extra = { x: { session: 's1', ...clip } }
    const s = setup(over)
    await s.start([s.video('a'), s.video('x')]); await make(s.op); await s.op('save', 0, 'media/1.mp4')
    return s
  }
  it.each<[string, Partial<Clip>]>([
    ['断流', { stream: (send) => { send('half'); throw new Error('reset') } }],
    ['少字节', { stream: (send) => { send('half') }, length: 99 }],
  ])('%s:说得出是第几个,全部收回', async (_n, clip) => {
    const { op } = await second(clip)
    expect(await op('save', 1, 'media/2.mp4')).toMatchObject({ ok: false, code: 'failed', files: [1] })
    expect(await op('finish', 'x.md', 'text')).toMatchObject({ ok: false, code: 'unfinished', files: [1] })
    expect(await op('stop')).toEqual({ left: null })
    expect(snapshot()).toEqual(clean); expect(records()).toEqual([])
  })
  it('一直没有新数据', async () => {
    const { op } = await second({ stream: async (send) => { send('half'); await new Promise(() => {}) } }, { idleMs: 60 })
    expect(await op('save', 1, 'media/2.mp4')).toMatchObject({ ok: false, code: 'failed', message: 'the file stopped arriving' })
    await op('stop'); expect(snapshot()).toEqual(clean)
  })
  it('源文件一读就卡住(断了线的网络盘):到时候就断,叫停也不用等它', async () => {
    writeFileSync(path.join(root, 'far.mov'), 'x')
    const real = fs.open
    const spy = vi.spyOn(fs, 'open').mockImplementation(async (...a) => { const h = await real(...a); if (String(a[0]).endsWith('far.mov')) h.read = (() => new Promise(() => {})) as never; return h })
    try {
      const { start, op } = setup({ idleMs: 60 })
      await start([{ source: { path: 'far.mov' }, title: '' }]); await make(op)
      expect(await op('save', 0, 'a.mov')).toMatchObject({ ok: false, code: 'failed', message: 'the file stopped arriving' })
      expect(await op('stop')).toEqual({ left: null })
      const slow = setup({ idleMs: 60_000 })
      await slow.start([{ source: { path: 'far.mov' }, title: '' }]); await make(slow.op)
      const saving = slow.op('save', 0, 'a.mov'); await expect.poll(() => Object.keys(snapshot()).some((n) => n.startsWith('.forsion-handoff'))).toBe(true)
      expect(await slow.op('stop')).toEqual({ left: null })
      expect(await saving).toMatchObject({ ok: false, code: 'stopped' })
      expect(snapshot()).toEqual({ ...clean, 'far.mov': 'x' })
    } finally { spy.mockRestore() }
  })
  it('空间不够', async () => {
    let n = 0
    const full: typeof fs.open = async (...a) => {
      const h = await fs.open(...a)
      if (++n === 2) h.writeFile = async () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) }
      return h
    }
    const { op } = await second({ body: 'more' }, { io: { open: full } })
    expect(await op('save', 1, 'media/2.mp4')).toMatchObject({ ok: false, code: 'full', files: [1] })
    await op('stop'); expect(snapshot()).toEqual(clean)
  })
  it('拷到一半换了智库:停下,旧库里收干净,新库一个字节不写', async () => {
    const half = gate()
    const { h, op } = await second({ stream: async (send) => { send('half'); half.open(); await new Promise(() => {}) } })
    const saving = op('save', 1, 'media/2.mp4')
    await half.at
    active = path.join(dir, 'other'); mkdirSync(active)
    h.vaultChanged(active)
    expect(await saving).toMatchObject({ ok: false, code: 'library_changed' })
    expect(await op('save', 1, 'media/2.mp4')).toMatchObject({ code: 'library_changed' })
    expect(await op('stop')).toEqual({ left: null })
    expect(snapshot()).toEqual(clean); expect(snapshot(active)).toEqual({})
    active = root // 换回来还能再来一次
    expect(await h.call(1, 'start', 'h2', { files: [{ source: { sessionId: 's1', video: 'a', clip: 0 }, title: '' }], engines: ['studio-engine'] })).toEqual({ ok: true })
  })
  it('新文件夹被用户改名挪走了:停下,挪走的那份不动', async () => {
    const { op } = await second({ body: 'more' })
    renameSync(path.join(root, 'Work/Video/Tide'), path.join(root, 'Kept'))
    expect(await op('save', 1, 'media/2.mp4')).toMatchObject({ ok: false, code: 'changed' })
    expect(await op('stop')).toEqual({ left: 'Work/Video/Tide' }) // 我们的东西跟着它走了,不能说什么都没留下
    expect(snapshot()).toEqual({ ...clean, Kept: null, 'Kept/media': null, 'Kept/media/1.mp4': 'first clip' })
  })
  it('拷好的那段已经被用户换掉、旁边多了别人的文件:都留着,并且说在哪', async () => {
    const { op } = await second({ stream: () => { throw new Error('reset') } })
    writeFileSync(path.join(root, 'Work/Video/Tide/media/1.mp4'), 'edited by the user'); writeFileSync(path.join(root, 'Work/Video/Tide/mine.txt'), 'x')
    await op('save', 1, 'media/2.mp4')
    expect(await op('stop')).toEqual({ left: 'Work/Video/Tide' })
    expect(snapshot()).toMatchObject({ 'Work/Video/Tide/media/1.mp4': 'edited by the user', 'Work/Video/Tide/mine.txt': 'x' })
  })
  it.each(['transient', 'persistent', 'replaced'] as const)('cleans up directories after an EPERM: %s', async (scenario) => {
    const { op } = await second({ body: 'more' })
    const media = path.join(root, 'Work/Video/Tide/media')
    const moved = path.join(root, 'Moved')
    const rmdir = fs.rmdir
    let attempts = 0
    const spy = vi.spyOn(fs, 'rmdir').mockImplementation(async (target, options) => {
      if (target === media && (++attempts === 1 || scenario === 'persistent')) {
        if (scenario === 'replaced') {
          await fs.rename(media, moved)
          await fs.mkdir(media)
        }
        throw Object.assign(new Error('directory is busy'), { code: 'EPERM' })
      }
      return rmdir(target, options)
    })
    try {
      expect(await op('stop')).toEqual({ left: scenario === 'transient' ? null : 'Work/Video/Tide' })
      expect(attempts).toBe({ transient: 2, persistent: 3, replaced: 1 }[scenario])
      if (scenario === 'transient') expect(snapshot()).toEqual(clean)
      else expect(await fs.readdir(media)).toEqual([])
      if (scenario === 'replaced') expect(await fs.readdir(moved)).toEqual([])
    } finally { spy.mockRestore() }
  })
  it('窗口没了:收拾干净,回来时说一次', async () => {
    const half = gate()
    const { h, op } = await second({ stream: async (send) => { send('half'); half.open(); await new Promise(() => {}) } })
    const saving = op('save', 1, 'media/2.mp4')
    await half.at; h.ownerGone(1); await saving
    await expect.poll(() => snapshot()).toEqual(clean)
    await expect.poll(() => JSON.parse(readFileSync(path.join(pending, 'h1.json'), 'utf8')).cut).toEqual({ left: null })
    expect(await h.call(1, 'interrupted', 'studio', 'other')).toBeNull()
    expect(await h.call(1, 'interrupted', 'studio', 's1')).toEqual({ to: 'editor', titles: ['a', 'x'], left: null })
    expect(await h.call(1, 'interrupted', 'studio', 's1')).toBeNull(); expect(records()).toEqual([])
  })

  /** 应用在这一刻没了:记录照此刻的样子搬到另一个文件夹,那个进程号早就不在了。 */
  const quit = async (): Promise<string> => {
    const later = path.join(dir, 'later'); mkdirSync(later)
    const [name] = records(), p = JSON.parse(readFileSync(path.join(pending, name), 'utf8'))
    writeFileSync(path.join(later, name), JSON.stringify({ ...p, pid: 2 ** 30 }))
    return later
  }
  it('应用退出:下次启动照记录收拾,连写了一半的临时文件;用户自己放进去的留着', async () => {
    const half = gate()
    const { op } = await second({ stream: async (send) => { send('half'); half.open(); await new Promise(() => {}) } })
    void op('save', 1, 'media/2.mp4'); await half.at
    await expect.poll(() => Object.entries(snapshot()).some(([n, body]) => n.startsWith('.forsion-handoff.tmp-') && body === 'half')).toBe(true)
    writeFileSync(path.join(root, 'Work/Video/Tide/mine.txt'), 'x')
    const next = setup({ pending: await quit() }).h
    expect(await next.call(1, 'interrupted', 'studio', 's1')).toEqual({ to: 'editor', titles: ['a', 'x'], left: 'Work/Video/Tide' })
    expect(snapshot()).toEqual({ ...clean, Work: null, 'Work/Video': null, 'Work/Video/Tide': null, 'Work/Video/Tide/mine.txt': 'x' })
  })
  it('recovers handoffs whose directory records predate birthtime checks', async () => {
    await second({ body: 'more' })
    const later = await quit(), [name] = records(), file = path.join(later, name)
    const record = JSON.parse(readFileSync(file, 'utf8'))
    for (const mark of record.marks) if (mark.kind === 'folder') mark.id = mark.id.split(':').slice(0, 2).join(':')
    writeFileSync(file, JSON.stringify(record))
    const next = setup({ pending: later }).h
    expect(await next.call(1, 'interrupted', 'studio', 's1')).toMatchObject({ left: null })
    expect(snapshot()).toEqual(clean)
  })
  it('退出时文档已经在了:是做完的,一个都不收', async () => {
    const stuck = gate()
    let n = 0
    const slow: typeof fs.link = async (a, b) => { await fs.link(a, b); if (++n === 2) { stuck.open(); await new Promise(() => {}) } }
    const { start, op, video } = setup({ io: { link: slow } })
    await start([video('a')]); await make(op); await op('save', 0, '1.mp4')
    void op('finish', 'Tide.doc.md', 'done'); await stuck.at
    const next = setup({ pending: await quit() }).h
    expect(await next.call(1, 'interrupted', 'studio', 's1')).toBeNull()
    expect(snapshot()).toEqual({ ...clean, Work: null, 'Work/Video': null, 'Work/Video/Tide': null, 'Work/Video/Tide/1.mp4': 'first clip', 'Work/Video/Tide/Tide.doc.md': 'done' })
  })
  it('记录读不出来、智库这会儿不在、那个进程还活着:都先放着', async () => {
    const { op } = await second({ body: 'more' })
    const later = await quit(), [name] = records(), file = path.join(later, name), was = JSON.parse(readFileSync(file, 'utf8')), before = snapshot()
    for (const text of ['', '{', JSON.stringify({ ...was, pid: process.ppid }), JSON.stringify({ ...was, root: path.join(dir, 'unplugged') })]) {
      writeFileSync(file, text)
      expect(await setup({ pending: later }).h.call(1, 'interrupted', 'studio', 's1')).toBeNull()
      expect(readFileSync(file, 'utf8')).toBe(text); expect(snapshot()).toEqual(before)
    }
    await op('stop')
  })
  it('隔了很久才再打开:先照记录收拾,收不了的才作废;一天没动静的记录,那个进程号不算数', async () => {
    const old = new Date(Date.now() - 40 * 24 * 60 * 60_000)
    await second({ body: 'more' })
    const later = await quit(), [name] = records(), file = path.join(later, name), was = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...was, root: path.join(dir, 'unplugged') })); utimesSync(file, old, old)
    await setup({ pending: later }).h.recovered; expect(readdirSync(later)).toEqual([])
    writeFileSync(file, JSON.stringify({ ...was, pid: process.ppid })); utimesSync(file, old, old)
    expect(await setup({ pending: later }).h.call(1, 'interrupted', 'studio', 's1')).toMatchObject({ left: null })
    expect(snapshot()).toEqual(clean)
  })
})

describe('⑤ 文档只在文件都在的时候写', () => {
  it.each<[string, (at: string) => void]>([['被删了', (f) => rmSync(f)], ['被改过', (f) => writeFileSync(f, 'edited')]])('拷好的文件%s', async (_n, hurt) => {
    const { start, op, video } = setup()
    await start([video('a'), video('b')]); await make(op); await op('save', 0, '1.mp4'); await op('save', 1, '2.mp4')
    hurt(path.join(root, 'Work/Video/Tide/2.mp4'))
    expect(await op('finish', 'x.md', 'text')).toMatchObject({ ok: false, code: 'changed', files: [1] })
    expect(existsSync(path.join(root, 'Work/Video/Tide/x.md'))).toBe(false)
    await op('stop')
    expect(existsSync(path.join(root, 'Work/Video/Tide/1.mp4'))).toBe(false)
  })
  it('没有硬链接的卷也一样:不盖、能写完', async () => {
    const none: typeof fs.link = async () => { throw Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP' }) }
    const { start, op, video } = setup({ io: { link: none } })
    await start([video('a')]); await make(op); await op('save', 0, '1.mp4')
    expect(await op('finish', 'x.md', 'ok')).toMatchObject({ ok: true })
    expect(snapshot()).toMatchObject({ 'Work/Video/Tide/1.mp4': 'first clip', 'Work/Video/Tide/x.md': 'ok' })
  })
  it('取片时才向引擎要片子,一次一段', async () => {
    const { start, op, video } = setup()
    await start([video('a'), video('b')])
    expect(asked.filter((x) => x.startsWith('GET') && x.includes('/clips/'))).toEqual([])
    await make(op); await op('save', 1, '1.mp4')
    expect(asked.filter((x) => x.startsWith('GET') && x.includes('/clips/'))).toEqual(['GET /agent/video-tickets/b/clips/0'])
  })
})
