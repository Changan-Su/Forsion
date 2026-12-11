#!/usr/bin/env node
/**
 * glass-probe — 在**正在跑的 dev 窗口**里不重启地切 mac 原生玻璃材质、侧栏染色和取色，并拍真实画面。
 *
 * 为什么要它:Playwright 的 win.screenshot() / 后台窗口截图都拍不到 NSVisualEffectView,
 * 改一次材质重启一次 dev 又太慢(12-11 Genesis 2.0 侧栏「灰蒙蒙」两次没修中)。这里:
 *   1. 给 dev 主进程发 SIGUSR1 打开 Node 调试口(127.0.0.1:9229,只在本机;进程退出即关)。
 *      dev 若本就带 --inspect=<port>,用 --port 指过去即可。
 *   2. 经调试口在主进程里调 win.setVibrancy(<type>),经 webContents 在渲染层改
 *      --g2-pane-pct(侧栏浓度)和 useTheme.setAmbient(取色开关,Vite dev 下动态 import 同一份 store)。
 *   3. shoot 由 dev Electron 用 desktopCapturer 拍整屏再裁出窗口 —— 拍的是窗口服务器合成后的真实画面，
 *      玻璃后面的壁纸也在里面(需要 Electron 有「屏幕录制」权限;会把窗口提到最前)。
 *
 * 只给 dev 用(打包版没有 Vite 源路径，也不该开调试口)。改动前的状态存进 /tmp,restore 一键还原。
 *
 *   node scripts/glass-probe.cjs state
 *   node scripts/glass-probe.cjs set --vibrancy hud --pane 60 --ambient off
 *   node scripts/glass-probe.cjs shoot --out /tmp/a.png
 *   node scripts/glass-probe.cjs matrix --out <dir> [--vibrancy sidebar,hud,...] [--pane 0,30,60] [--ambient off,on]
 *   node scripts/glass-probe.cjs backdrop <图片|off>
 *   node scripts/glass-probe.cjs restore
 *
 * 其他旋钮:
 *   --css "<规则>"        set/matrix 时往页面注入一段 <style>(试取色层变薄之类;restore 删掉)
 *   --backdrop <图片>      在主窗正下方垫一张全屏、不抢焦点的图(一般用当前壁纸),玻璃后面每张都一样，可复现;
 *                         不给就透出窗口后面真实的东西(可能是别的窗口)。backdrop off 撤掉。
 * 每张图都会读侧栏中段的平均色(sidebarRgb):不同材质读数完全相同 = 没生效或被挡住了。
 */
'use strict'
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const VIBRANCY = ['titlebar', 'selection', 'menu', 'popover', 'sidebar', 'header', 'sheet', 'window', 'hud', 'fullscreen-ui', 'tooltip', 'content', 'under-window', 'under-page']
const SAVE = path.join(os.tmpdir(), 'forsion-glass-probe.saved.json')

function args(argv) {
  const o = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) { const k = a.slice(2); const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) o[k] = true; else { o[k] = v; i++ } } else o._.push(a)
  }
  return o
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** dev 的 Electron 主进程:父进程是本检出目录下的 electron-vite dev。 */
function findDevPid() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean)
  const here = path.resolve(__dirname, '..')
  const vite = rows.find((r) => r[3].includes('electron-vite dev') && r[3].includes(here))
  if (!vite) throw new Error(`没找到 ${here} 下的 electron-vite dev`)
  const main = rows.find((r) => r[2] === vite[1] && /Electron\.app\/Contents\/MacOS\/Electron\b/.test(r[3]))
  if (!main) throw new Error('electron-vite dev 在跑，但没找到它的 Electron 主进程')
  return Number(main[1])
}

async function inspectorUrl(port, pid) {
  const list = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json())
  try { return (await list())[0].webSocketDebuggerUrl } catch { /* 还没开 */ }
  if (!pid) pid = findDevPid()
  process.kill(pid, 'SIGUSR1') // Node 的标准做法:运行中打开调试口
  for (let i = 0; i < 20; i++) { await sleep(250); try { return (await list())[0].webSocketDebuggerUrl } catch { /* 等 */ } }
  throw new Error(`发了 SIGUSR1 给 ${pid},${port} 端口仍未打开`)
}

class Main {
  static async connect(o) {
    const m = new Main()
    m.ws = new WebSocket(await inspectorUrl(Number(o.port || 9229), o.pid && Number(o.pid)))
    m.seq = 0; m.wait = new Map()
    m.ws.onmessage = (e) => { const msg = JSON.parse(e.data); const w = m.wait.get(msg.id); if (w) { m.wait.delete(msg.id); w(msg) } }
    await new Promise((r, j) => { m.ws.onopen = r; m.ws.onerror = j })
    return m
  }
  /** 在主进程里求值;body 是 async 函数体，可用 electron / win(主窗)/ page(渲染层求值)。 */
  async run(body) {
    const id = ++this.seq
    const expression = `(async () => {
      const electron = process.mainModule.require('electron')
      const all = electron.BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.isVisible() && w !== globalThis.__glassProbeBackdrop)
      const win = all.sort((a, b) => b.getBounds().width * b.getBounds().height - a.getBounds().width * a.getBounds().height)[0]
      if (!win) throw new Error('没有可见窗口')
      const page = (src) => win.webContents.executeJavaScript(src, true)
      ${body}
    })()`
    const msg = await new Promise((r) => { this.wait.set(id, r); this.ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } })) })
    if (msg.result?.exceptionDetails) throw new Error(msg.result.exceptionDetails.exception?.description || msg.result.exceptionDetails.text)
    return msg.result?.result?.value
  }
  close() { this.ws.close() }
}

const STORE = `const { useTheme } = await import('/src/stores/themeStore.ts')`

async function readState(m) {
  return m.run(`
    const r = await page(\`(async () => { ${STORE}; const d = document.documentElement; const s = useTheme.getState()
      return { lang: s.lang, mode: s.mode, glass: s.glass, ambient: s.ambient, pane: d.style.getPropertyValue('--g2-pane-pct') || null,
        systemDark: matchMedia('(prefers-color-scheme: dark)').matches, platform: d.dataset.platform, space: d.dataset.spaceAppearance,
        ambientVars: ['top', 'middle', 'bottom'].map((b) => d.style.getPropertyValue('--space-ambient-' + b)),
        css: document.getElementById('glass-probe-css')?.textContent || null } })()\`)
    return { ...r, bounds: win.getBounds(), focused: win.isFocused(), vibrancy: globalThis.__glassProbeVibrancy ?? 'sidebar' }`)
}

async function apply(m, { vibrancy, pane, ambient, css }) {
  // 取色必须最先切:setAmbient 会让宿主重放外观(syncWindowMaterial → setVibrancy('sidebar'),并把滑块值重写回
  // --g2-pane-pct)。12-11 第一版先设材质再切取色，十五张图 md5 全同 —— 全被重放回了 sidebar / 30%。
  if (ambient !== undefined) {
    const a = String(ambient === 'on' || ambient === true)
    const changed = await m.run(`return await page(\`(async () => { ${STORE}; const a = ${a}
      if (useTheme.getState().ambient === a) return false; useTheme.getState().setAmbient(a); return true })()\`)`)
    if (changed) await sleep(600)
  }
  if (css !== undefined) {
    await m.run(`await page(\`(() => { let el = document.getElementById('glass-probe-css'); const t = new TextDecoder().decode(Uint8Array.from(atob('${Buffer.from(css === true ? '' : css).toString('base64')}'), (c) => c.charCodeAt(0)))
      if (!t) { el?.remove(); return } if (!el) { el = document.createElement('style'); el.id = 'glass-probe-css'; document.head.appendChild(el) } el.textContent = t })()\`)`)
  }
  if (vibrancy !== undefined) {
    if (vibrancy !== 'none' && !VIBRANCY.includes(vibrancy)) throw new Error(`未知材质 ${vibrancy}(可选 ${VIBRANCY.join(' / ')} / none)`)
    // 与 windowMaterial.ts 的 system-glass 分支同参;none = 撤材质、窗口底全透(看「没有原生玻璃」是什么样)。
    await m.run(`const t = ${JSON.stringify(vibrancy)}; win.setBackgroundColor('#00000000'); win.setVibrancy(t === 'none' ? null : t, { animationDuration: 0 }); globalThis.__glassProbeVibrancy = t`)
  }
  if (pane !== undefined) {
    await m.run(`await page(\`document.documentElement.style.setProperty('--g2-pane-pct', ${JSON.stringify(JSON.stringify(String(pane).replace(/%$/, '') + '%')).slice(1, -1)})\`)`)
  }
}

async function saveOnce(m) {
  if (fs.existsSync(SAVE)) return
  fs.writeFileSync(SAVE, JSON.stringify(await readState(m), null, 2))
}

async function restore(m) {
  if (!fs.existsSync(SAVE)) { console.log('没有保存的原状态，什么都不改'); return }
  const s = JSON.parse(fs.readFileSync(SAVE, 'utf8'))
  await apply(m, { vibrancy: s.vibrancy, ambient: s.ambient ? 'on' : 'off' })
  await m.run(`await page(\`document.documentElement.style${s.pane ? `.setProperty('--g2-pane-pct', ${JSON.stringify(s.pane)})` : `.removeProperty('--g2-pane-pct')`}\`)`)
  await apply(m, { css: '' })
  await backdrop(m, 'off')
  fs.unlinkSync(SAVE)
  console.log('已还原', s)
}

/** 收尾关掉调试口(SIGUSR1 开的口不会自己关)。异步关，避免关在自己这条连接的回包前面。 */
async function closeInspector(m) {
  await m.run(`setTimeout(() => process.mainModule.require('node:inspector').close(), 200)`)
  console.log('调试口已关')
}

/** 垫底图:全屏无边框、不可聚焦，按「填充屏幕」铺图，叠在主窗正下方。 */
async function backdrop(m, img) {
  if (!img || img === 'off') { await m.run(`globalThis.__glassProbeBackdrop?.destroy(); globalThis.__glassProbeBackdrop = null`); return }
  const file = path.resolve(img)
  const html = path.join(os.tmpdir(), 'forsion-glass-probe-backdrop.html')
  fs.writeFileSync(html, `<!doctype html><html><body style="margin:0;overflow:hidden;background:#000"><img id=i src="${require('node:url').pathToFileURL(file).href}" style="position:fixed">
<script>const i=document.getElementById('i');i.onload=()=>{const d=JSON.parse(decodeURIComponent(location.hash.slice(1)));const k=Math.max(d.dw/i.naturalWidth,d.dh/i.naturalHeight);
i.style.width=i.naturalWidth*k+'px';i.style.height=i.naturalHeight*k+'px';i.style.left=(d.dw-i.naturalWidth*k)/2-d.ox+'px';i.style.top=(d.dh-i.naturalHeight*k)/2-d.oy+'px'}</script></body></html>`)
  await m.run(`
    const { screen, BrowserWindow } = electron
    const disp = screen.getDisplayMatching(win.getBounds()); const wa = disp.workArea, db = disp.bounds
    let bd = globalThis.__glassProbeBackdrop
    if (!bd || bd.isDestroyed()) {
      bd = globalThis.__glassProbeBackdrop = new BrowserWindow({ ...wa, frame: false, focusable: false, skipTaskbar: true, show: false, hasShadow: false, resizable: false, movable: false, backgroundColor: '#000000' })
    }
    const hash = encodeURIComponent(JSON.stringify({ dw: db.width, dh: db.height, ox: wa.x - db.x, oy: wa.y - db.y }))
    await bd.loadURL(${JSON.stringify(require('node:url').pathToFileURL(html).href)} + '#' + hash)
    bd.showInactive(); bd.moveTop(); win.moveTop()`)
}

async function shoot(m, out, { raise = true } = {}) {
  await m.run(`${raise ? "const bd = globalThis.__glassProbeBackdrop; if (bd && !bd.isDestroyed()) bd.moveTop(); win.show(); win.moveTop(); win.focus(); electron.app.focus({ steal: true });" : ''} return win.getBounds()`)
  await sleep(raise ? 700 : 300)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  // 由 dev Electron 自己拍(它一般已有「屏幕录制」权限,终端常没有):整屏合成画面 → 裁出窗口。
  await m.run(`
    const { screen, desktopCapturer } = electron
    const d = screen.getDisplayMatching(win.getBounds()), k = d.scaleFactor, b = win.getBounds()
    const srcs = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: d.size.width * k, height: d.size.height * k } })
    const s = srcs.find((x) => String(x.display_id) === String(d.id)) || srcs[0]
    const shot = s.thumbnail.crop({ x: Math.round((b.x - d.bounds.x) * k), y: Math.round((b.y - d.bounds.y) * k), width: Math.round(b.width * k), height: Math.round(b.height * k) })
    process.mainModule.require('fs').writeFileSync(${JSON.stringify(out)}, shot.toPNG())`)
  // 侧栏中段均色(窗口坐标 → 截图像素;截图是窗口区域、按屏幕倍率)
  const rgb = await m.run(`
    const r = await page(\`(() => { const g = document.querySelector('.dockview-theme-lcl .dv-groupview:has(.wb-tab--icon)') || document.querySelector('.rb')
      if (!g) return null; const b = g.getBoundingClientRect(); return { x: b.x, y: b.y + b.height * 0.55, width: b.width, height: b.height * 0.3 } })()\`)
    if (!r) return null
    const img = electron.nativeImage.createFromPath(${JSON.stringify(out)}); const k = img.getSize().width / win.getBounds().width
    const c = img.crop({ x: Math.round(r.x * k), y: Math.round(r.y * k), width: Math.round(r.width * k), height: Math.round(r.height * k) }); const bmp = c.toBitmap(); let R = 0, G = 0, B = 0, n = 0
    for (let i = 0; i < bmp.length; i += 4) { B += bmp[i]; G += bmp[i + 1]; R += bmp[i + 2]; n++ } // BGRA
    return [R, G, B].map((v) => Math.round(v / n))`)
  return { out, sidebarRgb: rgb }
}

const list = (v, dflt) => (v === undefined || v === true ? dflt : String(v).split(',').map((s) => s.trim()).filter(Boolean))

async function main() {
  const o = args(process.argv.slice(2))
  const cmd = o._[0] || 'state'
  if (o.help || o.h || cmd === 'help') { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 27).join('\n')); return }
  if (process.platform !== 'darwin') throw new Error('只在 macOS 上有原生玻璃')
  const m = await Main.connect(o)
  try {
    if (cmd === 'state') console.log(JSON.stringify(await readState(m), null, 2))
    else if (cmd === 'set') { await saveOnce(m); await apply(m, { vibrancy: o.vibrancy, pane: o.pane, ambient: o.ambient, css: o.css }); console.log(JSON.stringify(await readState(m), null, 2)) }
    else if (cmd === 'shoot') console.log(JSON.stringify(await shoot(m, path.resolve(o.out || `glass-${Date.now()}.png`))))
    else if (cmd === 'backdrop') { await saveOnce(m); await backdrop(m, o._[1] || o.image) }
    else if (cmd === 'restore') { await restore(m); if (!o['keep-inspector']) await closeInspector(m) }
    else if (cmd === 'matrix') {
      await saveOnce(m)
      const out = path.resolve(o.out || 'glass-matrix')
      const vs = list(o.vibrancy, ['sidebar', 'hud', 'under-window', 'fullscreen-ui', 'window'])
      const ps = list(o.pane, ['0', '30', '60'])
      const as = list(o.ambient, ['off'])
      const settle = Number(o.settle || 900) // 取色每秒采一次、过渡 700ms
      if (o.css !== undefined) await apply(m, { css: o.css })
      if (o.backdrop) await backdrop(m, o.backdrop)
      const tag = o.tag ? `__${o.tag}` : ''
      const rows = []
      for (const a of as) for (const v of vs) for (const p of ps) {
        await apply(m, { vibrancy: v, pane: p, ambient: a })
        await sleep(a === 'on' ? settle + 1200 : settle)
        // 每张单开一个进程拍。12-11 起初怀疑同一连接里连拍 desktopCapturer 回同一帧(md5 全同),后查明真因是
        // setAmbient 的外观重放(见 apply 头注);同进程连拍是否真有问题没单独验证，保守留着。
        const f = path.join(out, `${v}__pane${p}__ambient-${a}${tag}.png`)
        const r = JSON.parse(execFileSync(process.execPath, [__filename, 'shoot', '--out', f, '--port', String(o.port || 9229)], { encoding: 'utf8' }).trim().split('\n').at(-1))
        rows.push({ vibrancy: v, pane: p, ambient: a, ...r }); console.log(JSON.stringify(rows.at(-1)))
      }
      fs.appendFileSync(path.join(out, 'readings.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
      if (!o.keep) { await restore(m); await closeInspector(m) }
    } else throw new Error(`未知命令 ${cmd}`)
  } finally { m.close() }
}

main().catch((e) => { console.error(e.message || e); process.exit(1) })
