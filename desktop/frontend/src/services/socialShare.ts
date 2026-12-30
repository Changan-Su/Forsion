import { fetchSocialCard, publicShareToken } from '@amadeus-shared/socialCard'
import type { Locale } from '../i18n'
import type { AmadeusViewPublish } from '../types'

export type SocialChannel = 'wechat' | 'timeline' | 'qq' | 'qzone'

export interface SocialSharePlugin {
  /** Build configuration only. The SDK and installation check wait for consent in the native share flow. */
  availability(): Promise<{ wechat: boolean; qq: boolean }>
  share(request: { channel: SocialChannel; url: string; locale: Locale }): Promise<{ opened: boolean }>
}

/** Published notes and read-only views do not carry a form state. Unknown or closed forms stay hidden. */
export function canSharePublishedLink(link: { mode?: string } & Partial<Pick<AmadeusViewPublish, 'kind' | 'state' | 'blocked'>>): boolean {
  if (link.blocked) return false
  if (link.mode !== undefined && link.mode !== 'view') return link.mode === 'page' || link.mode === 'subtree'
  return link.kind === 'read' ? link.state === undefined : link.kind === 'form' && link.state === 'open'
}

// The fragment selects a subpage in the viewer. It never supplies the card title or the metadata request.
function publicLink(url: string): { token: string; page?: string } | null {
  if (url.length > 2048) return null
  const match = /^https:\/\/ai2?\.forsion\.net\/(?:web\/)?share\/([^/#?]+)(?:#(.+))?$/.exec(url)
  if (!match || !publicShareToken.test(match[1])) return null
  const [, token, hash] = match
  if (!hash) return { token }
  try {
    const page = decodeURIComponent(hash)
    if (encodeURIComponent(page) !== hash || /[\u0000-\u001f\u007f]/.test(page) || page.split('/').some(part => !part || part.startsWith('.'))) return null
    return { token, page }
  } catch { return null }
}

export function createSocialShare(plugin: SocialSharePlugin, apiBase: string, request: typeof fetch) {
  let configured: Promise<SocialChannel[]> | undefined
  return {
    available(url: string): Promise<SocialChannel[]> {
      if (!publicLink(url)) return Promise.resolve([])
      return configured ??= plugin.availability().then(({ wechat, qq }) => {
        const channels: SocialChannel[] = []
        if (wechat) channels.push('wechat', 'timeline')
        if (qq) channels.push('qq', 'qzone')
        return channels
      }).catch(() => { configured = undefined; return [] })
    },
    async prepare(url: string, locale: Locale, signal: AbortSignal) {
      const link = publicLink(url)
      if (!link || signal.aborted) throw new Error('Invalid public link')
      const check = new AbortController()
      const abort = (): void => check.abort()
      const timer = setTimeout(abort, 8000)
      signal.addEventListener('abort', abort)
      try {
        await fetchSocialCard(apiBase, link.token, check.signal, request)
        if (link.page && !check.signal.aborted) {
          const response = await request(`${apiBase.replace(/\/+$/, '')}/amadeus/public/shares/${link.token}/tree`, {
            signal: check.signal, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
          })
          const tree = response.ok ? await response.json() : null
          if (!Array.isArray(tree?.pages) || !tree.pages.includes(link.page)) throw new Error('Subpage is not public')
        }
        if (check.signal.aborted) throw new Error('Share check cancelled')
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
      }
      // The native side checks again after consent and builds its own card from public metadata.
      return (channel: SocialChannel) => signal.aborted ? undefined : plugin.share({ channel, url, locale })
    },
  }
}

export type SocialShare = ReturnType<typeof createSocialShare>
