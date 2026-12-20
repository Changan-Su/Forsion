// Install the profile before any imports that read PRODUCT. Session transport belongs to the host.
import { memberCore } from '../../desktop/shared/memberCores'
import { projectWebCatalog, type PackagedUI } from '../../desktop/shared/unitProduct'
type Catalog = Omit<Parameters<typeof projectWebCatalog>[0], 'memberUi'> & { memberData?: boolean; memberMarket?: boolean; memberUiAdmin?: boolean; memberRecovery?: boolean; memberUi?: Array<{ plugin: string; version: string; generation: number; webDigest?: string; profile?: { spaces: string[]; workFolder: boolean } }>; modelAutomation?: boolean }
const host = window as unknown as {
  __FORSION_UNIT_PAGE__?: {
    projection?: 'public' | 'local'
    services?: { market?: boolean; quota?: boolean; manageAgents?: boolean }
    inventory?: { plugins: PackagedUI['plugin'][]; spaces: unknown[] }
    acceptInventory?: (plugins: PackagedUI['plugin'][]) => void
    member?: { management?: string; spaces?: unknown[]; requested?: string; catalog?: Catalog; bundled?: PackagedUI[] }
  }
  __FORSION_PRODUCT_RUNTIME__?: ReturnType<typeof projectWebCatalog>['product']
}
const page = host.__FORSION_UNIT_PAGE__
const member = page?.member
export let unitEntryError: Error | undefined
try {
  if (page && member?.management === '../../proxy/web/') {
    page.services = { ...page.services, manageAgents: true }
  }
  if (page && member?.catalog) {
    const catalog = member.catalog
    const { product, plugins, spaces } = projectWebCatalog(catalog, member.bundled || [], member.requested, page.services)
    host.__FORSION_PRODUCT_RUNTIME__ = product
    page.inventory = { plugins, spaces }
    const accept = page.acceptInventory
    delete page.acceptInventory
    accept?.(plugins)
    Object.assign(member, {
      uiAdmin: catalog.memberUiAdmin === true,
      recovery: catalog.memberRecovery === true,
      calendarGrant: catalog.memberUi?.find(row => memberCore(row)?.capabilities.includes('calendar') &&
        plugins.some(plugin => plugin.id === row.plugin && plugin.version === row.version)),
      uiGenerations: new Map(catalog.memberUi?.map(row => [row.plugin, row.generation])),
      releases: catalog.memberMarket === true,
      data: catalog.memberData === true && (catalog.spaces.length > 0 || plugins.length > 0),
      uiFiles: new Map(catalog.memberUi?.filter(row => row.profile).map(row => [row.plugin, row.profile?.workFolder === true])),
      notes: catalog.memberNotes === true && product.nativeFeatures?.includes('amadeus'),
      modelAutomation: catalog.modelAutomation === true,
      scheduler: catalog.memberScheduler === true && product.nativeFeatures?.includes('automation'),
      engineAvailable: catalog.memberEngine === true && product.agentBackend,
    })
    delete member.bundled
  } else if (page && member) {
    // Existing gateways supply a precomputed profile and trusted plugin inventory.
    const legacy = member as { plugins?: PackagedUI['plugin'][] }
    if (!Array.isArray(member.spaces)) throw Error('Missing Unit Space inventory')
    page.inventory = { plugins: legacy.plugins ?? [], spaces: member.spaces }
  }
  const profile = host.__FORSION_PRODUCT_RUNTIME__
  if (!member && page?.projection === 'public' && profile && !profile.spaces.includes('home')) {
    const base = new URL('.', document.baseURI)
    if (base.origin === location.origin && (base.href === 'https://ai.forsion.net/web/' || base.href === 'https://ai2.forsion.net/web/')) {
      profile.defaultHomeSlot = profile.defaultSpace
      profile.spaces = [...profile.spaces, 'home']
    }
  }
  if (!member && page?.services?.market === true && host.__FORSION_PRODUCT_RUNTIME__) host.__FORSION_PRODUCT_RUNTIME__.market = true
} catch (error) {
  // Let bootstrap show the normal retry UI before any renderer or storage starts.
  unitEntryError = error instanceof Error ? error : new Error('Invalid Unit catalog')
}
