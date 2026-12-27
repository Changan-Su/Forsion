/**
 * 右栏开合期间,卡片栈(任务概览 + Agent Desk)与聊天区的交接契约(真 Chromium 断言)。
 *
 * 病史:卡片栈曾叠在对话右缘、正文给它让位(容器查询 + CSS 过渡),右栏又是 JS 补间的
 * (dockviewStore.tweenGroupWidth,200ms,1-(1-k)³)—— 两段动画各跑各的,「面板停了字还在窜」。
 * 2026-12-18 起卡片栈住进原生右栏「概览」(SummaryView),对话不再让位;本脚本改钉:
 *   ① 开 / 关右栏全程正文与输入框不让位(只有对话列变宽变窄这一段)
 *   ② 卡片因内容进 / 出场仍是动画(@starting-style 起手、display allow-discrete 离场),正文不跟着动
 * **不**断言「正文位移多少像素」—— 那个量随滚动位置剧烈波动,只打印供人看。
 *
 * 注入仓里真实的 base.css + chat2.css,故不会与源码漂移。
 * 跑:npm run check:railjank   (需 playwright-core 自装的 chromium;CHROMIUM_EXE 可覆盖)
 */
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

const results = []
function check(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

const ROOT = path.resolve(__dirname, '..')
const BASE_CSS = fs.readFileSync(path.join(ROOT, 'frontend/src/styles/base.css'), 'utf8')
const CHAT_CSS = fs.readFileSync(path.join(ROOT, 'frontend/src/views/chat2/chat2.css'), 'utf8')

// ⚠️消息长度必须参差:若每条一样长,列宽跨临界时所有段落**同帧**多折一行,
// 会人为制造出「一次跳 216px」的最坏同相,量到的不是产品行为而是 fixture 的假象。
const TEXT = '这是一段用于制造真实换行的正文。列宽一变整段就要重新折行,总高度随之变化,'
  + '而滚动位置不会自动补偿,画面里的字就会上下窜。'
const msgs = Array.from({ length: 24 }, (_, i) =>
  `<div class="t2-asst" ${i === 14 ? 'id="marker"' : ''}><div class="t2-avatar">T</div><div class="t2-asst-col">
     <div class="t2-name">TANGU</div><div class="t2-content"><p>${i}. ${TEXT.slice(0, 18 + (i * 37) % 60).repeat(1 + (i % 4))}</p></div></div></div>`).join('')

const HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body { margin:0; height:100%; }
  ${BASE_CSS}
  ${CHAT_CSS}
</style></head><body style="display:flex;width:1188px">
  <div class="t2-chat-view" id="view" style="height:100vh;display:flex;flex-direction:column;flex:1;min-width:0">
    <div class="t2-chat-body">
      <div class="t2-stream" id="stream"><div class="t2-stream-inner">${msgs}</div></div>
    </div>
    <div class="composer-anchor" id="anchor"><div class="t2-composer-wrap"><div class="t2-composer">输入框</div></div></div>
  </div>
  <div id="pane" style="width:0;height:100vh;flex:none;overflow:hidden">
    <div class="t2-summary-pane"><div class="t2-summary-host"><div class="t2-rail"><aside class="t2-tsum show" id="tsum">
      <details class="t2-card t2-tsum-in" open><summary class="t2-card-head"><span class="t2-card-title"><span class="t2-tsum-state running"><span class="t2-tsum-state-tx">正在运行</span></span></span></summary><div class="t2-card-body"></div></details>
      <details class="t2-card" open><summary class="t2-card-head"><span class="t2-card-title"><span>来源</span></span></summary>
        <div class="t2-card-body"><div class="t2-tsum-row">a.md</div><div class="t2-tsum-row">b.ts</div></div></details>
    </aside></div></div></div>
  </div>
</body></html>`

/** 页内:按 dockviewStore.tweenGroupWidth 的真实曲线补间右栏宽,逐帧采样对话正文 / 输入框的让位。 */
const RUN = `(from, to) => new Promise((resolve) => {
  const pane = document.getElementById('pane')
  const stream = document.getElementById('stream')
  const anchor = document.getElementById('anchor')
  const marker = document.getElementById('marker')
  const samples = []
  const ease = (k) => 1 - Math.pow(1 - k, 3)
  const DURATION = 200            // 与 tweenGroupWidth 一致
  let start = 0
  const step = (ts) => {
    if (!start) start = ts
    const el = ts - start
    pane.style.width = Math.round(from + (to - from) * ease(Math.min(1, el / DURATION))) + 'px'
    samples.push({
      t: el,
      markerY: marker.getBoundingClientRect().top,
      padR: parseFloat(getComputedStyle(stream).paddingRight),
      anchorR: parseFloat(getComputedStyle(anchor).paddingRight),
    })
    if (el < DURATION + 400) requestAnimationFrame(step)  // 补间后再采 400ms,抓 CSS 过渡的拖尾
    else resolve(samples)
  }
  requestAnimationFrame(step)
})`

/** 页内:切 .show(内容驱动的进 / 出场),逐帧采卡片可见性与 opacity、正文让位。 */
const FLIP = `(cls) => new Promise((resolve) => {
  const tsum = document.getElementById('tsum')
  const stream = document.getElementById('stream')
  const o = [], t0 = performance.now()
  tsum.className = cls
  const f = () => {
    const cs = getComputedStyle(tsum)
    o.push({ t: performance.now() - t0, shown: cs.display !== 'none', opacity: Number(cs.opacity), padR: parseFloat(getComputedStyle(stream).paddingRight) })
    if (performance.now() - t0 < 700) requestAnimationFrame(f); else resolve(o)
  }
  requestAnimationFrame(f)
})`

;(async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  const p = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1600, height: 900 } })
  await p.setContent(HTML)
  const reset = async (w) => {
    await p.evaluate((w) => { document.getElementById('pane').style.width = w + 'px' }, w)
    await p.waitForTimeout(500)
    await p.evaluate(() => { const s = document.getElementById('stream'); s.scrollTop = s.scrollHeight * 0.5 })
    await p.waitForTimeout(200)
  }
  const play = (from, to) => p.evaluate(`(${RUN})(${from},${to})`)
  await reset(0); const open = await play(0, 300)
  await reset(300); const close = await play(300, 0)
  const jump = (s) => Math.max(...s.slice(1).map((x, i) => Math.abs(x.markerY - s[i].markerY)))
  console.log(`\n[仅供参考·不作判据] 视口内容位移(最大帧间跳变 px): 开=${jump(open).toFixed(0)} 关=${jump(close).toFixed(0)}`)

  // ① 卡片栈住在右栏后,开 / 关右栏只是对话列变宽变窄:正文、输入框不另外让位(病史:让位和右栏补间各跑各的,「面板停了字还在窜」)
  const pads = [...open, ...close].map((x) => x.padR)
  check('⚠️开 / 关右栏全程正文不让位(没有第二段动画)', pads.every((v) => v === pads[0]), `padding-right 取值=${[...new Set(pads)].join(',')}`)
  check('输入框与正文始终一致(中线不歪)', [...open, ...close].every((x) => Math.abs(x.padR - x.anchorR) <= 1))

  // ② 卡片因内容出现 / 消失:进出场是动画不是硬切,正文不跟着动
  await reset(300)
  await p.evaluate(() => { document.getElementById('tsum').className = 't2-tsum' })
  await p.waitForTimeout(500)
  const enter = await p.evaluate(`(${FLIP})('t2-tsum show')`)
  const exit = await p.evaluate(`(${FLIP})('t2-tsum')`)
  const shownEnter = enter.filter((x) => x.shown)
  check('进场从隐藏态起手(@starting-style 生效)', shownEnter.length > 0 && shownEnter[0].opacity <= 0.2, `首帧 opacity=${shownEnter[0]?.opacity}`)
  const vis = exit.filter((x) => x.shown)
  const opac = [...new Set(vis.map((x) => x.opacity.toFixed(2)))]
  check('⚠️退场是动画不是硬切(display 挂了 allow-discrete)', vis.length > 0 && vis[vis.length - 1].t >= 100 && opac.length >= 3,
    `卡片可见=${vis.length ? vis[vis.length - 1].t.toFixed(0) : 0}ms opacity 档数=${opac.length}`)
  check('⚠️卡片进出时正文不让位', [...enter, ...exit].every((x) => x.padR === pads[0]), `padding-right 取值=${[...new Set([...enter, ...exit].map((x) => x.padR))].join(',')}`)

  await browser.close()
  const failed = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - failed}/${results.length} 通过`)
  process.exit(failed ? 1 : 0)
})()
