import { UI_CATALOG, UI_INPUTS_CAPABILITY } from '../../contracts/intelligentUiCatalog.js'
import type { UIDocument } from '../../contracts/intelligentUi.js'
import type { ToolContext } from '../toolTypes.js'

export function uiInputsAnnounced(ctx: Pick<ToolContext, 'clientCapabilities'>): boolean {
  return !!ctx.clientCapabilities?.includes(UI_INPUTS_CAPABILITY)
}

const lines = UI_CATALOG.flatMap(e => e.gate.capability === UI_INPUTS_CAPABILITY
  ? [`- ${e.kind}: ${e.contract} ${e.use} Avoid: ${e.avoid}`]
  : e.extension?.capability === UI_INPUTS_CAPABILITY ? [`- ${e.kind}: ${e.extension.contract}`] : [])

export const INTELLIGENT_UI_INPUTS_SECTION = `## Additional native inputs and sources in intelligent_ui
Use these native components instead of HTML for preference picking, short forms and sourced comparisons.
${lines.join('\n')}
For a form use one visible block with inline fields, no extra submit action. Leave fields blank. The host
validates locally. Only confirmed answers go with the next message. Do not claim they were sent.`

/** Only the shape of the controls, never user values or model-suggested defaults. */
export function uiInputsReadout(doc: UIDocument): string {
  const lines = doc.inputs.flatMap(i => i.kind === 'choice' && i.multiple
    ? [`Multi-select: ${i.options.length} options, choose ${i.min}-${i.max}.`] : [])
  for (const b of doc.blocks) if (b.kind === 'form') {
    lines.push(`Form: ${b.fields.length} fields (${b.fields.map(f => f.kind).join(', ')}), ${b.fields.filter(f => f.required).length} required. Awaiting confirmation.`)
  }
  return lines.length ? '\n' + lines.join('\n') : ''
}
