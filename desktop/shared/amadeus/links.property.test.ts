import fc from 'fast-check'
import { expect, it } from 'vitest'
import { resolveRenderPage } from '../../frontend/src/amadeus/lib/renderPageLink'
import { legacyWinRel, slashRel } from '../../frontend/src/amadeus/lib/vaultFiles'
import { fromAssetUrl, joinRel, normPath, rebaseFileRefs, relFrom, toAssetUrl, toDisplayMarkdown, toStoredMarkdown } from './assets'
import { linkMentionInText, mentionHits, noteLinkTargets } from './linkIndex'
import { decodeCharRefs, linkTarget, parseTags, resolvePageName } from './links'
import { rewriteNoteRefs } from './rewriteNoteRefs'
import { parseSearchQuery, tagLineHits, tagSearchRemote } from './tagQuery'

const runs = { seed: 271279, numRuns: 100 }
const segment = fc.constantFrom('A', 'a', '课题', 'Å', 'A\u030a', 'İ', 'Plan.fd', 'a.md', 'two words', ' space ')
const folder = fc.array(segment, { maxLength: 3 }).map(parts => parts.join('/'))
const path = fc.tuple(folder, segment, fc.constantFrom('.md', '.MD')).map(([d, n, ext]) => (d ? d + '/' : '') + n + ext)
const newline = fc.constantFrom('\n', '\r\n')

it('23fbd5307 • immutable page snapshots resolve like the canonical search, including collisions and reorders', () => {
  fc.assert(fc.property(fc.array(path, { minLength: 1, maxLength: 16 }), path, fc.nat(), (list, source, n) => {
    const p = list[n % list.length]
    const leaf = p.split('/').pop()!
    const pages = [...list, leaf, 'Plan.fd/nested/' + leaf, 'A/' + leaf, 'a/' + leaf]
    for (const snapshot of [pages, [...pages].reverse(), list.slice(1)]) {
      for (const name of [p, '/' + p, p.replaceAll('/', '\\'), leaf, leaf.slice(0, -3), p.toUpperCase(), 'absent', '.md']) {
        for (const src of [source, 'A/X.md', 'Plan.md', undefined]) {
          expect(resolveRenderPage(name, snapshot, src)).toBe(resolvePageName(name, snapshot, src))
        }
      }
    }
  }), runs)
})

it('8b0d4ae29 • only Windows vaults migrate legacy relative keys, idempotently', () => {
  fc.assert(fc.property(path, p => {
    const rel = 'folder/' + p
    const win = legacyWinRel(rel, 'C:\\vault')!
    expect(slashRel(win, 'C:\\vault')).toBe(rel)
    expect(slashRel(rel, 'C:\\vault')).toBe(rel)
    expect(slashRel(win, '/vault')).toBe(win)
    expect(slashRel('C:\\' + win, 'C:\\vault')).toBe('C:\\' + win)
  }), runs)
})

it('ba1eee325 / fbfc07482 • renames preserve alias delimiters, anchors and fenced or inline examples', () => {
  fc.assert(fc.property(fc.boolean(), fc.constantFrom('|', '\\|'), fc.constantFrom('', '#H', '#^id'),
    fc.integer({ min: 4, max: 10 }), newline, segment, (embed, sep, anchor, len, eol, label) => {
      const ref = (name: string) => (embed ? '!' : '') + '[[' + name + anchor + sep + label + ']]'
      const fence = '~'.repeat(len)
      const code = [fence + 'md', '~~~', ref('Old'), fence, '\x60' + ref('Old') + '\x60', ''].join(eol)
      const plan = { pairs: new Map([['Old.md', 'New.md']]), pagesBefore: ['Old.md'], pagesAfter: ['New.md'] }
      expect(linkTarget('Old' + anchor + sep + label)).toBe('Old')
      expect(rewriteNoteRefs(code + ref('Old'), 'src.md', 'src.md', plan)).toBe(code + ref('New'))
    }), runs)
})

it('626c8413c / ee31e01bc • examples and application references never add note edges or code tags', () => {
  fc.assert(fc.property(fc.constantFrom('~', '\x60'), fc.integer({ min: 3, max: 10 }), newline, fc.nat(), (ch, n, eol, k) => {
    const fence = ch.repeat(n)
    const md = [fence + 'md', '[[hidden]] #hidden', fence, '\x60[[hidden]] #hidden\x60',
      '[[app://sample]] [[window://sample]] [[T' + k + ']] #work/n' + k].join(eol)
    expect(noteLinkTargets(md)).toEqual(['T' + k])
    expect(parseTags(md)).toEqual(['work/n' + k])
  }), runs)
})

it('bf591a4db • linking one occurrence changes only its bytes, including on duplicate mixed-ending lines', () => {
  fc.assert(fc.property(fc.array(newline, { minLength: 1, maxLength: 20 }), fc.nat(), (eols, n) => {
    const i = n % eols.length
    const lines = eols.map(eol => 'see Target now' + eol)
    const original = lines.join('')
    const { raw, occ, col, match } = mentionHits(original, original, ['target'])[i]
    const hit = { raw: raw!, occ: occ!, col: col!, match: match! }
    lines[i] = 'see [[Target|Target]] now' + eols[i]
    expect(linkMentionInText(original, hit, 'Target|Target')).toBe(lines.join(''))
    expect(linkMentionInText(original.replaceAll('Target', 'changed'), hit, 'Target')).toBeNull()
  }), runs)
})

it('cffdcdd03 • tag reveal counts every occurrence before keyword narrowing, excluding code', () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 25 }), newline, (n, eol) => {
    const text = ('#a #a \x60#a\x60' + eol).repeat(n) + 'match #a'
    expect(tagLineHits(text, [], parseSearchQuery('tag:a match'), ['match'])).toEqual([
      { line: n + 1, text: 'match #a', tagIndex: n * 2 },
    ])
  }), runs)
})

it('4a25e7820 • numeric references preserve line positions and leave code samples intact', () => {
  fc.assert(fc.property(fc.array(fc.constantFrom('&#10;', '&#13;', '&#x41;', '&#x540E;'), { minLength: 1 }), newline, (refs, eol) => {
    const text = refs.join(eol)
    expect(decodeCharRefs(text).split('\n')).toHaveLength(refs.length)
    expect(decodeCharRefs('~~~' + eol + text + eol + '~~~')).toBe('~~~' + eol + text + eol + '~~~')
  }), runs)
})

it('79fbc3e96 / 3a9211ec6 / 67fbcadf5 • attachments round-trip across folders without rewriting code examples', () => {
  fc.assert(fc.property(folder, folder, fc.nat(), (dir, target, n) => {
    const p = (target ? target + '/' : '') + 'export (' + n + ').png'
    expect(normPath(joinRel(dir, relFrom(dir, p)))).toBe(p)
    const url = toAssetUrl(p)
    expect(fromAssetUrl(url)).toBe(p)
    const raw = toStoredMarkdown('![x](' + url + ')', dir)
    const display = toDisplayMarkdown(raw, dir)
    expect(normPath(fromAssetUrl(display.slice(5, -1))!)).toBe(p)
    expect(toStoredMarkdown(display, dir)).toBe(raw)
    const example = '\x60' + raw + '\x60'
    expect(toDisplayMarkdown(example, dir)).toBe(example)
  }), runs)
})

it('30e64a5f7 / 86f49b315 • moving out and back preserves attachment bytes and never repairs an already missing file', async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 7 }), newline, fc.nat(),
    fc.constantFrom('%2520', '%20', '%23', '%E5%9B%BE'), async (depth, eol, n, encoded) => {
      const name = 'x-' + encoded + n + '.png'
      const has = (p: string) => p === 'notes/' + decodeURIComponent(name)
      const old = 'notes/post.md', moved = 'other/'.repeat(depth) + 'post.md'
      const tail = eol + '![](gone.png)' + eol
      const md = '![](' + name + ')' + tail
      const result = await rebaseFileRefs(md, old, moved, null, has)
      expect(result).toBe('![](' + '../'.repeat(depth) + 'notes/' + name + ')' + tail)
      expect(await rebaseFileRefs(result, moved, old, null, has)).toBe(md)
    }), runs)
})

it('a23ce4f7e / 55afc6a5a • retry after a move only rebases first-read links outside metadata and examples', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), newline, fc.integer({ min: 3, max: 12 }), fc.nat(), async (bom, eol, len, id) => {
    const fresh = '![](fresh' + id + '.png)'
    const fence = '~'.repeat(len)
    const intro = (bom ? '\uFEFF' : '') + ['---', 'cover: "' + fresh + '"', '---', fence, fresh, fence, ''].join(eol)
    const old = '![](photo.png)'
    const seen = new Set<string>()
    const move = (text: string, opts: { only?: Set<string>; seen?: Set<string> }) =>
      rebaseFileRefs(text, 'notes/n.md', 'notes/deep/n.md', null, () => true, opts)
    const expected = intro + '![](../photo.png)'
    expect(await move(intro + old, { seen })).toBe(expected)
    expect(await move(intro + old + eol + fresh, { only: seen })).toBe(expected + eol + fresh)
  }), runs)
})

it('f9086a530 • a cloud tag query counts matching documents toward its limit, including late keywords', async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 50, max: 120 }), fc.integer({ min: 1, max: 8 }), async (skip, limit) => {
    const paths = Array.from({ length: skip + limit }, (_, i) => String(i).padStart(3, '0') + '.md')
    const docs = await tagSearchRemote(parseSearchQuery('tag:work needle'), {
      listTags: async () => [{ tag: 'work/project', count: paths.length }],
      pagesByTag: async () => paths, allPages: async () => paths, textSearch: async () => [],
      readText: async path => '#work/project ' + (path >= paths[skip] ? 'needle' : 'other'),
    }, limit)
    expect(docs.map(hit => hit.path)).toEqual(paths.slice(skip))
  }), { ...runs, numRuns: 25 })
})
