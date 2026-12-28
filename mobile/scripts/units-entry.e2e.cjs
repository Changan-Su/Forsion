/**
 * 互联设备入口位置仪器:入口必须住**左抽屉底部常驻行(设置钮左侧)**,且「⋯」菜单里不再出现
 * (mobileFoot 标志的两半:提升 + 滤除,漏一半就是重复入口或幽灵入口)。
 * 背景:入口原在「⋯」菜单,用户实报太隐蔽(2026-08-30);挪家是行为变化,typecheck/boot 都抓不到。
 *
 * 跑法:npm run build && npm run e2e:unitsentry。机制照抄 mobile-boot.e2e.cjs(假 token 过登录闸,
 * /api/** 全 abort —— unitsList 桥存在即可上架,名册拉不到只影响弹层内容不影响入口)。
 */
const os = require('os')
const fs = require('fs')
const path = require('path')
const { startPreview } = require('./lib/preview.cjs')
const { chromium } = (() => {
  try { return require('playwright-core') } catch { /* 落到 desktop */ }
  return require(path.resolve(__dirname, '../../desktop/node_modules/playwright-core'))
})()

let URL = '' // main() 里由 startPreview 给:系统分配的空闲端口,E2E_PORT 可指定(见 lib/preview.cjs)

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

/** 入口的可见名(aria-label=label(tooltip)):i18n 两语都认,别只钉一种。 */
const UNIT_LABELS = ['Forsion Unit 切换', 'Switch Forsion Unit']

async function main() {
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
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    // ⚠️ 首启引导是 inset:0 / zIndex 60 的全屏覆盖层,没跳过就把后面所有点击全接走了
    // (2.9.4 起 web/移动端也有)。台架一律当「老用户」跑,首启那条自有 e2e:boot 覆盖。
    await ctx.addInitScript(() => { try { localStorage.setItem('forsion_tangu_onboarding_done', '1') } catch { /* ignore */ } })
    await ctx.addInitScript(() => { try { localStorage.setItem('forsion_token', 'e2e-units-entry') } catch { /* ignore */ } })
    const page = await ctx.newPage()
    await page.route('**/auth/me', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"username":"e2e"}' }))
    await page.route('**/api/**', (r) => r.abort())
    page.on('pageerror', (e) => fails.push(`未捕获异常: ${e.message}`))
    // ⚠️ body 有 zoom:1.15(移动全局放大),Playwright 的 click 可点性判定在 zoom 下判「视口外」——
    // 套件口径(note-open 同款):CDP 触摸事件直接打 boundingBox 坐标,绕开 actionability。
    const cdp = await ctx.newCDPSession(page)
    const tapBox = async (b) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] })
      await new Promise((r) => setTimeout(r, 60))
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitForTimeout(400)
    }
    const tap = async (locator) => {
      await locator.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {}) // 弹层会滚:折叠线以下的行,坐标触摸打不到
      await page.waitForTimeout(150)
      const b = await locator.boundingBox()
      if (!b) throw new Error(`目标不可见: ${locator}`)
      await tapBox(b)
    }
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30_000 })
    await page.waitForTimeout(4000)

    // ① 开左抽屉 → 底部常驻行必须有入口,且排在设置钮**前面**(=左边;同 flex 行 DOM 序即视觉序)
    await tap(page.locator('.mb-topbar :is([aria-label="Left panel"],[aria-label="左侧面板"])'))
    await page.waitForTimeout(600)
    const foot = await page.evaluate((labels) => {
      const row = document.querySelector('.mb-drawer--left.open .mb-foot-row')
      if (!row) return { row: false }
      const btns = [...row.querySelectorAll('.mb-icon-btn')].map((b) => b.getAttribute('aria-label') || '')
      return { row: true, btns, unitIdx: btns.findIndex((l) => labels.includes(l)), settingsIdx: btns.indexOf('settings') }
    }, UNIT_LABELS)
    if (!foot.row) fail('左抽屉底部常驻行在', JSON.stringify(foot))
    else if (foot.unitIdx < 0) fail('互联设备入口在底部行', JSON.stringify(foot.btns))
    else if (foot.settingsIdx >= 0 && foot.unitIdx > foot.settingsIdx) fail('入口在设置钮左边', JSON.stringify(foot.btns))
    else pass('入口住左抽屉底部行,设置钮左边', JSON.stringify(foot.btns))

    // 截图给人眼(观感类改动交付纪律):抽屉开着、底部行入镜
    const shot = path.join(os.tmpdir(), 'forsion-units-entry.png')
    await page.screenshot({ path: shot })
    console.log(`screenshot → ${shot}`)

    // ② 点入口 → 设备弹层打开(名册拉不到也得开壳:/api 全 abort 时显示空态/未登录文案)
    if (foot.unitIdx >= 0) {
      // 造一台带 lanUrl 的假设备,好让「直连 / 中转」两行都渲染出来(④ 要点它们)。
      // ⚠️ 后注册的 route 优先,所以这条压得住上面 `**/api/**` 的 abort。
      await page.route(/\/api\/units(?:\?shared=1)?$/, (r) => r.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ shared: r.request().url().endsWith('?shared=1') ? [{
          id: 'shared-unit-123', name: 'Shared studio', online: true,
          shared: { group: { id: 'test', title: { en: 'Team' } }, roleLabel: { en: 'Member' }, enter: 'none',
            workspacePath: '/units/shared-unit-123/open?member=1' },
        }] : [], units: [{ id: 'u1', name: 'E2E Mac', platform: 'darwin', online: true, lanUrl: 'http://10.0.0.9:8791' }] }),
      }))
      // 老服务端:统一名册接口回 404 → 退回上面两次老调用(共享层 readUnitDirectory 的退回路径)
      await page.route(/\/api\/units\/directory$/, (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not found"}' }))
      // ③′ 生产垫片**真的**导出了这座桥 —— 必须先断言再覆盖。
      //    只覆盖不断言 = 仪器自己把桥现场补出来:把 mobileShim 里整段 InAppBrowser 实现删掉,
      //    下面的断言照样全绿(Codex 评审 medium 抓的假绿)。
      const bridgeReal = await page.evaluate(() => typeof window.tangu?.openUnitPage === 'function')
      if (bridgeReal) pass('mobileShim 导出 openUnitPage 桥')
      else fail('mobileShim 导出 openUnitPage 桥', '垫片里没有这座桥,下面的断言只是在测仪器自己')
      // 换成记录器:web 形态下 openUnitPage 与 openExternal 都落到 window.open,
      // 光看「有没有开窗」区分不了这两条路 —— 而「有没有走 openUnitPage」正是本仪器要钉的东西。
      await page.evaluate(() => {
        window.__unitOpened = []
        const t = window.tangu
        if (t) t.openUnitPage = (u) => { window.__unitOpened.push(String(u)); return Promise.resolve({ ok: true }) }
      })
      await tap(page.locator(`.mb-foot-row .mb-icon-btn[aria-label="${(foot.btns || [])[foot.unitIdx]}"]`))
      // P1-K8:弹层改成三段(在哪运行 / 打开设备界面 / 本机),标题在 .us-head-title
      const sheetOn = await page.evaluate((labels) => {
        const title = document.querySelector('[data-units-sheet] .us-head-title')
        return !!title && labels.includes((title.textContent || '').trim())
      }, UNIT_LABELS)
      if (sheetOn) pass('点入口打开设备弹层')
      else fail('点入口打开设备弹层')

      // ④ 两条通路行都必须走 **app 内 WebView**(openUnitPage),不是系统浏览器。
      //    2026-09-03 用户实报「直连开在浏览器里,不是替换应用界面」——回归了就是又被弹出去。
      //    行按 DOM 序取(vias = ['lan','tunnel']),不按文案,免得机器语言不同就假红。
      // P1-K8:直连 / 中转两行住在缺省折叠的「打开设备界面」段里,先展开;「在哪运行」段那一行不算
      await tap(page.locator('[data-open-screen] .us-section-toggle'))
      await tap(page.locator('[data-unit-shared="shared-unit-123"]'))
      const memberLinks = await page.evaluate(() => window.__unitOpened.splice(0))
      // 整串核对(含源 = cloudApiBase):路径对、源错的也算红
      const apiBase = new globalThis.URL(URL).origin + '/api'
      if (memberLinks.length === 1 && memberLinks[0] === `${apiBase}/units/shared-unit-123/open?member=1`) pass('共享工作区走独立登录页', memberLinks[0])
      else fail('共享工作区走独立登录页', JSON.stringify(memberLinks))
      const rows = page.locator('[data-open-screen] button').filter({ hasText: 'E2E Mac' })
      const rowCount = await rows.count()
      if (rowCount !== 2) {
        fail('一台设备拆成直连/中转两行', `实得 ${rowCount} 行`)
      } else {
        await tap(rows.nth(0))
        await tap(rows.nth(1))
        const opened = await page.evaluate(() => window.__unitOpened || [])
        if (opened.length !== 2) {
          fail('两行都经 openUnitPage 开(而非系统浏览器)', JSON.stringify(opened))
        } else {
          pass('两行都经 openUnitPage 开(而非系统浏览器)')
          // 直连必须带尾斜杠(设备页用相对 base);引导页**不能**带(带了 ../session、./proxy/ 整个解歪)
          if (opened[0] === 'http://10.0.0.9:8791/') pass('直连地址补尾斜杠', opened[0])
          else fail('直连地址补尾斜杠', opened[0])
          // 中转必须递交本机登录态:少了 #token= 就退回「请先在此浏览器登录网页版」(server 2.2.11 那条)
          if (/\/units\/u1\/open#token=e2e-units-entry$/.test(opened[1])) pass('中转带 #token= 登录态递交', opened[1])
          else fail('中转带 #token= 登录态递交', opened[1])
        }
      }

      // ⑤ 上一档**失败**时必须真的落到下一档。`??` 写法在这里是死代码(Promise 永远非空),
      //    桥一 reject 就变成未处理拒绝 = 用户眼里的「点了没反应」。
      await page.evaluate(() => {
        window.__extOpened = []
        const t = window.tangu
        if (t) {
          t.openUnitPage = () => Promise.reject(new Error('e2e: 插件打不开'))
          t.openExternal = (u) => { window.__extOpened.push(String(u)); return Promise.resolve({ ok: true }) }
        }
      })
      if (rowCount === 2) {
        await tap(rows.nth(0))
        const ext = await page.evaluate(() => window.__extOpened || [])
        if (ext.length === 1) pass('openUnitPage 失败时落到系统浏览器', ext[0])
        else fail('openUnitPage 失败时落到系统浏览器', JSON.stringify(ext))
      }

      // 关掉弹层(点遮罩),别让它盖住下一步的顶栏
      await tapBox({ x: 195, y: 60, width: 0, height: 0 })

      // ⑥ 新接口(v1 统一名册):组织行全列按组分组(没配成员页、本机没装插件的画灰写「在桌面打开」),公共组在最后,
      //    点公共行开它的入口地址(app 内网页)。后注册的 route 优先,压住上面的 404。
      const ORG_WS = '00000000-0000-4000-8000-000000000002'
      const ORG_SPACE = '00000000-0000-4000-8000-000000000003'
      const PUB = '00000000-0000-4000-8000-000000000006'
      await page.route(/\/api\/units\/directory$/, (r) => r.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ v: 1, home: { url: null }, sources: { devices: 'ok', personal: 'absent', orgs: 'ok', public: 'ok' }, rows: [
          { id: '00000000-0000-4000-8000-000000000001', kind: 'device', name: 'E2E Mac', role: 'owner', status: 'online', enter: [{ via: 'device' }], device: { kind: 'desktop', lanUrl: 'http://10.0.0.9:8791' } },
          { id: ORG_WS, kind: 'org-island', name: 'Team studio', role: 'member', group: { id: 'g1', title: { zh: '团队', en: 'Team' } }, roleLabel: { zh: '成员', en: 'Member' }, access: 'write', status: 'online', enter: [{ via: 'workspace', path: `/units/${ORG_WS}/open?member=1` }] },
          { id: ORG_SPACE, kind: 'org-island', name: 'Team shop', role: 'member', group: { id: 'g1', title: { zh: '团队', en: 'Team' } }, access: 'write', status: 'asleep', enter: [{ via: 'space', plugin: 'e2e-not-installed' }] },
          { id: PUB, kind: 'public-island', name: { zh: '书店', en: 'Bookshop' }, place: { zh: '上海', en: 'Shanghai' }, role: 'visitor', roleLabel: { zh: '访客', en: 'Visitor' }, status: 'unknown', enter: [{ via: 'entry', url: 'https://shop.example/books/' }] },
          { id: 'entry:cafe', kind: 'public-island', name: { zh: '咖啡馆', en: 'Cafe' }, place: { zh: '杭州', en: 'Hangzhou' }, role: 'visitor', status: 'online', enter: [{ via: 'entry', url: 'https://shop.example/cafe/' }] },
        ] }),
      }))
      await page.evaluate(() => {
        window.__unitOpened = []
        const t = window.tangu
        if (t) t.openUnitPage = (u) => { window.__unitOpened.push(String(u)); return Promise.resolve({ ok: true }) }
      })
      const openSheet = async () => {
        await tap(page.locator(`.mb-foot-row .mb-icon-btn[aria-label="${(foot.btns || [])[foot.unitIdx]}"]`))
        await page.waitForSelector('[data-open-screen] .us-section-toggle', { timeout: 10_000 })
        if (await page.locator('[data-open-screen] .us-section-toggle').getAttribute('aria-expanded') !== 'true') await tap(page.locator('[data-open-screen] .us-section-toggle'))
      }
      await openSheet()
      // 等行出现,不按固定时长:回包慢也不假红
      await page.waitForSelector(`[data-unit-public="entry:cafe"]`, { timeout: 15_000 }).catch(() => {})
      const dirView = await page.evaluate(([ws, sp, pub]) => {
        // 设备行也算进顺序:设备 → 各组织 → 公共
        const groups = [...document.querySelectorAll('[data-open-screen] [data-unit-device], [data-open-screen] [data-dir-group]')]
          .map((g) => g.hasAttribute('data-unit-device') ? 'device' : g.getAttribute('data-dir-group'))
          .filter((x, i, a) => x !== a[i - 1])
        const spRow = document.querySelector(`[data-unit-shared="${sp}"]`)
        return {
          groups,
          ws: !!document.querySelector(`[data-unit-shared="${ws}"]:not([disabled])`),
          spDisabled: !!spRow && spRow.hasAttribute('disabled'), spHint: spRow?.getAttribute('data-hint'),
          pub: !!document.querySelector(`[data-unit-public="${pub}"]`),
          subs: [ws, sp].map((x) => document.querySelector(`[data-unit-shared="${x}"] .us-row-sub`)?.textContent || '')
            .concat([pub, 'entry:cafe'].map((x) => document.querySelector(`[data-unit-public="${x}"] .us-row-sub`)?.textContent || '')),
        }
      }, [ORG_WS, ORG_SPACE, PUB])
      if (JSON.stringify(dirView.groups) === '["device","org:g1","public"]') pass('新接口:设备行 → 组织一组 → 公共组', JSON.stringify(dirView.groups))
      else fail('新接口:设备行 → 组织一组 → 公共组', JSON.stringify(dirView.groups))
      if (dirView.ws) {
        await tap(page.locator(`[data-unit-shared="${ORG_WS}"]`))
        const wsOpened = await page.evaluate(() => window.__unitOpened.splice(0))
        const want = `${new globalThis.URL(URL).origin}/api/units/${ORG_WS}/open?member=1`
        if (wsOpened.length === 1 && wsOpened[0] === want) pass('新接口:点组织行开成员页(cloudApiBase + path)', wsOpened[0])
        else fail('新接口:点组织行开成员页(cloudApiBase + path)', JSON.stringify(wsOpened))
      } else fail('新接口:配了成员页的组织行可点')
      if (dirView.spDisabled && dirView.spHint === 'openOnDesktop') pass('新接口:没配成员页、本机没装插件的组织行画灰写「在桌面打开」')
      else fail('新接口:没配成员页、本机没装插件的组织行画灰写「在桌面打开」', JSON.stringify(dirView))
      // 灰字同桌面 / 网页:组织 =「角色 · 原因 · 状态」(组名只在组标题),公共 =「状态 · 地点」(unknown 只写地点)
      const wantSubs = [['Member', '成员'], ['Open on desktop · Asleep', '在桌面打开 · 休眠中'], ['Shanghai', '上海'], ['Online · Hangzhou', '在线 · 杭州']]
      if (dirView.subs.every((x, i) => wantSubs[i].includes(x))) pass('新接口:行灰字 角色 / 原因 / 状态 / 地点', JSON.stringify(dirView.subs))
      else fail('新接口:行灰字 角色 / 原因 / 状态 / 地点', JSON.stringify(dirView.subs))
      const dirShot = path.join(os.tmpdir(), 'forsion-units-directory.png')
      await page.locator(`[data-unit-public="${PUB}"]`).scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {})
      await page.screenshot({ path: dirShot })
      console.log(`screenshot → ${dirShot}`)
      if (dirView.pub) {
        await tap(page.locator(`[data-unit-public="${PUB}"]`))
        const pubOpened = await page.evaluate(() => window.__unitOpened.splice(0))
        if (pubOpened.length === 1 && pubOpened[0] === 'https://shop.example/books/') pass('点公共行开它的入口地址(app 内网页)', pubOpened[0])
        else fail('点公共行开它的入口地址(app 内网页)', JSON.stringify(pubOpened))
      } else fail('新接口:公共行出现')
      await tapBox({ x: 195, y: 60, width: 0, height: 0 })

      // ⑦ 读在途时登出 / 换号:迟到的上个账号回包不许把行画回来。第一次读压住,登出后重读回 401。
      const v1Body = JSON.stringify({ v: 1, home: { url: null }, sources: { devices: 'ok', personal: 'absent', orgs: 'ok', public: 'ok' }, rows: [
        { id: '00000000-0000-4000-8000-000000000001', kind: 'device', name: 'E2E Mac', role: 'owner', status: 'online', enter: [{ via: 'device' }], device: { kind: 'desktop', lanUrl: 'http://10.0.0.9:8791' } },
        { id: ORG_WS, kind: 'org-island', name: 'Team studio', role: 'member', group: { id: 'g1', title: { zh: '团队', en: 'Team' } }, access: 'write', status: 'online', enter: [{ via: 'workspace', path: `/units/${ORG_WS}/open?member=1` }] },
      ] })
      let releaseHeld = () => {}
      const held = new Promise((r) => { releaseHeld = r })
      let dirCalls = 0
      await page.route(/\/api\/units\/directory$/, async (r) => {
        if (++dirCalls === 1) { await held; await r.fulfill({ status: 200, contentType: 'application/json', body: v1Body }) }
        else await r.fulfill({ status: 401, contentType: 'application/json', body: '{}' })
      })
      await page.evaluate(() => {
        window.__authCbs = []
        const t = window.tangu
        if (t) t.onAuthChanged = (cb) => { window.__authCbs.push(cb); return () => {} }
      })
      const firstReq = page.waitForRequest(/\/api\/units\/directory$/, { timeout: 10_000 })
      await openSheet()
      await firstReq
      await page.evaluate(() => window.__authCbs.forEach((cb) => cb()))
      await page.waitForFunction(() => !document.querySelector('[data-open-screen] [data-unit-device], [data-open-screen] [data-unit-shared]'), null, { timeout: 10_000 }).catch(() => {})
      const lateResp = page.waitForResponse(/\/api\/units\/directory$/, { timeout: 10_000 }).catch(() => null)
      releaseHeld()
      await lateResp
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
      const leaked = await page.evaluate(() => document.querySelectorAll('[data-open-screen] [data-unit-device], [data-open-screen] [data-unit-shared]').length)
      if (dirCalls >= 2 && leaked === 0) pass('登出后迟到的上个账号回包不画回来', `读 ${dirCalls} 次`)
      else fail('登出后迟到的上个账号回包不画回来', `读 ${dirCalls} 次,残留 ${leaked} 行`)
      await tapBox({ x: 195, y: 60, width: 0, height: 0 })
    }

    // ③ 「⋯」菜单里必须**没有**这一项(mobileFoot 的滤除半边;有 = 重复入口回归)
    await tap(page.locator('.mb-topbar [aria-label="more"]'))
    const inMore = await page.evaluate((labels) => {
      const rows = [...document.querySelectorAll('.mb-sheet .mb-sheet-row')]
      return rows.some((r) => labels.some((l) => (r.textContent || '').includes(l)))
    }, UNIT_LABELS)
    if (inMore) fail('「⋯」菜单已滤掉入口')
    else pass('「⋯」菜单已滤掉入口')
  } catch (e) {
    fails.push(String(e && e.message || e))
  } finally {
    if (browser) await browser.close().catch(() => {})
    killPreview()
  }
  if (fails.length) {
    console.error(`\n✗ e2e:unitsentry ${fails.length} 项失败:\n- ${fails.join('\n- ')}`)
    process.exit(1)
  }
  console.log('\n✅ e2e:unitsentry —— 入口位置 / 弹层开合 / 通路行走 app 内 WebView / ⋯菜单滤除')
}

main().catch((e) => { console.error(e); process.exit(1) })
