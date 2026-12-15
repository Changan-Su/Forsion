#!/usr/bin/env node
// What's new 弹窗的真机检查:隔离 home 起已构建的桌面端(先 npm run build),走两条入口并截图。
//   ① 设置(独立浮窗)→ 关于 →「What's new」→ 弹在主窗,官网文章加载出来;点一个历史版本切换正文。
//   ② 主进程广播「有新版本」→ 自动弹出;点「跳过这个版本」后同一版本再广播不再弹。
//   ③ 下载来源(10-19):底栏小字随状态变(从哪儿下 / 自动换源 / mac 点过下载安装包);设置 → 关于「下载来源」写进 config.json。
//      dev 构建跑不了真的检查 / 下载(unsupported),主进程那半由 electron/updater.test.ts 管,这里只验渲染层接线。
// 跑:node ../../.claude/hooks/devlock.cjs run --vehicle=e2e --what="whats-new" --eta=3 -- node scripts/whats-new.check.cjs
// 截图写到 OUT(缺省 /tmp/whats-new-check)。默认模式需要能上 forsion.net。
// WHATS_NEW_COMBINED=1:仅用本地 IPC release fixture,验合并版本/官网旧缓存/离线/skip真实版本;不请求官网。
// WHATS_NEW_FOCUS=1:aria-modal 焦点陷阱(离线 fixture):焦点先放在侧栏按钮上 → 广播新版本自动弹出 → 逐步按 Tab / Shift+Tab、
//   开「更多操作」菜单再按,每一步焦点都得在弹窗里;Esc 先收菜单再关弹窗,关后焦点回到侧栏那颗按钮。
// WHATS_NEW_SWITCH=1:检查默认宽度的关于页和更新弹窗都能实际点击下载换源。
// WHATS_NEW_DESKTOP=/path/to/desktop 可对另一个已构建工作树验收。
const fs = require('fs'); const os = require('os'); const path = require('path')
const DESK = path.resolve(process.env.WHATS_NEW_DESKTOP || path.join(__dirname, '..'))
const electron = require('./lib/launch-electron.cjs')
const OUT = process.env.OUT || path.join(os.tmpdir(), 'whats-new-check'); fs.mkdirSync(OUT, { recursive: true })
const fails = []
const ok = (cond, msg) => { console.log(`${cond ? '✓' : '✗'} ${msg}`); if (!cond) fails.push(msg) }

async function checkSwitch(app, win) {
  const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
  await win.evaluate(() => localStorage.setItem('tangu_locale', 'en'))
  await win.reload()
  await win.waitForSelector('#root')
  if (!await skipOnboarding(win, 20000)) throw new Error('Main window did not leave onboarding')
  await app.evaluate(({ ipcMain }) => {
    globalThis.updateSwitchCalls = []
    ipcMain.removeHandler('updater:switchSource')
    ipcMain.handle('updater:switchSource', event => { globalThis.updateSwitchCalls.push(event.sender.id); return true })
  })
  const [about] = await Promise.all([
    app.waitForEvent('window', { timeout: 15000 }),
    win.evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'about' } })),
  ])
  await about.getByTestId('about-whats-new').waitFor()
  await app.evaluate(({ BrowserWindow }) => {
    const settings = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('window=floating'))
    if (!settings) throw new Error('Settings BrowserWindow is missing')
    const mainWindow = BrowserWindow.getAllWindows().find(w => w !== settings)
    if (!mainWindow) throw new Error('Main BrowserWindow is missing')
    mainWindow.setContentSize(1024, 688)
    settings.setContentSize(1024, 688)
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('updater:status', {
      phase: 'downloading', version: '99.0.0', source: 'website', transferred: 28 * 1048576,
      total: 461841453, percent: 6, canSwitch: true,
    })
  })
  const clickSwitch = async (scope, container) => {
    const button = scope.getByRole('button', { name: 'Use GitHub instead', exact: true })
    await button.scrollIntoViewIfNeeded({ timeout: 8000 })
    const fullTarget = await button.evaluate((element, selector) => {
      const row = element.closest(selector).getBoundingClientRect()
      const { left, right, top, bottom } = element.getBoundingClientRect()
      const y = (top + bottom) / 2
      const hit = x => element.contains(document.elementFromPoint(x, y))
      return left >= row.left && right <= row.right && hit(left + 1) && hit(right - 1)
    }, container)
    if (!fullTarget) throw new Error('Part of the switch action is clipped in ' + container)
    await button.click({ timeout: 8000 })
  }
  await clickSwitch(about, '.field')
  await about.screenshot({ path: path.join(OUT, 'switch-about.png') })
  await about.getByTestId('about-whats-new').click()
  await clickSwitch(win.locator('.wn-modal'), '.wn-foot')
  ok(await app.evaluate(() => globalThis.updateSwitchCalls.length === 1), '下载中先确认，不直接取消')
  await win.screenshot({ path: path.join(OUT, 'switch-confirm.png') })
  await win.locator('.wn-restart').click()
  await win.screenshot({ path: path.join(OUT, 'switch-dialog.png') })
  const calls = await app.evaluate(() => globalThis.updateSwitchCalls)
  ok(calls.length === 2 && calls[0] !== calls[1], '关于和更新弹窗的真实按钮分别调用换源 IPC')
}

/** Local service fixture only: the real dialog, grouping and update actions stay mounted. */
async function checkCombined(app, win) {
  const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
  const fixture = [
    { version: '2.13.5', date: '2026-10-20', scope: { zh: '桌面', en: 'Desktop' }, markdown: { zh: '# 缓存旧版文章\n\nStale release fixture.', en: '# Cached previous release\n\nStale release fixture.' } },
    { version: '2.13.6', date: '2026-10-21', scope: { zh: '桌面', en: 'Desktop' }, markdown: { zh: '# 已合并的新版文章\n\nPrevious release fixture.\n\nCurrent release fixture.', en: '# Edited combined release\n\nPrevious release fixture.\n\nCurrent release fixture.' } },
  ]
  const inject = (rows) => app.evaluate(({ ipcMain }, data) => {
    ipcMain.removeHandler('updater:websiteReleases')
    ipcMain.handle('updater:websiteReleases', () => data)
  }, rows)
  await inject(fixture)
  const version = await app.evaluate(({ app }) => app.getVersion())
  ok(version === '2.13.6', `应用运行时仍是独立版本 ${version}`)
  for (const locale of ['zh', 'en']) {
    await win.evaluate(l => localStorage.setItem('tangu_locale', l), locale)
    await win.reload(); await win.waitForSelector('#root')
    if (!await skipOnboarding(win, 15000)) {
      const skip = win.getByRole('button', { name: /^(跳过引导|Skip onboarding)$/ })
      if (await skip.count()) await skip.first().click()
      await skipOnboarding(win, 1000)
    }
    await win.waitForTimeout(1200)
    for (const label of ['稍后', 'Later', 'Not now']) {
      const button = win.getByRole('button', { name: label, exact: true })
      if (await button.count()) await button.first().click()
    }
    await win.evaluate(() => window.tangu.openWhatsNew())
    await win.waitForSelector('.wn-modal')
    await win.waitForSelector('.wn-article .amadeus-published')
    const state = await win.evaluate(() => ({ versions: [...document.querySelectorAll('.wn-ver-name')].map(x => x.firstChild?.textContent), title: document.querySelector('.wn-title')?.textContent, body: document.querySelector('.wn-article')?.textContent }))
    const combined = state.versions.filter(v => /^2\.13\.5\s*&\s*2\.13\.6$/.test(v || ''))
    ok(combined.length === 1 && !state.versions.includes('2.13.5') && !state.versions.includes('2.13.6'), `${locale}: 左栏只列一个合并版本`)
    ok(/2\.13\.5\s*&\s*2\.13\.6/.test(state.title || ''), `${locale}: 正文标题合并显示`)
    ok(state.body.includes('Previous release fixture.') && state.body.includes('Current release fixture.') && !state.body.includes('Stale release fixture.'), `${locale}: 显示已编辑合并正文且不重复拼接缓存旧文`)
    await win.screenshot({ path: path.join(OUT, `combined-${locale}.png`) })
    await win.keyboard.press('Escape')
    if (locale === 'zh') {
      await inject(null); await win.evaluate(() => window.tangu.openWhatsNew())
      await win.waitForSelector('.wn-note')
      ok((await win.locator('.wn-article').innerText()).includes('画布'), '中文离线正文包含实际合并的画布说明')
      await win.screenshot({ path: path.join(OUT, 'combined-offline-zh.png') })
      await win.keyboard.press('Escape'); await inject(fixture)
    }
  }
  await inject(fixture.slice(0, 1))
  await win.evaluate(() => window.tangu.openWhatsNew())
  await win.waitForSelector('.wn-modal'); await win.waitForTimeout(700)
  const cached = await win.evaluate(() => ({ versions: [...document.querySelectorAll('.wn-ver-name')].map(x => x.firstChild?.textContent), body: document.querySelector('.wn-article')?.textContent, items: document.querySelectorAll('.wn-article li').length }))
  ok(cached.versions.filter(v => /^2\.13\.5\s*&\s*2\.13\.6$/.test(v || '')).length === 1 && !cached.versions.includes('2.13.5') && !cached.body.includes('Stale release fixture.') && cached.items > 0, '官网缓存仅5时显示本地完整6，隐藏旧5且不拼接重复文章')
  await win.screenshot({ path: path.join(OUT, 'combined-cached-website.png') })
  await win.keyboard.press('Escape')
  await inject(null)
  await win.evaluate(() => window.tangu.openWhatsNew())
  await win.waitForSelector('.wn-modal'); await win.waitForSelector('.wn-note')
  const offline = await win.evaluate(() => ({ versions: [...document.querySelectorAll('.wn-ver-name')].map(x => x.firstChild?.textContent), body: document.querySelector('.wn-article')?.textContent, items: document.querySelectorAll('.wn-article li').length }))
  ok(offline.versions.filter(v => /^2\.13\.5\s*&\s*2\.13\.6$/.test(v || '')).length === 1 && offline.items > 0, '断网时打包CHANGELOG仍按合并版本显示条目')
  await win.screenshot({ path: path.join(OUT, 'combined-offline.png') })
  await win.keyboard.press('Escape')
  await inject(fixture)
  const announce = () => app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('updater:status', { phase: 'available', version: '2.13.6', releaseNotes: '- Current update fixture' })
  })
  await announce(); await win.waitForSelector('.wn-modal')
  const auto = await win.evaluate(() => ({ version: document.querySelector('.wn-ver.on .wn-ver-name')?.firstChild?.textContent, head: document.querySelector('.wn-title')?.textContent }))
  ok(/^2\.13\.5\s*&\s*2\.13\.6$/.test(auto.version || '') && /2\.13\.6/.test(auto.head || ''), '更新通知选中合并说明，更新器标题保留真实版本')
  await win.screenshot({ path: path.join(OUT, 'combined-auto-update.png') })
  await win.locator('.wn-more').click()
  await win.getByRole('button', { name: /Skip this version/ }).click()
  ok(await win.evaluate(() => localStorage.getItem('forsion_update_skipped_version')) === '2.13.6', '跳过保存真实2.13.6而非合并显示字符串')
  await announce(); await win.waitForTimeout(500)
  ok(await win.locator('.wn-modal').count() === 0, '再次广播真实2.13.6不重弹')
  fs.writeFileSync(path.join(OUT, 'combined-results.json'), JSON.stringify({ ok: !fails.length, version, failures: fails, fixture: 'Local IPC release response; no production request', output: OUT }, null, 2))
  console.log(fails.length ? `\n✗ ${fails.length} 项失败` : `\n✓ 合并版本真机验收通过;截图在 ${OUT}`)
}

async function checkFocus(app, win) {
  const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('updater:websiteReleases')
    ipcMain.handle('updater:websiteReleases', () => [{ version: '99.0.0', date: '2026-12-12', scope: { zh: '桌面', en: 'Desktop' }, markdown: { zh: '# 焦点检查\n\n[链接](https://forsion.net/)\n\n' + '正文段落。'.repeat(40).concat('\n\n').repeat(30), en: '# Focus check\n\n[Link](https://forsion.net/)\n\n' + 'Body paragraph. '.repeat(40).concat('\n\n').repeat(30) } }])
  })
  await win.evaluate(() => localStorage.setItem('tangu_locale', 'en'))
  await win.reload(); await win.waitForSelector('#root')
  await skipOnboarding(win, 15000)
  await win.waitForSelector('.dv-groupview', { timeout: 60_000 }); await win.waitForTimeout(1200)
  // 打开前焦点停在侧栏一颗按钮上(原来 Tab 逃出去落到的就是侧栏),关掉后应回到它。
  const opener = await win.evaluate(() => {
    const b = [...document.querySelectorAll('.rb-btn, nav button, aside button')].find(el => el.getClientRects().length && !el.closest('[role="dialog"]'))
    if (!b) return null
    b.setAttribute('data-focus-opener', ''); b.focus()
    return b.getAttribute('aria-label') || b.textContent.trim()
  })
  ok(!!opener, `打开前焦点在侧栏按钮「${opener}」上`)
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('updater:status', { phase: 'available', version: '99.0.0', source: 'website', releaseNotes: '- Focus fixture' })
  })
  await win.waitForSelector('[role="dialog"][aria-modal="true"] .wn-modal', { timeout: 10_000 }); await win.waitForTimeout(800)
  const where = () => win.evaluate(() => {
    const a = document.activeElement
    return { inside: !!a?.closest('[role="dialog"][aria-modal="true"]'), what: a ? (a.getAttribute('aria-label') || a.textContent || a.tagName).trim().slice(0, 24) : 'none' }
  })
  ok((await where()).inside, '弹出后焦点进到弹窗里')
  const stops = await win.evaluate(() => [...document.querySelectorAll('[role="dialog"][aria-modal="true"] :is(button, a[href], summary, input, [tabindex])')]
    .filter(el => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length > 0).length)
  const walk = async (key, times) => {
    const trail = []
    for (let n = 0; n < times; n++) {
      await win.keyboard.press(key)
      const at = await where(); trail.push(at.what)
      if (!at.inside) return { ok: false, trail }
    }
    return { ok: true, trail }
  }
  for (const key of ['Tab', 'Shift+Tab']) {
    const r = await walk(key, stops + 3)
    ok(r.ok, `${key} ×${stops + 3}(可停点 ${stops})都在弹窗里${r.ok ? '' : ':' + r.trail.join(' → ')}`)
    if (key === 'Tab') await win.screenshot({ path: path.join(OUT, 'focus-trap.png') })
  }
  await win.locator('.wn-more').click(); await win.locator('.wn-menu button').waitFor()
  for (const key of ['Tab', 'Shift+Tab']) {
    const r = await walk(key, 3)
    ok(r.ok && r.trail.every(t => t.startsWith('Skip')), `菜单开着 ${key} 每步都停在「跳过」上:${r.trail.join(' → ')}`)
  }
  await win.waitForTimeout(400) // 菜单入场动画放完再截
  await win.screenshot({ path: path.join(OUT, 'focus-trap-menu.png') })
  await win.keyboard.press('Escape'); await win.waitForTimeout(300)
  ok(await win.evaluate(() => !document.querySelector('.wn-menu:not([data-lcl-exit])') && document.activeElement?.classList.contains('wn-more')), 'Esc 先收菜单,焦点回 ⋯,弹窗还在')
  // 点一下正文文字再按 PageDown:正文要能滚(可聚焦的祖先若在滚动区之外,会接住这次点击、键盘翻页就失效)
  await win.locator('.wn-article p').first().click()
  await win.keyboard.press('PageDown'); await win.waitForTimeout(500)
  const scrolled = await win.evaluate(() => ({ top: document.querySelector('.wn-scroll')?.scrollTop ?? 0, active: document.activeElement?.className || document.activeElement?.tagName }))
  ok(scrolled.top > 0, `点正文后 PageDown 能滚正文(scrollTop=${scrolled.top},焦点在 ${scrolled.active})`)
  const after = await walk('Tab', 2)
  ok(after.ok, `从正文按 Tab 仍在弹窗里:${after.trail.join(' → ')}`)
  await win.keyboard.press('Escape'); await win.waitForTimeout(400)
  ok(await win.locator('.wn-modal').count() === 0, '再按 Esc 关弹窗')
  ok(await win.evaluate(() => document.activeElement?.hasAttribute('data-focus-opener')), '关后焦点回到打开前的侧栏按钮')
  console.log(fails.length ? `\n✗ ${fails.length} 项失败` : `\n✓ 焦点陷阱真机验收通过;截图在 ${OUT}`)
}

async function main() {
  const switchCheck = process.env.WHATS_NEW_SWITCH === '1'
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-whatsnew-'))
  const app = await electron.launch({
    args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', DESK], cwd: DESK,
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: 'http://127.0.0.1:1', TANGU_HARNESS_QUIET: '1' },
  })
  const fixtureProcess = app.process()
  try {
    const win = await app.firstWindow()
    if (!switchCheck) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1512, 950))
    await win.waitForSelector('#root', { timeout: 60_000 }); await win.waitForTimeout(2500)
    if (switchCheck) { await checkSwitch(app, win); process.exitCode = fails.length ? 1 : 0; return }
    if (process.env.WHATS_NEW_FOCUS === '1') { await checkFocus(app, win); process.exitCode = fails.length ? 1 : 0; return }
    if (process.env.WHATS_NEW_COMBINED === '1') { await checkCombined(app, win); process.exitCode = fails.length ? 1 : 0; return }
    const skipOb = win.locator('text=跳过引导').first(); if (await skipOb.count().catch(() => 0)) await skipOb.click().catch(() => {})
    await win.waitForSelector('.dv-groupview', { timeout: 60_000 }); await win.waitForTimeout(1200)

    // ① 设置浮窗 → 关于 → What's new
    const before = new Set(app.windows())
    await win.click('.rb-btn[aria-label="设置"]'); await win.waitForTimeout(2500)
    const sw = app.windows().find((w) => !before.has(w))
    ok(!!sw, '设置开成独立浮窗')
    if (sw) {
      await sw.evaluate(() => { const el = [...document.querySelectorAll('button, a, li, div')].reverse().find((e) => e.textContent.trim() === '关于' && e.children.length < 3); el?.click() })
      await sw.waitForSelector('[data-testid="about-whats-new"]', { timeout: 10_000 })
      await sw.click('[data-testid="about-whats-new"]')
    }
    await win.waitForSelector('.wn-modal', { timeout: 10_000 })
    ok(sw ? (await sw.$('.wn-modal')) === null : true, '弹窗没有开在设置浮窗里')
    const loaded = await win.waitForSelector('.wn-article .amadeus-published', { timeout: 20_000 }).then(() => true).catch(() => false)
    ok(loaded, '官网文章加载出来(.amadeus-published)')
    const info = await win.evaluate(() => ({
      vers: [...document.querySelectorAll('.wn-ver .wn-ver-name')].map((e) => e.textContent),
      groups: [...document.querySelectorAll('.wn-group')].map((e) => e.textContent),
      title: document.querySelector('.wn-title')?.textContent,
      imgs: document.querySelectorAll('.wn-article img').length,
      offline: !!document.querySelector('.wn-note'),
    }))
    console.log('  ', JSON.stringify({ ...info, vers: `${info.vers.length} 个:${info.vers.slice(0, 4).join(' / ')} …` }))
    ok(info.vers.length > 10, '左栏列出历史版本')
    ok(!info.offline, '没有走离线回退')
    await win.waitForTimeout(2500) // 等 GIF 首帧
    await win.screenshot({ path: path.join(OUT, '1-manual-light.png') })
    // 点一个只在 CHANGELOG 里的老版本
    const old = await win.evaluate(() => { const b = [...document.querySelectorAll('.wn-ver')].find((e) => /^2\.10\./.test(e.textContent || '')); b?.click(); return b?.querySelector('.wn-ver-name')?.textContent })
    await win.waitForTimeout(600)
    const oldView = await win.evaluate(() => ({ title: document.querySelector('.wn-title')?.textContent, li: document.querySelectorAll('.wn-article li').length }))
    ok(!!old && oldView.li > 0, `切到历史版本 ${old} 显示更新日志条目(${oldView.li} 条)`)
    await win.screenshot({ path: path.join(OUT, '2-history-light.png') })
    await win.evaluate(() => { const r = document.documentElement; r.dataset.mode = 'dark'; r.classList.add('dark') })
    await win.evaluate(() => (document.querySelector('.wn-ver') )?.click()); await win.waitForTimeout(1500)
    await win.screenshot({ path: path.join(OUT, '3-manual-dark.png') })
    await win.keyboard.press('Escape'); await win.waitForTimeout(400)
    ok(!(await win.$('.wn-modal')), 'Esc 关闭')
    await win.evaluate(() => { const r = document.documentElement; r.dataset.mode = 'light'; r.classList.remove('dark') })

    // ② 主进程广播「有新版本」→ 自动弹出 → 跳过 → 再广播不弹
    const announce = (v) => app.evaluate(({ BrowserWindow }, ver) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('updater:status', { phase: 'available', version: ver, releaseNotes: '- 演示用的更新说明' }) }, v)
    await announce('9.9.9')
    const popped = await win.waitForSelector('.wn-modal', { timeout: 8000 }).then(() => true).catch(() => false)
    ok(popped, '检测到新版本自动弹出')
    if (popped) {
      const head = await win.evaluate(() => ({ head: document.querySelector('.wn-title')?.textContent, top: document.querySelector('.wn-ver.on .wn-ver-name')?.textContent, foot: [...document.querySelectorAll('.wn-foot button')].map((b) => b.textContent.trim()) }))
      console.log('  ', JSON.stringify(head))
      ok(/9\.9\.9/.test(head.head || '') && /9\.9\.9/.test(head.top || ''), '标题与左栏首项是新版本')
      await win.screenshot({ path: path.join(OUT, '4-auto-available.png') })
      await win.locator('.wn-more').click(); await win.locator('.wn-menu button', { hasText: '跳过这个版本' }).click(); await win.waitForTimeout(300)
      ok(!(await win.$('.wn-modal')), '「跳过这个版本」关闭弹窗')
      await announce('9.9.9'); await win.waitForTimeout(1200)
      ok(!(await win.$('.wn-modal')), '跳过的版本再广播不再弹')
    }

    // ③ 下载来源:底栏小字 + 设置里的「下载来源」
    const send = (st) => app.evaluate(({ BrowserWindow }, x) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('updater:status', x) }, st)
    const caption = () => win.evaluate(() => document.querySelector('.wn-foot .upd-src')?.textContent || '')
    await send({ phase: 'available', version: '9.9.8', releaseNotes: '- 演示', source: 'github', size: 447947415 })
    await win.waitForSelector('.wn-modal', { timeout: 8000 }); await win.waitForTimeout(400)
    ok((await caption()).includes('427 MB') && (await win.locator('.wn-source').first().innerText()).includes('GitHub'), `有新版:小字写来源和大小(${await caption()})`)
    await send({ phase: 'downloading', version: '9.9.8', releaseNotes: '- 演示', percent: 7, source: 'github', fallbackFrom: 'website', transferred: 31 * 1048576, total: 447947415, canSwitch: true })
    await win.waitForTimeout(300)
    ok((await caption()) === '官网下不动，已改从 GitHub 重新下 · 31 MB / 427 MB' &&
      await win.locator('.wn-foot').getByRole('button', { name: '换官网', exact: true }).count() === 1,
    `自动换源:小字 + 「换官网」(${await caption()})`)
    await win.screenshot({ path: path.join(OUT, '5-source-fallback.png') })
    await send({ phase: 'available', version: '9.9.8', releaseNotes: '- 演示', source: 'website', size: 509163663, opened: true })
    await win.waitForTimeout(300)
    const foot = await win.evaluate(() => [...document.querySelectorAll('.wn-foot button')].map((b) => b.textContent.trim()))
    ok((await caption()).startsWith('安装包在浏览器里下载') && !foot.includes('跳过这个版本') && foot.includes('关闭'), `mac 点过下载安装包:只剩说明和关闭(${foot.join(' / ')})`)
    await win.keyboard.press('Escape'); await win.waitForTimeout(300)
    const before3 = new Set(app.windows())
    await win.click('.rb-btn[aria-label="设置"]'); await win.waitForTimeout(2500)
    const sw3 = app.windows().find((w) => !before3.has(w)) || app.windows().find((w) => w !== win)
    if (sw3) {
      await sw3.evaluate(() => { const el = [...document.querySelectorAll('button, a, li, div')].reverse().find((e) => e.textContent.trim() === '关于' && e.children.length < 3); el?.click() })
      const row = await sw3.waitForSelector('[data-testid="about-update-source"]', { timeout: 10_000 }).then(() => true).catch(() => false)
      ok(row, '设置 → 关于有「下载来源」')
      if (row) {
        const active = await sw3.evaluate(() => document.querySelector('[data-testid="about-update-source"] .seg button.active')?.textContent)
        ok(active === '自动', `缺省是「自动」(${active})`)
        await sw3.click('[data-testid="about-update-source"] .seg button:has-text("GitHub")'); await sw3.waitForTimeout(800)
        const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'))
        ok(cfg?.updater?.source === 'github', `选 GitHub 写进 config.json(${JSON.stringify(cfg?.updater)})`)
        await sw3.evaluate(() => document.querySelector('[data-testid="about-update-source"]')?.scrollIntoView({ block: 'center' })); await sw3.waitForTimeout(300)
        await sw3.screenshot({ path: path.join(OUT, '6-settings-source.png') })
      }
    }
  } finally {
    if (switchCheck) {
      const { once } = require('node:events')
      const exited = () => fixtureProcess.exitCode !== null || fixtureProcess.signalCode !== null
      if (!exited()) {
        const stop = once(fixtureProcess, 'exit')
        await app.evaluate(({ app }) => { setImmediate(() => app.exit(0)) }).catch(() => {})
        await Promise.race([stop, new Promise(resolve => setTimeout(resolve, 5000))])
        if (!exited()) {
          fixtureProcess.kill()
          throw new Error('The isolated switch-button fixture did not exit')
        }
      }
    } else await app.close()
  }
  console.log(fails.length ? `\n✗ ${fails.length} 项失败` : `\n✓ 全部通过;截图在 ${OUT}`)
  process.exitCode = fails.length ? 1 : 0
}
main().then(() => {
  if (process.env.WHATS_NEW_SWITCH === '1') process.exit(process.exitCode ?? 0)
}, e => { console.error(e); process.exit(1) })
