/**
 * 笔记库回收站的自动清理(真 Electron × 真主进程 × 临时库):
 *   浮层显示剩余天数和「自动清理」;改成「从不」写进设置文件;改回后开库约半分钟自动清一次 ——
 *   到期的删掉,没到期的、没有删除记录的留着,左栏计数跟着变。
 *
 * ⚠️ 量的是 out/ 里的产物,源码改了没 `npm run build` 就是白测。
 * 跑:npm run e2e:vaulttrash;SHOT=<png 路径> 存一张浮层截图。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')

const ROOT = path.join(__dirname, '..')
const DAY = 864e5
const results = []
function check(name, ok, detail) {
  results.push(!!ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-vaulttrash-'))
  const vault = path.join(home, 'vault')
  const userData = path.join(home, 'userdata')
  const trash = path.join(vault, '.trash')
  fs.mkdirSync(trash, { recursive: true })
  fs.mkdirSync(`${userData}-dev`, { recursive: true })
  fs.writeFileSync(path.join(vault, '甲笔记.md'), '# 甲\n\n正文。\n')
  const now = Date.now()
  const meta = {}
  for (const [name, original, days] of [['a1', '旧稿/到期的.md', 40], ['b2', '没到期的.md', 10]]) {
    fs.writeFileSync(path.join(trash, name), original)
    meta[name] = { original, deletedAt: now - days * DAY }
  }
  fs.writeFileSync(path.join(trash, '别处放进来的.md'), 'x')
  fs.writeFileSync(path.join(trash, '.meta.json'), JSON.stringify(meta))
  fs.writeFileSync(path.join(`${userData}-dev`, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
  const settings = path.join(`${userData}-dev`, 'amadeus-trash.dev.json')
  fs.writeFileSync(settings, JSON.stringify({ since: { [vault]: now - 100 * DAY } }))
  const days = () => JSON.parse(fs.readFileSync(settings, 'utf8')).days

  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT],
    cwd: ROOT,
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: 'http://127.0.0.1:1' },
  })
  try {
    const win = await app.firstWindow()
    await win.setViewportSize({ width: 1280, height: 860 })
    await win.waitForSelector('#root', { timeout: 40_000 })
    await win.waitForTimeout(2500)
    const skip = win.locator('text=跳过引导').first()
    if (await skip.count().catch(() => 0)) await skip.click().catch(() => {})
    await win.waitForSelector('.dv-groupview', { timeout: 40_000 })
    await win.evaluate(() => localStorage.setItem('forsion_default_space', 'amadeus'))
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.am-app', { timeout: 40_000 })
    const entry = win.locator('.amx-trash-entry').first()
    if (!(await entry.waitFor({ timeout: 6000 }).then(() => true, () => false))) await win.click('.dv-edge-left').catch(() => {})
    await entry.click({ timeout: 20_000 })
    const row = (text) => win.locator('.amx-trash-row', { hasText: text })
    const select = win.locator('[data-profile-field="trash-days"]')
    await select.waitFor({ timeout: 10_000 })
    const early = Date.now()
    check('缺省是删除 30 天后', (await select.locator('.profile-model-trigger').innerText()).includes('30 天后'))
    check('没到期的显示剩余天数', (await row('没到期的').innerText()).includes('还剩 20 天'), await row('没到期的').innerText())
    check('到期的写着即将清理', (await row('到期的.md').filter({ hasText: '旧稿' }).innerText()).includes('即将清理'))
    check('没有删除记录的不写天数', !/天|清理/.test(await row('别处放进来的').innerText()))
    if (process.env.SHOT) await win.screenshot({ path: process.env.SHOT })
    const pick = async (value) => {
      await select.locator('.profile-model-trigger').click()
      await select.locator(`[data-value="${value}"]`).click()
      await win.waitForTimeout(500)
    }
    await pick('0')
    check('选「从不」写进设置,行上不再写天数', days() === 0 && !(await row('没到期的').innerText()).includes('还剩'), String(days()))
    await pick('30')
    check('改回 30 天', days() === 30, String(days()))
    check('从「从不」改回来重新计时', (await row('没到期的').innerText()).includes('还剩 30 天'), await row('没到期的').innerText())
    // 换成早就开始清理的库,等开库后的那一次清理
    fs.writeFileSync(settings, JSON.stringify({ days: 30, since: { [vault]: now - 100 * DAY } }))
    check('开库后没有马上删', fs.existsSync(path.join(trash, 'a1')), `打开后 ${Date.now() - early} ms`)
    for (let i = 0; i < 90 && fs.existsSync(path.join(trash, 'a1')); i++) await win.waitForTimeout(500)
    check('到期的自动删掉', !fs.existsSync(path.join(trash, 'a1')))
    check('没到期的、没有记录的留着', fs.existsSync(path.join(trash, 'b2')) && fs.existsSync(path.join(trash, '别处放进来的.md')))
    await win.waitForTimeout(800)
    check('界面跟着少一条', (await win.locator('.amx-trash-row').count()) === 2 && (await entry.innerText()).includes('(2)'), await entry.innerText())
  } finally {
    await app.close().catch(() => {})
    fs.rmSync(home, { recursive: true, force: true })
  }
  const ok = results.filter(Boolean).length
  console.log(`\n${ok}/${results.length} 通过`)
  process.exit(ok === results.length ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
