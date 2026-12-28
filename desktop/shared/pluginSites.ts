/**
 * Websites the user lets a plugin reach at run time (`ctx.sites`), and video playback from them.
 * Pure helpers and wire types shared by the main process (electron/pluginSites/) and the renderer.
 */
import { normalizeNetworkPattern } from './pluginNetwork'

/** Hosts one dialog can list. */
export const MAX_SITES_PER_REQUEST = 20
/** Hosts remembered per plugin, allowed and refused together. */
export const MAX_SITES_PER_PLUGIN = 300
export const MAX_SITE_REASON = 80

/** One exact host name, lower case, no wildcard; anything else is null. Accepts a full address too, but only one that could be
 *  reached: https on the default port. */
export function normalizeSiteHost(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null
  const given = raw.trim()
  let url: URL
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `https://${given}`) } catch { return null }
  if (url.protocol !== 'https:' || url.port) return null
  const normal = normalizeNetworkPattern(url.hostname)
  return normal && !normal.startsWith('*') ? normal : null
}

/** Plugin-written text shown in a host dialog: one line, no control or direction-changing characters. */
export function siteReason(raw: unknown): string {
  return typeof raw === 'string'
    ? raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_SITE_REASON)
    : ''
}

export interface SiteRecord {
  host: string
  state: 'allowed' | 'refused'
  /** Video hosts that pages on this site load from are allowed without asking again. */
  videos: boolean
}
export type SitesErrorCode =
  | 'sites_not_allowed' | 'sites_unreadable' | 'sites_bad_request' | 'sites_busy' | 'sites_timeout'
  | 'sites_no_video' | 'sites_check_needed' | 'sites_failed'
export type SitesFailure = { ok: false; code: SitesErrorCode; message: string; hosts?: string[]; status?: number }
export type SitesReply<T> = { ok: true; value: T } | SitesFailure

export type VideoKind = 'hls' | 'file'
export interface FoundVideo { id: string; url: string; referer: string; kind: VideoKind }
/** What the host needs to play: an address made of a random handle, never the website's own. */
export interface OpenedVideo { handle: string; src: string; kind: VideoKind }
export type VideoFailureReason = 'not-allowed' | 'expired' | 'unsupported' | 'network'
export interface VideoFailure { reason: VideoFailureReason; hosts?: string[]; status?: number }

export const MEDIA_SCHEME = 'forsion-media'
/** Operations a running plugin can ask for. The caller is identified by its activation, never by an id it sends. */
export type PluginSitesOp = 'request' | 'list' | 'forget' | 'net' | 'findVideo' | 'stopFind' | 'check' | 'openVideo' | 'canCaptureVideo' | 'videoFailure' | 'closeVideo'
export type PluginSitesCall = (op: PluginSitesOp, ...args: unknown[]) => Promise<unknown>
/** Settings: only the host's own code can call these. */
export interface PluginSitesAdmin {
  list(pluginId: string): Promise<SitesReply<SiteRecord[]>>
  /** Taking back an allowed site refuses it; `forget` drops the answer, so the plugin may ask again. */
  revoke(pluginId: string, host: string): Promise<SitesReply<null>>
  forget(pluginId: string, host: string): Promise<SitesReply<null>>
}
