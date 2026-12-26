/**
 * 内存 / CPU 占用探针:真 Electron + 生产构建(先 npm run build,并在 ../tangu-agent 里 npm run build)。报告式,不判红绿(mini 除外)。
 *
 *   npm run probe:footprint -- <场景> [选项]      一次只跑一个,别和其他台架同时跑
 *
 * 场景:
 *   gpu     依次进各个 Space,记 GPU 进程占用和 IOSurface 分类
 *   windows 窗口数量对照:主窗 / 加独立窗 / 加迷你窗 / 隐藏 / 最小化
 *   hunt    做一串常见动作(切 Space、开设置、改窗口大小、聚焦主页输入框…),每步记新出现的大块 IOSurface 和它们之后有没有放掉
 *   idle    什么都不碰时的 CPU:被盖住 / 露在外面 / 最小化 / 隐藏(--states=)
 *   heap    循环操作 N 轮,看 JS 堆 / 节点 / 监听器涨不涨
 *   trace   空闲 N 秒的 trace:谁在唤醒(定时器、动画帧、截图),按脚本位置归类
 *   ab      同一个实例里把某一样东西临时关掉 / 恢复,交替 --reps 次,看它占多少(--fix=,可选项见 FIX)
 *   watch   只读采样正在运行的 App(--pid=主进程号 --every=60 --times=10):各进程 CPU 和 footprint,不连接、不操作它
 *   main    空闲 N 秒的主进程 CPU 采样,按函数归类(--state=covered|minimized)
 *   counts  数次数:停在 Tangu 空对话,每 10 秒雪人画几帧、「电脑操作」状态文件读几次,CPU 一并记下。机器很忙时定时器会迟到,次数也会偏少。
 *           四种状态:front 前台 / back 非前台 / idle 前台但一分钟没操作 / run 非前台、有对话在跑。前后台由主进程发消息模拟,不抢真焦点,
 *           操作是往页面里派发的指针事件。每段前后核对页面可见、画布没换、计数器会动,不成立就只记 invalid,不给数字
 *           idle 和 ab 场景的窗口不拿焦点,雪人是停着的;要量她动着的样子用这里的 front
 *   mini    「电脑操作」迷你窗:两个对话先后结束时跟不跟得上、全部结束后还读不读状态文件(判红绿;会在屏幕右上角短暂弹出一扇小窗;不验回焦)
 * 选项:
 *   --cfg=default|glass-off|ambient-off   外观(可用逗号给多组,逐组各起一个实例)
 *   --size=1512x949   窗口大小(逻辑像素)      --display=0|1   放在哪块屏(0 = 主屏)
 *   --space=home      idle / trace 停在哪个 Space   --sec=20   每段量几秒   --reps=3   重复几次
 *   --rounds=10 --idle=60 --snapshot   heap:每批几轮 / 末尾再空闲几秒 / 对比首末两次堆快照(--keep-snapshot=<文件> 存下末次,交给 heap-retainers.cjs)
 *   --no-dockview-cache   heap:不让 dockview 的位置缓存留住旧面板,作对照      --out=<文件>  结果 JSON
 * 读数里带 invalid 的一段作废:途中有进程退出或换新。堆快照含页面内容,别拿真实数据目录跑,也别提交。
 * 选了哪块屏决定像素倍率;窗口照 TANGU_HARNESS_QUIET 压在普通窗口底下,不抢焦点。
 */
const fs = require('node:fs')
const P = require('./lib/perf-probe.cjs')
const { sleep } = P
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d }
const scene = process.argv[2]
const CFG = {
  default: {}, 'glass-off': { forsion_glass: 'off' }, 'ambient-off': { forsion_theme_ambient: 'off' },
}
const [W, H] = arg('size', '1512x949').split('x').map(Number), DISPLAY = +arg('display', 0), SEC = +arg('sec', 20), REPS = +arg('reps', 3)
const SPACES = arg('spaces', 'home,tangu,amadeus,calendar').split(',')
const results = []
const log = (o) => { results.push(o); console.log(JSON.stringify(o)); if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify(results, null, 1)) }

const NOTE = (i) => `# 测试页 ${i}\n\n` + Array.from({ length: 40 }, (_, k) => `第 ${k} 段。这是一段普通正文,有 **粗体** 和 \`代码\`。\n\n- 一\n- 二\n`).join('\n')
const vault = (dir) => { for (let i = 0; i < 12; i++) fs.writeFileSync(`${dir}/测试页 ${i}.md`, NOTE(i)) }

// dockview 的 PositionCache 用 Map 按元素记位置,不删旧的。这里不让它存,用来对照它留住了多少
const NO_DOCKVIEW_CACHE = `(()=>{const set=Map.prototype.set;Map.prototype.set=function(k,v){return v&&v.rect&&v.frameId!==undefined&&k instanceof Element?this:set.call(this,k,v)}})()`
async function start(cfg) {
  const early = process.argv.includes('--no-dockview-cache') && (async (a) => { await a.page.send('Page.enable'); await a.page.send('Page.addScriptToEvaluateOnNewDocument', { source: NO_DOCKVIEW_CACHE }) })
  const app = await P.launch({ storage: { forsion_theme_pref: 'light', ...CFG[cfg] }, vault, early: early || undefined, env: (tmp) => { if (scene !== 'counts' && scene !== 'mini') return {}; fs.mkdirSync(`${tmp}/cu`); return { PI_CU_SOCKET_PATH: `${tmp}/cu/bridge.sock` } } })
  app.info = await app.mainEval(`
    const w=E.BrowserWindow.getAllWindows().sort((a,b)=>a.id-b.id)[0], d=E.screen.getAllDisplays()[${DISPLAY}]
    if(!d) throw new Error('没有第 ${DISPLAY} 块屏')
    w.setBounds({x:d.workArea.x,y:d.workArea.y,width:Math.min(${W},d.workArea.width),height:Math.min(${H},d.workArea.height)})
    await new Promise(r=>setTimeout(r,800))
    return {scale:d.scaleFactor,bounds:w.getBounds(),windows:E.BrowserWindow.getAllWindows().map(x=>({id:x.id,b:x.getBounds(),visible:x.isVisible()})),version:E.app.getVersion()}`)
  app.info.attrs = await app.eval(`(()=>{const d=document.documentElement.dataset;return {theme:d.theme,glass:d.glass,ambient:d.ambient,glassWindow:d.glassWindow,dpr:devicePixelRatio}})()`)
  return app
}
async function gpu(app, cfg) {
  const pid = P.procs(app).gpu
  for (let r = 0; r < REPS; r++) for (const sp of SPACES) {
    const ok = await P.enterSpace(app, sp); await sleep(7000)
    const d = await P.gpuImages(app, pid), f = P.footprint(pid)
    log({ scene, cfg, rep: r, space: sp, ok, gpuMB: f.mb, iosMB: f.cat.IOSurface, ...summary(d), sizes: sizes(d) })
    if (process.argv.includes('--layers')) log({ space: sp, layers: (await P.layers(app)).slice(0, 24) })
  }
}
const sizes = ({ images }) => { const c = {}; for (const x of images) if (x.mb >= 1) { const k = `${x.label} ${x.size}`; (c[k] ??= [0, 0])[0]++; c[k][1] += x.mb } return Object.entries(c).sort((a, b) => b[1][1] - a[1][1]).slice(0, 10).map(([k, v]) => `${k} ×${v[0]} = ${v[1].toFixed(0)}MB`) }

const ACTIONS = {
  home: (a) => P.enterSpace(a, 'home'), tangu: (a) => P.enterSpace(a, 'tangu'), amadeus: (a) => P.enterSpace(a, 'amadeus'), calendar: (a) => P.enterSpace(a, 'calendar'),
  settings: async (a) => { await key(a, ',', 4); await sleep(1500); await key(a, 'Escape', 0) },
  palette: async (a) => { await key(a, 'k', 4); await sleep(1200); await key(a, 'Escape', 0) },
  homeFocus: async (a) => { await P.enterSpace(a, 'home'); await sleep(800); await a.eval(`document.querySelector('.hp-root textarea, .hp-root [contenteditable]')?.focus()`); await sleep(1500); await a.eval('document.activeElement?.blur()') },
  account: async (a) => { const open = () => a.eval(`[...document.querySelectorAll('button,[role=button]')].find(b=>/账号与设置/.test((b.getAttribute('aria-label')||'')+b.title))?.click()`); await open(); await sleep(700) }, // 只开不关:浮层展开途中的整图在关掉几秒后就没了
  resize: async (a) => { for (const k of [0.7, 0.85, 1]) { await a.mainEval(`const w=E.BrowserWindow.getAllWindows().sort((a,b)=>a.id-b.id)[0];w.setSize(${Math.round(W * k)},${Math.round(H * k)});`); await sleep(500) } },
  note: async (a) => { await P.enterSpace(a, 'amadeus'); await sleep(800); await a.eval(`[...document.querySelectorAll('[class*=tree] *,[class*=side] *')].find(e=>e.children.length===0&&/测试页 3/.test(e.textContent))?.click()`); await sleep(1200) },
}
const KEYCODE = { ',': 188, k: 75, Escape: 27 }
async function key(a, k, mod) { for (const type of ['rawKeyDown', 'keyUp']) await a.page.send('Input.dispatchKeyEvent', { type, key: k, code: k === ',' ? 'Comma' : k.length === 1 ? 'Key' + k.toUpperCase() : k, windowsVirtualKeyCode: KEYCODE[k], modifiers: mod }) }

async function hunt(app, cfg) {
  const gpuPid = P.procs(app).gpu
  let prev = await P.gpuImages(app, gpuPid)
  const steps = arg('steps', 'home,homeFocus,tangu,settings,palette,amadeus,note,calendar,resize,home').split(',')
  log({ scene, cfg, step: 'start', ...summary(prev) })
  for (const st of steps) {
    const t = Date.now()
    await ACTIONS[st](app)
    const odd = new Set(), t1 = Date.now() // 尺寸没按图块规格取整的整张:带滤镜元素的遮罩、画布。动作后 3 秒内隔一会儿看一次
    let now; do { now = await P.gpuImages(app, gpuPid); for (const x of now.images) if (isOdd(x)) odd.add(`${x.label} ${x.size}`); await sleep(400) } while (Date.now() - t1 < 3000)
    const had = new Set(prev.images.map((x) => x.name))
    if (arg('shots')) fs.writeFileSync(`${arg('shots')}/${cfg}-${results.length}-${st}.png`, Buffer.from((await app.page.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    log({ scene, cfg, step: st, sec: Math.round((Date.now() - t) / 1000), ...summary(now), odd: [...odd], oddLeft: now.images.filter(isOdd).map((x) => x.size), fresh: now.images.filter((x) => x.mb >= 3 && !had.has(x.name)).map((x) => `${x.label} ${x.size}`) })
    prev = now
  }
  const f = P.footprint(gpuPid); log({ scene, cfg, step: 'end', gpuMB: f.mb, iosMB: f.cat.IOSurface })
}
const isOdd = (x) => { const [w, h] = x.size.split('x').map(Number); return x.mb >= 1 && x.label !== '窗口缓冲' && (w % 16 !== 0 || h % 16 !== 0) }
/** 按用途合计(张数 / MB)。 */
function summary({ images }) {
  const g = {}; for (const x of images) { const c = g[x.label] ??= { n: 0, mb: 0 }; c.n++; c.mb = +(c.mb + x.mb).toFixed(1) }
  return { totalMB: P.sum(images), by: Object.entries(g).sort((a, b) => b[1].mb - a[1].mb).slice(0, 8).map(([k, v]) => `${k} ×${v.n} ${v.mb}MB`) }
}

/** 窗口数量:只有主窗 → 加一扇独立窗 → 加一扇迷你窗 → 迷你窗隐藏(没销毁)→ 主窗最小化。每步记 GPU 和各渲染进程。 */
async function windows(app, cfg) {
  await P.enterSpace(app, 'tangu'); const pid = P.procs(app).gpu
  const main = `const w=E.BrowserWindow.getAllWindows().sort((a,b)=>a.id-b.id)[0];`
  const rec = async (step) => { await sleep(7000); const p = P.procs(app), f = P.footprint(pid), d = await P.gpuImages(app, pid); const n = await app.mainEval(`return E.BrowserWindow.getAllWindows().map(w=>w.getSize().join('x')+(w.isMinimized()?'最小化':w.isVisible()?'':'隐藏'))`); log({ scene, cfg, step, windows: n, gpuMB: f.mb, iosMB: f.cat.IOSurface, ...summary(d), rendererMB: p.renderer.map((x) => P.footprint(x).mb), mainMB: P.footprint(p.main).mb }) }
  await rec('只有主窗')
  await app.eval(`window.tangu.openDetached([], undefined, { space: 'amadeus' })`); await rec('加一扇独立窗')
  await app.eval(`window.tangu.openMini()`); await rec('加一扇迷你窗')
  await app.mainEval(`const ws=E.BrowserWindow.getAllWindows().sort((a,b)=>a.id-b.id);ws[ws.length-1].hide()`); await rec('迷你窗隐藏')
  await app.mainEval(main + `w.minimize()`); await rec('主窗最小化')
}

/** 空闲 CPU。状态:covered = 压在别的窗口底下(台架窗口缺省就在最底层);front = 置顶,但只在屏幕右边露出一条,不挡人;
 *  minimized / hidden。量的时候断开页面调试口。 */
async function idle(app, cfg) {
  await P.enterSpace(app, arg('space', 'home')); await sleep(6000)
  const states = arg('states', 'covered,front,minimized,hidden').split(',')
  app.page.close()
  const W0 = `const w=E.BrowserWindow.getAllWindows().sort((a,b)=>a.id-b.id)[0];`
  const set = {
    covered: `w.isMinimized()&&w.restore();w.setAlwaysOnTop(true,'normal',-1);w.showInactive()`,
    front: `w.isMinimized()&&w.restore();const d=E.screen.getAllDisplays()[${DISPLAY}].bounds;w.setAlwaysOnTop(true,'floating');w.setPosition(d.x+d.width-60,w.getPosition()[1]);w.showInactive()`,
    minimized: `w.minimize()`, hidden: `w.hide()`,
  }
  for (let r = 0; r < REPS; r++) for (const st of states) {
    await app.mainEval(W0 + set[st]); await sleep(2500)
    const cpu = await P.cpu(app, SEC)
    const vis = await app.mainEval(W0 + `return w.webContents.executeJavaScript('document.visibilityState')`)
    log({ scene, cfg, space: arg('space', 'home'), state: st, rep: r, cpu, visibilityState: vis, load: +require('os').loadavg()[0].toFixed(0) })
    if (st === 'front') await app.mainEval(W0 + `const d=E.screen.getAllDisplays()[${DISPLAY}].workArea;w.setAlwaysOnTop(true,'normal',-1);w.setPosition(d.x,d.y)`)
  }
}

async function heap(app, cfg) {
  const rounds = +arg('rounds', 10), snapAt = process.argv.includes('--snapshot') || !!arg('keep-snapshot')
  const main = P.procs(app).renderer[0]
  const rec = async (label) => { const h = await P.heap(app), f = P.footprint(main); log({ scene, cfg, label, ...h, footprintMB: f.mb, tag16: f.cat['App-Specific Tag 16'], tag14: f.cat['App-Specific Tag 14'] }) }
  await sleep(2000); await rec('刚启动')
  const cyc = arg('steps', 'home,tangu,note,calendar,settings').split(',')
  let before
  for (let b = 0; b < REPS; b++) {
    for (let i = 0; i < rounds; i++) for (const s of cyc) { await ACTIONS[s](app); await sleep(250) }
    await P.enterSpace(app, 'tangu'); await sleep(1500); await rec(`${(b + 1) * rounds} 轮后`)
    if (snapAt && b === 0) before = await P.heapSummary(app)
    if (snapAt && b === REPS - 1 && before) log({ scene, cfg, label: '第一批之后新留住的对象', diff: P.heapDiff(before, await P.heapSummary(app, arg('keep-snapshot'))) })
  }
  const wait = +arg('idle', 0); if (wait) { await sleep(wait * 1000); await rec(`再空闲 ${wait} 秒`) }
}

async function trace(app, cfg) {
  await P.enterSpace(app, arg('space', 'home')); await sleep(6000)
  const live = await app.eval(`(()=>{const nm=(e)=>e.tagName.toLowerCase()+'.'+String(e.className?.baseVal??e.className).trim().split(/\\s+/).slice(0,2).join('.');
    const an=document.getAnimations().filter(x=>x.playState==='running').map(x=>(x.animationName||x.transitionProperty)+' @ '+nm(x.effect.target));
    const f=[];for(const e of document.querySelectorAll('*'))for(const ps of [null,'::before','::after']){const c=getComputedStyle(e,ps);if(ps&&c.content==='none')continue;if((c.backdropFilter!=='none'||/blur|drop-shadow/.test(c.filter))&&e.checkVisibility()){const r=e.getBoundingClientRect();f.push(nm(e)+(ps||'')+' '+Math.round(r.width)+'x'+Math.round(r.height)+' '+(c.backdropFilter!=='none'?'backdrop ':'')+(c.filter!=='none'?'filter':''))}}
    return {animations:an,filters:f}})()`)
  log({ scene, cfg, space: arg('space', 'home'), live })
  const ev = await P.trace(app, SEC, ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.stack', 'v8.execute', 'viz', 'cc', 'gpu', 'ui', 'toplevel', 'ipc', 'blink.user_timing'])
  const f = arg('trace', `${app.tmp}.trace.json`); fs.writeFileSync(f, JSON.stringify({ traceEvents: ev }))
  const cnt = {}, inc = (k, d) => { const c = cnt[k] ??= { n: 0, ms: 0 }; c.n++; c.ms += (d || 0) / 1000 }
  for (const e of ev) {
    if (e.name === 'TimerFire' || e.name === 'FunctionCall' || e.name === 'FireAnimationFrame') { const d = e.args?.data || {}; const st = d.stackTrace?.[0] || d; inc(`${e.name} ${(st.url || '').split('/').pop()}:${st.lineNumber ?? ''}:${st.columnNumber ?? ''} ${st.functionName || ''}`, e.dur) }
    else if (['DrawFrame', 'BeginFrame', 'Display::DrawAndSwap', 'SkiaRenderer::SwapBuffers', 'UpdateLayoutTree', 'Layout', 'Paint', 'Commit', 'CopyOutputRequest', 'SkiaOutputSurfaceImplOnGpu::CopyOutput', 'RasterTask'].includes(e.name)) inc(e.name, e.dur)
  }
  log({ scene, cfg, sec: SEC, top: Object.entries(cnt).sort((a, b) => b[1].n - a[1].n).slice(0, 30).map(([k, v]) => `${v.n} 次 ${v.ms.toFixed(1)}ms ${k}`), file: f })
}

/** 可以单独关掉的东西。css = 注入页面;media = 模拟系统的「减少动态效果」;off / on = 在主进程里执行。
 *  被盖住的静止窗口不出帧,改了样式也不会重画:只适合量本身在动的东西,静态的模糊层这样量会得到「没有变化」。 */
const FIX = {
  snowman: { space: 'tangu', css: '.t2-xyra-snowman{display:none!important}' },
  motion: { space: 'tangu', media: true },
  ambientCapture: { space: 'amadeus', off: `const c=w.webContents;c.__cap??=c.capturePage;c.capturePage=async()=>E.nativeImage.createEmpty()`, on: `const c=w.webContents;if(c.__cap)c.capturePage=c.__cap` },
}
async function ab(app, cfg) {
  const pid = P.procs(app).gpu, W0 = `const w=E.BrowserWindow.getAllWindows().sort((a,b)=>a.id-b.id)[0];`
  for (const name of arg('fix', Object.keys(FIX).join(',')).split(',')) {
    const f = FIX[name]; await P.enterSpace(app, arg('space', f.space)); await sleep(4000)
    for (let r = 0; r < REPS; r++) for (const on of [true, false]) {
      if (f.css) await app.eval(`(()=>{const s=document.getElementById('perf-ab')||document.head.appendChild(Object.assign(document.createElement('style'),{id:'perf-ab'}));s.textContent=${JSON.stringify(on ? '' : f.css)}})()`)
      else if (f.media) await app.page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: on ? '' : 'reduce' }] })
      else await app.mainEval(W0 + (on ? f.on : f.off))
      await sleep(8000) // 图层资源约 5 秒后才归还
      const cpu = await P.cpu(app, SEC), d = await P.gpuImages(app, pid), m = P.footprint(pid)
      log({ scene, cfg, fix: name, on, rep: r, cpu, gpuMB: m.mb, iosMB: m.cat.IOSurface, ...summary(d) })
    }
    if (f.css) await app.eval(`document.getElementById('perf-ab')?.remove()`); else if (f.on) await app.mainEval(W0 + f.on)
  }
}

/** 主进程自己在忙什么:V8 采样,只看有名字的函数;(program) / (garbage collector) 单列。 */
async function main(app, cfg) {
  await P.enterSpace(app, arg('space', 'home')); await sleep(6000); app.page.close()
  if (arg('state') === 'minimized') await app.mainEval(`E.BrowserWindow.getAllWindows()[0].minimize()`)
  await sleep(3000); await app.main.send('Profiler.enable'); await app.main.send('Profiler.setSamplingInterval', { interval: 500 })
  await app.main.send('Profiler.start'); const cpu = await P.cpu(app, SEC); const { profile } = await app.main.send('Profiler.stop')
  const by = Object.fromEntries(profile.nodes.map((n) => [n.id, n])), parent = {}, self = {}, total = {}
  for (const n of profile.nodes) for (const c of n.children || []) parent[c] = n.id
  const nm = (n) => `${n.callFrame.functionName || '(匿名)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber + 1}:${n.callFrame.columnNumber + 1}`
  profile.samples.forEach((id, i) => { const ms = profile.timeDeltas[i] / 1000, seen = new Set(); self[nm(by[id])] = (self[nm(by[id])] || 0) + ms; for (let x = id; x; x = parent[x]) { const k = nm(by[x]); if (!seen.has(k)) { seen.add(k); total[k] = (total[k] || 0) + ms } } })
  const top = (o, n) => Object.entries(o).filter(([k]) => !/^\((idle|root)\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${(v / SEC / 10).toFixed(2)}% ${k}`)
  log({ scene, cfg, state: arg('state', 'covered'), cpu, self: top(self, 14), total: top(total, 24) })
}

const WMAIN = `const w=E.BrowserWindow.getAllWindows().sort((a,b)=>a.id-b.id)[0];`
/** 从外面数:主进程里包一层读文件,页面里包一层画布写入。产品代码不留计数。 */
async function countHooks(app) {
  await app.mainEval(`const m=process.getBuiltinModule('module'),fp=process.getBuiltinModule('fs/promises'),rf=fp.readFile;globalThis.__fg=0;
    fp.readFile=function(p,...a){if(/foreground\\.json$/.test(String(p)))globalThis.__fg++;return rf.call(this,p,...a)};m.syncBuiltinESMExports()`)
  await app.eval(`(()=>{const P=CanvasRenderingContext2D.prototype,put=P.putImageData;window.__snow=0;window.__inputs=0;window.__cv=(${SNOW})[0];
    P.putImageData=function(...a){if(this.canvas===window.__cv)window.__snow++;return put.apply(this,a)};addEventListener('pointermove',()=>{window.__inputs++},true)})()`)
}
const SNOW = `[...document.querySelectorAll('.t2-xyra-snowman')].filter(e=>e.offsetParent)`
const inPage = (app, js) => app.mainEval(WMAIN + `return w.webContents.executeJavaScript(${JSON.stringify(js)})`)
const readCounts = async (app) => ({ reads: await app.mainEval('return globalThis.__fg'), frames: await inPage(app, 'window.__snow') })
/** 这一段的读数能不能信:返回不成立的条件。计数器各拨一下看它动不动(把画布原样写回、读一个不存在的文件)。 */
async function distrust(app) {
  const bad = []
  const page = await inPage(app, `(()=>{const now=${SNOW},cv=window.__cv;if(!cv)return null;const g=cv.getContext('2d'),n=window.__snow;g.putImageData(g.getImageData(0,0,cv.width,cv.height),0,0);return {visible:document.visibilityState==='visible',same:now.length===1&&now[0]===cv,counts:window.__snow===n+1}})()`)
  if (!page) return ['页面里的计数器没了']
  if (!page.visible) bad.push('页面不可见'); if (!page.same) bad.push('雪人画布没了或换了'); if (!page.counts) bad.push('帧计数器不动')
  if (!await app.mainEval(`const n=globalThis.__fg;await process.getBuiltinModule('fs/promises').readFile(${JSON.stringify(app.tmp)}+'/none/foreground.json').catch(()=>{});return globalThis.__fg>n`)) bad.push('读文件计数器不动')
  return bad
}
const reportRun = (app, phase, id) => inPage(app, `window.tangu.reportComputerUseChat('${phase}','probe-${id}','run-${id}')`)
async function counts(app, cfg) {
  await P.enterSpace(app, 'tangu'); await sleep(5000); await countHooks(app)
  app.page.close()
  const touch = async () => { if (!await inPage(app, `(()=>{const n=window.__inputs;document.body.dispatchEvent(new PointerEvent('pointermove',{bubbles:true}));return window.__inputs===n+1})()`)) throw new Error('页面没收到指针事件') }
  const focus = (v) => app.mainEval(WMAIN + `w.webContents.send('window:${v ? 'focused' : 'blurred'}')`)
  const set = {
    front: async () => { await focus(true); await touch() }, back: async () => { await touch(); await focus(false) },
    idle: async () => { await focus(true); await touch(); await sleep(61_000) }, run: async () => { await focus(false); await reportRun(app, 'start', 'a') },
  }
  const seen = { frames: 0, reads: 0 }
  for (let r = 0; r < REPS; r++) for (const st of arg('states', 'front,back,idle,run').split(',')) {
    await set[st](); await sleep(1500)
    const before = await distrust(app), a = await readCounts(app), t = Date.now(), cpu = await P.cpu(app, 10), b = await readCounts(app), k = 10_000 / (Date.now() - t), after = await distrust(app)
    const invalid = [...new Set([...before, ...after, ...(cpu.invalid ? ['途中有进程退出或换新'] : [])])], n = { frames: b.frames - a.frames, reads: b.reads - a.reads }
    if (![n.frames, n.reads].every((x) => Number.isFinite(x) && x >= 0)) invalid.push('读数不是数')
    const head = { scene, cfg, state: st, rep: r, load: +require('os').loadavg()[0].toFixed(0) }
    if (invalid.length) log({ ...head, invalid })
    else { seen.frames += n.frames; seen.reads += n.reads; log({ ...head, framesPer10s: +(n.frames * k).toFixed(1), readsPer10s: +(n.reads * k).toFixed(1), cpu }) }
    if (st === 'run') await reportRun(app, 'end', 'a')
  }
  // 整轮里一次都没数到过产品自己的动作,那些 0 就分不清是「没做」还是「没数到」
  const never = Object.keys(seen).filter((x) => !seen[x]); if (never.length) { log({ scene, cfg, invalid: [`整轮没有正向读数:${never.join()}。这一轮的 0 不能用`] }); process.exitCode = 1 }
}
/** 状态文件由这里写(启动时把助手目录指到了临时目录),不碰真助手;目标程序留空,结束后不会去抢焦点。 */
async function mini(app, cfg) {
  await P.enterSpace(app, 'tangu'); await sleep(3000); await countHooks(app)
  const file = `${app.tmp}/cu/foreground.json`; let bad = 0, lease = null
  const beat = setInterval(() => { if (lease) { const now = Date.now(); fs.writeFileSync(`${file}.tmp`, JSON.stringify({ v: 1, active: true, helperPid: process.pid, takeId: lease.charCodeAt(0), updatedAt: now, expiresAt: now + 2000, runId: `run-${lease}`, targetPid: null })); fs.renameSync(`${file}.tmp`, file) } }, 100)
  // 只认自动弹出的那扇(window=mini & transient=1);建好时是藏着的,会话就绪后才显示
  const card = () => app.mainEval(`return E.BrowserWindow.getAllWindows().map(w=>[w,new URL(w.webContents.getURL()||'about:blank').searchParams]).filter(([,q])=>q.get('window')==='mini'&&q.get('transient')==='1').map(([w,q])=>q.get('sessionId')+(w.isVisible()?' 可见':' 藏着')).join()`)
  const reads = async (ms) => { const a = await app.mainEval('return globalThis.__fg'); await sleep(ms); return await app.mainEval('return globalThis.__fg') - a }
  const wait = async (want) => { let v; for (let i = 0; i < 200; i++) { v = await card(); if (v === want) break; await sleep(50) } return v }
  const ok = (name, pass, got) => { if (!pass) bad++; log({ scene, cfg, ok: pass, name, got }) }
  try {
    let n = await reads(2000); ok('没有对话在跑时不读', n === 0, n)
    lease = 'a'; await sleep(300); await reportRun(app, 'start', 'a'); let v = await wait('probe-a 可见'); ok('A 开始操作,迷你窗显示出来', v === 'probe-a 可见', v)
    await reportRun(app, 'start', 'b'); lease = null; fs.rmSync(file, { force: true }); await reportRun(app, 'end', 'a'); v = await wait(''); ok('A 结束,迷你窗销毁', v === '', v)
    n = await reads(1000); ok('B 还在跑,继续读', n > 5, n)
    lease = 'b'; v = await wait('probe-b 可见'); ok('接到 B,迷你窗显示出来', v === 'probe-b 可见', v)
    await reportRun(app, 'end', 'b'); v = await wait(''); ok('B 结束,迷你窗销毁', v === '', v)
    await sleep(300); n = await reads(2000); ok('都结束后不读', n === 0, n)
  } finally { clearInterval(beat) }
  if (bad) process.exitCode = 1
}

async function watch() {
  const pid = +arg('pid'), every = +arg('every', 60), app = { pid }
  for (let i = 0; i < +arg('times', 10); i++) {
    const p = P.procs(app), ids = [p.main, p.gpu, ...p.renderer, ...(p.engine ? [p.engine] : [])], a = P.cpuTimes(ids), t = Date.now(); await sleep(every * 1000)
    const b = P.cpuTimes(ids), dt = (Date.now() - t) / 1000, label = (x) => x === p.main ? 'main' : x === p.gpu ? 'gpu' : x === p.engine ? 'engine' : `renderer ${x}`
    log({ scene, at: new Date().toTimeString().slice(0, 8), cpu: Object.fromEntries(ids.map((x) => [label(x), +((b[x] - a[x]) / dt * 100).toFixed(2)])), footprintMB: Object.fromEntries(ids.map((x) => [label(x), P.footprint(x).mb])) })
  }
}

let live
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { live?.child.kill('SIGKILL'); process.exit(130) })
;(async () => {
  if (scene === 'watch') { await watch(); process.exit(0) }
  const run = { gpu, windows, hunt, idle, heap, trace, ab, main, counts, mini }[scene]; if (!run) { console.error('场景:gpu | windows | hunt | idle | heap | trace | ab | main | counts | mini | watch'); process.exit(2) }
  for (const cfg of arg('cfg', 'default').split(',')) {
    const app = live = await start(cfg)
    try { log({ scene, cfg, info: app.info, ready: app.ready }); await run(app, cfg) } finally { await app.stop() }
  }
  process.exit()
})().catch((e) => { console.error(e); process.exit(1) })
