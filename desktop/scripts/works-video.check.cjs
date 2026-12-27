/**
 * 「作品」画布里的视频,和画布 → 输入框 / 分镜的几个入口,真界面验收:真 Electron(已构建的 out/)× 隔离 home × 可编剧假引擎。
 * 模式由台架现写的插件 reel 提供;视频是 fixtures/video-card/clip.mp4。假引擎没有「开拍」的路由,碰到就记下来、判失败。
 *
 *   a  片子拍好:自动进画布,和图放在一起
 *   b  播放:从单子分段取;一次只放一段;放着能拖;滚出去、收起 Desk 就停
 *   c  选中视频:只有下载和图像工作室;右键、图像工作室里也没有只给图片用的那些;下载的是视频
 *   d  从画布删掉的片子不再收回来
 *   e  点一张图进输入框 / 换一张 / 点空白拿走 / 用户自己的图不动 / 拖动、框选、多选不触发 / 发出去之后不再管
 *   f  做成视频:切到视频、放首帧,不发送
 *   g  放进分镜:加一个镜头、首帧是这张图;连点只加一个;不开拍
 *   h  旧格式的画布、带坏视频记录的画布照常打开,别的一样不少;片子的文件没了,看得见封面和「文件不在了」
 *   i  没声明 composer.make 的模式、单独打开的图像工作室:点图不进输入框
 *   j  窄窗口、暗色
 *
 * 跑(排锁):node <仓根>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="作品里的视频" --eta=5 -- npm run check:workspick
 * 先 npm run build。ONLY=a,b 只跑几段(后面的依赖 a)。截图写到 OUT(缺省系统临时目录下 works-video-check/),不入库。
 */
const fs = require('fs'); const os = require('os'); const path = require('path')
const DESK = path.join(__dirname, '..')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { painting } = require('./lib/painting.cjs')
const OUT = process.env.OUT || path.join(os.tmpdir(), 'works-video-check'); fs.mkdirSync(OUT, { recursive: true })
const CLIP = fs.readFileSync(path.join(__dirname, 'fixtures/video-card/clip.mp4'))
const W = 1512, H = 950
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const PLUGIN = `
ctx.registerView({ id: 'board', title: { zh: '分镜', en: 'Storyboard' }, icon: 'clapperboard', mount(el) { const box = document.createElement('div'); box.className = 'reel-board'; box.textContent = '分镜'; el.append(box); return () => box.remove() } })
ctx.tangu.registerChatMode({ id: 'film', icon: 'clapperboard', composer: { make: ['picture', 'video'] }, surround: { desk: { canvas: true, storyboard: 'board' } } })
ctx.tangu.registerChatMode({ id: 'look', icon: 'image', surround: { desk: { canvas: true } } })
window.__reel = 'ok'
`
const FILM = 'plugin:reel/film', LOOK = 'plugin:reel/look'
const vt = (n) => 'vt_' + String(n).padStart(20, '0')
const MODEL = { id: 'v1', name: 'Video One', provider: 'p', priced: ['720p'], capabilities: { duration: { min: 4, max: 10, default: 5 }, ratios: ['16:9', '9:16'], defaultRatio: '16:9', resolutions: ['720p'], defaultResolution: '720p', maxCount: 2, firstFrame: true, lastFrame: true, audio: true } }

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-worksvideo-'))
  const userData = path.join(home, 'userdata'), vault = path.join(home, 'vault'), proj = path.join(home, 'tide'), plugin = path.join(home, 'plugins', 'reel')
  for (const d of [userData, `${userData}-dev`, vault, proj, plugin]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(plugin, 'manifest.json'), JSON.stringify({ id: 'reel', name: 'Reel', version: '1.0.0', minAppVersion: '1.0.0', apiVersion: 1, main: 'main.js' }))
  fs.writeFileSync(path.join(plugin, 'main.js'), PLUGIN)
  const pic = (name, w, h, hue) => { const file = path.join(proj, name); fs.writeFileSync(file, painting(w, h, hue)); return { name, mime: 'image/png', path: file, source: 'generate_image' } }
  const P = { wide: pic('潮汐-主视觉.png', 1200, 675, 0), tall: pic('潮汐-灯塔.png', 1200, 800, 2), look: pic('散图.png', 900, 600, 1) }
  const own = path.join(home, '我自己的图.png'); fs.writeFileSync(own, painting(400, 400, 1))

  const session = (sid, title, mode, minute) => ({ id: sid, title, summary: '', archived: false, model_id: 'm1', project_path: proj, project_name: 'tide', projectless: false, mode,
    agent_config: { execMode: 'host', cwd: proj, mode, modeFingerprint: 'f' }, created_at: `2026-12-27 10:0${minute}:00`, updated_at: `2026-12-27 10:0${minute}:00` })
  const S = { film: session('film', '潮汐预告短片', FILM, 6), old: session('old', '上周的海报', FILM, 3), look: session('look', '只有画布的模式', LOOK, 2) }
  const drawn = (sid, files, n = 0) => [{ id: `${sid}-u${n}`, role: 'user', content: '画一张', created_at: S[sid].created_at }, { id: `${sid}-a${n}`, role: 'assistant', content: '画好了。', display_files: files, created_at: S[sid].created_at }]
  const history = { film: [], old: drawn('old', [P.tall]), look: drawn('look', [P.look]) }

  // 假的单子和分镜:照引擎的口径改,只留这几条路由用得到的
  const video = { tickets: [], board: undefined, rev: 0, gone: false, next: 50, clipReads: [], shoots: [], changes: [] }
  const ticket = (n, clips, over = {}) => ({ id: vt(n), sessionId: 'film', anchorId: vt(n), rev: 1, state: clips.length ? 'done' : 'draft', prompt: clips.length ? `海面缓慢推近，第 ${n} 段` : '', params: { model: 'v1', duration: 5, ratio: '16:9', resolution: '720p', count: 1, audio: false, firstFrame: false, lastFrame: false }, modelName: 'Video One', frames: {}, clips, openedAt: Date.now(), createdAt: Date.now(), ...over })
  const ready = (index, name) => ({ index, state: 'ready', file: { name, path: path.join(proj, name), bytes: CLIP.length } })
  const stub = await startStubEngine({
    sessions: Object.values(S), messages: [], models: [{ id: 'm1', name: 'Stub', provider: 'stub', contextWindow: 128_000 }, { id: 'draw', name: 'Draw One', provider: 'stub', modelType: 'image_gen' }],
    override: async ({ path: route, method, body, headers }) => {
      if (/\/shoot$/.test(route)) { video.shoots.push(route); return { __code: 403, body: { detail: 'no filming here' } } }
      if (route === '/agent/runs' && method === 'GET') return { runs: [] }
      if (route === '/agent/plugin-modes') return { enabled: true, modes: ['film', 'look'].map((mode) => ({ id: `plugin:reel/${mode}`, plugin: 'reel', mode, name: { zh: mode === 'film' ? '短片' : '画布', en: mode }, fingerprint: 'f', kind: 'fact', tools: { host: ['generate_image', 'generate_video', 'edit_storyboard'], own: [] }, memoryWrite: 'agent', approvalCeiling: 'auto', facing: ['none', 'project'], off: [], contract: '' })) }
      if (route === '/agent/video-models') return { models: [MODEL], defaultModelId: 'v1' }
      const price = (params) => ({ params, adjusted: [], options: { model: [], duration: [], resolution: [], count: [] }, estimate: { source: 'points', points: 30 }, quote: { id: 'q', expiresAt: '' } })
      if (route === '/agent/video-quote') return { quote: price((await body()).params) }
      let m = route.match(/^\/agent\/sessions\/([^/]+)\/messages$/)
      if (m && method === 'GET') return { messages: history[m[1]] || [] }
      m = route.match(/^\/agent\/sessions\/([^/]+)\/video-tickets$/)
      if (m && method === 'GET') return { tickets: m[1] === 'film' ? video.tickets : [], models: [MODEL], canShoot: true, ...(m[1] === 'film' && video.board ? { storyboard: video.board } : {}) }
      m = route.match(/^\/agent\/sessions\/film\/storyboard$/)
      if (m) {
        const { change, plugins } = await body()
        video.changes.push({ change, plugins })
        const shots = [...(video.board?.shots || [])]
        if (change.do === 'add') { const n = video.next++; video.tickets.push(ticket(n, [])); shots.push({ id: `s${n}`, name: '', cards: [vt(n)] }); await sleep(250) }
        if (change.do === 'remove') shots.splice(shots.findIndex((s) => s.id === change.shot), 1)
        video.board = { rev: ++video.rev, film: {}, shots }
        return { storyboard: video.board }
      }
      m = route.match(/^\/agent\/video-tickets\/([^/]+)\/quote$/)
      if (m) {
        const one = video.tickets.find((x) => x.id === m[1]), patch = await body()
        if (patch.first_frame) { one.frames = { first: { name: patch.first_frame.name, version: '1' } }; one.params = { ...one.params, firstFrame: true, ratio: 'adaptive' }; one.rev++; one.data = patch.first_frame.data }
        return { ticket: { ...one, data: undefined }, quote: price(one.params) }
      }
      m = route.match(/^\/agent\/video-tickets\/([^/]+)\/frames\/first$/)
      if (m) { const data = video.tickets.find((x) => x.id === m[1])?.data; return data ? { __buffer: Buffer.from(data.split(',')[1], 'base64'), contentType: 'image/png' } : { __code: 404, body: { detail: 'none' } } }
      m = route.match(/^\/agent\/video-tickets\/([^/]+)\/clips\/(\d+)$/)
      if (m) {
        video.clipReads.push({ id: m[1], range: headers.range || null })
        if (video.gone) return { __code: 404, body: { detail: 'gone' } }
        const r = /^bytes=(\d+)-(\d*)$/.exec(headers.range || '')
        if (!r) return { __buffer: CLIP, contentType: 'video/mp4', headers: { 'Content-Length': CLIP.length, 'Accept-Ranges': 'bytes' } }
        const from = Number(r[1]), to = r[2] ? Math.min(Number(r[2]), CLIP.length - 1) : CLIP.length - 1, part = CLIP.subarray(from, to + 1)
        return { __code: 206, __buffer: part, contentType: 'video/mp4', headers: { 'Content-Length': part.length, 'Content-Range': `bytes ${from}-${to}/${CLIP.length}`, 'Accept-Ranges': 'bytes' } }
      }
      return undefined
    },
  })
  for (const dir of [userData, `${userData}-dev`]) {
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e' }))
    fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ localVault: vault, lastVault: vault }))
  }
  const app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=zh-CN', DESK], cwd: DESK, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, TANGU_HARNESS_QUIET: '1' } })
  const mainLog = []
  for (const s of [app.process().stdout, app.process().stderr]) s?.on('data', (d) => mainLog.push(String(d)))
  const out = { checks: [], errors: [], ran: [] }
  const save = () => { fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(out, null, 2)); fs.writeFileSync(path.join(OUT, 'main.log'), mainLog.join('')) }
  const check = (name, ok, got) => { out.checks.push({ name, ok: !!ok, got }); console.log(ok ? 'PASS' : 'FAIL', name, JSON.stringify(got ?? null).slice(0, 500)) }
  try {
    const win = await app.firstWindow()
    win.on('pageerror', (e) => { out.errors.push({ step: 'page', err: String(e && e.stack || e).slice(0, 500) }); console.log('PAGEERROR', String(e).slice(0, 300)) })
    if (process.env.VERBOSE) win.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.log('CONSOLE', m.text().slice(0, 300)) })
    await app.evaluate(({ session: electronSession }, dir) => {
      process.worksDownloads = []
      electronSession.defaultSession.on('will-download', (_e, item) => { const one = { file: `${dir}/${item.getFilename()}`, state: 'started' }; process.worksDownloads.push(one); item.setSavePath(one.file); item.once('done', (_x, state) => { one.state = state }) })
    }, home)
    const size = (w, h) => app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s.w, s.h), { w, h })
    await size(W, H)
    await win.waitForSelector('#root', { timeout: 40_000 }); await sleep(2500)
    for (const l of ['跳过引导', 'Skip']) { const b = win.locator(`text=${l}`).first(); if (await b.count().catch(() => 0)) { await b.click().catch(() => {}); break } }
    await win.waitForSelector('.dv-groupview', { timeout: 40_000 })
    await win.evaluate(() => { localStorage.setItem('forsion_default_space', 'tangu'); localStorage.setItem('forsion_theme_pref', 'light') })
    const reload = async () => { await win.reload({ waitUntil: 'domcontentloaded' }); await win.waitForSelector('.dv-groupview', { timeout: 40_000 }); await sleep(3000) }
    await reload(); win.setDefaultTimeout(6000)
    check('插件登记好了模式', await win.evaluate(() => window.__reel === 'ok'), null)

    const until = async (fn, ms = 10_000) => { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => null); if (v || Date.now() > end) return v; await sleep(150) } }
    const chat = (sid) => win.locator(`.t2-chat-view[data-session-id="${sid}"]`).first()
    const open = async (sid) => {
      if (!await win.locator('.t2s-srow, .t2o-row').count()) { await win.locator('.wb-tab:visible').filter({ hasText: new RegExp(Object.values(S).map((x) => x.title).join('|')) }).first().click().catch(() => {}); await sleep(900) }
      const row = win.locator('.t2s-srow, .t2o-row').filter({ hasText: S[sid].title }).first()
      await until(() => row.count(), 12_000); await row.click(); await chat(sid).waitFor(); await sleep(1500)
    }
    const say = async (sid, text, events) => {
      stub.script([...events, { type: 'token', payload: { delta: '好了。' } }, { type: 'done', payload: {} }])
      const box = chat(sid).locator('.t2c-ta').first()
      await box.click(); await box.fill(text); await box.press('Enter')
      const files = events.filter((e) => e.type === 'display_file').map((e) => e.payload)
      if (files.length) setTimeout(() => history[sid].push(...drawn(sid, files, history[sid].length + 1)), 4000).unref()
    }
    const draws = (...files) => files.map((payload) => ({ type: 'display_file', payload, delay: 200 }))
    const filmed = (n) => [{ type: 'tool_call', payload: { id: `gv${n}`, name: 'generate_video', arguments: '{}' }, delay: 200 }, { type: 'tool_result', payload: { id: `gv${n}`, name: 'generate_video', result: 'ok' }, delay: 200 }]
    /** 库里的画布。`put` 换掉其中一块(同一把库,用来放旧格式的)。 */
    const boards = () => win.evaluate(async () => {
      const names = (await indexedDB.databases()).map((d) => d.name).filter((n) => n && n.startsWith('forsion-image-studio'))
      const read = (name) => new Promise((done, fail) => { const q = indexedDB.open(name); q.onerror = () => fail(q.error); q.onsuccess = () => { const db = q.result; if (!db.objectStoreNames.contains('boards')) { db.close(); done([]); return }
        const all = db.transaction('boards').objectStore('boards').getAll(); all.onsuccess = () => { db.close(); done(all.result.map((b) => ({ id: b.id, name: b.name, sessionId: b.sessionId, collected: b.collected, images: b.images.map((i) => ({ id: i.id, name: i.name, x: i.x, y: i.y, w: i.w, h: i.h, video: i.video || null, bytes: i.blob.size, type: i.blob.type })) }))) } } })
      return (await Promise.all(names.map(read))).flat()
    })
    const board = async (sid) => (await boards()).find((b) => b.sessionId === sid)
    const root = '.agent-desk.open .ims-works'
    const item = (name) => win.locator(`${root} .ims-layer`).filter({ hasText: name }).first()
    const LOW = { x: 20, y: 130 } // 第二张图靠下的地方:上半截被第一张图旁边那排按钮盖着
    const isOpen = () => win.locator('.agent-desk.open').first().isVisible().catch(() => false)
    const unfold = async () => { if (!await isOpen()) { await win.locator('.agent-desk-card [title="展开"]').first().click({ position: { x: 6, y: 6 } }); await until(isOpen); await sleep(900) } }
    const fit = async () => { await win.locator(`${root} .amx-stage-hud button`).last().click().catch(() => {}); await sleep(500) }
    const blank = async () => { const r = await win.locator(`${root} .ims-stage`).boundingBox(); await win.mouse.click(r.x + 12, r.y + r.height / 2); await sleep(400) }
    const tiles = (sid = 'film') => chat(sid).evaluate((el) => [...el.querySelectorAll('.mk-tile')].filter((e) => !e.querySelector('.is-leaving')).map((e) => ({ tag: e.querySelector('.mk-tag')?.textContent, slot: e.dataset.makeSlot, works: !!e.dataset.fromWorks, img: !!e.querySelector('img') })))
    const tags = async (sid) => (await tiles(sid)).map((x) => x.tag + (x.works ? '*' : '')).join()
    const playing = () => win.evaluate(() => [...document.querySelectorAll('.ims-clip video')].map((v) => ({ clip: v.closest('.ims-clip').dataset.clip, t: v.currentTime, paused: v.paused, src: v.src.slice(0, 32), size: v.videoWidth })))
    const shot = async (name, park = true) => { if (park) await win.mouse.move(150, H - 150).catch(() => {}); await sleep(500); await win.screenshot({ path: path.join(OUT, `${name}.png`) }) }
    const only = process.env.ONLY ? process.env.ONLY.split(',') : null
    const step = async (name, fn) => {
      if (only && !only.includes(name)) return
      out.ran.push(name)
      try { await fn() } catch (e) { out.errors.push({ step: name, err: String(e && e.stack || e).slice(0, 700) }); console.log('ERROR', name, String(e && e.message || e).slice(0, 500)); await shot(`error-${name}`).catch(() => {}) }
      const crash = await win.evaluate(() => document.querySelector('[data-error-boundary] pre')?.textContent || '').catch(() => '')
      if (crash) { out.errors.push({ step: name, err: `页面崩了:${crash.slice(0, 1500)}` }); console.log('ERROR', name, '页面崩了', crash.slice(0, 800)) }
      save()
    }

    await step('a', async () => {
      await open('film'); await say('film', '画两张', draws(P.wide, P.tall))
      check('a 图进画布', await until(async () => (await board('film'))?.images.length === 2), await board('film'))
      await sleep(1500)
      video.tickets = [ticket(1, [{ index: 0, state: 'running' }, { index: 1, state: 'running' }], { state: 'shooting' })]
      await say('film', '拍一段', filmed(1)); await sleep(2500)
      check('a 没拍好的不进画布', (await board('film')).images.length === 2, null)
      video.tickets = [ticket(1, [ready(0, '海面推近-1.mp4'), ready(1, '海面推近-2.mp4')])]
      const b = await until(async () => { const x = await board('film'); return x?.images.length === 4 && x }, 25_000)
      const clips = (b?.images || []).filter((i) => i.video)
      check('a 两条片子自动进画布,记的是单子和第几条', clips.map((i) => `${i.video.ticket}/${i.video.index}`).join() === `${vt(1)}/0,${vt(1)}/1` && b.collected.includes(`video:${vt(1)}/0`), b || await board('film'))
      check('a 画布里存的是封面,不是视频', clips.length === 2 && clips.every((i) => /^image\//.test(i.type) && Math.abs(i.w / i.h - 16 / 9) < .05), clips)
      await unfold(); await fit(); await shot('works-with-video')
    })
    await step('b', async () => {
      await unfold(); await fit()
      video.clipReads = []
      await item('海面推近-1').locator('.ims-clip-play').click()
      const on = await until(async () => { const v = await playing(); return v.length === 1 && v[0].t > .3 && v[0] })
      check('b 放起来了,地址走单子', on && on.clip === `${vt(1)}/0` && on.size === 640 && on.src.startsWith('amadeus-asset://video-clip/'), on)
      check('b 分段取,没有整份读', video.clipReads.length > 0 && video.clipReads.every((r) => r.range), video.clipReads)
      await shot('playing', false)
      const at = await item('海面推近-1').boundingBox(), was = (await board('film')).images.find((i) => i.name.includes('推近-1'))
      await win.mouse.move(at.x + at.width / 2, at.y + at.height * .3); await win.mouse.down(); await win.mouse.move(at.x + at.width / 2 + 30, at.y + at.height * .3 + 8, { steps: 6 }); await win.mouse.up()
      check('b 放着也能拖,接着放', await until(async () => (await board('film')).images.find((i) => i.name.includes('推近-1')).x > was.x + 5) && (await playing()).length === 1, await playing())
      const seek = item('海面推近-1').locator('input[type="range"]')
      if (await seek.count()) { await seek.fill('3.5'); check('b 拖进度条', await until(async () => (await playing())[0]?.t >= 3.4), await playing()) }
      await item('海面推近-2').locator('.ims-clip-play').click()
      check('b 放第二段,第一段停了', await until(async () => { const v = await playing(); return v.length === 1 && v[0].clip === `${vt(1)}/1` && v[0].t > .1 }), await playing())
      const stage = await win.locator(`${root} .ims-stage`).boundingBox()
      await win.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2)
      for (let i = 0; i < 14; i++) { await win.mouse.wheel(0, 400); await sleep(40) }
      check('b 滚出视野就停', await until(async () => !(await playing()).length), await playing())
      await fit()
      await item('海面推近-2').locator('.ims-clip-play').click(); await until(async () => (await playing()).length === 1)
      await win.locator('.agent-desk.open button[title="收起为卡片"]').first().click()
      check('b 收起 Desk 就停', await until(async () => !(await playing()).length && !await isOpen()), await playing())
      await sleep(700); await shot('card')
      await unfold(); check('b 展开不自己接着放', !(await playing()).length, await playing())
    })
    await step('c', async () => {
      await unfold(); await fit()
      const box = await item('海面推近-1').boundingBox()
      await win.mouse.click(box.x + 12, box.y + 12); await sleep(500)
      const row = () => win.evaluate(() => [...document.querySelectorAll('.agent-desk .ims-works-pick button')].map((b) => b.textContent.trim()))
      check('c 选中视频:下载、图像工作室', (await row()).join() === '下载,图像工作室', await row())
      check('c 选中视频不进输入框', (await tiles()).length === 0, await tiles())
      await shot('video-selected')
      await win.locator('.agent-desk [data-action="download"]').click()
      const down = await until(() => app.evaluate(() => process.worksDownloads.find((x) => x.state === 'completed')))
      check('c 下载的是视频', down && down.file.endsWith('.mp4') && fs.readFileSync(down.file).equals(CLIP), down)
      await win.mouse.click(box.x + 12, box.y + 12, { button: 'right' }); await sleep(400)
      const menu = await win.evaluate(() => [...document.querySelectorAll('.ctx-menu .ctx-item')].map((e) => e.textContent.trim()))
      check('c 右键:下载视频,没有下载原图', menu.some((x) => x.startsWith('下载视频')) && !menu.some((x) => /下载图片|下载原图/.test(x)), menu)
      await win.keyboard.press('Escape'); await sleep(300)
      const r = await win.locator(`${root} .ims-layer.is-selected .ims-resize`).boundingBox(), w0 = (await board('film')).images.find((i) => i.name.includes('推近-1'))
      await win.mouse.move(r.x + 4, r.y + 4); await win.mouse.down(); await win.mouse.move(r.x - 40, r.y - 20, { steps: 6 }); await win.mouse.up()
      const w1 = await until(async () => { const i = (await board('film')).images.find((x) => x.name.includes('推近-1')); return i.w < w0.w - 5 && i })
      check('c 改大小,比例不变', w1 && Math.abs(w1.w / w1.h - w0.w / w0.h) < .02, w1)
    })
    await step('e', async () => {
      await unfold(); await fit(); await blank()
      const runs = stub.seen.runs.length
      await item(P.wide.name).click({ position: { x: 20, y: 20 } })
      check('e 点一张图:进输入框,标「改这张」', await until(async () => (await tags()) === '改这张*' && (await tiles())[0].img), await tiles())
      const row = await win.evaluate(() => [...document.querySelectorAll('.agent-desk .ims-works-pick button')].map((b) => b.textContent.trim()))
      check('e 图旁一排加了两样', row.join() === '去除背景,扩展画面,裁切,下载,做成视频,放进分镜,图像工作室', row)
      await shot('image-in-composer')
      await chat('film').locator('input[type="file"]:not([accept])').first().setInputFiles(own)
      await until(async () => (await tiles()).length === 2)
      await item(P.tall.name).click({ position: LOW }); await sleep(900)
      check('e 换一张:换掉那张,用户的图还在', (await tags()) === '改这张*,参考图', await tiles())
      const tile = await chat('film').locator('.mk-tile').first().evaluate((e) => e.querySelector('img').src.length)
      await item(P.tall.name).click({ position: { x: 24, y: 134 } }); await sleep(500)
      check('e 再点同一张:不变', (await tags()) === '改这张*,参考图', { tile })
      await item('海面推近-2').click({ position: { x: 12, y: 12 } }); await sleep(600)
      check('e 点视频:不放视频,也不拿走那张图', (await tags()) === '改这张*,参考图', await tiles())
      await blank()
      check('e 点空白:只拿走画布放的那张', await until(async () => (await tags()) === '参考图'), await tiles())
      // 拖动、多选、框选
      let at = await item(P.wide.name).boundingBox()
      await win.mouse.move(at.x + 30, at.y + 30); await win.mouse.down(); await win.mouse.move(at.x + 60, at.y + 40, { steps: 6 }); await win.mouse.up(); await sleep(700)
      check('e 拖动不触发', (await tags()) === '参考图', await tiles())
      await item(P.tall.name).click({ position: LOW, modifiers: ['Shift'] }); await sleep(700)
      check('e 多选不触发', (await tags()) === '参考图', await tiles())
      const stage = await win.locator(`${root} .ims-stage`).boundingBox()
      await blank(); await fit()
      await win.mouse.move(stage.x + 8, stage.y + 8); await win.mouse.down(); await win.mouse.move(stage.x + stage.width - 30, stage.y + stage.height * .6, { steps: 10 }); await win.mouse.up(); await sleep(700)
      check('e 框选不触发', (await tags()) === '参考图', await tiles())
      await blank(); await item(P.wide.name).click({ position: { x: 20, y: 20 } }); await until(async () => (await tags()).includes('改这张'))
      await chat('film').locator('.mk-tile[data-from-works] .att-tile-x, .mk-tile[data-from-works] button').first().click({ force: true }); await sleep(600)
      const kept = (await board('film')).images.length, box = chat('film').locator('.t2c-ta').first()
      await blank(); await box.click(); await item(P.wide.name).click({ position: { x: 20, y: 20 } }); await until(async () => (await tags()).includes('改这张'))
      await win.keyboard.type('ab'); await win.keyboard.press('Backspace'); await sleep(600)
      check('e 打着字点图:接着打字,退格不删画布上的图', (await box.evaluate((e) => e.value ?? e.textContent)) === 'a' && (await board('film')).images.length === kept, await box.evaluate((e) => e.value ?? e.textContent))
      await box.fill(''); await chat('film').locator('.mk-tile[data-from-works] button').first().click({ force: true }); await sleep(600)
      check('e 用户拿掉了那张', (await tags()) === '参考图', await tiles())
      await blank(); check('e 之后点空白什么都不动', (await tags()) === '参考图', await tiles())
      check('e 到这里什么都没发', stub.seen.runs.length === runs, stub.seen.runs.length - runs)
      await item(P.wide.name).click({ position: { x: 20, y: 20 } }); await until(async () => (await tags()).includes('改这张'))
      await say('film', '把天空改成黄昏', []); await until(async () => stub.seen.runs.length > runs); await sleep(1500)
      check('e 发出去带着两张图,输入框清空', !(await tiles()).length && (JSON.stringify(stub.seen.runs[runs]).match(/"mimeType":"image\/png"/g) || []).length === 2, await tiles())
      await chat('film').locator('input[type="file"]:not([accept])').first().setInputFiles(own); await until(async () => (await tiles()).length === 1)
      await blank(); check('e 发过之后点空白:后来加的图不动', (await tags()) === '参考图', await tiles())
      await chat('film').locator('.mk-tile button').first().click({ force: true }); await sleep(500)
    })
    await step('f', async () => {
      await unfold(); await fit(); await blank()
      const runs = stub.seen.runs.length
      await item(P.wide.name).click({ position: { x: 20, y: 20 } }); await until(async () => (await tags()) === '改这张*')
      await win.locator('.agent-desk [data-action="film"]').click()
      check('f 切到视频,这张在首帧,只有一份', await until(async () => (await tags()) === '首帧*'), await tiles())
      await sleep(800); await shot('make-video')
      check('f 没发送、没开拍', stub.seen.runs.length === runs && !video.shoots.length, null)
      await item(P.tall.name).click({ position: LOW }); await sleep(900)
      check('f 视频里点另一张:换掉首帧', (await tags()) === '首帧*' && (await tiles()).length === 1, await tiles())
      await blank(); check('f 点空白:拿走', await until(async () => !(await tiles()).length), await tiles())
    })
    await step('g', async () => {
      await unfold(); await fit(); await blank()
      const runs = stub.seen.runs.length
      await item(P.wide.name).click({ position: { x: 20, y: 20 } }); await sleep(500)
      const button = win.locator('.agent-desk [data-action="storyboard"]')
      await button.dblclick().catch(() => {}); await sleep(1500)
      const adds = () => video.changes.filter((c) => c.change.do === 'add')
      check('g 加了一个镜头,和用户自己加的一样', adds().length === 1 && JSON.stringify(adds()[0]) === JSON.stringify({ change: { do: 'add' }, plugins: ['reel'] }) && video.board.shots.length === 1, video.changes)
      const card = video.tickets.find((x) => x.id === video.board.shots[0].cards[0])
      check('g 首帧是这张图,描述空着,没拍', card.frames.first?.name.startsWith('潮汐-主视觉') && card.prompt === '' && card.state === 'draft', { ...card, data: undefined })
      await shot('to-storyboard')
      if (!await button.count()) await item(P.wide.name).click({ position: { x: 20, y: 20 } })
      await button.click(); await sleep(1200)
      check('g 再点一次不再加', adds().length === 1, adds().length)
      check('g 没发消息、没开拍', stub.seen.runs.length === runs && !video.shoots.length, video.shoots)
      await blank()
    })
    await step('d', async () => {
      await unfold(); await fit()
      await item('海面推近-2').click({ position: { x: 12, y: 12 } }); await sleep(300)
      await win.keyboard.press('Delete')
      check('d 点一下再按删除键:删得掉', await until(async () => (await board('film')).images.length === 3), (await board('film')).images.length)
      video.tickets = [...video.tickets, ticket(2, [ready(0, '灯塔亮起.mp4')])]
      await say('film', '再拍一段', filmed(2))
      check('d 新片子收进来,删掉的不回来', await until(async () => { const n = (await board('film')).images.map((i) => i.name).join(); return n.includes('灯塔亮起') && !n.includes('推近-2') }, 25_000), (await board('film')).images.map((i) => i.name))
      await sleep(1200)
      await reload(); await open('film'); await sleep(2500)
      check('d 重新打开也不回来、不重复', (await board('film')).images.length === 4 && !(await board('film')).images.some((i) => i.name.includes('推近-2')), (await board('film')).images.map((i) => i.name))
    })
    await step('h', async () => {
      // 旧格式的一块(没有 elements / order / video),和一块里有一条坏的视频记录
      const seeded = await win.evaluate(async () => {
        const name = (await indexedDB.databases()).map((d) => d.name).find((n) => n && n.startsWith('forsion-image-studio'))
        const db = await new Promise((ok, no) => { const q = indexedDB.open(name); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error) })
        const store = db.transaction('boards', 'readwrite').objectStore('boards')
        const all = await new Promise((ok) => { const q = store.getAll(); q.onsuccess = () => ok(q.result) })
        const film = all.find((b) => b.sessionId === 'film'), still = film.images.filter((i) => !i.video)
        const { video: _v, ...first } = still[0]
        store.put({ version: 1, id: 'chat:old', name: '上周的海报', updatedAt: Date.now(), sessionId: 'old', images: [{ ...first, id: 'o1', name: '旧图.png', x: 0, y: 0 }], collected: [] })
        store.put({ ...film, updatedAt: Date.now(), images: film.images.map((i) => i.video && i.name.includes('推近-1') ? { ...i, video: { ticket: '../x', index: -4 } } : i) })
        await new Promise((ok) => { store.transaction.oncomplete = ok }); db.close()
        return film.images.length
      })
      await reload(); await open('film'); await unfold(); await fit()
      const shown = await win.locator(`${root} .ims-layer`).count(), clips = await win.locator(`${root} .ims-clip`).count()
      check('h 坏的视频记录只丢它自己:图都在,那条变成一张图', shown === seeded && clips === 1, { shown, clips, seeded })
      video.gone = true
      await item('灯塔亮起').locator('.ims-clip-play').click()
      check('h 文件没了:封面还在,写着「文件不在了」', await until(async () => (await item('灯塔亮起').locator('.ims-clip-foot').textContent()) === '文件不在了') && await item('灯塔亮起').locator('svg image').count() === 1, null)
      await shot('gone'); video.gone = false
      await item('灯塔亮起').locator('.ims-clip-play').click()
      check('h 文件回来了:再点就放', await until(async () => (await playing())[0]?.t > .1), await playing())
      await open('old')
      const old = await until(async () => { const b = await board('old'); return b?.images.length === 2 && b })
      check('h 旧格式的画布照常打开、照常收图', old && old.images[0].id === 'o1' && old.name === '上周的海报', old || await board('old'))
    })
    await step('i', async () => {
      await open('look'); await until(async () => (await board('look'))?.images.length === 1); await sleep(800); await unfold(); await fit()
      await item(P.look.name).click({ position: { x: 20, y: 20 } }); await sleep(900)
      const row = await win.evaluate(() => [...document.querySelectorAll('.agent-desk .ims-works-pick button')].map((b) => b.textContent.trim()))
      check('i 没声明 composer.make:图旁还是原来几样', row.join() === '去除背景,扩展画面,裁切,下载,图像工作室', row)
      check('i 也不进输入框', !await chat('look').locator('.mk-tile, .att-tile').count(), null)
      await win.locator('.agent-desk [data-action="studio"]').click(); await sleep(1800)
      await open('film'); await unfold(); await fit(); await blank()
      const box = await item('灯塔亮起').boundingBox(); await win.mouse.click(box.x + 12, box.y + 12); await sleep(300)
      await win.locator('.agent-desk [data-action="studio"]').click(); await sleep(2000)
      const studio = win.locator('.ims:not(.ims-works):visible').first()
      await win.evaluate(() => { const b = [...document.querySelectorAll('.ims:not(.ims-works) .ims-toolbar button')].filter((e) => e.getClientRects().length); b[b.length - 1]?.click() }); await sleep(900)
      const inspector = await win.evaluate(() => { const p = document.querySelector('.ims-inspector'); return p && { crop: !!p.querySelector('.ims-transform, .ims-adjustments'), ai: !!p.querySelector('.ims-ai, [class*="ims-ai"]'), actions: [...p.querySelectorAll('.ims-panel-actions button')].map((b) => b.textContent.trim()) } })
      check('i 图像工作室里选中视频:没有裁切、调整和 AI 编辑', inspector && !inspector.crop && !inspector.ai && inspector.actions.join() === '创建副本,下载视频', inspector)
      await shot('studio')
      await studio.locator('.ims-layer').filter({ hasText: P.wide.name }).first().click({ position: { x: 20, y: 20 } }); await sleep(900)
      await open('film')
      check('i 图像工作室里点图不进输入框', !(await tiles()).length, await tiles())
    })
    await step('j', async () => {
      await win.evaluate(() => { localStorage.setItem('forsion_theme_pref', 'dark') }); await reload()
      await open('film'); await unfold(); await fit(); await blank()
      await item(P.wide.name).click({ position: { x: 20, y: 20 } }); await until(async () => (await tiles()).length === 1); await sleep(600)
      await shot('dark'); await blank()
      const box = await item('灯塔亮起').boundingBox(); await win.mouse.click(box.x + 12, box.y + 12); await sleep(300)
      await item('灯塔亮起').locator('.ims-clip-play').click(); await until(async () => (await playing())[0]?.t > .2); await shot('dark-playing', false)
      await win.evaluate(() => { localStorage.setItem('forsion_theme_pref', 'light') }); await reload()
      await size(1180, 800); await sleep(900); await open('film'); await unfold(); await fit(); await blank()
      await item(P.wide.name).click({ position: { x: 14, y: 14 } }); await sleep(900)
      const inside = await win.evaluate(() => { const el = document.querySelector('.agent-desk .ims-works-pick'), area = document.querySelector('.agent-desk .ims-stage')?.getBoundingClientRect(), r = el?.getBoundingClientRect(); return r && { ok: r.left >= area.left - 1 && r.right <= area.right + 1 && r.top >= area.top - 1 && r.bottom <= area.bottom + 1, w: Math.round(r.width), h: Math.round(r.height), area: Math.round(area.width) } })
      check('j 窄:图旁那排在画布里面', inside?.ok, inside)
      await shot('narrow')
    })
    check('全程没有开拍', !video.shoots.length, video.shoots)
    check('渲染进程没有被重载过', !/renderer recover/.test(mainLog.join('')), null)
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
