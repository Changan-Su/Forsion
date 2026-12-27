/** Layered structure figure (分层结构图): one set of rules for the HTML card widget `<fs-layers>` and the native
 *  intelligent_ui `layers` block. Same JSON in both: {title?, caption?, columns:[{label, badge?, layers:[Layer], notes?}]}.
 *  Layer = {row:[{label, tone?}]} (2-5 side by side) or {label, detail?, tone?, items?:(string|{label, tone?})[]}.
 *
 *  Pure data and one self-contained function, no imports: the HTML card iframe cannot import, so sketchWrapper.ts injects
 *  `layersFigureIssue.toString()` into the card runtime and sketchFigures.js calls it. Keep every constant and helper INSIDE
 *  the function body; anything it reads from module scope is missing in the iframe. Guard: desktop
 *  `intelligentUiLayers.inject.test.ts` minifies this file with esbuild and runs the function source in an empty context. */

/** The limits the function enforces (written out again inside it; the guard test checks the two agree by probing). */
export const LAYERS_LIMITS = {
  columns: { min: 1, max: 6 },
  layers: { min: 1, max: 6 },
  row: { min: 2, max: 5 },
  items: 6,
  notes: 4,
  /** JSON.stringify(figure).length, in characters. */
  maxChars: 4096,
  /** Other tone values are accepted but not drawn (no data-tone / class). */
  tones: ['strong', 'warn'] as readonly string[],
  /** Layout only (colsFor), not validation: minimum column width and gap in px. */
  minColumn: 260,
  gap: 12,
} as const

/** null when the figure is drawable; otherwise "path: reason" the model can act on, e.g.
 *  `columns[1].layers[0].row: expected 2-5 boxes`. Sparse arrays are walked index by index (a hole fails). A badge longer
 *  than 6 characters is allowed (the prompt asks for ≤6, the renderer does not clip). */
export function layersFigureIssue(d: unknown): string | null {
  const MAX_CHARS = 4096
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  const isLabel = (v: unknown): boolean => typeof v === 'string' && v.trim() !== ''
  const optStr = (v: unknown): boolean => v === undefined || typeof v === 'string'
  const list = (v: unknown, min: number, max: number, p: string, what: string, each: (x: unknown, q: string) => string | null): string | null => {
    if (!Array.isArray(v) || v.length < min || v.length > max) return `${p}: expected ${min}-${max} ${what}`
    for (let i = 0; i < v.length; i++) {
      const issue = each(v[i], `${p}[${i}]`)
      if (issue) return issue
    }
    return null
  }
  const label = (v: unknown, p: string): string | null => isLabel(v) ? null : `${p}: expected non-empty text`
  const text = (v: unknown, p: string): string | null => optStr(v) ? null : `${p}: expected text`
  const layer = (L: unknown, p: string): string | null => {
    if (!isObj(L)) return `${p}: expected an object`
    if (L.row !== undefined) {
      if (L.label !== undefined || L.detail !== undefined || L.items !== undefined) return `${p}: a row layer has only row (no label, detail or items)`
      return list(L.row, 2, 5, `${p}.row`, 'boxes', (b, q) => isObj(b) ? label(b.label, `${q}.label`) : `${q}: expected {label, tone?}`)
    }
    const own = label(L.label, `${p}.label`) || text(L.detail, `${p}.detail`)
    if (own || L.items === undefined) return own
    return list(L.items, 0, 6, `${p}.items`, 'items', (x, q) => isLabel(x) || (isObj(x) && isLabel(x.label)) ? null : `${q}: expected non-empty text or {label, tone?}`)
  }
  const column = (c: unknown, p: string): string | null => {
    if (!isObj(c)) return `${p}: expected an object`
    const own = label(c.label, `${p}.label`) || text(c.badge, `${p}.badge`) || list(c.layers, 1, 6, `${p}.layers`, 'layers', layer)
    if (own || c.notes === undefined) return own
    return list(c.notes, 0, 4, `${p}.notes`, 'notes', (x, q) => typeof x === 'string' ? null : `${q}: expected text`)
  }
  if (!isObj(d)) return 'figure: expected an object'
  let size: number
  try { size = JSON.stringify(d).length } catch { return 'figure: not plain JSON' }
  if (size > MAX_CHARS) return `figure: too large (${size} characters, max ${MAX_CHARS})`
  return text(d.title, 'title') || text(d.caption, 'caption') || list(d.columns, 1, 6, 'columns', 'columns', column)
}

export type UILayersTone = 'strong' | 'warn'
export type UILayersBox = { label: string; tone?: UILayersTone }
export type UILayersLayer = { row: UILayersBox[] } | { label: string; detail?: string; tone?: UILayersTone; items?: (string | UILayersBox)[] }
export type UILayersColumn = { label: string; badge?: string; layers: UILayersLayer[]; notes?: string[] }

/** The columns of a figure layersFigureIssue accepted, with only the known fields. A tone other than strong / warn is
 *  dropped, the same as <fs-layers> not setting data-tone for it, so it is never stored or drawn. */
export function layersColumns(columns: readonly unknown[]): UILayersColumn[] {
  const tone = (t: unknown): { tone?: UILayersTone } => t === 'strong' || t === 'warn' ? { tone: t } : {}
  const box = (b: Record<string, unknown>): UILayersBox => ({ label: b.label as string, ...tone(b.tone) })
  return columns.map((v) => {
    const c = v as Record<string, unknown>
    return {
      label: c.label as string,
      ...(c.badge === undefined ? {} : { badge: c.badge as string }),
      layers: (c.layers as Record<string, unknown>[]).map((L): UILayersLayer => L.row !== undefined
        ? { row: (L.row as Record<string, unknown>[]).map(box) }
        : {
            label: L.label as string, ...(L.detail === undefined ? {} : { detail: L.detail as string }), ...tone(L.tone),
            ...(L.items === undefined ? {} : { items: (L.items as unknown[]).map(x => typeof x === 'string' ? x : box(x as Record<string, unknown>)) }),
          }),
      ...(c.notes === undefined ? {} : { notes: [...(c.notes as string[])] }),
    }
  })
}

/** Read-only text of a figure's columns (history, snapshots, the HTML card's readable text on the phone): per column
 *  "• label（badge）", then "↳ …" per layer (a row's boxes joined with " / ", otherwise label — detail — items), then the
 *  notes line by line. Whitespace runs collapse to one space. Call only on columns layersFigureIssue accepted. */
export function layersReadableLines(columns: readonly unknown[]): string[] {
  const str = (v: unknown): string => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  const label = (v: unknown): string => typeof v === 'string' ? str(v) : str((v as { label?: unknown }).label)
  const out: string[] = []
  for (const v of columns) {
    const c = v as Record<string, unknown>
    out.push(`• ${str(c.label)}${str(c.badge) ? `（${str(c.badge)}）` : ''}`)
    for (const L of c.layers as Record<string, unknown>[]) {
      const line = Array.isArray(L.row) ? L.row.map(label).join(' / ')
        : [str(L.label), str(L.detail), ...((L.items as unknown[] | undefined) || []).map(label)].filter(Boolean).join(' — ')
      if (line) out.push(`↳ ${line}`)
    }
    for (const n of (c.notes as unknown[] | undefined) || []) if (str(n)) out.push(str(n))
  }
  return out
}
