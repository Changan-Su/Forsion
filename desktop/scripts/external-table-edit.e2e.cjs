/**
 * 笔记开着、光标停在表格的某一格里,外部程序改了盘上同一篇的这张表:编辑器显示外部那版,光标留在原来那格,
 * 接着打的字落进那一格,存盘后表格完整(真 Electron × 真渲染层 × 真主进程文件监听 × 真磁盘)。
 *
 * 替换区间的算法有单测(reconcileDiff.test.ts),各种页面状态有台架(check:unifiedcas 的 X 组,盘是内存桩);
 * 这里补的是台架没有的那段:外部写盘 → 主进程监听 → 通知渲染层 → 编辑器回灌 → 真实存盘。
 *
 * 库是临时夹具,不碰本机真实库。先 npm run build:量的是 out/ 里的产物。
 * 用法:npm run e2e:exttable
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')

const ROOT = path.join(__dirname, '..')
const results = []
function check(name, ok, detail) {
  results.push(!!ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : '  | ' + detail}`)
}

const TABLE = ['| 水果 | 味道 | 产季 |', '|---|---|---|', '| 苹果 | 脆甜 | 秋 |', '| 香蕉 | 软糯 | 夏 |', '| 橙子 | 酸甜 | 冬 |']
const page = (table) => ['开头段。', '', ...table, '', '表后一段。', ''].join('\n')
const set = (table, i, line) => table.map((x, k) => (k === i ? line : x))
// 光标一律停在「软糯」那格的末尾,外部改的是别的格 / 行 / 列。
const CASES = [
  { note: '改一行两格', ext: set(TABLE, 2, '| 苹果 | 脆甜多汁 | 九月 |') },
  { note: '插一行并改上一行', ext: [...set(TABLE, 2, '| 苹果 | 脆 | 九月 |').slice(0, 3), '| 柿子 | 涩 | 十月 |', ...TABLE.slice(3)] },
  { note: '删一行并改下一行', ext: set(TABLE, 4, '| 橙子 | 很酸 | 春 |').filter((_, i) => i !== 2) },
  { note: '加一列', ext: TABLE.map((l, i) => l + (i === 0 ? ' 备注 |' : i === 1 ? '---|' : ` 注${i} |`)) },
  { note: '删一列', ext: TABLE.map((l) => l.split('|').filter((_, i) => i !== 3).join('|')) },
]
/** markdown 里的全部表格,逐格文字(分隔行不算)。 */
function tables(md) {
  const out = []
  let cur = null
  for (const line of md.split('\n')) {
    if (!line.startsWith('|')) { cur = null; continue }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((x) => x.trim())
    if (!cur) out.push(cur = [])
    if (!cells.every((x) => /^:?-+:?$/.test(x))) cur.push(cells)
  }
  return out
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
/** 看得见的那个编辑器里的全部表格。 */
const SHOWN = () => {
  const pm = Array.from(document.querySelectorAll('.ProseMirror')).find((e) => e.offsetParent !== null)
  return pm && Array.from(pm.querySelectorAll('table')).map((t) => Array.from(t.querySelectorAll('tr')).map((r) => Array.from(r.querySelectorAll('th,td')).map((c) => c.textContent.trim())))
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) {
    console.error('缺 out/main/main.js —— 先跑 npm run build')
    process.exit(1)
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-exttable-'))
  const userData = path.join(home, 'userdata')
  const vault = path.join(home, 'Vault')
  fs.mkdirSync(vault, { recursive: true })
  const file = (note) => path.join(vault, `${note}.md`)
  for (const c of CASES) fs.writeFileSync(file(c.note), page(TABLE))
  // 未打包时主进程把 userData 改成 `<--user-data-dir>-dev`,配置文件名也分两个(同 note-move-assets)。
  for (const dir of [userData, `${userData}-dev`]) {
    fs.mkdirSync(dir, { recursive: true })
    for (const f of ['amadeus-config.json', 'amadeus-config.dev.json']) fs.writeFileSync(path.join(dir, f), JSON.stringify({ lastVault: vault, localVault: vault }))
  }
  let app
  try {
    app = await electron.launch({
      args: [...(process.platform === 'linux' && process.getuid() === 0 ? ['--no-sandbox'] : []), `--user-data-dir=${userData}`, '--lang=zh-CN', ROOT],
      cwd: ROOT,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: 'http://127.0.0.1:1' },
    })
    const win = await app.firstWindow()
    const until = async (get, ok, ms = 15_000) => {
      const end = Date.now() + ms
      let v = await get()
      while (!ok(v) && Date.now() < end) { await win.waitForTimeout(150); v = await get() }
      return v
    }
    await win.waitForSelector('#root', { timeout: 60_000 })
    await win.waitForTimeout(2500)
    for (const label of ['跳过引导', 'Skip']) {
      const b = win.locator(`text=${label}`).first()
      if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break }
    }
    await win.waitForSelector('.dv-groupview', { timeout: 60_000 })
    await win.locator('.rb-space[aria-label="笔记"], .rb-space[aria-label="Note"]').first().click({ timeout: 15_000 })

    for (const c of CASES) {
      const ext = page(c.ext)
      const want = tables(ext)
      await win.locator('.t2s-srow', { hasText: c.note }).first().click({ timeout: 30_000 })
      const opened = await until(() => win.evaluate(SHOWN), (v) => same(v, tables(page(TABLE))))
      if (!same(opened, tables(page(TABLE)))) throw new Error(`「${c.note}」没打开:${JSON.stringify(opened)}`)
      await win.locator('.ProseMirror td:visible', { hasText: '软糯' }).first().click()
      await win.keyboard.press('End')
      await win.waitForTimeout(300)

      fs.writeFileSync(file(c.note), ext)
      const shown = await until(() => win.evaluate(SHOWN), (v) => same(v, want))
      check(`${c.note}:编辑器显示外部那版`, same(shown, want), JSON.stringify(shown))
      await win.waitForTimeout(1500)
      check(`${c.note}:没打字就不写盘`, fs.readFileSync(file(c.note), 'utf8') === ext, fs.readFileSync(file(c.note), 'utf8'))

      await win.keyboard.type('QQ')
      const disk = await until(() => fs.readFileSync(file(c.note), 'utf8'), (v) => v.includes('QQ'))
      const typed = want.map((t) => t.map((r) => r.map((x) => (x === '软糯' ? '软糯QQ' : x))))
      check(`${c.note}:接着打的字落进原来那格,存盘后表格完整`, same(tables(disk), typed), disk)
    }
    const names = fs.readdirSync(vault).filter((n) => n.includes('(conflict'))
    check('没有冲突副本', names.length === 0, names.join(', '))
  } finally {
    await app?.close().catch(() => {})
    for (const d of [home, `${home}-workspace`]) fs.rmSync(d, { recursive: true, force: true })
  }
  const ok = results.filter(Boolean).length
  console.log(`\n${ok}/${results.length} 通过`)
  process.exit(ok === results.length ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
