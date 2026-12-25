/**
 * Chatbox quota advisory: real component + production CSS in Chromium.
 * Run: node scripts/e2e-editor.cjs --check=quota-banner --shot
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
  base.pathname = '/quota-harness.html'
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1000, height: 720 } })
  await page.goto(base.toString())
  const banner = page.locator('.t2-quota-advisory')
  await banner.waitFor()

  check('显示更紧张的本周额度', (await banner.textContent()).includes('本周 AI 额度即将用尽，仅剩 8%'))
  check('显示升级会员', await banner.getByText('升级会员', { exact: true }).isVisible())
  check('显示可用重置卡数', await banner.getByText('使用重置卡（2）', { exact: true }).isVisible())
  const geometry = await page.locator('.quota-harness-chat').evaluate((root) => {
    const strip = root.querySelector('.t2-thread-quota')
    const lastMessage = [...root.querySelectorAll('[data-quota-message]')].at(-1)
    const card = root.querySelector('.t2c-card')
    const slot = strip.parentElement
    return {
      followsMessage: slot.previousElementSibling === lastMessage && slot.parentElement.classList.contains('t2-stream-inner'),
      outsideComposer: !card.contains(strip),
      messageBottom: lastMessage.getBoundingClientRect().bottom,
      stripTop: strip.getBoundingClientRect().top,
      stripBottom: strip.getBoundingClientRect().bottom,
      composerTop: card.getBoundingClientRect().top,
    }
  })
  check('额度提示在消息流末尾', geometry.followsMessage && geometry.stripTop >= geometry.messageBottom, geometry)
  check('额度提示与输入框分开', geometry.outsideComposer && geometry.stripBottom < geometry.composerTop, geometry)

  await page.evaluate(() => window.__quotaHarness.appendMessages(24))
  await page.waitForFunction(() => document.querySelector('.t2-stream').scrollTop > 0)
  await page.locator('.t2-stream').evaluate((stream) => { stream.scrollTop = 0 })
  const scrolled = await banner.evaluate((strip) => strip.getBoundingClientRect().top >= strip.closest('.t2-stream').getBoundingClientRect().bottom)
  check('向上滚动时提示随消息离开视口，输入框仍可用', scrolled && await page.locator('.t2c-ta').isVisible())
  await page.locator('.t2-stream').evaluate((stream) => { stream.scrollTop = stream.scrollHeight })

  await banner.getByLabel('关闭额度提示').click()
  check('当前档位可关闭', await banner.count() === 0)
  await page.evaluate(() => window.__quotaHarness.setQuota({ weeklyRemaining: 4 }))
  await banner.waitFor()
  check('进入 5% 档会重新提醒', (await banner.textContent()).includes('严重不足，仅剩 4%'))

  await banner.getByText('使用重置卡（2）', { exact: true }).click()
  check('使用重置卡需要二次确认', await banner.getByText('再次点击确认', { exact: true }).isVisible())
  await banner.getByText('再次点击确认', { exact: true }).click()
  await banner.waitFor({ state: 'detached' })
  check('额度恢复后提示消失', await banner.count() === 0)

  await page.evaluate(() => window.__quotaHarness.setQuota({ dailyRemaining: 0, weeklyRemaining: 40, resetCards: 0 }))
  await banner.waitFor()
  // 2026-11-13:重置卡不能再买 / 兑换,没卡就不挂那颗灰按钮;旧服务端(没有积分字段)也不给积分那条路
  check('耗尽状态与无卡状态正确', (await banner.textContent()).includes('今日 AI 额度已用尽') && !(await banner.textContent()).includes('重置卡') && !(await banner.textContent()).includes('积分'))

  // 用积分继续(?points=off 起步:本周额度用尽、有卡、有积分、有扩展通道):两击确认 → 普通提示带余额
  {
    const p2 = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1000, height: 720 } })
    const u = new URL(base.toString()); u.search = '?points=off'
    await p2.goto(u.toString())
    const b2 = p2.locator('.t2-quota-advisory'); await b2.waitFor()
    check('两条路都在', await b2.getByText('使用重置卡（2）', { exact: true }).isVisible() && await b2.getByText('用积分继续', { exact: true }).isVisible())
    await b2.getByText('用积分继续', { exact: true }).click()
    check('用积分继续要再点一次确认', await b2.getByText('确认用积分继续', { exact: true }).isVisible())
    await b2.getByText('确认用积分继续', { exact: true }).click()
    await p2.locator('.t2-quota-advisory[data-level="info"]').waitFor()
    check('打开后是普通提示并带余额', (await b2.textContent()).includes('已开启「用积分继续」') && (await b2.textContent()).includes('积分余额 1,280'))
    await p2.evaluate(() => window.__quotaHarness.setQuota({ pointsBalance: 1260 }))
    check('后续扣费不重新播报余额', (await b2.textContent()).includes('积分余额 1,280'))
    await p2.evaluate(() => window.__quotaHarness.appendMessages())
    await b2.waitFor({ state: 'detached' })
    check('下一条消息不再附带积分续用提示', await b2.count() === 0)
    u.search = '?points=on&balance=1260'
    await p2.goto(u.toString())
    await p2.locator('[data-quota-message]').last().waitFor()
    await p2.waitForLoadState('networkidle')
    check('重新打开页面不重复提醒', await b2.count() === 0)
    u.search = '?points=out&cards=0'
    await p2.goto(u.toString()); await b2.waitFor()
    check('积分也用完了 → 充值积分', (await b2.textContent()).includes('积分也用完了') && await b2.getByText('充值积分', { exact: true }).isVisible())
    await p2.close()
  }

  // 分档重置卡(?tiers:Max 账号持有 Plus ×1 和 Max ×2,能用的 2 张):耗尽提醒列出卡型,Plus 变灰;用卡后动画写明用掉 Max
  {
    const p3 = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1000, height: 448 }, deviceScaleFactor: 2 })
    const u = new URL(base.toString()); u.search = '?points=off&tiers'
    await p3.goto(u.toString())
    const b3 = p3.locator('.t2-quota-advisory'); await b3.waitFor()
    const rows = await b3.locator('[data-card-type]').evaluateAll((els) => els.map((el) => `${el.dataset.cardType}:${el.dataset.usable || 'ok'}:${el.textContent}`))
    check('分档卡持有行:Plus ×1(灰)· Max ×2', rows.join('|') === 'reset_card_plus:false:Plus ×1|reset_card_max:ok:Max ×2')
    check('分档卡:按钮仍用能用的张数,界面无代码名', await b3.getByText('使用重置卡（2）', { exact: true }).isVisible() && !(await b3.textContent()).includes('reset_card'))
    if (process.env.QUOTA_SHOT_DIR) {
      fs.mkdirSync(process.env.QUOTA_SHOT_DIR, { recursive: true })
      await p3.evaluate(() => document.fonts.ready.then(() => undefined))
      await p3.locator('.quota-harness-chat').screenshot({ path: path.join(process.env.QUOTA_SHOT_DIR, 'tiers-exhausted.png') })
    }
    await b3.getByText('使用重置卡（2）', { exact: true }).click()
    await b3.getByText('再次点击确认', { exact: true }).click()
    await p3.locator('.reset-ceremony[role="dialog"]').waitFor()
    check('分档卡:用卡动画写明用掉的是重置卡 Max', (await p3.locator('.reset-ceremony').textContent()).includes('用掉了 1 张重置卡 Max'))
    await p3.close()
  }

  // 预支提示与充值、用卡入口共用消息流末尾的提示。
  {
    const preview = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1000, height: 448 }, deviceScaleFactor: 2 })
    const url = new URL(base.toString())
    const overdraftBanner = preview.locator('.t2-quota-advisory')
    const cases = [
      ['near', '生成途中额度用尽时可预支 20%，从下周额度扣回'],
      ['used', '已预支 240 / 400 点（上限 20%），从下周额度扣回'],
      ['capped', '本周 AI 额度已用尽，预支已达上限'],
    ]
    for (const [state, message] of cases) {
      url.search = new URLSearchParams({ overdraft: state, points: 'off', balance: '300', cards: '1' }).toString()
      await preview.goto(url.toString())
      await overdraftBanner.getByText(message, { exact: true }).waitFor()
      check(`预支提示 ${state}`, await overdraftBanner.getByText(message, { exact: true }).isVisible())
      if (state === 'capped') {
        check('预支到顶仍可启用积分', await overdraftBanner.getByText('用积分继续', { exact: true }).isVisible())
        await overdraftBanner.getByText('已预支 400 / 400 点（上限 20%），从下周额度扣回', { exact: true }).waitFor()
      }
      if (process.env.QUOTA_SHOT_DIR) {
        fs.mkdirSync(process.env.QUOTA_SHOT_DIR, { recursive: true })
        await preview.evaluate(() => document.fonts.ready.then(() => undefined))
        await preview.waitForFunction(() => document.documentElement.hasAttribute('data-theme'))
        await preview.locator('.quota-harness-chat').screenshot({ path: path.join(process.env.QUOTA_SHOT_DIR, `${state}.png`) })
      }
    }
    await preview.setViewportSize({ width: 392, height: 700 })
    const fits = await overdraftBanner.evaluate((el) => el.scrollWidth <= el.clientWidth)
    check('预支到顶提示在窄栏不溢出', fits)
    if (process.env.QUOTA_SHOT_DIR) {
      await preview.setViewportSize({ width: 1000, height: 448 })
      await overdraftBanner.getByText('用积分继续', { exact: true }).click()
      await overdraftBanner.getByText('确认用积分继续', { exact: true }).click()
      await overdraftBanner.getByText('积分余额 300', { exact: true }).waitFor()
      await preview.locator('.quota-harness-chat').screenshot({ path: path.join(process.env.QUOTA_SHOT_DIR, 'points-on.png') })
      await preview.evaluate(() => window.__quotaHarness.appendMessages())
      await overdraftBanner.waitFor({ state: 'detached' })
      await preview.locator('.quota-harness-chat').screenshot({ path: path.join(process.env.QUOTA_SHOT_DIR, 'next-message.png') })
    }
    await preview.close()
  }

  if (process.argv.some((arg) => arg.startsWith('--shot'))) {
    const out = path.join(os.tmpdir(), 'forsion-quota-banner')
    fs.mkdirSync(out, { recursive: true })
    await page.screenshot({ path: path.join(out, 'quota-light.png') })
    await page.setViewportSize({ width: 420, height: 720 })
    await page.screenshot({ path: path.join(out, 'quota-narrow.png') })
    const narrow = await banner.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, viewport: innerWidth, height: r.height }
    })
    check('窄栏提示不横向溢出', narrow.left >= 0 && narrow.right <= narrow.viewport, narrow)
    console.log(`SHOT ${out}`)
  }

  // ── 后台额度(09-24):主额度健康、后台桶用尽 → 同一个提醒位换成后台那条;动作 = 从主额度转入(二次确认)+ 设置
  await page.setViewportSize({ width: 1000, height: 720 })
  // 上面用重置卡留下的仪式弹层还开着(遮罩吃点击):先收掉
  if (await page.locator('.reset-ceremony-continue').count()) await page.locator('.reset-ceremony-continue').click()
  const bgExhausted = { modelId: 'm-cheap', dailyLimit: 15, dailyUsed: 15, dailyRemaining: 0, weeklyLimit: 15, weeklyUsed: 15, weeklyRemaining: 0, autoMain: false }
  await page.evaluate((bg) => window.__quotaHarness.setQuota({ dailyRemaining: 70, weeklyRemaining: 70, resetCards: 2, background: bg }), bgExhausted)
  // 上一步的主额度提示条还在:等换成后台那条再读,别在重渲前读到旧的
  await page.locator('.t2-quota-advisory[data-bucket="background"]').waitFor()
  check('后台桶用尽占用同一个提醒位', (await banner.getAttribute('data-bucket')) === 'background' && (await banner.textContent()).includes('今日后台额度已用尽，使用云端默认后台模型的 Super Agent 和自动化已暂停'))
  check('始终只有一条提示条', await page.locator('.t2-quota-advisory').count() === 1)
  check('后台那条不挂重置卡', !(await banner.textContent()).includes('重置卡'))
  check('后台那条有转入与设置', await banner.getByText('从 AI 额度转入 10%', { exact: true }).isVisible() && await banner.getByText('后台额度设置', { exact: true }).isVisible())
  if (process.argv.some((arg) => arg.startsWith('--shot'))) {
    const out = path.join(os.tmpdir(), 'forsion-quota-banner')
    await page.screenshot({ path: path.join(out, 'quota-bg-light.png') })
    await page.setViewportSize({ width: 420, height: 720 })
    await page.screenshot({ path: path.join(out, 'quota-bg-narrow.png') })
    const narrow = await banner.evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, viewport: innerWidth } })
    check('后台那条窄栏不横向溢出', narrow.left >= 0 && narrow.right <= narrow.viewport, narrow)
    await page.setViewportSize({ width: 1000, height: 720 })
  }
  await banner.getByText('从 AI 额度转入 10%', { exact: true }).click()
  check('转入需要二次确认', await banner.getByText('再次点击确认', { exact: true }).isVisible())
  await banner.getByText('再次点击确认', { exact: true }).click()
  await banner.waitFor({ state: 'detached' })
  check('转入后后台桶有余量,提示消失', await banner.count() === 0)

  if (process.argv.some((arg) => arg.startsWith('--shot'))) {
    const dark = new URL(base); dark.searchParams.set('dark', '1')
    await page.goto(dark.toString())
    await page.evaluate((bg) => window.__quotaHarness.setQuota({ dailyRemaining: 70, weeklyRemaining: 70, background: bg }), bgExhausted)
    await page.locator('.t2-quota-advisory[data-bucket="background"]').waitFor()
    await page.screenshot({ path: path.join(os.tmpdir(), 'forsion-quota-banner', 'quota-bg-dark.png') })
  }

  await browser.close()
  console.log(`${checks}/${checks} passed`)
}

main().catch((error) => { console.error(error); process.exit(1) })
