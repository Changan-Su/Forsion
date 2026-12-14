import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import fc from 'fast-check'
import { expect, it } from 'vitest'
import { encodeDest } from '@amadeus-shared/assets'
import { loadPage } from '@amadeus-shared/compiler'
import { resolvePageName } from '@amadeus-shared/links'
import { VaultIndex } from './vaultIndex'
import { VaultManager } from './vaultManager'

const runs = { seed: 16092026, numRuns: 30 }
async function withVault(files: Record<string, string>, check: (index: VaultIndex, root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'index-property-'))
  try {
    for (const [p, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, p)), { recursive: true })
      await writeFile(join(root, p), text)
    }
    const vault = new VaultManager()
    vault.setRoot(root)
    const index = new VaultIndex(vault)
    await index.build()
    await check(index, root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const paths = ['Root.md', 'Root.fd/deep/A.md', 'Root.fd/deep/A.fd/B.md', 'x/A.md', 'x/Z.md', 'B.md', 'Root.fd2/D.md']
const link = fc.constantFrom('A', 'B', 'Z', 'Root', '/B', 'x/A', 'Root.fd/deep/A', 'missing/A', 'D', 'x\\Z.md')
const graph = fc.array(fc.uniqueArray(link, { maxLength: 5 }), { minLength: paths.length, maxLength: paths.length })

it('626c8413c • the backlinks and sync preview agree with a direct graph traversal, including cycles and .fd descendants', async () => {
  await fc.assert(fc.asyncProperty(graph, fc.boolean(), async (edges, folder) => {
    const files = Object.fromEntries(paths.map((p, i) => [p, edges[i].map(t => '[[' + t + ']]').join('\n')]))
    const sorted = [...paths].sort()
    const links = (p: string) => edges[paths.indexOf(p)].map(t => resolvePageName(t, sorted, p))
    await withVault(files, async index => {
      for (const target of paths) {
        expect(index.backlinks(target).map(b => b.path).sort()).toEqual(sorted.filter(p => p !== target && links(p).includes(target)))
      }
      const root = folder ? 'x' : 'Root.md'
      const seeds = sorted.filter(p => folder ? p.startsWith('x/') : p === root || p.startsWith('Root.fd/'))
      const reachable = new Set(seeds)
      for (const p of reachable) {
        for (const t of links(p)) if (t) reachable.add(t)
        for (const child of paths) if (child.startsWith(p.slice(0, -3) + '.fd/')) reachable.add(child)
      }
      expect(await index.relatedClosure(root, folder ? 'folder' : 'page')).toEqual({
        pages: [...reachable].filter(p => !seeds.includes(p)).sort(), files: [],
        subPages: folder ? [] : seeds.filter(p => p !== root),
      })
    })
  }), runs)
})

it('ad3bbfba9 • exclusive attachments never include directories or a file shared by basename', async () => {
  await fc.assert(fc.asyncProperty(fc.nat(), fc.boolean(), fc.constantFrom('![[', '[[', '![]('), async (n, shared, prefix) => {
    const file = 'asset-' + n + '.png'
    const ref = prefix + file + (prefix.endsWith('(') ? ')' : ']]')
    await withVault({ 'a.md': ref + ' [dir](./folder.fd)', 'folder.fd/b.md': shared ? '[[other/' + file.toUpperCase() + ']]' : '', [file]: 'data' },
      async index => { expect(await index.exclusiveAssets('a.md')).toEqual(shared ? [] : [file]) })
  }), runs)
})

it('6abef17b5 / 133a34d31 • a rebuild publishes complete icon snapshots and retains intervening removals', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), fc.constantFrom('\n', '\r\n'), fc.integer({ min: 1, max: 8 }), fc.nat(),
    async (bom, eol, count, n) => {
      const keys = Array.from({ length: count }, (_, i) => 'p' + i + '.md')
      const files = Object.fromEntries(keys.map(p => [p, (bom ? '\uFEFF' : '') + ['---', 'icon: 🌱', '---', 'body'].join(eol)]))
      await withVault(files, async index => {
        const icons = Object.fromEntries(keys.map(p => [p, '🌱']))
        const pending = index.build()
        expect(index.pageIcons()).toEqual(icons)
        const removed = keys[n % count]
        index.remove(removed)
        delete icons[removed]
        await pending
        expect(index.pageIcons()).toEqual(icons)
      })
    }), runs)
})

it('19920aa98 • edits, rename, remove and rebuild keep nearby embeds, legacy blocks and backlinks in sync', async () => {
  const actions = fc.array(fc.constantFrom('update', 'remove', 'rename', 'build'), { minLength: 2, maxLength: 12 })
  await fc.assert(fc.asyncProperty(actions, async steps => {
    const host = 'x/Host.md', near = 'x/A.md', far = 'A.md'
    const note = (v: number) => '# H\n\nvalue-' + v + ' ^anchor\n'
    await withVault({ [host]: '[[A]]', [far]: note(0), [near]: note(1) }, async (index, root) => {
      let version = 1
      const check = () => {
        const owner = version ? near : far
        expect(index.backlinks(owner).map(b => b.path)).toEqual([host])
        expect(index.backlinks(version ? far : near)).toEqual([])
        expect(index.resolveBlock('A|300', host)?.path).toBe(owner)
        expect(index.resolveBlock('A#H|alias', host)?.content).toBe(note(version).trim())
        expect(index.resolveBlock('A#^anchor', host)?.content).toBe('value-' + version)
        expect(index.resolveBlock('Legacy#3')?.content).toBe(version ? 'block-' + version : undefined)
      }
      await writeFile(join(root, 'Legacy.md'), '<!-- a 3 -->\nblock-1\n')
      await index.update('Legacy.md')
      check()
      for (const [i, step] of steps.entries()) {
        version = step === 'remove' || step === 'rename' ? 0 : i + 2
        if (!version) {
          await rm(join(root, near), { force: true })
          if (step === 'rename') {
            await writeFile(join(root, 'Moved.md'), note(i))
            await index.rename(near, 'Moved.md')
          } else index.remove(near)
          index.remove('Legacy.md')
        } else {
          await writeFile(join(root, near), note(version))
          await writeFile(join(root, 'Legacy.md'), '<!-- a 3 -->\nblock-' + version + '\n')
          if (step === 'build') await index.build()
          else { await index.update(near); await index.update('Legacy.md') }
        }
        check()
      }
    })
  }), runs)
}, 15000)

it('ad3bbfba9 • sync selects the literal percent filename and deletion never proposes its decoded sibling', async () => {
  await fc.assert(fc.asyncProperty(fc.nat(), fc.constantFrom('%20', '%41', '%25'), async (id, escape) => {
    const name = 'a' + escape + id + '.png', other = decodeURIComponent(name)
    const image = '![](' + encodeURIComponent(name) + ')'
    await withVault({ 'n.md': image, 'Other.md': image.replace('](', '](dir/'),
      [name]: 'literal', [other]: 'other', ['dir/' + name]: 'literal', ['dir/' + other]: 'other' },
      async index => {
        expect((await index.relatedClosure('n.md', 'page')).files).toEqual([name])
        expect((await index.relatedClosure('Other.md', 'page')).files).toEqual(['dir/' + name])
      })
    await withVault({ 'n.md': image.replace('](', '](dir/'), ['dir/' + name]: 'literal', ['dir/' + other]: 'other' },
      async index => expect(await index.exclusiveAssets('n.md')).toEqual(['dir/' + name]))
    await withVault({ 'wiki.md': '![[' + name + ']]', [name]: 'literal', [other]: 'other' },
      async index => expect(await index.exclusiveAssets('wiki.md')).toEqual([name]))
    const code = ['~~~', image, '~~~', '\x60' + image + '\x60'].join('\n')
    await withVault({ 'dir/missing.md': image, 'example.md': code, [name]: 'unrelated' },
      async index => {
        for (const p of ['dir/missing.md', 'example.md']) {
          expect((await index.relatedClosure(p, 'page')).files).toEqual([])
          expect(await index.exclusiveAssets(p)).toEqual([])
        }
      })
  }), runs)
})

it('203a6f2af • a v2 block arriving after the final directory listing survives cleanup on disk', async () => {
  await fc.assert(fc.asyncProperty(fc.nat(), fc.boolean(), async (id, junk) => {
    const folder = 'note.amadeus', root = await mkdtemp(join(tmpdir(), 'late-v2-'))
    try {
      const vault = new VaultManager()
      vault.setRoot(root)
      const io = vault.pageIO('note.md')
      await mkdir(join(root, folder))
      await io.writeFile('note.md', '![[note.amadeus/b_aa.block.md]]\n')
      await io.writeFile(folder + '/index.json', JSON.stringify({ blocks: { b_aa: {} } }))
      await io.writeFile(folder + '/b_aa.block.md', 'source')
      if (junk) await io.writeFile(folder + '/.DS_Store', 'metadata')
      const list = io.listDir
      const late = folder + '/b_' + id + '.block.md'
      let injected = false
      io.listDir = async rel => {
        const snapshot = await list(rel)
        if (rel === folder && !snapshot.includes('index.json')) {
          await io.writeFile(late, 'late ' + id)
          injected = true
        }
        return snapshot
      }
      await loadPage(io, 'note.md', '2026-12-12T00:00:00Z')
      expect(injected).toBe(true)
      expect(await readFile(join(root, late), 'utf8')).toBe('late ' + id)
      expect(await io.readFile('note.md')).toContain('source')
    } finally { await rm(root, { recursive: true, force: true }) }
  }), { seed: 12112026, numRuns: 12 })
})

it('ad3bbfba9 • encoded Markdown punctuation never selects the filename prefix for deletion', async () => {
  const characters = process.platform === 'win32' ? ['#'] : ['#', '|']
  await fc.assert(fc.asyncProperty(fc.nat(), fc.constantFrom(...characters), async (id, ch) => {
    const other = 'img' + id + '.png', name = other + ch + 'end.png'
    const image = '![](' + encodeURIComponent(name) + ')'
    await withVault({ 'n.md': image, [name]: 'mine', [other]: 'unrelated' }, async index => {
      expect((await index.relatedClosure('n.md', 'page')).files).toEqual([name])
      expect(await index.exclusiveAssets('n.md')).toEqual([name])
    })
    await withVault({ 'n.md': image, 'other.md': '![](' + name + ')', [name]: 'shared', [other]: 'unrelated' },
      async index => {
        expect(await index.exclusiveAssets('n.md')).toEqual([])
        expect(await index.exclusiveAssets('other.md')).toEqual([])
      })
  }), runs)
})

it('ad3bbfba9 • bracketed image destinations with spaces never select a shorter sibling', async () => {
  await fc.assert(fc.asyncProperty(fc.nat(), fc.boolean(), async (id, title) => {
    const prefix = 'a#' + id + '.png'
    const name = prefix + ' copy (1).png'
    const image = '![](<' + name + '>' + (title ? ' "Caption"' : '') + ')'
    await withVault({ 'n.md': image, [name]: 'image', [prefix]: 'different' }, async index => {
      expect((await index.relatedClosure('n.md', 'page')).files).toEqual([name])
      expect(await index.exclusiveAssets('n.md')).toEqual([name])
    })
    await withVault({ 'n.md': image, 'other.md': '![](' + encodeDest(name) + ')', [name]: 'shared', [prefix]: 'different' },
      async index => {
        expect(await index.exclusiveAssets('n.md')).toEqual([])
        expect(await index.exclusiveAssets('other.md')).toEqual([])
      })
  }), runs)
})

it('ad3bbfba9 • a shared file survives Markdown titles with escaped closing delimiters', async () => {
  await fc.assert(fc.asyncProperty(fc.nat(), fc.constantFrom('()', "''", '""'), async (id, quotes) => {
    const file = 'manual' + id + '.pdf'
    const title = quotes[0] + 'version \\' + quotes[0] + 'revised\\' + quotes[1] + ' text' + quotes[1]
    await withVault({ 'a.md': '[A](' + file + ')', 'b.md': '[B](' + file + ' ' + title + ')', [file]: 'shared' }, async index => {
      expect(await index.exclusiveAssets('a.md')).toEqual([])
      expect(await index.exclusiveAssets('b.md')).toEqual([])
    })
  }), runs)
})
