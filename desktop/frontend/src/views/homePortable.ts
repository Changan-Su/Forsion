import { portableWidget } from '../../../../tangu-agent/src/contracts/portableWidget'
import { z } from 'zod'
import { parseWidget } from '@amadeus-shared/dashboard'
import { compileDashboardRecipe, type RecipeCard } from '@amadeus-shared/dashboardRecipe'
import { compile } from '@amadeus-shared/compiler/compile'
import { readDash3Pins, setDash3PinsInFm, readDash3Layout } from '@amadeus-shared/dashboard3'
import { parseWidgetRef, widgetRefSource } from '@amadeus-shared/widgetBoard'
import { generatePageId } from '@amadeus-shared/compiler/names'
import { decodeHome } from './homeFile'

const native = ['home-welcome','home-week','home-resume','home-recent','home-tasks','home-brief','home-clock',
  'calendar','todo-list','muse-brief','amadeus-db'] as const
const cardSchema = z.object({
  kind: z.enum([...native,'widget','slot']),
  w: z.number().int().min(1).max(12), h: z.number().int().min(1).max(100),
  mode: z.enum(['auto','summary','full']).optional(),
  face: z.enum(['native','number','chart','list']).optional(),
  range: z.enum(['all','today','week']).optional(),
  tasks: z.enum(['today','plan','all']).optional(),
  pin: z.object({row:z.number().int().nonnegative(),col:z.number().int().nonnegative()}).strict().optional(),
  needsSource: z.boolean().optional(),
  definition: z.object({ content: z.string().max(32000), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(),
}).strict()
const portable = z.object({
  format: z.literal('forsion-home'), version: z.literal(1),
  cards: z.array(cardSchema).min(1).max(150),
  dependencies: z.array(z.object({
    provider: z.enum(['calendar','home','database','agent','widget','unknown']),
    minVersion: z.literal(1), binding: z.boolean(),
  }).strict()).max(150),
}).strict()
export type Package = z.infer<typeof portable>
export type TemplateCard = z.infer<typeof cardSchema>
export const digest = async (text: string) => Array.from(new Uint8Array(
  await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
), b => b.toString(16).padStart(2,'0')).join('')
function dependency(c: TemplateCard): Package['dependencies'][number] {
  const provider = c.kind === 'widget' ? 'widget' : c.kind === 'slot' ? 'unknown' : c.kind === 'amadeus-db' ? 'database'
    : c.kind.includes('brief') ? 'agent' : /week|calendar|task|todo/.test(c.kind) ? 'calendar' : 'home'
  return { provider, minVersion: 1, binding: provider === 'database' || provider === 'unknown' ||
    (provider === 'widget' && !c.definition) || !!c.needsSource }
}
export function describeTemplate(text: string) {
  const page = decodeHome(text,'Home.dashboard.md',false)
  const grid = readDash3Layout(page.manifest.fmExtra ?? '')
  if (!grid.ok) throw Error('Missing grid')
  const pins = readDash3Pins(page.manifest.fmExtra ?? '')
  if (!pins.ok) throw Error('Invalid positions')
  const ids = Object.keys(page.blocks).sort((a,b) => grid.layout[a]?.order - grid.layout[b]?.order)
  return ids.map(id => {
    const content = page.blocks[id].content
    const ref = parseWidgetRef(content)
    const w = parseWidget(content)
    const opts = w?.opts ?? {}
    if (opts.dashVersion && opts.dashVersion !== '1') throw Error('Newer widget format')
    const type = w?.kind === 'view' ? opts.type : ''
    const kind = ref ? 'widget' : native.find(n => n === type) ??
      (w?.kind === 'stat' || w?.kind === 'chart' ? 'amadeus-db' : 'slot')
    const size = grid.layout[id]
    const card = cardSchema.parse({ kind, pin:pins.pins[id], w: size?.w ?? 4, h: size?.h ?? 3,
      mode: opts.dashMode || undefined, face: w?.kind === 'stat' ? 'number' : w?.kind === 'chart' ? 'chart' : opts.dashFace || undefined,
      range: opts.dashRange || undefined, tasks: /task|todo/.test(kind) ? opts.view || undefined : undefined,
      needsSource: !!(opts.db || opts.src || opts.dashUnbound || opts.dashVault) || undefined,
    })
    return { card, widgetId: ref?.id }
  })
}
export function packageOf(cards: TemplateCard[]): Package {
  return portable.parse({ format:'forsion-home',version:1,cards,dependencies:cards.map(dependency) })
}
export async function inspectTemplate(raw: string) {
  const data = portable.parse(JSON.parse(raw))
  if (JSON.stringify(data.dependencies) !== JSON.stringify(data.cards.map(dependency))) throw Error('Invalid dependency list')
  for (const c of data.cards) {
    if (c.definition && (c.kind !== 'widget' || await digest(c.definition.content) !== c.definition.sha256)) throw Error('Invalid definition')
  }
  return data
}
// Vault copies have no local widget IDs or live Agent links. Only explicitly
// included, canonical static definitions become plain, inert native text cards.
export async function vaultCopy(raw:string, linked=new Map<number,string>()) {
  return instantiate(await inspectTemplate(raw),linked,true)
}
export function instantiate(data: Package, copies: Map<number,string> = new Map(), snapshot=false) {
  const cards = data.cards.map((c,i): RecipeCard => {
    const size = {id:'card_'+(i+1),w:c.w,h:c.h}
    const link = copies.get(i)
    if(snapshot && link && c.kind==='widget' && /^[0-9a-f]{32}$/.test(link)) {
      return {...size,kind:'view',type:'home-widget-file',params:{key:link,dashVersion:'1'}}
    }
    if (snapshot && c.definition) {
      const safe = portableWidget(c.definition.content)
      if (safe !== c.definition.content) throw Error('Noncanonical widget')
      const doc = JSON.parse(safe) as { title:string; blocks:{markdown:string}[] }
      return {...size,kind:'view',type:'home-agent-note',params:{
        caption:encodeURIComponent(doc.title),message:encodeURIComponent(doc.blocks.map(b=>b.markdown).join('\n\n')),
      }}
    }
    const id = copies.get(i)
    if (c.kind === 'widget' && id && /^w_[a-zA-Z0-9_-]{1,64}$/.test(id)) return { ...size,kind:'text',md:widgetRefSource({id}) }
    const params: Record<string,string> = {dashVersion:'1'}
    if (c.mode) params.dashMode = c.mode
    if (c.kind === 'amadeus-db') {
      params.dashFace = c.face || 'native'
      if (c.range) params.dashRange = c.range
    }
    if (c.tasks && /task|todo/.test(c.kind)) params.view = c.tasks
    if (dependency(c).binding || c.kind === 'widget') params.dashUnbound = 'yes'
    return { ...size,kind:'view',type: c.kind === 'widget' || c.kind === 'slot' ? 'home-slot' : c.kind,params }
  })
  const result = compileDashboardRecipe({ cards })
  if (!result.ok) throw Error('Bad template')
  const pins = Object.fromEntries(data.cards.flatMap((c,i) => c.pin ? [[cards[i].id,c.pin]] : []))
  if (!Object.keys(pins).length) return result.text
  const page = decodeHome(result.text,'Home.dashboard.md',false)
  const fmExtra = setDash3PinsInFm(page.manifest.fmExtra ?? '',pins)
  if (fmExtra === null) throw Error('Invalid positions')
  return compile({...page.manifest,fmExtra},Object.fromEntries(Object.entries(page.blocks).map(([id,b]) => [id,b.content])))
}
export function copyRaw(text: string) {
  decodeHome(text,'Home.dashboard.md',false)
  return text.replace(/^amadeus_page: [\w-]+$/m, 'amadeus_page: ' + generatePageId())
}
