/**
 * 移动端「有新版本会不会提醒」仪器(2026-09-15)。
 *
 * 病理:更新那套 UI 全是共享渲染层(bootstrap 启动静默检查 → 自动弹「更新」标签页;设置-关于的按钮),
 * 全部门控在 `window.tangu?.checkForUpdates` / `onUpdaterStatus` 这类可选链上 —— 而 mobileShim 一直
 * 没实现它们,于是装着旧版的用户**永远不会收到任何提示**。typecheck 看不到(方法是可选的)、
 * check:parity 当时也扫不到(bootstrap.ts 不在门控台账里)、boot 冒烟更不会点更新。
 *
 * 断言:
 *   A. 网关报了更高版本 → checkForUpdates 出 available,并自动弹出 What's new 弹窗(.wn-modal;2.13.5 前是「更新」标签页 .changelog-view)
 *   B. 「下载更新」落到网关的安卓下载端点(大陆可达;不是 github.com)
 *   F. 小弹窗(没有更新说明)完整在屏幕内,有没有 currentCSSZoom 的内核都一样
 *   E. 更新来源(自动 / 官网 / GitHub):只有 GitHub 有新版时谁会提醒、没有 APK 的不算、长期设置存得下并马上重查
 *   C. 负对照:网关报的版本不比装机版本新 → not-available,且不弹页
 *
 * 跑法:npm run build && npm run e2e:update。机制照抄 settings-config.e2e.cjs。
 */
const os = require('os')
const fs = require('fs')
const path = require('path')
const { startPreview } = require('./lib/preview.cjs')
const { MEASURE, faults } = require('./lib/dialog-bounds.cjs')
const { chromium } = (() => {
  try { return require('playwright-core') } catch { /* 落到 desktop */ }
  return require(path.resolve(__dirname, '../../desktop/node_modules/playwright-core'))
})()

let URL = '' // main() 里由 startPreview 给:系统分配的空闲端口,E2E_PORT 可指定(见 lib/preview.cjs)
const NEWER = '99.0.0'
const OLDER = '0.0.1'
const INSTALLED = require('../../desktop/package.json').version
/** 自动弹出的 What's new 两栏弹窗(components/WhatsNewDialog.tsx,MobileRoot 挂了 WhatsNewHost)。 */
// role="dialog" 挂在外层遮罩(它同时包住面板和「更多操作」菜单),.wn-modal 是里面的面板。
const WHATS_NEW = '[role="dialog"][aria-modal="true"] .wn-modal'

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const roots = [path.join(os.homedir(), 'Library/Caches/ms-playwright'), path.join(os.homedir(), '.cache/ms-playwright')]
  for (const root of roots) {
    if (!fs.existsSync(root)) continue
    const dirs = fs.readdirSync(root).filter((d) => d.startsWith('chromium-')).sort()
    for (const d of dirs.reverse()) {
      for (const rel of [
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
        'chrome-linux/chrome',
        'chrome-linux64/chrome',
      ]) {
        const exe = path.join(root, d, rel)
        if (fs.existsSync(exe)) return exe
      }
    }
  }
  for (const exe of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium-browser']) {
    if (fs.existsSync(exe)) return exe
  }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE 环境变量')
}

/**
 * aria-modal 焦点陷阱:真 Chromium 里逐步按 Tab / Shift+Tab(次数多于可停点,两头都得绕一圈),每一步焦点都得在弹窗里;
 * 「更多操作」菜单开着也一样;Esc 先收菜单(焦点回 ⋯)、再关弹窗。关掉后回到触发按钮由单测 WhatsNewDialog.focusTrap 钉。
 */
async function checkFocusTrap(page, pass, fail) {
  const where = () => page.evaluate(() => {
    const a = document.activeElement
    return { inside: !!a?.closest('[role="dialog"][aria-modal="true"]'), what: a ? (a.getAttribute('aria-label') || a.textContent || a.tagName).trim().slice(0, 30) : 'none' }
  })
  const stops = await page.evaluate(() => [...document.querySelectorAll('[role="dialog"][aria-modal="true"] button, [role="dialog"][aria-modal="true"] a[href], [role="dialog"][aria-modal="true"] summary')]
    .filter(el => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length > 0).length)
  const walk = async (key, times) => {
    const trail = []
    for (let n = 0; n < times; n++) {
      await page.keyboard.press(key)
      const at = await where()
      trail.push(at.what)
      if (!at.inside) return { ok: false, trail }
    }
    return { ok: true, trail }
  }
  for (const key of ['Tab', 'Shift+Tab']) {
    const r = await walk(key, stops + 3)
    if (r.ok) pass(`焦点陷阱:${key} ×${stops + 3} 都在弹窗里`, r.trail.join(' → '))
    else fail(`焦点陷阱:${key} 跑出弹窗`, r.trail.join(' → '))
  }
  const output = path.join(__dirname, '..', 'outputs/update-version'); fs.mkdirSync(output, { recursive: true })
  await page.screenshot({ path: path.join(output, 'focus-trap.png') })
  const more = page.locator('.wn-more')
  if (!await more.count()) { fail('焦点陷阱:没有「更多操作」按钮'); return }
  await more.click()
  await page.locator('.wn-menu button').waitFor()
  for (const key of ['Tab', 'Shift+Tab']) {
    const r = await walk(key, 3)
    if (r.ok && r.trail.every(t => t.startsWith('Skip'))) pass(`焦点陷阱:菜单开着 ${key} 每步都停在「跳过」上`, r.trail.join(' → '))
    else fail(`焦点陷阱:菜单开着 ${key} 离开了菜单`, r.trail.join(' → '))
  }
  await page.screenshot({ path: path.join(output, 'focus-trap-menu.png') })
  await page.keyboard.press('Escape')
  const back = await page.evaluate(() => ({ menu: !!document.querySelector('.wn-menu:not([data-lcl-exit])'), onMore: document.activeElement?.classList.contains('wn-more') }))
  if (!back.menu && back.onMore) pass('Esc 先收菜单,焦点回 ⋯')
  else fail('Esc 先收菜单,焦点回 ⋯', JSON.stringify(back))
  await page.keyboard.press('Escape')
  if (!await page.locator(WHATS_NEW).count()) pass('再按 Esc 关弹窗')
  else fail('再按 Esc 关弹窗')
}

async function main() {
  const { revisionFixture } = await import('./lib/update-fixture.mjs')
  const revision = revisionFixture(INSTALLED)
  const root = path.resolve(__dirname, '..')
  if (!fs.existsSync(path.join(root, 'dist/index.html'))) {
    console.error('✗ 没有 dist/,先跑 npm run build')
    process.exit(1)
  }
  const preview = await startPreview(root)
  URL = preview.url
  const killPreview = preview.kill

  let browser = null
  const fails = []
  const pass = (name, extra) => console.log(`PASS  ${name}${extra ? `  | ${extra}` : ''}`)
  const fail = (name, extra) => { fails.push(name); console.log(`FAIL  ${name}${extra ? `  | ${extra}` : ''}`) }
  try {
    await preview.ready()

    browser = await chromium.launch({ executablePath: findChromium(), headless: true, args: ['--no-sandbox'] })

    /** 开一页:网关报 `version`,GitHub 一律断网(只验网关这条路,顺便证明 GitHub 不可达也不影响)。 */
    const open = async (version, { beta = false, source, github = null, notes = true, oldEngine = false } = {}) => {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
      await ctx.addInitScript(() => { try { localStorage.setItem('forsion_tangu_onboarding_done', '1') } catch { /* ignore */ } })
      await ctx.addInitScript(() => { try { localStorage.setItem('forsion_token', 'e2e-update') } catch { /* ignore */ } })
      await ctx.addInitScript(updater => { if (!localStorage.getItem('forsion_mobile_config')) localStorage.setItem('forsion_mobile_config', JSON.stringify({ modelId: 'keep-me', updater })) }, { beta, source })
      if (oldEngine) await ctx.addInitScript(() => { delete Element.prototype.currentCSSZoom })
      // 自动弹页每个版本只弹一次(localStorage 记号),每个 ctx 都是新 profile,不会互相干扰。
      const ctxPage = await ctx.newPage()
      await ctxPage.route('**/auth/me', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"username":"e2e"}' }))
      await ctxPage.route('**/api/**', (r) => r.abort())
      await ctxPage.route('**/api.github.com/**', (r) => r.abort())
      if (github) await ctxPage.route('**/api.github.com/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(github) }))
      // ⚠️ 必须**后**注册:playwright 后注册的路由先匹配,写在 abort 前面会被整片 abort 吃掉。
      await ctxPage.route('**/website/config', (r) => r.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ platforms: { android: { version, filename: `Forsion-Tangu-${version}-android.apk` } } }),
      }))
      await ctxPage.route('**/website/releases', r => r.fulfill({ json: { releases: !notes ? [] : [
        { version, date: '2026-12-09', markdown: { zh: '## 笔记更新\n\n笔记改名时，指向它的双链会同步更新。', en: '## Notes\n\nLinks follow renamed notes.' } },
      ] } }))
      // 「下载更新」在 web 分支走 window.open —— 截下来看落点。
      await ctxPage.addInitScript(() => {
        window.__opened = []
        window.open = (u) => { window.__opened.push(String(u)); return null }
      })
      await ctxPage.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30_000 })
      await ctxPage.waitForTimeout(5000) // 启动检查是异步的(fetch + 自动弹页)
      return { ctx, page: ctxPage }
    }

    // ── A/B:网关报了更高版本 ──
    {
      const { ctx, page } = await open(NEWER)
      // 先数弹窗、再手动查:手动 checkForUpdates 也会广播给 onUpdaterStatus,顺序反过来的话
      // 「启动那次没弹、是手动这次弹的」也会绿。CI 的 runner 冷启动慢,open() 那 5 秒之外再给启动检查最多 10 秒。
      await page.locator(WHATS_NEW).first().waitFor({ state: 'attached', timeout: 10_000 }).catch(() => {})
      const opened = await page.locator(WHATS_NEW).count()
      if (opened > 0) pass('启动自动弹出 What\'s new 弹窗')
      else fail('启动自动弹出 What\'s new 弹窗', `没找到 ${WHATS_NEW}`)

      const st = await page.evaluate(() => window.tangu.checkForUpdates())
      if (st && st.phase === 'available' && st.version === NEWER) pass('网关报新版本 → available', `${st.version}`)
      else fail('网关报新版本 → available', JSON.stringify(st))

      await page.evaluate(() => window.tangu.downloadUpdate())
      const urls = await page.evaluate(() => window.__opened || [])
      if (urls.some((u) => /\/website\/download\/android$/.test(u))) pass('「下载更新」落到网关安卓下载端点', urls.join(' '))
      else fail('「下载更新」落到网关安卓下载端点', urls.join(' ') || '(没开任何链接)')
      await checkFocusTrap(page, pass, fail)
      await ctx.close()
    }

    // ── F:没有更新说明时是小弹窗,四边都要留在屏幕内。oldEngine = 没有 currentCSSZoom 的内核(Chrome 128 之前的系统 WebView);
    // 真的旧 WebView 由 `npm run emu:dialogbounds` 量。
    for (const oldEngine of [false, true]) {
      const { ctx, page } = await open(NEWER, { notes: false, oldEngine })
      await page.locator('.wn-modal.wn-compact').waitFor({ timeout: 15_000 })
      for (const [width, height] of [[390, 844], [360, 640]]) {
        await page.setViewportSize({ width, height })
        await page.waitForTimeout(400)
        const m = await page.evaluate(MEASURE)
        const bad = faults(m)
        if (m.native === oldEngine) bad.push('currentCSSZoom is not in the state this case is about')
        const name = `小弹窗完整在屏幕内 ${width}×${height}${oldEngine ? '(旧内核)' : ''}`
        if (bad.length) fail(name, bad.join('; '))
        else pass(name)
        const output = path.join(root, 'outputs/update-version'); fs.mkdirSync(output, { recursive: true })
        await page.screenshot({ path: path.join(output, `compact-${width}${oldEngine ? '-old-engine' : ''}.png`) })
      }
      await ctx.close()
    }

    // A second source is only offered for the identical tag. Opening history
    // must not retarget the installer, and browser handoff must not install.
    for (const same of [true, false]) {
      const gh = 'https://example.test/Forsion-99.0.0-android.apk'
      const { ctx, page } = await open(NEWER, { github: {
        tag_name: same ? 'v' + NEWER : 'v98.0.0',
        assets: [{ name: 'Forsion-99.0.0-android.apk', browser_download_url: gh }],
      } })
      const modal = page.locator(WHATS_NEW)
      await modal.waitFor()
      const swap = modal.locator('.upd-src-switch')
      if (!same) {
        if (await swap.count()) fail('Different tag must not offer a switch')
        else pass('Different tag stays single-source')
        await ctx.close()
        continue
      }
      await swap.waitFor()
      const output = path.join(root, 'outputs/update-version')
      fs.mkdirSync(output, { recursive: true })
      const capture = name => page.screenshot({ path: path.join(output, name + '.png') })
      await page.evaluate(() => { document.body.style.zoom = '1.1'; document.documentElement.style.setProperty('--uiz', '1.1') })
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
        // Wait for the resized viewport to paint before measuring the zoomed dialog.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        const fits = await modal.evaluate(el => {
          const box = el.getBoundingClientRect()
          return Math.abs(box.x) < 2 && Math.abs(box.width - innerWidth) < 2 &&
            [...el.querySelectorAll('.wn-head,.wn-foot,.wn-actions,.wn-actions button')].every(b =>
              b.scrollWidth <= b.clientWidth + 1 && b.getBoundingClientRect().bottom <= innerHeight + 1)
        })
        if (!fits) fail('Full-screen phone layout ' + width)
        else pass('Full-screen phone layout ' + width)
        await capture('mobile-' + width)
      }
      await modal.locator('.wn-history').click()
      await modal.locator('.wn-vers.expanded .wn-ver').nth(1).click()
      await swap.click()
      await capture('mobile-sources')
      await modal.locator('.wn-option').last().click()
      await modal.locator('.wn-actions .primary').click()
      if ((await page.evaluate(() => window.__opened)).at(-1) === gh) pass('Same-version GitHub APK via the dialog')
      else fail('Dialog used the wrong package')
      await capture('mobile-browser')
      await modal.locator('.wn-actions .primary').click()
      await swap.click()
      await modal.locator('.wn-option').first().click()
      await modal.locator('.wn-actions .primary').click()
      if (/website\/download\/android$/.test((await page.evaluate(() => window.__opened)).at(-1))) pass('Auto restores regional default')
      else fail('Auto did not restore regional default')
      await ctx.close()
    }

    // Same-core revision / stable channel isolation / opted-in previews, through the actual mobile shim and UI.
    for (const scenario of [
      { name: '同版本修订', website: revision.version, beta: revision.beta, phase: 'available', expected: revision.version },
      { name: '稳定通道隔离预发布', website: '99.0.0-beta.1', phase: 'not-available' },
      { name: '测试通道仅选有 APK 的最高预发布', website: INSTALLED, beta: true, phase: 'available', expected: '99.0.0-beta.10+build.2', github: [
        { tag_name: 'v100.0.0-beta.1', assets: [] },
        ...['99.0.0-beta.2', '99.0.0-beta.10+build.2'].map(version => ({ tag_name: `v${version}`, prerelease: true, assets: [{ name: `Forsion-Tangu-${version}-android.apk`, browser_download_url: `https://example.test/${version}.apk` }] })),
      ] },
    ]) {
      const { ctx, page } = await open(scenario.website, scenario)
      const status = await page.evaluate(() => window.tangu.checkForUpdates())
      if (status.phase === scenario.phase && (!scenario.expected || status.version === scenario.expected)) pass(scenario.name, JSON.stringify(status))
      else fail(scenario.name, JSON.stringify(status))
      if (scenario.github) {
        await page.evaluate(() => window.tangu.downloadUpdate())
        const urls = await page.evaluate(() => window.__opened || [])
        if (urls.includes(`https://example.test/${scenario.expected}.apk`)) pass('预发布下载钉到同版 APK')
        else fail('预发布下载钉到同版 APK', JSON.stringify(urls))
      }
      if (scenario.name === '同版本修订') {
        const output = path.join(root, 'outputs/update-version')
        fs.mkdirSync(output, { recursive: true })
        await page.screenshot({ path: path.join(output, 'revision.png') })
      }
      await ctx.close()
    }

    // ── E:更新来源。官网还是装机版,GitHub 先有了新版 ──
    {
      const gh = 'https://example.test/github.apk'
      const withApk = { tag_name: 'v' + NEWER, assets: [{ name: `Forsion-${NEWER}-android.apk`, browser_download_url: gh }] }
      const noApk = { tag_name: 'v' + NEWER, assets: [] }
      const output = path.join(root, 'outputs/update-version'); fs.mkdirSync(output, { recursive: true })
      await Promise.all([
        { name: '自动 · 只有 GitHub 有', github: withApk, popup: true, want: { phase: 'available', version: NEWER, source: 'github', canSwitch: false, sourceVersions: { website: INSTALLED, github: NEWER } } },
        { name: '官网 · 只有 GitHub 有', source: 'website', github: withApk, popup: false, want: { phase: 'not-available' } },
        { name: 'GitHub · 只有 GitHub 有', source: 'github', github: withApk, popup: true, want: { phase: 'available', version: NEWER, source: 'github' } },
        { name: '自动 · GitHub 那版没有 APK', github: noApk, popup: false, want: { phase: 'not-available', sourceVersions: { website: INSTALLED, github: null } } },
        { name: 'GitHub · 两边都有', website: NEWER, source: 'github', github: withApk, popup: true, want: { phase: 'available', source: 'github', canSwitch: true } },
        { name: 'GitHub · GitHub 连不上改看官网', website: NEWER, source: 'github', popup: true, want: { phase: 'available', source: 'website' } },
      ].map(async (c) => {
        const { ctx, page } = await open(c.website || INSTALLED, c)
        if (c.popup) await page.locator(WHATS_NEW).first().waitFor({ state: 'attached', timeout: 15_000 }).catch(() => {}) // 六页一起开,启动检查会慢一些
        const popped = await page.locator(WHATS_NEW).count() > 0
        const st = await page.evaluate(() => window.tangu.checkForUpdates())
        const bad = Object.entries(c.want).filter(([k, v]) => JSON.stringify(st[k]) !== JSON.stringify(v)).map(([k]) => k)
        if (!bad.length && popped === c.popup) pass(`更新来源:${c.name}`, JSON.stringify(st))
        else fail(`更新来源:${c.name}`, `弹窗 ${popped} 不符的格 ${bad.join(',')} ${JSON.stringify(st)}`)
        if (c.name.startsWith('自动 · 只有')) {
          await page.locator('.wn-source small').first().waitFor({ timeout: 5000 }).catch(() => {}) // 手动查那次先回「检查中」
          const foot = await page.locator('.wn-source').first().innerText()
          if (/官网还没上传这一版|Not on the website yet/.test(foot)) pass('底栏写明官网还没有这一版', foot.replace(/\n/g, ' '))
          else fail('底栏写明官网还没有这一版', foot)
          await page.setViewportSize({ width: 320, height: 568 }); await page.waitForTimeout(300)
          const wide = await page.locator('.wn-foot').evaluate(el => el.scrollWidth > el.clientWidth + 1)
          if (wide) fail('320 宽底栏放得下'); else pass('320 宽底栏放得下')
          await page.screenshot({ path: path.join(output, 'github-only-320.png') })
          // 换成官网:存下来、别的偏好不动、马上重查成「没有新版」
          const saved = await page.evaluate(async () => {
            const r = await window.tangu.setUpdateSource('website')
            return { r, source: await window.tangu.getUpdateSource(), prefs: JSON.parse(localStorage.getItem('forsion_mobile_config')) }
          })
          const next = await page.waitForFunction(() => new Promise(done => { const off = window.tangu.onUpdaterStatus(s => done(s.phase === 'not-available')); setTimeout(off, 0) }), null, { timeout: 8000 }).then(() => true, () => false)
          if (saved.r.ok && saved.source === 'website' && saved.prefs.updater.beta === false && saved.prefs.modelId === 'keep-me' && next) pass('换来源:存下、不冲掉别的偏好、马上重查')
          else fail('换来源:存下、不冲掉别的偏好、马上重查', JSON.stringify({ saved, next }))
        }
        await ctx.close()
      }))
    }

    // ── D:两个版本源都不可达 —— 必须报错,不许显示成「已是最新版本」 ──
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
      await ctx.addInitScript(() => { try { localStorage.setItem('forsion_tangu_onboarding_done', '1'); localStorage.setItem('forsion_token', 'e2e-update') } catch { /* ignore */ } })
      const page = await ctx.newPage()
      await page.route('**/auth/me', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"username":"e2e"}' }))
      await page.route('**/api/**', (r) => r.abort())
      await page.route('**/api.github.com/**', (r) => r.abort())
      await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30_000 })
      await page.waitForTimeout(3000)
      const st = await page.evaluate(() => window.tangu.checkForUpdates())
      if (st && st.phase === 'error') pass('两个源都连不上 → error(不伪装成「已是最新版」)')
      else fail('两个源都连不上 → error', JSON.stringify(st))
      await ctx.close()
    }

    // ── C:负对照 —— 网关那份不比装机版新,就不该有任何动静 ──
    {
      const { ctx, page } = await open(OLDER)
      const st = await page.evaluate(() => window.tangu.checkForUpdates())
      if (st && st.phase === 'not-available') pass('负对照:旧版本 → not-available')
      else fail('负对照:旧版本 → not-available', JSON.stringify(st))
      const opened = await page.locator(WHATS_NEW).count()
      if (opened === 0) pass('负对照:不弹 What\'s new 弹窗')
      else fail('负对照:不弹 What\'s new 弹窗', '弹了')
      await ctx.close()
    }
  } catch (e) {
    fail('台架异常', String((e && e.message) || e))
  } finally {
    if (browser) await browser.close().catch(() => {})
    killPreview()
  }
  if (fails.length) {
    console.log(`\n${fails.length} 条失败`)
    process.exit(1)
  }
  console.log('\n全部通过')
}

main()
