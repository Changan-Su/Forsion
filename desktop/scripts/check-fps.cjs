/**
 * 帧率探针:真 Electron 里回答「是不是锁帧 / 哪个动画掉帧 / 掉在哪」。量的是 out/ 产物(先 npx electron-vite build)。
 * npm run check:fps -- [选项]          报告式:只打表,不判红绿
 *
 * 两把尺子:
 *  - 上屏帧:Chromium 自己的帧管线记录(trace 里的 PipelineReporter,按 vsync 去重)—— 该出的帧里多少整帧上了屏、
 *    多少全丢、多少是「合成器上了屏但主线程那份没赶上」(布局驱动的动画就卡在这)。
 *  - 主线程去向:trace 里主线程事件按自耗时归类(脚本 / 样式 / 布局 / 绘制提交 / GC),外加样式重算每次波及多少元素。
 * 读数时优先看:滚动的等效 fps、样式耗时与波及元素数、rAF 最慢帧。「最长停顿」「活跃段等效 fps」在中间有空档的阶段
 * (切 Space)偏悲观。
 *
 * 选项:
 *   --configs=default,ambient-off,default   default = 应用缺省;ambient-off = 取色关;glass-off = 毛玻璃关;
 *                                       ambient-noset = 取色照跑但结果不写入;ambient-notrans = 去掉取色的 700ms 过渡
 *   --zoom=1.1    应用缩放。操作无效、失焦或无帧记录时退出。
 *   --msgs=80      会话里的消息条数(400 = 长会话)
 *   --reps=2       第一次(冷)之后每个动作再量几次
 *   --burn         期间把每个 CPU 核都占满(看本机负载的影响)
 *   FPS_TOP=1      每个阶段多打一行「主线程自耗时前几名」
 *
 * 2026-10-05 首次用它量出:外壳取色(theme/spaceAmbient.css)在 :root 上对会继承的登记属性做过渡,过渡期间整页样式
 * 逐帧重算 —— 80 条消息滚动 52–58 fps(不取色 97–107),400 条 21–23 fps。取色因此改成缺省关。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const U = require('./lib/uiux-electron.cjs')
const { sleep } = U
const sample = require('./lib/fps-sample.cjs')

const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : d }
const BURN = process.argv.includes('--burn')
const ZOOM = Number(arg('zoom', 1))
const REPS = Number(arg('reps', 2))
const CONFIGS = arg('configs', 'default,ambient-off,default').split(',')
const LABELS = { default: '缺省(取色跟随应用)', 'ambient-off': '取色关', ambient: '取色开', 'glass-off': '毛玻璃关', 'ambient-noset': '取色开·结果不写入', 'ambient-notrans': '取色开·去掉过渡' }

const body = (i) => `第 ${i} 条。这是一段把聊天区撑长的正文,有 **粗体**、\`代码\` 和列表:\n\n- 一\n- 二\n- 三\n\n\`\`\`ts\nconst x = ${i}\nfor (let k = 0; k < x; k++) console.log(k)\n\`\`\`\n\n| 列 A | 列 B |\n|---|---|\n| ${i} | ${i * 2} |\n`
const MESSAGES = Array.from({ length: Number(arg('msgs', 80)) }, (_, i) => ({ id: `m${i}`, role: i % 2 ? 'model' : 'user', content: body(i), timestamp: i + 1 }))

const pad = (v, n) => String(v).padStart(n)
const { RECORDER, rafStats, parseTrace } = require('./lib/fps-trace.cjs')

/** 纯净窗口:只有一个每帧挪一下的小方块。 */
const control = (app, o) => app.evaluate(async ({ BrowserWindow }, o) => {
  const w = new BrowserWindow({ width: 640, height: 420, show: false, transparent: !!o.transparent, backgroundColor: o.transparent ? '#00000000' : '#888888' })
  if (o.vibrancy) w.setVibrancy('sidebar')
  await w.loadURL('data:text/html,<body style="margin:0"><div id=a style="width:60px;height:60px;background:red"></div>')
  w.showInactive()
  await new Promise((r) => setTimeout(r, 600))
  const t = await w.webContents.executeJavaScript(`new Promise((res) => { const t = []; const a = document.getElementById('a'); const loop = (ts) => { t.push(ts); a.style.transform = 'translateX(' + (t.length % 300) + 'px)'; if (t.length < 300) requestAnimationFrame(loop); else res(t) }; requestAnimationFrame(loop) })`)
  w.destroy()
  return t
}, o)

const geometry = win => win.evaluate(() => {
  const box = document.querySelector('.t2-chat-view')?.getBoundingClientRect()
  if (!box?.width || !box.height) throw Error('Chat not visible')
  const open = side => document.querySelector('.dv-edge-' + side)?.getAttribute('aria-pressed') === 'true'
  return {
    left: { on: open('left'), edge: box.left }, right: { on: open('right'), edge: box.right },
    bottom: { on: document.querySelector('.dv-edge-more')?.dataset.bottomOpen === 'true', edge: box.bottom },
  }
})

async function panel(win, phase, side, label, open) {
  const before = (await geometry(win))[side]
  if (before.on === open) throw Error(label + ' unexpected initial state')
  const key = { left: 'Slash', right: 'Alt+KeyB', bottom: 'KeyJ' }[side]
  await phase(label, () => win.keyboard.press('ControlOrMeta+' + key), 600)
  const after = (await geometry(win))[side]
  const direction = (side === 'left' ? 1 : -1) * (open ? 1 : -1)
  if (after.on !== open || direction * (after.edge - before.edge) < 25) throw Error(label + ' did not change layout')
}

async function drag(win, phase, side, label) {
  const before = (await geometry(win))[side]
  const horizontal = side === 'bottom'
  const sash = await win.evaluate(([edge, horizontal]) => {
    const candidates = [...document.querySelectorAll('.dv-sash')].map(el => {
      const b = el.getBoundingClientRect()
      return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width, h: b.height }
    })
    return candidates.find(r => horizontal
      ? r.w > 100 && r.h < 20 && Math.abs(r.y - edge) < 15
      : r.h > 100 && r.w < 20 && Math.abs(r.x - edge) < 15)
  }, [before.edge, horizontal])
  if (!before.on || !sash) throw Error(label + ' no visible divider')
  const delta = side === 'left' ? 55 : -55
  await win.mouse.move(sash.x, sash.y)
  await phase(label, async () => {
    await win.mouse.down()
    try {
      await win.mouse.move(sash.x + (horizontal ? 0 : delta), sash.y + (horizontal ? delta : 0), { steps: 14 })
      await sleep(150)
      const middle = (await geometry(win))[side]
      if (Math.abs(middle.edge - before.edge) < 15) throw Error(label + ' divider did not move')
      await win.mouse.move(sash.x, sash.y, { steps: 14 })
    } finally { await win.mouse.up() }
  }, 550)
  if (Math.abs((await geometry(win))[side].edge - before.edge) > 5) throw Error(label + ' divider did not return')
}

async function scroll(win) {
  const stream = win.locator('.t2-chat-view .t2-stream').first()
  await stream.hover()
  const top = () => stream.evaluate(el => el.scrollTop)
  const before = await top()
  for (const d of [-200, 200]) {
    for (let i = 0; i < 20; i++) { await win.mouse.wheel(0, d); await sleep(16) }
    if (d < 0 && before - await top() < 10) throw Error('Chat did not scroll')
  }
}

async function main() {
  if (!Number.isInteger(REPS) || REPS < 0) throw Error('Invalid reps')
  const burners = []
  const { app, win, close } = await U.launch({ tag: 'fps', isolateWorkspace: true, messages: MESSAGES })
  const lines = []
  const say = (l) => { lines.push(l); console.log(l) }
  try {
    await U.boot(app, win, { space: 'tangu', width: 1440, height: 900 })
    const info = await sample.display(app, win)
    const url = await win.evaluate(() => location.protocol + '//' + location.host)
    say(`Electron ${info.electron} / Chromium ${info.chrome} | 主屏 ${Math.round(info.hz)}Hz | 渲染层 ${url.startsWith('http') ? 'dev(vite)' : 'out/ 产物(生产构建)'} | 开场负载 ${os.loadavg()[0].toFixed(1)} / ${os.cpus().length} 核${BURN ? ' | --burn' : ''}`)

    say('\n== 纯净窗口(这块屏 + Chromium 实际给多少帧) ==')
    for (const [name, o] of [['不透明', {}], ['透明', { transparent: true }], ['透明 + vibrancy', { transparent: true, vibrancy: true }]]) {
      const s = rafStats(await control(app, o))
      say(`${name.padEnd(16)} ${s.fps.toFixed(1)} fps  p95 ${s.p95.toFixed(1)}ms  最慢 ${s.max.toFixed(1)}ms`)
    }

    if (BURN) for (let i = 0; i < os.cpus().length; i++) burners.push(spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }))

    const tr = { out: {}, total: 0, marks: 0 }
    const results = [] // { cfg, name, kind: 'cold'|'hot', raf, loaf, key }
    let seq = 0
    const phase = async (cfg, name, kind, action, ms) => {
      const id = `p${seq++}`
      const t0 = await sample.start(win, id)
      const ok = await action()
      await sleep(ms)
      const r = await sample.finish(win, id, t0, name)
      if (ok === false) throw Error(name + ' did not switch')
      results.push({ cfg, name, kind, id, raf: rafStats(r.t), loaf: r.loaf })
    }

    for (let c = 0; c < CONFIGS.length; c++) {
      const name = CONFIGS[c]
      if (!LABELS[name]) throw new Error(`未知配置 ${name};可用:${Object.keys(LABELS).join(' / ')}`)
      const cfg = `${c + 1}. ${LABELS[name]}`
      await win.evaluate(([glass, ambient, zoom]) => {
        localStorage.setItem('forsion_ui_zoom', String(zoom))
        localStorage.setItem('forsion_glass', glass ? 'on' : 'off'); localStorage.setItem('forsion_theme_flat', '0')
        if (ambient) localStorage.setItem('forsion_theme_ambient', ambient); else localStorage.removeItem('forsion_theme_ambient')
      }, [name !== 'glass-off', name === 'ambient-off' ? 'off' : name.startsWith('ambient') ? 'on' : null, ZOOM])
      await win.reload({ waitUntil: 'domcontentloaded' })
      await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
      if (name === 'ambient-notrans') await win.addStyleTag({ content: ':root{--duration-ambient:0ms!important}' })
      if (name === 'ambient-noset') await win.evaluate(() => { const o = CSSStyleDeclaration.prototype.setProperty; CSSStyleDeclaration.prototype.setProperty = function (k, ...r) { if (String(k).startsWith('--space-ambient-')) return; return o.call(this, k, ...r) } })
      await sleep(2000)
      await sample.openSession(win, ZOOM, MESSAGES.length)
      await win.evaluate(RECORDER)
      const st = await win.evaluate(() => ({ ds: document.documentElement.dataset.glass, amb: document.documentElement.dataset.ambient, nodes: document.querySelectorAll('*').length, msgs: document.querySelectorAll('.t2-content').length, blur: [...document.querySelectorAll('*')].filter((e) => { const s = getComputedStyle(e).backdropFilter; return s && s !== 'none' }).length }))
      say(`\n[${cfg}] data-glass=${st.ds} data-ambient=${st.amb} | DOM 节点 ${st.nodes} | 消息 ${st.msgs} | 生效的 backdrop-filter ${st.blur} 处 | 负载 ${os.loadavg()[0].toFixed(1)}`)
      const shot = path.join(U.shotDir('fps'), `cfg${c + 1}-${name}.png`)
      await U.captureWindow(app, shot)
      const round = async kind => {
        const measure = (label, action, ms) => phase(cfg, label, kind, action, ms)
        await measure('静止', async () => {}, 1000)
        for (const [side, label] of [['left', '左栏'], ['right', '右栏'], ['bottom', '底部面板']]) {
          const initial = (await geometry(win))[side].on
          for (const open of [!initial, initial]) {
            await panel(win, measure, side, label + (open ? ' 展开' : ' 收起'), open)
            if (open) await drag(win, measure, side, label + ' 拖动')
          }
        }
        await measure('聊天区滚动', () => scroll(win), 300)
        for (const [id, label] of [['amadeus', '切到 笔记'], ['calendar', '切到 日历'], ['tangu', '切回 Tangu']]) {
          await measure(label, () => U.enterSpace(win, id, { real: true }), 800)
        }
      }
      // Stop after each round so later samples cannot evict the cold actions.
      for (let i = 0; i <= REPS; i++) {
        await app.evaluate(({ contentTracing }) => contentTracing.startRecording({ included_categories: ['benchmark', 'blink.user_timing', 'devtools.timeline', 'v8'] }))
        await round(i === 0 ? 'cold' : 'hot')
        const traceFile = await app.evaluate(({ contentTracing }) => contentTracing.stopRecording())
        try {
          const one = parseTrace(traceFile)
          Object.assign(tr.out, one.out); tr.total += one.total; tr.marks += one.marks
          say('    trace 帧记录 ' + one.total + ' 条')
        } finally { fs.rmSync(traceFile, { force: true }) }
      }
      await win.evaluate(() => { delete window.__fps })
    }
    for (const b of burners.splice(0)) b.kill('SIGKILL')

    sample.validate(results, tr)
    const vsync = 1000 / (info.hz || 60)
    say(`\n列:应出帧 → 整帧上屏(全丢率) | 主线程没赶上 | 活跃段等效 fps | 最长停顿 | rAF 最慢帧 || 主线程去向(ms):脚本/样式/布局/绘制提交/GC | 布局次数(单次最大) | 样式重算次数 × 平均波及元素`)
    const names = [...new Set(results.map((r) => r.name))]
    for (const cfg of [...new Set(results.map((r) => r.cfg))]) {
      for (const kind of REPS ? ['cold', 'hot'] : ['cold']) {
        say(`\n== ${cfg} · ${kind === 'cold' ? '第一次(冷)' : `之后 ${REPS} 次,每次平均(热)`} ==`)
        for (const name of names) {
          const rs = results.filter((r) => r.cfg === cfg && r.kind === kind && r.name === name)
          const f = rs.map((r) => tr.out[r.id]).filter(Boolean)
          const n = f.length || 1
          const sum = (k) => f.reduce((a, x) => a + x[k], 0)
          const cpu = (k) => (f.reduce((a, x) => a + x.cpu[k], 0) / n).toFixed(0)
          const want = sum('want'), shown = sum('shown'), dropped = sum('dropped'), partial = sum('partial'), active = sum('activeMs')
          const gap = Math.max(0, ...f.map((x) => x.gap))
          const rafMax = Math.max(0, ...rs.map((r) => (r.raf ? r.raf.max : 0)))
          if (!rs.length) continue
          say(`${name.padEnd(9)} ${pad((want / n).toFixed(0), 3)} → ${pad((shown / n).toFixed(0), 3)} (丢 ${pad(want ? (dropped / want * 100).toFixed(0) : 0, 2)}%) | 没赶上 ${pad((partial / n).toFixed(0), 2)} | ${pad(active > 0 ? (shown / active * 1000).toFixed(0) : '-', 3)} fps | 停顿 ${pad(gap.toFixed(0), 3)}ms | ${pad(rafMax.toFixed(0), 3)}ms${rafMax > vsync * 2.5 ? '!' : ' '} || ${pad(cpu('script'), 3)}/${pad(cpu('style'), 3)}/${pad(cpu('layout'), 3)}/${pad(cpu('paint'), 3)}/${pad(cpu('gc'), 2)} | ${pad((sum('layouts') / n).toFixed(0), 3)} 次(${Math.max(0, ...f.map((x) => x.maxLayout)).toFixed(1)}ms) | ${pad((sum('recalcs') / n).toFixed(0), 3)} × ${pad(sum('recalcs') ? (sum('recalcEls') / sum('recalcs')).toFixed(0) : 0, 4)}`)
          if (process.env.FPS_TOP && f[0]) say(`      自耗时前几名(ms,第一次): ${f[0].top}`)
        }
      }
    }
    say(`\n收场负载 ${os.loadavg()[0].toFixed(1)}`)
  } finally {
    for (const b of burners) b.kill('SIGKILL')
    await close()
  }
}
main().catch((e) => { console.error(e); process.exit(1) })
