import { fetchSocialCard, previewTags, publicShareToken, type SocialCard } from '../../desktop/shared/amadeus/socialCard'

interface WeChat {
  config(options: { debug: false; appId: string; timestamp: number; nonceStr: string; signature: string; jsApiList: string[] }): void
  ready(callback: () => void): void
  error(callback: () => void): void
  updateAppMessageShareData(options: { title: string; desc: string; imgUrl: string; link: string }): void
  updateTimelineShareData(options: { title: string; imgUrl: string; link: string }): void
}

const sdkUrl = 'https://res.wx.qq.com/open/js/jweixin-1.6.0.js'
const sdkHash = 'sha384-bhnoAf0QbZ3a4P9JqPJNMlBxDP0bxxqnuRLFdwyTOUOUqCcvFKk6Jv4M+x9r+P+d'

function loadWeChat(): Promise<WeChat> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = sdkUrl
    script.integrity = sdkHash
    script.crossOrigin = 'anonymous'
    script.referrerPolicy = 'no-referrer'
    script.onload = () => {
      const wx = (window as Window & { wx?: WeChat }).wx
      if (wx) resolve(wx)
      else reject()
    }
    script.onerror = () => reject()
    document.head.appendChild(script)
  })
}

// Only WeChat's forwarding parameters belong in the signature. Login parameters never leave this page.
function signingUrl(token: string, pages: string[]): string | undefined {
  const url = new URL(location.href)
  if (url.protocol !== 'https:' || url.username || url.password ||
      ![`/share/${token}`, `/web/share/${token}`].includes(url.pathname.replace(/\/$/, ''))) return
  // The SDK can read location.href independently of the URL sent for signing.
  if (url.hash && !pages.some(path => '#' + encodeURIComponent(path) === url.hash)) return
  if (url.search) {
    const params = url.search.slice(1).split('&')
    if (new Set(url.searchParams.keys()).size !== params.length ||
        !params.every(p => /^(?:from=(?:singlemessage|groupmessage|timeline)|isappinstalled=[01])$/.test(p))) return
  }
  url.hash = ''
  return url.href
}

async function stillPublished(api: string, token: string, page: string): Promise<boolean> {
  if (page.split('/').some(part => !part || part.startsWith('.'))) return false
  const response = await fetch(`${api}/amadeus/public/shares/${token}/tree`, {
    signal: AbortSignal.timeout(5000), credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
  })
  const tree = response.ok ? await response.json() : null
  return Array.isArray(tree?.pages) && tree.pages.includes(page)
}

async function registerWeChat(api: string, token: string, card: SocialCard, pages: string[], onReady: (wx: WeChat, page?: string) => void): Promise<void> {
  if (!/MicroMessenger\//i.test(navigator.userAgent) || !card.imageUrl) return
  const url = signingUrl(token, pages)
  if (!url) return
  const hash = location.hash
  const page = hash ? pages.find(p => '#' + encodeURIComponent(p) === hash) : undefined
  const unchanged = () => location.hash === hash && signingUrl(token, pages) === url
  if (hash && (!page || !await stillPublished(api, token, page) || !unchanged())) return
  const response = await fetch(`${api}/amadeus/public/shares/${token}/wechat-signature`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }),
    signal: AbortSignal.timeout(8000), credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
  })
  if (!response.ok) return
  const { enabled, appId, timestamp, nonceStr, signature } = await response.json()
  if (enabled !== true || !appId || !Number.isSafeInteger(timestamp) || !nonceStr || !signature || !unchanged()) return
  const wx = await loadWeChat()
  if (!unchanged()) return
  let failed = false
  wx.error(() => { failed = true })
  wx.ready(() => {
    if (!failed && unchanged()) {
      try { onReady(wx, page) } catch { /* Some clients do not expose both sharing menus. */ }
    }
  })
  wx.config({ appId, timestamp, nonceStr, signature, debug: false, jsApiList: ['updateAppMessageShareData', 'updateTimelineShareData'] })
}

/** A subpage can change without a navigation. Its path must come from the published tree. */
export function installSharePreview(api: string, token: string, pages: string[] = []): (path: string) => Promise<void> {
  let navigation = 0
  let update: ((page?: string) => void) | undefined
  if (!publicShareToken.test(token)) return async () => {}
  void fetchSocialCard(api, token, AbortSignal.timeout?.(5000), fetch, location.origin).then((card) => {
    for (const [name, content] of previewTags(card)) {
      const tag = document.head.querySelector<HTMLMetaElement>(`meta[property="${name}"]`) ?? document.createElement('meta')
      tag.setAttribute('property', name)
      tag.content = content
      if (!tag.parentNode) document.head.appendChild(tag)
    }
    return registerWeChat(api, token, card, pages, (wx, initial) => {
      const root = location.origin + location.pathname
      update = page => {
        const link = root + (page ? '#' + encodeURIComponent(page) : '')
        const data = { title: card.title, imgUrl: card.imageUrl, link }
        wx.updateAppMessageShareData({ ...data, desc: card.description })
        wx.updateTimelineShareData(data)
      }
      update(initial)
    })
  }).catch(() => { /* A preview or SDK failure must not prevent reading the page. */ })
  return async (path) => {
    if (!update) return
    const current = ++navigation
    try {
      // Reset both menus immediately. A stale sidebar entry or late response cannot restore an unpublished path.
      update()
      const hash = '#' + encodeURIComponent(path)
      if (location.hash !== hash || !pages.includes(path)) return
      if (await stillPublished(api, token, path) && navigation === current && location.hash === hash) update(path)
    } catch { /* Keep the root link if the live tree is unavailable. */ }
  }
}
