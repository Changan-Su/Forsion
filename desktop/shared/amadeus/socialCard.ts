export interface SocialCard {
  title: string
  description: string
  imageUrl: string
  url: string
}

export const publicShareToken = /^[A-Za-z0-9_-]{24}$/

function publicUrl(value: unknown, origin: string, paths: string[]): string {
  return typeof value === 'string' && origin.startsWith('https://') && paths.some(path => value === origin + path) ? value : ''
}

/** Read the anonymous projection only. A failed lookup must never fall back to the editor's local data. */
export async function fetchSocialCard(apiBase: string, token: string, signal?: AbortSignal, request: typeof fetch = fetch, publicOrigin?: string): Promise<SocialCard> {
  if (!publicShareToken.test(token)) throw new Error('Invalid public link')
  const response = await request(`${apiBase.replace(/\/+$/, '')}/amadeus/public/shares/${token}/card`, {
    signal, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
  })
  if (!response.ok) throw new Error('Share preview unavailable')
  const data: Partial<SocialCard> = await response.json()
  if (typeof data?.title !== 'string' || !data.title.trim() || data.title.length > 128 ||
      typeof data.description !== 'string' || data.description.length > 240) throw new Error('Invalid share preview')
  // Neither a response URL nor a request Host header may select a destination for the public token.
  let origin = ''
  try { origin = new URL(publicOrigin ?? apiBase).origin } catch { /* No trusted absolute origin. */ }
  return {
    title: data.title, description: data.description,
    imageUrl: publicUrl(data.imageUrl, origin, ['/shared/forsion-share.png']),
    url: publicUrl(data.url, origin, [`/share/${token}`, `/web/share/${token}`]),
  }
}

export function previewTags(card: SocialCard): [string, string][] {
  const tags: [string, string][] = [
    ['og:title', card.title], ['og:description', card.description], ['og:type', 'website'], ['og:site_name', 'Forsion'],
  ]
  if (card.imageUrl) tags.push(['og:image', card.imageUrl])
  if (card.url) tags.push(['og:url', card.url])
  return tags
}
