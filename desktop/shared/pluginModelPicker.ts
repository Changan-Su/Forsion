/** A local selection draft. Empty means follow the host slot; `local` means on-device ASR.
 *  `chat`: models that can hold a conversation and use tools (a plugin's own agent tasks); empty follows the
 *  default chat model. */
export type PluginModelKind = 'asr' | 'translation' | 'chat'
/** The kinds this host's picker and catalog understand (`ctx.ui.modelPickerKinds`); older hosts lack `chat`. */
export const PLUGIN_MODEL_KINDS: readonly PluginModelKind[] = Object.freeze(['asr', 'translation', 'chat'] as const)
export interface PluginModelInfo {
  id: string
  name: string
  provider: string
  source: 'forsion' | 'direct' | 'local'
  available: boolean
  /** Machine translation models cannot follow a custom correction prompt. */
  supportsCorrection: boolean
}
export interface PluginModelCatalog { models: PluginModelInfo[]; defaultModelId: string }
export interface PluginModelPickerOptions {
  kind: PluginModelKind
  value: string
  label: string
  followLabel: string
  scopeKey?: string
  disabled?: boolean
  onChange(value: string): void
}
export interface PluginModelPickerHandle { update(patch: Partial<PluginModelPickerOptions>): void; dispose(): void }
