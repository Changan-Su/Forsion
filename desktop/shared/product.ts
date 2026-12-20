/** Product identity is shared by desktop, browser projection, and the headless Unit. */
import full from '../products/forsion.json'
import type { NativeFeatureId } from './nativeFeatures'

type ProductCopy = { zh: string; en: string }
type ProductPalette = 'cream' | 'ink' | 'genesis2' | 'teal' | 'sage' | 'zhi' | 'lavender' | 'coral'

/** Build output. Only the desktop build can opt into single-view navigation. */
export interface ProductBranding {
  version: 1
  skin: ProductPalette
  background: ProductPalette
  font: 'system' | 'inter' | 'noto-sans'
  material: 'flat' | 'raised'
  motion: 'pulse' | 'still'
  navigation: 'side' | 'top'
  appearance: boolean
  attribution: 'splash' | 'about'
  about: ProductCopy
  guide: ProductCopy[]
  support: ProductCopy
  logo: string
  view: string
}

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
  branding?: ProductBranding
  /** Deployed websites can enter their plugin workflow directly. */
  onboarding?: boolean
}

export function resolveProduct(build?: ProductProfile, runtime?: ProductProfile): ProductProfile {
  const profile: ProductProfile = build ?? runtime ?? full
  return { ...profile, unit: profile.unit ?? profile.agentBackend }
}
