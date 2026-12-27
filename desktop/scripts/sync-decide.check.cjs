/**
 * 设置 › 同步里「移走了 / 本机找不到了 / 云端没有了」那几块:真 SyncSettings + 生产 CSS,Chromium 里点一遍(假引擎,不连后端)。
 * Run: npm run check:syncdecide [-- --shot=<目录>]。服务怎么起、HARNESS_URL / SYNC_HARNESS_PORT 见 sync-human-row.check.cjs。
 * 断言:旧的「拦下了 N 个删除」不再出现;超过 20 个才在原处再问、焦点在「取消」;名单翻页取全;先放着以后变灰留个数;
 *   中英按钮不换行、不截字,窄卡不横向溢出。--shot 出各场景 × 亮 / 暗 / 绿(sage)。
 */
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')
const { startServer, findChromium } = require('./sync-human-row.check.cjs')

let checks = 0
function check(name, ok, detail) {
  if (!ok) throw new Error(`${name}: ${JSON.stringify(detail)}`)
  checks++
  console.log(`PASS ${name}`)
}
const SKINS = { light: ['light', 'cream'], dark: ['dark', 'cream'], sage: ['light', 'sage'] }

async function main() {
  const arg = process.argv.find((a) => a.startsWith('--shot='))
  const out = arg && path.resolve(arg.slice('--shot='.length))
  if (out) fs.mkdirSync(out, { recursive: true })
  const server = await startServer()
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  try {
    const open = async (query, locale = 'zh-CN') => {
      const page = await browser.newPage({ locale, viewport: { width: 900, height: 1400 } })
      page.on('pageerror', (e) => { throw e })
      await page.goto(`${server.base.href}?nokinds&w=710${locale === 'en-US' ? '&lang=en' : ''}&${query}`)
      await page.locator('[data-ssync-root]').waitFor()
      return page
    }
    const row = (page) => page.locator('[data-ssync-root]')
    const calls = (page) => page.evaluate(() => window.__syncHarness.calls.filter((c) => c.channel === 'vaultsync:decide:apply').map((c) => c.arg))
    const act = (page, name) => page.locator(`[data-ssync-dc-act="${name}"]`)
    const shoot = async (page, name) => {
      if (!out) return
      for (const [skin, [mode, id]] of Object.entries(SKINS)) {
        await page.evaluate(([mode, id]) => { const r = document.documentElement; r.dataset.mode = mode; r.classList.toggle('dark', mode === 'dark'); r.dataset.skin = r.dataset.bg = id }, [mode, id])
        await page.waitForTimeout(350)
        await row(page).screenshot({ path: path.join(out, `${name}-${skin}.png`) })
      }
      await page.evaluate(() => { const r = document.documentElement; r.dataset.mode = 'light'; r.classList.remove('dark'); r.dataset.skin = r.dataset.bg = 'cream' })
    }
    const fits = async (page, name) => {
      const bad = await page.evaluate(() => {
        const box = document.querySelector('[data-ssync-root]')
        const btns = [...box.querySelectorAll('.ssync-dc .btn')].filter((b) => b.scrollWidth > b.clientWidth + 1 || b.getClientRects()[0].height > 36).map((b) => b.textContent)
        return { btns, over: box.scrollWidth - box.clientWidth }
      })
      check(`${name}:按钮不换行不截字、不横向溢出`, !bad.btns.length && bad.over <= 0, bad)
    }

    const all = await open('decide=all')
    await all.locator('[data-ssync-dc="missing"]').waitFor()
    const text = await row(all).innerText()
    check('三处同一个数;旧的删除名单不出现', text.includes('113 个文件等你定') && !text.includes('拦下了'), text)
    await fits(all, '全部')
    await shoot(all, 'all')

    await all.getByRole('button', { name: '看名单' }).click()
    await all.locator('[data-ssync-dc-list]').waitFor()
    check('名单翻页取全', (await all.locator('.ssync-dc-find input').getAttribute('placeholder')).includes('110'))
    await all.locator('.ssync-dc-folder', { hasText: 'meetings' }).click()
    await shoot(all, 'list')
    await all.locator('.ssync-dc-find input').fill('week-08')
    check('能搜', await all.locator('[data-ssync-dc-list] .ssync-dc-row').count() === 1)
    await all.getByRole('button', { name: '收起名单' }).click()

    await act(all, 'keepLocal').click()
    await all.locator('[data-ssync-dc-ask]').waitFor()
    check('超过 20 个:先问,还没发出去', (await calls(all)).length === 0)
    check('焦点在取消', await all.evaluate(() => document.activeElement?.textContent) === '取消')
    await shoot(all, 'ask')
    await all.keyboard.press('Escape')
    check('Esc 收起确认', await all.locator('[data-ssync-dc-ask]').count() === 0)
    await all.waitForFunction(() => document.activeElement?.getAttribute('data-ssync-dc-act') === 'keepLocal')
    check('焦点回到刚才那个按钮', true)
    await act(all, 'keepLocal').click()
    await all.getByRole('button', { name: '删掉云端 106 个' }).click()
    await all.locator('[data-ssync-dc-note]').waitFor()
    check('确认以后带着个数发出去', JSON.stringify(await calls(all)) === JSON.stringify([{ bindingId: 'b-1', target: { block: 'moved', groupId: 'g-1', set: 'sure' }, action: 'keepLocal', token: 't-sure', deletes: 106 }]), await calls(all))
    await act(all, 'deleteCloud').click()
    await all.locator('[data-ssync-dc="missing"]').waitFor({ state: 'detached' })
    check('不超过 20 个:不再问,照样带个数', (await calls(all))[1].deletes === 3)

    const follow = await open('decide=all')
    await act(follow, 'follow').click()
    await follow.locator('[data-ssync-dc-note]').waitFor()
    check('跟过去不确认、不带 deletes', !('deletes' in (await calls(follow))[0]))
    check('做完说一句', (await follow.locator('[data-ssync-dc-note]').innerText()).includes('跟过去了 106 个'))

    const slow = await open('decide=all&slow')
    await act(slow, 'deleteCloud').click()
    await slow.waitForTimeout(600)
    check('收下以后、还没动静:同一批不能再点,别的批照常', await act(slow, 'deleteCloud').isDisabled() && await act(slow, 'follow').isEnabled() && (await calls(slow)).length === 1)

    const later = await open('decide=parked')
    await later.locator('[data-ssync-dc-parked]').first().waitFor()
    const parked = await row(later).innerText()
    check('先放着:状态变灰留个数,写明以后的删除也会来问', parked.includes('放着 113 个') && !parked.includes('等你定') && parked.includes('以后在这台删的文件也会先来问你')
      && await later.locator('.ssync-vault-status.tone-muted').count() === 1, parked)
    await shoot(later, 'parked')
    await later.getByRole('button', { name: '重新决定' }).first().click()
    check('随时能重新决定', await act(later, 'follow').count() === 1)

    for (const scene of ['one', 'occupied', 'gone', 'newcomer', 'working', 'failed', 'blocked', 'many', 'latched']) {
      const p = await open(`decide=${scene}`)
      await p.locator('.ssync-dc-box').first().waitFor()
      if (scene === 'occupied') check('原位置被占:取回是灰的', await act(p, 'bringBack').isDisabled())
      await fits(p, scene)
      await shoot(p, scene)
      await p.close()
    }

    const en = await open('decide=all', 'en-US')
    await en.locator('[data-ssync-dc="missing"]').waitFor()
    check('英文没有汉字', !/[\u4e00-\u9fff]/.test(await en.locator('.ssync-dc').innerText()))
    await fits(en, '英文')
    await shoot(en, 'all-en')
    const narrow = await browser.newPage({ locale: 'en-US', viewport: { width: 420, height: 1400 } })
    await narrow.goto(`${server.base.href}?nokinds&w=380&lang=en&decide=all`)
    await narrow.locator('[data-ssync-dc="missing"]').waitFor()
    await fits(narrow, '窄卡')
    if (out) await row(narrow).screenshot({ path: path.join(out, 'narrow-en-light.png') })
    console.log(`\n${checks} 项全过${out ? `;图在 ${out}` : ''}`)
  } finally {
    await browser.close()
    await server.stop()
  }
}
main().catch((e) => { console.error(e); process.exit(1) })
