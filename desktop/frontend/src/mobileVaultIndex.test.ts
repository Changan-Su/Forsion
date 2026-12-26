import fc from 'fast-check'
import { describe, it, expect } from 'vitest'
// 运行时再导:静态导入会把 mobile 的源码(path-browserify 无类型)拉进 desktop 的 tsc
const MOBILE_INDEX = '../../../mobile/src/amadeus/vaultIndex'
// 手机本地库的索引(mobile/src/amadeus/vaultIndex.ts):同一篇的读取交错时只认最后发起的那次(Codex 评审 2026-11-19)
describe('手机库索引:同一篇的更新交错', () => {
  it('手机只保留在途读取的令牌，失败后不保留路径或旧正文', async () => {
    const { VaultIndex } = await import(/* @vite-ignore */ MOBILE_INDEX)
    let fail!: (error: Error) => void
    const index = new VaultIndex({
      getRoot: () => 'Notes', absPath: (p: string) => p, isPagePath: () => true,
      readTextAbs: () => new Promise<string>((_, reject) => { fail = reject }),
    })
    const update = index.update('Work.md')
    expect(typeof index.pending.get('Work.md')).toBe('symbol')
    fail(Error('EIO'))
    await update
    expect(index.pending.size).toBe(0)
    expect(index).not.toHaveProperty('unread')
    expect(index.fallback).toBeUndefined()
    expect(index.resolveBlock('Work')).toBeNull()
  })

  it('早发起、晚读完的那次不覆盖后一次;remove 之后迟到的读不把那篇塞回去', async () => {
    const texts: Record<string, string> = { 'n.md': '# n\n\nold #oldtag\n' }
    const gates: Array<() => void> = []
    const vault = {
      getRoot: () => '/vault',
      isPagePath: (p: string) => p.endsWith('.md'),
      absPath: (p: string) => p,
      listPages: async () => Object.keys(texts),
      readTextAbs: async (p: string) => { const t = texts[p]; await new Promise<void>((r) => gates.push(r)); if (t == null) throw new Error('gone'); return t },
    }
    const { VaultIndex } = await import(/* @vite-ignore */ MOBILE_INDEX)
    const idx = new VaultIndex(vault)
    const first = idx.update('n.md') // reads "old"
    texts['n.md'] = '# n\n\nnew #newtag\n'
    const second = idx.update('n.md') // reads "new"
    gates[1](); await second
    gates[0](); await first
    const dump = JSON.stringify((idx as unknown as { entries: Map<string, unknown> }).entries.get('n.md'))
    expect(dump).toContain('newtag')
    expect(dump).not.toContain('oldtag')
    const late = idx.update('n.md')
    idx.remove('n.md')
    gates[2](); await late
    expect((idx as unknown as { entries: Map<string, unknown> }).entries.has('n.md')).toBe(false)
  })
})

it('489c2eb70 / dbe312775 • pending reads cannot revive removed notes or newly registered plugin files', async () => {
  const { VaultIndex } = await import(/* @vite-ignore */ MOBILE_INDEX)
  await fc.assert(fc.asyncProperty(fc.array(fc.nat(), { minLength: 2, maxLength: 9 }),
    fc.constantFrom('keep', 'remove', 'plugin'), async (order, action) => {
      const gates: Array<() => void> = []
      let plugin = false
      const index = new VaultIndex({
        getRoot: () => '/vault', absPath: (p: string) => p,
        isPagePath: (p: string) => !plugin || !p.endsWith('.deck.md'),
        readTextAbs: () => new Promise<string>(r => {
          const version = gates.length
          gates.push(() => r('data-v' + version + ' [[A]]'))
        }),
      })
      const page = 'p.deck.md'
      const reads = order.map(() => index.update(page))
      if (action === 'remove') index.remove(page)
      if (action === 'plugin') { plugin = true; await index.update(page) }
      for (const i of order.map((_, i) => i).sort((a, b) => order[a] - order[b])) {
        gates[i]()
        await reads[i]
      }
      const kept = action === 'keep'
      expect(index.search('data')).toHaveLength(kept ? 1 : 0)
      expect(index.resolveBlock('p.deck')?.content).toBe(kept ? 'data-v' + (order.length - 1) + ' [[A]]' : undefined)
    }), { seed: 19112026, numRuns: 50 })
})

it('mobile searches literal phrases including separators with or without tag filters', async () => {
  const { VaultIndex } = await import(/* @vite-ignore */ MOBILE_INDEX)
  await fc.assert(fc.asyncProperty(fc.constantFrom('-', '_', '/', '.', ' '), fc.nat(), async (sep, n) => {
    const index = new VaultIndex({
      getRoot: () => '/vault', absPath: (p: string) => p, isPagePath: () => true,
      readTextAbs: async () => 'word' + sep + n + ' #work/project',
    })
    await index.update('a.md')
    for (const suffix of ['', ' tag:work']) {
      expect(index.search('word ' + n + suffix)).toHaveLength(sep === ' ' ? 1 : 0)
      expect(index.search('word' + sep + n + suffix)).toHaveLength(1)
    }
  }), { seed: 16122025, numRuns: 30 })
})

it('a mobile rescan hides trashed paths immediately, even with a previous scan and a read outstanding', async () => {
  const { VaultIndex } = await import(/* @vite-ignore */ MOBILE_INDEX)
  await fc.assert(fc.asyncProperty(fc.nat(), fc.boolean(), fc.boolean(), async (id, nested, overlap) => {
    const name = 'A' + id, path = (nested ? 'folder/' : '') + name + '.md'
    const kept = 'folder-old/B.md'
    let paths = [path, kept], pause = false
    const release: (() => void)[] = []
    const index = new VaultIndex({
      getRoot: () => '/vault', absPath: (p: string) => p, isPagePath: () => true,
      listPages: async () => paths.slice(),
      readTextAbs: async (p: string) => {
        if (p === kept) return '[[Still here]] ![[Source#3]]'
        if (pause) await new Promise<void>(r => release.push(r))
        return 'before trash'
      },
    })
    await index.build()
    expect(index.resolveBlock(name)?.path).toBe(path)
    pause = true
    const late = index.update(path)
    if (overlap) { void index.build(); await Promise.resolve() }
    paths = [kept]
    const scan = index.build(nested ? 'folder' : path)
    expect(index.resolveBlock(name)).toBeNull()
    expect(index.resolveBlock('B')?.path).toBe(kept)
    expect(index.blockBacklinks('Source#3').map((hit: { path: string }) => hit.path)).toEqual([kept])
    for (const done of release) done()
    await late
    expect(index.resolveBlock(name)).toBeNull()
    await scan
    expect(index.search('before trash')).toEqual([])
    const rescan = index.build()
    expect(index.resolveBlock('B')?.path).toBe(kept)
    await rescan
  }), { seed: 12122026, numRuns: 30 })
})

it('a failed mobile refresh cannot erase a successful scan, but an explicit removal still wins', async () => {
  const { VaultIndex } = await import(/* @vite-ignore */ MOBILE_INDEX)
  await fc.assert(fc.asyncProperty(fc.nat(), fc.boolean(), async (id, removed) => {
    const page = 'file-' + id + '.md'
    let release: (() => void) | undefined
    const index = new VaultIndex({
      getRoot: () => '/vault', absPath: (p: string) => p, isPagePath: () => true,
      listPages: async () => [page],
      readTextAbs: async () => {
        if (release) throw new Error('temporary read failure')
        await new Promise<void>(r => { release = r })
        return 'fresh'
      },
    })
    const scan = index.build()
    await Promise.resolve()
    await index.update(page)
    if (removed) index.remove(page)
    release!()
    await scan
    expect(index.resolveBlock(page)?.content).toBe(removed ? undefined : 'fresh')
  }), { seed: 17112026, numRuns: 30 })
})
