/**
 * 输入框上下文环详情弹层(ContextUsagePop,09-26 对标 Claude 的 Context window 面板):真组件 + 真 composer2.css,真 Chromium。
 * 钉:头部「已用 / 窗口 tokens(%)」、分段条的段数与总宽、分项口径(系统段 → 历史 → 余数=工具与本轮)、
 * 展开详情、自动压缩线、压缩按钮、登录后才有的今日 / 本周额度(已用百分比 + 重置时间 + 预警色)、
 * 英文界面无汉字、定宽无横向溢出;zh/en × 亮/暗展开截图各一张(自己看)。
 * 跑:npm run check:ctxusage   (worktree 里设 HARNESS_URL 指到另一个端口)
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

const SHOT = process.argv.includes('--shot')
const OUT = process.env.CTXUSAGE_OUT || path.join(os.tmpdir(), 'ctxusage')

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const base = new URL(process.env.HARNESS_URL || 'http://localhost:5173/harness.html')
  base.pathname = '/ctxusage-harness.html'
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  const open = async (params, locale = 'zh-CN') => {
    const page = await browser.newPage({ locale, viewport: { width: 520, height: 720 }, deviceScaleFactor: 2 })
    page.on('pageerror', (e) => console.error('pageerror:', e.message))
    const url = new URL(base)
    url.search = params
    await page.goto(url.toString())
    await page.locator('.t2c-cu-head').waitFor()
    return page
  }
  const info = (page) => page.evaluate(() => {
    const pop = document.querySelector('.t2c-ctxring-pop')
    const bar = pop.querySelector(':scope > .t2c-cu-bar')
    const segs = [...bar.children].map((s) => s.getBoundingClientRect().width)
    return {
      text: pop.innerText,
      width: pop.getBoundingClientRect().width,
      overflowX: pop.scrollWidth - pop.clientWidth,
      barWidth: bar.getBoundingClientRect().width,
      segs,
      buffer: !!bar.querySelector('.t2c-cu-buffer'),
      limits: [...pop.querySelectorAll('.t2c-cu-limit')].map((r) => ({ key: r.dataset.limit, text: r.innerText, warn: !!r.querySelector('.t2c-cu-bar[data-warn]') })),
    }
  })

  // ── 中文 · 亮 ──
  let page = await open('')
  await page.waitForSelector('.t2c-cu-limit')
  let s = await info(page)
  check('头部:117.6k / 272k tokens (43%)', /上下文窗口/.test(s.text) && /117\.6k \/ 272k tokens \(43%\)/.test(s.text), s.text.slice(0, 80))
  check('分段条:6 段分项 + 右端自动压缩预留', s.segs.length === 7 && s.buffer, s.segs)
  const used = s.segs.slice(0, 6).reduce((a, b) => a + b, 0)
  check('分项总宽 ≈ 43% 条宽(按真实占用切,不按估算和)', Math.abs(used / s.barWidth - 117600 / 272000) < 0.03, { used, bar: s.barWidth })
  check('自动压缩线:还剩 138k 触发(255.6k,94%)', /还剩 138k 触发自动压缩（255\.6k，94%）/.test(s.text), s.text)
  check('定宽 300 无横向溢出', Math.round(s.width) === 300 && s.overflowX <= 0, s)
  check('额度区:今日已用 12% + 小时倒计时', s.limits[0]?.key === 'daily' && /已用 12%/.test(s.limits[0].text) && /小时 \d+ 分钟后重置/.test(s.limits[0].text) && !s.limits[0].warn, s.limits)
  check('额度区:本周已用 92% + 重置时间 + 预警色', s.limits[1]?.key === 'weekly' && /已用 92%/.test(s.limits[1].text) && /重置/.test(s.limits[1].text) && s.limits[1].warn, s.limits)
  check('未展开时不列分项', !/工具与本轮/.test(s.text))
  check('收起态箭头朝右(没被进度环的 rotate(-90deg) 带歪)', await page.locator('.t2c-cu-chev').evaluate((el) => getComputedStyle(el).transform === 'none'))
  if (SHOT) await page.locator('.t2c-ctxring-pop').screenshot({ path: path.join(OUT, 'zh-light-collapsed.png') })
  await page.locator('.t2c-cu-head').click()
  s = await info(page)
  check('展开:历史 38 条 61k / 工具与本轮 34.2k(余数)/ 系统提示 11.6k', /历史消息（38 条）\s*61k/.test(s.text) && /工具与本轮\s*34\.2k/.test(s.text) && /系统提示\s*11\.6k/.test(s.text), s.text)
  check('展开:多段分组列子项、单段不重复', /基础指引\/契约\s*~5\.4k/.test(s.text) && !/技能目录/.test(s.text), s.text)
  check('展开:预留 / 剩余 / 窗口来源 / 指令文件', /自动压缩预留/.test(s.text) && /剩余可用/.test(s.text) && /按模型族推断/.test(s.text) && /app\/AGENTS\.md/.test(s.text), s.text)
  check('展开后仍无横向溢出', s.overflowX <= 0, s.overflowX)
  const legend = await page.locator('.t2c-cu-legend').evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }))
  check('720 高窗口下分项列表不用滚就能看到「剩余可用」', legend.sh <= legend.ch + 1, legend)
  if (SHOT) await page.locator('.t2c-ctxring-pop').screenshot({ path: path.join(OUT, 'zh-light.png') })
  await page.locator('.t2c-ctxring-compact').click()
  check('压缩按钮点得到', await page.evaluate(() => window.__compacted === 1))
  await page.close()

  // ── 中文 · 暗 ──
  page = await open('dark')
  await page.waitForSelector('.t2c-cu-limit')
  await page.locator('.t2c-cu-head').click()
  if (SHOT) await page.locator('.t2c-ctxring-pop').screenshot({ path: path.join(OUT, 'zh-dark.png') })
  await page.close()

  // ── English · light / dark ──
  for (const mode of ['', 'dark']) {
    page = await open(`lang=en${mode ? '&dark' : ''}`, 'en-US')
    await page.waitForSelector('.t2c-cu-limit')
    await page.locator('.t2c-cu-head').click()
    s = await info(page)
    check(`英文${mode ? '暗' : '亮'}:无汉字`, !/[一-鿿]/.test(s.text), s.text)
    check(`英文${mode ? '暗' : '亮'}:Context window / until auto-compact / % used / Resets`, /Context window/.test(s.text) && /138k until auto-compact \(255\.6k, 94%\)/.test(s.text) && /12% used/.test(s.text) && /Resets in \d+ hr \d+ min/.test(s.text) && /Tools & this run/.test(s.text), s.text)
    check(`英文${mode ? '暗' : '亮'}:无横向溢出`, s.overflowX <= 0, s.overflowX)
    if (SHOT) await page.locator('.t2c-ctxring-pop').screenshot({ path: path.join(OUT, `en-${mode || 'light'}.png`) })
    await page.close()
  }

  // ── 直连模型:列该来源的额度 / 余额,不列 Forsion 托管额度 ──
  for (const lang of ['zh', 'en']) {
    page = await open(`direct=codex${lang === 'en' ? '&lang=en' : ''}`, lang === 'en' ? 'en-US' : 'zh-CN')
    await page.waitForSelector('.t2c-cu-limit')
    s = await info(page)
    const zh = lang === 'zh'
    check(`直连 codex(${lang}):标题是 codex 的额度、没有 Forsion 额度`, (zh ? /codex 额度/ : /codex usage limits/).test(s.text) && !/Forsion/.test(s.text), s.text)
    check(`直连 codex(${lang}):5 小时已用 38% + 倒计时,本周已用 91% + 预警色`,
      s.limits[0]?.key === 'w18000' && (zh ? /5 小时[\s\S]*小时 \d+ 分钟后重置[\s\S]*已用 38%/ : /5 hours[\s\S]*Resets in 2 hr \d+ min[\s\S]*38% used/).test(s.limits[0].text) && !s.limits[0].warn
      && s.limits[1]?.key === 'w604800' && (zh ? /本周[\s\S]*重置[\s\S]*已用 91%/ : /This week[\s\S]*Resets[\s\S]*91% used/).test(s.limits[1].text) && s.limits[1].warn, s.limits)
    if (!zh) check('直连 codex(en):无汉字', !/[一-鿿]/.test(s.text), s.text)
    check(`直连 codex(${lang}):无横向溢出`, s.overflowX <= 0, s.overflowX)
    if (SHOT) await page.locator('.t2c-ctxring-pop').screenshot({ path: path.join(OUT, `direct-codex-${lang}.png`) })
    await page.close()
  }
  page = await open('direct=deepseek&dark')
  await page.waitForSelector('.t2c-cu-limit')
  s = await info(page)
  check('直连 deepseek:余额 ¥42.18、没有进度条', s.limits.length === 1 && s.limits[0].key === 'balance' && /余额[\s\S]*¥42\.18/.test(s.limits[0].text) && !(await page.locator('.t2c-cu-limit .t2c-cu-bar').count()), s.limits)
  if (SHOT) await page.locator('.t2c-ctxring-pop').screenshot({ path: path.join(OUT, 'direct-deepseek-dark.png') })
  await page.close()
  page = await open('direct=none')
  await page.waitForTimeout(400)
  s = await info(page)
  check('直连但来源查不到:额度区整块不显示(也不回退成 Forsion 额度)', s.limits.length === 0 && !/额度/.test(s.text), s.text)
  await page.close()

  // ── genesis-2:毛玻璃开着时弹层读 --surface-menu / --surface-blur 变成磨砂,看一眼别被盖花 ──
  if (SHOT) {
    page = await open('theme=genesis-2')
    await page.waitForSelector('.t2c-cu-limit')
    await page.locator('.t2c-cu-head').click()
    await page.locator('.t2c-ctxring-pop').screenshot({ path: path.join(OUT, 'genesis2-light.png') })
    await page.close()
  }

  // ── 边界 ──
  page = await open('noinfo')
  await page.waitForSelector('.t2c-cu-limit')
  s = await info(page)
  check('还没跑过 run:单段「已用」、无预留、无压缩线', s.segs.length === 1 && !s.buffer && !/自动压缩/.test(s.text), s)
  await page.close()

  page = await open('logout')
  await page.waitForTimeout(400)
  s = await info(page)
  check('未登录:没有额度区', s.limits.length === 0 && !/Forsion 额度/.test(s.text), s.text)
  await page.close()

  page = await open('unlimited&capped')
  await page.waitForSelector('.t2c-cu-limit')
  s = await info(page)
  // 11-20 用户定:不限的那档整行不画,积分跟在额度后面
  check('今日不限:今日那行不画、本周照常、不出现「不限」', s.limits[0]?.key === 'weekly' && !s.limits.some((l) => l.key === 'daily') && !/不限/.test(s.text), s.limits)
  check('积分:跟在额度后面、千分位、无条', s.limits.at(-1)?.key === 'points' && /积分[\s\S]*1,280/.test(s.limits.at(-1).text) && !s.limits.at(-1).warn, s.limits)
  if (SHOT) await page.locator('.t2c-ctxring-pop').screenshot({ path: path.join(OUT, 'zh-unlimited-points.png') })
  check('封顶说明不藏进详情(ctxlimit T7 依赖)', /模型最大 1M，默认只用到 272k/.test(s.text), s.text)
  await page.close()

  // Codex:A 直接切到 B —— A 的额度当场清掉(不等 B 回来),B 回来后显示 B 的
  page = await open('')
  await page.waitForSelector('.t2c-cu-limit')
  await page.evaluate(() => window.__ctxu.switchAccount())
  await page.waitForTimeout(80)
  const mid = await page.locator('.t2c-cu-limit').count()
  await page.waitForSelector('.t2c-cu-limit')
  s = await info(page)
  check('切换账号:旧账号额度当场清掉,新账号的回来后才显示', mid === 0 && /已用 50%/.test(s.limits[0].text) && /已用 10%/.test(s.limits[1].text), { mid, limits: s.limits })
  await page.close()

  // Codex:占用超出登记窗口 —— 头部写真实占用、封顶 100%,图例加起来不超过 100%
  page = await open('over')
  await page.locator('.t2c-cu-head').click()
  const pcts = await page.$$eval('.t2c-cu-legend .t2c-cu-row:not(.is-sub) > span:last-child', (els) => els.map((e) => parseFloat(e.textContent) || 0))
  s = await info(page)
  check('超出窗口:头部 300k / 272k tokens (100%),图例合计 ≤ 100%', /300k \/ 272k tokens \(100%\)/.test(s.text) && pcts.reduce((a, b) => a + b, 0) <= 100.2, { pcts, head: s.text.slice(0, 60) })
  await page.close()

  // Codex:极窄视口(手机 web)头部不撑破弹层
  page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 260, height: 720 } })
  await page.goto(base.toString())
  await page.locator('.t2c-cu-head').waitFor()
  const narrow = await page.evaluate(() => {
    const pop = document.querySelector('.t2c-ctxring-pop').getBoundingClientRect()
    const num = document.querySelector('.t2c-cu-num').getBoundingClientRect()
    return { popRight: pop.right, numRight: num.right, vw: innerWidth, overflowX: document.querySelector('.t2c-ctxring-pop').scrollWidth - document.querySelector('.t2c-ctxring-pop').clientWidth }
  })
  // 弹层水平位置归 useEdgeNudge(台架没挂,menu-clamp 仪器管),这里只钉头部内容不撑破弹层
  check('260px 视口:头部数字换行不越出弹层、无横向溢出', narrow.numRight <= narrow.popRight && narrow.overflowX <= 0, narrow)
  await page.close()

  await browser.close()
  console.log(`\n${checks} checks passed${SHOT ? ` · shots → ${OUT}` : ''}`)
}

main().catch((e) => { console.error('FAIL', e.message); process.exit(1) })
