/**
 * "Allow this plugin to use these websites?" Plugins run in the same page as Forsion's own interface and could press a
 * button drawn there, so the question gets its own window. That window runs no script at all: the form's submit address
 * is read here and never loaded.
 */
import { createHash } from 'node:crypto'
import { BrowserWindow } from 'electron'
import { defineMainMessages, mainLocale, mt } from '../mainI18n'

defineMainMessages({
  'main.sites.title': { zh: '允许「{name}」访问这些网站？', en: 'Allow "{name}" to access these websites?' },
  'main.sites.detail': { zh: '允许后，这个插件可以读取这些网站，也可以在后台打开它们的网页。只对这个插件有效，之后可以在设置 → 插件里逐个收回。', en: 'The plugin will be able to read these websites and open their pages in the background. This applies to this plugin only. You can take each one back later in Settings → Plugins.' },
  'main.sites.videoTitle': { zh: '允许「{name}」从新的地址取视频？', en: 'Allow "{name}" to load video from a new address?' },
  'main.sites.videoDetail': { zh: '视频放在下面的地址，和你允许过的网站不是同一个。', en: 'The video is stored at the address below, which is not the website you allowed.' },
  'main.sites.follow': { zh: '以后 {site} 的视频放在别的地址，也直接播放', en: 'When {site} stores its videos at other addresses later, play them without asking me' },
  'main.sites.note': { zh: '这些网站和网址下面的说明由插件提供，Forsion 没有核对过。', en: 'The plugin provided these websites and the lines under them. Forsion has not checked them.' },
  'main.sites.videoNote': { zh: '网址下面的说明是插件写的。', en: 'The lines under the addresses were written by the plugin.' },
  'main.sites.allow': { zh: '允许勾选的', en: 'Allow selected' },
  'main.sites.allowOne': { zh: '允许', en: 'Allow' },
  'main.sites.deny': { zh: '不允许', en: "Don't allow" },
  'main.sites.check.title': { zh: '{host} · 完成验证后关掉这个窗口，回到「{name}」', en: '{host} · Finish the check, then close this window to return to "{name}"' },
})

const ANSWER = 'https://answer.invalid/'
/** A click already on its way when the window appears is not an answer. */
const SETTLE_MS = 400
const STYLE = `
:root{color-scheme:light;--bg:#fdfdfc;--text:#1c1c1c;--muted:#5f5f5d;--line:#eae9e7;--soft:#f1f0ee}
:root[data-mode=dark]{color-scheme:dark;--bg:#353538;--text:#f2efe8;--muted:#aca59b;--line:#48484c;--soft:#414145}
*{box-sizing:border-box}html,body{margin:0;height:100%}body{background:var(--bg);color:var(--text);font:13px/1.5 system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif}
form{display:flex;flex-direction:column;height:100%}main{flex:1;min-height:0;overflow:auto;padding:22px 24px 8px}
h1{font-size:16px;line-height:1.4;margin:0 0 6px;font-weight:600;overflow-wrap:anywhere}p{margin:0;color:var(--muted)}
ul{list-style:none;margin:14px 0 12px;padding:0}li+li{border-top:1px solid var(--line)}
label{display:flex;align-items:center;gap:14px;padding:10px 0;cursor:pointer}label span{flex:1;min-width:0;overflow-wrap:anywhere}label b{display:block;font-weight:600}label small{display:block;font-size:12px;color:var(--muted)}
input{width:16px;height:16px;margin:0;flex:none;accent-color:var(--text)}.follow{padding:0 0 12px}.follow input{order:-1}.note{font-size:12px}
footer{display:flex;justify-content:flex-end;gap:8px;padding:12px 24px 18px}button{font:inherit;padding:6px 16px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--text)}button:hover{background:var(--soft)}
button.main{background:var(--text);color:var(--bg);border-color:transparent}button.main:hover{opacity:.86}:focus-visible{outline:2px solid var(--text);outline-offset:2px}
`
const STYLE_HASH = createHash('sha256').update(STYLE).digest('base64')
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export interface SitesQuestion {
  name: string
  sites: Array<{ host: string; reason: string }>
  /** Video addresses met on this allowed site: offers to allow its later ones too. */
  videosFrom?: string
}
/** null = closed without answering. */
export type SitesAnswer = { allowed: string[]; follow: boolean } | null

/** Video hosts were seen by Forsion itself, so there only the plugin's own words need a remark. */
const note = (q: SitesQuestion): string => (!q.videosFrom ? mt('main.sites.note') : q.sites.some((s) => s.reason) ? mt('main.sites.videoNote') : '')

export function questionHtml(q: SitesQuestion, dark: boolean): string {
  const video = !!q.videosFrom, one = q.sites.length === 1
  // "Don't allow" comes first in the form, so pressing Enter in a checkbox never allows anything.
  return `<!doctype html><html lang="${mainLocale()}" data-mode="${dark ? 'dark' : 'light'}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${STYLE_HASH}'; form-action ${ANSWER}; base-uri 'none'">
<title>Forsion</title><style>${STYLE}</style></head><body><form method="get" action="${ANSWER}"><main>
<h1>${esc(mt(video ? 'main.sites.videoTitle' : 'main.sites.title', { name: q.name }))}</h1><p>${esc(mt(video ? 'main.sites.videoDetail' : 'main.sites.detail'))}</p>
<ul>${q.sites.map((s, i) => `<li><label><span><b>${esc(s.host)}</b>${s.reason ? `<small>${esc(s.reason)}</small>` : ''}</span>${one ? `<input type="hidden" name="s" value="${i}">` : `<input type="checkbox" name="s" value="${i}" checked>`}</label></li>`).join('')}</ul>
${q.videosFrom ? `<label class="follow"><input type="checkbox" name="follow" value="1"><span>${esc(mt('main.sites.follow', { site: q.videosFrom }))}</span></label>` : ''}${note(q) ? `<p class="note">${esc(note(q))}</p>` : ''}
</main><footer><button name="a" value="no">${esc(mt('main.sites.deny'))}</button><button class="main" name="a" value="yes">${esc(mt(one ? 'main.sites.allowOne' : 'main.sites.allow'))}</button></footer></form></body></html>`
}

/** undefined = not an answer at all. */
export function readAnswer(raw: string, q: SitesQuestion): SitesAnswer | undefined {
  let url: URL
  try { url = new URL(raw) } catch { return undefined }
  if (`${url.origin}/` !== ANSWER) return undefined
  if (url.searchParams.get('a') !== 'yes') return { allowed: [], follow: false }
  const picked = new Set(url.searchParams.getAll('s').map(Number))
  const allowed = q.sites.filter((_s, i) => picked.has(i)).map((s) => s.host)
  return { allowed, follow: !!q.videosFrom && allowed.length > 0 && url.searchParams.get('follow') === '1' }
}

export async function askSites(parent: BrowserWindow | null, q: SitesQuestion, o: { quiet: boolean; dark: boolean; signal: AbortSignal }): Promise<SitesAnswer> {
  if (o.signal.aborted) return null
  const { dark } = o, owner = parent && !parent.isDestroyed() ? parent : null
  const win = new BrowserWindow({
    width: 460, height: Math.min(640, 252 + q.sites.length * 58), useContentSize: true, show: false,
    ...(owner ? { parent: owner, modal: true } : {}), resizable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true,
    autoHideMenuBar: true, title: 'Forsion', backgroundColor: dark ? '#353538' : '#fdfdfc',
    webPreferences: { nodeIntegration: false, sandbox: true, contextIsolation: true, javascript: false, webSecurity: true, devTools: false, webviewTag: false, partition: 'plugin-sites-question' },
  })
  const wc = win.webContents
  let shownAt = Infinity
  return new Promise<SitesAnswer>((resolve) => {
    const end = (a: SitesAnswer): void => { resolve(a); o.signal.removeEventListener('abort', gone); if (!win.isDestroyed()) win.destroy() }
    const gone = (): void => end(null)
    o.signal.addEventListener('abort', gone, { once: true })
    win.once('closed', gone)
    wc.on('render-process-gone', gone)
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (event, url) => {
      event.preventDefault()
      const a = readAnswer(url, q)
      if (a !== undefined && Date.now() - shownAt >= SETTLE_MS) end(a)
    })
    wc.on('will-redirect', (event) => event.preventDefault())
    wc.on('before-input-event', (event, input) => { if (input.type === 'keyDown' && input.key === 'Escape') { event.preventDefault(); gone() } })
    wc.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(questionHtml(q, dark))}`).then(() => {
      if (win.isDestroyed()) return
      // On a parent it opens as a sheet, which never activates the app. `showInactive` leaves a sheet hidden.
      if (o.quiet && !owner) win.showInactive(); else win.show()
      shownAt = Date.now()
    }, gone)
  })
}
