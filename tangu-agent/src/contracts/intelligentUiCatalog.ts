/** Intelligent UI component catalog (#1087 IUI-06). One registry for every input, resource, block and action kind a
 *  native document may use: the schema text the model reads, what the component is for and not for, what the host owns,
 *  which client gate it needs, and a minimal example. The tool section's schema lines, the validator's kind list and the
 *  v2 block set are read from here, so adding a component (#1088) is one entry plus its parser and renderer branch,
 *  not another copy of the prompt. Drift tests: tangu-agent `intelligentUiCatalog.test.ts`, desktop `intelligentUiCatalog.test.ts`.
 *
 *  Pure data: no imports, so the validator, the engine prompt and the renderers can all read it. */

/** Native charts, timelines and slider inputs (#1088 IUI-04). Renderers that draw them announce it; the engine then reads
 *  them (validateUIDocument `data: true`) and adds the data section to the prompt. */
export const UI_DATA_CAPABILITY = 'intelligent-ui-data.v1'
export const UI_INPUTS_CAPABILITY = 'intelligent-ui-inputs.v1'
/** Native layered structure figures (the `layers` block, same JSON as the HTML card's <fs-layers>). Taught only where the
 *  run has no HTML cards (the phone app); desktop and web keep drawing them with <fs-layers>. Clients list it last:
 *  an engine that keeps only the first 16 capabilities then drops this one, not an older one. */
export const UI_LAYERS_CAPABILITY = 'intelligent-ui-layers.v1'

export type UICatalogSlot = 'input' | 'resource' | 'block' | 'action'
/** What a client must announce before a model may use the component. version 2 = intelligent-ui.v2; appCards = the run
 *  has an app-card catalog (list_intelligent_cards); capability = one more renderer capability (format of runs.ts
 *  CLIENT_CAP_RE: one dot, e.g. `intelligent-ui-data.v1`). Absent gates mean intelligent-ui.v1 is enough. */
export type UICatalogGate = { version: 1 | 2; appCards?: boolean; capability?: string }
/** A partial document the drift test merges into an empty one of the entry's version. */
export type UICatalogExample = { inputs?: unknown[]; resources?: unknown[]; state?: unknown[]; derived?: unknown[]; blocks: unknown[] }
export type UICatalogEntry = {
  slot: UICatalogSlot
  kind: string
  gate: UICatalogGate
  /** Schema text exactly as the model reads it (no leading "- "; blocks are shown as `- kind: contract`). */
  contract: string
  /** Extra schema for an existing kind, only in the named capability's separate section. */
  extension?: { capability: string; contract: string }
  /** When the component helps the task. */
  use: string
  /** When it does not: these stay prose or a Markdown table. */
  avoid?: string
  /** What the host renderer owns so the model never writes it: layout, theme, keyboard, screen reader, state. */
  host: string
  example: UICatalogExample
}

const NUMBER = { id: 'n', kind: 'number', label: 'People', initial: 2, min: 1, max: 8, step: 1 }
const CHOICE = { id: 'c', kind: 'choice', label: 'Level', initial: 'a', options: [{ id: 'a', label: 'Easy' }, { id: 'b', label: 'Hard' }] }
const SOURCE = { id: 's', kind: 'source', url: 'https://example.com/a', title: 'Example' }
const IMAGE = { id: 'i', kind: 'image', url: 'https://example.com/a.png', alt: 'Example' }
const controls = (...inputIds: string[]) => ({ id: 'controls', kind: 'controls', inputIds })
const actions = (item: Record<string, unknown>) => ({ id: 'act', kind: 'actions', items: [{ id: 'a', label: 'Go', ...item }] })

/** Order = the order the validator names block kinds in its "unknown block kind" error. */
export const UI_CATALOG: readonly UICatalogEntry[] = [
  { slot: 'input', kind: 'number', gate: { version: 1 },
    contract: '{id,kind:"number",label,initial:number,min:number,max:number,step:number}: nonnegative, initial on step grid.',
    use: 'A quantity the user tunes (people, budget, years) that scales or recomputes what the card shows.',
    avoid: 'A number the user never changes; state it in prose.',
    host: 'Stepper buttons, keyboard arrows, snapping to the step grid, min/max clamping.',
    example: { inputs: [NUMBER], blocks: [controls('n')] } },
  { slot: 'input', kind: 'choice', gate: { version: 1 },
    contract: '{id,kind:"choice",label,initial:optionId,options:[{id,label,description?:string,imageId?:imageId}]}: local radio\n  selection. imageId goes on all options or none; with it the options are picture cards. Options\n  that stand for pictures MUST carry imageId.',
    extension: { capability: UI_INPUTS_CAPABILITY, contract: 'For several preferences use a choice in inputs with multiple:true, min and max counts, initial:optionId[] (omit initial to start unanswered), and the usual options. Show it in controls.' },
    use: 'An assumption that changes the answer (audience, level, taste), or picking one candidate, including among pictures.',
    avoid: 'A yes/no the user already answered; options that do not change anything on the card.',
    host: 'Radio semantics, picture cards with expandable originals, keyboard selection.',
    example: { inputs: [CHOICE], blocks: [controls('c')] } },
  { slot: 'resource', kind: 'source', gate: { version: 1 },
    contract: '{id,kind:"source",url,title,description?:string}',
    extension: { capability: UI_INPUTS_CAPABILITY, contract: 'For research use web_search or web_fetch first. Copy each exact HTTPS result URL into a source resource, list its id in sources.resourceIds and cite it in chart sourceIds when applicable. Optional sourceRef is the matching web tool call id in this answer only. Omit if unknown. Unmatched URLs are links only.' },
    use: 'A real, supplied or retrieved page the answer rests on, shown as a linked summary.',
    avoid: 'Invented or unverified citations; a live embedded website.',
    host: 'Opens through the host link route; public HTTPS only.',
    example: { resources: [SOURCE], blocks: [{ id: 'src', kind: 'sources', resourceIds: ['s'] }] } },
  { slot: 'resource', kind: 'image', gate: { version: 1 },
    contract: '{id,kind:"image",url,alt,sourceId?:sourceId}',
    use: 'A real picture the user should see or pick from.',
    avoid: 'Pictures you have not been given or retrieved; describing pixels you have not inspected.',
    host: 'Lazy loading, expansion, alt text.',
    example: { resources: [IMAGE], blocks: [{ id: 'g', kind: 'gallery', resourceIds: ['i'] }] } },

  { slot: 'block', kind: 'text', gate: { version: 1 },
    contract: 'markdown:string (math and [[file#page=N|label]] / [[note]] links supported; no HTML/images)',
    use: 'A short label, assumption or result line that belongs inside the card.',
    avoid: 'The explanation itself; continuous prose stays in the chat answer.',
    host: 'Markdown, math and wiki links rendered with the chat renderer.',
    example: { blocks: [{ id: 't', kind: 'text', markdown: 'Hello' }] } },
  { slot: 'block', kind: 'controls', gate: { version: 1 },
    contract: 'inputIds:string[]',
    use: 'Where the declared inputs appear, before the data they affect.',
    host: 'Every input shown once, always visible.',
    example: { inputs: [NUMBER], blocks: [controls('n')] } },
  { slot: 'block', kind: 'stats', gate: { version: 2 },
    contract: '{items:[{label,value:expr}]} for 1-4 headline figures',
    use: 'One to four headline figures that recompute locally (total, per person, monthly payment).',
    avoid: 'Fixed numbers that never change; state them in prose.',
    host: 'Number formatting and "—" for values that cannot be computed.',
    example: { inputs: [NUMBER], blocks: [controls('n'), { id: 'st', kind: 'stats', items: [{ label: 'Double', value: 'n * 2' }] }] } },
  { slot: 'block', kind: 'table', gate: { version: 2 },
    contract: '{columns:[...],rows} where\nrows is an expression giving one list of cells per row, or the rows written out (max 50)',
    use: 'Rows that recompute, filter or sort as the user changes inputs.',
    avoid: 'A static table; that is a Markdown table in the answer.',
    host: 'Scrolling, column headers, plain-text cells.',
    example: { inputs: [NUMBER], blocks: [controls('n'), { id: 'tb', kind: 'table', columns: ['Item', 'Count'], rows: "[['a', n]]" }] } },
  { slot: 'block', kind: 'gallery', gate: { version: 1 },
    contract: 'resourceIds:imageId[] (only pictures that are NOT choice options)',
    use: 'Pictures to look at that are not options to pick.',
    avoid: 'Repeating pictures that are already choice options or comparison images.',
    host: 'Grid layout and expansion.',
    example: { resources: [IMAGE], blocks: [{ id: 'g', kind: 'gallery', resourceIds: ['i'] }] } },
  { slot: 'block', kind: 'sources', gate: { version: 1 },
    contract: 'resourceIds:sourceId[]',
    use: 'The pages the answer rests on.',
    host: 'Linked summaries; opening goes through the host.',
    example: { resources: [SOURCE], blocks: [{ id: 'src', kind: 'sources', resourceIds: ['s'] }] } },
  { slot: 'block', kind: 'comparison', gate: { version: 1 },
    contract: 'items:[{id,title,description,imageId?:imageId,facts:string[]}] (2-6 options; no imageId for a picture that is a choice option)',
    use: 'Two to six options compared on the same facts.',
    avoid: 'A single option, or a comparison already shown by picture choice cards.',
    host: 'Side-by-side layout that wraps on narrow screens.',
    example: { blocks: [{ id: 'cmp', kind: 'comparison', items: [{ id: 'x', title: 'X', description: 'x', facts: ['1'] }, { id: 'y', title: 'Y', description: 'y', facts: ['2'] }] }] } },
  { slot: 'block', kind: 'checklist', gate: { version: 1 },
    contract: 'items:[{id,label,itemKey?:string,when?:Condition,quantity?:Quantity}]',
    use: 'Steps or items the user ticks off; quantities that scale with an input.',
    avoid: 'A list the user only reads; that is a Markdown list.',
    host: 'Ticks, progress, copy and reset; ticks are local to this message, not saved tasks.',
    example: { blocks: [{ id: 'ck', kind: 'checklist', items: [{ id: 'one', label: 'Buy rice' }] }] } },
  { slot: 'block', kind: 'disclosure', gate: { version: 1 },
    contract: 'title:string,markdown:string',
    use: 'A worked answer or detail the user opens on demand, so the card stays scannable.',
    host: 'Expand/collapse with keyboard and screen-reader state.',
    example: { blocks: [{ id: 'd', kind: 'disclosure', title: 'More', markdown: 'Detail' }] } },
  { slot: 'block', kind: 'actions', gate: { version: 1 },
    contract: 'items:Action[] (the action kinds below)',
    use: 'At most a few buttons with a clear effect; usually one.',
    host: 'Buttons, focus and disabled state.',
    example: { blocks: [actions({ kind: 'copy', text: 'x' })] } },
  { slot: 'block', kind: 'app-card', gate: { version: 1, appCards: true },
    contract: 'cardId:string,query?:string (only IDs from list_intelligent_cards; query only if acceptsQuery)',
    use: 'Showing the user their existing calendar events, tasks or bookmarks, live.',
    avoid: 'Reading or analysing those records (use domain tools); saving generated content.',
    host: 'Renders the live view of the user\'s own data; the model never sees the records.',
    example: { blocks: [{ id: 'cal', kind: 'app-card', cardId: 'native:calendar' }] } },

  { slot: 'block', kind: 'chart', gate: { version: 2, capability: UI_DATA_CAPABILITY },
    contract: '{chart:"bar"|"line",data,unit?:string,basis:"computed"|"input"|"retrieved"|"example",sourceIds?:sourceId[]}. data is an expression giving a list of {label,value} (max 50), or that list written out',
    use: 'Seeing figures helps the task: a budget split, a cost or savings curve, amounts compared side by side. Bar for categories, line for a series over time or quantity.',
    avoid: 'One or two numbers (use stats); figures you do not have (never invent values); decoration for a prose answer.',
    host: 'Axes, zero baseline for negatives, a data table of the same values, the basis line and an empty state.',
    example: { inputs: [NUMBER], derived: [{ id: 'rows', expr: "[{label:'Rent', value:n * 100}, {label:'Food', value:50}]" }], blocks: [controls('n'), { id: 'ch', kind: 'chart', chart: 'bar', data: 'rows', unit: 'USD', basis: 'computed' }] } },
  { slot: 'block', kind: 'timeline', gate: { version: 1, capability: UI_DATA_CAPABILITY },
    contract: 'items:[{id,label,at:string,detail?:string}] (2-20, in order; at is the date or step label shown, e.g. "Week 1")',
    use: 'A schedule or sequence where when each step happens matters: a study plan, a trip, a project.',
    avoid: 'Steps the user ticks off (checklist) or an unordered list (prose).',
    host: 'Ordered list semantics, markers and wrapping.',
    example: { blocks: [{ id: 'tl', kind: 'timeline', items: [{ id: 'a', label: 'Start', at: 'Week 1' }, { id: 'b', label: 'Review', at: 'Week 2' }] }] } },
  { slot: 'block', kind: 'layers', gate: { version: 1, capability: UI_LAYERS_CAPABILITY },
    contract: 'caption?:string,columns:[{label,badge?:string,layers:[Layer],notes?:string[]}] (1-6 columns side by side; the block title is the figure title). Layer, top to bottom, 1-6 per column: a box {label,detail?:string,tone?,items?:(string|{label,tone?})[]} (max 6 items, drawn as boxes inside the box) or a row {row:[{label,tone?}]} (2-5 boxes side by side, nothing else). tone:"strong" (the key layer) or "warn". badge: max 6 characters. notes: max 4, shown at the foot of the column. title, caption and columns together max 4096 characters of JSON',
    use: 'A layered structure: several approaches side by side, each with its own stack of layers; one architecture drawn top to bottom; boxes nested in a box; the key layer stressed; a short note under each column.',
    avoid: 'Loops, decision branches or arbitrary arrows (not drawable: use a Markdown list); options compared only by their points (comparison).',
    host: 'Column layout by width (two columns at most on a phone), connectors between layers, tone shading, figure semantics.',
    example: { blocks: [{ id: 'ly', kind: 'layers', title: 'Plugin layers', columns: [{ label: 'Host', badge: 'Now', layers: [{ label: 'App', tone: 'strong', items: ['Views'] }, { row: [{ label: 'A' }, { label: 'B' }] }], notes: ['Ships today'] }] }] } },

  { slot: 'block', kind: 'form', gate: { version: 1, capability: UI_INPUTS_CAPABILITY },
    contract: 'fields:[{id,label,required?:boolean,kind:"text"|"number"|"choice"|"date",...}] (1-6 fields). Single-line text: maxLength?:1-500. Number: min?,max?,step? (step from min or 0). Choice: options:[{id,label}] (one pick). Date: YYYY-MM-DD.',
    use: 'Collect a few related details the user wants to fill in, such as a trip or registration.',
    avoid: 'Secrets, payment details or a long questionnaire.',
    host: 'Local drafts, validation, one confirmation and confirmed values with the next message.',
    example: { blocks: [{ id: 'trip', kind: 'form', fields: [{ id: 'start', kind: 'date', label: 'Departure', required: true }] }] } },

  { slot: 'action', kind: 'model', gate: { version: 1 },
    contract: '{id,label,kind:"model",prompt:string}',
    use: 'Genuinely new reasoning for the picked values (redo the answer for another assumption).',
    avoid: 'Anything the card can do locally: choices, quantities, ticks, expansion, recomputation.',
    host: 'Sends the prompt with the card\'s current inputs and state.',
    example: { blocks: [actions({ kind: 'model', prompt: 'Again' })] } },
  { slot: 'action', kind: 'copy', gate: { version: 1 },
    contract: '{id,label,kind:"copy",text:string}',
    use: 'Text the user will paste elsewhere.',
    host: 'Clipboard and confirmation.',
    example: { blocks: [actions({ kind: 'copy', text: 'x' })] } },
  { slot: 'action', kind: 'open', gate: { version: 1 },
    contract: '{id,label,kind:"open",resourceId:sourceId}',
    use: 'Opening one cited source.',
    host: 'The host link route.',
    example: { resources: [SOURCE], blocks: [actions({ kind: 'open', resourceId: 's' })] } },
  { slot: 'action', kind: 'set', gate: { version: 2 },
    contract: '{id,label,kind:"set",steps,disabled?:expr}',
    use: 'A button that changes only the card (next card, score, reveal) without calling the model.',
    host: 'Runs the steps locally in order.',
    example: { state: [{ id: 'k', initial: 0 }], blocks: [actions({ kind: 'set', steps: [{ set: 'k', to: 'k + 1' }] })] } },
  // #1086 03b: read only with validateUIDocument(…, { actions: true }); their schema text is the hand-written "Card actions"
  // section (tools/builtin/intelligentUiActions.ts), pushed only to clients that announce the capability.
  { slot: 'action', kind: 'compose', gate: { version: 1, capability: 'intelligent-ui-actions.v1' },
    contract: '{id,label,kind:"compose",prompt}',
    use: 'A follow-up the user should finish first (which day, what changed) before sending.',
    avoid: 'A follow-up that needs no editing: kind "model" sends at once.',
    host: 'Appends the prompt to this chat\'s message box and focuses it; nothing is sent.',
    example: { blocks: [actions({ kind: 'compose', prompt: 'Move it to ' })] } },
  { slot: 'action', kind: 'command', gate: { version: 1, capability: 'intelligent-ui-actions.v1' },
    contract: '{id,label,kind:"command",command:"todo.add",checklist:checklistBlockId,items?:"remaining"|"all",date?:"YYYY-MM-DD"}',
    use: 'Saving a plan checklist\'s items as the user\'s to-dos when they press it.',
    avoid: 'Lists not worth keeping; claiming the tasks are saved (the model is not told that it ran).',
    host: 'The registered command: row ids from card and item (no duplicates), the user\'s calendar, pending / saved / unknown result.',
    example: { blocks: [{ id: 'ck', kind: 'checklist', items: [{ id: 'one', label: 'Buy rice' }] }, actions({ kind: 'command', command: 'todo.add', checklist: 'ck' })] } },
]

/** Entries a client with these gates may use, in catalog order. */
export function uiCatalogFor(gate: { version: 1 | 2; appCards?: boolean; capabilities?: readonly string[] }): UICatalogEntry[] {
  return UI_CATALOG.filter(e => e.gate.version <= gate.version && (!e.gate.appCards || !!gate.appCards)
    && (!e.gate.capability || !!gate.capabilities?.includes(e.gate.capability)))
}
/** Kinds of one slot readable at a document version, plus those of the given renderer capabilities (appCards is checked
 *  where the card catalog is). */
export function uiCatalogKinds(slot: UICatalogSlot, version: 1 | 2, capabilities: readonly string[] = []): string[] {
  return UI_CATALOG.filter(e => e.slot === slot && e.gate.version <= version && (!e.gate.capability || capabilities.includes(e.gate.capability))).map(e => e.kind)
}
export function uiCatalogEntry(slot: UICatalogSlot, kind: string): UICatalogEntry {
  const e = UI_CATALOG.find(x => x.slot === slot && x.kind === kind)
  if (!e) throw new Error(`Intelligent UI catalog has no ${slot} ${kind}`)
  return e
}
/** Blocks that only exist from version 2 (a version 1 document using one is read as version 2 where allowed). */
export const UI_V2_BLOCKS: ReadonlySet<string> = new Set(uiV2Blocks())
/** The same, plus the v2 blocks of these renderer capabilities (a chart only counts where the client draws charts). */
export function uiV2Blocks(capabilities: readonly string[] = []): string[] {
  return UI_CATALOG.filter(e => e.slot === 'block' && e.gate.version === 2 && (!e.gate.capability || capabilities.includes(e.gate.capability))).map(e => e.kind)
}
