import { parse } from 'yaml'
import { compile } from '@amadeus-shared/compiler/compile'
import { bumpNextId, generateColumnId, generateRowId } from '@amadeus-shared/compiler/names'
import { parseWidget } from '@amadeus-shared/dashboard'
import { readDash3Layout, readDash3Pins, readDash3Sized, setDash3InFm, setDash3PinsInFm, setDash3SizedInFm, type Dash3Layout } from '@amadeus-shared/dashboard3'
import { setFmExtraOnSource } from '@amadeus-shared/db/pageFrontmatter'
import { homeBase, readHomeDashboard, saveHomeDashboard, type HomeBase, type HomeFile, type HomeUndo } from '../services/backendService'
import type { EngineTarget } from '../services/engine/targets'
import { decodeHome, starterText, starterVersion, type Starter } from './homeFile'
import { preference } from './homeDestination'

// The cover and its framing are one decision: taking the new cover with the old framing, or the
// other way round, would show neither the template nor what the person chose.
const coverKeys = ['cover', 'cover_y', 'dashboard_background'] as const

function board(text: string, name: string) {
  const page = decodeHome(text, name, false)
  const fm = page.manifest.fmExtra ?? ''
  const layout = readDash3Layout(fm), pins = readDash3Pins(fm), sized = readDash3Sized(fm)
  if (!layout.ok || !pins.ok || !sized.ok) throw Error('Unreadable layout')
  const content = Object.fromEntries(Object.entries(page.blocks).map(([id, b]) => [id, b.content])) as Record<string, string>
  const ids = Object.keys(content)
  // A card without a position, or a position without a card, is a page this code cannot reason about.
  if (ids.some(id => !layout.layout[id]) || Object.keys(layout.layout).length !== ids.length) throw Error('Unplaced cards')
  const meta = (parse(fm) ?? {}) as Record<string, unknown>
  return {
    page, content, layout: layout.layout, pins: pins.pins, sized: new Set(sized.ids),
    order: ids.sort((a, b) => layout.layout[a].order - layout.layout[b].order || a.localeCompare(b)),
    cover: Object.fromEntries(coverKeys.map(k => [k, meta[k]])) as Record<string, unknown>,
  }
}
type Board = ReturnType<typeof board>
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const viewType = (content: string) => { const w = parseWidget(content); return w?.kind === 'view' ? w.opts.type : undefined }

/**
 * Carry the changes from `base` to `next` over to `mine`, a page made from `base` and edited since.
 * Only parts still identical to `base` move; everything the person added, changed, moved, resized or
 * removed stays as it is. Returns `mine` itself when nothing applies, and null when any of the three
 * cannot be read back exactly, in which case nothing may be written.
 */
export function mergeStarter(base: string, next: string, mine: string, name: string): string | null {
  try {
    const b = board(base, name), n = board(next, name), m = board(mine, name)
    const has = (x: Board, id: string) => Object.prototype.hasOwnProperty.call(x.content, id)
    const placed = (id: string) => equal([m.layout[id].w, m.layout[id].h], [b.layout[id].w, b.layout[id].h]) &&
      equal(m.pins[id], b.pins[id]) && m.sized.has(id) === b.sized.has(id)
    const untouched = (id: string) => m.content[id] === b.content[id] && placed(id)
    // Cards of the new template go to the end, unless the whole arrangement is still the template's own.
    const arranged = !equal(m.order, b.order) || !m.order.every(placed)
    const types = new Set(Object.values(m.content).map(viewType))
    const added = n.order.filter(id => !has(b, id) && !has(m, id) && !(viewType(n.content[id]) && types.has(viewType(n.content[id]))))
    const dropped = m.order.filter(id => has(b, id) && !has(n, id) && untouched(id))
    const stay = m.order.filter(id => !dropped.includes(id))
    const order = arranged ? [...stay, ...added]
      : [...n.order.filter(id => stay.includes(id) || added.includes(id)), ...stay.filter(id => !has(n, id))]

    const content: Record<string, string> = {}
    const layout: Dash3Layout = {}, pins = { ...m.pins }, sized = new Set(m.sized)
    order.forEach((id, i) => {
      const fresh = added.includes(id)
      content[id] = fresh || (has(b, id) && has(n, id) && m.content[id] === b.content[id]) ? n.content[id] : m.content[id]
      const follow = fresh || (!arranged && has(n, id))
      layout[id] = { ...(follow ? n : m).layout[id], order: i }
      if (!arranged && has(n, id)) {
        if (n.pins[id]) pins[id] = n.pins[id]; else delete pins[id]
        if (n.sized.has(id)) sized.add(id); else sized.delete(id)
      }
    })
    for (const id of dropped) { delete pins[id]; sized.delete(id) }

    const manifest = structuredClone(m.page.manifest)
    for (const id of dropped) { delete manifest.blocks[id]; manifest.nextId = bumpNextId(manifest.nextId, id) }
    if (dropped.length) manifest.root.children = manifest.root.children
      .map(row => ({ ...row, columns: row.columns.map(c => ({ ...c, children: c.children.filter(x => !dropped.includes(x.ref)) })).filter(c => c.children.length) }))
      .filter(row => row.columns.length)
    for (const id of added) {
      manifest.blocks[id] = { type: 'markdown' }
      manifest.nextId = bumpNextId(manifest.nextId, id)
      const row = manifest.root.children.at(-1)
      if (row) row.columns.at(-1)!.children.push({ ref: id })
      else manifest.root.children.push({ type: 'row', id: generateRowId(), columns: [{ id: generateColumnId(), width: 1, children: [{ ref: id }] }] })
    }
    let fm: string | null = manifest.fmExtra ?? ''
    if (!equal(layout, m.layout)) fm = setDash3InFm(fm, layout)
    if (fm !== null && !equal(pins, m.pins)) fm = setDash3PinsInFm(fm, pins)
    if (fm !== null && !equal([...sized], [...m.sized])) fm = setDash3SizedInFm(fm, [...sized])
    if (fm === null) return null
    let text = compile({ ...manifest, fmExtra: fm }, content)
    if (equal(m.cover, b.cover) && !equal(n.cover, b.cover)) text = setFmExtraOnSource(text, n.cover)
    // Same checks as opening the page; what cannot be opened again is never written.
    board(text, name)
    return text
  } catch {
    return null
  }
}

type StarterRecord = { id: string; name: string; version?: number }
export const starterKeyFor = (account: string, template: Starter) =>
  (template === 'today' ? 'forsion.home.starter.' : 'forsion.home.starter.writing.') + JSON.stringify(account)
export function starterRecord(account: string, template: Starter): StarterRecord | null {
  try {
    const value = JSON.parse(preference(starterKeyFor(account, template)) ?? 'null')
    return typeof value?.id === 'string' && value.id && typeof value.name === 'string' ? value : null
  } catch { return null }
}

/**
 * The template of a home handed out before templates were recorded. An exact match gives the options
 * it was made with. Otherwise it was edited, and a card or cover that is missing counts as removed:
 * the options come from the cards still there, so a card whose source was off is not added later.
 */
function firstBase(template: Starter, id: string, text: string): HomeBase {
  const make = (options: { calendar: boolean; muse: boolean }): HomeBase =>
    ({ template, version: 1, options, text: starterText(template, id, options, 1) })
  const all = [true, false].flatMap(calendar => [true, false].map(muse => make({ calendar, muse })))
  return all.find(b => b.text === text) ?? make({
    calendar: /^type: home-(week|tasks)$/m.test(text), muse: /^type: home-brief$/m.test(text),
  })
}

/** `types` are the views of the added cards; `fresh` marks an update made by this very call. */
export type StarterUpdate = { file: HomeFile; undo?: HomeUndo & { types: string[]; fresh: boolean } }
/**
 * Bring the home this account was given up to the current template. Any doubt leaves the file alone:
 * a page the app did not hand out, an engine that keeps no bases, an unreadable base, a base from a
 * newer app, a conflicting save. `current` is asked again before writing. Opening a home can read it twice
 * in a row, and other windows open it too, so a file that has moved on is read again, once.
 */
export async function updateStarter(target: EngineTarget, account: string, name: string, file: HomeFile, current: () => boolean, again = true): Promise<StarterUpdate> {
  const template = (['today', 'writing'] as const).find(t => {
    const own = starterRecord(account, t)
    return own && file.text.startsWith('---\namadeus_page: ' + own.id + '\n')
  })
  if (!template) return { file }
  const own = starterRecord(account, template)!
  let recorded
  try { recorded = await homeBase(target, name) } catch { return { file } }
  if (recorded.known !== true || !current()) return { file }
  const reread = async (): Promise<StarterUpdate> => {
    const latest = await readHomeDashboard(target, 'human', name)
    if (!latest) throw Error('Missing dashboard')
    return again ? updateStarter(target, account, name, latest, current, false) : { file: latest }
  }
  if (recorded.page !== file.version) return reread()
  const latest = starterVersion(template)
  // Made without a recorded base by an app that already had later templates: which one is unknown.
  if (!recorded.base && (own.version ?? 1) !== 1) return { file }
  const base = recorded.base ?? firstBase(template, own.id, file.text)
  if (base.template !== template) return { file }
  if (base.version >= latest) {
    const undo = recorded.base?.undo
    return undo?.after === file.version ? { file, undo: { ...undo, types: addedTypes(undo.text, file.text, name), fresh: false } } : { file }
  }
  const text = starterText(template, own.id, base.options)
  const merged = mergeStarter(base.text, text, file.text, name)
  if (merged === null) return { file }
  try {
    const saved = await saveHomeDashboard(target, 'human', name, merged,
      { from: file.version, base: { template, version: latest, options: base.options, text } })
    return merged === file.text ? { file }
      : { file: { text: merged, version: saved.version },
          undo: { text: file.text, after: saved.version, types: addedTypes(file.text, merged, name), fresh: true } }
  } catch {
    // Edited elsewhere, or the answer was lost: go by what is on disk now.
    return reread()
  }
}

/** View types of the cards in `after` that `before` lacks, for naming them in the notice. */
function addedTypes(before: string, after: string, name: string): string[] {
  try {
    const old = board(before, name), now = board(after, name)
    return now.order.filter(id => !(id in old.content)).flatMap(id => viewType(now.content[id]) ?? [])
  } catch { return [] }
}
