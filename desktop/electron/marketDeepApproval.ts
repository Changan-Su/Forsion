import { createHash } from 'node:crypto'
import { deepDeclarationJson, parseAddonDeep, type AddonDeep } from '../shared/addonDeep'
import { MARKET_INSTALL_DIR } from '../shared/pluginAliases'

interface Approval {
  addonVersion: string
  packageSha256: string
  packageDigest: string
  parentId: string
  targetId: string
  targetVersion: string
  entrySha256: string
  deepSha256: string
}

/** The host keeps the reviewed archive identity outside the extracted plugin. */
export interface StoreDeepReceipt {
  itemId: string
  packageId: string
  approval: Approval
}

const uuid = (x: unknown): x is string => typeof x === 'string' && MARKET_INSTALL_DIR.test('market-' + x)
const hash = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const version = (v: string) => v.replace(/^v/i, '')
const name = (x: unknown): x is string => typeof x === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(x)
const text = (x: unknown): x is string => typeof x === 'string' && !!x && x.trim() === x

function approval(raw: unknown): Approval | undefined {
  const a = raw as Partial<Approval> | null
  if (!a || !uuid(a.parentId) || !name(a.targetId) || !text(a.addonVersion) || !text(a.targetVersion) ||
      !hash(a.packageSha256) || !hash(a.entrySha256) || !hash(a.deepSha256) ||
      typeof a.packageDigest !== 'string' || !/^ft1:[a-f0-9]{64}$/.test(a.packageDigest)) return
  return { addonVersion: a.addonVersion, packageSha256: a.packageSha256, packageDigest: a.packageDigest,
    parentId: a.parentId, targetId: a.targetId, targetVersion: a.targetVersion, entrySha256: a.entrySha256, deepSha256: a.deepSha256 }
}

export function readStoreDeep(raw: unknown, slug: string, id: unknown): StoreDeepReceipt | undefined {
  const r = raw as Partial<StoreDeepReceipt> | null
  const a = approval(r?.approval)
  if (!a || !uuid(r?.itemId) || 'market-' + r.itemId !== slug || r.itemId === a.parentId ||
      !name(r.packageId) || r.packageId !== id) return
  return { itemId: r.itemId, packageId: r.packageId, approval: a }
}

export function matchesDeep(a: Approval, deep: AddonDeep, addonVersion: unknown) {
  return a.addonVersion === addonVersion && a.targetId === deep.target.id && a.targetVersion === deep.target.version &&
    a.entrySha256 === deep.target.sha256 && a.deepSha256 === sha(deepDeclarationJson(deep))
}

/** Only the install response for these exact bytes may issue a receipt. */
export function storeDeepReceipt(itemId: string, info: unknown, bytes: Buffer, manifest: Record<string, unknown> | null, requested?: string) {
  const response = info as Record<string, unknown> | null
  const a = approval(response?.deepApproval)
  if (!a || !manifest || response?.id !== itemId || response.installSlug !== 'market-' + itemId ||
      response.type !== 'amadeus-plugin' || response.addonKind !== 'feature' ||
      (response.source !== 'zip' && response.source !== 'github') ||
      response.version !== version(a.addonVersion) || (requested && version(requested) !== response.version) ||
      a.packageSha256 !== sha(bytes)) return
  const parsed = parseAddonDeep(manifest)
  if (!parsed.ok || !matchesDeep(a, parsed.deep, manifest.version)) return
  return readStoreDeep({ itemId, packageId: manifest.id, approval: a }, response.installSlug, manifest.id)
}

export type DeepLookup = (itemId: string, version: string) => Promise<unknown>

export async function reviewStillCurrent(r: StoreDeepReceipt, lookup: DeepLookup) {
  const v = version(r.approval.addonVersion)
  const detail = await lookup(r.itemId, v) as Record<string, unknown> | null
  return detail?.id === r.itemId && detail.installSlug === 'market-' + r.itemId && detail.type === 'amadeus-plugin' &&
    detail.latestVersion === v && detail.rawApprovedVersion === r.approval.addonVersion &&
    JSON.stringify(approval(detail.deepApproval)) === JSON.stringify(r.approval)
}
