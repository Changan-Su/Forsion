// 编辑器内 AI(评审 2026-09-27 §3.12,波次 1 · 拍板 #13)的真浏览器仪器。一组一条:
//   A = G3-04「问 Tangu」:选区工具栏 / ⠿ 块菜单 → 选区文字 + 标题锚点交给侧栏对话;笔记零写入、不铸 ^id;
//       宿主没有侧栏对话(探针缺 askInChat)时两处入口都不出现。
//   B = G3-03 Agent 改了打开着的笔记:归属账本认出是 Tangu 写的 → 装饰 + 胶囊「修改了 N 处 · 逐处查看 · 全部撤回 · 保留」;
//       别人改的照旧静默回灌;装饰不落盘;「全部撤回」= 一次用户写入(走 CAS 保存、可 Cmd+Z)、跳过用户改过的那处;「保留」零写入;
//       一次工具写入只认领一次(之后同路径的别的改动不算 Tangu 的)。
//   C = G3-07 正文生成式 AI:工具栏「AI ▾」/ `/ai` / 空行空格(缺省关、IME 守卫)→ 预览面板 → 替换 / 插入下方 / 插入 / 丢弃;
//       确认前零写入、确认后一个事务写纯 md(可 Cmd+Z);插件 registerSelectionAction 的结果同样只进预览;ctx.tangu.complete 可用。
//   D = G3-06 插件异步 slash 命令:唤起处钉锚 +「进行中… · 取消」占位 → 结果插到锚所在的块(空行原地替换、不留空段);
//       期间挪去别段打字 / 去别的输入框打字 → 光标与焦点都不被拽走;焦点还在锚所在的行 → 光标跟到结果末尾;
//       取消 → 结果丢弃;那一行被删 → 不插并提示;一步 Cmd+Z 撤掉整段结果。
//       D6(Codex 复核 inst P1-3)结果回来时在源码模式 → 不写进隐藏的编辑器、盘上 / textarea 都没有,提示;切回可视也没有。
//   E = G3-05 Tangu 正在改这篇:写类工具参数流式生成 / 已发出未回结果时挂「正在修改」胶囊(不拦打字),结果回来即撤;
//       打字中撞上 Tangu 改**同一行** → 本地胜 + Tangu 那版进冲突副本 + 提示点名 Tangu;别人的外部改动仍是「被别处改过」。
//       E2m / E3m(2026-11-14):改的是**另一段** → 三方合并进来、零副本零 error;Tangu 的那几处标成它的改动、提示点名 Tangu。
//   F = G3-08 助手回答插回笔记:台架里挂一条生产 EditorialMessage(侧栏对话的形态),点操作行「插入笔记」→
//       正文没被聚焦过 → 文末;有过光标 → 光标所在块之后,连插两条按序排、各自一步 Cmd+Z;「问 Tangu」发起的对话 →
//       插回被引用块之后(胜过光标);不抢焦点;代码块 / 公式原样落盘;回执点名笔记 + 撤销(之后又改过就不撤、说明);
//       QuickFind 选择目标;取消、锁定和源码模式均不写入。
//       F8(Codex 复核 P1)插入后在画布里改了形状颜色(只在 frontmatter、文档不变)→ 回执撤销拒撤,颜色与回答都在。
//   G = 对标 ChatGPT Space(2026-10-01):笔记里的 ```forsion-sketch 交互块按对话 sketch 卡同一沙箱渲染(只 allow-scripts allow-forms、
//       代码块工具条收掉、打开不写盘);对话 sketch 卡「插入笔记」→ 围栏落盘 + 笔记里出卡;整段对话「整理成笔记」→
//       complete 收到对话记录 + 指令,新建以模型一级标题命名的笔记(标题剥出正文)、重名加 -2、没有 complete 时入口不出现。
//   H = 划线条(2026-10-13):工具栏 = 本视图的工具 + 动作区(问 Tangu、翻译、⋯ 里的插件动作);翻译进同一张预览卡、
//       目标语言按界面语言定且卡头能换、卡上写明谁译的;排法设置(工具在前 / 动作在前);插件动作的 scope / when / output;
//       H4 选两行时工具栏按选区各行的并集居中(走查续六 6.8;夹在编辑器面板内由 lcl menuAnchor.test 的 boundLeft/Right 钉);
//       H5 跟着那段字走(划线菜单方案 B,2026-11-08):滚动不收、滚出可见区只藏、窗口变窄不收、展开面板时那一行不动、可写结果卡跟着走。
// 宿主接缝用台架假探针顶替(tanguSeam.setTanguProbe;与生产同一模块实例)。探针的 complete 是假的(流式吐 __aiReply),
// 真模型那半在 tangu-agent 的 live 台架 `--only inline`。
// 用法:npm run check:editorai(由 e2e-editor 自起/复用 Vite;worktree 里设 HARNESS_URL)。
const fs = require('fs')
const os = require('os')
const path = require('path')
const { chromium } = require('playwright-core')

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  for (const d of fs.readdirSync(root).filter((x) => x.startsWith('chromium-')).sort().reverse()) {
    for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
      const p = path.join(root, d, 'chrome-mac-arm64', app)
      if (fs.existsSync(p)) return p
    }
  }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE 环境变量')
}

const URL = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const PM = '.unified-body .ProseMirror'
const results = []
function check(name, ok, detail) {
  results.push(!!ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  | ${detail}` : ''}`)
}

async function open(browser, md, flags = '') {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1200, height: 900 } })
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message))
  // 按资源条目找模块 URL(见 installProbe)—— 缺省缓冲只有 250 条,dev 模式模块多,晚加载的会被挤掉。
  await page.addInitScript(() => performance.setResourceTimingBufferSize(100000))
  await page.goto(`${URL}?upage${flags}&useed=${encodeURIComponent(md)}`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.waitForSelector(PM, { timeout: 120000 })
  await page.waitForTimeout(400)
  return page
}

/** 装台架假探针(生产在 installEngine 里、早于任何渲染;这里装完补一次同路径 switchFile 让页面按新探针重渲)。
 *  ask=false 模拟「装了探针但没有侧栏对话」(automation-only 档案)。 */
async function installProbe(page, { ask = true, complete = false } = {}) {
  await page.evaluate(async ({ ask, complete }) => {
    // ⚠️ 取页面实际加载的那个 URL:dev 期间改过的模块带 `?t=<HMR 时间戳>`,裸路径 import 会拿到**另一份**模块实例。
    const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/src\/amadeus\/plugins\/tanguSeam\.ts(\?|$)/.test(n))
    const m = await import(url || '/src/amadeus/plugins/tanguSeam.ts')
    window.__asked = []
    m.setTanguProbe({
      activeModel: () => null,
      models: () => [],
      activeSpace: () => 'amadeus',
      subscribe: () => () => {},
      ...(ask ? { askInChat: (text) => window.__asked.push(text) } : {}),
      ...(complete ? {
        complete: async (req, opts) => {
          window.__aiReqs.push(req)
          if (window.__aiFail) throw new Error(window.__aiFail)
          const out = window.__aiReply
          for (const piece of out.match(/[\s\S]{1,4}/g) || []) {
            await new Promise((r) => setTimeout(r, 25))
            if (opts?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
            opts?.onDelta?.(piece)
          }
          return { text: out, toolCallText: false }
        },
      } : {}),
    })
    window.__aiReqs = []
    window.__aiReply = 'Better text.'
    window.__upage.switchFile('Unified.md')
  }, { ask, complete })
  await page.waitForTimeout(300)
}

/** 在第一处 text 上拖选出这段文字(真鼠标;工具栏在松手后才弹)。 */
async function selectText(page, text) {
  const r = await page.evaluate(({ PM, text }) => {
    const pm = document.querySelector(PM)
    const w = document.createTreeWalker(pm, NodeFilter.SHOW_TEXT)
    let n
    while ((n = w.nextNode())) {
      const i = n.data.indexOf(text)
      if (i < 0) continue
      const a = document.createRange(); a.setStart(n, i); a.setEnd(n, i + 1)
      const b = document.createRange(); b.setStart(n, i + text.length - 1); b.setEnd(n, i + text.length)
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect()
      return { x0: ra.left + 1, y: ra.top + ra.height / 2, x1: rb.right - 1 }
    }
    return null
  }, { PM, text })
  if (!r) throw new Error('text not found: ' + text)
  await page.mouse.move(r.x0, r.y)
  await page.mouse.down()
  await page.mouse.move(r.x1, r.y, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(500)
}

async function openBlockMenu(page, text) {
  const at = await page.evaluate((t) => {
    const el = [...document.querySelectorAll('.unified-body .ProseMirror > *')].find((x) => (x.textContent ?? '').includes(t))
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left + 30, y: r.top + 10 }
  }, text)
  if (!at) return false
  await page.mouse.move(at.x, at.y)
  await page.waitForTimeout(150)
  await page.mouse.move(at.x + 2, at.y + 2)
  await page.waitForTimeout(260)
  const h = await page.evaluate(() => {
    const d = document.querySelector('.unified-gutter .drag-handle')
    if (!d) return null
    const r = d.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  if (!h) return false
  await page.mouse.click(h.x, h.y)
  await page.waitForTimeout(250)
  return true
}

const toolbarActs = (page) => page.evaluate(() => [...document.querySelectorAll('[data-testid="inline-toolbar"] .itb-row > button')].map((b) => b.getAttribute('data-act') || ''))
const menuActs = (page) => page.evaluate(() => [...document.querySelectorAll('.unified-block-menu button')].map((b) => b.getAttribute('data-act') || b.textContent.trim()))

async function groupA(browser) {
  const md = '# 开头\n\n第一段。\n\n## 第二节\n\n这是一段需要润色的文字，写得不太好。\n\n第三段。\n'
  // A1 没有探针(纯 Amadeus 壳 / 台架缺省):两处入口都不出现
  {
    const page = await open(browser, md)
    await selectText(page, '需要润色的文字')
    const tb = await toolbarActs(page)
    await page.keyboard.press('Escape')
    await openBlockMenu(page, '需要润色的文字')
    const bm = await menuActs(page)
    check('A1 无侧栏对话的宿主:工具栏与块菜单都没有「问 Tangu」', tb.length > 3 && !tb.includes('ask') && bm.length > 3 && !bm.includes('ask'), `toolbar=${tb.join(',')} menu=${bm.length}项`)
    await page.close()
  }
  // A2 装了探针但缺 askInChat(automation-only 档案):同样不出现
  {
    const page = await open(browser, md)
    await installProbe(page, { ask: false })
    await selectText(page, '需要润色的文字')
    const tb = await toolbarActs(page)
    check('A2 探针缺 askInChat:工具栏无「问 Tangu」', tb.length > 3 && !tb.includes('ask'), tb.join(','))
    await page.close()
  }
  // A3 选区工具栏:按钮排首位,点了交出「选区 + 标题锚」,笔记零写入
  {
    const page = await open(browser, md)
    await installProbe(page)
    const before = await page.evaluate(() => window.__upage.probe.view().state.doc.toJSON())
    await selectText(page, '需要润色的文字')
    const tb = await toolbarActs(page)
    const btn = await page.$('[data-testid="inline-toolbar"] [data-act="ask"]')
    if (btn) {
      const b = await btn.boundingBox()
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
    }
    await page.waitForTimeout(1200)
    const st = await page.evaluate((before) => ({
      asked: window.__asked.slice(),
      writes: window.__upage.writes.length,
      same: JSON.stringify(window.__upage.probe.view().state.doc.toJSON()) === JSON.stringify(before),
      toolbar: !!document.querySelector('[data-testid="inline-toolbar"]'),
    }), before)
    check('A3a 选区工具栏的动作区有「问 Tangu」,缺省排在本视图的工具之后(末位)', tb.length > 3 && tb.at(-1) === 'ask', tb.join(','))
    check('A3b 交给侧栏的引用 = 选区文字 + [[Unified.md#第二节]]', st.asked.length === 1 && st.asked[0] === '需要润色的文字\n— [[Unified.md#第二节]]', JSON.stringify(st.asked))
    check('A3c 笔记零写入、文档未变、工具栏收起', st.writes === 0 && st.same && !st.toolbar, `writes=${st.writes} same=${st.same} toolbar=${st.toolbar}`)
    await page.close()
  }
  // A4 ⠿ 块菜单:首项「问 Tangu」,整块文字 + 锚点;不铸 ^id
  {
    const page = await open(browser, md)
    await installProbe(page)
    const opened = await openBlockMenu(page, '需要润色的文字')
    const bm = await menuActs(page)
    const item = await page.$('.unified-block-menu [data-act="ask"]')
    if (item) await item.click()
    await page.waitForTimeout(1200)
    const st = await page.evaluate(() => ({
      asked: window.__asked.slice(),
      writes: window.__upage.writes.length,
      menu: !!document.querySelector('.unified-block-menu'),
      caret: /\^[a-z0-9]{4,}/i.test(window.__upage.vault.get('Unified.md')),
    }))
    check('A4a 块菜单首项是「问 Tangu」', opened && bm[0] === 'ask', bm.slice(0, 3).join(','))
    check('A4b 整块文字 + 标题锚点', st.asked.length === 1 && st.asked[0] === '这是一段需要润色的文字，写得不太好。\n— [[Unified.md#第二节]]', JSON.stringify(st.asked))
    check('A4c 零写入、没铸 ^id、菜单收起', st.writes === 0 && !st.caret && !st.menu, `writes=${st.writes} menu=${st.menu}`)
    await page.close()
  }
}

/** 页面实际加载的某个源码模块(dev 期间改过的带 `?t=`,裸路径 import 会拿到另一份实例)。 */
const MOD = `async (re, fallback) => {
  const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => new RegExp(re).test(n))
  return import(url || fallback)
}`

/** 在账本里记一笔「Tangu 正在写 Unified.md」(生产由 appStore 在写类工具的 tool_call 上记)。 */
async function noteAgentWrite(page, id = 'call-1') {
  await page.evaluate(async ({ MOD, id }) => {
    const load = eval(MOD)
    const m = await load('/src/stores/agentWriteLedger\\.ts(\\?|$)', '/src/stores/agentWriteLedger.ts')
    const root = window.__upage.pageStore.getState().vaultRoot
    m.noteAgentWriteStart(id, [root ? `${root.replace(/[\\/]+$/, '')}/Unified.md` : 'Unified.md'])
  }, { MOD, id })
}
const capsule = (page) => page.evaluate(() => {
  const el = document.querySelector('[data-testid="agent-change-capsule"]')
  return el ? el.textContent : null
})
const marks = (page) => page.evaluate((PM) => [...document.querySelectorAll(PM + ' .am-agent-change')].map((e) => e.textContent).join('|'), PM)
async function clickCapsule(page, act) {
  await page.click(`[data-testid="agent-change-capsule"] [data-act="${act}"]`)
  await page.waitForTimeout(200)
}

async function groupB(browser) {
  const base = '# 文档\n\n第一段原文。\n\n第二段原文。\n\n第三段原文。\n'
  const agentMd = '# 文档\n\n第一段 AGENT 改过。\n\n第二段原文。\n\n第三段 AGENT 也改了。\n'
  // B1 不是 Tangu 写的(账本里没有):照旧静默回灌,无胶囊无装饰
  {
    const page = await open(browser, base)
    await page.evaluate((t) => window.__upage.fire('Unified.md', t), agentMd)
    await page.waitForTimeout(900)
    const st = { cap: await capsule(page), marks: await marks(page), text: await page.evaluate((PM) => document.querySelector(PM).innerText, PM) }
    check('B1 非 Tangu 的外部改动:照旧回灌,无胶囊无装饰', st.cap == null && !st.marks && st.text.includes('第一段 AGENT 改过'), JSON.stringify(st))
    await page.close()
  }
  // B2-B4 Tangu 写的:装饰 + 胶囊;逐处查看;全部撤回 = 一次写入、盘上回到原文、可 Cmd+Z
  {
    const page = await open(browser, base)
    await noteAgentWrite(page)
    await page.evaluate((t) => window.__upage.fire('Unified.md', t), agentMd)
    await page.waitForTimeout(900)
    const cap = await capsule(page)
    const mk = await marks(page)
    const w0 = await page.evaluate(() => window.__upage.writes.length)
    check('B2a 胶囊出现且 N=2', cap != null && /2/.test(cap) && /Tangu/.test(cap), String(cap))
    check('B2b 两处改动都有装饰,只盖改过的字', mk === ' AGENT 改过| AGENT 也改了', mk)
    check('B2c 回灌本身零写入(装饰 / 旧片段不落盘)', w0 === 0, `writes=${w0}`)
    await clickCapsule(page, 'review')
    const cur = await page.evaluate((PM) => document.querySelector(PM + ' .am-agent-change.is-current')?.textContent ?? null, PM)
    const cap2 = await capsule(page)
    check('B3 逐处查看:停在第 1 处并加深,按钮变成 1/2', cur === ' AGENT 改过' && /1\/2/.test(cap2 || ''), `${cur} | ${cap2}`)
    await clickCapsule(page, 'revert')
    await page.waitForTimeout(1500)
    const st = await page.evaluate((PM) => ({
      writes: window.__upage.writes.length,
      disk: window.__upage.vault.get('Unified.md'),
      cas: window.__upage.casRejects.length,
      cap: !!document.querySelector('[data-testid="agent-change-capsule"]'),
      marks: document.querySelectorAll(PM + ' .am-agent-change').length,
    }), PM)
    check('B4a 全部撤回:恰好一次写入,盘上回到 Agent 改之前的原文', st.writes === 1 && st.disk === base && st.cas === 0, JSON.stringify({ writes: st.writes, cas: st.cas, disk: st.disk }))
    check('B4b 撤回后胶囊与装饰都收掉', !st.cap && st.marks === 0, JSON.stringify(st))
    // 撤回是一次普通用户编辑:Cmd+Z 撤掉撤回(回到 Agent 的版本)
    await page.click(PM)
    await page.keyboard.press('Meta+z')
    await page.waitForTimeout(1500)
    const disk2 = await page.evaluate(() => window.__upage.vault.get('Unified.md'))
    check('B4c 撤回进撤销栈:Cmd+Z 回到 Agent 版本并落盘', disk2 === agentMd, JSON.stringify(disk2))
    await page.close()
  }
  // B5 保留:只清标记,零写入
  {
    const page = await open(browser, base)
    await noteAgentWrite(page)
    await page.evaluate((t) => window.__upage.fire('Unified.md', t), agentMd)
    await page.waitForTimeout(900)
    const had = await capsule(page)
    await clickCapsule(page, 'keep')
    await page.waitForTimeout(1300)
    const st = await page.evaluate((PM) => ({ writes: window.__upage.writes.length, cap: !!document.querySelector('[data-testid="agent-change-capsule"]'), marks: document.querySelectorAll(PM + ' .am-agent-change').length, disk: window.__upage.vault.get('Unified.md') }), PM)
    check('B5 保留:标记全清、零写入、盘上仍是 Agent 版本', had != null && !st.cap && st.marks === 0 && st.writes === 0 && st.disk === agentMd, JSON.stringify(st))
    await page.close()
  }
  // B7 一次写入只认领一次(Codex 复核 P0):同一次工具写入的宽限期里,别处再改这篇(外部编辑器 / 云同步)不再算 Tangu 的
  {
    const page = await open(browser, base)
    await noteAgentWrite(page)
    await page.evaluate((t) => window.__upage.fire('Unified.md', t), agentMd)
    await page.waitForTimeout(900)
    const had = await capsule(page)
    await clickCapsule(page, 'keep')
    await page.waitForTimeout(300)
    await page.evaluate((t) => window.__upage.fire('Unified.md', t), agentMd.replace('第二段原文。', '第二段被外部编辑器改了。'))
    await page.waitForTimeout(900)
    const st = { cap: await capsule(page), marks: await marks(page), text: await page.evaluate((PM) => document.querySelector(PM).innerText, PM) }
    check('B7 同一次写入认领过之后,宽限期内别处的改动照旧静默回灌、不画成 Tangu 的', had != null && st.cap == null && !st.marks && st.text.includes('外部编辑器改了'), JSON.stringify(st))
    await page.close()
  }
  // B6 用户改过其中一处 → 全部撤回跳过它(不拿旧片段盖掉用户的字),另一处照撤,并提示跳过了几处
  {
    const page = await open(browser, base)
    await page.evaluate(() => { window.__toasts = []; window.addEventListener('amadeus:toast', (e) => window.__toasts.push(e.detail)) })
    await noteAgentWrite(page)
    await page.evaluate((t) => window.__upage.fire('Unified.md', t), agentMd)
    await page.waitForTimeout(900)
    // 光标放进第一处改动的中间(「AGENT」之后),打一个字
    await page.evaluate((PM) => {
      const v = window.__upage.probe.view()
      let at = -1
      v.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text.includes('AGENT 改过')) at = pos + n.text.indexOf('AGENT') + 5; return at < 0 })
      v.focus()
      v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.near(v.state.doc.resolve(at))))
    }, PM)
    await page.waitForTimeout(100)
    await page.keyboard.type('X')
    await page.waitForTimeout(1400)
    await clickCapsule(page, 'revert')
    await page.waitForTimeout(1500)
    const st = await page.evaluate(() => ({ disk: window.__upage.vault.get('Unified.md'), toasts: window.__toasts.map((t) => t.text) }))
    check('B6 用户改过的那处不撤、另一处照撤、提示跳过 1 处',
      st.disk === '# 文档\n\n第一段 AGENTX 改过。\n\n第二段原文。\n\n第三段原文。\n' && st.toasts.some((t) => /1/.test(t)),
      JSON.stringify(st))
    await page.close()
  }
}

const panel = (page) => page.evaluate(() => {
  const el = document.querySelector('[data-testid="inline-ai-panel"]')
  return el ? { phase: el.getAttribute('data-phase'), preview: el.querySelector('[data-testid="inline-ai-preview"]')?.textContent ?? null, acts: [...el.querySelectorAll('button[data-act]')].map((b) => b.getAttribute('data-act')) } : null
})
async function waitPhase(page, phase, ms = 4000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const p = await panel(page)
    if (p && p.phase === phase) return p
    await page.waitForTimeout(60)
  }
  return panel(page)
}
const docText = (page) => page.evaluate(() => { const out = []; window.__upage.probe.view().state.doc.forEach((n) => out.push(n.textContent)); return out })
async function pickAi(page, id) {
  await page.click('[data-testid="inline-toolbar"] [data-act="ai"]')
  await page.waitForTimeout(150)
  const items = await page.evaluate(() => [...document.querySelectorAll('[data-testid="itb-ai-menu"] [data-ai]')].map((b) => b.getAttribute('data-ai')))
  const b = await page.$(`[data-testid="itb-ai-menu"] [data-ai="${id}"]`)
  if (b) {
    await b.scrollIntoViewIfNeeded() // 菜单有 max-height,插件组在内置动作之后,可能要滚一下
    const box = await b.boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }
  await page.waitForTimeout(150)
  return items
}

/** ⋯(插件动作;2026-10-13 起从「AI ▾ → 插件」挪到这里)。返回 ⋯ 里的项;没有 ⋯ 按钮 = 空表。给了 id 就点它。 */
async function pickMore(page, id) {
  const btn = await page.$('[data-testid="inline-toolbar"] [data-act="more"]')
  if (!btn) return []
  const bb = await btn.boundingBox()
  await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2)
  await page.waitForTimeout(150)
  const items = await page.evaluate(() => [...document.querySelectorAll('[data-testid="selbar-more"] [data-ai]')].map((b) => b.getAttribute('data-ai')))
  const b = id ? await page.$(`[data-testid="selbar-more"] [data-ai="${id}"]`) : null
  if (b) {
    await b.scrollIntoViewIfNeeded()
    const box = await b.boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }
  await page.waitForTimeout(150)
  return items
}

async function groupC(browser) {
  const md = '# 周报\n\n完成了登录页改版，写得不太好。\n\n第二段保持不动。\n'
  // C1 宿主做不了正文 AI(探针缺 complete):工具栏没有「AI ▾」
  {
    const page = await open(browser, md)
    await installProbe(page)
    await selectText(page, '写得不太好')
    const tb = await toolbarActs(page)
    check('C1 探针缺 complete:工具栏没有「AI ▾」「翻译」「⋯」', tb.includes('ask') && !tb.includes('ai') && !tb.includes('translate') && !tb.includes('more'), tb.join(','))
    await page.close()
  }
  // C2-C3 AI ▾ → 润色 → 预览(确认前零写入)→ 替换:并进原段落、一次写入、Cmd+Z 回到原文
  {
    const page = await open(browser, md)
    await installProbe(page, { complete: true })
    await selectText(page, '写得不太好')
    const tb = await toolbarActs(page)
    const items = await pickAi(page, 'improve')
    const p1 = await waitPhase(page, 'done')
    const req = await page.evaluate(() => window.__aiReqs[0])
    const w0 = await page.evaluate(() => window.__upage.writes.length)
    const target = await page.evaluate((PM) => document.querySelector(PM + ' .am-ai-target')?.textContent ?? null, PM)
    check('C2a 「AI ▾」是本视图的工具、排在最前;动作区(问 Tangu、翻译)在末尾;菜单里是改写动作,翻译不在里面', tb[0] === 'ai' && tb.slice(-2).join(',') === 'ask,translate' && ['improve', 'fix', 'shorter', 'longer', 'summarize', 'continue', 'custom'].every((a) => items.includes(a)) && !items.includes('translate') && !items.some((a) => a.startsWith('plugin:')), `${tb.join(',')} | ${items.join(',')}`)
    check('C2b 请求:action=improve、选区、前后文、标题', req && req.action === 'improve' && req.selection === '写得不太好' && /完成了登录页改版/.test(req.before || '') && /第二段/.test(req.after || '') && req.title === 'Unified', JSON.stringify(req))
    check('C2c 预览完成、给「替换 / 插入下方 / 丢弃」,目标有淡底,确认前零写入', p1 && p1.phase === 'done' && p1.preview === 'Better text.' && ['replace', 'below', 'discard'].every((a) => p1.acts.includes(a)) && target === '写得不太好' && w0 === 0, JSON.stringify({ p1, target, w0 }))
    await page.click('[data-testid="inline-ai-panel"] [data-act="replace"]')
    await page.waitForTimeout(1500)
    const st = await page.evaluate(() => ({ writes: window.__upage.writes.length, disk: window.__upage.vault.get('Unified.md'), panel: !!document.querySelector('[data-testid="inline-ai-panel"]'), target: !!document.querySelector('.am-ai-target') }))
    check('C3a 替换:并进原段落(不劈段)、恰好一次写入、落盘纯 md', st.writes === 1 && st.disk === '# 周报\n\n完成了登录页改版，Better text.。\n\n第二段保持不动。\n' && !st.panel && !st.target, JSON.stringify(st))
    await page.keyboard.press('Meta+z')
    await page.waitForTimeout(1500)
    const disk2 = await page.evaluate(() => window.__upage.vault.get('Unified.md'))
    check('C3b 写入是普通用户编辑:Cmd+Z 回到原文', disk2 === md, JSON.stringify(disk2))
    await page.close()
  }
  // C4 丢弃:文档不动、零写入、淡底收掉;C5 插入下方:新段落在原段之后
  {
    const page = await open(browser, md)
    await installProbe(page, { complete: true })
    await selectText(page, '写得不太好')
    await pickAi(page, 'shorter')
    await waitPhase(page, 'done')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(1300)
    const st = await page.evaluate(() => ({ writes: window.__upage.writes.length, panel: !!document.querySelector('[data-testid="inline-ai-panel"]'), target: !!document.querySelector('.am-ai-target') }))
    check('C4 Esc 丢弃:零写入、面板与淡底都收掉', st.writes === 0 && !st.panel && !st.target, JSON.stringify(st))
    // 丢弃后原选区还在(同 Notion);在它上面按下拖动是浏览器原生拖文字,不是重新选 —— 先把光标收起来。
    await page.evaluate(() => { const v = window.__upage.probe.view(); v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.atEnd(v.state.doc))) })
    await page.waitForTimeout(100)
    await selectText(page, '写得不太好')
    await page.evaluate(() => { window.__aiReply = '补充的一段。' })
    await pickAi(page, 'longer')
    await waitPhase(page, 'done')
    await page.click('[data-testid="inline-ai-panel"] [data-act="below"]')
    await page.waitForTimeout(1500)
    const d = await docText(page)
    check('C5 插入下方:原段不动,新段落紧跟其后', JSON.stringify(d) === JSON.stringify(['周报', '完成了登录页改版，写得不太好。', '补充的一段。', '第二段保持不动。']), JSON.stringify(d))
    await page.close()
  }
  // C6 `/ai`:首项就是 AI(G3-09),回车开面板先问指令 → 生成 → 回车插入;空行被结果替换,落盘纯 md
  {
    const page = await open(browser, '# 周报\n\n第一段。\n')
    await installProbe(page, { complete: true })
    await page.evaluate(() => { window.__aiReply = '## 下周计划\n\n- 推进支付模块\n- 周三前提测' })
    await page.evaluate(() => {
      const v = window.__upage.probe.view()
      v.focus()
      v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.atEnd(v.state.doc)))
    })
    await page.waitForTimeout(100)
    await page.keyboard.press('Enter')
    await page.keyboard.type('/ai', { delay: 20 })
    await page.waitForTimeout(400)
    const first = await page.evaluate(() => document.querySelector('.slash-menu [role="menuitem"] .slash-label')?.textContent ?? null)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(300)
    const p0 = await panel(page)
    await page.keyboard.type('写下周计划', { delay: 10 })
    await page.keyboard.press('Enter')
    const p1 = await waitPhase(page, 'done')
    const req = await page.evaluate(() => window.__aiReqs[0])
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1500)
    const disk = await page.evaluate(() => window.__upage.vault.get('Unified.md'))
    check('C6a `/ai` 首项是 AI,回车开面板(先问一句)', first === 'AI 写作' && p0 && p0.phase === 'ask', `${first} ${JSON.stringify(p0)}`)
    check('C6b 请求:custom + 指令、无选区、带前文', req && req.action === 'custom' && req.instruction === '写下周计划' && !req.selection && /第一段/.test(req.before || ''), JSON.stringify(req))
    check('C6c 回车 = 插入:空行被结果替换,落盘纯 md(无残留 /ai)', p1?.phase === 'done' && disk.replace(/\n$/, '') === '# 周报\n\n第一段。\n\n## 下周计划\n\n- 推进支付模块\n- 周三前提测', JSON.stringify(disk))
    await page.close()
  }
  // C7 空行按空格:缺省关(照常打空格);打开后空行空格开面板;输入法组字中的空格不唤起
  {
    const page = await open(browser, '# 周报\n\n第一段。\n')
    await installProbe(page, { complete: true })
    const toEmptyLine = async () => {
      await page.evaluate(() => {
        const v = window.__upage.probe.view()
        v.focus()
        v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.atEnd(v.state.doc)))
      })
      await page.waitForTimeout(80)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(80)
    }
    await toEmptyLine()
    await page.keyboard.press(' ')
    await page.waitForTimeout(300)
    const off = await panel(page)
    await page.evaluate(async () => {
      const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/src\/amadeus\/lib\/aiSpaceTrigger\.ts(\?|$)/.test(n))
      const m = await import(url || '/src/amadeus/lib/aiSpaceTrigger.ts')
      m.setAiSpaceTriggerEnabled(true)
    })
    await toEmptyLine()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 })
    await page.waitForTimeout(80)
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 })
    await page.waitForTimeout(200)
    const ime = await panel(page)
    await cdp.send('Input.insertText', { text: '你' })
    await page.waitForTimeout(200)
    await toEmptyLine()
    await page.keyboard.press(' ')
    await page.waitForTimeout(300)
    const on = await panel(page)
    const text = await docText(page)
    check('C7a 缺省关:空行空格照常,不开面板', off == null, JSON.stringify(off))
    check('C7b 组字中的空格不唤起(输入法守卫)', ime == null && text.includes('你'), `${JSON.stringify(ime)} ${JSON.stringify(text)}`)
    check('C7c 打开后:空行空格开面板(先问一句),空格没进正文', on && on.phase === 'ask' && text[text.length - 1] === '', `${JSON.stringify(on)} ${JSON.stringify(text)}`)
    await page.evaluate(async () => {
      const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/src\/amadeus\/lib\/aiSpaceTrigger\.ts(\?|$)/.test(n))
      const m = await import(url || '/src/amadeus/lib/aiSpaceTrigger.ts')
      m.setAiSpaceTriggerEnabled(false)
    })
    await page.close()
  }
  // C8 插件:registerSelectionAction 进 ⋯ 的插件组,结果只进预览;ctx.tangu.complete 可用(走宿主探针)
  {
    const page = await open(browser, md)
    await installProbe(page, { complete: true })
    await page.evaluate(() => {
      window.__ep.loadPlugin(`
        window.__plugComplete = typeof ctx.tangu?.complete
        ctx.registerSelectionAction({ id: 'shout', title: '大声说', run: async (cx) => {
          const r = await ctx.tangu.complete({ prompt: 'shout it', selection: cx.markdown })
          return '**' + cx.text + '**' + r.text
        } })
      `, { id: 'ai-harness' })
    })
    await page.waitForTimeout(200)
    await selectText(page, '写得不太好')
    const items = await pickMore(page, 'plugin:ai-harness:shout')
    const p = await waitPhase(page, 'done')
    const w0 = await page.evaluate(() => window.__upage.writes.length)
    const boldPreview = await page.locator('[data-testid="inline-ai-preview"] strong').textContent()
    const req = await page.evaluate(() => window.__aiReqs.at(-1))
    if (await page.$('[data-testid="inline-ai-panel"] [data-act="replace"]')) await page.click('[data-testid="inline-ai-panel"] [data-act="replace"]')
    await page.waitForTimeout(1500)
    const disk = await page.evaluate(() => window.__upage.vault.get('Unified.md'))
    check('C8a 插件项出现在 ⋯、ctx.tangu.complete 已注入并走宿主探针(action=custom)', items.includes('plugin:ai-harness:shout') && (await page.evaluate(() => window.__plugComplete)) === 'function' && req?.action === 'custom' && req?.instruction === 'shout it', `${items.join(',')} ${JSON.stringify(req)}`)
    check('C8b 插件结果渲染 Markdown 后只进预览,确认前零写入;替换后落盘仍为源码', p?.preview === '写得不太好Better text.' && boldPreview === '写得不太好' && w0 === 0 && disk === '# 周报\n\n完成了登录页改版，**写得不太好**Better text.。\n\n第二段保持不动。\n', JSON.stringify({ p, w0, disk }))
    await page.close()
  }
  // C10 预览停着时,焦点在别处的输入框(侧栏聊天 / 搜索 / 属性框)里按回车 / Esc:归那个输入框,面板不接管、零写入
  {
    const page = await open(browser, md)
    await installProbe(page, { complete: true })
    await selectText(page, '写得不太好')
    await pickAi(page, 'improve')
    await waitPhase(page, 'done')
    await page.evaluate(() => {
      const ta = document.createElement('textarea')
      ta.id = 'elsewhere'
      document.body.appendChild(ta)
      ta.focus()
    })
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(1300)
    const st = await page.evaluate(() => ({ writes: window.__upage.writes.length, panel: document.querySelector('[data-testid="inline-ai-panel"]')?.getAttribute('data-phase') ?? null, ta: document.getElementById('elsewhere').value }))
    check('C10 别处输入框里的回车 / Esc 不被面板抢走:面板仍在、零写入、回车进了那个输入框', st.writes === 0 && st.panel === 'done' && st.ta === '\n', JSON.stringify(st))
    await page.close()
  }
  // C9 出错:面板给错误 + 重试,文档不动
  {
    const page = await open(browser, md)
    await installProbe(page, { complete: true })
    await page.evaluate(() => { window.__aiFail = 'AI 额度已用尽' })
    await selectText(page, '写得不太好')
    await pickAi(page, 'fix')
    const p = await waitPhase(page, 'error')
    const err = await page.evaluate(() => document.querySelector('[data-testid="inline-ai-panel"] .am-ai-error')?.textContent ?? null)
    check('C9 出错:给错误原文 + 重试 / 丢弃,零写入', p?.phase === 'error' && err === 'AI 额度已用尽' && p.acts.includes('retry') && (await page.evaluate(() => window.__upage.writes.length)) === 0, JSON.stringify({ p, err }))
    await page.close()
  }
}

// ─────────────────────────────── G3-06 ───────────────────────────────
const SLOWGEN = `
ctx.registerSlashItem({ id: 'slow-gen', label: 'Slow Gen', group: 'T', keywords: 'slowgen',
  run: () => new Promise((r, no) => setTimeout(() => window.__slowFail ? no(new Error('SLOW_FAIL')) : r(window.__slowOut ?? 'GEN_OUT 第一行\\n\\n- 要点一\\n- 要点二\\n'), window.__slowMs ?? 1500)) })
`
/** 光标放到 text 之后(直驱 PM 选区)并聚焦。 */
async function caretAfterText(page, text) {
  await page.evaluate((text) => {
    const view = window.__upage.probe.view()
    let at = -1
    view.state.doc.descendants((n, pos) => {
      if (at >= 0) return false
      if (n.isText) { const i = n.text.indexOf(text); if (i >= 0) { at = pos + i + text.length; return false } }
      return true
    })
    let proto = Object.getPrototypeOf(view.state.selection)
    while (Object.getPrototypeOf(proto) && Object.getPrototypeOf(proto) !== Object.prototype) proto = Object.getPrototypeOf(proto)
    view.focus()
    view.dispatch(view.state.tr.setSelection(proto.constructor.near(view.state.doc.resolve(at))))
  }, text)
  await page.waitForTimeout(60)
}
/** 在「第一段文字。」后回车新起一行,打 /slowgen 回车选中(与用户同一条路)。 */
async function pickSlow(page) {
  await caretAfterText(page, '第一段文字。')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/slowgen', { delay: 15 })
  await page.waitForTimeout(350)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(250)
}
const READING_MOD = ['/src/amadeus/unified/readingCommands\\.ts(\\?|$)', '/src/amadeus/unified/readingCommands.ts']
const readingToggle = (page) => page.evaluate(async ({ MOD, R }) => { (await eval(MOD)(R[0], R[1])).READING_COMMANDS[0].run() }, { MOD, R: READING_MOD })
const chipText = (page) => page.evaluate(() => document.querySelector('.amx-pending-insert:not([data-hidden])')?.textContent ?? null)
const caretPara = (page) => page.evaluate(() => { const v = window.__upage.probe.view(); const $f = v.state.selection.$from; return { para: $f.parent.textContent, off: $f.parentOffset } })
const vault = (page) => page.evaluate(() => window.__upage.vault.get('Unified.md'))
async function groupD(browser) {
  const md = '# 标题\n\n第一段文字。\n\n第二段文字。\n\n第三段文字。\n'
  const RESULT = '第一段文字。\n\nGEN_OUT 第一行\n\n- 要点一\n- 要点二\n\n第二段文字。'
  {
    const page = await open(browser, md)
    await page.evaluate((code) => window.__ep.loadPlugin(code, { id: 'slow-gen' }), SLOWGEN)
    await page.waitForTimeout(300)
    await pickSlow(page)
    const chip = await chipText(page)
    await caretAfterText(page, '第三段')
    await page.keyboard.type('别处')
    await page.waitForTimeout(1800)
    const c = await caretPara(page)
    await page.keyboard.type('Q')
    await page.waitForTimeout(1300)
    const d = await vault(page)
    check('D1 进行中占位钉在唤起处;期间挪到别段打字 → 结果插到唤起那行(不留空段)、光标不被拽走、接着打的字还在别段',
      !!chip && chip.includes('Slow Gen') && d.includes(RESULT) && d.includes('第三段别处Q文字。') && c.para === '第三段别处文字。' && c.off === 5 && !(await chipText(page)),
      JSON.stringify({ chip, c, d }))
    await page.close()
  }
  {
    const page = await open(browser, md)
    await page.evaluate((code) => window.__ep.loadPlugin(code, { id: 'slow-gen' }), SLOWGEN)
    await page.evaluate(() => { const t = document.createElement('textarea'); t.id = 'fake-composer'; t.style.cssText = 'position:fixed;right:10px;bottom:10px;width:200px;height:60px;z-index:9999'; document.body.appendChild(t) })
    await page.waitForTimeout(300)
    await pickSlow(page)
    await page.click('#fake-composer')
    await page.keyboard.type('chat ')
    await page.waitForTimeout(1800)
    const active = await page.evaluate(() => document.activeElement?.id ?? '')
    await page.keyboard.type('XYZ')
    await page.waitForTimeout(1300)
    const d = await vault(page)
    const composer = await page.evaluate(() => document.getElementById('fake-composer').value)
    check('D2 期间去别的输入框打字 → 完成时焦点不被抢回笔记,字留在输入框;结果照样插到唤起处',
      active === 'fake-composer' && composer === 'chat XYZ' && !d.includes('XYZ') && d.includes(RESULT), JSON.stringify({ active, composer, d }))
    await page.close()
  }
  {
    const page = await open(browser, md)
    await page.evaluate((code) => window.__ep.loadPlugin(code, { id: 'slow-gen' }), SLOWGEN)
    await page.waitForTimeout(300)
    await pickSlow(page)
    await page.waitForTimeout(1800) // 不挪光标:焦点仍在唤起那行
    const c = await caretPara(page)
    await page.keyboard.type('Z')
    await page.waitForTimeout(1300)
    const d1 = await vault(page)
    await page.keyboard.press('Meta+z') // 撤掉 Z
    await page.keyboard.press('Meta+z') // 再一步 = 整段结果
    await page.waitForTimeout(1300)
    const d2 = await vault(page)
    check('D3 焦点还在唤起那行 → 光标跟到结果末尾,接着打的字接在后面;两步 Cmd+Z(Z、整段结果)撤回原样',
      c.para === '要点二' && d1.includes('- 要点二Z') && !d2.includes('GEN_OUT') && !d2.includes('Z'), JSON.stringify({ c, d1, d2 }))
    await page.close()
  }
  {
    const page = await open(browser, md)
    await page.evaluate((code) => window.__ep.loadPlugin(code, { id: 'slow-gen' }), SLOWGEN)
    await page.waitForTimeout(300)
    await pickSlow(page)
    await page.click('.amx-pending-insert .btn')
    await page.waitForTimeout(100)
    const gone = !(await chipText(page))
    await page.waitForTimeout(1800)
    const d = await vault(page)
    const c = await caretPara(page)
    check('D4 点「取消」→ 占位消失,结果丢弃不插;唤起的 /slowgen 放回原处,光标在它后面', gone && !(d ?? '').includes('GEN_OUT') && c.para === '/slowgen' && c.off === 8, JSON.stringify({ gone, c, d }))
    await page.close()
  }
  {
    const page = await open(browser, md)
    await page.evaluate((code) => window.__ep.loadPlugin(code, { id: 'slow-gen' }), SLOWGEN)
    await page.evaluate(() => { window.__lostToasts = []; window.addEventListener('amadeus:toast', (e) => window.__lostToasts.push(e.detail.text)) })
    await page.waitForTimeout(300)
    await pickSlow(page)
    // 把唤起的那一整行删掉(连同锚)
    await page.evaluate(() => {
      const v = window.__upage.probe.view()
      const $f = v.state.selection.$from
      v.dispatch(v.state.tr.delete($f.before(1), $f.after(1)))
    })
    await page.waitForTimeout(1800)
    const d = await vault(page)
    const t = await page.evaluate(() => window.__lostToasts)
    check('D5 唤起那行被删 → 结果不插,提示一声', !(d ?? '').includes('GEN_OUT') && t.some((x) => x.includes('Slow Gen')), JSON.stringify({ d, t }))
    await page.close()
  }
  {
    const page = await open(browser, md)
    await page.evaluate((code) => window.__ep.loadPlugin(code, { id: 'slow-gen' }), SLOWGEN)
    await page.evaluate(() => { window.__srcToasts = []; window.addEventListener('amadeus:toast', (e) => window.__srcToasts.push(e.detail.text)) })
    await page.waitForTimeout(300)
    await pickSlow(page)
    await page.evaluate(() => window.__upage.setEditorMode('source')) // 生成期间切到源码模式
    await page.waitForSelector('textarea.amx-source')
    await page.waitForTimeout(1900) // 结果在源码模式里回来
    const hiddenDoc = await page.evaluate(() => window.__upage.probe.view()?.state.doc.textContent ?? '')
    const ta = await page.evaluate(() => document.querySelector('textarea.amx-source').value)
    const t = await page.evaluate(() => window.__srcToasts)
    await page.evaluate(() => window.__upage.setEditorMode('wysiwyg'))
    await page.waitForSelector('.unified-body .ProseMirror')
    await page.waitForTimeout(1300)
    const back = await page.evaluate((s) => document.querySelector(s).innerText, PM)
    const d = await vault(page)
    check('D6 结果回来时在源码模式 → 不写进隐藏编辑器(textarea / 盘上 / 切回可视都没有),提示一声',
      !hiddenDoc.includes('GEN_OUT') && !ta.includes('GEN_OUT') && !back.includes('GEN_OUT') && !(d ?? '').includes('GEN_OUT') && t.some((x) => x.includes('Slow Gen') && x.includes('源码')),
      JSON.stringify({ hiddenDoc: hiddenDoc.slice(0, 60), t, d }))
    await page.close()
  }
  // D7–D16:插件失败 / 取消。放回的只能是原来那几个字,用户之后写的不许动。
  const failing = async () => {
    const page = await open(browser, md)
    await page.evaluate((code) => window.__ep.loadPlugin(code, { id: 'slow-gen' }), SLOWGEN)
    await page.evaluate(() => { window.__slowFail = true })
    await page.waitForTimeout(300)
    await pickSlow(page)
    return page
  }
  const paras = (page) => page.evaluate(() => { const out = []; window.__upage.probe.view().state.doc.forEach((n) => out.push(n.textContent)); return out })
  const BACK = ['标题', '第一段文字。', '/slowgen', '第二段文字。', '第三段文字。']
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  {
    const page = await failing()
    const during = await paras(page)
    await page.waitForTimeout(1900)
    const after = await paras(page)
    await page.waitForTimeout(1000)
    const d = await vault(page)
    check('D7 插件失败 → /slowgen 放回原处并存盘,别的段落不动', during[2] === '' && same(after, BACK) && d.includes('第一段文字。\n\n/slowgen\n\n第二段文字。'), JSON.stringify({ during, after, d }))
    await page.close()
  }
  {
    const page = await failing()
    await page.keyboard.type('我接着写')
    await page.waitForTimeout(1900)
    const after = await paras(page)
    check('D8 等待期间在原处接着打字 → 失败后不放回,打的字原样', same(after, ['标题', '第一段文字。', '我接着写', '第二段文字。', '第三段文字。']), JSON.stringify(after))
    await page.close()
  }
  {
    const page = await failing()
    await page.evaluate(() => window.__upage.setEditorMode('source'))
    await page.waitForSelector('textarea.amx-source')
    await page.waitForTimeout(1900)
    const ta = await page.evaluate(() => document.querySelector('textarea.amx-source').value)
    await page.evaluate(() => window.__upage.setEditorMode('wysiwyg'))
    await page.waitForSelector('.unified-body .ProseMirror')
    await page.waitForTimeout(500)
    const after = await paras(page)
    check('D9 失败时在源码模式 → 源码里不冒出来,切回可视再放回', !ta.includes('/slowgen') && same(after, BACK), JSON.stringify({ ta, after }))
    await page.close()
  }
  {
    const page = await failing()
    await caretAfterText(page, '第三段')
    await page.keyboard.type('别处')
    await caretAfterText(page, '第一段')
    await page.keyboard.type('前面')
    await page.waitForTimeout(1900)
    const after = await paras(page)
    const c = await caretPara(page)
    check('D12 等待期间在前后别的段打字 → 失败后照样放回原处,光标留在用户那里',
      same(after, ['标题', '第一段前面文字。', '/slowgen', '第二段文字。', '第三段别处文字。']) && c.para === '第一段前面文字。' && c.off === 5, JSON.stringify({ after, c }))
    await page.close()
  }
  {
    const page = await failing()
    await caretAfterText(page, '第二段文字。')
    await page.keyboard.press('Enter')
    await page.keyboard.type('/slowgen', { delay: 15 })
    await page.waitForTimeout(350)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(2300)
    const after = await paras(page)
    check('D13 两个插件项同时在跑、都失败 → 两处都放回', same(after, ['标题', '第一段文字。', '/slowgen', '第二段文字。', '/slowgen', '第三段文字。']), JSON.stringify(after))
    await page.close()
  }
  {
    const page = await open(browser, md)
    await page.evaluate((code) => window.__ep.loadPlugin(code, { id: 'slow-gen' }), SLOWGEN)
    await page.evaluate(() => { window.__slowOut = '' })
    await page.waitForTimeout(300)
    await pickSlow(page)
    await page.waitForTimeout(1900)
    const after = await paras(page)
    check('D14 插件返回空串(用户在插件里取消)→ 放回原处', same(after, BACK), JSON.stringify(after))
    await page.close()
  }
  {
    const page = await failing()
    await page.evaluate(() => window.__upage.setEditorMode('source'))
    await page.waitForSelector('textarea.amx-source')
    await page.evaluate(() => { const t = document.querySelector('textarea.amx-source'); const at = t.value.indexOf('第三段') + 3; t.focus(); t.setSelectionRange(at, at) })
    await page.keyboard.type('源码里改')
    await page.waitForTimeout(1900)
    await page.evaluate(() => window.__upage.setEditorMode('wysiwyg'))
    await page.waitForSelector('.unified-body .ProseMirror')
    await page.waitForTimeout(500)
    const after = await paras(page)
    check('D15 在源码模式改了别的段、期间失败 → 切回后放回,源码里的修改还在', same(after, ['标题', '第一段文字。', '/slowgen', '第二段文字。', '第三段源码里改文字。']), JSON.stringify(after))
    await page.close()
  }
  // 手机「+」面板走 getFocusedBlockApply,不经编辑器按键:锁定页必须自己拦。
  for (const [flags, want] of [['', true], ['&uro', false]]) {
    const page = await open(browser, md, flags)
    const r = await page.evaluate(async ({ MOD }) => {
      const m = await eval(MOD)('/src/amadeus/blocks/markdown/MarkdownBlock\\.tsx(\\?|$)', '/src/amadeus/blocks/markdown/MarkdownBlock.tsx')
      let ran = false
      const before = window.__upage.probe.view().state.doc.textContent
      const apply = m.getFocusedBlockApply()
      apply?.({ id: 'x', label: 'X', group: 'T', scaffold: '', run: async () => { ran = true; return 'LOCK_OUT' } })
      await new Promise((done) => setTimeout(done, 500))
      return { registered: !!apply, ran, changed: window.__upage.probe.view().state.doc.textContent !== before }
    }, { MOD })
    check(`D16 「+」面板选插件项:${want ? '可编辑页照常执行' : '只读页不执行、不改文档'}`, r.registered && r.ran === want && r.changed === want, JSON.stringify(r))
    await page.close()
  }
  // 切进阅读要先存盘(写延迟拉长这段时间):失败落在存盘途中 / 落在阅读期间,都不许写进文档。
  for (const [id, delay, when] of [['D10', 0, '阅读期间'], ['D11', 2600, '切进阅读的存盘途中']]) {
    const page = await failing()
    await page.evaluate((ms) => { window.__upage.casDelayMs = ms }, delay)
    await readingToggle(page)
    await page.waitForTimeout(delay + 1900)
    const on = await page.evaluate(() => !!document.querySelector('.amx-reading-surface'))
    const reading = await paras(page)
    await readingToggle(page)
    await page.waitForTimeout(600)
    const after = await paras(page)
    check(`${id} 失败落在${when} → 阅读时文档不变,退出阅读再放回`, on && reading[2] === '' && same(after, BACK), JSON.stringify({ on, reading, after }))
    await page.close()
  }
}

// ─────────────────────────────── G3-05 ───────────────────────────────
const LEDGER = ['/src/stores/agentWriteLedger\\.ts(\\?|$)', '/src/stores/agentWriteLedger.ts']
async function ledger(page, fn, arg) {
  return page.evaluate(async ({ MOD, LEDGER, fn, arg }) => {
    const m = await eval(MOD)(LEDGER[0], LEDGER[1])
    const root = window.__upage.pageStore.getState().vaultRoot
    const abs = root ? `${root.replace(/[\\/]+$/, '')}/Unified.md` : 'Unified.md'
    return eval(fn)(m, abs, arg)
  }, { MOD, LEDGER, fn: fn.toString(), arg })
}
const liveCap = (page) => page.evaluate(() => document.querySelector('[data-testid="agent-live-capsule"]')?.textContent ?? null)
async function groupE(browser) {
  const md = '# 文档\n\n第一段原文。\n\n第二段原文。\n'
  {
    const page = await open(browser, md)
    await page.evaluate(() => { window.__t5 = []; window.addEventListener('amadeus:toast', (e) => window.__t5.push(e.detail)) })
    await ledger(page, (m, abs) => m.noteAgentWriteLive('w1', abs))
    await page.waitForTimeout(200)
    const cap1 = await liveCap(page)
    await caretAfterText(page, '第二段原文。')
    await page.keyboard.type('照打')
    await ledger(page, (m, abs) => m.noteAgentWriteStart('w1', [abs]))
    await page.waitForTimeout(200)
    const cap2 = await liveCap(page)
    await ledger(page, (m) => m.noteAgentWriteEnd('w1', false))
    await page.waitForTimeout(200)
    const cap3 = await liveCap(page)
    await page.waitForTimeout(1200)
    const d = await vault(page)
    check('E1 Tangu 的写入流式生成 / 在途时挂「正在修改」胶囊、不拦打字;结果回来即撤',
      !!cap1 && cap1.includes('Tangu') && !!cap2 && cap3 == null && d.includes('第二段原文。照打'), JSON.stringify({ cap1, cap2, cap3, d }))
    await page.close()
  }
  {
    const page = await open(browser, md)
    await page.evaluate(() => { window.__t5 = []; window.addEventListener('amadeus:toast', (e) => window.__t5.push({ text: e.detail.text, level: e.detail.level, act: e.detail.action?.label })) })
    const agentMd = '# 文档\n\n第一段原文。\n\n第二段原文 TANGU 改的。\n' // 改的正是用户在打的那一行:合不拢
    await caretAfterText(page, '第二段原文。')
    await page.keyboard.type('用户在打')
    await ledger(page, (m, abs, full) => m.noteAgentWriteStart('w2', [{ path: abs, full }]), agentMd)
    await page.evaluate((t) => window.__upage.fire('Unified.md', t), agentMd)
    await ledger(page, (m) => m.noteAgentWriteEnd('w2', true))
    await page.waitForTimeout(2500)
    const d = await vault(page)
    const copies = await page.evaluate(() => [...window.__upage.vault.entries()].filter(([k]) => /\(conflict /.test(k)).map(([, v]) => v))
    const t = await page.evaluate(() => window.__t5.filter((x) => x.level === 'error'))
    check('E2 打字中撞上 Tangu 改同一行 → 本地胜、Tangu 那版进冲突副本,提示点名 Tangu 并带「打开副本」',
      d.includes('第二段原文。用户在打') && !d.includes('TANGU') && copies.length === 1 && copies[0] === agentMd && t.length === 1 && t[0].text.includes('Tangu') && t[0].act === '打开副本',
      JSON.stringify({ d, copies, t }))
    await page.close()
  }
  {
    const page = await open(browser, md)
    await page.evaluate(() => { window.__t5 = []; window.addEventListener('amadeus:toast', (e) => window.__t5.push({ text: e.detail.text, level: e.detail.level })) })
    await caretAfterText(page, '第二段原文。')
    await page.keyboard.type('用户在打')
    await page.evaluate(() => window.__upage.fire('Unified.md', '# 文档\n\n第一段原文。\n\n第二段原文 别处改的。\n'))
    await page.waitForTimeout(2500)
    const t = await page.evaluate(() => window.__t5.filter((x) => x.level === 'error'))
    check('E3 对照:不是 Tangu 写的外部改动(同一行)→ 仍是「被别处改过」,不点名 Tangu、不挂正在修改胶囊',
      t.length === 1 && !t[0].text.includes('Tangu') && (await liveCap(page)) == null, JSON.stringify(t))
    await page.close()
  }
  // E2m / E3m(2026-11-14):改的是另一段 → 三方合并,不出副本
  for (const agent of [true, false]) {
    const page = await open(browser, md)
    await page.evaluate(() => { window.__t5 = []; window.addEventListener('amadeus:toast', (e) => window.__t5.push({ text: e.detail.text, level: e.detail.level })) })
    const other = agent ? '# 文档\n\n第一段 TANGU 改的。\n\n第二段原文。\n' : '# 文档\n\n第一段 别处改的。\n\n第二段原文。\n'
    await caretAfterText(page, '第二段原文。')
    await page.keyboard.type('用户在打')
    if (agent) await ledger(page, (m, abs, full) => m.noteAgentWriteStart('w3', [{ path: abs, full }]), other)
    await page.evaluate((t) => window.__upage.fire('Unified.md', t), other)
    if (agent) await ledger(page, (m) => m.noteAgentWriteEnd('w3', true))
    await page.waitForTimeout(2500)
    const d = await vault(page)
    const copies = await page.evaluate(() => [...window.__upage.vault.keys()].filter((k) => /\(conflict /.test(k)))
    const t = await page.evaluate(() => window.__t5)
    const notice = t.filter((x) => !x.level && /合并/.test(x.text))
    const m = await marks(page)
    check(agent
      ? 'E2m 打字中 Tangu 改的是另一段 → 合并进来、零副本零 error;那几处标成 Tangu 的改动,提示点名 Tangu'
      : 'E3m 对照:别人改的另一段 → 合并进来、零副本零 error,提示不点名 Tangu、不标 Tangu 的改动',
      d === other.replace('第二段原文。', '第二段原文。用户在打') && copies.length === 0 && !t.some((x) => x.level === 'error') && notice.length === 1 &&
        notice[0].text.includes('Tangu') === agent && (agent ? m.includes('TANGU') : m === ''),
      JSON.stringify({ d, copies, t, marks: m }))
    await page.close()
  }
}

// ─────────────────────────────── G3-08 ───────────────────────────────
/** 台架里挂一条生产 EditorialMessage(右侧 380px,侧栏对话的形态),onInsertNote 与 ChatView 同一条接线。
 *  React / react-dom 必须取页面已加载的那份(带 ?v=),另起一份 hooks 会炸。回执经 notificationStore 记到 window.__ntf。 */
async function mountChat(page, { quote, question = '帮我改改', reply }) {
  await page.evaluate(async ({ MOD, quote, question, reply }) => {
    const imp = eval(MOD)
    const dep = (re) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => re.test(n))
    const R = await import(dep(/\/deps\/react\.js\?/)) // 缓存目录可被 FORSION_VITE_CACHE_DIR 挪走,只认 /deps/ 末段
    const RD = await import(dep(/\/deps\/react-dom_client\.js\?/))
    const React = R.default ?? R
    const createRoot = RD.createRoot ?? RD.default.createRoot
    const { EditorialMessage } = await imp('/src/views/chat2/EditorialMessage\\.tsx(\\?|$)', '/src/views/chat2/EditorialMessage.tsx')
    const ins = await imp('/src/views/chat2/insertToNote\\.ts(\\?|$)', '/src/views/chat2/insertToNote.ts')
    const { useNotifications } = await imp('/src/stores/notificationStore\\.ts(\\?|$)', '/src/stores/notificationStore.ts')
    window.__ntf = []
    if (!window.__ntfPatched) { // 同页多次挂载只包一层,否则一条回执记两遍
      window.__ntfPatched = true
      const orig = useNotifications.getState().notify
      useNotifications.setState({ notify: (i) => { window.__ntf.push(i); return orig(i) } })
    }
    // 与 Composer2.composeOutgoing 同形:引用条逐行 `> `,空一行接正文(insertToNote.test 钉着两边同形)。
    const user = quote ? `${quote.split('\n').map((l) => `> ${l}`).join('\n')}\n\n${question}` : question
    const msgs = [
      { id: 'u1', role: 'user', content: user, status: 'done', timestamp: 1 },
      { id: 'a1', role: 'assistant', content: reply, status: 'done', timestamp: 2 },
    ]
    let host = document.querySelector('.harness-chat')
    if (!host) {
      host = document.createElement('div')
      host.className = 'harness-chat t2-chat-view'
      host.style.cssText = 'position:fixed;right:0;top:0;bottom:0;width:380px;overflow:auto;padding:16px;border-left:1px solid var(--border,#ddd);background:var(--bg,#fff);z-index:40'
      document.body.appendChild(host)
      window.__chatRoot = createRoot(host)
    }
    window.__chatRoot.render(React.createElement(EditorialMessage, {
      msg: msgs[1],
      handlers: { onCopy: () => {}, onInsertNote: (text) => { ins.insertReplyToNote(text, ins.askOriginOf(msgs, 'a1')) } },
    }))
  }, { MOD, quote, question, reply })
  await page.waitForTimeout(300)
}
const insBtn = '.harness-chat [data-act="insert-note"]'
async function clickIns(page, selector = insBtn) {
  await page.click(selector)
  await page.fill('.amx-qf-input', 'Unified', { timeout: 6000 })
  await page.locator('.amx-qf-row', { hasText: 'Unified' }).click({ timeout: 5000 })
}
const pmFocused = (page) => page.evaluate((PM) => !!document.querySelector(PM)?.contains(document.activeElement), PM)
async function openF(browser, md, flags = '') {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1560, height: 900 } })
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message))
  await page.addInitScript(() => performance.setResourceTimingBufferSize(100000))
  await page.goto(`${URL}?upage${flags}&useed=${encodeURIComponent(md)}`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.waitForSelector(PM, { timeout: 120000 })
  await page.waitForTimeout(400)
  await page.evaluate(async (MOD) => {
    const dep = (re) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => re.test(n))
    const R = await import(dep(/\/deps\/react\.js\?/))
    const RD = await import(dep(/\/deps\/react-dom_client\.js\?/))
    const { QuickFind } = await eval(MOD)('/src/quickFind\\.tsx(\\?|$)', '/src/quickFind.tsx')
    window.__upage.pageStore.setState({ vaultRoot: '/harness', pages: ['Unified.md', 'Sample.dashboard.md', 'Board.excalidraw.md'] })
    const el = document.body.appendChild(document.createElement('div'))
    ;(RD.createRoot ?? RD.default.createRoot)(el).render((R.default ?? R).createElement(QuickFind))
  }, MOD)
  return page
}
async function groupF(browser) {
  const md = '# 标题\n\n第一段。\n\n## 第二节\n\n被问的那段话，写得不太好。\n\n第二节的尾段。\n'
  const REPLY = '回答第一行 **粗体**\n\n```js\nconst a = 1\n```\n\n面积是 \\(x^2\\)'
  const REPLY_MD = '回答第一行 **粗体**\n\n```js\nconst a = 1\n```\n\n面积是 $x^2$'
  // F1 正文从没被聚焦过 → 文末;不抢焦点;代码块 / 公式原样落盘;回执点名 + 撤销
  {
    const page = await openF(browser, md)
    const focused0 = await pmFocused(page)
    await mountChat(page, { reply: REPLY })
    const aria = await page.evaluate((s) => document.querySelector(s)?.getAttribute('aria-disabled'), insBtn)
    await clickIns(page)
    await page.waitForTimeout(1500)
    const d = await vault(page)
    const st = await page.evaluate(() => ({ ntf: window.__ntf.map((x) => ({ text: x.text, act: x.action?.label })) }))
    check('F1a 正文没被聚焦过 → 插在文末;代码块与公式(\\( \\) → $)原样落盘',
      // 末尾换行不比:新块以行内公式收尾时序列化丢文末 \n,插件 'end' 写口同样如此(既有序列化怪癖,与本条无关)
      !focused0 && aria == null && d.replace(/\n$/, '') === md + '\n' + REPLY_MD, JSON.stringify({ focused0, aria, d }))
    check('F1b 不抢焦点(焦点留在聊天按钮上);回执点名笔记并带「撤销」',
      !(await pmFocused(page)) && st.ntf.length === 1 && st.ntf[0].text === '已插入「Unified」' && st.ntf[0].act === '撤销', JSON.stringify(st))
    await page.evaluate(() => window.__ntf[0]?.action?.run())
    await page.waitForTimeout(1500)
    check('F1c 回执「撤销」→ 撤回这一笔(盘上回到原文)', (await vault(page)) === md, JSON.stringify(await vault(page)))
    await page.close()
  }
  // F2 有过光标 → 光标所在块之后;连插两条按序排;各自一步 Cmd+Z
  {
    const page = await openF(browser, md)
    await caretAfterText(page, '第一段。')
    await mountChat(page, { reply: '回答甲' })
    await clickIns(page)
    await page.waitForTimeout(200)
    await mountChat(page, { reply: '回答乙' })
    await clickIns(page)
    await page.waitForTimeout(1500)
    const d = await vault(page)
    const focused = await pmFocused(page)
    if (process.env.F_SHOT) { // 观感自查:操作行(悬停才显形)+ 插进去的笔记,同框截一张
      await page.hover('.harness-chat .t2-asst')
      await page.waitForTimeout(250)
      await page.screenshot({ path: process.env.F_SHOT })
    }
    await page.evaluate((PM) => document.querySelector(PM).focus(), PM)
    await page.keyboard.press('Meta+z')
    await page.waitForTimeout(1500)
    const u1 = await vault(page)
    await page.keyboard.press('Meta+z')
    await page.waitForTimeout(1500)
    const u2 = await vault(page)
    check('F2a 光标所在块之后;连插两条按序排;不抢焦点',
      d.includes('第一段。\n\n回答甲\n\n回答乙\n\n## 第二节') && !focused, JSON.stringify({ d, focused }))
    check('F2b 每条单独一步 Cmd+Z(乙先退、再退甲)', !u1.includes('回答乙') && u1.includes('回答甲') && u2 === md, JSON.stringify({ u1, u2 }))
    await page.close()
  }
  // F3 「问 Tangu」发起的对话 → 插回被引用块之后(胜过别处的光标)
  {
    const page = await openF(browser, md)
    await installProbe(page)
    await selectText(page, '被问的那段话')
    const btn = await page.$('[data-testid="inline-toolbar"] [data-act="ask"]')
    if (btn) await btn.click()
    await page.waitForTimeout(400)
    const quote = await page.evaluate(() => window.__asked[0])
    await caretAfterText(page, '第一段。')
    await mountChat(page, { quote, reply: '改写后的那段话。' })
    await clickIns(page)
    await page.waitForTimeout(1500)
    const d = await vault(page)
    check('F3 「问 Tangu」出处 → 落在被引用块之后(不是光标处)',
      quote === '被问的那段话\n— [[Unified.md#第二节]]' && d.includes('被问的那段话，写得不太好。\n\n改写后的那段话。\n\n第二节的尾段。') && !d.includes('第一段。\n\n改写'),
      JSON.stringify({ quote, d }))
    await page.close()
  }
  // F4 回执撤销时笔记已又改过 → 不撤(那会连用户的字一起退),说明去笔记里撤
  {
    const page = await openF(browser, md)
    await caretAfterText(page, '第一段。')
    await mountChat(page, { reply: '回答丙' })
    await clickIns(page)
    await page.waitForTimeout(300)
    await caretAfterText(page, '第二节的尾段。')
    await page.keyboard.type('又打几个字')
    await page.waitForTimeout(300)
    await page.evaluate(() => window.__ntf[0]?.action?.run())
    await page.waitForTimeout(1500)
    const d = await vault(page)
    const ntf = await page.evaluate(() => window.__ntf.map((x) => x.text))
    check('F4 之后又改过 → 回执撤销不动文档,提示去笔记里撤', d.includes('回答丙') && d.includes('又打几个字') && ntf[1] === '笔记之后又有改动，请在笔记里撤销', JSON.stringify({ d, ntf }))
    await page.close()
  }
  // F5 锁定笔记不接收回答，仍可选别的笔记
  {
    const page = await openF(browser, md, '&ulock')
    await mountChat(page, { reply: '回答丁' })
    await page.evaluate(() => window.__upage.setLocked(true))
    await page.waitForTimeout(800)
    const w0 = await page.evaluate(() => window.__upage.writes.length)
    const aria = await page.evaluate((s) => document.querySelector(s)?.getAttribute('aria-disabled'), insBtn)
    await clickIns(page)
    await page.waitForTimeout(800)
    const st = await page.evaluate(() => ({ w: window.__upage.writes.length, ntf: window.__ntf.map((x) => x.text), d: window.__upage.vault.get('Unified.md') }))
    await page.evaluate(() => window.__upage.setLocked(false))
    await page.waitForTimeout(800)
    const aria2 = await page.evaluate((s) => document.querySelector(s)?.getAttribute('aria-disabled'), insBtn)
    check('F5 选中被锁定的笔记时提示失败，零写入',
      aria == null && st.w === w0 && !st.d.includes('回答丁') && st.ntf.length === 1 && st.ntf[0].startsWith('未能插入') && aria2 == null,
      JSON.stringify({ aria, aria2, w0, st }))
    await page.close()
  }
  // F6 源码模式 → 不接(不写进隐藏的编辑器),提示
  {
    const page = await openF(browser, md)
    await mountChat(page, { reply: '回答戊' })
    await page.evaluate(() => window.__upage.setEditorMode('source'))
    await page.waitForTimeout(500)
    await clickIns(page)
    await page.waitForTimeout(800)
    const ta = await page.evaluate(() => document.querySelector('.amx-source')?.value ?? '')
    await page.evaluate(() => window.__upage.setEditorMode('wysiwyg'))
    await page.waitForTimeout(800)
    const back = await page.evaluate(() => window.__upage.probe.view().state.doc.textContent)
    const ntf = await page.evaluate(() => window.__ntf.map((x) => x.text))
    check('F6 源码模式:不插(textarea / 切回可视 / 盘上都没有),提示「未能插入」',
      !ta.includes('回答戊') && !back.includes('回答戊') && !(await vault(page)).includes('回答戊') && ntf.length === 1 && ntf[0].startsWith('未能插入'),
      JSON.stringify({ ntf, ta: ta.slice(0, 40) }))
    await page.close()
  }
  // The picker must not fall through to the open note on cancellation or a vault change.
  {
    const page = await openF(browser, md)
    await mountChat(page, { reply: '回答己' })
    await page.click(insBtn)
    await page.waitForSelector('.amx-qf-row')
    const names = await page.locator('.amx-qf-title').allTextContents()
    if (process.argv.includes('--shot')) {
      await page.waitForTimeout(300)
      await page.screenshot({ path: '/tmp/forsion-insert-picker.png' })
    }
    await page.keyboard.press('Escape')
    await page.waitForSelector('.amx-qf-input', { state: 'detached' })
    check('F7a QuickFind 只列普通笔记，取消后没有插入', names.join() === 'Unified' &&
      (await vault(page)) === md && await page.evaluate(() => !window.__ntf.length), names.join())
    await page.click(insBtn)
    await page.waitForSelector('.amx-qf-input')
    await page.evaluate(() => window.__upage.pageStore.setState({ vaultRoot: '/other' }))
    await page.keyboard.press('Enter')
    await page.waitForTimeout(300)
    check('F7b 选择期间换库，拒绝同路径写入', await page.evaluate(() =>
      window.__ntf.length === 1 && !window.__upage.probe.view().state.doc.textContent.includes('回答己')))
    await page.close()
  }
  {
    const page = await openF(browser, md)
    await mountChat(page, { reply: '写到另一篇' })
    await page.evaluate(async (MOD) => {
      const { useWorkspace } = await eval(MOD)('/lcl/engine/dockviewStore\\.ts', '/@fs/lcl/engine/dockviewStore.ts')
      window.__upage.pageStore.setState({ pages: ['Unified.md', 'Other.md'] })
      useWorkspace.setState({ openView(type, params, loc, opts) {
        if (type === 'amadeus-editor' && opts.newTab) window.__upage.switchFile(params.notePath, '# Other\n')
      } })
    }, MOD)
    await page.click(insBtn)
    await page.fill('.amx-qf-input', 'Other')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => window.__upage.vault.get('Other.md')?.includes('写到另一篇'), null, { timeout: 6500 })
    check('F7c 选择未打开的笔记，只写选中那篇', (await vault(page)) === md)
    await page.close()
  }
  // F8 画布态:插入回答后右键形状设色(元素颜色只在 amadeus_canvas 行,PM 文档不变;舞台统一时间线记一格 fm)→
  //    点回执「撤销」必须拒撤(否则舞台仲裁先退的是这格颜色:颜色没了、回答还在),提示去笔记里撤。
  {
    const CV = { v: 1, mode: 'canvas', main: { x: 0, y: 0, w: 400 }, elements: [{ id: 's1', type: 'shape', shape: 'rect', x: 0, y: 300, w: 200, h: 120, text: '方块' }] }
    const page = await openF(browser, ['---', 'amadeus_schema: amadeus.page/4', `amadeus_canvas: ${JSON.stringify(CV)}`, '---', '', '# 画布', '', '主卡一段。', ''].join('\n'))
    await page.waitForTimeout(800)
    const cvOf = (d) => { const m = /^amadeus_canvas: (.*)$/m.exec(d ?? ''); try { return m ? JSON.parse(m[1]) : null } catch { return null } }
    // 对照:画布态下插入后什么都没动 → 回执撤销照常撤回(拒撤的闸不许把正常撤销也挡掉)
    await mountChat(page, { reply: '先撤的回答' })
    await clickIns(page)
    await page.waitForTimeout(1200)
    const d0a = await vault(page)
    await page.evaluate(() => window.__ntf[0]?.action?.run())
    await page.waitForTimeout(1500)
    const d0b = await vault(page)
    check('F8a 画布态对照:插入后没动别的 → 回执撤销照常撤回', d0a.includes('先撤的回答') && !d0b.includes('先撤的回答'), JSON.stringify({ d0b }))
    await mountChat(page, { reply: '画布里的回答' })
    await clickIns(page)
    await page.waitForTimeout(1200)
    const d1 = await vault(page)
    const at = await page.evaluate(() => { const r = document.querySelector('.amx-el-shape[data-el="s1"]')?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null })
    if (at) {
      await page.mouse.click(at.x, at.y, { button: 'right' })
      await page.waitForTimeout(300)
      await page.click('.amx-canvas-menu .amx-color-swatch[data-swatch="3"]').catch(() => {})
      await page.waitForTimeout(800)
    }
    const d2 = await vault(page)
    await page.evaluate(() => window.__ntf[0]?.action?.run())
    await page.waitForTimeout(1500)
    const d3 = await vault(page)
    const ntf = await page.evaluate(() => window.__ntf.map((x) => x.text))
    const col = (d) => cvOf(d)?.elements?.find((e) => e.id === 's1')?.color
    check('F8b 画布里插入后改了形状颜色 → 回执撤销拒撤:颜色与回答都还在,提示去笔记里撤',
      !!at && d1.includes('画布里的回答') && col(d2) === '3' && d3.includes('画布里的回答') && col(d3) === '3' && ntf[1] === '笔记之后又有改动，请在笔记里撤销',
      JSON.stringify({ at, c2: col(d2), c3: col(d3), ans: d3?.includes('画布里的回答'), ntf }))
    await page.close()
  }
}

async function groupG(browser) {
  const SK = '<b id="sk">交互</b><script>document.getElementById("sk").textContent = "已运行"</script>'
  const md = '# 标题\n\n第一段。\n\n```forsion-sketch\n' + SK + '\n```\n'
  // G1 笔记里的交互块:嵌入层渲成 sketch 卡(沙箱只 allow-scripts allow-forms)、源码与代码块工具条都不露、打开零写入
  {
    const page = await openF(browser, md)
    await page.waitForSelector('.unified-body .unified-embed .sketch-frame', { timeout: 8000 }).catch(() => {})
    const st = await page.evaluate(() => {
      const f = document.querySelector('.unified-body .unified-embed .sketch-frame')
      const host = document.querySelector('.unified-body .unified-embed-host[data-language="forsion-sketch"]')
      const tools = host?.querySelector(':scope > .amx-code-tools')
      return { sandbox: f?.getAttribute('sandbox'), tools: tools ? getComputedStyle(tools).display : 'absent', writes: window.__upage.writes?.length ?? 0 }
    })
    check('G1 ```forsion-sketch → sketch 卡(sandbox=allow-scripts allow-forms),代码块工具条收掉,打开零写入',
      st.sandbox === 'allow-scripts allow-forms' && (st.tools === 'none' || st.tools === 'absent') && st.writes === 0 && (await vault(page)) === md, JSON.stringify(st))
    await page.close()
  }
  // G2 对话 sketch 卡「插入笔记」→ 围栏原样落盘(HTML 里的 \\( 不被公式归一改写),笔记里随即出卡
  {
    const page = await openF(browser, '# 标题\n\n第一段。\n')
    await page.evaluate(async ({ MOD }) => {
      const imp = eval(MOD)
      const dep = (re) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => re.test(n))
      const R = await import(dep(/\/deps\/react\.js\?/))
      const RD = await import(dep(/\/deps\/react-dom_client\.js\?/))
      const React = R.default ?? R
      const createRoot = RD.createRoot ?? RD.default.createRoot
      const { EditorialMessage } = await imp('/src/views/chat2/EditorialMessage\\.tsx(\\?|$)', '/src/views/chat2/EditorialMessage.tsx')
      const ins = await imp('/src/views/chat2/insertToNote\\.ts(\\?|$)', '/src/views/chat2/insertToNote.ts')
      const host = document.createElement('div')
      host.className = 'harness-chat t2-chat-view'
      host.style.cssText = 'position:fixed;right:0;top:0;bottom:0;width:380px;overflow:auto;padding:16px;z-index:40'
      document.body.appendChild(host)
      const msg = { id: 'a1', role: 'assistant', content: '画好了', status: 'done', timestamp: 2, sketches: [{ callId: 'c1', title: '计算器', html: '<i>\\(x\\)</i>' }] }
      createRoot(host).render(React.createElement(EditorialMessage, { msg, handlers: { onCopy: () => {}, onInsertNote: (text) => { ins.insertReplyToNote(text, null) } } }))
    }, { MOD })
    await page.waitForTimeout(400)
    await clickIns(page, '.harness-chat .sketch-card [data-act="insert-note"]')
    await page.waitForTimeout(1500)
    const d = await vault(page)
    const frames = await page.evaluate(() => document.querySelectorAll('.unified-body .unified-embed .sketch-frame').length)
    // 10-20 改名:新插入的写 ```forsion-intelligent-ui-html;G1 那份旧笔记里的 ```forsion-sketch 照样出卡、原样不动。
    check('G2 对话 sketch 卡「插入笔记」→ ```forsion-intelligent-ui-html 围栏原样落盘,笔记里出卡',
      d.includes('```forsion-intelligent-ui-html\n<i>\\(x\\)</i>\n```') && frames === 1, JSON.stringify({ d, frames }))
    await page.close()
  }
  // Replay the actual tool events and verify the read receipt, including an unavailable revision.
  {
    const page = await openF(browser, '# Notes\n')
    const id = 'w_123456789abc'
    let rev = 2
    let release
    const blocked = new Promise(resolve => { release = resolve })
    await page.route('**/agent/widgets/' + id + '**', async route => {
      if (rev === 4) return route.fulfill({ status: 503 })
      if (rev >= 5) await blocked
      return route.fulfill({ json: { widget: {
        id, scope: 'project', entry: 'widget.html', rev, title: '随机编码', name: 'sample', records: { status: 'none' },
        content: '<button onclick="this.textContent=42">Generate ' + rev + '</button>',
      } } })
    })
    await page.evaluate(async ({ MOD, id }) => {
      const imp = eval(MOD)
      const dep = (re) => performance.getEntriesByType('resource').map((e) => e.name).find((n) => re.test(n))
      const R = await import(dep(/\/deps\/react\.js\?/))
      const RD = await import(dep(/\/deps\/react-dom_client\.js\?/))
      const h = (R.default ?? R).createElement
      const { EditorialMessage } = await imp('/src/views/chat2/EditorialMessage\\.tsx', '/src/views/chat2/EditorialMessage.tsx')
      const { installEngineHost } = await imp('/src/services/engine/targets\\.ts', '/src/services/engine/targets.ts')
      const { useApp } = await imp('/src/stores/appStore\\.ts', '/src/stores/appStore.ts')
      installEngineHost({ cfg: () => ({ backendUrl: location.origin }), desktopConfig: () => null })
      useApp.setState({ sessions: [{ id: 'chat', project_path: '/harness' }] })
      window.__widgets = await imp('/src/services/widgetClient\\.ts', '/src/services/widgetClient.ts')
      const receipts = await imp('/src/components/sketchReceipts\\.ts', '/src/components/sketchReceipts.ts')
      window.__reports = []
      receipts.setSketchReceiptSink((run, call, body) => window.__reports.push([call, body.phase]))
      const host = document.body.appendChild(document.createElement('div'))
      host.className = 'harness-chat t2-chat-view'
      host.style.cssText = 'position:fixed;inset:0 0 0 auto;width:420px;padding:16px;overflow:auto;z-index:40;background:var(--bg)'
      const root = (RD.createRoot ?? RD.default.createRoot)(host)
      const ref = { current: 'msg' }
      useApp.setState({ runningBySession: { chat: 'run' }, messagesBySession: { chat: [{ id: 'msg', role: 'assistant', status: 'streaming', timestamp: 2, content: '' }] } })
      window.__showChat = sid => {
        const msg = useApp.getState().messagesBySession[sid]?.[0] ?? { id: 'other', role: 'assistant', status: 'done', content: '另一段会话', timestamp: 3 }
        root.render(h(EditorialMessage, { key: sid, msg, fileCtx: { sessionId: sid }, handlers: { onCopy() {}, onInsertNote() {} } }))
      }
      window.__update = rev => {
        const name = rev === 1 ? 'sketch' : 'intelligent_ui_html'
        const call = 'html' + rev
        const args = rev === 1 ? { html: '<b>old</b>', widget: { name: 'sample' } } :
          { edits: [{ find: 'old', replace: 'new' }], widget: { id, expectedRev: rev - 1 } }
        const result = (rev === 1 ? 'Saved' : 'Updated') + ' widget "sample" (id ' + id + ', rev ' + rev + ', saved to this project).'
        const emit = (seq, type, data) => useApp.getState().reduceEvent('chat', 'run', ref, { seq, type, payload: { id: call, name, ...data } })
        emit(2 * rev - 1, 'tool_call', { arguments: JSON.stringify(args) })
        emit(2 * rev, 'tool_result', { result })
        receipts.markLiveSketch(receipts.sketchReceiptKey('chat:msg', call), { runId: 'run', sessionId: 'chat', callId: call }, rev > 1)
        window.__showChat('chat')
      }
      window.__update(1)
      window.__update(2)
    }, { MOD, id })
    // The Electron test clicks inside the nested sandbox. Here check the document and its runtime receipt.
    const source = call => page.locator('[data-widget-live] [data-sketch-call-id="' + call + '"] .sketch-frame').getAttribute('srcdoc', { timeout: 4000 })
    const reported = (call, phase) => page.waitForFunction(([c, p]) => window.__reports.some(([id, status]) => id === c && status === p), [call, phase], { timeout: 6000 })
    await reported('html2', 'ready').catch(async e => {
      console.log('Card receipts', await page.evaluate(() => [window.__reports, document.querySelector('.harness-chat')?.innerText]))
      throw e
    })
    // 这一栏放不下三个去处,它们在「⋯」里
    await page.locator('.wgt-meta .wgt-more').click()
    const places = await page.locator('.ctx-menu .ctx-item').allInnerTexts()
    await page.keyboard.press('Escape')
    check('G2a 局部修改在对话中加载完成，旧版折叠，三个摆放入口可用', (await source('html2')).includes('Generate 2') &&
      await page.locator('.wgt-old').count() === 1 && await page.locator('.wgt-meta .wgt-btn:not([aria-disabled])').count() === 1 &&
      /放进卡片区|Add to cards/.test(places[0]) && /存到仪表盘|Save to dashboard/.test(places[1]) && /放到主页|Put on Home/.test(places[2]) &&
      await page.evaluate(id => window.__widgets.projectOf(id) === '/harness', id))
    rev = 3
    await page.evaluate(() => window.__update(3))
    await reported('html3', 'ready')
    check('G2b 新工具结果使缓存刷新，同一条回答只展示最新卡片', (await source('html3')).includes('Generate 3') &&
      await page.locator('[data-widget-live]').count() === 1 && await page.locator('.wgt-old').count() === 2)
    rev = 4
    await page.evaluate(() => window.__update(4))
    await reported('html4', 'error')
    check('G2c 已保存的新版读不到时回报错误，不把旧版画成新版', await page.locator('.wgt-old').count() === 3 &&
      await page.locator('[data-widget-live], .wgt-meta, .sketch-frame').count() === 0)
    // Keep the widget read in flight until both cancellations have arrived.
    rev = 5
    const reading = page.waitForRequest(r => r.url().includes('/agent/widgets/' + id), { timeout: 4000 })
    await page.evaluate(() => window.__update(5))
    await reading
    await page.waitForFunction(() => document.querySelectorAll('.wgt-old').length === 4)
    rev = 6
    await page.evaluate(() => window.__update(6))
    const cancelled = call => page.waitForFunction(c => window.__reports.some(([id, p]) => id === c && p === 'cancelled'), call, { timeout: 1500 })
    await cancelled('html5')
    await page.evaluate(() => window.__showChat('other'))
    await cancelled('html6')
    release()
    await page.evaluate(() => window.__showChat('chat'))
    await page.waitForSelector('[data-sketch-call-id="html6"] .sketch-frame', { timeout: 5000 })
    if (process.argv.includes('--shot')) await page.screenshot({ path: '/tmp/forsion-widget-return.png' })
    const terminal = await page.evaluate(() => window.__reports.filter(([id, phase]) => ['html5', 'html6'].includes(id) && phase !== 'first-visible'))
    check('G2d 读取期间被新版取代或切走会话，及时取消且返回后仍能显示最新内容',
      JSON.stringify(terminal) === JSON.stringify([['html5', 'cancelled'], ['html6', 'cancelled']]) &&
      (await source('html6')).includes('Generate 6'), JSON.stringify(terminal))
    await page.close()
  }
  // G3 整段对话整理成笔记:complete 收到 custom + 对话记录;新笔记以一级标题命名、标题剥出正文;再来一次重名 → -2
  {
    const page = await openF(browser, '# 标题\n\n第一段。\n')
    await installProbe(page, { complete: true })
    const st = await page.evaluate(async ({ MOD }) => {
      const imp = eval(MOD)
      const { useApp } = await imp('/src/stores/appStore\\.ts(\\?|$)', '/src/stores/appStore.ts')
      const c2n = await imp('/src/views/chat2/chatToNote\\.ts(\\?|$)', '/src/views/chat2/chatToNote.ts')
      useApp.setState({
        sessions: [{ id: 's1', title: '旧会话' }],
        // The complete transcript lives below. There is no history backend in this editor fixture.
        ensureHistoryDepth: async sid => sid === 's1',
        messagesBySession: { s1: [
          { id: 'u1', role: 'user', content: '怎么发版?', status: 'done', timestamp: 1 },
          { id: 'a1', role: 'assistant', content: '先 bump 再打 tag', status: 'done', timestamp: 2 },
        ] },
      })
      window.__aiReply = '# 发版流程\n\n1. bump\n2. 打 tag'
      const can = c2n.canTurnChatIntoNote()
      const ok1 = await c2n.turnChatIntoNote('s1')
      const ok2 = await c2n.turnChatIntoNote('s1')
      return { can, ok1, ok2, req: window.__aiReqs[0], a: window.__upage.vault.get('发版流程.md'), b: window.__upage.vault.get('发版流程-2.md') }
    }, { MOD })
    check('G3 整理成笔记:custom 动作带对话记录;新笔记「发版流程.md」正文剥掉标题;再来一次 → 发版流程-2.md',
      st.can && st.ok1 && st.ok2 && st.req?.action === 'custom' && /User:\n怎么发版\?/.test(st.req?.selection || '') && st.req?.title === '旧会话'
        && st.a === '1. bump\n2. 打 tag\n' && st.b === st.a, JSON.stringify(st))
    await page.close()
  }
  // G4 宿主没有正文 AI(探针不给 complete)→ 入口不出现
  {
    const page = await openF(browser, '# 标题\n')
    await installProbe(page, { complete: false })
    const can = await page.evaluate(async ({ MOD }) => (await eval(MOD)('/src/views/chat2/chatToNote\\.ts(\\?|$)', '/src/views/chat2/chatToNote.ts')).canTurnChatIntoNote(), { MOD })
    check('G4 没有 complete → canTurnChatIntoNote 为假(菜单项不出现)', can === false, JSON.stringify({ can }))
    await page.close()
  }
}

// H = 划线条(2026-10-13):笔记的选区工具栏 = 本视图的工具 + 每个视图都有的动作区(问 Tangu、翻译、⋯ 里的插件动作)。
async function groupH(browser) {
  const md = '# 周报\n\n完成了登录页改版，写得不太好。\n\nThe second paragraph stays in English.\n'
  // H1 翻译:动作区的一枚 → 同一张预览卡;目标语言按界面语言定(中文界面:中文 → 英文),卡头能换;卡上写明谁译的
  {
    const page = await open(browser, md)
    await installProbe(page, { complete: true })
    await page.evaluate(() => { window.__aiModel = { id: 'qmt', name: 'Qwen MT', mt: true } })
    await page.evaluate(async () => {
      // 假探针的 complete 不带 model;这一条要验卡头,包一层补上(与生产 tanguProbe.translateInline 的返回同形)。
      const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/src\/amadeus\/plugins\/tanguSeam\.ts(\?|$)/.test(n))
      const m = await import(url || '/src/amadeus/plugins/tanguSeam.ts')
      const p = m.readTangu()
      m.setTanguProbe({ ...p, complete: async (req, opts) => ({ ...(await p.complete(req, opts)), ...(req.action === 'translate' ? { model: window.__aiModel } : {}) }) })
      window.__upage.switchFile('Unified.md')
    })
    await page.waitForTimeout(300)
    await selectText(page, '写得不太好')
    await page.click('[data-testid="inline-toolbar"] [data-act="translate"]')
    const p1 = await waitPhase(page, 'done')
    const req = await page.evaluate(() => window.__aiReqs.at(-1))
    const head = await page.evaluate(() => ({ lang: document.querySelector('[data-testid="inline-ai-lang"]')?.value ?? null, hint: document.querySelector('[data-testid="inline-ai-hint"]')?.textContent ?? null, writes: window.__upage.writes.length }))
    check('H1a 翻译走 action=translate,中文界面下中文选区译成英文', req?.action === 'translate' && req?.language === 'English' && req?.selection === '写得不太好', JSON.stringify(req))
    check('H1b 结果进预览卡:替换 / 插入下方 / 复制 / 丢弃;卡头有目标语言、写明是机器翻译;确认前零写入', p1?.phase === 'done' && ['replace', 'below', 'copy', 'discard'].every((a) => p1.acts.includes(a)) && head.lang === 'English' && /机器翻译.*Qwen MT/.test(head.hint || '') && head.writes === 0, JSON.stringify({ p1, head }))
    await page.selectOption('[data-testid="inline-ai-lang"]', 'Japanese')
    await page.waitForTimeout(200)
    const p2 = await waitPhase(page, 'done')
    const st = await page.evaluate((PM) => ({ req: window.__aiReqs.at(-1), n: window.__aiReqs.length, lang: document.querySelector('[data-testid="inline-ai-lang"]')?.value ?? null, target: document.querySelector(PM + ' .am-ai-target')?.textContent ?? null, writes: window.__upage.writes.length }), PM)
    check('H1c 卡头换目标语言 = 重译一次(目标区间不动,仍零写入)', p2?.phase === 'done' && st.n === 2 && st.req?.language === 'Japanese' && st.lang === 'Japanese' && st.target === '写得不太好' && st.writes === 0, JSON.stringify(st))
    await page.click('[data-testid="inline-ai-panel"] [data-act="replace"]')
    await page.waitForTimeout(1500)
    const disk = await page.evaluate(() => window.__upage.vault.get('Unified.md'))
    check('H1d 点「替换」才落盘', disk === '# 周报\n\n完成了登录页改版，Better text.。\n\nThe second paragraph stays in English.\n', JSON.stringify(disk))
    // 英文选区 → 译成中文(界面语言)
    await selectText(page, 'stays in English')
    await page.click('[data-testid="inline-toolbar"] [data-act="translate"]')
    await waitPhase(page, 'done')
    const req2 = await page.evaluate(() => window.__aiReqs.at(-1))
    check('H1e 英文选区译成界面语言(简体中文)', req2?.language === 'Chinese (Simplified)', JSON.stringify(req2))
    await page.close()
  }
  // H2 排法:缺省本视图的工具在前;设置换成「动作在前」后问 Tangu 打头(localStorage,下一次弹出生效)
  {
    const page = await open(browser, md)
    await installProbe(page, { complete: true })
    await selectText(page, '写得不太好')
    const b = await toolbarActs(page)
    const orderB = await page.evaluate(() => document.querySelector('[data-testid="inline-toolbar"]')?.getAttribute('data-order'))
    await page.keyboard.press('Escape')
    await page.evaluate(() => localStorage.setItem('forsion_selection_bar_order', 'actions'))
    await selectText(page, '登录页改版')
    const a = await toolbarActs(page)
    const orderA = await page.evaluate(() => document.querySelector('[data-testid="inline-toolbar"]')?.getAttribute('data-order'))
    await page.evaluate(() => localStorage.removeItem('forsion_selection_bar_order'))
    check('H2 缺省工具在前(AI ▾ … 问 Tangu、翻译);换成动作在前后 = 问 Tangu、翻译、AI ▾ …', orderB === 'tools' && b[0] === 'ai' && b.slice(-2).join(',') === 'ask,translate' && orderA === 'actions' && a.slice(0, 3).join(',') === 'ask,translate,ai', `${orderB}: ${b.join(',')} || ${orderA}: ${a.join(',')}`)
    await page.close()
  }
  // H3 插件动作的 scope / when / output:笔记里只列认笔记的;when 看字数;output:'none' 不出卡、不写笔记;没有可列的就没有 ⋯
  {
    const page = await open(browser, md)
    await installProbe(page, { complete: true })
    await selectText(page, '登录页改版') // 下面每一步都换一段选:Esc 关掉的那个选区在选区变之前不再弹
    const none = await toolbarActs(page)
    await page.keyboard.press('Escape')
    await page.evaluate(() => {
      window.__ran = []
      window.__ep.loadPlugin(`
        ctx.registerSelectionAction({ id: 'legacy', title: '旧式(不写 scope)', run: (cx) => 'L:' + cx.text })
        ctx.registerSelectionAction({ id: 'chat-only', title: '只在聊天', scope: ['chat'], run: () => 'x' })
        ctx.registerSelectionAction({ id: 'own-only', title: '只在自己的视图', scope: 'own', run: () => 'x' })
        ctx.registerSelectionAction({ id: 'everywhere', title: '到处', scope: 'all', icon: 'star', run: (cx) => 'E:' + cx.view + ':' + cx.editable + ':' + cx.pagePath })
        ctx.registerSelectionAction({ id: 'long', title: '长选区才有', scope: 'all', when: (cx) => cx.length >= 8 && cx.view === 'note' && cx.editable, run: () => 'x' })
        ctx.registerSelectionAction({ id: 'side', title: '自己办完', scope: 'all', output: 'none', run: (cx) => { window.__ran.push(cx.text + '|' + cx.view + '|' + (cx.source && cx.source.path)); return 'ignored' } })
      `, { id: 'sel-harness' })
    })
    await page.waitForTimeout(200)
    await selectText(page, '写得不太好')
    const tb = await toolbarActs(page)
    const short = await pickMore(page)
    await selectText(page, 'The second') // 直接换一段选(不按 Esc:那会把这个选区记成「不再弹」)
    const long = await pickMore(page, 'plugin:sel-harness:everywhere')
    const p = await waitPhase(page, 'done')
    if (p) await page.click('[data-testid="inline-ai-panel"] [data-act="discard"]')
    await page.waitForTimeout(200)
    check('H3a 没有插件动作时不画 ⋯;有了才画,排在动作区末尾', !none.includes('more') && tb.at(-1) === 'more', `${none.join(',')} || ${tb.join(',')}`)
    check('H3b ⋯ 里只列认笔记的(不写 scope / all);点名聊天、只在自己视图的不列;when 看字数', short.join(',') === 'plugin:sel-harness:legacy,plugin:sel-harness:everywhere,plugin:sel-harness:side' && long.includes('plugin:sel-harness:long'), `${short.join(',')} || ${long.join(',')}`)
    check('H3c run 拿到 view=note、editable=true、pagePath;结果进预览卡', p?.preview === 'E:note:true:Unified.md', JSON.stringify(p))
    await selectText(page, 'stays in English')
    const tb5 = await toolbarActs(page)
    const more5 = await pickMore(page, 'plugin:sel-harness:side')
    await page.waitForTimeout(400)
    const st = await page.evaluate(() => ({ ran: window.__ran.slice(), panel: !!document.querySelector('[data-testid="inline-ai-panel"]'), writes: window.__upage.writes.length, target: !!document.querySelector('.am-ai-target') }))
    check("H3d output:'none':run 被调用、不出卡、不标目标、零写入", st.ran.length === 1 && st.ran[0] === 'stays in English|note|Unified.md' && !st.panel && !st.target && st.writes === 0, `${JSON.stringify(st)} tb=${tb5.join(',')} more=${more5.join(',')}`)
    await page.close()
  }
  // H4 走查续六 6.8:选一整段(第一行满、末行只有几个字)→ 工具栏按选区各行矩形的并集居中。
  //   旧算法取首尾两个光标的中点,末行很短时中点落在左边、菜单伸到文件树上(负对照:改回 (a.left+b.left)/2 即红)。
  {
    const long = '这一段要写得足够长才会换行。'.repeat(12) + '尾巴'
    const page = await open(browser, `# 周报\n\n${long}\n`)
    await installProbe(page, { complete: true })
    const pts = await page.evaluate(({ PM, text }) => {
      const w = document.createTreeWalker(document.querySelector(PM), NodeFilter.SHOW_TEXT)
      let n
      while ((n = w.nextNode())) {
        const i = n.data.indexOf(text)
        if (i < 0) continue
        const at = (k) => { const r = document.createRange(); r.setStart(n, k); r.setEnd(n, k + 1); return r.getBoundingClientRect() }
        const a = at(i), b = at(i + text.length - 1)
        return { x0: a.left + 1, y0: a.top + a.height / 2, x1: b.right - 1, y1: b.top + b.height / 2 }
      }
      return null
    }, { PM, text: long })
    await page.mouse.move(pts.x0, pts.y0)
    await page.mouse.down()
    await page.mouse.move(pts.x1, pts.y1, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(500)
    const g = await page.evaluate(() => {
      const rs = [...window.getSelection().getRangeAt(0).getClientRects()].filter((x) => x.width)
      const l = Math.min(...rs.map((x) => x.left)), r = Math.max(...rs.map((x) => x.right))
      const tb = document.querySelector('[data-testid="inline-toolbar"]')?.getBoundingClientRect()
      return { lines: new Set(rs.map((x) => Math.round(x.top))).size, union: Math.round((l + r) / 2), tb: tb ? Math.round(tb.left + tb.width / 2) : null }
    })
    check('H4 选两行以上:划线菜单按各行矩形的并集居中(不按首尾两点的中点)', g.lines >= 2 && g.tb !== null && Math.abs(g.tb - g.union) <= 2, JSON.stringify(g))
    await page.close()
  }
  // H5 划线菜单方案 B(2026-11-08):格式栏跟着那段字走 —— 滚动不收、滚出可见区只藏、滚回来原样出现;窗口变窄不收;
  //   展开「转换为」时那一行不动、面板往远离选区的一侧长;可写结果卡跟着目标那段字走。
  //   负对照(实跑):MarkdownBlock 加回「窗口里任何滚动都收」那份监听 → H5a 红;InlineToolbar 不传 keep → H5e 红。
  {
    const TARGET = '选中这一句看格式栏跟不跟'
    const paras = Array.from({ length: 40 }, (_, i) => (i === 14 ? `第 15 段:${TARGET},后面还有几个字。` : `第 ${i + 1} 段:这是一段用来把页面撑高的正文,滚动时格式栏应该贴着选中的那几个字。`))
    const page = await open(browser, `# 跟随\n\n${paras.join('\n\n')}\n`)
    await installProbe(page, { complete: true })
    await page.evaluate(({ PM, text }) => {
      const p = [...document.querySelectorAll(PM + ' > *')].find((x) => (x.textContent ?? '').includes(text))
      p?.scrollIntoView({ block: 'center' })
    }, { PM, text: TARGET })
    await page.waitForTimeout(300)
    await selectText(page, TARGET)
    const geo = () => page.evaluate((PM) => {
      const box = (b) => (b ? { left: b.left, right: b.right, top: b.top, bottom: b.bottom } : null)
      const tb = document.querySelector('[data-testid="inline-toolbar"]:not([data-lcl-exit])')
      const s = window.getSelection()
      const card = document.querySelector('[data-testid="inline-ai-panel"]:not([data-lcl-exit])')
      return {
        tb: box(tb?.getBoundingClientRect()), hidden: !!tb?.hasAttribute('data-anchor-hidden'), opacity: tb ? getComputedStyle(tb).opacity : null, grow: tb?.dataset.grow ?? null,
        row: box(tb?.querySelector('.itb-row')?.getBoundingClientRect()), panel: box(tb?.querySelector('.itb-panel')?.getBoundingClientRect()),
        sel: s && s.rangeCount && !s.isCollapsed ? box(s.getRangeAt(0).getBoundingClientRect()) : null,
        card: box(card?.getBoundingClientRect()), cardHidden: !!card?.hasAttribute('data-anchor-hidden'), target: box(document.querySelector(PM + ' .am-ai-target')?.getBoundingClientRect()),
      }
    }, PM)
    /** 滚正文的滚动容器(往上找第一个能滚的祖先,找不到就是文档),返回实际滚了多少。 */
    const scrollBy = (dy) => page.evaluate(({ PM, dy }) => {
      let el = document.querySelector(PM)
      while (el && el !== document.body && !(el.scrollHeight > el.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) el = el.parentElement
      const s = el && el !== document.body ? el : document.scrollingElement
      const before = s.scrollTop
      s.scrollTop += dy
      return s.scrollTop - before
    }, { PM, dy })
    const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 200)))))
    const hugs = (g) => !!g.tb && !!g.sel && Math.abs((g.tb.left + g.tb.right) / 2 - (g.sel.left + g.sel.right) / 2) <= 2 &&
      ((g.tb.bottom <= g.sel.top + 1 && g.sel.top - g.tb.bottom < 16) || (g.tb.top >= g.sel.bottom - 1 && g.tb.top - g.sel.bottom < 16))
    const g0 = await geo()
    const d1 = await scrollBy(80)
    await frames()
    const g1 = await geo()
    check('H5a 滚动:格式栏不收,跟着那段字走(仍在选区上方居中,位移 = 滚动量)', !!g0.tb && d1 > 40 && !!g1.tb && !g1.hidden && hugs(g1) && Math.abs((g0.tb.top - g1.tb.top) - d1) <= 2, JSON.stringify({ d1, g0, g1 }))
    const d2 = await scrollBy(4000)
    await frames()
    const g2 = await geo()
    check('H5b 那段字滚出可见区:格式栏只藏不收(还挂着、透明),选区还在', d2 > 400 && !!g2.tb && g2.hidden && g2.opacity === '0' && !!g2.sel, JSON.stringify({ d2, g2 }))
    await scrollBy(-d2)
    await frames()
    const g3 = await geo()
    check('H5c 滚回来:格式栏原样出现、贴着那段字', !!g3.tb && !g3.hidden && g3.opacity === '1' && hugs(g3), JSON.stringify(g3))
    await page.setViewportSize({ width: 960, height: 900 })
    await frames()
    const g4 = await geo()
    await page.setViewportSize({ width: 1200, height: 900 })
    await frames()
    check('H5d 窗口变窄:格式栏不收,按新排版重摆', !!g4.tb && !g4.hidden && hugs(g4), JSON.stringify(g4))
    const g5a = await geo()
    const turn = await page.$('[data-testid="inline-toolbar"] [data-panel="turn"]')
    if (turn) { const bb = await turn.boundingBox(); await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2) }
    await frames()
    const g5 = await geo()
    check('H5e 展开「转换为」:那一行不动(±1px),面板长在行上方(往远离选区的一侧)', !!turn && !!g5a.row && !!g5.row && !!g5.panel && Math.abs(g5.row.top - g5a.row.top) <= 1 && g5.grow === 'up' && g5.panel.bottom <= g5.row.top + 1 && hugs(g5), JSON.stringify({ before: g5a.row, g5 }))
    // 直接换一段选(不按 Esc:鼠标开的面板焦点不在格式栏里,一下 Esc 就整条收掉并记成「这个选区不再弹」,
    // 第二下落进编辑器成了块选择,之后拖选不再是文字选区)
    await selectText(page, '后面还有几个字')
    await page.click('[data-testid="inline-toolbar"] [data-act="translate"]', { timeout: 5000 })
    await waitPhase(page, 'done')
    await frames()
    const g6 = await geo()
    const d3 = await scrollBy(-60)
    await frames()
    const g7 = await geo()
    check('H5f 可写结果卡跟着目标那段字走(位移 = 滚动量,仍贴在目标下面)', !!g6.card && !!g7.card && !!g7.target && d3 < -30 && !g7.cardHidden && Math.abs((g7.card.top - g6.card.top) + d3) <= 2 && g7.card.top >= g7.target.bottom - 1 && g7.card.top - g7.target.bottom < 14, JSON.stringify({ d3, g6: { card: g6.card, target: g6.target }, g7: { card: g7.card, target: g7.target } }))
    await page.close()
  }
}

async function main() {
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  const only = (process.argv.find((a) => a.startsWith('--group=')) || '').slice('--group='.length).toUpperCase()
  try {
    if (!only || only.includes('A')) await groupA(browser)
    if (!only || only.includes('B')) await groupB(browser)
    if (!only || only.includes('C')) await groupC(browser)
    if (!only || only.includes('D')) await groupD(browser)
    if (!only || only.includes('E')) await groupE(browser)
    if (!only || only.includes('F')) await groupF(browser)
    if (!only || only.includes('G')) await groupG(browser)
    if (!only || only.includes('H')) await groupH(browser)
  } finally {
    await browser.close()
  }
  const failed = results.filter((x) => !x).length
  console.log(`\n${results.length - failed}/${results.length} passed`)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
