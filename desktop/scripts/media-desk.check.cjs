/**
 * 模式把一条对话的作品和分镜放上 Agent Desk(surround.desk)的真界面验收:真 Electron(已构建的 out/)× 隔离 home × 可编剧假引擎 × DOM 断言。
 * 模式和画分镜的视图由台架现写的插件 reel 提供;图是现画的 PNG,落在临时工程里。不连模型,不拍视频。
 *
 *   a  没有作品:不建画布、Desk 上没有「作品」
 *   b  第一张图画好:进「作品」、钉住、Desk 自动展开一次;展开时没有标题栏 / 底栏 / 返回,工具浮在画布上
 *   c  选中一张:图旁一排(去除背景、扩展画面、裁切、下载、图像工作室),在画布里面;裁切真的裁了,去除背景 / 扩展画面真的发给这条对话
 *   d  收起:卡片里只有画面;再出图不再展开,图照样收进画布
 *   e  点对话里的图:选中那张并展开 Desk,不开原来右边那块、不开看图器
 *   f  分镜:有了就换到「作品」那一格,不展开;两样都在 ▾ 里;分镜里的单子收成一行,不在里面的照旧;读不到分镜时全部显示
 *   g  用户换过格子之后,Agent 再改分镜也不替他换
 *   h  Desk 出不来(对话列太窄 / 设置里关了):不自动展开,点图在标签页打开「作品」,同一条对话只开一个
 *   i  打开旧对话:只放卡片,不展开;两扇窗同时开着,每张图只有一份
 *   j  图像工作室:同一份项目,样子还是原来的(标题栏、底栏都在),两边各记各的选中
 *   l  新对话第一句话就画图:一样展开
 *   k  没声明 surround.desk 的模式、任务模式:没有作品,点图照旧开看图器
 *
 * 跑(排锁):node <仓根>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="作品放上 Desk" --eta=5 -- npm run check:mediadesk
 * 先 npm run build。ONLY=b,c 只跑几段(前后有依赖,自己挑齐)。截图写到 OUT(缺省系统临时目录下 media-desk-check/),不入库。
 */
const fs = require('fs'); const os = require('os'); const path = require('path'); const zlib = require('zlib')
const DESK = path.join(__dirname, '..')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const OUT = process.env.OUT || path.join(os.tmpdir(), 'media-desk-check'); fs.mkdirSync(OUT, { recursive: true })
const W = 1512, H = 950
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 一张画:天空渐变、一颗落日、海面的横纹。hue 不同就是不同的一张。 */
function painting(w, h, hue) {
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) } return ~c >>> 0 }
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out }
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)
  const [sky, glow, sea] = [[[58, 84, 128], [244, 168, 112], [28, 60, 92]], [[96, 72, 120], [250, 196, 150], [52, 44, 84]], [[46, 110, 118], [240, 222, 170], [18, 66, 76]]][hue % 3]
  const raw = Buffer.alloc((w * 3 + 1) * h), line = Math.round(h * .62)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let c = y < line ? mix(sky, glow, (y / line) ** 1.6) : mix(glow, sea, Math.min(1, (y - line) / (h * .16)))
    const d = Math.hypot(x - w * (.36 + .12 * hue), y - line + h * .08)
    if (y < line && d < h * .1) c = [255, 236, 206]
    if (y >= line && Math.abs(x - w * (.36 + .12 * hue)) < h * .09 && Math.sin(y * .5) > .2) c = mix(c, [255, 226, 190], .55)
    const at = y * (w * 3 + 1) + 1 + x * 3
    raw[at] = c[0]; raw[at + 1] = c[1]; raw[at + 2] = c[2]
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const PLUGIN = `
ctx.registerView({ id: 'board', title: { zh: '分镜', en: 'Storyboard' }, icon: 'clapperboard', mount(el, view) {
  const box = document.createElement('div'); box.className = 'reel-board'; box.style.cssText = 'padding:60px 20px 20px;font-size:13px;line-height:2;color:var(--text)'
  box.dataset.session = String((view.getParams && view.getParams() || {}).sessionId || '')
  for (const name of ['海平线', '落日入水', '灯塔亮起']) { const row = document.createElement('div'); row.textContent = name; box.append(row) }
  el.append(box); return () => box.remove()
} })
ctx.tangu.registerChatMode({ id: 'film', icon: 'clapperboard', surround: { desk: { canvas: true, storyboard: 'board' } } })
window.__reel = 'ok'
ctx.tangu.registerChatMode({ id: 'plain', icon: 'image' })
`
const FILM = 'plugin:reel/film', PLAIN = 'plugin:reel/plain'
const id = (n) => 'vt_' + String(n).padStart(20, '0')

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-mediadesk-'))
  const userData = path.join(home, 'userdata'), vault = path.join(home, 'vault'), proj = path.join(home, 'tide'), plugin = path.join(home, 'plugins', 'reel')
  for (const d of [userData, `${userData}-dev`, vault, proj, plugin]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(plugin, 'manifest.json'), JSON.stringify({ id: 'reel', name: 'Reel', version: '1.0.0', minAppVersion: '1.0.0', apiVersion: 1, main: 'main.js' }))
  fs.writeFileSync(path.join(plugin, 'main.js'), PLUGIN)
  const pic = (name, w, h, hue) => { const file = path.join(proj, name); fs.writeFileSync(file, painting(w, h, hue)); return { name, mime: 'image/png', path: file, source: 'generate_image' } }
  const P = { wide: pic('潮汐-主视觉.png', 1200, 675, 0), tall: pic('潮汐-竖版.png', 675, 900, 1), third: pic('潮汐-灯塔.png', 1200, 800, 2), cut: pic('潮汐-主视觉-抠图.png', 1200, 675, 1), old: pic('旧海报.png', 900, 675, 2), plain: pic('散图.png', 900, 600, 0) }

  const session = (sid, title, mode, minute) => ({ id: sid, title, summary: '', archived: false, model_id: 'm1', project_path: proj, project_name: 'tide', projectless: false, ...(mode ? { mode } : {}),
    agent_config: { execMode: 'host', cwd: proj, ...(mode ? { mode, modeFingerprint: 'f' } : {}) }, created_at: `2026-12-27 10:0${minute}:00`, updated_at: `2026-12-27 10:0${minute}:00` })
  const S = { film: session('film', '潮汐预告短片', FILM, 6), narrow: session('narrow', '窄窗口里的对话', FILM, 5), off: session('off', '关掉 Desk 的对话', FILM, 4), old: session('old', '上周的海报', FILM, 3), plain: session('plain', '普通模式的图', PLAIN, 2), task: session('task', '任务模式的图', null, 1), fresh: session('fresh', '第一句话就画图', FILM, 7) }
  const drawn = (sid, files, n = 0) => [{ id: `${sid}-u${n}`, role: 'user', content: '画一张', created_at: S[sid].created_at }, { id: `${sid}-a${n}`, role: 'assistant', content: '画好了。', display_files: files, created_at: S[sid].created_at }]
  const history = { film: [], narrow: [], off: [], fresh: [], old: drawn('old', [P.old, P.tall]), plain: drawn('plain', [P.plain]), task: drawn('task', [P.plain]) }
  const film = { tickets: [], storyboard: undefined }
  const ticket = (n) => ({ id: id(n), sessionId: 'film', anchorId: id(n), rev: 1, state: 'draft', prompt: `镜头 ${n}：海面缓慢推近`, params: { model: 'v1', duration: 5, ratio: '16:9', resolution: '720p', count: 1, audio: false, firstFrame: false, lastFrame: false }, modelName: 'Video', frames: {}, clips: [], openedAt: Date.now(), createdAt: Date.now() })

  const stub = await startStubEngine({
    sessions: Object.values(S), messages: [],
    override: async ({ path: route, method }) => {
      if (route === '/agent/runs' && method === 'GET') return { runs: [] }
      if (route === '/agent/plugin-modes') return { enabled: true, modes: ['film', 'plain'].map((mode) => ({ id: `plugin:reel/${mode}`, plugin: 'reel', mode, name: { zh: mode === 'film' ? '短片' : '普通', en: mode }, fingerprint: 'f', kind: 'fact', tools: { host: ['generate_image', 'edit_storyboard'], own: [] }, memoryWrite: 'agent', approvalCeiling: 'auto', facing: ['none', 'project'], off: [], contract: '' })) }
      let m = route.match(/^\/agent\/sessions\/([^/]+)\/messages$/)
      if (m && method === 'GET') return { messages: history[m[1]] || [] }
      m = route.match(/^\/agent\/sessions\/([^/]+)\/video-tickets$/)
      if (m && method === 'GET') return { tickets: m[1] === 'film' ? film.tickets : [], models: [], canShoot: true, ...(m[1] === 'film' && film.storyboard ? { storyboard: film.storyboard } : {}) }
      // 价钱由假引擎报;没有「开拍」的路由,谁都拍不出来
      m = route.match(/^\/agent\/video-tickets\/([^/]+)\/quote$/)
      if (m) { const one = film.tickets.find((x) => x.id === m[1]); return { ticket: one, quote: { params: one.params, adjusted: [], options: { model: [], duration: [], resolution: [], count: [] }, estimate: { source: 'points', points: 30 }, quote: { id: `q-${one.id}`, expiresAt: '' } } } }
      return undefined
    },
  })
  for (const dir of [userData, `${userData}-dev`]) {
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e' }))
    fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }))
  }
  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, '--lang=zh-CN', DESK], cwd: DESK,
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, TANGU_HARNESS_QUIET: '1' },
  })
  const out = { checks: [], errors: [], ran: [] }
  const save = () => fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(out, null, 2))
  const check = (name, ok, got) => { out.checks.push({ name, ok: !!ok, got }); console.log(ok ? 'PASS' : 'FAIL', name, JSON.stringify(got ?? null).slice(0, 400)) }
  try {
    const win = await app.firstWindow()
    win.on('pageerror', (e) => { out.errors.push({ step: 'page', err: String(e && e.stack || e).slice(0, 500) }); console.log('PAGEERROR', String(e).slice(0, 300)) })
    if (process.env.VERBOSE) win.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.log('CONSOLE', m.text().slice(0, 300)) })
    // 下载不弹系统的保存框,落在临时目录
    await app.evaluate(({ session }, dir) => {
      process.mediaDeskDownloads = []
      session.defaultSession.on('will-download', (_e, item) => {
        const one = { file: `${dir}/${item.getFilename()}`, state: 'started' }
        process.mediaDeskDownloads.push(one); item.setSavePath(one.file); item.once('done', (_x, state) => { one.state = state })
      })
    }, home)
    const size = (w, h) => app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s.w, s.h), { w, h })
    await size(W, H)
    await win.waitForSelector('#root', { timeout: 40_000 }); await sleep(2500)
    for (const l of ['跳过引导', 'Skip']) { const b = win.locator(`text=${l}`).first(); if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break } }
    await win.waitForSelector('.dv-groupview', { timeout: 40_000 })
    await win.evaluate(() => { localStorage.setItem('forsion_default_space', 'tangu'); localStorage.setItem('forsion_theme_pref', 'light') })
    await win.reload({ waitUntil: 'domcontentloaded' }); await win.waitForSelector('.dv-groupview', { timeout: 40_000 }); await sleep(2500)
    win.setDefaultTimeout(6000)
    const loaded = await win.evaluate(() => ({ probe: window.__reel || null, off: localStorage.getItem('amadeus.plugins.disabled'), keys: Object.keys(localStorage).filter((k) => /plugin/i.test(k)) }))
    check('插件登记好了模式', loaded.probe === 'ok', loaded)

    const chat = (sid) => win.locator(`.t2-chat-view[data-session-id="${sid}"]`).first()
    const open = async (sid) => {
      const row = win.locator('.t2s-srow, .t2o-row').filter({ hasText: S[sid].title }).first()
      // 图像工作室在前面时,左栏是图层:先回到一条对话的标签
      if (!await win.locator('.t2s-srow, .t2o-row').count()) { await win.locator('.wb-tab:visible').filter({ hasText: new RegExp(Object.values(S).map((x) => x.title).join('|')) }).first().click().catch(() => {}); await sleep(900) }
      for (let i = 0; i < 25 && !await row.count(); i++) {
        const more = win.getByText(/^查看更多/).first()
        if (i > 2 && await more.count()) await more.click().catch(() => {})
        await sleep(400)
      }
      await row.click()
      await chat(sid).waitFor(); await sleep(1500)
    }
    /** 发一句话,引擎按剧本回:做一批工具、交几张图。 */
    const say = async (sid, text, events, w = win) => {
      stub.script([...events, { type: 'token', payload: { delta: '画好了。' } }, { type: 'done', payload: {} }])
      const box = w.locator(`.t2-chat-view[data-session-id="${sid}"] .t2c-ta`).first()
      await box.click(); await box.fill(text); await box.press('Enter')
      // 收完了才记进历史:重新加载之后,这条对话里的图还在
      const files = events.filter((e) => e.type === 'display_file').map((e) => e.payload)
      setTimeout(() => history[sid].push(...drawn(sid, files, history[sid].length + 1)), 4000).unref()
    }
    const draws = (...files) => files.map((payload) => ({ type: 'display_file', payload, delay: 200 }))
    const arranged = (n) => [{ type: 'tool_call', payload: { id: `sb${n}`, name: 'edit_storyboard', arguments: '{}' }, delay: 200 }, { type: 'tool_result', payload: { id: `sb${n}`, name: 'edit_storyboard', result: 'ok' }, delay: 200 }]
    const until = async (fn, ms = 10_000) => { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => null); if (v || Date.now() > end) return v; await sleep(150) } }
    // 库名带账号后缀,按前缀找。先问有没有:直接 open 会替 App 建出一个空库,App 自己的建表就不跑了
    const boards = () => win.evaluate(async () => {
      const names = (await indexedDB.databases()).map((d) => d.name).filter((n) => n && n.startsWith('forsion-image-studio'))
      const read = (name) => new Promise((done, fail) => {
        const q = indexedDB.open(name)
        q.onerror = () => fail(q.error)
        q.onsuccess = () => {
          const db = q.result
          if (!db.objectStoreNames.contains('boards')) { db.close(); done([]); return }
          const all = db.transaction('boards').objectStore('boards').getAll()
          all.onsuccess = () => { db.close(); done(all.result.map((b) => ({ id: b.id, name: b.name, sessionId: b.sessionId, collected: b.collected.length, images: b.images.map((i) => ({ id: i.id, name: i.name, x: i.x, y: i.y, h: i.h, crop: i.crop || null })) }))) }
        }
      })
      return (await Promise.all(names.map(read))).flat()
    })
    const board = async (sid) => (await boards()).find((b) => b.sessionId === sid)
    const deskOf = (sid) => win.evaluate((s) => { try { const d = JSON.parse(localStorage.getItem('forsion.deskBySession') || '{}')[s]; return d ? { mode: d.mode || 'card', items: d.items.map((x) => x.view?.type || x.name), pin: d.items.map((x) => !!x.pin), recent: (d.recent || []).map((x) => x.view?.type || x.name) } : null } catch { return null } }, sid)
    const isOpen = () => win.locator('.agent-desk.open').first().isVisible().catch(() => false)
    const works = (at = '.agent-desk') => win.evaluate((sel) => {
      const seen = [...document.querySelectorAll('.ims-works')].filter((e) => e.getClientRects().length && e.querySelector('.ims-stage'))
      const root = seen.find((e) => sel === 'tab' ? !e.closest('.agent-desk') : e.closest(sel))
      if (!root) return null
      const area = root.querySelector('.ims-stage').getBoundingClientRect()
      return { images: [...root.querySelectorAll('.ims-image')].map((e) => { const r = e.getBoundingClientRect(); return { name: e.querySelector('.ims-image-label')?.textContent, on: e.classList.contains('is-selected'), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), inside: r.top >= area.top - 2 && r.bottom <= area.bottom + 2 } }),
        header: !!root.querySelector('.ims-header, .ims-toolbar, .ims-back'), footer: !!root.querySelector('.ims-footer'), tools: root.querySelectorAll('.ims-works-tools button').length }
    }, at)
    const shot = async (name, park = true) => { if (park) await win.mouse.move(150, H - 150).catch(() => {}); await sleep(500); await win.screenshot({ path: path.join(OUT, `${name}.png`) }) }
    const fold = async () => { await win.locator('.agent-desk.open button[title="收起为卡片"]').first().click(); await sleep(800) }
    const only = process.env.ONLY ? process.env.ONLY.split(',') : null
    const step = async (name, fn) => {
      if (only && !only.includes(name)) return
      out.ran.push(name)
      try { await fn() } catch (e) { out.errors.push({ step: name, err: String(e && e.stack || e).slice(0, 700) }); console.log('ERROR', name, String(e && e.message || e).slice(0, 400)); await shot(`error-${name}`).catch(() => {}) }
      const crash = await win.evaluate(() => document.querySelector('[data-error-boundary] pre')?.textContent || '').catch(() => '')
      if (crash) { out.errors.push({ step: name, err: `页面崩了:${crash.slice(0, 1500)}` }); console.log('ERROR', name, '页面崩了', crash.slice(0, 1500)) }
      save()
    }
    const image = (sid, name) => chat(sid).locator(`img[alt="${name}"], button[title="${name}"] img`).first()

    await step('a', async () => {
      await open('film'); await say('film', '先聊聊方向', [])
      await sleep(2500)
      check('a 没有作品时不建画布', !(await board('film')), await boards())
      check('a 没有作品时 Desk 上没有「作品」', !((await deskOf('film'))?.items || []).includes('chat-works'), await deskOf('film'))
    })
    await step('b', async () => {
      if (!(await chat('film').count())) await open('film')
      await say('film', '画一张主视觉', draws(P.wide))
      await until(isOpen)
      const w = await until(async () => { const v = await works(); return v?.images.length === 1 && v })
      check('b 第一张图进了「作品」,Desk 展开', !!w && await isOpen(), w)
      await sleep(900)
      const d = await deskOf('film'), b = await board('film')
      check('b 钉住,画布用对话标题', d?.items[0] === 'chat-works' && d.pin[0] && b?.name === S.film.title, { d, name: b?.name })
      check('b 没有标题栏、底栏和返回,工具一条浮着', !!w && !w.header && !w.footer && w.tools >= 3, w)
      await shot('open-one')
      await say('film', '再来竖版和灯塔', draws(P.tall, P.third))
      const all = await until(async () => { const v = await works(); return v?.images.length === 3 && v })
      await sleep(900)
      const now = await works(), saved = await board('film')
      check('b 后面的图自动收进来,竖着排', !!all && saved.images.every((i) => i.x === 0) && new Set(saved.images.map((i) => i.y)).size === 3, saved)
      check('b 三张都在看得见的地方', now.images.every((i) => i.inside), now.images)
      await shot('open')
    })
    await step('c', async () => {
      const target = win.locator('.agent-desk .ims-works .ims-image').first()
      await target.click(); await sleep(500)
      const row = await win.evaluate(() => {
        const el = document.querySelector('.agent-desk .ims-works-pick'), area = document.querySelector('.agent-desk .ims-stage')?.getBoundingClientRect()
        if (!el || !area) return null
        const r = el.getBoundingClientRect()
        return { labels: [...el.querySelectorAll('button')].map((b) => b.textContent.trim()), inside: r.left >= area.left && r.right <= area.right && r.top >= area.top && r.bottom <= area.bottom, h: Math.round(r.height), w: Math.round(r.width) }
      })
      check('c 图旁一排', JSON.stringify(row?.labels) === JSON.stringify(['去除背景', '扩展画面', '裁切', '下载', '图像工作室']) && row.inside, row)
      await shot('selected')
      await win.locator('.agent-desk [data-action="crop"]').click()
      await win.locator('.agent-desk .ims-works-pick .ims-crop').waitFor(); await sleep(300)
      await shot('crop')
      await win.locator('.agent-desk .ims-works-pick input[type="number"]').nth(2).fill('600')
      await win.locator('.agent-desk .ims-works-pick .ims-primary').click()
      const cropped = await until(async () => { const i = (await board('film')).images.find((x) => x.name === P.wide.name); return i.crop?.w === 600 && i })
      check('c 裁切改的是这一张', !!cropped, cropped)
      await win.locator('.agent-desk .ims-works-tools button[aria-label="撤销"]').click()
      check('c 撤销裁切,图都还在', await until(async () => { const b = await board('film'); return b.images.length === 3 && !b.images.some((i) => i.crop) }), await board('film'))
      await win.locator('.agent-desk .ims-works .ims-image').first().click(); await sleep(300)
      await win.locator('.agent-desk [data-action="download"]').click()
      const down = await until(() => app.evaluate(() => (process.mediaDeskDownloads || []).find((x) => x.state === 'completed')))
      check('c 下载', !!down && down.file.endsWith('.png') && fs.existsSync(down.file) && fs.statSync(down.file).size > 500, down)
      const before = stub.seen.runs.length
      stub.script([...draws(P.cut), { type: 'token', payload: { delta: '好了。' } }, { type: 'done', payload: {} }])
      await win.locator('.agent-desk [data-action="background"]').click()
      const ran = await until(async () => stub.seen.runs.length > before && stub.seen.runs[before])
      check('c 去除背景发给这条对话,带着图', !!ran && JSON.stringify(ran).includes('"film"') && /image\/png|attachments/.test(JSON.stringify(ran)), ran && Object.keys(ran))
      check('c 结果收进画布', await until(async () => (await board('film')).images.length === 4), await board('film'))
      await sleep(1200)
      await win.locator('.agent-desk .ims-works .ims-image').first().click(); await sleep(300)
      const mid = stub.seen.runs.length
      stub.script([{ type: 'token', payload: { delta: '好了。' } }, { type: 'done', payload: {} }])
      await win.locator('.agent-desk [data-action="expand"]').click()
      check('c 扩展画面发给这条对话', await until(async () => stub.seen.runs.length > mid), stub.seen.runs.length - mid)
      await sleep(1500)
    })
    await step('d', async () => {
      await fold()
      check('d 收得起来', !(await isOpen()) && (await deskOf('film'))?.mode !== 'open', await deskOf('film'))
      const card = await until(() => win.evaluate(() => {
        const c = document.querySelector('.agent-desk-card .ims-works-card')
        if (!c) return null
        const a = c.getBoundingClientRect(), head = c.closest('.agent-desk-card').querySelector('summary, .t2-card-head').getBoundingClientRect(), pics = [...c.querySelectorAll('figure > svg')].map((e) => e.getBoundingClientRect())
        return { pics: pics.length, buttons: c.querySelectorAll('button, input').length, inside: pics.every((r) => r.width > 8 && r.left >= a.left - 1 && r.right <= a.right + 1 && r.top >= a.top - 1 && r.bottom <= a.bottom + 1), clear: a.top >= head.bottom - 1, w: Math.round(a.width), h: Math.round(a.height) }
      }))
      check('d 卡片里只有画面,全都放得下', card && card.pics === 4 && card.buttons === 0 && card.inside && card.clear, card)
      await shot('card')
      const extra = pic('潮汐-横幅.png', 1600, 500, 1)
      await say('film', '再来一张横幅', draws(extra))
      check('d 收着也收图', await until(async () => (await board('film')).images.length === 5), (await board('film')).images.length)
      await sleep(1000)
      check('d 收起过就不再展开', !(await isOpen()), await deskOf('film'))
    })
    await step('e', async () => {
      await image('film', P.tall.name).click()
      const w = await until(async () => { const v = await works(); return v?.images.some((i) => i.on) && v })
      check('e 点图:进「作品」并选中那张,Desk 展开', !!w && w.images.filter((i) => i.on).map((i) => i.name).join() === P.tall.name && await isOpen(), w?.images)
      await sleep(600)
      const framed = await works()
      check('e 选中的那张看得见,大小合适', framed.images.find((i) => i.on)?.inside && framed.images.find((i) => i.on).h > 180, framed.images)
      const boxes = (await board('film')).images
      check('e 没有两张叠在一起', boxes.every((a, i) => boxes.every((b, j) => i >= j || a.y + a.h <= b.y || b.y + b.h <= a.y)), boxes)
      check('e 没开看图器,也没开原来右边那块', !(await win.locator('.image-viewer, .imgv, .creation-desk').count()), null)
      await shot('from-chat')
      check('e 图下面没有「在画布中编辑」', !(await chat('film').getByText('在画布中编辑').count()), null)
    })
    await step('f', async () => {
      await fold()
      film.tickets = [1, 2, 3, 4].map(ticket)
      film.storyboard = { rev: 1, film: {}, shots: [1, 2, 3].map((n) => ({ id: `s${n}`, name: '', cards: [id(n)] })) }
      await say('film', '排成三个镜头', arranged(1))
      await until(async () => (await deskOf('film'))?.items.includes('plugin:reel:board'))
      await sleep(900)
      const d = await deskOf('film')
      check('f 分镜换到「作品」那一格,没展开', d.items.join() === 'plugin:reel:board' && !(await isOpen()), d)
      const line = chat('film').locator('[data-storyboard-line]')
      check('f 收成一行', (await line.textContent().catch(() => ''))?.trim() === '分镜 · 3 个镜头', await line.textContent().catch(() => null))
      const deck = () => chat('film').evaluate((el) => [...el.querySelectorAll('[data-pending-deck] [data-video-ticket], [data-pending-deck] .t2c-apv')].map((e) => (e.textContent || '').slice(0, 80)))
      const left = await deck()
      check('f 不在分镜里的那张照旧在末尾', left.length > 0 && left.join().includes('镜头 4') && !left.join().includes('镜头 1'), left)
      await shot('storyboard-line')
      await line.click()
      check('f 点了打开分镜,知道是哪条对话', await until(() => win.locator('.agent-desk.open .reel-board[data-session="film"]').isVisible()), await deskOf('film'))
      await win.locator('.agent-desk .desk-cap-label, .agent-desk .desk-cap').first().hover().catch(() => {})
      const menu = await deskMenu()
      check('f ▾ 里两样都在', menu.some((x) => x.includes('作品')) && menu.some((x) => x.includes('分镜')), menu)
      await shot('storyboard')
      film.storyboard = { trouble: 'damaged' }
      await say('film', '再看一眼分镜', arranged(2))
      const all = await until(async () => { const v = await deck(); return !(await line.count()) && v.length && v })
      check('f 读不到分镜:没有那一行,单子照旧全在', !!all, all)
      const n = await chat('film').evaluate((el) => el.querySelector('[data-pending-deck]')?.textContent || '')
      check('f 末尾说得出有几张', /4/.test(n), n.slice(0, 200))
    })
    async function deskMenu() {
      const cap = win.locator('.agent-desk button.desk-cap-pick').first()
      await cap.click(); await sleep(400)
      const items = await win.evaluate(() => [...document.querySelectorAll('.ctx-menu.desk-pick-menu .ctx-item')].map((e) => (e.textContent || '').trim()))
      await win.keyboard.press('Escape'); await sleep(250)
      return items
    }
    await step('g', async () => {
      // 用户把别的东西换进那一格:走 ▾ 里的「作品」
      const cap = win.locator('.agent-desk button.desk-cap-pick').first()
      await cap.click(); await sleep(400)
      await win.locator('.ctx-menu.desk-pick-menu .ctx-item').filter({ hasText: '作品' }).first().click()
      await sleep(900)
      check('g 用户换成了「作品」', (await deskOf('film')).items.join() === 'chat-works', await deskOf('film'))
      film.storyboard = { rev: 3, film: {}, shots: [1, 2].map((n) => ({ id: `s${n}`, name: '', cards: [id(n)] })) }
      await say('film', '去掉第三个镜头', arranged(3))
      await until(async () => (await chat('film').locator('[data-storyboard-line]').textContent())?.includes('2'))
      await sleep(900)
      const d = await deskOf('film')
      check('g Agent 再改分镜也不替他换,列表里还有', d.items.join() === 'chat-works' && d.recent.includes('plugin:reel:board'), d)
    })
    await step('h', async () => {
      await size(1000, H); await sleep(800)
      await open('narrow')
      const width = await chat('narrow').evaluate((e) => Math.round(e.getBoundingClientRect().width))
      await say('narrow', '画一张', draws(P.third))
      check('h 窄:照样收图', await until(async () => (await board('narrow'))?.images.length === 1), { width, board: await board('narrow') })
      await sleep(1000)
      check('h 窄:不自动展开', !(await isOpen()), { width, desk: await deskOf('narrow') })
      await image('narrow', P.third.name).click()
      const tab = await until(async () => { const v = await works('tab'); return v?.images.some((i) => i.on) && v })
      check('h 窄:点图在标签页打开「作品」并选中', !!tab && !(await isOpen()), tab)
      await shot('tab')
      const tabs = () => win.evaluate(() => [...document.querySelectorAll('.dv-tab, .dv-default-tab')].filter((e) => e.getClientRects().length && /作品/.test(e.textContent || '')).length)
      const one = await tabs()
      await open('narrow'); await image('narrow', P.third.name).click(); await sleep(900)
      check('h 窄:同一条对话只开一个标签', one >= 1 && await tabs() === one, { one, now: await tabs() })
      await size(W, H); await sleep(600)
      await win.evaluate(() => window.tangu.setConfig({ agentDeskEnabled: false })); await win.reload({ waitUntil: 'domcontentloaded' }); await sleep(3500)
      await open('off'); await say('off', '画一张', draws(P.wide))
      check('h 关掉 Desk:照样收图', await until(async () => (await board('off'))?.images.length === 1), await board('off'))
      await image('off', P.wide.name).click()
      check('h 关掉 Desk:点图开标签页', await until(async () => (await works('tab'))?.images.some((i) => i.on)), await works('tab'))
      await win.evaluate(() => window.tangu.setConfig({ agentDeskEnabled: true })); await win.reload({ waitUntil: 'domcontentloaded' }); await sleep(3500)
    })
    await step('i', async () => {
      await open('old')
      const b = await until(async () => { const x = await board('old'); return x?.images.length === 2 && x })
      await sleep(1500)
      const d = await deskOf('old')
      check('i 旧对话:图收进画布,放上卡片,不展开', !!b && d?.items.includes('chat-works') && !(await isOpen()), { d, b })
      const extra = pic('旧海报-新版.png', 900, 675, 0), late = pic('旧海报-夜景.png', 900, 675, 1)
      const mine = () => boards().then((all) => all.filter((x) => x.sessionId === 'old'))
      await win.locator('.wb-tab:visible').filter({ hasText: S.old.title }).first().click({ button: 'right' }); await sleep(500)
      const [second] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), win.click('button[data-act="open-window"]')])
      await second.waitForSelector('.t2-chat-view[data-session-id="old"] .t2c-ta', { timeout: 30_000 }); await sleep(3000)
      // 在第二扇窗里画:这一张只有它看得到。它收进去之后,第一扇窗再收别的不能盖掉它
      await say('old', '来张夜景', draws(late), second)
      const other = await until(async () => (await mine())[0]?.images.some((i) => i.name === late.name), 20_000)
      const shows = (w) => w.evaluate((name) => !!document.querySelector(`.t2-chat-view[data-session-id="old"] img[alt="${name}"], .t2-chat-view[data-session-id="old"] button[title="${name}"] img`), late.name)
      const here = await shows(win), there = await until(() => shows(second))
      check('i 这张只有另一扇窗的对话里有', there && !here, { there, here })
      if (!other || !there) await second.screenshot({ path: path.join(OUT, 'second.png') }).catch(() => {})
      check('i 另一扇窗也收图', other, await mine())
      check('i 这扇窗跟着看到', await until(async () => await win.evaluate(() => document.querySelectorAll('.agent-desk-card .ims-works-card figure > svg').length) === 3), null)
      await sleep(4500)
      await say('old', '再改一版', draws(extra))
      await until(async () => (await mine())[0]?.images.length === 4); await sleep(3000)
      const list = await mine()
      check('i 两扇窗都看着这条对话:一块画布,每张一份', list.length === 1 && list[0].images.length === 4 && list[0].collected === 4, list)
      await second.close().catch(() => {})
    })
    await step('j', async () => {
      await open('film'); await image('film', P.wide.name).click(); await sleep(900)
      const picked = (await works())?.images.find((i) => i.on)?.name
      await win.locator('.agent-desk [data-action="studio"]').click(); await sleep(1800)
      const studio = await win.evaluate(() => {
        const root = [...document.querySelectorAll('.ims')].find((e) => !e.classList.contains('ims-works') && e.getClientRects().length && e.querySelector('.ims-stage'))
        return root && { header: !!root.querySelector('.ims-header'), footer: !!root.querySelector('.ims-footer'), name: root.querySelector('.ims-back')?.textContent, on: [...root.querySelectorAll('.is-selected .ims-image-label')].map((e) => e.textContent), images: root.querySelectorAll('.ims-image').length }
      })
      check('j 图像工作室打开同一份,样子没变', studio?.header && studio.footer && studio.name === S.film.title && studio.images === 5 && studio.on.join() === picked, { studio, picked })
      await shot('studio')
    })
    await step('k', async () => {
      await win.evaluate(() => { localStorage.setItem('forsion_default_space', 'tangu') }); await win.reload({ waitUntil: 'domcontentloaded' }); await sleep(3500)
      for (const sid of ['plain', 'task']) {
        await open(sid); await sleep(1200)
        check(`k ${sid}:没有作品`, !(await board(sid)) && !((await deskOf(sid))?.items || []).includes('chat-works'), await deskOf(sid))
        await image(sid, P.plain.name).click(); await sleep(900)
        check(`k ${sid}:点图照旧开看图器`, await win.evaluate(() => !!document.querySelector('.forsion-image-viewer')) && !(await works('body')), null)
        await win.keyboard.press('Escape'); await sleep(400)
      }
    })
    await step('l', async () => {
      await open('fresh'); await say('fresh', '画一张', draws(P.tall))
      check('l 新对话第一句话就画图:也展开', await until(async () => await isOpen() && (await works())?.images.length === 1 && (await deskOf('fresh'))?.mode === 'open'), await deskOf('fresh'))
      check('l 展开的就是这条对话那一张', (await works())?.images.map((i) => i.name).join() === P.tall.name && (await board('fresh'))?.images.length === 1, await works())
    })
    await step('dark', async () => {
      await win.evaluate(() => { localStorage.setItem('forsion_theme_pref', 'dark') }); await win.reload({ waitUntil: 'domcontentloaded' }); await sleep(3500)
      await open('film'); await image('film', P.wide.name).click(); await sleep(1200)
      check('暗色:选中', (await works())?.images.some((i) => i.on), null)
      await shot('dark')
      await fold(); await sleep(600); await shot('dark-card')
    })
  } finally {
    save()
    await app.close().catch(() => {}); await stub.close?.()
    fs.rmSync(home, { recursive: true, force: true })
  }
  const bad = out.checks.filter((c) => !c.ok).length
  console.log(`\n${out.checks.length - bad}/${out.checks.length} PASS, ${out.errors.length} errors → ${OUT}`)
  process.exit(bad || out.errors.length ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
