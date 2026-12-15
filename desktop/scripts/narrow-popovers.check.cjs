// 窄窗口里的笔记浮层(12-08 用户录屏,Windows 小窗 · 2.14.5 beta 1):
//   N1  斜杠菜单悬停「标题 2」:左右都放不下预览卡时不出卡 —— 原来被夹到 x=8,整张盖在菜单上
//   N2  宽窗口对照:同一项照旧在菜单右边出卡、不压菜单(别为了修窄窗口把预览整个关掉)
//   N3  带分类条的 `@` 面板比可用宽度还宽:宽度连续多帧不变、右缘不出视口(useClampedMenu,所有 OverlayAt 浮层共用)
//       N3a 可用宽在 CSS min-width 与自然宽之间:原来量到的是自己上一轮收窄后的宽 → 判「放得下」→ 撤掉上限 → 变宽又放不下,
//           ResizeObserver 每帧来回翻(录屏里面板忽宽忽窄、右侧被裁)
//       N3b 可用宽比 min-width 还小:原来 max-width 被 CSS min-width 压过,收窄不生效
// 用法:npm run check:narrow-popovers(e2e-editor 自起 / 复用 Vite;worktree 里设 HARNESS_URL)。
//   --shot=<目录> 每个场景存一张截图(交付前自查观感)。
//   N4  开着预览卡改界面缩放:菜单还在、卡收起(位置是悬停那一刻算的;窗口 resize 本来就关整个菜单,不用测)
//   N5  块菜单「转换为 ›」子菜单左右都放不下:往空得多的那侧放,只压住块菜单靠边一条(原来一律翻左、夹到 x=8 整张盖上去)
// 负对照(12-08):修之前 N1、N3a×2、N3b 右缘 四条红,N2 / N3b 宽度不跳 绿;N4 撤掉 MarkdownBlock 里预览卡的缩放收起那段必须红;
//   N5 撤掉 UnifiedPage openTurnSub 的 'stacked' 分支必须红。
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')
const { findChromium } = require('./lib/find-chromium.cjs')

const URL = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const SHOT = (process.argv.find((a) => a.startsWith('--shot=')) || '').slice('--shot='.length)
async function shot(page, name) {
  if (!SHOT) return
  fs.mkdirSync(SHOT, { recursive: true })
  await page.screenshot({ path: path.join(SHOT, `${name}.png`) })
}
const PM = '.unified-body .ProseMirror'
const results = []
function check(name, ok, detail) {
  results.push(!!ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  | ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}

const SEED = '# 窄窗口\n\n参考一下这个产品的动态功能。\n\n应当允许标题支持\n'

async function open(browser, width) {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width, height: 720 } })
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message))
  await page.addInitScript(() => performance.setResourceTimingBufferSize(100000))
  await page.goto(`${URL}?upage&useed=${encodeURIComponent(SEED)}`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.waitForSelector(PM, { timeout: 120000 })
  await installAgents(page)
  return page
}

/** 宿主有 Agent 名册 → `@` 面板带「全部 / Agent / 日期 / 笔记」分类条(录屏里那一版,最小宽 264)。
 *  桩法同 document-agents.check:换一次文件让编辑器重挂、读到名册。 */
async function installAgents(page) {
  await page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/src\/amadeus\/plugins\/tanguSeam\.ts(\?|$)/.test(n))
    const seam = await import(url || '/src/amadeus/plugins/tanguSeam.ts')
    const agents = ['行香子', '名字很长的一位研究助理智能体', '浣溪沙', '临江仙', 'Coding', 'DSH'].map((name, i) => ({ slug: `agent-${i}`, name }))
    seam.setTanguProbe({
      activeModel: () => ({ id: 'fake-model', name: 'Harness model' }),
      models: () => [{ id: 'fake-model', name: 'Harness model' }], activeSpace: () => 'amadeus', subscribe: () => () => {},
      hostExecution: () => true,
      agents: () => agents,
      subscribeAgents: () => () => {},
      agentStatus: (sessionId) => ({ phase: 'idle', sessionId, runId: null, since: 0, textChars: 0, reasoningChars: 0 }),
      subscribeAgentStatus: () => () => {},
      askInChat: () => {},
      startChat: async () => ({ ok: true }),
      submitDocumentTask: async () => ({ ok: true }),
    })
    window.__upage.pageStore.setState({ vaultRoot: '/harness-vault', vaultSide: 'local' })
    window.__upage.switchFile('Probe-remount.md', '# Probe remount\n')
  })
  await page.waitForTimeout(100)
  await page.evaluate(() => window.__upage.switchFile('Unified.md'))
  await page.waitForSelector(PM)
  await page.waitForTimeout(200)
}

/** 光标放到某段字的末尾(按段落文本找,不靠坐标)。 */
async function caretAtEndOf(page, text) {
  await page.evaluate((needle) => {
    const view = window.__upage.probe.view()
    let at = -1
    view.state.doc.descendants((node, pos) => { if (at < 0 && node.isTextblock && node.textContent.includes(needle)) at = pos + 1 + node.content.size })
    view.focus()
    view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.near(view.state.doc.resolve(at))))
  }, text)
}

async function settle(page, sel) {
  await page.waitForSelector(sel)
  await page.evaluate(async (s) => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    const el = document.querySelector(s)
    if (el) await Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})))
  }, sel)
}

const rectOf = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s)
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width) }
}, sel)
const overlaps = (a, b) => !!a && !!b && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1

/** 斜杠菜单里悬停「标题 2」:真鼠标移过去(onPointerEnter 只认 pointerType=mouse)。 */
async function hoverH2(page) {
  await caretAtEndOf(page, '应当允许标题支持')
  await page.keyboard.type(' /', { delay: 30 })
  await settle(page, '.slash-menu')
  const item = page.locator('.slash-menu .slash-item[data-key="h2"]')
  await item.scrollIntoViewIfNeeded()
  const box = await item.boundingBox()
  await page.mouse.move(box.x + 4, box.y - 20)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 })
  await page.waitForTimeout(150)
  return { menu: await rectOf(page, '.slash-menu'), preview: await rectOf(page, '.slash-preview:not([data-lcl-exit])'), vw: await page.evaluate(() => innerWidth) }
}

/** 悬停段落 → 点 ⠿ 开块菜单 → 悬停「转换为」行拉出子菜单(做法同 editor-menus 的 openHandleMenu)。 */
async function openTurnInto(page, prefix) {
  const at = await page.evaluate((needle) => {
    for (const p of document.querySelectorAll('.unified-body .ProseMirror p')) {
      if (!p.textContent.startsWith(needle)) continue
      const r = p.getBoundingClientRect()
      return { x: r.x + 10, y: r.y + Math.min(10, r.height / 2) }
    }
    return null
  }, prefix)
  if (!at) return { err: 'no paragraph' }
  await page.mouse.move(at.x, at.y, { steps: 4 })
  await page.waitForTimeout(260)
  const h = await page.evaluate(() => {
    const g = document.querySelector('.unified-gutter')
    const el = g?.querySelector('.drag-handle')
    if (!el || g.dataset.show !== 'true') return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + Math.min(10, r.height / 2) }
  })
  if (!h) return { err: 'no handle' }
  await page.mouse.click(h.x, h.y)
  await settle(page, '.unified-block-menu')
  await page.locator('.unified-block-menu [data-sub="turnInto"]').hover({ timeout: 2000 }).catch(() => {})
  await page.waitForSelector('.unified-block-submenu', { timeout: 3000 }).catch(() => {})
  await settle(page, '.unified-block-submenu').catch(() => {})
  return { menu: await rectOf(page, '.unified-block-menu'), sub: await rectOf(page, '.unified-block-submenu'), vw: await page.evaluate(() => innerWidth), vh: await page.evaluate(() => innerHeight) }
}

async function main() {
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  try {
    // N1 窄窗口:菜单 248 宽,左右两边都塞不下 264 宽的卡
    {
      const page = await open(browser, 380)
      const r = await hoverH2(page)
      check('N1 窄窗口悬停「标题 2」:预览卡不盖在斜杠菜单上(放不下就不出)', !overlaps(r.menu, r.preview), r)
      await shot(page, 'N1-narrow-slash')
      await page.close()
    }
    // N2 宽窗口对照:卡照旧出在菜单右边
    {
      const page = await open(browser, 1200)
      const r = await hoverH2(page)
      check('N2 宽窗口悬停「标题 2」:预览卡照旧出现、在菜单右侧且不重叠', !!r.preview && r.preview.left >= r.menu.right && !overlaps(r.menu, r.preview), r)
      await shot(page, 'N2-wide-slash')
      // N4 开着卡改界面缩放(鼠标不动):卡的位置是悬停那一刻算的,缩放后就旧了(Codex 评审 12-08)。
      // 改窗口尺寸不用测:编辑器本来就在 resize 时把整个斜杠菜单关掉;界面缩放不发 resize、菜单留着,卡要自己收。
      // 照 uiZoom.ts 的 apply:body zoom + 约定事件。
      await page.evaluate(() => { document.body.style.zoom = '1.4'; window.dispatchEvent(new Event('forsion:uizoom')) })
      await page.waitForTimeout(250)
      const after = { menu: await rectOf(page, '.slash-menu'), preview: await rectOf(page, '.slash-preview:not([data-lcl-exit])') }
      check('N4 开着预览卡改界面缩放:菜单还在、卡收起', !!after.menu && !after.preview, after)
      await page.close()
    }
    // N3 窄到放不下带分类条的 `@` 面板:宽度稳定、不出视口。两档:
    //   N3a 可用宽落在 CSS min-width(264)与面板自然宽之间 → 原来 maxWidth 一收一放,每帧来回翻(录屏里那种)
    //   N3b 可用宽比 min-width 还小 → 原来 max-width 被 min-width 压过,收窄不生效,右边照样伸出窗口
    // 自然宽在宽窗口里现量,N3a 的视口按它算,不写死(分类条 / 行文案一改就漂)。
    let natural = 0
    {
      const page = await open(browser, 1200)
      await caretAtEndOf(page, '应当允许标题支持')
      await page.keyboard.type(' @', { delay: 30 })
      await settle(page, '.wiki-suggest.wiki-suggest-tabbed')
      natural = (await rectOf(page, '.wiki-suggest.wiki-suggest-tabbed')).width
      await page.close()
    }
    // 台架自检:自然宽没撑过地板 264 + 32,N3a 那一档就落不进「地板与自然宽之间」,绿了也不说明问题
    check('N3 台架自检:长名字把 `@` 面板撑宽到地板以上', natural > 264 + 32, { natural })
    for (const [label, vw] of [['N3a', Math.floor((264 + natural) / 2) + 16], ['N3b', 250]]) {
      const page = await open(browser, vw)
      await caretAtEndOf(page, '应当允许标题支持')
      await page.keyboard.type(' @', { delay: 30 })
      await settle(page, '.wiki-suggest.wiki-suggest-tabbed')
      const samples = await page.evaluate(async () => {
        const out = []
        for (let i = 0; i < 40; i++) {
          await new Promise((r) => requestAnimationFrame(r))
          const el = document.querySelector('.wiki-suggest:not([data-lcl-exit])')
          if (!el) { out.push(null); continue }
          const r = el.getBoundingClientRect()
          out.push({ w: Math.round(r.width * 10) / 10, right: Math.round(r.right), maxW: el.style.maxWidth })
        }
        return { out, vw: innerWidth }
      })
      const ws = samples.out.filter(Boolean).map((s) => s.w)
      const distinct = [...new Set(ws)]
      const maxRight = Math.max(...samples.out.filter(Boolean).map((s) => s.right))
      check(`${label} 视口 ${vw}(面板自然宽 ${natural}):\`@\` 面板 40 帧宽度不跳`, ws.length === 40 && distinct.length === 1, { distinct, maxW: [...new Set(samples.out.filter(Boolean).map((s) => s.maxW))] })
      check(`${label} 视口 ${vw}:\`@\` 面板右缘不出视口`, maxRight <= samples.vw, { maxRight, vw: samples.vw })
      await shot(page, `${label}-mention`)
      await page.close()
    }
    // N5 窄窗口里块菜单的「转换为 ›」:380 的窗口左右都塞不下同宽的子菜单。压住多少由窗口定,只要求压得最少:
    //    重叠宽 ≤ 子菜单宽 − 两侧较大的空位(边距 8)+ 1,且块菜单至少一半露在外面(行文字读得到)。
    {
      const page = await open(browser, 380)
      const r = await openTurnInto(page, '参考一下这个产品')
      const ov = r.menu && r.sub ? Math.max(0, Math.min(r.menu.right, r.sub.right) - Math.max(r.menu.left, r.sub.left)) : -1
      const least = r.menu && r.sub ? Math.max(0, r.sub.width - Math.max(r.menu.left - 8, r.vw - 8 - r.menu.right)) : -1
      check('N5 窄窗口「转换为 ›」子菜单:两侧都放不下时压得最少、块菜单大半露着、整张在视口里', ov >= 0 && ov <= least + 1 && ov < r.menu.width / 2
        && r.sub.left >= 0 && r.sub.right <= r.vw && r.sub.top >= 0 && r.sub.bottom <= r.vh, { ...r, overlap: ov, least })
      await shot(page, 'N5-narrow-turninto')
      await page.close()
    }
  } finally {
    await browser.close()
  }
  const failed = results.filter((x) => !x).length
  console.log(`\n${results.length - failed}/${results.length} 通过`)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
