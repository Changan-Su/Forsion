/** 渲染死循环取证(12-19:缺省 Space = Tangu 重载后渲染线程卡死,查出是对话列直属子节点同 key)。
 *  用法:台架在 reload 前 `const diag = await startDiag(win, app, file)`,reload 后 `await diag.watch()`;
 *  `AP_DIAG=<文件> npm run check:agentprofile` 就开着。输出 JSONL:
 *   - 每秒一条快照:会话行数、Atlas team 那行点不点得到(top)、对话正文几份(bodies)、正文挂上 / 摘下次数(ins / rem)、rAF 走不走;
 *   - evaluate 2.5s 不回 = 渲染线程卡死 → Debugger.pause 取 12 个完整栈样本,暂停帧上读页内计数:
 *     su = 谁在排 React 更新(scheduleUpdateOnFiber 上挂的永不停条件断点,按「被更新组件链 + lane + 调用栈」计数),
 *     colDom / colFibers = 对话列直属子节点的 DOM 与 fiber(同 key 叠正文时 fiber 一份、DOM 成百上千份),insStacks = 正文是谁插进来的;
 *   - 卡死后杀掉 Electron(app.close 不回)并抛错;连续 3 次健康快照(有行、正文一份、rAF 走)就提前返回。 */
const fs = require('fs')
const path = require('path')

async function startDiag(win, app, file) {
  // React 所在的块(文件名带哈希,另有别的 base-* 块):找含 scheduleUpdateOnFiber 定义的那个
  const dir = path.join(__dirname, '../../out/renderer/assets')
  let reactChunk = null
  let suLine = -1
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const i = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').findIndex((l) => /function scheduleUpdateOnFiber\(/.test(l))
    if (i >= 0) { reactChunk = f; suLine = i + 1; break } // 0 起的行号 + 1 = 函数体第一行
  }
  const t0 = Date.now()
  const out = (o) => fs.appendFileSync(file, JSON.stringify({ t: Date.now() - t0, ...o }) + '\n')

  // 只挂在这一页、watch() 完就撤:后面台架里的再次重载不再带探针
  const init = await win.addInitScript(() => {
    const d = (window.__rlDiag = { su: {}, suN: 0, ins: 0, rem: 0, insStacks: [] })
    const trim = (stack, from, to) => String(stack).split('\n').slice(from, to).map((x) => x.trim().replace(/\(.*\/assets\//, '(').slice(0, 90)).join(' < ')
    const isBody = (n) => n && n.nodeType === 1 && n.classList.contains('t2-chat-body')
    const ib = Node.prototype.insertBefore, ac = Node.prototype.appendChild, rc = Node.prototype.removeChild
    const noteIns = (n) => { if (!isBody(n)) return; d.ins++; if (d.insStacks.length < 3) d.insStacks.push(trim(new Error().stack, 2, 16)) }
    Node.prototype.insertBefore = function (n, r) { noteIns(n); return ib.call(this, n, r) }
    Node.prototype.appendChild = function (n) { noteIns(n); return ac.call(this, n) }
    Node.prototype.removeChild = function (n) { if (isBody(n)) d.rem++; return rc.call(this, n) }
    window.__rlRestore = () => { Node.prototype.insertBefore = ib; Node.prototype.appendChild = ac; Node.prototype.removeChild = rc }
    const name = (f) => { const t = f.type; return ((typeof t === 'string' ? t : t && (t.displayName || t.name)) || 'tag' + f.tag) + (f.key != null ? '[' + f.key + ']' : '') }
    window.__rlProbe = () => {
      const col = document.querySelector('.t2-chat-col')
      const fk = col && Object.keys(col).find((k) => k.startsWith('__reactFiber$'))
      const colDom = {}
      for (const ch of col?.children ?? []) { const k = ch.className.toString().split(' ')[0]; colDom[k] = (colDom[k] || 0) + 1 }
      const colFibers = []
      for (let f = fk ? col[fk].child : null; f && colFibers.length < 30; f = f.sibling) colFibers.push(name(f))
      return { su: d.su, suN: d.suN, ins: d.ins, rem: d.rem, insStacks: d.insStacks, colDom, colFibers }
    }
    window.__rlSU = (fiber, lane, stack) => {
      try {
        const n = []
        for (let f = fiber, i = 0; f && i < 8; i++, f = f.return) { const t = f.type; const nm = t && (t.displayName || t.name); if (nm) n.push(nm) }
        const k = n.slice(0, 5).join('<') + ' | lane ' + lane + ' | ' + trim(stack, 2, 9)
        d.su[k] = (d.su[k] || 0) + 1; d.suN++
      } catch { /* 取证不许影响被测 */ }
      return false
    }
  })

  const cdp = await win.context().newCDPSession(win)
  const scripts = {}
  let paused = null
  cdp.on('Debugger.scriptParsed', (e) => { scripts[e.scriptId] = e.url.split('/').pop().slice(0, 24) })
  cdp.on('Debugger.paused', async (e) => {
    const fr = (f) => `${f.functionName || '(anon)'}@${scripts[f.location.scriptId] || '?'}:${f.location.lineNumber + 1}`
    let probe = null
    try { probe = JSON.parse((await cdp.send('Debugger.evaluateOnCallFrame', { callFrameId: e.callFrames[0].callFrameId, expression: 'JSON.stringify(window.__rlProbe())' })).result.value) } catch (err) { probe = String(err) }
    paused = { frames: e.callFrames.map(fr), probe }
  })
  await cdp.send('Debugger.enable')
  const cond = 'window.__rlSU ? window.__rlSU(fiber, lane, new Error().stack) : false'
  if (reactChunk) await cdp.send('Debugger.setBreakpointByUrl', { urlRegex: 'assets/' + reactChunk.replace(/[.]/g, '\\.') + '$', lineNumber: suLine, condition: cond }).then((r) => out({ updateProbe: r.locations.length }), (e) => out({ updateProbeErr: String(e) }))

  return {
    async watch() {
      let healthy = 0
      let i = 0
      for (; i < 30; i++) {
        const snap = await Promise.race([
          win.evaluate(() => new Promise((res) => {
            const rows = [...document.querySelectorAll('.t2s-srow, .t2o-row')]
            const a = rows.find((e) => e.textContent.includes('Atlas team'))
            let top = null
            if (a) { const b = a.getBoundingClientRect(); const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); top = el === a || a.contains(el) ? 'self' : el?.className?.toString().slice(0, 60) }
            const base = { rows: rows.length, top, bodies: document.querySelectorAll('.t2-chat-col > .t2-chat-body').length, ins: window.__rlDiag.ins, rem: window.__rlDiag.rem, splash: !!document.getElementById('tangu-splash') }
            requestAnimationFrame(() => res({ ...base, raf: true }))
            setTimeout(() => res({ ...base, raf: false }), 1000)
          })),
          new Promise((r) => setTimeout(() => r({ evalTimeout: true }), 2500)),
        ])
        out(snap)
        if (snap.evalTimeout) {
          for (let k = 0; k < 12; k++) {
            paused = null
            cdp.send('Debugger.pause').catch(() => {})
            for (let w = 0; w < 20 && !paused; w++) await new Promise((r) => setTimeout(r, 100))
            out({ k, ...paused })
            await cdp.send('Debugger.resume').catch(() => {})
            await new Promise((r) => setTimeout(r, 250 + k * 37))
          }
          app.process().kill('SIGKILL') // 卡死的渲染进程关不掉(app.close 不回)
          throw new Error(`renderer stuck after reload (see ${file})`)
        }
        healthy = snap.rows > 0 && snap.bodies === 1 && snap.raf ? healthy + 1 : 0
        if (healthy >= 3) break
        await new Promise((r) => setTimeout(r, 1000))
      }
      if (i === 30) out({ watchExhausted: true })
      // 撤掉更新计数断点、DOM 探针和后续页面的注入,后面的台架步骤不被拖慢
      await cdp.send('Debugger.disable').catch(() => {})
      await cdp.detach().catch(() => {})
      await win.evaluate(() => window.__rlRestore?.()).catch(() => {})
      await init?.dispose?.()
    },
  }
}
module.exports = { startDiag }
