import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { compileDashboardRecipe, type DashboardRecipe } from '@amadeus-shared/dashboardRecipe'
import { compile } from '@amadeus-shared/compiler/compile'
import { readDash3Layout, readDash3Pins, readDash3Sized, setDash3InFm, setDash3PinsInFm, setDash3SizedInFm } from '@amadeus-shared/dashboard3'
import { setFmExtraOnSource } from '@amadeus-shared/db/pageFrontmatter'

type Cards = DashboardRecipe['cards']
const engine = vi.hoisted(() => ({
  files: {} as Record<string, string>, bases: {} as Record<string, any>, writes: 0,
  known: true, unreadable: false, reject: '' as '' | 'before' | 'after', before: undefined as undefined | (() => void), second: undefined as undefined | ((id: string, options: any) => string),
}))
const version = (text: string) => createHash('sha256').update(text).digest('hex')
vi.mock('../services/backendService', () => ({
  homeBase: async (_: unknown, name: string) => {
    if (engine.unreadable) throw Error('Unreadable base')
    engine.before?.()
    return engine.known ? { known: true, page: version(engine.files[name]), base: engine.bases[name] ?? null } : { file: null }
  },
  readHomeDashboard: async (_: unknown, _owner: string, name: string) => name in engine.files ? { text: engine.files[name], version: version(engine.files[name]) } : null,
  saveHomeDashboard: async (_: unknown, _owner: string, name: string, text: string, expected: any) => {
    if (engine.reject === 'before' || expected.from !== version(engine.files[name])) throw Error('Conflict')
    engine.writes++
    const undo = text === engine.files[name] ? null : { text: engine.files[name], after: version(text) }
    engine.files[name] = text
    engine.bases[name] = { ...expected.base, undo }
    if (engine.reject === 'after') throw Error('Lost the answer')
    return { version: version(text) }
  },
}))
vi.mock('./homeFile', async original => {
  const real = await original<typeof import('./homeFile')>()
  return {
    ...real,
    starterVersion: (t: 'today' | 'writing') => engine.second && t === 'today' ? 2 : real.starterVersion(t),
    starterText: (t: 'today' | 'writing', id: string, options: any, v?: number) =>
      engine.second && t === 'today' && v !== 1 ? engine.second(id, options) : real.starterText(t, id, options, v),
  }
})
const { decodeHome, starterText, starterVersion } = await import('./homeFile')
const { mergeStarter, starterKeyFor, updateStarter } = await import('./homeStarter')

const name = 'Today.dashboard.md'
const sha = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 8)
const view = (id: string, w = 6, h = 2, type = 'home-' + id): Cards[number] => ({ kind: 'view', id, type, w, h })
const page = (cards: Cards, fm?: Record<string, unknown>) => {
  const file = compileDashboardRecipe({ cards }, { pageId: 'pg_x' })
  if (!file.ok) throw Error(file.error)
  return fm ? setFmExtraOnSource(file.text, fm) : file.text
}
const read = (text: string) => {
  const p = decodeHome(text, name, false), fm = p.manifest.fmExtra ?? ''
  const placed = readDash3Layout(fm), pinned = readDash3Pins(fm), manual = readDash3Sized(fm)
  if (!placed.ok || !pinned.ok || !manual.ok) throw Error('Unreadable layout')
  const layout = placed.layout
  return {
    fm, layout, pins: pinned.pins, sized: manual.ids, manifest: p.manifest,
    content: Object.fromEntries(Object.entries(p.blocks).map(([id, b]) => [id, b.content])) as Record<string, string>,
    order: Object.keys(layout).sort((a, b) => layout[a].order - layout[b].order),
  }
}
type Page = ReturnType<typeof read>
/** An edit the way the grid makes one: change the parsed page, then compile it back. */
const edit = (text: string, change: (p: Page) => void) => {
  const p = read(text)
  change(p)
  const fm = setDash3SizedInFm(setDash3PinsInFm(setDash3InFm(p.fm, p.layout)!, p.pins)!, p.sized)!
  const out = compile({ ...p.manifest, fmExtra: fm }, p.content)
  decodeHome(out, name, false)
  return out
}
const reorder = (p: Page, order: string[]) => order.forEach((id, i) => { p.layout[id].order = i })
const remove = (p: Page, id: string) => {
  delete p.content[id]; delete p.layout[id]; delete p.pins[id]
  p.sized = p.sized.filter(x => x !== id)
  delete p.manifest.blocks[id]
  p.manifest.root.children = p.manifest.root.children
    .map(row => ({ ...row, columns: row.columns.map(c => ({ ...c, children: c.children.filter(x => x.ref !== id) })).filter(c => c.children.length) }))
    .filter(row => row.columns.length)
  reorder(p, p.order.filter(x => x !== id))
}

it('keeps the bytes of every template that has been handed out', () => {
  const all = (t: 'today' | 'writing', v: number) => [[true, true], [true, false], [false, true], [false, false]]
    .map(([calendar, muse]) => sha(starterText(t, 'pg_x', { calendar, muse }, v)))
  expect(all('today', 1)).toEqual(['4452091b', 'a48cf94e', '8fc4caf7', '6012c507'])
  expect(new Set(all('writing', 1))).toEqual(new Set(['e8d7a9de']))
  // A new version needs its own line here; the lines above never change.
  expect([starterVersion('today'), starterVersion('writing')]).toEqual([1, 1])
})

describe('mergeStarter', () => {
  const base = page([view('a', 12), view('b'), view('c'), view('d', 12)], { cover: 'old.png', dashboard_background: { version: 1 } })
  const next = page([view('new', 12), view('a', 12, 4), view('c'), view('d', 12)], { cover: 'new.png', dashboard_background: { version: 2 } })

  it('turns an untouched page into exactly the new template', () => {
    const out = read(mergeStarter(base, next, base, name)!), want = read(next)
    expect([out.order, out.layout, out.content]).toEqual([want.order, want.layout, want.content])
    expect(out.fm).toContain('new.png')
  })
  it('returns the very same text when the template did not change', () => {
    const mine = edit(base, p => { p.layout.a.h = 7; remove(p, 'b') })
    expect(mergeStarter(base, base, mine, name)).toBe(mine)
  })
  it('puts new cards after an arrangement the person made, and leaves that arrangement alone', () => {
    const mine = edit(base, p => reorder(p, ['d', 'c', 'b', 'a']))
    const out = read(mergeStarter(base, next, mine, name)!)
    expect(out.order).toEqual(['d', 'c', 'a', 'new'])
    expect(out.layout.a).toMatchObject({ w: 12, h: 2 })
  })
  it('keeps a dropped card that was edited, resized, pinned or sized by hand', () => {
    const changes: ((p: Page) => void)[] = [
      p => { p.content.b += '\nmine' }, p => { p.layout.b.h = 5 }, p => { p.pins.b = { row: 0, col: 6 } }, p => { p.sized = ['b'] },
    ]
    for (const change of changes) {
      const mine = edit(base, change)
      const out = read(mergeStarter(base, next, mine, name)!), was = read(mine)
      expect(out.order).toContain('b')
      expect([out.content.b, out.layout.b.h, out.pins.b, out.sized]).toEqual([was.content.b, was.layout.b.h, was.pins.b, was.sized])
    }
  })
  it('does not bring back a removed card or repeat a view already on the page', () => {
    const removed = edit(base, p => remove(p, 'c'))
    expect(read(mergeStarter(base, next, removed, name)!).order).not.toContain('c')
    const own = edit(base, p => {
      p.content.mine = read(page([view('mine', 6, 2, 'home-new')])).content.mine
      p.layout.mine = { order: 4, w: 6, h: 2 }
      p.manifest.blocks.mine = { type: 'markdown' }
      p.manifest.root.children.at(-1)!.columns.at(-1)!.children.push({ ref: 'mine' })
    })
    expect(read(mergeStarter(base, next, own, name)!).order).not.toContain('new')
  })
  it('takes the cover and its framing together, and only when neither was changed', () => {
    for (const mine of [setFmExtraOnSource(base, { cover: 'mine.png' }), setFmExtraOnSource(base, { dashboard_background: { version: 1, x: 3 } }), setFmExtraOnSource(base, { cover: undefined })]) {
      const out = read(mergeStarter(base, next, mine, name)!), was = read(mine)
      const cover = (fm: string) => fm.split('\n').filter(l => /cover|background|version|x:/.test(l))
      expect(cover(out.fm)).toEqual(cover(was.fm))
    }
  })
  it('keeps unknown frontmatter and never reuses a released card id', () => {
    const mine = setFmExtraOnSource(base, { tags: ['mine'], anything: 'else' })
    const out = mergeStarter(base, next, mine, name)!
    expect(out).toContain('anything: else')
    expect(read(out).fm).toMatch(/tags/)
  })
  it('gives up on a page it cannot read back exactly', () => {
    expect(mergeStarter(base, next, base + '\nstray text', name) === null || mergeStarter(base, next, base + '\nstray text', name)!.includes('stray text')).toBe(true)
    expect(mergeStarter(base, next, base.replace(/^dashboard3:.*$/m, 'dashboard3: ['), name)).toBeNull()
    expect(mergeStarter('not a page', next, base, name)).toBeNull()
  })

  it('never loses, changes, moves or restores anything the person did', () => {
    let seed = 7
    const rand = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n
    for (let round = 0; round < 40; round++) {
      const ids = ['a', 'b', 'c', 'd', 'e', 'f']
      const some = () => ids.filter(() => rand(3)).sort(() => rand(2) - .5).map(id => view(id, 4 + rand(3) * 4, 2 + rand(3)))
      const from = page([view('z', 12), ...some()]), to = page([...some(), view('y', 12)])
      const before = read(from)
      const gone = before.order.filter(() => !rand(5)).slice(0, before.order.length - 1)
      const noted = before.order.filter(id => !gone.includes(id) && !rand(4))
      const sized = before.order.filter(id => !gone.includes(id) && !rand(4))
      const mine = edit(edit(from, p => { for (const id of noted) p.content[id] += '\nnote'; for (const id of sized) p.layout[id].h = 9 }),
        p => { let q = p; for (const id of gone) { remove(q, id); q.order = q.order.filter(x => x !== id) } })
      const shuffled = !rand(2) ? edit(mine, p => reorder(p, [...p.order].reverse())) : mine
      const merged = mergeStarter(from, to, shuffled, name)
      expect(merged).not.toBeNull()
      const out = read(merged!), was = read(shuffled)
      for (const id of gone) expect(out.order).not.toContain(id)
      for (const id of noted) expect(out.content[id]).toBe(was.content[id])
      for (const id of sized) expect(out.layout[id].h).toBe(9)
      // Order numbers without gaps: opening the page must not trigger a rewrite of its own.
      expect(out.order.map(id => out.layout[id].order)).toEqual(out.order.map((_, i) => i))
      if (shuffled !== mine || sized.length || gone.length) {
        const kept = was.order.filter(id => out.order.includes(id))
        expect(out.order.filter(id => kept.includes(id))).toEqual(kept)
      }
      // Running it again on its own result changes nothing.
      expect(mergeStarter(to, to, merged!, name)).toBe(merged)
    }
  }, 60_000)
})

describe('updateStarter', () => {
  const second = (id: string, { muse }: { muse: boolean }) => setFmExtraOnSource((() => {
    const file = compileDashboardRecipe({ cards: [view('welcome', 12), view('clock', 12, 3), view('week'), view('tasks'), ...(muse ? [view('brief')] : []), view('recent', 12)] }, { pageId: id })
    if (!file.ok) throw Error(file.error)
    return file.text
  })(), { cover: 'second.png' })
  const first = () => starterText('today', 'pg_x', { calendar: true, muse: true }, 1)
  const run = async (current = () => true) => {
    const text = engine.files[name]
    return updateStarter({} as never, 'me', name, { text, version: version(text) }, current)
  }
  beforeEach(() => {
    const store: Record<string, string> = {}
    vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v } })
    localStorage.setItem(starterKeyFor('me', 'today'), JSON.stringify({ id: 'pg_x', name }))
    Object.assign(engine, { files: { [name]: first() }, bases: {}, writes: 0, known: true, unreadable: false, reject: '', before: undefined, second })
  })

  it('brings an old untouched home up to date once, naming the new cards', async () => {
    const out = await run()
    expect(read(out.file.text).order).toEqual(['welcome', 'clock', 'week', 'tasks', 'brief', 'recent'])
    expect(out.undo).toMatchObject({ text: first(), after: out.file.version, types: ['home-clock'], fresh: true })
    expect(engine.bases[name]).toMatchObject({ template: 'today', version: 2, options: { calendar: true, muse: true } })
    const again = await run()
    expect(engine.writes).toBe(1)
    expect(again.undo).toMatchObject({ types: ['home-clock'], fresh: false })
  })
  it('treats what is missing from an edited old home as removed', async () => {
    engine.files[name] = edit(setFmExtraOnSource(first(), { cover: undefined, dashboard_background: undefined }), p => { remove(p, 'brief') })
    const out = await run()
    expect(read(out.file.text).order).toEqual(['welcome', 'week', 'tasks', 'recent', 'clock'])
    expect(out.file.text).not.toMatch(/^cover:/m)
  })
  it('does not add back what an undo took away', async () => {
    await run()
    engine.files[name] = first(); engine.bases[name].undo = null
    const out = await run()
    expect(out).toEqual({ file: { text: first(), version: version(first()) } })
    expect(engine.writes).toBe(1)
  })
  it('follows a renamed home and ignores one it did not hand out', async () => {
    const renamed = 'Mine.dashboard.md'
    engine.files = { [renamed]: first() }
    const out = await updateStarter({} as never, 'me', renamed, { text: first(), version: version(first()) }, () => true)
    expect(out.undo?.fresh).toBe(true)
    engine.files = { [name]: first().replace('pg_x', 'pg_other') }
    expect((await run()).undo).toBeUndefined()
    expect(engine.writes).toBe(1)
  })
  it.each([
    ['an engine that keeps no bases', () => { engine.known = false }],
    ['an unreadable base', () => { engine.unreadable = true }],
    ['a base from a newer app', () => { engine.bases[name] = { template: 'today', version: 3, options: {}, text: first(), undo: null } }],
    ['a base of another template', () => { engine.bases[name] = { template: 'writing', version: 1, options: {}, text: first(), undo: null } }],
    ['a home made without a base by a later app', () => localStorage.setItem(starterKeyFor('me', 'today'), JSON.stringify({ id: 'pg_x', name, version: 2 }))],
    ['a missing record', () => localStorage.setItem(starterKeyFor('me', 'today'), '{broken')],
    ['a page that does not parse', () => { engine.files[name] = first().replace(/^dashboard3:.*$/m, 'dashboard3: [') }],
  ])('writes nothing with %s', async (_, prepare) => {
    prepare()
    const before = engine.files[name]
    expect(await run()).toEqual({ file: { text: before, version: version(before) } })
    expect([engine.writes, engine.files[name]]).toEqual([0, before])
  })
  it('writes nothing after the account or vault changed', async () => {
    expect((await run(() => false)).undo).toBeUndefined()
    expect(engine.writes).toBe(0)
  })
  it('shows what is on disk when saving keeps failing, and offers the undo when only the answer was lost', async () => {
    engine.reject = 'before'
    expect(await run()).toEqual({ file: { text: first(), version: version(first()) } })
    engine.reject = 'after'
    const lost = await run()
    expect(lost.file).toEqual({ text: engine.files[name], version: version(engine.files[name]) })
    expect(lost.undo?.text).toBe(first())
    expect(engine.writes).toBe(1)
  })
  it('never shows the page from before an update another read or window has just made', async () => {
    // The file was read first; the update lands before the base is asked for, or before the save.
    const publish = () => {
      const text = second('pg_x', { muse: true })
      engine.files[name] = text
      engine.bases[name] = { template: 'today', version: 2, options: { calendar: true, muse: true }, text, undo: { text: first(), after: version(text) } }
    }
    engine.before = () => { engine.before = undefined; publish() }
    const early = await run()
    engine.files[name] = first(); engine.bases = {}
    let asked = 0
    const late = await run(() => { if (!asked++) publish(); return true })
    for (const out of [early, late]) {
      expect(out.file).toEqual({ text: engine.files[name], version: version(engine.files[name]) })
      expect(out.undo).toMatchObject({ text: first(), types: ['home-clock'] })
    }
    expect(engine.writes).toBe(0)
  })
})
