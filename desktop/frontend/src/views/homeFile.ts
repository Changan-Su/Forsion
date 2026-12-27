import { compileDashboardRecipe, type DashboardRecipe } from '@amadeus-shared/dashboardRecipe'
import { compile } from '@amadeus-shared/compiler/compile'
import { parseFrontmatter } from '@amadeus-shared/compiler/split'
import { PAGE_SCHEMA } from '@amadeus-shared/compiler/types'
import { readDash3Layout, readDash3Pins, readDashMode } from '@amadeus-shared/dashboard3'
import { setFmExtraOnSource } from '@amadeus-shared/db/pageFrontmatter'
import { builtinFraming, inkTide } from '../amadeus/chrome/builtinCovers'
import { pageStateFromText } from '../amadeus/plugins/dashboardPage'

export const museFile = 'Muse.dashboard.md'
const brief = { kind: 'view', id: 'brief', type: 'muse-brief', w: 12, h: 10 } as const
export type HomeTemplate = 'blank' | 'today' | 'clock' | 'writing' | 'planner' | 'project' | 'muse'
type Options = { calendar?: boolean; muse?: boolean; project?: string; dbPath?: string; vaultTag?: string }

type Cards = DashboardRecipe['cards']
const homeCard = (id: string, w: number, h: number, params?: Record<string, string>): Cards[number] =>
  ({ kind: 'view', id, type: 'home-' + id, w, h, params })

export type Starter = 'today' | 'writing'
type StarterOptions = { calendar: boolean; muse: boolean }
type StarterLayout = { cards: (options: StarterOptions) => Cards; frontmatter?: Record<string, unknown> }
/**
 * Every layout the app has handed out as a first home, oldest first; the last one is current.
 * To change a template, append an entry and leave the earlier ones exactly as they are: homes made
 * before bases were recorded are matched against the first one, and `homeStarter.test.ts` pins the
 * bytes of each. A card id is its identity across versions, so never reuse an id for another card.
 * Frontmatter is limited to the cover keys `mergeStarter` knows how to carry over.
 */
const starters: Record<Starter, StarterLayout[]> = {
  today: [{
    cards: ({ calendar, muse }) => [
      homeCard('welcome', 12, 2),
      homeCard('resume', calendar || muse ? 6 : 12, 2),
      ...(calendar ? [homeCard('week', 6, 2), homeCard('tasks', muse ? 6 : 12, 2)] : []),
      ...(muse ? [homeCard('brief', 6, 2)] : []),
      homeCard('recent', 12, 2),
    ],
    frontmatter: { cover: inkTide.cover, dashboard_background: { version: 1, ...builtinFraming } },
  }],
  writing: [{ cards: () => [homeCard('resume', 12, 3), homeCard('recent', 12, 2)] }],
}
export const starterVersion = (template: Starter) => starters[template].length

/** One handed-out layout as file text; the current one unless `version` says otherwise. */
export function starterText(template: Starter, pageId: string | undefined, options: Options = {}, version = starterVersion(template)) {
  const { calendar = true, muse = true } = options
  const layout = starters[template][version - 1]
  if (!layout) throw Error('Unknown template version')
  const file = compileDashboardRecipe({ cards: layout.cards({ calendar, muse }) }, { pageId })
  if (!file.ok) throw Error(file.error)
  return layout.frontmatter ? setFmExtraOnSource(file.text, layout.frontmatter) : file.text
}

function workspaceCards(template: Exclude<HomeTemplate, 'muse' | Starter>, options: Options): Cards {
  const { calendar = true, muse = true, dbPath, project } = options
  const cards: Cards = []
  const add = (id: string, w: number, h: number, params?: Record<string, string>) => cards.push(homeCard(id, w, h, params))
  if (template === 'blank') return [{ kind: 'text', id: 'note', md: '', w: 12, h: 3 }]
  if (template === 'planner') {
    if (!calendar) throw Error('Missing calendar')
    add('week', 7, 5)
    add('tasks', 5, 5)
    add('resume', 12, 2)
    return cards
  } else if (template === 'clock') {
    add('clock', 12, 4)
    const width = calendar && muse ? 4 : 6
    if (calendar) {
      add('tasks', width, 3)
      add('week', width, 3)
    } else add('resume', muse ? 6 : 12, 3)
    if (muse) add('brief', width, 3)
  } else {
    if (!dbPath || !/^[^\r\n]+\.db$/i.test(dbPath)) throw Error('Missing project database')
    add('welcome', 12, 2, { project: project || dbPath.slice(0, -3) })
    add('resume', calendar ? 7 : 12, 3)
    if (calendar) add('tasks', 5, 3)
    cards.push({ kind: 'view', id: 'progress', type: 'amadeus-db', w: muse ? 7 : 12, h: 4, params: { dbPath } })
    if (muse) add('brief', 5, 4)
  }
  add('recent', 12, 2)
  return cards
}

// Human home files are shared across vaults. Do not expose the local absolute path in a portable file.
export async function projectVaultTag(scope: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function matchesProjectVault(extra: string, scope: string): Promise<boolean> {
  const tag = /^home_project_vault:(.*)$/m.exec(extra)
  return !tag || tag[1].trim() === await projectVaultTag(scope)
}

export function homeTemplate(template: HomeTemplate, pageId?: string, options: Options = {}) {
  // Seeded once at creation. An absent cover on a saved page may be an intentional removal.
  if (template === 'today' || template === 'writing') return starterText(template, pageId, options)
  const cards: Cards = template === 'muse' ? [brief] : workspaceCards(template, options)
  const file = compileDashboardRecipe({ cards }, { pageId })
  if (!file.ok) throw Error(file.error)
  if (template !== 'project') return file.text
  if (!options.vaultTag || !/^[0-9a-f]{64}$/.test(options.vaultTag)) throw Error('Missing project vault')
  return file.text.replace(/^dashboard3:/m, 'home_project_vault: ' + options.vaultTag + '\ndashboard3:')
}

// Only a byte-identical, automatically created planner is eligible. Use its
// original card set even if the user has since enabled or disabled providers.
export function originalPlanner(text: string, id: string) {
  if (!id || !text.startsWith('---\namadeus_page: ' + id + '\n') || /^cover:|^dashboard_background:/m.test(text)) return
  const options = { calendar: text.includes('type: home-week'), muse: text.includes('type: home-brief') }
  const first = starterText('today', id, options, 1)
  if (setFmExtraOnSource(first, { cover: undefined, dashboard_background: undefined }) === text) return first
}

// Only accept the native grid format we can round-trip without discarding bytes.
// Agent-owned files initially have one fixed live surface, never arbitrary embeds.
export function decodeHome(text: string, name: string, muse: boolean) {
  const fm = parseFrontmatter(text)
  if (fm.amadeus_next_id && !/^[1-9]\d*$/.test(fm.amadeus_next_id)) throw Error('Invalid block sequence')
  if (fm.amadeus_schema !== PAGE_SCHEMA || !/^[\w-]+$/.test(fm.amadeus_page || '') ||
    (muse && text !== homeTemplate('muse', fm.amadeus_page))) throw Error('Unsupported homepage')
  const page = pageStateFromText(text, name)
  const extra = page.manifest.fmExtra ?? ''
  const layout = readDash3Layout(extra)
  if (!/^dashboard3:/m.test(extra) || !layout.ok || !readDash3Pins(extra).ok || readDashMode(extra) === 'canvas') throw Error('Invalid grid')
  const content = Object.fromEntries(Object.entries(page.blocks).map(([id, b]) => [id, b.content]))
  const refs = page.manifest.root.children.flatMap(row => row.columns.flatMap(col => col.children.map(c => c.ref)))
  if (new Set(refs).size !== refs.length || refs.some(id => !Object.prototype.hasOwnProperty.call(content, id) || id in Object.prototype) ||
    compile(page.manifest, content) !== text) throw Error('Invalid blocks')
  return page
}

function validPath(path: string) {
  return /\.dashboard\.md$/i.test(path) && !/[\\:\x00-\x1f]/.test(path)
    && path.split('/').every(part => part && part !== '.' && part !== '..')
}
export function knownHome(path: string, files: string[], pages: string[] = []) {
  return validPath(path) && (files.includes(path) || pages.includes(path))
}
export function vaultHomes(files: string[], pages: string[] = []) {
  return [...new Set([...files.filter(validPath), ...pages.filter(validPath)])]
}
