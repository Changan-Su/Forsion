// Verify the retired local Guide, default navigation and legacy links. --anchors tests the generic spotlight API.
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const ROOT = path.join(__dirname, '..')
const SHOTS = process.env.SHOTS_DIR || path.join(os.tmpdir(), 'forsion-guide-space-shots')
const ANCHORS_ONLY = process.argv.includes('--anchors')
const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

/** 按 Extend 的 package.json files 白名单把包拷进插件目录(同 npm 包的内容,含 SIGNATURE)。 */
async function launch(home, stubUrl) {
  const app = await electron.launch({
    args: [`--user-data-dir=${path.join(home, 'userdata')}`, '--lang=zh-CN', ROOT],
    cwd: ROOT,
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stubUrl, TANGU_HARNESS_QUIET: '1', PI_CU_SOCKET_PATH: path.join(home, 'bridge.sock') },
    timeout: 90_000,
  })
  const win = await app.firstWindow({ timeout: 120_000 })
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setContentSize(1512, 950) })
  await win.waitForSelector('#root', { timeout: 30_000 })
  return { app, win }
}

/** ⑥ 锚点名单直接从宿主源码读(GUIDE_ANCHORS),新加的锚点没进这里的路线 → 红,不会静默漏查。 */
async function checkAnchors(win) {
  const src = fs.readFileSync(path.join(ROOT, 'frontend/src/amadeus/plugins/guideSpotlight.ts'), 'utf8')
  const at = src.indexOf('export const GUIDE_ANCHORS')
  const block = src.slice(at, src.indexOf('\n}', at))
  const names = [...block.matchAll(/'([a-z][a-z-]+)': \{/g)].map((m) => m[1])
  const has = (n) => win.waitForFunction((x) => [...document.querySelectorAll(`[data-guide-anchor="${x}"]`)].some((e) => e.getBoundingClientRect().width > 0), n, { timeout: 8000 }).then(() => true, () => false)
  const space = async (label) => { await win.locator(`.rb-space[aria-label^="${label}"]`).first().click().catch(() => {}); await win.waitForTimeout(1200) }
  const seen = new Set()
  const look = async (n) => { if (!names.includes(n)) return; seen.add(n); check(`⑥ 锚点 ${n} 在真界面上`, await has(n)) }
  await look('ribbon-spaces')
  await space('Tangu'); await look('chat-composer')
  await space('笔记'); await look('note-new')
  await win.locator('.t2s-srow').filter({ hasText: '欢迎' }).first().click().catch(() => {}); await win.waitForTimeout(1500)
  await look('note-body'); await look('note-canvas')
  await space('Agents'); await look('agent-new')
  const missed = names.filter((n) => !seen.has(n))
  check('⑥ GUIDE_ANCHORS 每个名字都在自检路线上', names.length > 0 && !missed.length, `names=${names.join(',')}${missed.length ? ` 漏查=${missed.join(',')}` : ''}`)
}

async function main() {
  if (ANCHORS_ONLY) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-guide-anchors-'))
    const vault = path.join(home, 'Vault'); fs.mkdirSync(vault, { recursive: true })
    fs.writeFileSync(path.join(vault, '欢迎.md'), '# 欢迎\n\n这是隔离台架的笔记库。\n')
    const userData = path.join(home, 'userdata')
    for (const d of [userData, `${userData}-dev`]) {
      fs.mkdirSync(d, { recursive: true })
      for (const f of ['amadeus-config.json', 'amadeus-config.dev.json']) fs.writeFileSync(path.join(d, f), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
    }
    const stub = await startStubEngine({ models: [{ id: 'gpt-6-luna', name: 'GPT-6 Luna', provider: 'stub', source: 'forsion' }] })
    for (const d of [userData, `${userData}-dev`]) fs.writeFileSync(path.join(d, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'mock' }))
    const { app, win } = await launch(home, stub.url)
    try { check('首启引导点掉', await skipOnboarding(win)); await win.waitForTimeout(1500); await checkAnchors(win) } finally { await app.close().catch(() => {}); stub.close?.() }
    const failed = results.filter((r) => !r.ok)
    console.log(`\n${results.length - failed.length}/${results.length} passed`)
    process.exit(failed.length ? 1 : 0)
  }
  fs.mkdirSync(SHOTS, { recursive: true })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-guide-e2e-'))
  const vault = path.join(home, 'Vault')
  fs.mkdirSync(vault, { recursive: true })
  fs.writeFileSync(path.join(vault, '欢迎.md'), '# 欢迎\n\n这是隔离台架的笔记库。\n')
  const userData = path.join(home, 'userdata')
  for (const d of [userData, `${userData}-dev`]) {
    fs.mkdirSync(d, { recursive: true })
    for (const f of ['amadeus-config.json', 'amadeus-config.dev.json']) fs.writeFileSync(path.join(d, f), JSON.stringify({ lastVault: vault, localVault: vault }, null, 2))
  }
  const stub = await startStubEngine({ models: [{ id: 'gpt-6-luna', name: 'GPT-6 Luna', provider: 'stub', source: 'forsion' }] })
  for (const d of [userData, `${userData}-dev`]) fs.writeFileSync(path.join(d, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'mock' }))

  let { app, win } = await launch(home, stub.url)
  try {
    check('首启引导点掉', await skipOnboarding(win))
    await win.waitForSelector('.rb-space[data-space-id="forsion-penzor"]', { timeout: 20000 })
    const ids = await win.locator('.rb-space:visible').evaluateAll(nodes => nodes.map(n => n.dataset.spaceId))
    check('主页和五个默认入口', ids.slice(0, 6).join() === 'home,tangu,amadeus,calendar,luoshu,forsion-penzor', ids.join())
    await win.screenshot({ path: path.join(SHOTS, 'spaces.png') })
    await win.evaluate(() => {
      localStorage.removeItem('forsion_tangu_ribbon_v3')
      localStorage.setItem('forsion_tangu_ribbon_order', JSON.stringify(
        ['public','forsion-guide','forsion-todo','calendar','tangu'].map(id => 'space:' + id)))
    })
    await win.reload()
    await win.waitForSelector('.rb-space[data-space-id="calendar"]')
    await win.locator('#tangu-splash').waitFor({ state: 'hidden' })
    await win.waitForSelector('.rb-space[data-space-id="forsion-penzor"]')
    check('旧指南未启动版本提醒', await win.evaluate(() => !localStorage.getItem('forsion-extend.guide.seenVersion')))
    const upgraded = await win.locator('.rb-space:visible').evaluateAll(nodes => nodes.map(n => n.dataset.spaceId))
    check('旧排序不恢复退役入口，补齐默认置顶', upgraded.slice(0, 5).join() === 'home,tangu,amadeus,calendar,luoshu' && !upgraded.includes('forsion-guide'), upgraded.join())
    for (const [id, selector] of [['public', '.pv-title'], ['forsion-todo', '.fc-view-todo .amx-todo']]) {
      await win.evaluate(id => {
        const a = document.createElement('a')
        a.href = 'forsion://space/' + id
        document.body.appendChild(a)
        a.click()
        a.remove()
      }, id)
      await win.locator(selector).first().waitFor({ timeout: 8000 })
      const owner = id === 'public' ? 'amadeus' : 'calendar'
      await win.waitForSelector(`.rb-space.on[data-space-id="${owner}"]`, { timeout: 5000 })
      await win.waitForTimeout(500)
      await win.screenshot({ path: path.join(SHOTS, id + '.png') })
      check('旧链接 ' + id, true)
    }
  } finally {
    await app.close().catch(() => {})
    stub.close?.()
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed · 截图 ${SHOTS}`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
