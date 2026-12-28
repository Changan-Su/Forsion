/** Native UI implementations are shared code; installed packages grant activation. */
export const NATIVE_FEATURE_IDS = ['amadeus', 'tangu', 'calendar', 'automation', 'public'] as const
export type NativeFeatureId = typeof NATIVE_FEATURE_IDS[number]
export const NATIVE_FEATURE_SPACES: Readonly<Record<NativeFeatureId, readonly string[]>> = {
  amadeus: ['amadeus'], tangu: ['tangu'], calendar: ['calendar'], automation: ['automation'], public: ['public'],
}
export const isNativeFeatureId = (value: unknown): value is NativeFeatureId =>
  typeof value === 'string' && (NATIVE_FEATURE_IDS as readonly string[]).includes(value)
export function nativeFeatureSpaceIds(features: readonly NativeFeatureId[]): string[] {
  return [...new Set(features.flatMap((feature) => NATIVE_FEATURE_SPACES[feature]))]
}

/** An explicit installation list is authoritative, including an empty list.
 * Legacy products without this field keep their existing capability defaults. */
export function nativeFeatureEnabled(
  profile: { nativeFeatures?: readonly NativeFeatureId[]; spaces: readonly string[] },
  feature: NativeFeatureId,
  legacyEnabled = profile.spaces.includes(feature),
): boolean {
  return profile.nativeFeatures === undefined ? legacyEnabled : profile.nativeFeatures.includes(feature)
}

// A front-end package declares a feature, not permission to use a service.
// A transport can offer a subset without maintaining a second Space registry.
export type UnitService = 'notes' | 'engine' | 'scheduler' | 'publishing'
const requiredServices: Record<NativeFeatureId, readonly UnitService[]> = {
  amadeus: ['notes'], calendar: ['notes'], tangu: ['engine'],
  automation: ['engine', 'scheduler'], public: ['publishing'],
}

export function canServeFeature(id: unknown, services: readonly UnitService[]): id is NativeFeatureId {
  return isNativeFeatureId(id) && requiredServices[id].every(service => services.includes(service))
}

// These are the only isolated transports installed by the seat host. Never
// infer a scheduler or publishing authority from an installed package.
export function seatServices(notes: boolean, engine: boolean, scheduler = false): UnitService[] {
  const services: UnitService[] = []
  if (notes) services.push('notes')
  if (engine) services.push('engine')
  if (engine && scheduler) services.push('scheduler')
  return services
}
