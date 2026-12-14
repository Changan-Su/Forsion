import { compileDashboardRecipe, type DashboardRecipe } from '@amadeus-shared/dashboardRecipe'
import { compile } from '@amadeus-shared/compiler/compile'
import { parseFrontmatter } from '@amadeus-shared/compiler/split'
import { PAGE_SCHEMA } from '@amadeus-shared/compiler/types'
import { readDash3Layout, readDash3Pins, readDashMode } from '@amadeus-shared/dashboard3'
import { pageStateFromText } from '../amadeus/plugins/dashboardPage'

export const museFile = 'Muse.dashboard.md'
const brief = { kind: 'view', id: 'brief', type: 'muse-brief', w: 12, h: 10 } as const
export function homeTemplate(template: 'today' | 'muse' | 'personal', pageId?: string) {
  const cards: DashboardRecipe['cards'] = template === 'muse' ? [brief] : [
    ...(template === 'personal' ? [brief] : []),
    { kind: 'view', id: 'tasks', type: 'todo-list', w: 6, h: 6 },
    { kind: 'view', id: 'calendar', type: 'calendar', w: 6, h: 6 },
  ]
  const file = compileDashboardRecipe({ cards }, { pageId })
  if (!file.ok) throw Error(file.error)
  return file.text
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
