// The engine's file export strips tool defaults. Keep an explicit list of editable
// properties so selections, pointer state, viewports and device flags never travel.
import { z } from 'zod'
import type { AppState, ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types'
import { LINE_MEMBERS, SHAPE_MEMBERS, newGroupState, type GroupState } from './BoardToolbar'
import { highlighterPalette, type PenState } from './PenRow'
import { PEN_ORDER, PENS } from './pens'

const color = z.string().max(128)
const width = z.number().nonnegative().nullable()
const widthKey = z.enum(['extraThin', 'thin', 'medium', 'bold', 'extraBold']).nullable()
const variability = z.enum(['constant', 'variable'])
const fill = z.enum(['hachure', 'cross-hatch', 'solid', 'zigzag', 'dashed', 'zigzag-line', 'dots', ''])
const arrowhead = z.enum([
  'arrow', 'bar', 'circle', 'circle_outline', 'triangle', 'triangle_outline', 'diamond', 'diamond_outline',
  'cardinality_one', 'cardinality_many', 'cardinality_one_or_many', 'cardinality_exactly_one', 'cardinality_zero_or_one', 'cardinality_zero_or_many',
]).nullable()
const topPicks = z.array(color).nullable()
const penBase = {
  currentItemStrokeWidthKey: widthKey, currentItemStrokeWidth: width,
  currentItemStrokeVariability: variability, currentItemStrokeColor: color,
  currentItemBackgroundColor: color, currentItemFillStyle: fill, currentItemRoughness: z.number(),
}
const penSnapshot = z.object({
  ...penBase,
  currentItemStrokeVariability: variability.nullable(),
  currentItemStrokeColor: color.nullable(),
  currentItemBackgroundColor: color.nullable(),
  currentItemFillStyle: fill.nullable(),
  currentItemRoughness: z.number().nullable(),
}).partial().nullable()
const properties = {
  ...penBase,
  currentItemStrokeStyle: z.enum(['solid', 'dashed', 'dotted']), currentItemOpacity: z.number().min(0).max(100),
  currentItemFontFamily: z.number().int(), currentItemFontSize: z.number().positive(), currentItemTextAlign: z.enum(['left', 'center', 'right']),
  currentItemStartArrowhead: arrowhead, currentItemEndArrowhead: arrowhead, currentItemArrowType: z.enum(['sharp', 'round', 'elbow']),
  currentItemRoundness: z.enum(['round', 'sharp']), currentItemFrameRole: z.literal('marker').nullable(),
  resetCustomPen: penSnapshot,
  colorTopPicks: z.object({ elementStroke: topPicks, elementBackground: topPicks, bucketFill: topPicks }),
  objectsSnapModeEnabled: z.boolean(),
  viewModeEnabled: z.boolean(),
  zenModeEnabled: z.boolean(),
}
const propertyKeys = Object.keys(properties) as (keyof typeof properties)[]
const schema = z.object({
  ...properties,
  tool: z.enum(['selection', 'lasso', 'freedraw', 'rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'text', 'frame', 'hand', 'eraser', 'bucketfill']),
  locked: z.boolean(), pen: z.enum(PEN_ORDER).nullable(), roundCap: z.boolean().nullable(),
  parkedPen: penSnapshot, shape: z.enum(SHAPE_MEMBERS), line: z.enum(LINE_MEMBERS),
}).partial()

export function readToolSeed(raw: Record<string, unknown> | undefined, scene: ExcalidrawInitialDataState) {
  // One obsolete or malformed property must not invalidate the rest of a drawing.
  const valid = Object.entries(raw ?? {}).filter(([k, v]) =>
    Object.hasOwn(schema.shape, k) && schema.shape[k as keyof typeof schema.shape].safeParse(v).success)
  const { tool, locked, pen, parkedPen, roundCap, shape, line, ...appState } = schema.parse(Object.fromEntries(valid))
  const opts = pen ? PENS[pen].penOptions : null
  const options = opts && pen === 'highlighter' && roundCap != null
    ? { ...opts.options, start: { ...opts.options.start, cap: roundCap }, end: { ...opts.options.end, cap: roundCap } }
    : opts?.options
  // The fork interprets a numeric legacy width as an override of the named width.
  if (appState.currentItemStrokeWidthKey && appState.currentItemStrokeWidth == null) appState.currentItemStrokeWidth = undefined
  const originalTool = scene.appState?.activeTool
  const data = { ...scene, appState: {
    ...scene.appState,
    ...appState,
    ...(tool || locked != null ? { activeTool: { ...originalTool, type: tool ?? originalTool?.type ?? 'selection', locked: locked ?? originalTool?.locked ?? false } } : {}),
    ...(tool === 'lasso' || tool === 'selection' ? { preferredSelectionTool: { type: tool, initialized: true } } : {}),
    ...(opts ? { currentStrokeOptions: { ...opts, options }, colorPalette: pen === 'highlighter' ? highlighterPalette : undefined } : {}),
  } } as ExcalidrawInitialDataState
  const group = newGroupState()
  if (shape) group.shape = shape
  if (line) group.line = line
  return { data, pen: pen ?? null, parkedPen, group, tool, locked }
}

export function captureFileTools(st: AppState, pen: PenState, group: GroupState): Record<string, unknown> {
  const snapshot: Record<string, unknown> = {
    pen: pen.active, parkedPen: pen.parked, shape: group.shape, line: group.line, tool: st.activeTool.type, locked: st.activeTool.locked,
    roundCap: pen.active === 'highlighter' ? st.currentStrokeOptions?.options?.start?.cap ?? null : null,
  }
  for (const key of propertyKeys) snapshot[key] = st[key] ?? null
  return snapshot
}

export function changedFileTools(previous: Record<string, unknown>, next: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(next).filter(([key, value]) => {
    const old = previous[key]
    return old !== value && (typeof value !== 'object' || typeof old !== 'object' || JSON.stringify(old) !== JSON.stringify(value))
  }))
}
