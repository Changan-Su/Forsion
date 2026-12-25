/** The update dialog on a real WebView: whole on the screen, every button in reach.
 *  `PKG=com.forsion.tangu.nativepreview ANDROID_SERIAL=… npm run emu:dialogbounds` with a debuggable build installed.
 *  Run it on a WebView older than Chrome 128 (API 35 image revision 9 has 124). Those engines have no currentCSSZoom
 *  and report rects unzoomed, which src/legacyZoom.ts corrects. e2e:oldkernel imitates them in current Chromium.
 *  Replaces the app's sign-in with a fake one: for an emulator, not a phone in use. */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const h = require('./lib/emu-cdp.cjs')
const { MEASURE, faults } = require('./lib/dialog-bounds.cjs')

const PKG = process.env.PKG || 'com.forsion.tangu.nativepreview'
const OUT = process.env.OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'dialog-bounds-'))

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  h.adb('shell', 'am', 'start', '-n', `${PKG}/com.forsion.tangu.MainActivity`)
  const cdp = await h.connect(PKG, Number(process.env.CDP_PORT || 9343), 60000)
  try {
    const headers = [{ name: 'Content-Type', value: 'application/json' }, ...['Origin', 'Headers', 'Methods'].map((x) => ({ name: `Access-Control-Allow-${x}`, value: '*' }))]
    cdp.on('Fetch.requestPaused', (ev) => {
      const p = new URL(ev.request.url).pathname
      const json = (data) => cdp.send('Fetch.fulfillRequest', { requestId: ev.requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(JSON.stringify(data)).toString('base64') }).catch(() => {})
      if (ev.request.method === 'OPTIONS') return json({})
      if (p.endsWith('/auth/me')) return json({ username: 'emu', id: 'emu' })
      if (p.endsWith('/website/config')) return json({ platforms: { android: { version: '99.0.0', filename: 'Forsion-Tangu-99.0.0-android.apk' } } })
      if (p.endsWith('/website/releases')) return json({ releases: [] }) // no notes: the compact dialog, the one with margins
      return cdp.send('Fetch.failRequest', { requestId: ev.requestId, errorReason: 'ConnectionRefused' }).catch(() => {})
    })
    await cdp.send('Fetch.enable', { patterns: ['*forsion.net*', '*api.github.com*'].map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) })
    await h.waitPage(cdp, `!!window.Capacitor?.Plugins?.Preferences`, 60000)
    await cdp.eval(`(async () => {
      await Capacitor.Plugins.Preferences.set({ key: 'forsion_token', value: 'emu.fake.token' })
      localStorage.setItem('forsion_tangu_onboarding_done', '1'); localStorage.setItem('tangu_locale', 'zh')
    })()`)
    await cdp.send('Page.enable'); await cdp.send('Page.reload')
    if (!(await h.waitPage(cdp, `!!document.querySelector('.wn-modal.wn-compact')`, 60000))) {
      h.screenshot(OUT, 'no-dialog'); throw new Error(`the update dialog did not open (${OUT}/no-dialog.png)`)
    }
    await h.pause(1500) // its entrance
    const m = await cdp.eval(MEASURE)
    const chrome = (await cdp.eval('navigator.userAgent')).match(/Chrome\/(\d+)\S*/)
    console.log(chrome[0], JSON.stringify(m))
    console.log('screenshot', h.screenshot(OUT, 'update-dialog'))
    const bad = faults(m)
    for (const b of bad) console.log('FAIL ', b)
    if (!bad.length) console.log(`PASS  the update dialog is whole on the screen (${chrome[1] < 128 ? 'old engine' : 'current engine: the old one was not tested'})`)
    process.exitCode = bad.length ? 1 : 0
  } finally { cdp.close() }
}
main().catch((e) => { console.error(e); process.exit(1) })
