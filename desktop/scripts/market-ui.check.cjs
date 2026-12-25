/**
 * Forsion 商店(原「应用市场」;标识符仍是 market / mk-*)真浏览器 UI 门禁:
 * 发现首页、分类归并(Agent / Space 并进「插件」)、搜索、详情、已安装、明暗截图与横向溢出。
 * 自带起停隔离的 Vite；数据来自 marketHarnessBridge,不访问账号、网络或用户目录。
 * 截图缺省落 /tmp,可用 SHOT_DIR 换目录。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const { chromium } = require('playwright-core')

const ROOT = path.resolve(__dirname, '..')
const ORIGIN = 'http://127.0.0.1:5197'
const SHOT_DIR = process.env.SHOT_DIR || '/tmp'
const shot = (name) => path.join(SHOT_DIR, `forsion-market-${name}.png`)
const SHOTS = {
  light: shot('discover-light'),
  dark: shot('discover-dark'),
  plugins: shot('plugins'),
  pluginsEn: shot('plugins-en'),
  detail: shot('detail'),
  installed: shot('installed'),
  installFail: shot('install-fail'),
  source: shot('source'),
  sourceConfirm: shot('source-confirm'),
  sourceAdd: shot('source-add'),
  sourceSignin: shot('source-signin'),
  sourceAddSignin: shot('source-add-signin'),
  skillSections: shot('skill-sections'),
  skillDetail: shot('skill-collected-detail'),
  skillConfirm: shot('skill-collected-confirm'),
  sourceCodeConfirm: shot('source-plugin-confirm-light'),
  sourceCodeConfirmDark: shot('source-plugin-confirm-dark'),
  forYou: shot('for-you-light'),
  forYouDark: shot('for-you-dark'),
  forYouSettings: shot('for-you-settings'),
  forYouPhone: shot('for-you-phone'),
}

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  const dirs = fs.readdirSync(cache).filter((d) => d.startsWith('chromium-')).sort().reverse()
  for (const dir of dirs) {
    for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
      const candidate = path.join(cache, dir, 'chrome-mac-arm64', app)
      if (fs.existsSync(candidate)) return candidate
    }
  }
  throw new Error('找不到 Chromium,请设置 CHROMIUM_EXE')
}

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` | ${detail}` : ''}`)
}

async function waitForServer() {
  for (let i = 0; i < 600; i++) { // 机器忙的时候 Vite 要起几十秒
    try {
      const response = await fetch(`${ORIGIN}/market-harness.html`)
      if (response.ok) return
    } catch { /* Vite 还没起来 */ }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('Vite 启动超时')
}

async function main() {
  const vite = spawn('npx', ['vite', 'frontend', '--host', '127.0.0.1', '--port', '5197', '--strictPort'], { cwd: ROOT, stdio: 'ignore' })
  let browser
  try {
    await waitForServer()
    browser = await chromium.launch({ executablePath: findChromium(), headless: true })
    // 每一页打开商店都会问引擎要推荐名单;台架没有引擎,缺省给空名单。forYou() 自己接管这组接口。
    const newPage = browser.newPage.bind(browser)
    browser.newPage = async (opts) => { const p = await newPage(opts); await p.route(/:8787\/agent\/store\//, (route) => route.fulfill({ json: { on: true, picks: [], madeAt: 0, making: false, model: '', dismissed: [] } })); return p }
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1360, height: 900 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('pageerror', (error) => errors.push(error.message))
    // 技能详情会问引擎「装给谁」(SkillAgentPicker);台架没有引擎,给空名单,免得连接被拒记成页面错误。
    // 目录里放上本轮从来源装的两项,「装给谁」那步才找得到它们(真引擎装完就在目录里)。
    const SRC_SKILLS = ['src-0a1b2c3d-poster', 'src-0a1b2c3d-ecommerce', 'src-0a1b2c3d-storyboard', 'src-25aae625-quiz-me', 'src-25aae625-trailmap', 'src-25aae625-framecraft'].map((slug) => ({ key: slug, id: slug, slug, scope: 'user', name: slug }))
    await page.route(/:8787\/agent\/(agents|skills\/catalog)(\?|$)/, (route) => route.fulfill({ json: /agents/.test(route.request().url()) ? { agents: [] } : { skills: SRC_SKILLS } }))
    await page.goto(`${ORIGIN}/market-harness.html`, { waitUntil: 'networkidle' })
    await page.locator('.mk-list-row').first().waitFor({ state: 'visible' })

    const initial = await page.evaluate(() => {
      const rgb = (value) => (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number)
      const surface = el => {
        while (el && getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)') el = el.parentElement
        return el ? getComputedStyle(el).backgroundColor : 'rgb(255,255,255)'
      }
      const lum = (value) => rgb(value).map((n) => n / 255).map((n) => n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0)
      const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
      const rows = [...document.querySelectorAll('.mk-list-row')]
      const bounds = rows.map(row => row.getBoundingClientRect())
      const card = getComputedStyle(document.querySelector('.mk-card'))
      const title = getComputedStyle(document.querySelector('.mk-card-title'))
      return {
        first: rows[0].dataset.listId,
        cols: new Set(bounds.map(r => r.left)).size,
        visible: bounds.filter(r => r.bottom <= innerHeight).length,
        unique: new Set(rows.map(r => r.dataset.listId)).size,
        rows: rows.length,
        navGroups: document.querySelectorAll('.settings-nav-group').length,
        navLabels: [...document.querySelectorAll('.settings-nav-list button')].map((button) => button.textContent?.trim()),
        brand: document.querySelector('.mk-nav-brand strong')?.textContent?.trim(),
        updateCount: document.querySelector('.mk-nav-count')?.textContent,
        border: card.borderTopColor,
        titleContrast: contrast(surface(document.querySelector('.mk-card')), title.color),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }
    })
    check('首页双栏直接展示全部八项，不重复', initial.cols === 2 && initial.rows === 8 && initial.unique === 8 && initial.visible === 8, JSON.stringify(initial))
    check('推荐按后台顺序和短介绍展示', initial.first === 'research-agent' && await page.locator('.mk-list-row .mk-card-summary').first().innerText() === '归纳课题资料')
    await page.locator('[data-market-order="popular"]').click()
    check('热门按下载量重排', await page.locator('.mk-list-row').first().getAttribute('data-list-id') !== initial.first)
    await page.locator('[data-market-order="latest"]').click()
    await page.locator('.mk-topic select').selectOption('agents')
    check('按用途筛选 Agent', await page.locator('.mk-list-row').count() === 1)
    await page.locator('.mk-list-row .mk-card-title').click()
    await page.locator('.mk-detail-hero').waitFor()
    for (const tab of ['comments', 'versions', 'overview']) {
      const btn = page.locator(`[data-market-detail-tab="${tab}"]`)
      await btn.click()
      check('详情切换 ' + tab, await btn.getAttribute('aria-pressed') === 'true')
    }
    await page.locator('.mk-detail-back').click()
    check('返回保留用途及排序', await page.locator('.mk-topic select').inputValue() === 'agents' && await page.locator('[data-market-order="latest"]').getAttribute('aria-pressed') === 'true')
    await page.locator('.mk-topic select').selectOption('')
    await page.locator('[data-market-order="recommended"]').click()
    check('侧栏按发现/分类/来源/管理分成四组', initial.navGroups === 4, String(initial.navGroups))
    check('左上角的名字是「商店」', initial.brand === '商店', String(initial.brand))
    check('插件分类已合并且侧栏不再显示 Forsion 插件', initial.navLabels.filter((label) => label === '插件').length === 1 && !initial.navLabels.includes('Forsion 插件'), initial.navLabels.join(' / '))
    // 2026-10-05:Agent / Space 不再各占一格导航,并进「插件」。先证导航钮确实读得到(否则下面两个 includes 恒假 = 假绿)。
    check('导航里没有独立的 Agent / Space 分类', initial.navLabels.includes('技能') && initial.navLabels.includes('主题')
      && !initial.navLabels.includes('Agent') && !initial.navLabels.includes('Space'), initial.navLabels.join(' / '))
    check('可更新数量来自已安装版本比对', initial.updateCount === '1', String(initial.updateCount))
    check('普通商品卡没有装饰性实色描边', /rgba\([^)]*,\s*0\)|transparent/.test(initial.border), initial.border)
    check('亮色商品标题对比度达到 WCAG AA', initial.titleContrast >= 4.5, initial.titleContrast.toFixed(2))
    check('桌面宽度没有横向溢出', initial.overflow <= 0, `${initial.overflow}px`)
    await page.screenshot({ path: SHOTS.light, fullPage: true })

    // 卡片图标(2026-08-26):投稿包 icon.png → 卡片显示真图;没有图 / 图解码失败 → 回落类型字形,绝不留白框。
    const icons = await page.evaluate(() => {
      const of = (name) => {
        const card = [...document.querySelectorAll('.mk-card')].find((el) => el.querySelector('.mk-card-title')?.textContent?.trim() === name)
        const box = card?.querySelector('.mk-card-visual')
        if (!box) return null
        const img = box.querySelector('img.mk-icon-img')
        const rect = box.getBoundingClientRect()
        return { img: !!img, svg: !!box.querySelector('svg'), w: rect.width, h: rect.height }
      }
      return { withIcon: of('LaTeX Suite'), noIcon: of('Research Companion'), broken: of('Source Check') }
    })
    check('有 icon.png 的商品显示自己的图标', icons.withIcon?.img === true && icons.withIcon?.svg === false, JSON.stringify(icons.withIcon))
    check('没有图标的商品回落类型字形', icons.noIcon?.img === false && icons.noIcon?.svg === true, JSON.stringify(icons.noIcon))
    check('图标加载失败也回落类型字形', icons.broken?.img === false && icons.broken?.svg === true, JSON.stringify(icons.broken))
    check('图标没有把卡片图标位撑变形', icons.withIcon?.w === icons.noIcon?.w && icons.withIcon?.h === icons.noIcon?.h, `${icons.withIcon?.w}x${icons.withIcon?.h} vs ${icons.noIcon?.w}x${icons.noIcon?.h}`)

    await page.getByRole('button', { name: '插件', exact: true }).click()
    await page.locator('.mk-grid').waitFor()
    const pluginNames = await page.locator('.mk-grid .mk-card-title').allTextContents()
    check('插件分类同时展示引擎插件与 Forsion 插件', pluginNames.includes('Calendar Tools') && pluginNames.includes('LaTeX Suite') && pluginNames.includes('Mindmap'), pluginNames.join(' / '))
    // 夹具里 Research Companion = agent、Longform Writing = space;技能 / 主题不许混进来。
    check('插件分类下列出 agent / space 类型的条目', pluginNames.includes('Research Companion') && pluginNames.includes('Longform Writing'), pluginNames.join(' / '))
    check('插件分类不混入技能与主题', pluginNames.length === 5 && !pluginNames.includes('Source Check') && !pluginNames.includes('Slate Paper'), `${pluginNames.length} 项`)
    // 6.15 / 6.16(走查续六):卡片上不画「未声明」;分类页只有一个分区，不再画分区标题、计数并进副标题
    const cat = await page.evaluate(() => ({
      unknown: document.querySelectorAll('.mk-card [data-market-compat="unknown"]').length,
      outside: [...document.querySelectorAll('.mk-card .mk-compat')].filter((el) => !el.closest('.mk-card-eyeline') && !el.closest('button')).length,
      heads: document.querySelectorAll('.mk-section-head').length,
      subtitle: document.querySelector('.mk-title-subtitle')?.textContent?.trim() || '',
    }))
    check('卡片上不画「未声明版本要求」,兼容标签只在类型那一行', cat.unknown === 0 && cat.outside === 0, JSON.stringify(cat))
    check('分类页不重复画分区标题，计数在副标题里', cat.heads === 0 && /共 5 项内容/.test(cat.subtitle), JSON.stringify(cat))
    await page.locator('.mk-refine').click()
    const chip = page.locator('[data-market-compat-filter]')
    const toolbar = { pill: await page.locator('.mk-extra-filters .mk-filter-pill select').count(), checkbox: await page.locator('.mk-upgrade-filters input[type=checkbox]').count(), pressed: await chip.getAttribute('aria-pressed') }
    await chip.click()
    toolbar.on = await chip.getAttribute('aria-pressed')
    toolbar.filtered = await page.locator('.mk-grid .mk-card').count()
    await chip.click()
    toolbar.back = await page.locator('.mk-grid .mk-card').count()
    check('工具栏是标签药丸 + 兼容开关芯片(没有系统复选框),芯片能开能关', toolbar.pill === 1 && toolbar.checkbox === 0 && toolbar.pressed === 'false' && toolbar.on === 'true' && toolbar.filtered < toolbar.back, JSON.stringify(toolbar))
    const kinds = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.mk-grid .mk-card')].map((card) => [
      card.querySelector('.mk-card-title')?.textContent?.trim(),
      card.querySelector('.mk-card-eyeline span')?.textContent?.trim(),
    ])))
    check('并进来的卡片仍标着自己的类型', kinds['Research Companion'] === 'Agent' && kinds['Longform Writing'] === 'Space' && kinds['LaTeX Suite'] === '插件', JSON.stringify(kinds))
    const pluginsSubtitle = (await page.locator('.mk-title-subtitle').textContent()) || ''
    check('插件分类的说明点名 Space 与 Agent', pluginsSubtitle.includes('Space') && pluginsSubtitle.includes('Agent'), pluginsSubtitle)
    // 保留标签 entitlement:<name>:卡片上一枚标记,不当普通标签,不挡安装;长文案不能撑破卡片的眼眉行。
    const badged = await page.evaluate(() => {
      const badge = document.querySelector('[data-market-entitlement="calendar-tools"]')
      const line = badge?.closest('.mk-card-eyeline')
      const card = badge?.closest('.mk-card')
      return { text: badge?.textContent?.trim(), fits: !!line && line.scrollWidth <= line.clientWidth && badge.getBoundingClientRect().right <= card.getBoundingClientRect().right,
        raw: document.body.textContent?.includes('entitlement:business') }
    })
    check('权益标签画成标记,不露原始标签,不撑破卡片', badged.text === '需要 Forsion 商业版' && badged.fits && !badged.raw, JSON.stringify(badged))
    await page.screenshot({ path: SHOTS.plugins, fullPage: true })
    await page.locator('[data-market-entitlement="calendar-tools"]').screenshot({ path: shot('entitlement-badge') })
    await page.locator('.mk-grid .mk-card-title', { hasText: 'Calendar Tools' }).click()
    await page.locator('.mk-detail-sidebar').waitFor()
    const access = await page.evaluate(() => ({
      fact: [...document.querySelectorAll('.mk-facts dd')].map((d) => d.textContent?.trim()).includes('需要 Forsion 商业版'),
      raw: document.body.textContent?.includes('entitlement:business'),
      install: !!document.querySelector('[data-market-install="calendar-tools"]:not([disabled])'),
    }))
    check('详情页写明权益,照样能装', access.fact && !access.raw && access.install, JSON.stringify(access))
    await page.screenshot({ path: shot('entitlement-detail'), fullPage: true })
    await page.locator('.mk-detail-back').click()
    await page.locator('.mk-grid').waitFor()
    // 详情页的类型名不跟着归并:从「插件」分类点进 Space 条目,类型一栏仍是 Space。
    await page.locator('.mk-grid .mk-card-title', { hasText: 'Longform Writing' }).click()
    await page.locator('.mk-detail-sidebar').waitFor()
    // 类型那一行按 dt 找(第一行早就是「Forsion 版本要求」了,按位置取会读到「—」)
    const spaceKind = await page.evaluate(() => ({ kind: document.querySelector('.mk-detail-kind')?.textContent?.trim(), fact: [...document.querySelectorAll('.mk-facts div')].find((row) => row.querySelector('dt')?.textContent?.trim() === '类型')?.querySelector('dd')?.textContent?.trim() }))
    check('Space 条目的详情页类型仍是 Space', spaceKind.kind === 'Space' && spaceKind.fact === 'Space', JSON.stringify(spaceKind))
    await page.locator('.mk-detail-back').click()
    await page.getByRole('button', { name: '商店首页', exact: true }).click()

    // 插件提供的页(ctx.registerStoreView,2026-10-05):首方内置包的页进左栏、第三方的不进;点开整页归插件。
    await page.evaluate(() => {
      const S = window.__marketHarness.pluginStore
      const log = (window.__storeViewLog = [])
      const mount = (name) => (el) => { el.innerHTML = `<div data-stub-store-page="${name}">${name}</div>`; log.push(`mount:${name}`); return () => log.push(`dispose:${name}`) }
      const plugin = (id, locked) => ({ id, name: id, version: '1.0.0', locked, setup() {} })
      const s = S.getState()
      S.setState({
        plugins: [...s.plugins, plugin('first-party', true), plugin('third-party', false), plugin('first-party-off', true)],
        activeIds: [...s.activeIds, 'first-party', 'third-party'],
        storeViews: [
          { pluginId: 'first-party', item: { id: 'membership', title: () => '会员', description: () => '升级档位', group: () => '会员与积分', icon: 'crown', mount: mount('membership') } },
          { pluginId: 'first-party', item: { id: 'credits', title: '积分', group: '会员与积分', icon: 'no-such-icon', mount: mount('credits') } },
          { pluginId: 'third-party', item: { id: 'x', title: '第三方页', mount: mount('third') } },
          { pluginId: 'first-party-off', item: { id: 'y', title: '停用插件的页', mount: mount('off') } },
        ],
      })
    })
    const storeNav = async () => page.evaluate(() => ({
      groups: [...document.querySelectorAll('.settings-nav-grouphead')].map((el) => el.textContent),
      labels: [...document.querySelectorAll('.settings-nav-list button')].map((el) => el.textContent?.trim()),
      active: [...document.querySelectorAll('.settings-nav-list button.active')].map((el) => el.textContent?.trim()),
      title: document.querySelector('.settings-main-title')?.textContent,
      subtitle: document.querySelector('.mk-title-subtitle')?.textContent,
      search: !!document.querySelector('.mk-search'),
      page: document.querySelector('[data-stub-store-page]')?.getAttribute('data-stub-store-page') ?? null,
      icons: [...document.querySelectorAll('[data-store-view] svg')].length,
      log: [...window.__storeViewLog],
    }))
    let sv = await storeNav()
    check('来源与插件页的分组排在「分类」与「管理」之间', sv.groups.join('/') === '发现/分类/来源/会员与积分/管理', sv.groups.join('/'))
    check('首方内置包的页进左栏,第三方与已停用插件的不进', sv.labels.includes('会员') && sv.labels.includes('积分') && !sv.labels.includes('第三方页') && !sv.labels.includes('停用插件的页'), sv.labels.join(' / '))
    check('插件页入口都有图标(认不出的名字回落缺省图标)', sv.icons === 2 && !sv.labels.some((l) => l.includes('no-such-icon')), String(sv.icons))
    await page.locator('[data-store-view="first-party:membership"]').click()
    sv = await storeNav()
    check('点开插件页:标题与说明来自插件,正文由插件挂载', sv.title === '会员' && sv.subtitle === '升级档位' && sv.page === 'membership', JSON.stringify({ title: sv.title, subtitle: sv.subtitle, page: sv.page }))
    check('插件页不显示搜索框,左栏只亮这一项', !sv.search && sv.active.join() === '会员', `search=${sv.search} active=${sv.active.join()}`)
    await page.locator('[data-store-view="first-party:credits"]').click()
    sv = await storeNav()
    check('换到另一个插件页:前一页已卸载,新页已挂载', sv.page === 'credits' && sv.log.join() === 'mount:membership,dispose:membership,mount:credits', sv.log.join())
    await page.evaluate(() => { const S = window.__marketHarness.pluginStore; S.setState({ activeIds: S.getState().activeIds.filter((id) => id !== 'first-party') }) })
    sv = await storeNav()
    check('插件被停用:页面卸载,分组消失,退回原来的页', sv.page === null && !sv.groups.includes('会员与积分') && sv.active.join() === '商店首页' && sv.log.at(-1) === 'dispose:credits', JSON.stringify({ groups: sv.groups, active: sv.active, log: sv.log }))
    await page.evaluate(() => { const S = window.__marketHarness.pluginStore; S.setState({ storeViews: [], plugins: S.getState().plugins.filter((p) => !/^(first|third)-party/.test(p.id)) }) })

    // 商店来源(2026-11-08 方案 A,docs/ToBeImproved/商店来源接口方案_2026-11-08):插件声明 / 用户添加的第三方目录进左栏「来源」,
    // 宿主画卡片与下装;未信任来源的第一次安装、会运行代码的条目,都先在详情侧栏原地确认。剧本见 marketHarnessBridge 的 sourceRows。
    const srcNav = await page.evaluate(() => [...document.querySelectorAll('[data-store-sources] [data-store-source]')].map((el) => el.textContent?.trim()))
    // 内置的 skills.sh 收录排第一,尾巴写「内置」
    check('来源分组列出内置收录、插件声明与用户添加的来源', srcNav.join(' / ') === 'skills.sh内置 / 图片 Skills 大全 / Acme 设计规范 / 团队工具箱', srcNav.join(' / '))
    await page.locator('[data-store-source="0a1b2c3d"]').click()
    await page.locator('[data-store-source-page] .mk-grid').waitFor()
    const srcPage = await page.evaluate(() => ({
      title: document.querySelector('.settings-main-title')?.textContent?.trim(),
      active: [...document.querySelectorAll('.settings-nav-list button.active')].map((el) => el.textContent?.trim()),
      flag: document.querySelector('[data-store-source-info] .mk-src-flag')?.textContent?.trim(),
      cards: document.querySelectorAll('[data-store-source-page] .mk-card').length,
      badges: document.querySelectorAll('[data-store-source-page] [data-market-source-badge]').length,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }))
    check('来源页:标题是来源名、只亮这一项、标「未经审核」、列出目录条目', srcPage.title === '图片 Skills 大全' && srcPage.active.join() === '图片 Skills 大全'
      && srcPage.flag === '未经 Forsion 审核' && srcPage.cards === 6 && srcPage.badges === 0 && srcPage.overflow <= 0, JSON.stringify(srcPage))
    await page.mouse.move(1350, 880)
    await page.screenshot({ path: SHOTS.source, fullPage: true })
    await page.locator('[data-store-source-page] .mk-card-title', { hasText: '海报排版' }).click()
    await page.locator('[data-store-source-trust]').waitFor()
    const srcDetail = await page.evaluate(() => ({
      tabs: [...document.querySelectorAll('.mk-detail-tabs button')].map((el) => el.textContent?.trim()),
      facts: [...document.querySelectorAll('.mk-facts dt')].map((el) => el.textContent?.trim()),
    }))
    check('来源条目的详情:没有评论页,写明来源与来源地址', srcDetail.tabs.length === 2 && srcDetail.facts.includes('安装来源') && srcDetail.facts.includes('来源地址'), JSON.stringify(srcDetail))
    await page.locator('.mk-detail-actions .mk-wide-btn').first().click()
    await page.locator('[data-store-source-confirm-install]').waitFor()
    const confirmText = await page.locator('[data-store-source-confirm-install]').textContent()
    check('未信任来源的第一次安装先在操作区原地确认,点名来源', /图片 Skills 大全/.test(confirmText || '') && /不会自己运行代码/.test(confirmText || ''), (confirmText || '').slice(0, 80))
    await page.mouse.move(1350, 880)
    await page.screenshot({ path: SHOTS.sourceConfirm, fullPage: true })
    await page.locator('[data-store-source-install]').click()
    const srcInstalled = await page.locator('.mk-detail-actions [data-market-uninstall]').waitFor({ timeout: 5000 }).then(() => true, () => false)
    check('确认后装上,操作区换成卸载', srcInstalled && await page.locator('[data-store-source-confirm-install]').count() === 0)
    await page.locator('.mk-detail-back').click()
    await page.locator('[data-store-source-page] .mk-card-title', { hasText: '电商主图' }).click()
    await page.locator('[data-store-source-trust]').waitFor()
    await page.locator('.mk-detail-actions .mk-wide-btn').first().click()
    const trustedDirect = await page.locator('.mk-detail-actions [data-market-uninstall]').waitFor({ timeout: 5000 }).then(() => true, () => false)
    check('同一来源信任后,文字类条目直接装', trustedDirect && await page.locator('[data-store-source-confirm-install]').count() === 0)
    await page.locator('.mk-detail-back').click()
    await page.locator('[data-store-source-page] .mk-card-title', { hasText: '取色板' }).click()
    await page.locator('[data-store-source-trust]').waitFor()
    await page.locator('.mk-detail-actions .mk-wide-btn').first().click()
    const codeConfirm = await page.locator('[data-store-source-confirm-install]').waitFor({ timeout: 3000 }).then(() => page.locator('[data-store-source-confirm-install]').textContent(), () => '')
    check('会运行代码的条目每次首装都要确认:插件写权限那一行 + 来源没经过审核,不叠旧的代码警告', /完整权限/.test(codeConfirm || '') && /没经过 Forsion 审核/.test(codeConfirm || '') && !/可能在 Forsion 里运行代码/.test(codeConfirm || '') && !/第一次/.test(codeConfirm || ''), (codeConfirm || '').slice(0, 80))
    await page.mouse.move(1350, 880)
    await page.screenshot({ path: SHOTS.sourceCodeConfirm, fullPage: true })
    const modeBefore = await page.evaluate(() => { const m = document.documentElement.dataset.mode ?? null; document.documentElement.classList.add('dark'); document.documentElement.dataset.mode = 'dark'; return m })
    await page.evaluate(() => document.getAnimations().forEach((a) => a.finish()))
    await page.screenshot({ path: SHOTS.sourceCodeConfirmDark, fullPage: true })
    await page.evaluate((m) => { document.documentElement.classList.remove('dark'); if (m === null) delete document.documentElement.dataset.mode; else document.documentElement.dataset.mode = m }, modeBefore)
    await page.locator('[data-store-source-confirm-install] .btn:not(.primary)').click()
    await page.locator('.mk-detail-back').click()
    // 添加来源:停手后读一次目录再给预览;认不出 / 暂不支持的地址直接说清
    await page.locator('[data-store-source-add]').click()
    const addInput = page.locator('.mk-src-pop input')
    await addInput.fill('git.forsion.net/acme/private')
    const gitErr = await page.locator('.mk-src-pop .mk-src-probe.is-error').waitFor({ timeout: 3000 }).then(() => page.locator('.mk-src-pop .mk-src-probe.is-error').textContent(), () => '')
    check('添加来源:没登录时 Forsion Git 地址说要登录,并给登录按钮', /登录 Forsion 账号/.test(gitErr || '') && await page.locator('.mk-src-pop [data-store-source-signin-btn]').count() === 1
      && await page.locator('[data-store-source-confirm]').isDisabled(), gitErr || '')
    await page.screenshot({ path: SHOTS.sourceAddSignin, fullPage: true })
    await addInput.fill('github.com/pixel-lab/icons')
    await page.locator('[data-store-source-probe]').waitFor({ timeout: 3000 })
    await page.screenshot({ path: SHOTS.sourceAdd, fullPage: true })
    await page.locator('[data-store-source-confirm]').click()
    const added = await page.waitForFunction(() => [...document.querySelectorAll('[data-store-sources] [data-store-source]')].some((el) => el.textContent?.trim() === 'icons'), null, { timeout: 4000 }).then(() => true, () => false)
    check('添加后来源进左栏', added && await page.locator('.mk-src-pop').count() === 0)
    // Forsion Git 私有仓:没登录时来源页是登录引导(不是红字报错);点登录后读出条目。剧本见 marketHarnessBridge 的 SRC_GIT。
    await page.locator('[data-store-source="3c3c3c3c"]').click()
    const signinCard = await page.locator('[data-store-source-signin]').waitFor({ timeout: 3000 }).then(() => page.locator('[data-store-source-signin]').textContent(), () => '')
    check('Forsion Git 来源没登录:给登录引导卡和登录按钮', /登录后才能看这个来源/.test(signinCard || '') && await page.locator('[data-store-source-signin] [data-store-source-signin-btn]').count() === 1
      && await page.locator('[data-store-source-page] .mk-state-card').count() === 1, signinCard || '')
    await page.mouse.move(1350, 880)
    await page.screenshot({ path: SHOTS.sourceSignin, fullPage: true })
    await page.locator('[data-store-source-signin] [data-store-source-signin-btn]').click()
    const gitCards = await page.locator('[data-store-source-page] .mk-card-title', { hasText: '周报' }).waitFor({ timeout: 4000 }).then(() => true, () => false)
    check('点登录后读出 Forsion Git 来源的条目', gitCards && await page.locator('[data-store-source-signin]').count() === 0)
    // 登录后,读不到的仓库说「没有读权限」,不再给登录按钮
    await page.locator('[data-store-source-add]').click()
    await page.locator('.mk-src-pop input').fill('git.forsion.net/acme/private')
    const noAccess = await page.locator('.mk-src-pop .mk-src-probe.is-error').waitFor({ timeout: 3000 }).then(() => page.locator('.mk-src-pop .mk-src-probe.is-error').textContent(), () => '')
    check('登录后读不到的 Forsion Git 仓库:说没有读权限', /没有读权限/.test(noAccess || '') && await page.locator('.mk-src-pop [data-store-source-signin-btn]').count() === 0, noAccess || '')
    await page.keyboard.press('Escape')
    await page.locator('.settings-nav-list button', { hasText: '商店首页' }).click()
    await page.locator('.mk-list-row').first().waitFor({ state: 'visible' })

    const search = page.locator('.mk-search input')
    await search.fill('敲公式太慢')
    const everyday = await page.locator('.mk-card-title', { hasText: 'LaTeX Suite' }).waitFor({ timeout: 3000 }).then(() => page.locator('.mk-grid .mk-card').count(), () => 0)
    check('日常说法也搜得到(条目里没有这几个字)', everyday === 1, String(everyday))
    await search.fill('LaTeX')
    await page.locator('.mk-card-title', { hasText: 'LaTeX Suite' }).waitFor()
    check('搜索会收敛到匹配商品', await page.locator('.mk-grid .mk-card').count() === 1)
    await page.locator('.mk-card-title', { hasText: 'LaTeX Suite' }).click()
    await page.locator('.mk-detail-sidebar').waitFor()
    check('详情页显示来源、版本与上架审核说明', await page.locator('.mk-facts').isVisible() && await page.locator('.mk-trust-row').isVisible())
    check('详情页顶部提供安装操作', await page.locator('.mk-detail-hero .mk-detail-actions .mk-wide-btn').count() >= 1)
    const detailUi = await page.evaluate(() => ({ uninstall: document.querySelector('.mk-detail-actions [data-market-uninstall]')?.textContent?.trim() ?? null, readme: !!document.querySelector('.mk-readme.md-body') }))
    check('详情页「卸载」写成文字按钮，README 套正文排版', detailUi.uninstall === '卸载' && detailUi.readme, JSON.stringify(detailUi))
    await page.screenshot({ path: SHOTS.detail, fullPage: true })

    await page.locator('.mk-detail-back').click()
    await page.locator('.settings-nav-list button', { hasText: '已安装' }).click()
    await page.locator('.mk-grid').waitFor()
    // 商店 2 项 + 来源装的 2 项(海报排版 / 电商主图)+ 来源已移除的 1 项
    const inst = await page.evaluate(() => ({
      count: document.querySelectorAll('.mk-grid .mk-card').length,
      badges: [...document.querySelectorAll('.mk-grid [data-market-source-badge]')].map((el) => el.textContent?.trim()),
      gone: [...document.querySelectorAll('.mk-grid .mk-pub.is-removed')].map((el) => el.textContent?.trim()),
    }))
    check('已安装区只列出本机已有的商店内容(含来源装的)', inst.count === 5, JSON.stringify(inst))
    check('已安装区里来源装的条目标出来源(未审核),来源移除的写明', inst.badges.filter((x) => x === '图片 Skills 大全 · 未审核').length === 2 && inst.gone.join() === '来源已移除', JSON.stringify(inst))

    // 卸载(2026-08-25):此前商店只有「重新安装」,装错/不想要的东西没有出口。
    // ⚠️ 卸载走 window.confirm,Playwright 不接管 dialog 会一直挂着 —— 这条断言最初就是这么卡住的。
    await page.screenshot({ path: SHOTS.installed, fullPage: true })
    page.on('dialog', (d) => { void d.accept() })
    const beforeCount = await page.locator('.mk-grid .mk-card').count()
    check('已安装卡上有卸载按钮', await page.locator(`.mk-grid .mk-card button[aria-label="卸载"]`).count() === beforeCount)
    await page.locator('.mk-grid .mk-card button[aria-label="卸载"]').first().click()
    await page.waitForFunction((n) => document.querySelectorAll('.mk-grid .mk-card').length === n - 1, beforeCount - 0, { timeout: 5000 })
    check('卸载后该项从已安装区消失', await page.locator('.mk-grid .mk-card').count() === beforeCount - 1)

    // 内置 skills.sh 收录(2026-11-23 方案 B,docs/ToBeImproved/商店技能来源方案_2026-11-23):技能分类「全部」按来源分区,
    // 收录技能标 skills.sh、角上是 skills.sh 的安装数;详情第三种信任状态 + 适配说明;带脚本 / 审计警告的逐个确认,前置一起装。
    // 剧本见 marketHarnessBridge 的 shItems(framecraft 9 个脚本 + Snyk 中风险,trailmap 带前置 quiz-me,漫画分镜包里多 1 个脚本)。
    const installedSlugs = () => page.evaluate(async () => (await window.tangu.marketInstalled()).skill.map((x) => x.slug))
    const waitInstalled = async (slug) => { for (let i = 0; i < 40; i++) { if ((await installedSlugs()).includes(slug)) return true; await page.waitForTimeout(150) } return false }
    await page.getByRole('button', { name: '技能', exact: true }).click()
    await page.locator('[data-market-section="25aae625"] .mk-grid').waitFor({ timeout: 6000 })
    const sk = await page.evaluate(() => ({
      sections: [...document.querySelectorAll('[data-market-section]')].map((el) => el.getAttribute('data-market-section')),
      chips: [...document.querySelectorAll('[data-market-source-chip]')].map((el) => el.textContent?.trim()),
      shCards: document.querySelectorAll('[data-market-section="25aae625"] .mk-card').length,
      more: document.querySelector('[data-market-section-more="25aae625"]')?.textContent?.trim(),
      pub: [...document.querySelectorAll('[data-market-section="25aae625"] [data-market-source-badge]')].map((el) => el.textContent?.trim()),
      forsionPub: [...document.querySelectorAll('[data-market-section="forsion"] [data-market-source-badge]')].map((el) => el.textContent?.trim()),
      count: document.querySelector('[data-market-section="25aae625"] .mk-count')?.getAttribute('title'),
      tiers: [...document.querySelectorAll('[data-market-section="25aae625"] [data-market-tier]')].map((el) => el.textContent?.trim()),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }))
    check('技能「全部」按来源分区:Forsion 在前,再 skills.sh,再用户来源', sk.sections[0] === 'forsion' && sk.sections[1] === '25aae625' && sk.sections.includes('0a1b2c3d') && sk.chips[0].startsWith('全部'), JSON.stringify({ sections: sk.sections, chips: sk.chips }))
    check('skills.sh 分区只摆前 6 张,其余在「查看全部」里', sk.shCards === 6 && /9/.test(sk.more || ''), `${sk.shCards} · ${sk.more}`)
    check('作者旁标签:收录的标 skills.sh,Forsion 的标官方 / 开发者', sk.pub.length === 6 && sk.pub.every((x) => x === 'skills.sh') && sk.forsionPub.includes('Forsion 官方') && sk.forsionPub.includes('Forsion 开发者'), JSON.stringify({ pub: sk.pub, forsion: sk.forsionPub }))
    check('角上的数写明是 skills.sh 统计的安装数', /skills\.sh/.test(sk.count || ''), String(sk.count))
    check('类型旁写要求(命令行工具 / API Key)', sk.tiers.includes('需要命令行工具'), sk.tiers.join(' / '))
    check('分区页没有横向溢出', sk.overflow <= 0, `${sk.overflow}px`)
    await page.mouse.move(1350, 880)
    await page.screenshot({ path: SHOTS.skillSections, fullPage: true })
    await page.locator('[data-market-source-chip="25aae625"]').click()
    const only = await page.locator('.mk-grid .mk-card').count()
    check('点 skills.sh 筛选只看收录的那 9 项', only === 9 && await page.locator('[data-market-section]').count() === 0, String(only))
    await page.locator('.mk-grid .mk-card-title', { hasText: 'trailmap' }).click()
    await page.locator('[data-store-collected-trust]').waitFor()
    const wf = await page.evaluate(() => ({
      tabs: [...document.querySelectorAll('.mk-detail-tabs button')].map((el) => el.textContent?.trim()),
      trust: document.querySelector('[data-store-collected-trust] strong')?.textContent?.trim(),
      facts: [...document.querySelectorAll('.mk-facts dt')].map((el) => el.textContent?.trim()),
      link: document.querySelector('[data-market-skillssh-link]')?.getAttribute('href'),
      btn: document.querySelector('.mk-detail-actions [data-market-install]')?.textContent?.trim(),
      byline: document.querySelector('.mk-detail-byline')?.textContent?.trim(),
    }))
    check('收录技能的详情:第三种信任状态、审计 / 许可 / 锁定提交 / 文件、去 skills.sh 看', wf.trust === 'Forsion 收录 · 未经人工审核' && ['安全审计', '许可', '锁定提交', '文件'].every((f) => wf.facts.includes(f)) && /^https:\/\/skills\.sh\//.test(wf.link || ''), JSON.stringify(wf))
    check('详情署名写 skills.sh 统计的安装数', /skills\.sh/.test(wf.byline || '') && /万次安装/.test(wf.byline || ''), String(wf.byline))
    check('带前置的安装按钮写明连同前置', /连同 1 个前置/.test(wf.btn || ''), String(wf.btn))
    await page.locator('[data-market-detail-tab="adapt"]').click()
    const adapt = await page.evaluate(() => ({ rows: document.querySelectorAll('[data-market-adapt] tbody tr').length, note: document.querySelector('[data-market-adapt] pre')?.textContent || '', prereq: document.querySelector('[data-market-adapt] .mk-tags')?.textContent || '' }))
    check('「适配说明」页签列出逐行对应、前置与 Tangu 读的说明', adapt.rows === 4 && /Tangu/.test(adapt.note) && adapt.prereq.includes('quiz-me'), JSON.stringify(adapt))
    await page.screenshot({ path: SHOTS.skillDetail, fullPage: true })
    await page.locator('.mk-detail-actions [data-market-install]').first().click()
    check('装 trailmap 连同前置 quiz-me 一起装上(没脚本不问)', await waitInstalled('src-25aae625-trailmap') && (await installedSlugs()).includes('src-25aae625-quiz-me') && await page.locator('[data-store-source-confirm-install]').count() === 0)
    await page.locator('.mk-detail-back').click()
    await page.locator('.mk-grid .mk-card-title', { hasText: 'framecraft' }).click()
    await page.locator('[data-store-collected-trust]').waitFor()
    await page.locator('.mk-detail-actions [data-market-install]').first().click()
    const hfText = await page.locator('[data-store-source-confirm-install]').waitFor({ timeout: 3000 }).then(() => page.locator('[data-store-source-confirm-install]').textContent(), () => '')
    check('带脚本、审计有警告的收录技能逐个确认:写明脚本数与审计', /带 9 个脚本/.test(hfText || '') && /Snyk 评为中风险/.test(hfText || '') && /仍然安装/.test(hfText || ''), (hfText || '').slice(0, 120))
    await page.screenshot({ path: SHOTS.skillConfirm, fullPage: true })
    await page.locator('[data-store-source-install]').click()
    check('确认后装上', await waitInstalled('src-25aae625-framecraft'))
    await page.locator('.mk-detail-back').click()
    // 目录没写、主进程在包里数出来的脚本(用户来源):先装,被拒后按数出来的在侧栏再问一次
    await page.locator('[data-market-source-chip="0a1b2c3d"]').click()
    await page.locator('.mk-grid .mk-card-title', { hasText: '漫画分镜' }).click()
    await page.locator('[data-store-source-trust]').waitFor()
    await page.locator('.mk-detail-actions [data-market-install]').first().click()
    const sbText = await page.locator('[data-store-source-confirm-install]').waitFor({ timeout: 3000 }).then(() => page.locator('[data-store-source-confirm-install]').textContent(), () => '')
    check('主进程数出目录没写的脚本:拒装并在侧栏按数出来的再问', /带 1 个脚本/.test(sbText || '') && !(await installedSlugs()).includes('src-0a1b2c3d-storyboard'), (sbText || '').slice(0, 120))
    await page.locator('[data-store-source-install]').click()
    check('确认后装上(带着确认的数目)', await waitInstalled('src-0a1b2c3d-storyboard'))
    await page.locator('.mk-detail-back').click()
    await page.locator('[data-market-source-chip="all"]').click()
    await page.locator('.mk-search input').fill('pdf')
    const hits = await page.locator('.mk-grid .mk-card-title').allTextContents()
    check('搜索把收录的技能一起搜出来', hits.includes('pdf'), hits.join(' / '))
    await page.locator('.mk-search input').fill('')

    // 安装反馈(2026-09-21 用户实报:中国用户点 GitHub 插件「安装」只转圈、失败也不吭声)。市场住在浮窗 /
    // 覆盖层里,全局通知在那儿不渲染 → 进度与失败都必须由市场自己画。剧本见 marketHarnessBridge 的 calendar-tools / mindmap。
    await page.locator('.settings-nav-list button', { hasText: '商店首页' }).click()
    await page.locator('.mk-list-row').first().waitFor({ state: 'visible' })
    const footBtn = (name) => page.locator('.mk-card', { hasText: name }).first().locator('.mk-card-foot button').first()
    const labelSeen = (text) => page.waitForFunction((t) => [...document.querySelectorAll('.mk-card-foot button, .mk-detail-actions [data-market-install]')].some((b) => b.textContent?.includes(t)), text, { timeout: 4000 }).then(() => true, () => false)
    await footBtn('Calendar Tools').click()
    // 带代码的插件:列表卡点安装先展开确认块,权限那一行在视口内,确认前没有发出安装
    const calConfirm = page.locator('[data-market-code-confirm="calendar-tools"]')
    await calConfirm.waitFor({ timeout: 3000 }).catch(() => {})
    const calGate = await page.evaluate(() => {
      const r = document.querySelector('[data-market-code-confirm="calendar-tools"] [data-market-permission-note]')?.getBoundingClientRect()
      return { inView: !!r && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight, sent: (window.__marketInstallCalls || []).includes('calendar-tools') }
    })
    check('带代码的插件列表卡点安装:权限那一行在视口内,确认前没发出安装', calGate.inView && !calGate.sent, JSON.stringify(calGate))
    await calConfirm.locator('[data-store-source-install]').click()
    check('安装中按钮显示正在试第几个下载地址', await labelSeen('连接中 2/4'))
    await page.locator('.mk-notice.is-error').waitFor({ timeout: 4000 })
    const fail = await page.evaluate(() => {
      const n = document.querySelector('.mk-notice.is-error')
      const r = n.getBoundingClientRect()
      return { text: n.textContent || '', inView: r.top >= 0 && r.bottom <= innerHeight, role: n.getAttribute('role') }
    })
    check('安装失败在商店内出提示条且在视野内', fail.inView && fail.role === 'alert', JSON.stringify({ inView: fail.inView, role: fail.role }))
    check('失败提示点名条目并列出各地址原因', fail.text.includes('Calendar Tools') && fail.text.includes('github.com: timeout') && fail.text.includes('gh-proxy.com: not a zip'), fail.text.slice(0, 120))
    check('失败提示剥掉了 Electron 的 IPC 包装前缀', !fail.text.includes('Error invoking remote method'))
    check('GitHub 源失败附带网络指引', fail.text.includes('使用中国大陆镜像源'))
    await page.locator('.mk-detail-back').click()
    await page.locator('.mk-list-row').first().waitFor({ state: 'visible' })
    check('失败后按钮变为「重试」', (await footBtn('Calendar Tools').getAttribute('data-install-state')) === 'failed' && (await footBtn('Calendar Tools').textContent()).includes('重试'))
    await page.screenshot({ path: SHOTS.installFail })
    await page.locator('.mk-notice-close').click()
    check('提示条可手动关闭', await page.locator('.mk-notice').count() === 0)

    // 并发:先点 Mindmap(约 1.35s 成功)再点 Calendar Tools 重试(约 0.9s 失败)——先结束的那个不能清掉另一个的「安装中」,
    // 后到的「已安装」也不能把失败原因顶掉。
    // 同一拍里点两下:Playwright 的第二次 click 要等元素「稳定」,第一个按钮的文案一变整排就重排,那一等可能拖过 Mindmap 装完 → 断言测的就不是并发了。
    await page.evaluate(() => {
      const btn = (name) => [...document.querySelectorAll('.mk-card')].find((c) => c.querySelector('.mk-card-title')?.textContent === name)?.querySelector('.mk-card-foot button')
      btn('Mindmap').click()
      btn('Calendar Tools').click()
    })
    const overlap = await page.waitForFunction(() => {
      if (!document.querySelector('.mk-notice.is-error')) return false
      return document.querySelector('[data-market-install="mindmap"]')?.getAttribute('data-install-state') || 'idle'
    }, null, { timeout: 4000 })
    const state = await overlap.jsonValue()
    check('一项失败时另一项仍显示安装中', ['resolve', 'download', 'install'].includes(state), state)
    await page.locator('[data-list-id="mindmap"] .mk-list-installed').waitFor({ timeout: 5000 })
    check('后完成的成功提示没有顶掉失败提示', await page.locator('.mk-notice.is-error').count() === 1)
    await page.locator('.mk-notice-close').click()

    await page.locator('[data-list-id="mindmap"] .mk-card-title').click()
    await page.locator('.mk-detail-actions [data-market-install="mindmap"]').click()
    await page.locator('.mk-detail-back').click()
    check('下载中显示已收字节(无总长时)', await labelSeen('已下载 340 KB'))
    await page.locator('.mk-notice:not(.is-error)').waitFor({ timeout: 4000 })
    check('安装成功在商店内出提示条', (await page.locator('.mk-notice').textContent()).includes('Mindmap'))
    await page.locator('.mk-list-row').first().waitFor({ state: 'visible' })
    await page.waitForFunction(() => !document.querySelector('.mk-notice'), null, { timeout: 6000 }).catch(() => {})
    check('成功提示数秒后自动收起', await page.locator('.mk-notice').count() === 0)

    await page.evaluate(() => {
      document.documentElement.classList.add('dark')
      document.documentElement.dataset.mode = 'dark'
      document.body.offsetHeight
      document.getAnimations().forEach((animation) => animation.finish())
    })
    await page.screenshot({ path: SHOTS.dark, fullPage: true })
    const dark = await page.evaluate(() => {
      const rgb = (value) => (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number)
      const surface = el => {
        while (el && getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)') el = el.parentElement
        return el ? getComputedStyle(el).backgroundColor : 'rgb(255,255,255)'
      }
      const lum = (value) => rgb(value).map((n) => n / 255).map((n) => n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0)
      const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
      const card = document.querySelector('.mk-card')
      const title = getComputedStyle(card.querySelector('.mk-card-title'))
      return { bg: surface(card), text: title.color, titleContrast: contrast(surface(card), title.color), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }
    })
    check('暗色态商品标题与底色不同', dark.bg !== dark.text, `${dark.bg} / ${dark.text}`)
    check('暗色商品标题对比度达到 WCAG AA', dark.titleContrast >= 4.5, dark.titleContrast.toFixed(2))
    check('暗色态没有横向溢出', dark.overflow <= 0, `${dark.overflow}px`)
    // 英文界面(改名与归并都要成对):⚠️ 钉语言只能走 newPage({ locale }),launch 的 --lang 对浏览器台架无效。
    const en = await browser.newPage({ locale: 'en-US', viewport: { width: 1360, height: 900 }, deviceScaleFactor: 1 })
    en.on('console', (message) => { if (message.type() === 'error') errors.push(`[en] ${message.text()}`) })
    en.on('pageerror', (error) => errors.push(`[en] ${error.message}`))
    await en.goto(`${ORIGIN}/market-harness.html`, { waitUntil: 'networkidle' })
    await en.locator('.mk-list-row').first().waitFor({ state: 'visible' })
    const enNav = await en.evaluate(() => ({
      brand: document.querySelector('.mk-nav-brand strong')?.textContent?.trim(),
      labels: [...document.querySelectorAll('.settings-nav-list button')].map((button) => button.textContent?.trim()),
    }))
    check('英文界面的名字是 Store', enNav.brand === 'Store', String(enNav.brand))
    check('英文导航同样没有独立的 Agents / Spaces 分类', enNav.labels.includes('Skills') && enNav.labels.includes('Plugins')
      && !enNav.labels.includes('Agents') && !enNav.labels.includes('Spaces'), enNav.labels.join(' / '))
    await en.getByRole('button', { name: 'Plugins', exact: true }).click()
    await en.locator('.mk-grid').waitFor()
    const enPlugins = await en.evaluate(() => ({
      names: [...document.querySelectorAll('.mk-grid .mk-card-title')].map((el) => el.textContent?.trim()),
      kinds: [...new Set([...document.querySelectorAll('.mk-grid .mk-card-eyeline span:first-child')].map((el) => el.textContent?.trim()))].sort(),
      subtitle: document.querySelector('.mk-title-subtitle')?.textContent?.trim() || '',
      chrome: [document.querySelector('.settings-nav')?.textContent, document.querySelector('.settings-main-head')?.textContent, ...[...document.querySelectorAll('.mk-card-eyeline, .mk-card-foot button')].map((el) => el.textContent)].join(' '),
    }))
    check('英文「Plugins」分类下也列出 agent / space 条目', enPlugins.names.includes('Research Companion') && enPlugins.names.includes('Longform Writing') && enPlugins.names.length === 5, enPlugins.names.join(' / '))
    check('英文卡片类型字样与说明成对', enPlugins.kinds.join() === 'Agent,Plugin,Space' && /Spaces and Agents/.test(enPlugins.subtitle), `${enPlugins.kinds.join()} | ${enPlugins.subtitle}`)
    check('英文界面的导航、标题区与卡片按钮不含汉字', !/[\u4e00-\u9fff]/.test(enPlugins.chrome), (enPlugins.chrome.match(/[\u4e00-\u9fff]+/g) || []).slice(0, 5).join(' / '))
    const enBadge = await en.locator('[data-market-entitlement="calendar-tools"]').textContent()
    check('英文权益标记成对', enBadge?.trim() === 'Requires Forsion Business', enBadge || '')
    await en.screenshot({ path: SHOTS.pluginsEn, fullPage: true })
    await en.close()

    await installNoticeAndReview(browser, errors)
    await forYou(browser, errors)

    check('页面运行无 console/page error', errors.length === 0, errors.slice(0, 3).join(' ; '))

    for (const file of Object.values(SHOTS)) console.log(`SHOT  ${file}`)
  } finally {
    if (browser) await browser.close()
    vite.kill('SIGTERM')
  }
  const bad = results.filter((item) => !item.ok)
  console.log(`\n${results.length - bad.length}/${results.length} 通过`)
  process.exit(bad.length ? 1 : 0)
}

/** 「为你推荐」和推荐设置:引擎那组接口由这里扮演,状态真的会变。 */
async function forYou(browser, errors) {
  const REASONS = { mindmap: '你常把散开的笔记理成结构', 'research-agent': '你在整理几篇论文', 'writing-space': '你在写一篇长文', 'glass-theme': '你常读到很晚', 'source-check': '你找过核对引用的工具' }
  const open = async (viewport, mode, missing = false, canTurnOn = true) => {
    const engine = { on: true, canTurnOn, picks: Object.entries(REASONS).map(([id, reason]) => ({ id, reason })), madeAt: Date.now() - 86_400_000, making: false, model: 'fake/model', dismissed: [] }
    const p = await browser.newPage({ locale: 'zh-CN', viewport, deviceScaleFactor: 1 })
    p.on('console', (message) => { if (message.type() === 'error' && !missing) errors.push(`[for-you] ${message.text()}`) })
    p.on('pageerror', (error) => errors.push(`[for-you] ${error.message}`))
    await p.route(/:8787\/agent\/store\//, async (route) => {
      const url = new URL(route.request().url()), body = route.request().postDataJSON?.() ?? {}
      if (missing) return route.fulfill({ status: 404, json: { detail: 'Not Found' } })
      if (url.pathname.endsWith('/suggestions')) { engine.on = body.on; return route.fulfill({ json: { on: engine.on } }) }
      if (url.pathname.endsWith('/refresh')) { engine.picks = engine.picks.slice(1); engine.madeAt = Date.now(); return route.fulfill({ json: { outcome: 'made' } }) }
      const id = /dismissed\/(.+)$/.exec(url.pathname)?.[1]
      if (id) { engine.dismissed = body.dismissed ? [id, ...engine.dismissed] : engine.dismissed.filter((x) => x !== id); return route.fulfill({ json: { dismissed: engine.dismissed } }) }
      return route.fulfill({ json: engine.on ? engine : { ...engine, picks: [] } })
    })
    if (mode === 'dark') await p.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { document.documentElement.classList.add('dark'); document.documentElement.dataset.mode = 'dark' }) })
    await p.goto(`${ORIGIN}/market-harness.html`, { waitUntil: 'networkidle' })
    await p.locator('.mk-list-row').first().waitFor({ state: 'visible' })
    return p
  }
  const settle = (p) => p.evaluate(() => document.getAnimations().forEach((a) => a.finish()))
  const state = (p) => p.evaluate(() => {
    const seen = (el) => el.getBoundingClientRect().height > 0
    const group = [...document.querySelectorAll('[data-for-you] .mk-card')].filter(seen).map((el) => el.dataset.listId)
    return { group, rest: [...document.querySelectorAll('.mk-discover .mk-card')].filter(seen).map((el) => el.dataset.listId).filter((id) => !group.includes(id)), heads: [...document.querySelectorAll('.mk-for-you-head h2')].map((el) => el.textContent),
      why: document.querySelector('[data-for-you-why]')?.textContent, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }
  })
  const p = await open({ width: 1360, height: 900 })
  await settle(p)
  let s = await state(p)
  check('首页顶上「为你推荐」最多四个,写理由;下面「全部」不重复列', s.group.join() === 'mindmap,research-agent,writing-space,glass-theme' && s.rest.length === 4 && s.heads.join() === '为你推荐,全部' && s.why === REASONS.mindmap, JSON.stringify(s))
  await p.locator('[data-for-you] .mk-card').nth(1).hover()
  await p.waitForTimeout(250)
  check('鼠标移上去才露出「不感兴趣」', await p.evaluate(() => [...document.querySelectorAll('.mk-not-interested')].map((el) => getComputedStyle(el).display !== 'none').join()) === 'false,true,false,false')
  await p.screenshot({ path: SHOTS.forYou })
  await p.locator('[data-for-you-dismiss="research-agent"]').click()
  await p.locator('[data-panel-notice]').waitFor()
  s = await state(p)
  check('点了不感兴趣:离开这一组、下一个补上,底下仍找得到', s.group.join() === 'mindmap,writing-space,glass-theme,source-check' && s.rest.includes('research-agent'), JSON.stringify(s))
  await p.locator('.mk-notice-action').click()
  await p.locator('[data-for-you-dismiss="research-agent"]').waitFor({ state: 'attached' })
  check('能撤销', (await state(p)).group[1] === 'research-agent')
  await p.locator('[data-market-order="popular"]').click()
  const popular = (await state(p)).group.length
  await p.locator('[data-market-order="recommended"]').click()
  await p.locator('.mk-search input').fill('笔记')
  const searching = (await state(p)).group.length
  await p.locator('.mk-search input').fill('')
  check('选热门、搜索时收起,回来还在', popular === 0 && searching === 0 && (await state(p)).group.length === 4, `${popular}/${searching}`)
  await p.locator('[data-for-you] [data-list-id="mindmap"]').hover()
  await p.locator('[data-for-you-dismiss="mindmap"]').click()
  await p.locator('[data-for-you] [data-for-you-settings], .mk-for-you-head [data-for-you-settings]').first().click()
  const dialog = p.locator('[data-for-you-dialog]')
  await dialog.waitFor()
  await settle(p)
  const text = await dialog.innerText()
  check('推荐设置写明发哪四类、发给谁、什么不发', ['fake/model', '对话标题', '文件类型', '没找到的需求', '已安装的插件', '对话正文、笔记内容、电脑历史'].every((x) => text.includes(x)), text.slice(0, 200))
  check('不感兴趣的列在里面,能恢复', await dialog.locator('[data-for-you-restore="mindmap"]').count() === 1)
  await p.screenshot({ path: SHOTS.forYouSettings })
  await dialog.locator('[data-for-you-restore="mindmap"]').click()
  await dialog.locator('[data-for-you-restore]').waitFor({ state: 'detached' })
  await dialog.locator('[data-for-you-remake]').click()
  await p.waitForFunction(() => document.querySelector('[data-for-you] .mk-card')?.dataset.listId === 'research-agent')
  check('立即重算:名单换成新的', true)
  await dialog.locator('[data-for-you-switch]').click()
  await p.waitForFunction(() => !document.querySelector('[data-for-you]'))
  await dialog.locator('[data-for-you-switch]').click()
  await p.locator('[data-for-you]').waitFor()
  check('重新打开:原来的名单当场回来', (await state(p)).group[0] === 'research-agent')
  await dialog.locator('[data-for-you-switch]').click()
  await p.waitForFunction(() => !document.querySelector('[data-for-you]'))
  await p.keyboard.press('Escape')
  await p.locator('.mk-refine').click()
  check('关掉推荐:整组不出现,筛选里仍能打开推荐设置', await p.locator('.mk-filter-chip[data-for-you-settings]').count() === 1)
  await p.close()

  const dark = await open({ width: 1360, height: 900 }, 'dark')
  await settle(dark); await dark.screenshot({ path: SHOTS.forYouDark }); await dark.close()
  const phone = await open({ width: 390, height: 844 }, 'light', false, false)
  await settle(phone)
  s = await state(phone)
  check('单列最多三个,第四个回到「全部」,不横向溢出', s.group.length === 3 && s.rest.length === 5 && s.overflow <= 0, JSON.stringify(s))
  await phone.screenshot({ path: SHOTS.forYouPhone })
  await phone.locator('.mk-for-you-head [data-for-you-settings]').click()
  const there = phone.locator('[data-for-you-dialog]'); await there.waitFor()
  await there.locator('[data-for-you-switch]').click()
  await phone.waitForFunction(() => !document.querySelector('[data-for-you]'))
  check('从别的设备只能关:关掉后开关不能点,写明去哪里打开', await there.locator('[data-for-you-switch]').isDisabled() && (await there.innerText()).includes('请在那台电脑的商店里打开'))
  await phone.close()
  const old = await open({ width: 1360, height: 900 }, 'light', true)
  await old.locator('.mk-refine').click()
  check('引擎没有这项能力:首页和以前一样,也没有推荐设置', (await state(old)).group.length === 0 && await old.locator('[data-for-you-settings]').count() === 0 && await old.locator('.mk-list-row').count() === 8)
  await old.close()
}

/** 安装卡说明插件权限 + 商店审核标(?review 夹具):亮 / 暗各截详情、列表、未审核条目;?mobile 截手机布局的详情。 */
async function installNoticeAndReview(browser, errors) {
  const open = async (query, viewport, mode) => {
    const p = await browser.newPage({ locale: 'zh-CN', viewport, deviceScaleFactor: 1 })
    p.on('console', (message) => { if (message.type() === 'error') errors.push(`[review] ${message.text()}`) })
    p.on('pageerror', (error) => errors.push(`[review] ${error.message}`))
    if (mode === 'dark') await p.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { document.documentElement.classList.add('dark'); document.documentElement.dataset.mode = 'dark' }) })
    await p.goto(`${ORIGIN}/market-harness.html?${query}`, { waitUntil: 'networkidle' })
    await p.locator('.mk-list-row').first().waitFor({ state: 'visible' })
    return p
  }
  const settle = (p) => p.evaluate(() => document.getAnimations().forEach((a) => a.finish()))
  for (const mode of ['light', 'dark']) {
    const p = await open('review', { width: 1360, height: 900 }, mode)
    await p.getByRole('button', { name: '插件', exact: true }).click()
    await p.locator('.mk-grid').waitFor()
    const marks = await p.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-market-review-id]')].map((el) => [el.getAttribute('data-market-review-id'), el.getAttribute('data-market-review')])))
    if (mode === 'light') check('列表卡露出审核标:reviewed:false 标未审核,其余标已审核', marks['calendar-tools'] === 'unreviewed' && marks['latex-suite'] === 'reviewed' && marks.mindmap === 'reviewed', JSON.stringify(marks))
    await settle(p); await p.screenshot({ path: shot(`review-list-${mode}`), fullPage: true })
    // 列表卡点安装:带代码的插件先打开详情、展开确认块,权限那一行在屏幕上,没有直接装
    await p.locator('[data-list-id="latex-suite"] [data-market-install]').click()
    await p.locator('[data-market-code-confirm="latex-suite"]').waitFor({ timeout: 3000 }).catch(() => {})
    const confirm = await p.evaluate(() => {
      const note = document.querySelector('[data-market-code-confirm="latex-suite"] [data-market-permission-note]')
      const r = note?.getBoundingClientRect()
      return {
        text: note?.textContent || '',
        inView: !!r && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight,
        installing: (window.__marketInstallCalls || []).includes('latex-suite'),
      }
    })
    if (mode === 'light') check('列表卡点安装带代码的首方插件:先展开确认块,写明完整权限的那一行在视口内,确认前没发出安装', /完整权限/.test(confirm.text) && /读写你电脑上的文件/.test(confirm.text) && confirm.inView && !confirm.installing, JSON.stringify(confirm).slice(0, 120))
    await p.mouse.move(1350, 880); await settle(p)
    await p.screenshot({ path: shot(`official-plugin-confirm-${mode}`), fullPage: true })
    await p.locator('[data-market-code-confirm="latex-suite"] .btn:not(.primary)').click()
    const detail = await p.evaluate(() => ({ note: document.querySelector('.mk-detail-actions [data-market-permission-note="latex-suite"]')?.textContent || '', trust: document.querySelector('.mk-trust-row')?.getAttribute('data-market-review') }))
    if (mode === 'light') check('取消后详情操作区常显权限那一行,信任行是已审核', /完整权限/.test(detail.note) && detail.trust === 'reviewed', JSON.stringify(detail).slice(0, 120))
    await p.mouse.move(1350, 880); await settle(p)
    await p.screenshot({ path: shot(`official-plugin-detail-${mode}`), fullPage: true })
    await p.locator('.mk-detail-back').click()
    await p.locator('[data-list-id="calendar-tools"] .mk-card-title').click()
    await p.locator('.mk-detail-hero').waitFor()
    const unreviewed = await p.evaluate(() => ({ trust: document.querySelector('.mk-trust-row')?.getAttribute('data-market-review'), text: document.querySelector('.mk-trust-row strong')?.textContent }))
    if (mode === 'light') check('reviewed:false 的条目详情信任行改标未审核', unreviewed.trust === 'unreviewed' && unreviewed.text === '未审核', JSON.stringify(unreviewed))
    await p.mouse.move(1350, 880); await settle(p)
    await p.screenshot({ path: shot(`unreviewed-detail-${mode}`), fullPage: true })
    await p.close()
  }
  const m = await open('review&mobile', { width: 390, height: 844 }, 'light')
  await m.getByRole('button', { name: '插件', exact: true }).click().catch(() => {})
  await m.locator('[data-list-id="latex-suite"] .mk-card-title').click()
  await m.locator('.mk-detail-hero').waitFor()
  const mobileNote = await m.locator('[data-market-permission-note="latex-suite"]').textContent().catch(() => '')
  check('手机布局的详情用手机那句(用你的账号操作)', /用你的账号操作/.test(mobileNote || '') && !/电脑上的文件/.test(mobileNote || ''), mobileNote || '')
  await settle(m); await m.screenshot({ path: shot('mobile-official-plugin-detail-light'), fullPage: true })
  await m.close()
}

main().catch((error) => { console.error(error); process.exit(1) })
