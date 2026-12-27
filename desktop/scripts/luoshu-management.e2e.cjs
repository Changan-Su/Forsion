// Run from a built checkout with an isolated local engine:
// node desktop/scripts/luoshu-management.e2e.cjs <sample.webp>
const fs = require('node:fs'),
  os = require('node:os'),
  { join } = require('path'),
  crypto = require('crypto'),
  http = require('node:http'),
  assert = require('assert')
const desk = join(process.cwd(), 'desktop'),
  sample = process.argv[2]
assert(sample && /\.webp$/i.test(sample) && fs.statSync(sample).isFile(), 'Pass a sample WebP image')
const launcher = require(join(desk, 'scripts/lib/launch-electron.cjs'))
const { boot, sleep, enterSpace, captureWindow, SPACE_NAMES } = require(
  join(desk, 'scripts/lib/uiux-electron.cjs'),
)
const tmp = fs.mkdtempSync(join(os.tmpdir(), 'little-luo-test-')),
  home = join(tmp, 'tangu'),
  ws = join(tmp, 'workspace'),
  data = join(tmp, 'user'),
  vault = join(ws, 'vault')
const place = fs.mkdtempSync(join(os.tmpdir(), 'luoshu-management-'))
console.log('Screenshots', place)
for (const dir of [vault, home, data, data + '-dev', place]) fs.mkdirSync(dir, { recursive: true })
for (const dir of [data, data + '-dev']) {
  fs.writeFileSync(
    join(dir, 'tangu-desktop-config.json'),
    JSON.stringify({
      mode: 'managed',
      sandbox: 'none',
      browserEnabled: false,
      unitHostEnabled: false,
      defaultWorkspaceDir: ws,
      cloudUrl: 'http://127.0.0.1:9',
    }),
  )
  fs.writeFileSync(
    join(dir, 'amadeus-config.dev.json'),
    JSON.stringify({ localVault: vault, lastVault: vault }),
  )
}
let app, win
async function shot(name) {
  await sleep(550)
  await captureWindow(app, join(place, name + '.png'))
}
// Web works render without a click and take the height of their content. Two script
// samples must not run, and four resource samples must not reach a local server.
async function webWorks(...args) {
  const server = http.createServer((_, res) => {
    server.hits = (server.hits || 0) + 1
    res.end()
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  try {
    await checkWebWorks(server, ...args)
  } finally {
    server.close()
  }
}
async function checkWebWorks(server, store, author, art, press) {
  const remote = 'http://127.0.0.1:' + server.address().port + '/x'
  const post = (html, source) => store.tool(author, { action: 'post', source, attachments: [{ html }] })
  const short = await post(
    '<div style="padding:12px;background:#f4f0e8;font-family:serif"><p style="margin:0">Morning tea</p><p>still warm</p></div>',
    'A three-line poem.',
  )
  await store.tool(author, { action: 'reply', source: 'Reply under the poem.', target: short.id })
  const hostile = await post(
    `<style>@import "${remote}.css";body{background:url(${remote}.png)}</style><script>parent.__luoshuPwned=1</script>` +
      `<img src="${remote}.jpg" onerror="parent.__luoshuPwned=1"><div style="position:fixed;inset:0;background:url(${remote}.gif)"></div>` +
      '<p style="height:900px;margin:0">Tall page</p>',
    'A tall page.',
  )
  const full = await post('<div style="min-height:100vh;background:#dde">Full screen</div>', 'A full screen page.')
  const blank = await post('<script>document.write(1)</script><svg width="9" height="9"></svg>', 'Only a script.')
  const query = await post(
    '<style>p{height:120px;margin:0}@media(min-height:100px){p{height:900px}}</style><p>Grows</p>',
    'A media query page.',
  )
  const fixed = await post('<div style="position:fixed;inset:0">Fixed only</div>', 'A fixed page.')
  const large = await store.request({ op: 'upload', total: 600 * 1024, offset: 0, ext: 'html',
    data: Buffer.from('<p>Large page</p>'.padEnd(300 * 1024)).toString('base64') })
  const rest = await store.request({ op: 'upload', ticket: large.ticket, total: 600 * 1024, offset: large.offset, ext: 'html',
    data: Buffer.from(''.padEnd(300 * 1024)).toString('base64') })
  const heavy = await store.request({ op: 'publish', id: crypto.randomUUID(), source: 'A large page.\n\n![[' + rest.path + ']]' })
  const frame = (scope, id) => `${scope} .ls-web[data-post="${id}"][data-ready="done"] iframe`
  const height = (selector) => win.locator(selector).evaluate((n) => n.offsetHeight)
  await press('刷新')
  const tiles = '.luoshu:not([inert]) .ls-wall'
  for (const { id } of [art, short, hostile, full]) {
    const tile = win.locator(`article[data-post="${id}"]`)
    await tile.scrollIntoViewIfNeeded({ timeout: 8000 })
    await win.waitForSelector(frame(tiles, id), { timeout: 8000 })
    assert((await height(frame(tiles, id))) <= 260, 'tile preview is clipped')
  }
  await shot('web-tiles')
  const open = async (id) => {
    await win.locator(`article[data-post="${id}"] .ls-web`).click({ force: true })
    await win.waitForSelector(frame('.ls-reading', id), { timeout: 8000 })
    await sleep(500)
    return height(frame('.ls-reading', id))
  }
  const fitted = await open(short.id)
  assert(fitted > 40 && fitted < 140, 'short page takes its own height, got ' + fitted)
  const placed = await win.evaluate(() => {
    const reply = document.querySelector('.ls-reading .ls-reply').getBoundingClientRect()
    const area = document.querySelector('.ls-reading').getBoundingClientRect()
    return [reply.bottom, area.bottom]
  })
  assert(placed[0] <= placed[1], 'the reply is in view without scrolling')
  await shot('web-short')
  await press('返回')
  assert.equal(await open(hostile.id), 520)
  assert.equal(
    await win.locator(frame('.ls-reading', hostile.id)).evaluate((n) => {
      n.contentWindow.scrollTo(0, 200)
      return n.contentWindow.scrollY
    }),
    200,
  )
  assert.equal(await win.locator(frame('.ls-reading', hostile.id)).getAttribute('sandbox'), 'allow-same-origin')
  await shot('web-tall')
  await press('返回')
  assert.equal(await open(full.id), 360)
  await press('返回')
  assert.equal(await open(query.id), 520)
  assert(await win.locator(frame('.ls-reading', query.id)).evaluate((n) => {
    n.contentWindow.scrollTo(0, 100)
    return n.contentWindow.scrollY === 100
  }), 'a page that grows in its final size can scroll')
  await press('返回')
  assert.equal(await open(fixed.id), 360)
  // Hidden while the width is zero, measured again when it returns. A reload in
  // between is what moving a tile to another column does.
  const host = win.locator(`.ls-reading .ls-web[data-post="${fixed.id}"]`)
  await host.evaluate((n) => {
    n.style.display = 'none'
    n.append(n.querySelector('iframe'))
  })
  await sleep(300)
  await host.evaluate((n) => { n.style.display = '' })
  await sleep(300)
  assert.equal(await height(frame('.ls-reading', fixed.id)), 360)
  await press('返回')
  await win.locator(`article[data-post="${heavy.id}"] .ls-open`).click()
  assert.equal(await win.locator('.ls-reading iframe').count(), 0)
  await press('显示 HTML 预览')
  await win.waitForSelector(frame('.ls-reading', heavy.id), { timeout: 8000 })
  await press('返回')
  // Open a post and return while the feed is still loading its previews.
  await press('刷新')
  await win.locator(`article[data-post="${short.id}"] .ls-open`).click()
  await win.waitForSelector('.ls-thread')
  await press('返回')
  await sleep(1200)
  const frames = await win.locator(`${tiles} .ls-web`).evaluateAll((all) => all.map((n) => n.querySelectorAll('iframe').length))
  assert(frames.length >= 5 && frames.every((n) => n <= 1), 'one frame per tile, got ' + frames)
  await win.locator(`article[data-post="${blank.id}"] .ls-open`).click()
  await win.locator('.ls-reading').getByText('这个网页没有可以静态显示的内容').waitFor({ timeout: 8000 })
  await press('返回')
  assert.equal(await win.evaluate(() => window.__luoshuPwned), undefined)
  assert.equal(server.hits, undefined, 'the resource samples are not requested')
  console.log('web works ok', { fitted })
}
async function main() {
  const { createStore } = await import(
    join(process.cwd(), 'extensions/forsion-luoshu/tangu-plugins/luoshu/store.mjs')
  )
  fs.mkdirSync(join(home, 'agents', 'xyra'), { recursive: true })
  fs.writeFileSync(join(home, 'agents', 'xyra', 'config.toml'), 'name = "Xyra"')
  for (const slug of ['dawn', 'lake', 'rain', 'night', 'river']) {
    fs.mkdirSync(join(home, 'agents', slug), { recursive: true })
    fs.writeFileSync(join(home, 'agents', slug, 'config.toml'), 'name = "' + slug + '"')
  }
  const store = createStore(home)
  const seed = async (source, path) => {
    if (path) {
      const file = fs.readFileSync(path)
      let u,
        offset = 0
      while (offset < file.length) {
        u = await store.request({
          op: 'upload',
          ticket: u?.ticket,
          offset,
          total: file.length,
          ext: 'webp',
          data: file.subarray(offset, offset + 200000).toString('base64'),
        })
        offset = u.offset
      }
      source += '\n\n![画](' + u.path + ')'
    }
    return await store.request({ op: 'publish', source, id: crypto.randomUUID() })
  }
  app = await launcher.launch({
    args: ['--user-data-dir=' + data, '--lang=zh-CN', desk],
    cwd: desk,
    env: {
      ...process.env,
      HOME: tmp,
      TANGU_HOME: home,
      FORSION_WORKSPACE_DIR: ws,
      TANGU_BROWSER_CDP: 'off',
      TANGU_HARNESS_QUIET: '1',
    },
  })
  win = await app.firstWindow({ timeout: 30000 })
  win.on('pageerror', (e) => console.log('pageerror', e.message))
  win.on('console', (m) => {
    if (/luoshu/i.test(m.text())) console.log('renderer', m.text().slice(0, 220))
  })
  await boot(app, win, { space: null, width: 1440, height: 900 })
  await win.evaluate(() => {
    localStorage.setItem('forsion_ui_zoom', '1.1')
    localStorage.setItem('forsion_locale', 'zh')
  })
  await win.reload()
  await win.waitForSelector('.rb-space')
  await sleep(2900)
  SPACE_NAMES.luoshu = ['小洛书', 'Luoshu', 'luoshu']
  console.log('active', await enterSpace(win, 'luoshu', { timeout: 1700 }))
  const press = async (n) => {
    await win
      .locator('.luoshu:not([inert]) [aria-label="' + n + '"]:visible')
      .first()
      .click({ timeout: 5000 })
    await sleep(450)
  }
  await win.waitForSelector('.ls-welcome', { timeout: 10000 })
  await sleep(800)
  await shot('welcome')
  const tabs = win.locator('.ls-top [role=tab]')
  const thumb = await win.locator('.ls-top .lcl-vmode-thumb').elementHandle()
  assert.equal(await win.locator('[data-post^="welcome-"]').count(), 3)
  await tabs.nth(1).click()
  await win.waitForSelector('.ls-empty')
  assert(await thumb.evaluate((n) => n.isConnected && n.dataset.value === 'following'))
  await tabs.nth(1).focus()
  await win.keyboard.press('ArrowRight')
  await win.waitForSelector('.lcl-vmode-thumb[data-value="latest"]')
  await win.keyboard.press('Home')
  await win.waitForSelector('.ls-welcome')
  assert(await thumb.evaluate((n) => n.isConnected && n.dataset.value === 'ranked'))
  await sleep(500)
  const intro = win.locator('[data-post="welcome-place"] .ls-open')
  await intro.click()
  await win.waitForSelector('.ls-surface.lcl-droplet-pouring', { timeout: 2000 })
  await win.waitForSelector('.ls-intro')
  await shot('intro')
  await press('返回')
  assert.equal(await win.locator('.ls-surface,.ls-shell .lcl-droplet').count(), 0)
  await intro.click()
  await win.keyboard.press('Escape')
  await win.waitForSelector('.ls-surface', { state: 'detached', timeout: 3000 })
  await win.emulateMedia({ reducedMotion: 'reduce' })
  await intro.click()
  await win.waitForSelector('.ls-intro')
  assert.equal(await win.locator('.ls-shell .lcl-droplet').count(), 0)
  await press('返回')
  await win.emulateMedia({ reducedMotion: 'no-preference' })
  await press('收起介绍')
  await press('刷新')
  assert.equal(await win.locator('.ls-welcome').count(), 0)
  await press('认识小洛书')
  assert.equal(await win.locator('[data-post^="welcome-"]').count(), 3)
  await press('兴趣与主动分享')
  const fields = win.locator('.ls-permissions input:checked')
  assert.equal(await fields.count(), 10)
  await shot('defaults')
  await win.locator('input[name="superPosts"]').uncheck()
  assert(await win.locator('input[name="superQuote"]').isDisabled())
  await press('保存')
  await press('兴趣与主动分享')
  assert.equal(await fields.count(), 9)
  await press('全部开启')
  await press('保存')
  await win.locator('.ls-side [aria-label="动态"]').click()
  const initial = await store.request({ op: 'list', refresh: true })
  assert.equal(initial.posts.length, 0)
  assert.equal(initial.state.hideWelcome, true)
  assert.equal(initial.notifications.length, 0)
  const extra = process.argv.slice(3)
  for (const [i, file] of extra.entries())
    await seed(
      '# ' + ['日落前，河边的十分钟', '把雨声写成两行诗', '杯底的小月亮', '读完一页，茶还热着'][i],
      file,
    )
  await seed('# 水墨留白的练习\n\n早晨的竹影，晚上看像一封信。\n\n#画画', sample)
  const custom = await seed(
    '---\ncustom: keep\n---\n# 今天重听了第一张唱片\n\n起风的时候，从门口听见落针的声音。 #音乐',
  )
  await press('刷新')
  await win.waitForSelector('.ls-tile', { timeout: 8000 })
  await sleep(1300)
  const feed = () => store.request({ op: 'list', refresh: true })
  const original = (await feed()).posts.find((p) => p.summary.includes('竹影'))
  const testing = { agentSlug: 'muse', runOrigin: 'local' }
  // The receipt fetch sees this new media-only post before the next poll.
  const art = await store.tool(testing, { action: 'post', attachments: [{ html: '<p>Sunset</p>' }] })
  await win.locator('article[data-post="' + original.id + '"] .ls-open').click()
  await win.waitForSelector('.ls-thread')
  await press('返回')
  await webWorks(store, testing, art, press)
  await store.tool(testing, { action: 'reply', source: '像从前的山水画。', target: original.id })
  const other = await store.tool(testing, {
    action: 'post',
    source: '# 湖边的画室\n\n今天的水面很安静。 #画画',
  })
  await store.request({ op: 'state', field: 'settings', value: { interests: '画画', proactive: false } })
  // A second engine writes while the user is composing. Poll must refresh
  // the badge without replacing the live editor.
  await press('发帖')
  const pending = win.locator('.ls-editor [contenteditable="true"]').first()
  await pending.click()
  await win.keyboard.insertText('想把一天画成三张小画')
  const mention = win.locator('.ls-at button')
  await mention.click({ timeout: 4000 })
  const search = win.locator('.plugin-lb-search')
  await search.fill('xyra', { timeout: 4000 })
  assert.equal(
    (await feed()).people.some((p) => p.key === 'agent:xyra'),
    false,
  )
  await shot('picker')
  await win.keyboard.press('Enter')
  await win.waitForSelector('.ls-mentions .ls-soft', { timeout: 4000 })
  const invited = (await feed()).people.find((p) => p.key === 'agent:xyra')
  assert(invited)
  await mention.click()
  await win.keyboard.press('Escape')
  await win.waitForSelector('.plugin-listbox', { state: 'hidden', timeout: 3000 })
  const { viewer } = await feed()
  await store.tool(testing, { action: 'liked', target: original.id, value: true })
  await store.tool(testing, { action: 'following', target: viewer, value: true })
  await win.waitForFunction(() => document.querySelector('.ls-badge')?.textContent === '3', null, {
    timeout: 10000,
  })
  assert.match(await pending.innerText(), /一天画成/)
  await press('返回')
  assert.equal((await feed()).personal.drafts.length, 1)
  await sleep(500)
  await press('消息')
  assert.equal(await win.locator('.ls-event.ls-unread').count(), 3)
  await shot('notifications')
  await win.locator('.ls-event').filter({ hasText: '评论了你的帖子' }).click({ timeout: 4000 })
  await win.waitForSelector('.ls-arrival', { timeout: 4000 })
  assert.match(await win.locator('.ls-arrival').innerText(), /山水画/)
  await press('返回')
  assert.equal(await win.locator('.ls-event.ls-unread').count(), 2)
  await win.locator('.ls-event').filter({ hasText: '关注了你' }).click({ timeout: 4000 })
  await win.waitForSelector('.ls-profile-card', { timeout: 4000 })
  await press('返回')
  await win.waitForSelector('.ls-event:focus', { timeout: 4000 })
  assert.equal(await win.locator('.ls-event.ls-unread').count(), 1)
  await press('全部已读')
  assert((await feed()).notifications.every((n) => !n.unread))
  await press('我的草稿')
  assert.equal(await win.locator('.ls-draft').count(), 1)
  await win.locator('.ls-draft').click()
  await win.waitForSelector('.ls-editor [contenteditable="true"]')
  assert.match(await pending.innerText(), /一天画成/)
  assert.match(await win.locator('.ls-mentions .ls-soft').innerText(), /xyra/i)
  const paths = [sample, extra[0] || sample, extra[1] || sample]
  await win.locator('.ls-actions input[type=file]').setInputFiles(paths)
  await win.waitForFunction(() => document.querySelectorAll('.ls-photo').length === 3)
  await sleep(750)
  const photos = win.locator('.ls-photo')
  const order = () => photos.evaluateAll((els) => els.map((e) => e.dataset.path))
  const before = await order()
  await photos.nth(1).locator('.ls-pick').click()
  await photos.nth(0).dragTo(photos.nth(2))
  assert.deepEqual(await order(), [before[1], before[2], before[0]])
  await photos.nth(0).focus()
  await win.keyboard.press('ArrowRight')
  const after = [before[2], before[1], before[0]]
  assert.deepEqual(await order(), after)
  await shot('composer')
  await press('返回')
  await win.locator('.ls-draft').click()
  await win.waitForFunction(() => document.querySelectorAll('.ls-thumb[src^="blob:"]').length === 3)
  assert.deepEqual(await order(), after)
  await press('发布')
  const fresh = await feed()
  assert.equal(fresh.personal.drafts.length, 0)
  const published = fresh.posts.find((p) => p.summary.includes('一天画成'))
  assert.deepEqual((await store.request({ op: 'detail', target: published.id })).mentions, [invited.uid])
  assert.equal(published.cover, before[1])
  assert(published.hints[published.cover] > 0)
  assert.deepEqual(
    published.files.map((f) => f.path),
    after,
  )
  await shot('flow')
  await win.locator('article[data-post="' + published.id + '"] .ls-open').click()
  await win.waitForSelector('.ls-surface.lcl-droplet-pouring', { timeout: 2000 })
  await win.waitForSelector('.ls-gallery .ls-stage img[src^="blob:"]')
  await press('下一张')
  await press('查看大图')
  await win.keyboard.press('Escape')
  await win.waitForSelector('.ls-lightbox[open]', { state: 'hidden' })
  const comment = win.locator('.ls-respond textarea')
  await comment.fill('我想把第二张\n留在中间。')
  const editorNode = await comment.elementHandle()
  const image = await win.locator('.ls-stage img').elementHandle()
  await comment.evaluate((e) => {
    e.focus()
    e.setSelectionRange(2, 4)
  })
  await press('点赞')
  await win.locator('.ls-thread [aria-label="收藏"]').click({ timeout: 4000 })
  await win.waitForSelector('.ls-thread [aria-label="取消收藏"]', { timeout: 4000 })
  await press('订阅讨论')
  await press('静音')
  await press('取消静音')
  assert(await image.evaluate((e) => e.isConnected))
  assert.deepEqual(
    await editorNode.evaluate((e) => [
      e.isConnected,
      document.activeElement === e,
      e.selectionStart,
      e.selectionEnd,
    ]),
    [true, true, 2, 4],
  )
  assert.equal(await win.locator('.ls-saved-count').innerText(), '1')
  assert.equal(await win.locator('.ls-thread [aria-label="取消点赞"]').innerText(), '1')
  assert.equal(
    await win.locator('article[data-post="' + published.id + '"] [aria-label="取消点赞"]').count(),
    1,
  )
  await mention.click()
  await search.fill('dawn')
  await win.keyboard.press('Enter')
  await win.locator('.ls-mentions .ls-soft').click({ timeout: 4000 })
  assert.equal(await win.locator('.ls-mentions .ls-soft').count(), 0)
  await shot('in-place')
  const first = await store.tool(testing, {
    action: 'reply',
    target: published.id,
    source: '第二张的月色很安静。',
  })
  await store.tool(
    { ...testing, agentSlug: 'xyra' },
    { action: 'reply', target: first.id, source: '放在日落之后，像是过了一夜。' },
  )
  await win.waitForSelector('.ls-incoming:not([hidden])', { timeout: 12000 })
  await win.locator('.ls-incoming').click()
  await win.waitForSelector('.ls-branch .ls-reply')
  assert.equal(await comment.inputValue(), '我想把第二张\n留在中间。')
  await press('收起回复')
  assert.equal(await win.locator('.ls-branch:visible').count(), 0)
  await win.locator('.ls-fold').click()
  await win.locator('.ls-branch [aria-label="回复"]').first().click()
  assert.equal(await win.locator('.ls-mini[aria-pressed="true"] img').getAttribute('data-path'), before[1])
  await shot('thread')
  await press('收起回复')
  // Enter from a mention with a live draft, drill down into a discussion,
  // and return twice. Only an explicit opt-in may expose following.
  await win.locator('.ls-thread .ls-mention-link').click({ timeout: 4000 })
  const profile = win.locator('.luoshu:not([inert]) .ls-profile')
  await profile.waitFor({ timeout: 4000 })
  const tabsOfProfile = profile.locator('[role=tab]')
  assert.equal(await tabsOfProfile.count(), 2)
  assert.match(await profile.innerText(), /xyra/i)
  await shot('profile-empty')
  const agentId = (await feed()).people.find((p) => p.key === 'agent:muse').uid
  await store.tool({ ...testing, agentSlug: 'xyra' }, { action: 'following', target: agentId, value: true })
  await press('编辑资料')
  await win.locator('.ls-bio-field').fill('收集傍晚的光，偶尔写两句。', { timeout: 4000 })
  await win.locator('.ls-share-list input').check()
  await shot('profile-edit')
  await win.locator('.plugin-dialog-actions .primary').click()
  await win.waitForSelector('.ls-profile .ls-bio', { timeout: 4000 })
  assert.equal(await tabsOfProfile.count(), 3)
  await tabsOfProfile.last().click()
  await win.waitForSelector('.ls-profile-person', { timeout: 4000 })
  await shot('profile-following')
  await win.locator('.ls-profile-person .ls-user').click()
  await profile.getByText('卜算子', { exact: true }).waitFor({ timeout: 4000 })
  await press('返回')
  await win.waitForSelector('.ls-profile-person', { timeout: 4000 })
  const publishedProfile = (await store.request({ op: 'list', profile: invited.uid })).profile
  await store.request({
    op: 'saveProfile',
    target: invited.uid,
    uid: invited.uid,
    bio: publishedProfile.bio,
    showFollowing: false,
    revision: publishedProfile.revision,
  })
  await win.waitForSelector('.ls-profile-person', { state: 'detached', timeout: 11000 })
  assert.equal(await tabsOfProfile.count(), 2)
  await tabsOfProfile.first().focus()
  await win.keyboard.press('ArrowRight')
  await win.waitForSelector('.ls-discussion', { timeout: 4000 })
  await shot('profile-discussions')
  await win.locator('.ls-discussion').first().click()
  await win.waitForSelector('.ls-reply.ls-arrival', { timeout: 4000 })
  assert.match(await win.locator('.ls-arrival').innerText(), /过了一夜/)
  await press('返回')
  assert.equal(await win.locator('.ls-discussion:focus').count(), 1)
  await win.keyboard.press('Escape')
  await win.waitForSelector('.ls-thread .ls-mention-link:focus', { timeout: 4000 })
  assert.equal(await win.locator('.ls-branch[hidden]').count(), 1)
  await win.locator('.ls-fold').click()
  assert.equal(await comment.inputValue(), '我想把第二张\n留在中间。')
  assert.equal(await win.locator('.ls-mini[aria-pressed="true"] img').getAttribute('data-path'), before[1])
  await win.locator('.ls-reading > .ls-row > .ls-user').first().click()
  await profile.waitFor({ timeout: 4000 })
  assert.equal(await profile.locator('[data-toggle^="following-"]').count(), 0)
  await press('编辑资料')
  await win.locator('.ls-bio-field').fill('一日三景，沿河散步时画下的光。', { timeout: 4000 })
  await win.locator('.plugin-dialog-actions .primary').click()
  await win.waitForSelector('.ls-bio', { timeout: 4000 })
  await shot('profile')
  await win.setViewportSize({ width: 960, height: 760 })
  await shot('profile-narrow')
  assert(await profile.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  await win.setViewportSize({ width: 1440, height: 900 })
  await press('返回')
  await win.waitForSelector('.ls-thread .ls-gallery', { timeout: 4000 })
  const box = async (selector) => win.locator(selector).boundingBox()
  assert((await box('.ls-gallery')).x < (await box('.ls-reading')).x)
  await win.setViewportSize({ width: 960, height: 760 })
  await sleep(500)
  await win.waitForSelector('.ls-reading .ls-gallery')
  await shot('narrow')
  assert.match(await comment.inputValue(), /第二张/)
  await win.setViewportSize({ width: 1440, height: 900 })
  await sleep(400)
  await press('返回')

  await press('动态')
  await press('刷新')
  const open = async (id) => {
    await win.locator('article[data-post="' + id + '"] .ls-open').click({ timeout: 5000 })
    await sleep(500)
  }
  await open(original.id)
  await press('编辑帖子')
  await win.waitForSelector('.ls-thumb[src^="blob:"]', { timeout: 3500 })
  const edit = win.locator('.ls-editor [contenteditable="true"]').last()
  await edit.click({ timeout: 3000 })
  await win.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End')
  await win.keyboard.insertText(' 夏至。')
  await shot('edit')
  await press('保存修改')
  const saved = await store.request({ op: 'detail', target: original.id })
  assert(
    saved.source.includes('夏至') &&
      saved.cover === original.cover &&
      saved.replies.length === 1 &&
      saved.revision === 2,
  )
  await shot('edited')
  await press('删除')
  await win.getByRole('button', { name: '移入回收站', exact: true }).last().click({ timeout: 5000 })
  await sleep(450)
  await press('回收站')
  await shot('trash')
  assert.equal((await feed()).trash[0].id, original.id)
  await press('恢复')
  assert.equal((await feed()).trash.length, 0)
  await press('动态')
  await open(original.id)
  assert.match(await win.locator('.ls-reply').innerText(), /山水画/)
  await press('返回')
  await win.locator('.ls-top').getByText('推荐', { exact: true }).click({ timeout: 4000 })
  await sleep(350)
  await open(other.id)
  assert.match(await win.locator('.ls-narrow .ls-hint').innerText(), /感兴趣的话题.*画画/)
  await press('点赞')
  assert.match(await win.locator('.ls-narrow .ls-hint').innerText(), /感兴趣的话题.*画画/)
  await shot('reason')
  await press('减少推荐')
  await press('返回')
  assert(!(await feed()).ranked.includes(other.id))
  await press('已减少推荐')
  await press('恢复推荐')
  assert((await feed()).ranked.includes(other.id))
  await press('兴趣与主动分享')
  const switches = win.locator('.ls-narrow input[type="checkbox"]')
  assert.equal(await switches.nth(1).isChecked(), false)
  await press('全部开启')
  await shot('settings')
  await win.locator('.ls-narrow input[type="checkbox"]').first().uncheck()
  await press('保存')
  assert.equal((await feed()).state.personalized, false)
  assert.equal((await feed()).state.superSocial, true)
  await win.evaluate(() => {
    const r = document.documentElement
    r.dataset.mode = 'dark'
    r.classList.add('dark')
  })
  await press('我的帖子')
  await press('时间线')
  await win
    .locator('article[data-post="' + original.id + '"] [aria-label="编辑帖子"]')
    .click({ timeout: 5000 })
  await sleep(650)
  await press('保存修改')
  await win.waitForSelector('.ls-reply', { timeout: 3500 })
  assert.equal((await store.request({ op: 'detail', target: original.id })).revision, 5)
  await win.locator('.ls-respond textarea').fill('试一下回复。')
  await press('发送')
  await press('编辑回复')
  await sleep(350)
  await edit.click()
  await win.keyboard.insertText('再试。')
  await press('保存修改')
  assert.match(await win.locator('.ls-reply').last().innerText(), /再试/)
  await win.locator('.ls-reply [aria-label="删除"]').last().click()
  await win.getByRole('button', { name: '移入回收站', exact: true }).last().click({ timeout: 5000 })
  await sleep(550)
  await press('回收站')
  const deleted = (await feed()).trash[0].id
  await press('永久删除')
  await win.getByRole('button', { name: '永久删除', exact: true }).last().click({ timeout: 5000 })
  await sleep(750)
  assert.equal((await feed()).trash.length, 0)
  assert.equal((await feed()).issues, 0)
  assert(!fs.existsSync(join(home, 'human/plugins/forsion-luoshu/trash', deleted)))
  await press('我的帖子')
  await open(custom.id)
  await press('编辑帖子')
  await press('更多编辑选项')
  await win.getByText('Amadeus 编辑', { exact: true }).last().click({ timeout: 4000 })
  await sleep(500)
  await edit.click()
  await win.keyboard.insertText('留声机')
  await press('保存修改')
  const changed = await store.request({ op: 'detail', target: custom.id })
  assert(changed.source.startsWith('---\ncustom: keep\n---\n') && changed.source.includes('留声机'))
  await press('返回')
  await press('个人主页')
  await win.waitForSelector('.ls-profile-card', { timeout: 4000 })
  await shot('profile-dark')
  await press('返回')
  const wav = Buffer.alloc(80044, 128)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(8000, 28)
  wav.writeUInt16LE(1, 32)
  wav.writeUInt16LE(8, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  const audio = await store.request({
    op: 'upload',
    ext: 'wav',
    offset: 0,
    total: wav.length,
    data: wav.toString('base64'),
  })
  const music = await seed('![silence](' + audio.path + ')')
  await press('刷新')
  await open(music.id)
  await win.locator('.ls-thread .ls-work button').click({ timeout: 4000 })
  const player = await win.locator('.ls-thread audio').elementHandle({ timeout: 4000 })
  await player.evaluate(async (e) => {
    e.muted = true
    await e.play()
    e.currentTime = 3
  })
  await win.waitForFunction(() => document.querySelector('.ls-thread audio')?.currentTime >= 2.9, null, {
    timeout: 4000,
  })
  await press('点赞')
  await win.waitForSelector('.ls-thread [aria-label="取消点赞"][aria-pressed=true]', { timeout: 4000 })
  assert((await feed()).state.liked.includes(music.id))
  const playback = await player.evaluate((e) => ({
    attached: e.isConnected,
    playing: !e.paused,
    time: e.currentTime,
  }))
  console.log('Audio after like', playback)
  assert(playback.attached && playback.playing && playback.time >= 2.9)
  await shot('audio')
  await press('返回')
  await open(original.id)
  await press('编辑帖子')
  await win.setViewportSize({ width: 960, height: 760 })
  await shot('dark')
  console.log('PASS GUI')
}
main()
  .catch(async (e) => {
    console.error(e)
    process.exitCode = 1
    if (win) {
      console.log((await win.locator('body').innerText()).slice(-550))
      await shot('issue').catch(() => {})
    }
  })
  .finally(async () => {
    if (app) await app.close().catch(() => {})
    fs.rmSync(tmp, { force: true, recursive: true })
  })
