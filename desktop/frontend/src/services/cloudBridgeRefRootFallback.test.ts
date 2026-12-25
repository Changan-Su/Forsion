/**
 * 云桥 resolveRef:带 '/' 的引用页相对落空 → 回退按库根解析(镜像桌面 vaultManager.resolveAttachment,2026-10-20)。
 * 起因:网页版独立白板 / db 视图传 pagePath = ref = 完整 vault 相对路径,页相对会双拼目录
 * (`A.fd/B.fd/A.fd/B.fd/画板.excalidraw.md`)→ 子文件夹里的白板 / db 一律「文件缺失」,库根的不受影响。
 * 存在与否逐个真 GET 判,不看树缓存(Codex 评审:缓存陈旧时会把页相对的新文件判成不在、改读写库根那份)。
 * 负对照(实跑过):去掉回退 → 前两条红(status missing);改回按树缓存判 → 「陈旧缓存」那条红;库根候选排在补 .md 之前 →
 * 「补 .md 优先」那条红(读库根二进制答 400)。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCloudAmadeusBridge } from '../../../../web/src/amadeus/cloudBridge'
import { emptyDb, serializeDb } from '../../../shared/amadeus/db/schema'

const DRAW = 'WMOSv11/MOC-Tisy.fd/Prelude v11.10.1.fd/画板 2026-10-15 18.49.46.excalidraw.md'
const DB = 'WMOSv11/sub/Tisyhub.db'
const SCENE = '# Excalidraw Data\n\n## Drawing\n```json\n{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}\n```\n'
const DBFILE = serializeDb(emptyDb('Tisyhub'))
const rows = new Map<string, string>()
/** 每次文本写入(PUT /file)落到的路径。 */
const puts: string[] = []
/** 云端按扩展名存成 binary 的行:文本端点 GET /file 答 400(server routes.ts BINARY)。 */
const binary = new Set<string>()
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  rows.clear(); binary.clear(); puts.length = 0
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v) },
    removeItem: (k: string) => { data.delete(k) },
  })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.stubGlobal('location', { origin: 'https://cloud.test', reload: vi.fn() })
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    const end = url.pathname.split('/').pop()
    if (end === 'vaults') return json(200, { vaults: [{ id: 'v1' }] })
    if (end === 'tree') {
      const entries = [...rows.keys(), ...binary].map((path) => ({ path, kind: 'page', seq: 1 }))
      return json(200, { pages: [], files: entries.map((e) => ({ path: e.path, size: 0 })), folders: [], entries, seq: 1 })
    }
    if (end === 'file' && init?.method === 'PUT') {
      const { path, content } = JSON.parse(String(init.body)) as { path: string; content: string }
      puts.push(path)
      rows.set(path, content)
      return json(200, { path, seq: 2 })
    }
    if (end === 'file') {
      const p = url.searchParams.get('path') ?? ''
      if (binary.has(p)) return json(400, { code: 'BINARY' })
      const body = rows.get(p)
      return body === undefined ? json(404, { detail: 'not found' }) : json(200, { path: p, content: body, seq: 1 })
    }
    return json(404, { detail: `unhandled ${url.pathname}` })
  }))
})

const bridge = () => createCloudAmadeusBridge({ apiBase: 'https://cloud.test/api', getToken: () => 'h.e30.s', onAuthError: vi.fn() })

describe('resolveRef 库根回退', () => {
  it('独立白板:子文件夹里的画板读得到,path 是原路径', async () => {
    rows.set(DRAW, SCENE)
    const r = await bridge().readDrawing(DRAW, DRAW)
    expect(r).toMatchObject({ status: 'ok', path: DRAW })
  })

  it('独立 db:子文件夹里的 .db 读得到', async () => {
    rows.set(DB, DBFILE)
    const r = await bridge().readDatabase(DB, DB)
    expect(r).toMatchObject({ status: 'ok', path: DB })
  })

  it('页相对引用照旧优先:两处都有同名文件时取页目录下那份', async () => {
    rows.set('notes/sub/b.excalidraw.md', SCENE)
    rows.set('sub/b.excalidraw.md', SCENE)
    const r = await bridge().readDrawing('notes/page.md', 'sub/b.excalidraw.md')
    expect(r).toMatchObject({ status: 'ok', path: 'notes/sub/b.excalidraw.md' })
  })

  it('陈旧缓存:树取过之后别处新建了页相对那份,仍读页相对的(不落到库根同名)', async () => {
    rows.set('sub/c.db', DBFILE)
    const b = bridge()
    await b.readDatabase('notes/page.md', 'sub/c.db') // 树缓存里只有库根那份
    rows.set('notes/sub/c.db', DBFILE)
    const r = await b.readDatabase('notes/page.md', 'sub/c.db')
    expect(r).toMatchObject({ status: 'ok', path: 'notes/sub/c.db' })
  })

  it('补 .md 优先于库根:页相对的 x.excalidraw.md 排在库根同名 x.excalidraw 之前', async () => {
    rows.set('notes/sub/b.excalidraw.md', SCENE)
    binary.add('sub/b.excalidraw')
    const r = await bridge().readDrawing('notes/page.md', 'sub/b.excalidraw')
    expect(r).toMatchObject({ status: 'ok', path: 'notes/sub/b.excalidraw.md' })
  })
})

// 独立视图和 CAS 重读传 pagePath = ref = 已解析的路径:那是文件身份,同名目录或别处的同名文件都不能顶替它(#907)。
describe('pagePath = ref:只认这一个文件', () => {
  const named = (name: string): string => serializeDb(emptyDb(name))

  it('db:A/A/data.db 存在时仍读写 A/data.db,另一份内容不变', async () => {
    const shadow = named('shadow')
    rows.set('A/data.db', named('intended'))
    rows.set('A/A/data.db', shadow)
    const b = bridge()
    const r = await b.readDatabase('A/data.db', 'A/data.db')
    expect(r).toMatchObject({ status: 'ok', path: 'A/data.db', data: { name: 'intended' } })
    if (r.status !== 'ok') return
    expect(await b.writeDatabaseCas!(r.path, { ...r.data, name: 'edited' }, r.version!)).toMatchObject({ ok: true })
    expect(puts).toEqual(['A/data.db'])
    expect(rows.get('A/data.db')).toContain('edited')
    expect(rows.get('A/A/data.db')).toBe(shadow)
  })

  it('白板:A/A/ 下有同名文件时仍读 A/ 下那份', async () => {
    rows.set('A/board.excalidraw.md', SCENE)
    rows.set('A/A/board.excalidraw.md', `${SCENE}shadow`)
    const r = await bridge().readDrawing('A/board.excalidraw.md', 'A/board.excalidraw.md')
    expect(r).toEqual({ status: 'ok', path: 'A/board.excalidraw.md', source: SCENE })
  })

  it('库根的 data.db 不被子文件夹里的同名文件顶替', async () => {
    rows.set('A/data.db', named('nested'))
    rows.set('data.db', named('root'))
    const r = await bridge().readDatabase('data.db', 'data.db')
    expect(r).toMatchObject({ status: 'ok', path: 'data.db', data: { name: 'root' } })
  })

  it('文件名里的 %25 按原文读,不解码成另一个文件', async () => {
    rows.set('A/50%25.db', named('literal'))
    rows.set('A/50%.db', named('decoded'))
    const r = await bridge().readDatabase('A/50%25.db', 'A/50%25.db')
    expect(r).toMatchObject({ status: 'ok', path: 'A/50%25.db', data: { name: 'literal' } })
  })

  it.each(['A/data.db', 'data.db'])('精确文件缺失 → missing,不落到别处的同名 db:%s', async (path) => {
    rows.set('A/A/data.db', DBFILE)
    expect(await bridge().readDatabase(path, path)).toEqual({ status: 'missing' })
  })

  it.each(['A/board.excalidraw.md', 'board.excalidraw.md'])('精确文件缺失 → missing,不落到别处的同名白板:%s', async (path) => {
    rows.set('A/A/board.excalidraw.md', SCENE)
    expect(await bridge().readDrawing(path, path)).toEqual({ status: 'missing' })
  })

  it('笔记里的引用照旧页相对优先:A/note.md 引用 A/data.db 取 A/A/data.db', async () => {
    rows.set('A/data.db', DBFILE)
    rows.set('A/A/data.db', DBFILE)
    const r = await bridge().readDatabase('A/note.md', 'A/data.db')
    expect(r).toMatchObject({ status: 'ok', path: 'A/A/data.db' })
  })
})
