/**
 * Light on purpose (no imports): the Store's labels (also rendered inside chat messages) and the subscription restore read it.
 * `touches.engine` on a Store card (an add-on): what its released package brings to Tangu (tools = tangu-plugins/,
 * skills = skills/), as the Store read it. null = not said, nothing brought, or not exactly two booleans.
 */
export function addonEngineOf(card: unknown): { tools: boolean; skills: boolean } | null {
  const touches = card && typeof card === 'object' ? (card as { touches?: unknown }).touches : null
  const e = touches && typeof touches === 'object' ? (touches as { engine?: unknown }).engine : null
  if (!e || typeof e !== 'object') return null
  const { tools, skills } = e as { tools?: unknown; skills?: unknown }
  if (typeof tools !== 'boolean' || typeof skills !== 'boolean' || (!tools && !skills)) return null
  return { tools, skills }
}
