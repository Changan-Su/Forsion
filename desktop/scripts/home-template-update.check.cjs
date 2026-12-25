/**
 * 主页模板更新(真 Electron + 真引擎 + 磁盘,构建产物):老主页打开后换成新模板,用户改过的留着,能撤销。
 * 先构建:tangu-agent 里 npm ci && npm run build,desktop 里 npm run build。用法:npm run check:homeupdate
 *
 * 缺省夹具:一份从「更早的模板」(版本 0,没有本周日程)做出来的主页,用户加了便签、调过顺序、删了「最近」。
 * 引擎对它答「没有底稿」,页面里的替身把这个回答换成版本 0 的底稿;合并、PUT、旁边的文件、更新之后的 GET 都是真引擎。
 *   - 盘上:新卡接在末尾,便签 / 顺序 / 大小原样,删掉的「最近」没回来(只在缺省夹具下核)
 *   - 提示条在,网格仍铺到底;重载之后提示条还在,文件没再变
 *   - 撤销:盘上逐字节回到更新前,提示条收走;再重载也不会又加回来
 *   - 关掉提示条之后重载不再出现;页面改过一次之后不再给撤销,改动原样
 * HOME_FILE=<主页文件>:换成这一份的副本,全程不用替身,量的是「没有底稿的老主页」。
 *   前提是这份构建的模板版本大于 1;没有的话在 homeFile.ts 的 starters 里临时追加一版再构建,别提交。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const electron = require('./lib/launch-electron.cjs')
const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-homeupdate-')))
const home = path.join(T, 'forsion', 'tangu')
const UD = path.join(T, 'userdata')
const WS = path.join(T, 'workspace-root')
const dir = path.join(home, 'human', 'plugins', 'forsion-home')
fs.mkdirSync(dir, { recursive: true })
for (const d of [UD, UD + '-dev']) {
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', cloudUrl: 'http://127.0.0.1:9', sandbox: 'none' }))
}
const REAL = process.env.HOME_FILE
const view = (id, w, h) => ({ id, w, h, text: '```view\ntype: home-' + id + '\n```' })
const board = (page, cards) => `---
amadeus_page: ${page}
amadeus_schema: amadeus.page/3
amadeus_layout: {"type":"stack","children":[{"type":"row","id":"row_1","columns":[{"id":"col_1","width":1,"children":[${cards.map(c => `{"ref":"${c.id}"}`).join(',')}]}]}]}
dashboard3:
${cards.map((c, i) => [c.id, `  ${c.id}: [ ${i}, ${c.w}, ${c.h} ]`]).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, l]) => l).join('\n')}
---
${cards.map(c => `\n<!-- a ${c.id} -->\n\n${c.text}\n`).join('')}`
const OLDER = board('pg_update01', [view('welcome', 12, 2), view('resume', 12, 2), view('tasks', 12, 2), view('recent', 12, 2)])
const note = { id: 'note', w: 12, h: 3, text: 'My own note' }
const MINE = REAL ? fs.readFileSync(REAL, 'utf8') : board('pg_update01', [note, view('resume', 12, 2), view('welcome', 12, 2), view('tasks', 12, 2)])
const NAME = REAL ? path.basename(REAL) : 'Update.dashboard.md'
const FILE = path.join(dir, NAME)
const PAGE = /^amadeus_page: ([\w-]+)$/m.exec(MINE)[1]
const disk = () => fs.readFileSync(FILE, 'utf8')
const order = text => [...text.matchAll(/^ {2}([\w-]+): \[ (\d+), \d+, \d+ \]$/gm)].sort((a, b) => a[2] - b[2]).map(m => m[1])
// 只看这一页的:应用第一次启动会自己建一份「今日安排」,那份也有底稿
const beside = () => fs.readdirSync(dir).filter(f => /^\.(base|undo)-/.test(f) && f.includes(require('crypto').createHash('sha256').update(PAGE).digest('hex')))
const sidecars = () => beside().map(f => f.slice(1, 5)).sort().join()

const results = []
const net = []
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`) }
const ENV = { ...process.env, TANGU_HOME: home, FORSION_WORKSPACE_DIR: WS, FORSION_DEFAULT_CALENDAR: '', TANGU_BROWSER_CDP: 'off', TANGU_BROWSER_EXTENSION_PORT: String(47000 + Math.floor(Math.random() * 900)) }
delete ENV.TANGU_BACKEND_URL
// 只在 localStorage 里放着底稿、引擎又确实答「没有底稿」时顶上;同一次打开里更新完再读一遍,拿到的就是真底稿
const STAND_IN = 'harness.home.base'
const standIn = key => {
  const real = window.fetch
  window.fetch = async (input, init) => {
    const answer = await real.call(window, input, init)
    const base = localStorage.getItem(key)
    if (!base || !String(input?.url ?? input).includes('home-dashboards/human?base=1')) return answer
    const body = await answer.json()
    return new Response(JSON.stringify({ ...body, base: body.base ?? JSON.parse(base) }), { headers: { 'content-type': 'application/json' } })
  }
}

;(async () => {
  const app = await electron.launch({ args: [`--user-data-dir=${UD}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: ENV })
  const shot = (win, name) => win.screenshot({ path: path.join(T, name + '.png') }).catch(() => {})
  try {
    await app.context().addInitScript(standIn, STAND_IN)
    const win = await app.firstWindow()
    win.on('response', r => { if (/home-dashboards/.test(r.url())) net.push(`${r.request().method()} ${r.status()} ${decodeURIComponent(r.url()).replace(/^https?:\/\/[^/]+/, '')}`) })
    await win.waitForSelector('#root', { timeout: 30000 })
    await win.waitForTimeout(2000)
    for (const label of ['跳过引导', 'Skip']) {
      const b = win.locator(`text=${label}`).first()
      if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break }
    }
    await win.waitForSelector('.wb-dockview, .dv-groupview', { timeout: 30000 })
    await win.waitForFunction(async () => (await window.tangu?.backendStatus?.())?.state === 'ready', null, { timeout: 90000, polling: 500 })

    fs.writeFileSync(FILE, MINE)
    // 每次打开前都写:应用自己那份「今日安排」可能建得晚,会盖掉这两条记录
    const adopt = () => win.evaluate(({ roots, name, page }) => {
      for (const r of roots) localStorage.setItem('forsion.home.default.' + JSON.stringify(['', r]), JSON.stringify({ owner: 'human', name }))
      localStorage.setItem('forsion.home.starter.""', JSON.stringify({ id: page, name }))
    }, { roots: [null, '', WS, path.join(WS, 'Amadeus')], name: NAME, page: PAGE })
    const older = JSON.stringify({ template: 'today', version: 0, options: { calendar: true, muse: false }, text: OLDER, undo: null })
    const useOlder = on => REAL ? undefined : win.evaluate(([key, value]) => { value ? localStorage.setItem(key, value) : localStorage.removeItem(key) }, [STAND_IN, on ? older : ''])
    const open = async () => {
      await adopt()
      await win.reload()
      await win.waitForSelector('.home-grid', { timeout: 60000 })
      await win.waitForFunction(() => { const g = document.querySelector('.home-grid > div:last-child'); return g && !g.inert }, null, { timeout: 30000 })
      await win.waitForTimeout(1500)
    }
    const notice = () => win.evaluate(() => document.querySelector('.home-update > span')?.textContent ?? null)

    await useOlder(true)
    await open()
    const updated = disk()
    const text = await notice()
    await shot(win, '1-updated')
    check('更新写进了盘,旁边有底稿和更新前的那份', updated !== MINE && sidecars() === 'base,undo', JSON.stringify({ sidecars: sidecars(), order: order(updated) }))
    if (!REAL) {
      check('新卡接在末尾,用户的顺序不变,删掉的没回来', order(updated).slice(0, 4).join() === order(MINE).join() && order(updated).includes('week') && !order(updated).includes('recent'), order(updated).join())
      check('便签和手定大小原样', updated.includes('<!-- a note -->\n\nMy own note\n') && /^ {2}note: \[ 0, 12, 3 \]$/m.test(updated))
    }
    check('提示条在', !!text, String(text))
    const cards = await win.evaluate(() => document.querySelectorAll('.home-grid .dash3-card').length)
    check('屏上的卡和盘上一样多', cards === order(updated).length, `${cards} / ${order(updated).length}`)
    const box = await win.evaluate(() => ['.home-grid', '.home-update', '.home-grid .dash3'].map(sel => {
      const r = document.querySelector(sel).getBoundingClientRect()
      return [Math.round(r.top), Math.round(r.bottom)]
    }))
    check('提示条在最上面,网格紧接着铺到底', Math.abs(box[1][0] - box[0][0]) <= 1 && Math.abs(box[2][0] - box[1][1]) <= 1 && Math.abs(box[2][1] - box[0][1]) <= 1, JSON.stringify(box))

    await useOlder(false)
    await open()
    check('重载后提示条还在,打开本身不改文件', (await notice()) === text && disk() === updated)

    await win.locator('.home-update .btn').click()
    await win.waitForFunction(() => !document.querySelector('.home-update'), null, { timeout: 15000 })
    await win.waitForTimeout(1500)
    await shot(win, '2-undone')
    check('撤销后盘上逐字节回到更新前', disk() === MINE)
    await open()
    check('重载后不会又加回来', disk() === MINE && (await notice()) === null)

    for (const f of beside()) fs.unlinkSync(path.join(dir, f))
    await useOlder(true)
    await open()
    await useOlder(false)
    check('同一份再更新一次,结果相同', disk() === updated && (await notice()) === text)
    await win.locator('.home-update .icon-btn').click()
    await open()
    check('关掉之后不再出现,文件不变', (await notice()) === null && disk() === updated)
    // 改过之后还给撤销,会连用户刚改的一起退掉
    const edited = updated.replace(/^ {2}welcome: \[ (\d+), (\d+), \d+ \]$/m, '  welcome: [ $1, $2, 4 ]')
    fs.writeFileSync(FILE, edited)
    await win.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('forsion.home.updateSeen.')) localStorage.removeItem(k) })
    await open()
    check('改过之后不再给撤销,改动原样', (await notice()) === null && edited !== updated && disk() === edited)
    console.log('\n产物目录:', T)
  } finally {
    if (results.includes(false) || !results.length) console.log('主页请求:\n  ' + net.join('\n  '))
    await app.close().catch(() => {})
  }
  const failed = results.filter(ok => !ok).length
  console.log(`\n${results.length - failed}/${results.length} 通过`)
  process.exit(failed ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
