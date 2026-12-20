/** Product identity is shared by desktop, browser projection, and the headless Unit. */
import full from '../products/forsion.json'
import type { NativeFeatureId } from './nativeFeatures'

export interface ProductProfile {
  id: string
  displayName: string
  defaultSpace: string
  spaces: string[]
  /** Explicit installed native UI contributions. Undefined preserves legacy product profiles. */
  nativeFeatures?: NativeFeatureId[]
  agentBackend: boolean
  market: boolean
  unit?: boolean
  /** Build-only identity for a local, separately installed desktop product. */
  isolated?: boolean
  /** Deployed websites can enter their plugin workflow directly. */
  onboarding?: boolean
}

export function resolveProduct(build?: ProductProfile, runtime?: ProductProfile): ProductProfile {
  const profile: ProductProfile = build ?? runtime ?? full
  return { ...profile, unit: profile.unit ?? profile.agentBackend }
}
