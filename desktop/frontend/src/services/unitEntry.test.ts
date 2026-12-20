import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

async function boot(baseURI: string, defaultSpace: string, projection = 'public', member = false) {
  const profile = { defaultSpace, spaces: [], nativeFeatures: ['tangu', 'amadeus'] }
  vi.stubGlobal('location', new URL(baseURI))
  vi.stubGlobal('document', { baseURI })
  vi.stubGlobal('window', {
    __FORSION_UNIT_PAGE__: { projection, member: member ? { spaces: [] } : undefined },
    __FORSION_PRODUCT_RUNTIME__: profile,
  })
  const { unitEntryError } = await import('../../../../web/src/unitEntry')
  expect(unitEntryError).toBeUndefined()
  return profile
}

it.each([
  ['https://ai.forsion.net/web/', 'tangu'],
  ['https://ai2.forsion.net/web/', 'amadeus'],
])('enables Home and retains the explicit Unit target on %s', async (url, target) => {
  expect(await boot(url, target)).toEqual({
    defaultSpace: target, publicWebHome: true, spaces: ['home'], nativeFeatures: ['tangu', 'amadeus'],
  })
})

it.each([
  ['https://ai.forsion.net/admin/', 'public', false],
  ['https://other.test/web/', 'public', false],
  ['https://ai.forsion.net/web/', 'local', false],
  ['https://ai2.forsion.net/web/', 'public', true],
])('keeps the original profile for %s (%s, member %s)', async (url, mode, member) => {
  expect(await boot(url, 'tangu', mode, member)).toEqual({
    defaultSpace: 'tangu', spaces: [], nativeFeatures: ['tangu', 'amadeus'],
  })
})
