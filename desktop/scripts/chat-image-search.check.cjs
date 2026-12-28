/**
 * 真 Electron:对话里网上搜来的图(image_search)。npx electron-vite build && npm run check:imagesearch
 * SHOTS=<目录> 时另存亮 / 暗截图。
 * 断言:搜来的图自成一组,和生图那组分开;组下面标来源站名、随选中的图变,没有「再来 N 张」;只有一张时来源也在;
 *   来源地址不是 http(s) 时不出按钮;点来源交给系统浏览器打开那一页。
 */
const fs = require('fs')
const path = require('path')
const { launch, boot, enterSpace } = require('./lib/uiux-electron.cjs')

const results = []
function check(name, ok, detail) { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  | ' + JSON.stringify(detail) : ''}`) }

const svg = (color, w = 480, h = 320) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${color}"/><circle cx="50%" cy="45%" r="70" fill="#f6e3c0"/></svg>`).toString('base64')}`
const web = (n, color, site, pageUrl, size = []) => ({ name: `红熊猫 ${n}-a1b2c${n}.jpg`, mime: 'image/jpeg', dataUrl: svg(color, ...size), source: 'image_search', pageUrl, ...(site ? { site } : {}) })
const drawn = (n) => ({ name: `image-7a03-${n}.png`, mime: 'image/png', dataUrl: svg('#9ab'), source: 'generate_image' })
const LONG = '一个名字特别特别长、长到一行根本放不下的网站的名字'

const SID = 'image-search'
const T = Date.UTC(2026, 11, 25, 9)
const messages = [
  { id: 'u1', role: 'user', content: '红熊猫长什么样？', timestamp: T },
  { id: 'a1', role: 'model', content: '这是几张红熊猫的照片。', timestamp: T + 1000, display_files: [
    web(1, '#a5643c', 'Wikimedia Commons', 'https://commons.wikimedia.org/wiki/1'), web(2, '#7c8f5a', '', 'https://www.example.org/2', [320, 480]), web(3, '#6a7fa0', LONG, 'https://long.example/3')] },
  { id: 'u2', role: 'user', content: '再找两张，另外画两张', timestamp: T + 2000 },
  { id: 'a2', role: 'model', content: '找到的和画的各两张。', timestamp: T + 3000, display_files: [drawn(1), web(4, '#a5643c', 'A 站', 'https://a.example/4'), drawn(2), web(5, '#7c8f5a', 'B 站', 'https://b.example/5')] },
  { id: 'u3', role: 'user', content: '一张就好', timestamp: T + 4000 },
  { id: 'a3', role: 'model', content: '给你一张。', timestamp: T + 5000, display_files: [web(6, '#a5643c', 'C 站', 'https://c.example/6')] },
  { id: 'u4', role: 'user', content: '再一张', timestamp: T + 6000 },
  { id: 'a4', role: 'model', content: '给你。', timestamp: T + 7000, display_files: [web(7, '#a5643c', 'D 站', 'javascript:alert(1)')] },
]
const SESSION = { id: SID, title: '搜图', summary: '', model_id: 'm1', archived: false, agent_config: null, projectless: true, created_at: '2026-12-25 09:00:00', updated_at: '2026-12-25 09:10:00' }

async function main() {
  const { win, app } = await launch({ tag: 'image-search', fixtures: { agents: [], sessions: [SESSION] }, messages })
  const shots = process.env.SHOTS
  if (shots) fs.mkdirSync(shots, { recursive: true })
  try {
    await boot(app, win, { space: 'tangu', width: 1280, height: 900 }); await enterSpace(win, 'tangu')
    await win.locator(`.t2s-srow[data-sel-id="${SID}"]`).first().click()
    await win.locator('#tocmsg-a1 .inline-set-thumb img').nth(2).waitFor()
    await win.evaluate(() => document.fonts.ready)
    const read = (id) => win.evaluate((id) => [...document.querySelectorAll(`#tocmsg-${id} .inline-set`)].map((s) => ({
      thumbs: s.querySelectorAll('.inline-set-thumb').length, origin: s.querySelector('.inline-set-origin')?.textContent ?? null, title: s.querySelector('.inline-set-origin')?.title ?? null,
      more: [...s.querySelectorAll('.inline-set-link')].some((b) => b.textContent.includes('再来')), label: s.firstElementChild?.textContent,
      overflow: s.scrollWidth > s.clientWidth + 1 })), id)
    const [first] = await read('a1')
    check('三张搜来的图成一组,标「来自网页」和站名,没有「再来 N 张」', first?.thumbs === 3 && first.origin === 'Wikimedia Commons' && first.label === '来自网页' && !first.more, first)
    await win.locator('#tocmsg-a1 .inline-set-thumb').nth(1).click()
    const [second] = await read('a1')
    check('换一张:来源跟着变;没有站名就写域名', second.origin === 'example.org' && second.title === 'https://www.example.org/2', second)
    if (shots) {
      await win.locator('#tocmsg-a1 .inline-set-thumb').nth(0).click(); await win.waitForTimeout(350)
      // 先滚一下轮子:贴底跟随放手了,后面的定位才不会被拉回最新一条
      await win.locator('#tocmsg-a4').hover(); await win.mouse.wheel(0, -4000); await win.waitForTimeout(500)
      await win.locator('#tocmsg-a1 .inline-set').evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' })); await win.waitForTimeout(300)
      await win.screenshot({ path: path.join(shots, 'set-light.png'), scale: 'css' })
      await win.evaluate(() => document.documentElement.classList.add('dark')); await win.waitForTimeout(300)
      await win.screenshot({ path: path.join(shots, 'set-dark.png'), scale: 'css' })
      await win.evaluate(() => document.documentElement.classList.remove('dark'))
    }
    await win.locator('#tocmsg-a1 .inline-set-thumb').nth(2).click()
    const [third] = await read('a1')
    check('站名很长时截断,不撑破这一组', third.origin === LONG && !third.overflow, third)
    const mixed = await read('a2')
    check('画的和搜来的各成一组', mixed.length === 2 && mixed.every((s) => s.thumbs === 2) && mixed.some((s) => s.more && !s.origin) && mixed.some((s) => !s.more && s.origin === 'A 站'), mixed)
    const single = await win.evaluate(() => ['a3', 'a4'].map((id) => document.querySelector(`#tocmsg-${id} .inline-set-origin`)?.textContent ?? null))
    check('只有一张时来源也在;不是 http(s) 的地址不出按钮', single[0] === 'C 站' && single[1] === null, single)
    await app.evaluate(({ shell }) => { globalThis.__opened = []; shell.openExternal = async (u) => { globalThis.__opened.push(u) } })
    await win.locator('#tocmsg-a3 .inline-set-origin').click(); await win.waitForTimeout(400)
    const opened = await app.evaluate(() => globalThis.__opened)
    check('点来源 = 系统浏览器打开那一页', opened.join() === 'https://c.example/6', opened)
  } finally { await app.close().catch(() => {}) }
  const bad = results.filter((r) => !r.ok)
  console.log(bad.length ? `\n${bad.length} 条没过` : `\n全部 ${results.length} 条通过`)
  process.exit(bad.length ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
