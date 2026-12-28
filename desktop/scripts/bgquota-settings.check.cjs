/**
 * 设置 › Agent › 卜算子(「后台额度」区块)+ 设置 › AI › 记忆(12-05 史官退场第 2 步):真组件 + 生产 CSS,Chromium 里点一遍
 * (桩引擎 + 桩账号额度,不连后端)。
 * Run: node scripts/e2e-editor.cjs --check=bgquota-settings --shot   (worktree 里加 HARNESS_URL=http://localhost:5199/harness.html)
 * 卜算子设置(?group= 分四组):后台额度说明与「不计入后台额度」提示、「也负责记忆补记 · 去设置」、运行日志;设备页(?remote,P1-K10b)只读一张状态卡。
 * 记忆页:本机四块的行与顺序、即时保存只发 memory 键、依赖项灰掉不藏、模型格跟随卜算子并贴后台额度、三行「管理」的去处;
 * 云端只画云端做得到的几行;还没升级的云端网关按旧开关读并补发 historian 键;设备页只读;窄栏不横向溢出;--shot 出亮 / 暗 / 青色 / 英文图。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { chromium } = require('playwright-core')

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  const dirs = fs.readdirSync(root).filter((d) => d.startsWith('chromium-')).sort().reverse()
  for (const d of dirs) {
    for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
      const file = path.join(root, d, 'chrome-mac-arm64', app)
      if (fs.existsSync(file)) return file
    }
  }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE 环境变量')
}

let checks = 0
function check(name, ok, detail) {
  if (!ok) throw new Error(`${name}: ${JSON.stringify(detail)}`)
  checks++
  console.log(`PASS ${name}`)
}

async function main() {
  const base = new URL(process.env.HARNESS_URL || 'http://localhost:5173/harness.html')
  base.pathname = '/bgquota-harness.html'
  const shot = process.argv.some((arg) => arg.startsWith('--shot'))
  const out = path.join(os.tmpdir(), 'forsion-bgquota-settings')
  fs.mkdirSync(out, { recursive: true })
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 900, height: 1100 } })
  const harness = () => page.evaluate(() => window.__bgHarness)
  const open = async (query = '') => {
    await page.goto(base.toString() + query)
    await page.locator(query.includes('group=') ? '.special-agent-content' : '.special-bgquota').waitFor()
  }

  // ══ 卜算子页(原「后台 Agent」子页) ══
  await open()
  await page.waitForTimeout(400)
  check('卜算子页:没有史官卡、没有两卡切换', await page.locator('#special-historian-tab').count() === 0 && await page.locator('.special-agent-nav').count() === 0
    && !(await page.locator('.special-agents').textContent()).includes('史官'))
  const block = page.locator('.special-bgquota')
  const text = await block.textContent()
  // 2026-09-28:剩余量、「用 AI 额度继续」开关与转入挪进「Forsion 云端 → 额度与积分」(Extend 画的页,测试在 Extend 仓);这里只留说明 + 跳转
  check('后台额度说明写清计入模型与「含卜算子的补记、摘要、整理」,并指向额度与积分', text.includes('Luna Lite') && text.includes('额度与积分') && text.includes('所有 Super Agent（含卜算子的补记、摘要、整理）'), text)
  check('跟随云端时不提示「别的模型」', !text.includes('不计入后台额度'))
  check('账号级那几样(剩余 / 开关 / 转入)已不在卜算子页', await block.locator('[role="switch"]').count() === 0 && !text.includes('+10%') && !/剩余 \d/.test(text))
  if (shot) await block.screenshot({ path: path.join(out, 'bgquota-light.png') })
  await block.getByRole('button', { name: '打开额度与积分' }).click()
  check('「打开额度与积分」跳到 Forsion 云端 → 额度与积分', (await harness()).opened.includes('forsion/fx:forsion-extend:quota'), (await harness()).opened)
  if (shot) { await page.waitForTimeout(250); await page.locator('.special-agent-content').screenshot({ path: path.join(out, 'muse-page-light.png') }) }
  for (const off of [false, true]) {
    await open('?group=activity' + (off ? '&museoff' : ''))
    const fillLink = page.locator('[data-special-fillin]')
    const fillText = await fillLink.textContent()
    check(off ? '卜算子关了:那一行写明补记照跑' : '「也负责记忆补记」,开关和轮数在 设置 › 记忆', fillText.includes('也负责记忆补记') && fillText.includes('设置 › 记忆') && fillText.includes('卜算子关着也照跑') === off, fillText)
    await fillLink.getByRole('button', { name: '去设置' }).click()
    check('「去设置」跳到 设置 › 记忆', (await harness()).opened.includes('memory'))
  }

  // 开关类设置走草稿 + 保存栏:没改动时没有保存栏,保存只发改过的 muse 键
  await open('?group=activity')
  check('没改动时没有保存栏', await page.locator('.special-save').count() === 0)
  await page.locator('.special-agent-content').getByRole('switch').first().click()
  await page.locator('.special-save .btn.primary').click()
  await page.locator('.special-save').waitFor({ state: 'detached' })
  const saved = (await harness()).posts
  check('保存只发 muse 段里改过的键', JSON.stringify(saved) === '[{"muse":{"chatStarters":false}}]', saved)

  // 后台管理的项:原位换成带锁的只读值,没管的照常能改
  const rows = () => page.locator('[data-managed-field]').evaluateAll((all) => all.map((n) => n.textContent))
  for (const [query, lang] of [['', 'zh'], ['&dark&lang=en&w=375', 'en']]) {
    await open('?managed=all' + query)
    const heart = page.locator('[data-managed-field="heartbeat"]').filter({ hasText: lang === 'zh' ? '跟随云端，每小时一次' : 'Hourly (cloud)' })
    await heart.waitFor()
    check(`后台管理的三项带锁只读（${lang}）`, JSON.stringify(await rows()) === JSON.stringify(lang === 'zh'
      ? ['心跳频率跟随云端，每小时一次', '运行时段（本机时间）全天', '缓存续期跟随云端'] : ['FrequencyHourly (cloud)', 'Active hours (device local time)All day', 'RefreshCloud']) &&
      await page.locator('[data-choice], .special-agent-content input').count() === 0 && await page.locator('[data-managed-field] svg').count() === 3, await rows())
    check(`说明写清由谁管理、原设置还在（${lang}）`, (await page.locator('[data-muse-managed]').textContent()).includes(lang === 'zh' ? '你原来的设置还留着' : 'Your own settings are kept'))
    check(`带锁的行不挤出（${lang}）`, await page.locator('.special-agents').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    if (shot) await page.screenshot({ path: path.join(out, `managed-${lang}.png`) })
  }
  await open('?managed=hours')
  check('只管运行时段时,心跳和续缓存照常能改', JSON.stringify(await rows()) === '["运行时段（本机时间）22:00 至 6:00"]' && await page.locator('[data-choice="fixed"]').isEnabled(), await rows())
  await open('?managed=unreadable')
  check('读不到时三项都锁,说明定时运行已停', (await rows()).length === 3 && (await rows()).every((x) => x.endsWith('读不到')) && (await page.locator('[data-muse-managed]').textContent()).includes('定时运行已停'), await rows())

  // 续缓存:在「心跳」组,点了就存
  const cache = page.locator('[data-setting-anchor="muse-cache-keepalive"]')
  const pressed = () => cache.locator('[data-choice][aria-pressed="true"]').getAttribute('data-choice')
  await open()
  check('旧配置默认不续缓存,没有间隔输入框', await pressed() === 'off' && await cache.getByRole('spinbutton').count() === 0)
  await cache.locator('[data-choice="manual"]').click()
  const interval = cache.getByRole('spinbutton')
  await interval.waitFor()
  check('打开后间隔缺省 20 分钟', await interval.inputValue() === '20')
  const saveInterval = async (value, hint) => {
    await interval.fill(value)
    await interval.press('Enter')
    await cache.getByText(hint).waitFor() // 说明文字随保存结果一起换,等到它才算存完
  }
  await saveInterval('120', /已暂停/)
  check('间隔不短于心跳时说明暂停原因', (await cache.textContent()).includes('已暂停'))
  await saveInterval('7', /固定前缀/)
  const cachePosts = (await harness()).posts
  check('续缓存只保存方式和间隔', !(await cache.textContent()).includes('已暂停') &&
    JSON.stringify(cachePosts) === '[{"muse":{"cacheMode":"manual"}},{"muse":{"cacheKeepaliveMinutes":120,"cacheMode":"manual"}},{"muse":{"cacheKeepaliveMinutes":7,"cacheMode":"manual"}}]', cachePosts)
  for (const en of [false, true]) {
    await open(en ? '?lang=en&dark&w=375' : '')
    const help = await cache.textContent()
    check(en ? '英文窄屏:续缓存说明写明前缀和费用,不挤出' : '续缓存说明写明前缀和费用', help.includes(en ? 'stable prefix' : '固定前缀') && help.includes(en ? 'cost' : '计费') && await cache.evaluate((el) => el.scrollWidth <= el.clientWidth), help)
    if (shot) await cache.screenshot({ path: path.join(out, en ? 'muse-cache-en.png' : 'muse-cache-zh.png') })
  }
  await open('?legacy')
  await cache.locator('[data-choice="manual"]').click()
  await page.locator('.special-save').getByText(/更新引擎/).waitFor({ timeout: 3500 })
  check('旧引擎不认续缓存:提示更新引擎,选项不假装已生效', await pressed() === 'off')


  for (const en of [false, true]) {
    await open('?group=records' + (en ? '&lang=en&dark&w=375' : ''))
    const panel = page.locator('[data-muse-log]')
    await panel.locator('summary').first().click()
    const log = panel.locator('.muse-log')
    await log.locator('details').first().locator('summary').click()
    await log.evaluate(el => el.scrollIntoView({ block: 'center' }))
    const rates = await log.locator('tbody tr:first-child td:last-child').allTextContents()
    check('运行日志按可计输入加权，区分零命中和未报告', rates.join() === '60.0%,90.0%,0.0%,—', rates)
    await page.waitForTimeout(250)
    check('日志显示当轮设置、续缓存命中，窄屏不挤出页面', (await log.innerText()).includes('97.5%') &&
      (await log.innerText()).includes(en ? 'Refresh every 20 min' : '每 20 分钟续缓存') &&
      await panel.evaluate(el => el.scrollWidth <= el.clientWidth), [await log.innerText(), await panel.evaluate(el => [el.scrollWidth, el.clientWidth])])
    if (shot) { await page.waitForTimeout(240); await panel.screenshot({ path: path.join(out, en ? 'muse-log-en.png' : 'muse-log-zh.png') }) }
  }
  await page.goto(base.toString() + '?page=activity')
  await page.getByRole('button', { name: 'Muse 运行日志' }).click()
  await page.getByRole('button', { name: '刷新' }).click()
  await page.locator('.muse-log details').first().waitFor()
  await page.getByRole('button', { name: '应用活动' }).click()
  check('活动日志可以往返 Muse 页', await page.locator('input').isVisible())
  await open('?group=records&empty')
  await page.locator('[data-muse-log] summary').click()
  await page.locator('.muse-log').getByText(/还没有 Muse/).waitFor()
  await open('?group=records&legacy')
  await page.locator('[data-muse-log] summary').click()
  await page.locator('.muse-log').getByText(/无法读取日志/).waitFor()

  await open('?other')
  check('卜算子显式选了别的模型 → 提示会走 AI 额度', (await page.locator('.special-bgquota').textContent()).includes('卜算子 当前用的是 Opus 5.5，不计入后台额度'))
  await open('?super')
  await page.locator('.special-bgquota-warn').waitFor()
  check('一个 Super Agent 用了别的云端模型 → 写出 agent 和模型', (await page.locator('.special-bgquota-warn').allTextContents()).join('|') === '行香子 当前用的是 Opus 5.5，不计入后台额度，会消耗 AI 额度。')
  if (shot) await page.locator('.special-bgquota').screenshot({ path: path.join(out, 'bgquota-other-one.png') })
  await open('?other&super')
  await page.locator('.special-bgquota-warn').getByText('行香子').waitFor()
  if (shot) await page.locator('.special-bgquota').screenshot({ path: path.join(out, 'bgquota-other-many.png') })
  check('多个 Super Agent 用了别的云端模型 → 合成一条,自己接的模型不列', (await page.locator('.special-bgquota-warn').allTextContents()).join('|') === '这些 Super Agent 当前用的模型不计入后台额度，会消耗 AI 额度：卜算子（Opus 5.5）、行香子（Opus 5.5）。')
  // 本机「设置 → 模型 → 后台任务」那格选了别的:卜算子跟随时落到它(引擎 resolveBackgroundModelId 同一顺序),提示说的是同一个模型
  await open('?localbg=m-direct')
  check('自己接的 Key 不说「不计入后台额度 / 扣 AI 额度」', !(await page.locator('.special-bgquota').textContent()).includes('不计入后台额度'))
  await open('?localbg=m-pro')
  check('本机后台槽是别的 Forsion 模型:提示它不计入后台额度', (await page.locator('.special-bgquota').textContent()).includes('卜算子 当前用的是 Opus 5.5，不计入后台额度'))

  await page.setViewportSize({ width: 420, height: 1100 })
  const narrow = await page.locator('.special-bgquota').evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { left: r.left, right: r.right, viewport: innerWidth, scroll: document.documentElement.scrollWidth }
  })
  check('窄栏不横向溢出', narrow.left >= 0 && narrow.right <= narrow.viewport && narrow.scroll <= narrow.viewport, narrow)
  if (shot) await page.locator('.special-bgquota').screenshot({ path: path.join(out, 'bgquota-narrow.png') })

  // ── 云端引擎(web/安卓):没有卜算子,只一句说明 + 去 设置 › 记忆 ──
  await page.setViewportSize({ width: 900, height: 1100 })
  await page.goto(base.toString() + '?cloud')
  await page.locator('.special-agents').waitFor()
  await page.waitForTimeout(300)
  const cloudText = await page.locator('.special-agents').textContent()
  check('云端卜算子页:只一句「云端没有卜算子」,没有编辑器', cloudText.includes('云端没有卜算子') && await page.locator('.special-editor').count() === 0 && await page.locator('textarea').count() === 0, cloudText)

  // ── 设备页(远程来源):引擎只回开关摘要 + remote:true(P1-K10b)──
  await page.goto(base.toString() + '?remote')
  await page.locator('.special-agent-status').first().waitFor()
  const remoteText = await page.locator('.special-agents').textContent()
  check('远程:只读说明 + 卜算子一张开关卡', remoteText.includes('只能在运行它的那台电脑上设置') && await page.locator('.special-agent-status').count() === 1, remoteText)
  const states = await page.locator('.special-agent-status i').evaluateAll((els) => els.map((e) => `${e.textContent}|${e.className}`))
  check('远程:开关状态照真值(卜算子关闭)', states[0] === '关闭|', states)
  check('远程:没有编辑器、保存栏、可点控件', await page.locator('.special-editor').count() === 0 && await page.locator('.special-save').count() === 0 && await page.locator('.special-agents button, .special-agents textarea, .special-agents input').count() === 0)
  const card = await page.locator('.special-agent-status').evaluate((e) => { const cs = getComputedStyle(e); return { cursor: cs.cursor, display: cs.display } })
  check('远程:状态卡不显示可点', card.display === 'flex' && card.cursor !== 'pointer', card)
  await page.setViewportSize({ width: 420, height: 1100 })
  const remoteNarrow = await page.locator('.special-agent-status').evaluate((e) => ({ right: e.getBoundingClientRect().right, viewport: innerWidth, scroll: document.documentElement.scrollWidth }))
  check('远程:窄栏不横向溢出', remoteNarrow.right <= remoteNarrow.viewport && remoteNarrow.scroll <= remoteNarrow.viewport, remoteNarrow)
  if (shot) await page.locator('.special-agents').screenshot({ path: path.join(out, 'special-remote-narrow.png') })
  await page.setViewportSize({ width: 900, height: 1100 })
  await page.goto(base.toString() + '?remote&dark&lang=en')
  await page.locator('.special-agent-status').first().waitFor()
  check('远程:英文界面同一句说明', (await page.locator('.special-agents').textContent()).includes('can only be set up on the computer it runs on'))

  // ══ 设置 › AI › 记忆 ══
  const openMemory = async (query = '') => {
    await page.goto(base.toString() + '?page=memory' + query)
    await page.locator('[data-memory-settings], .memory-settings, [data-setting-anchor]').first().waitFor()
    await page.waitForTimeout(300)
  }
  const anchors = () => page.locator('[data-setting-anchor]').evaluateAll((els) => els.map((e) => e.getAttribute('data-setting-anchor')))
  const row = (anchor) => page.locator(`[data-setting-anchor="${anchor}"]`)
  const sw = (anchor) => row(anchor).locator('[role="switch"]')
  const lastPost = async () => (await harness()).posts.at(-1)
  await page.setViewportSize({ width: 728, height: 1600 })
  await openMemory('&project')
  check('记忆页(本机):四块、按方案的行与顺序', JSON.stringify(await anchors()) === JSON.stringify([
    'memory-chat', 'memory-remember', 'memory-past-sessions',
    'memory-yours', 'memory-portrait', 'memory-agents', 'memory-projects',
    'memory-fill', 'memory-fillin', 'memory-harness', 'memory-rounds', 'memory-tidy', 'memory-model', 'memory-fallback',
    'memory-titles', 'memory-title', 'memory-emoji', 'memory-summary', 'memory-title-follows',
  ]), await anchors())
  const panelTitles = await page.locator('.settings-panel--parts').evaluateAll((els) => els.map((e) => e.querySelector('h3, .settings-panel-title, strong')?.textContent?.trim() || ''))
  check('记忆页:四块标题', panelTitles.join('|') === '对话里|你的记忆|卜算子补记|会话标题与摘要', panelTitles)
  const modelRow = row('memory-model')
  check('「用的模型」跟随卜算子 · Luna Lite,贴后台额度,只读', (await modelRow.textContent()).includes('跟随卜算子 · Luna Lite') && await modelRow.locator('[data-bgq-tag]').count() === 1 && await modelRow.locator('.model-select-btn').count() === 0, await modelRow.textContent())
  const tipText = await modelRow.locator('[data-bgq-tag]').getAttribute('title')
  check('后台额度标签的提示写「Super Agent(含卜算子的补记、摘要、整理)和自动化」', (tipText || '').includes('Super Agent（含卜算子的补记、摘要、整理）和自动化'), tipText)
  check('随对话更新标题缺省关', await sw('memory-title-follows').getAttribute('aria-checked') === 'false')
  if (shot) {
    await page.locator('.settings-sub--memory').screenshot({ path: path.join(out, 'memory-light.png') })
  }
  // 即时保存:只发 memory 的那一项
  await sw('memory-remember').click()
  await page.waitForTimeout(200)
  check('关「让 Agent 记住你」:只发 {memory:{remember:false}}', JSON.stringify(await lastPost()) === '{"memory":{"remember":false}}', await lastPost())
  check('记住你关了:补记 / 工作方法 / 自动整理灰掉不藏,说明写要先打开什么', await sw('memory-fillin').isDisabled() && await sw('memory-harness').isDisabled() && await sw('memory-tidy').isDisabled()
    && (await row('memory-fillin').textContent()).includes('要先打开「让 Agent 记住你」'))
  check('轮数是补记和摘要共用的:不跟着灰', await row('memory-rounds').getByRole('button', { name: '增加' }).isEnabled())
  await sw('memory-remember').click()
  await page.waitForTimeout(200)
  await row('memory-rounds').getByRole('button', { name: '增加' }).click()
  await page.waitForTimeout(200)
  check('步进器 +1:发 {memory:{everyRounds:4}},摘要说明跟着写「每 4 轮」', JSON.stringify(await lastPost()) === '{"memory":{"everyRounds":4}}' && (await row('memory-summary').textContent()).includes('每 4 轮'), await lastPost())
  await sw('memory-summary').click()
  await page.waitForTimeout(200)
  check('关摘要:随对话更新标题灰掉、写要先打开摘要', await sw('memory-title-follows').isDisabled() && (await row('memory-title-follows').textContent()).includes('要先打开「写会话摘要」'))
  check('记忆页的保存从不带 historian 键', (await harness()).posts.every((p) => !('historian' in p)), (await harness()).posts)
  for (const [anchor, to] of [['memory-portrait', 'portrait'], ['memory-agents', 'agent-memory'], ['memory-projects', 'project:/Users/me/Projects/demo'], ['memory-model', 'muse']]) {
    await row(anchor).getByRole('button').first().click()
    check(`「${anchor}」的按钮去 ${to}`, (await harness()).opened.at(-1) === to, (await harness()).opened)
  }
  await openMemory()
  check('没有当前项目:项目记忆那行只说在哪管理,不给按钮', await row('memory-projects').getByRole('button').count() === 0 && (await row('memory-projects').textContent()).includes('项目详情 › 设置'))
  await openMemory('&museoff&other')
  check('卜算子关着:补记那行写明照跑', (await row('memory-fillin').textContent()).includes('卜算子关着也照跑'))
  check('卜算子选了别的模型:跟随卜算子 · Opus 5.5,不贴后台额度', (await row('memory-model').textContent()).includes('跟随卜算子 · Opus 5.5') && await row('memory-model').locator('[data-bgq-tag]').count() === 0)
  await page.setViewportSize({ width: 420, height: 1400 })
  await openMemory('&project')
  const memNarrow = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth, over: [...document.querySelectorAll('.settings-sub--memory *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5).length }))
  check('记忆页窄栏不横向溢出', memNarrow.scroll <= memNarrow.viewport && memNarrow.over === 0, memNarrow)
  if (shot) await page.locator('.settings-sub--memory').screenshot({ path: path.join(out, 'memory-narrow.png') })
  await page.setViewportSize({ width: 728, height: 1600 })

  // 云端(新网关):只画云端做得到的几行;模型格可选;说明写 AI 额度
  await openMemory('&cloud')
  check('记忆页(云端):只有 Agent 记忆、补记、轮数、模型、标题、图标', JSON.stringify(await anchors()) === JSON.stringify(['memory-yours', 'memory-agents', 'memory-fill', 'memory-fillin', 'memory-rounds', 'memory-model', 'memory-titles', 'memory-title', 'memory-emoji']), await anchors())
  const cloudPage = await page.locator('.settings-sub--memory').textContent()
  check('云端:块名叫「记忆补记」,写明计入 AI 额度、不写后台额度', cloudPage.includes('记忆补记') && !cloudPage.includes('卜算子补记') && cloudPage.includes('计入你的 AI 额度') && !cloudPage.includes('后台额度'), cloudPage)
  check('云端:模型格是可选的选择器', await row('memory-model').locator('.model-select-btn').count() === 1)
  await sw('memory-title').click()
  await page.waitForTimeout(200)
  check('云端(新网关):关第一轮起标题只发 memory 键', JSON.stringify(await lastPost()) === '{"memory":{"autoTitle":false}}', await lastPost())
  if (shot) await page.locator('.settings-sub--memory').screenshot({ path: path.join(out, 'memory-cloud.png') })
  // 云端(还没升级的网关):按旧的史官开关读;补发它认得的 historian 键
  await openMemory('&cloud&legacy')
  check('旧网关:按旧史官开关读(开着 → 补记和标题都开)', await sw('memory-fillin').getAttribute('aria-checked') === 'true' && await sw('memory-title').getAttribute('aria-checked') === 'true')
  await row('memory-rounds').getByRole('button', { name: '增加' }).click()
  await page.waitForTimeout(200)
  check('旧网关:改轮数同时发 historian.everyRounds', JSON.stringify(await lastPost()) === '{"memory":{"everyRounds":6},"historian":{"everyRounds":6}}', await lastPost())
  // 设备页(远程来源):整页一句只读说明
  await page.goto(base.toString() + '?page=memory&remote')
  await page.getByText('记忆设置只能在运行 Agent 的那台电脑上改', { exact: false }).waitFor()
  check('记忆页(设备页):只读一句,没有开关', await page.locator('[role="switch"]').count() === 0)

  if (shot) {
    for (const [name, q] of [['memory-dark', '&dark&project'], ['memory-teal', '&skin=teal&project'], ['memory-dark-en', '&dark&lang=en&project']]) {
      await openMemory(q)
      await page.locator('.settings-sub--memory').screenshot({ path: path.join(out, `${name}.png`) })
    }
    await page.setViewportSize({ width: 900, height: 1100 })
    await open('?dark&lang=en')
    await page.locator('.special-bgquota').screenshot({ path: path.join(out, 'bgquota-dark-en.png') })
    console.log(`SHOT ${out}`)
  }
  await browser.close()
  console.log(`${checks}/${checks} passed`)
}

main().catch((error) => { console.error(error); process.exit(1) })
