// Run from a built checkout with an isolated local engine:
// node desktop/scripts/luoshu-management.e2e.cjs <sample.webp>
const fs = require('node:fs'),
  os = require('node:os'),
  { join } = require('path'),
  crypto = require('crypto'),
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
async function main() {
  const { createStore } = await import(
    join(process.cwd(), 'extensions/forsion-luoshu/tangu-plugins/luoshu/store.mjs')
  )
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
  await seed('# 水墨留白的练习\n\n早晨的竹影，晚上看像一封信。\n\n#画画', sample)
  const custom = await seed(
    '---\ncustom: keep\n---\n# 今天重听了第一张唱片\n\n起风的时候，从门口听见落针的声音。 #音乐',
  )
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
      .locator('.luoshu [aria-label="' + n + '"]:visible')
      .first()
      .click({ timeout: 5000 })
    await sleep(450)
  }
  await win.waitForSelector('.ls-tile', { timeout: 8000 })
  await sleep(1300)
  const feed = () => store.request({ op: 'list', refresh: true })
  const original = (await feed()).posts.find((p) => p.summary.includes('竹影'))
  const testing = { agentSlug: 'muse', runOrigin: 'local' }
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
  await win.keyboard.insertText('一行还没有发出去的笔记')
  const { viewer } = await feed()
  await store.tool(testing, { action: 'liked', target: original.id, value: true })
  await store.tool(testing, { action: 'following', target: viewer, value: true })
  await win.waitForFunction(() => document.querySelector('.ls-badge')?.textContent === '3', null, {
    timeout: 10000,
  })
  assert.match(await pending.innerText(), /没有发出去/)
  await press('返回')
  await win.getByRole('button', { name: '放弃', exact: true }).last().click({ timeout: 5000 })
  await sleep(500)
  await press('消息')
  assert.equal(await win.locator('.ls-event.ls-unread').count(), 3)
  await shot('notifications')
  await win.locator('.ls-event').filter({ hasText: '评论了你的帖子' }).click({ timeout: 4000 })
  await win.waitForSelector('.ls-arrival', { timeout: 4000 })
  assert.match(await win.locator('.ls-arrival').innerText(), /山水画/)
  await press('返回')
  assert.equal(await win.locator('.ls-event.ls-unread').count(), 2)
  await press('全部已读')
  assert((await feed()).notifications.every((n) => !n.unread))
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
  assert(await switches.last().isDisabled())
  await switches.nth(2).check()
  await switches.last().check()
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
  await win.locator('.ls-line input').fill('试一下回复。')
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
