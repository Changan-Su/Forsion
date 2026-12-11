/* Runs only inside the opaque-origin sandbox. No host capabilities or network. */
(() => {
  let state = __SKETCH_INITIAL_STATE__
  // 授权令牌(Codex 10-09 二轮 P1):宿主只认带这个 nonce 的 ask / copy。它只活在这个闭包里 —— 运行时跑完就把自己的 script 节点删掉
  // (模型脚本读 outerHTML 也拿不到),模型 HTML 绕过运行时直接 postMessage 就没有它。真正的手势判定因此可以放在卡内:
  // navigator.userActivation 是每个 window 各自的,父文档里敲键不会传进子帧,子帧里的真点击才会让它为真。getter 在模型脚本
  // 跑之前就抓好,模型脚本改不了。
  const NONCE = '__SKETCH_NONCE__'
  const uaGet = typeof Navigator !== 'undefined' ? Object.getOwnPropertyDescriptor(Navigator.prototype, 'userActivation')?.get : undefined
  const activeGet = typeof UserActivation !== 'undefined' ? Object.getOwnPropertyDescriptor(UserActivation.prototype, 'isActive')?.get : undefined
  const gestureActive = () => { try { const ua = uaGet && uaGet.call(navigator); return !!(ua && activeGet && activeGet.call(ua)) } catch { return false } }
  // 父窗口在模型脚本跑之前就抓住:window.parent 可以被卡内脚本换掉([Replaceable]),换成假对象就能截走 send 里的 nonce,
  // 再自己发带 nonce 的 ask / copy(评审 12-11 P1)。跨源的 WindowProxy 改不了 postMessage,所以抓住真身就够了。
  const PARENT = window.parent
  const send = (msg) => PARENT.postMessage({ ...msg, nonce: NONCE }, '*')
  // 这张卡的修订号(宿主每次「重新加载」换新的一份文档,号 +1;回执带着它,宿主只认当前这份的)
  const REV = Number('__SKETCH_REV__') || 0

  // 渲染回执(#1089):卡里的脚本初始化成没成,宿主据此在卡下给出错误提示、并回报引擎。这段在模型 HTML 之前装好,
  // 所以初次解析里的语法错误、抛错、module 加载失败都抓得到。只记前 3 条(消息限 300 字),总数照数;回报之后的错误不算回执。
  const errs = []
  let errCount = 0
  let collecting = true
  const note = (stage, message) => {
    if (!collecting) return
    errCount++
    if (errs.length < 3) errs.push({ stage, message: String(message || '').slice(0, 300) })
  }
  const classify = (msg) =>
    /SyntaxError|Unexpected (token|end|identifier|string|number|strict)|Invalid or unexpected|Unterminated|missing \) after|Invalid regular expression|Illegal (return|break|continue)|is not a valid/i.test(msg) ? 'syntax'
      : /module specifier|Failed to fetch dynamically imported|does not provide an export|Cannot use import statement|import\.meta|error loading dynamically/i.test(msg) ? 'module'
        : 'runtime'
  // 捕获阶段:script 元素的 load error 不冒泡,只有在 window 捕获阶段收得到;ErrorEvent 是脚本跑出来的异常(含解析错误)。
  window.addEventListener('error', (event) => {
    if (typeof ErrorEvent !== 'undefined' && event instanceof ErrorEvent) {
      const msg = event.message || (event.error && String(event.error)) || 'Script error'
      // 响应式图表在 ResizeObserver 回调里改尺寸时浏览器报的循环提示:不是脚本失败,卡照样画好了(误报会白花一次修复、给好卡挂提示)
      if (/^ResizeObserver loop/.test(msg)) return
      note(event.error && event.error.name === 'SyntaxError' ? 'syntax' : classify(msg), msg)
      return
    }
    const t = event.target
    if (t && t.tagName === 'SCRIPT') note('module', `Failed to load ${t.type === 'module' ? 'module ' : ''}script${t.src ? ` ${t.src}` : ''}`)
  }, true)
  window.addEventListener('unhandledrejection', (event) => {
    const r = event.reason
    note('rejection', r instanceof Error ? `${r.name}: ${r.message}` : `Unhandled rejection: ${String(r)}`)
  })
  document.addEventListener('securitypolicyviolation', (event) => {
    const d = String(event.effectiveDirective || event.violatedDirective || '')
    if (/^script-src/.test(d)) note('csp', `Blocked ${event.blockedURI || 'an inline script'} (${d})`)
  })
  // 「什么都没画出来」:没有一个非空白字符,也没有一个有尺寸的图形 / 媒体 / 表单件 / fs-* 部件 / 有底色或边框的块。合法的空态(「还没有条目」)有字,不算。
  const VISIBLE_SEL = 'svg,canvas,img,video,picture,input,select,textarea,button,iframe,object,embed'
  function hasVisible() {
    const b = document.body
    if (!b) return false
    // 帧没有布局(卡挂在 display:none 的界面里):量不出尺寸,判不了空白 —— 当作看得见,不报 blank
    if (!window.innerWidth || !window.innerHeight) return true
    if (String(b.innerText || '').trim()) return true
    let n = 0
    for (const el of b.querySelectorAll('*')) {
      if (++n > 4000) return true // 巨卡:扫不完就当看得见,宁可漏报不误报(误报会花一次付费修复、给好卡挂报错)
      const part = el.matches(VISIBLE_SEL) || el.tagName.startsWith('FS-')
      const r = el.getBoundingClientRect()
      if (!(r.width > 0 && r.height > 0)) continue
      if (part) return true
      // 纯色块拼的图(div 热力图、色条):有尺寸且背景 / 边框看得见,也算画出来了
      const cs = getComputedStyle(el)
      if (cs.visibility === 'hidden' || cs.opacity === '0') continue
      if (cs.backgroundImage !== 'none' || !/^(?:transparent|rgba\([^)]*,\s*0\))$/.test(cs.backgroundColor)) return true
      if (['Top', 'Right', 'Bottom', 'Left'].some((s) => parseFloat(cs[`border${s}Width`]) > 0 && cs[`border${s}Style`] !== 'none' && cs[`border${s}Style`] !== 'hidden')) return true
    }
    return false
  }
  let visibleSent = false
  const noteVisible = () => {
    if (visibleSent || !hasVisible()) return
    visibleSent = true
    send({ type: 'sketch-visible', rev: REV })
  }
  // 就绪 = 终稿脚本跑完、module 落定(load / error)、补发的 DOMContentLoaded / load 已派发,再静候 ~250ms 没有新错误。
  // 只回报一次;兜底:某个外链脚本既不 load 也不 error 时,4s 后照当时的样子回报(引擎那头一张卡最多给 6s)。
  let reported = false
  let settleTimer = 0
  // 「空白」不凭一次采样下结论:初始化后晚一点才画的卡(setTimeout / rAF 动画 / 图表库异步出图)在 250ms 那一刻还是空的,
  // 一判就是好卡挂报错 + 白花一次修复(Codex 评审 12-11)。第一次看着空白时再观察 BLANK_GRACE_MS,其间画出来了报 ready、
  // 冒出错误报 error,到点仍空才报 blank。引擎收尾最多等 3s,这段宽限要比它短,否则真空白的卡永远赶不上修复。
  // 宽限的截止是**绝对**的:从初始化开始(终稿接上 / 文档 load)起 2s,不从第一次看着空白算 —— 否则 module 慢一点就拖过引擎那 3s。
  // 4s 兜底(外链脚本不 load 也不 error)不再宽限,当场定案。宽限期里帧没了布局(会话面板被藏起来):判不了,接着等,别当成看得见。
  const BLANK_GRACE_MS = 2000
  let initAt = 0
  let blankSeen = false
  function report(final) {
    if (reported) return
    const now = Date.now()
    if (!initAt) initAt = now
    if (!errs.length && final !== true && now < initAt + BLANK_GRACE_MS) {
      const noLayout = !window.innerWidth || !window.innerHeight
      if ((blankSeen && noLayout) || !hasVisible()) { blankSeen = true; clearTimeout(settleTimer); settleTimer = setTimeout(report, 250); return }
    }
    const blank = !errs.length && !hasVisible()
    reported = true
    collecting = false
    clearTimeout(settleTimer)
    // 宽限期里才画出来的、高度没变的:measure 没机会报 first-visible,终态之前补上(帧没有布局的不算看得见,hasVisible 对它是「不判」)
    if (window.innerWidth && window.innerHeight) noteVisible()
    const first = errs.find((e) => e.stage === 'csp') || errs[0]
    send({
      type: 'sketch-receipt', rev: REV,
      phase: errs.length || blank ? 'error' : 'ready',
      ...(first ? { stage: first.stage, message: first.message, count: errCount } : blank ? { stage: 'blank', blank: true } : {}),
    })
  }
  const settle = () => { if (!reported) { clearTimeout(settleTimer); settleTimer = setTimeout(report, 250) } }
  let loadedAt = 0
  let probeWanted = false
  const api = Object.freeze({
    get state() { return state },
    setState(value) {
      const json = JSON.stringify(value)
      if (!json || new TextEncoder().encode(json).length > 16384) throw new Error('Sketch state exceeds 16 KiB')
      state = JSON.parse(json)
      PARENT.postMessage({ type: 'sketch-state', state }, '*')
    },
    // 卡内按钮回头改答案:把这句话当用户的下一条消息发出去(宿主侧再核 nonce + 焦点、限频、限长,只在对话里接)。
    // 手势检查在这里是**真闸**(见上):模型写的卡不能一加载 / 定时就替用户发话。
    ask(text) {
      if (!gestureActive()) throw new Error('forsionIntelligentUi.ask() must be called from a user gesture')
      const t = String(text ?? '').trim().slice(0, 400)
      if (!t) throw new Error('forsionIntelligentUi.ask() needs a non-empty text')
      send({ type: 'sketch-ask', text: t })
    },
    // 复制到剪贴板(沙箱帧自己没有剪贴板权限,由宿主代写;同样要用户手势)。
    copy(text) {
      if (!gestureActive()) throw new Error('forsionIntelligentUi.copy() must be called from a user gesture')
      const t = String(text ?? '')
      if (!t) return
      send({ type: 'sketch-copy', text: t.slice(0, 20000) })
    },
  })
  // 10-20 改名:新卡用 forsionIntelligentUi;forsionSketch 是同一个对象,给改名前的卡(历史、笔记里的块)。
  window.forsionIntelligentUi = api
  window.forsionSketch = api
  document.currentScript?.remove()

  // An href must never turn a sandbox frame into an external navigation surface.
  document.addEventListener('click', (event) => {
    if (event.target.closest?.('a[href]')) event.preventDefault()
  }, true)
  // 卡片脚本照样收得到 submit。真闸是 CSP 的 form-action 'none'(form.submit() 不走这里);这行只省掉被拦时的报错。
  document.addEventListener('submit', (event) => event.preventDefault(), true)
  // form.submit() 不派发 submit、发出去也会被拦,但同时撞上壳的 frame-src 时浏览器把帧换成错误页,卡片和里面的状态就没了;这里让它照旧什么都不做。
  HTMLFormElement.prototype.submit = () => {}

  // 直播补丁(10-09,对标 ChatGPT Intelligent UI 的流式组件):宿主把最新 html 发进来,这里**原地**打补丁 —— 不换 srcdoc、不重载。
  // 同位置同标签的元素保留(只同步属性、递归子节点),文字节点原地续写,新节点标 data-fs-new 淡入;自定义元素(fs-*)内容一变整个换掉
  // (它们从 JSON 子节点取数据,只在接入时解析)。终稿(sketch-final)再把惰性的 script 节点换成会执行的,并补发 DOMContentLoaded / load,
  // 让「等 DOM 就绪再初始化」的两种写法都能跑。
  function syncAttrs(live, next) {
    for (const a of [...live.attributes]) if (a.name !== 'data-fs-new' && !next.hasAttribute(a.name)) live.removeAttribute(a.name)
    for (const a of [...next.attributes]) if (live.getAttribute(a.name) !== a.value) live.setAttribute(a.name, a.value)
  }
  const markNew = (n) => {
    if (n.nodeType !== 1) return
    n.setAttribute('data-fs-new', '')
    n.addEventListener('animationend', () => n.removeAttribute('data-fs-new'), { once: true })
  }
  function morph(live, next) {
    if (live.nodeType === 1 && next.nodeType === 1) syncAttrs(live, next)
    const a = [...live.childNodes], b = [...next.childNodes]
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const x = a[i], y = b[i]
      if (!y) { x.remove(); continue }
      if (!x) { const n = document.importNode(y, true); markNew(n); live.appendChild(n); continue }
      if (x.nodeType === 3 && y.nodeType === 3) { if (x.nodeValue !== y.nodeValue) x.nodeValue = y.nodeValue; continue }
      const sameTag = x.nodeType === 1 && y.nodeType === 1 && x.tagName === y.tagName
      // 自定义元素渲染后 innerHTML 已是画好的 DOM,比的是它接入时记下的原始源码(_fsSrc),不然每一拍都会被换掉重画。
      if (sameTag && x.tagName.includes('-')) {
        if ((x._fsSrc ?? x.innerHTML) !== y.innerHTML) { const n = document.importNode(y, true); markNew(n); x.replaceWith(n) }
        else syncAttrs(x, y)
        continue
      }
      if (sameTag) { morph(x, y); continue }
      const n = document.importNode(y, true); markNew(n); x.replaceWith(n)
    }
  }
  // 会执行的 script type(HTML 标准的 JavaScript MIME 类型表 + module);其余(application/json、importmap …)是数据,原样留着
  const JS_TYPES = /^(?:module|(?:text|application)\/(?:x-)?(?:ecma|java)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/
  function applyHtml(html, final) {
    const t = document.createElement('template')
    t.innerHTML = html
    morph(document.body, t.content)
    if (final) {
      // 草稿阶段(没有行为脚本)抓到的不算:回执只看终稿这一次初始化
      errs.length = 0
      errCount = 0
      const pending = [] // module 脚本是异步执行的,等它们跑完再发就绪事件(Codex 10-09 P2)
      const external = [] // 外链的普通脚本:不挡就绪事件(老行为不变),只挡回执
      for (const s of [...document.body.querySelectorAll('script')]) {
        const type = (s.getAttribute('type') || '').trim().toLowerCase()
        if (type && !JS_TYPES.test(type)) continue
        const n = document.createElement('script')
        for (const attr of [...s.attributes]) n.setAttribute(attr.name, attr.value)
        n.textContent = s.textContent
        const settled = new Promise((r) => { n.addEventListener('load', r, { once: true }); n.addEventListener('error', r, { once: true }) })
        if (type === 'module') pending.push(settled)
        else if (n.hasAttribute('src')) external.push(settled)
        s.replaceWith(n)
      }
      const ready = () => {
        document.dispatchEvent(new Event('DOMContentLoaded')); window.dispatchEvent(new Event('load')); measure()
        Promise.all(external).then(settle)
      }
      initAt = Date.now()
      settleTimer = setTimeout(() => report(true), 4000)
      if (pending.length) Promise.all(pending).then(ready)
      else ready()
    }
    measure()
  }

  window.addEventListener('message', (event) => {
    if (event.source !== PARENT) return
    const data = event.data
    if (!data) return
    if (data.type === 'sketch-draft' || data.type === 'sketch-final') { applyHtml(String(data.html ?? ''), data.type === 'sketch-final'); return }
    // 挂载时就是终稿的卡(历史 / 没走流式 / 重新加载):脚本在解析时就原生跑过了,宿主在 load 之后来问一次,初始化落定(load + 250ms)就回
    if (data.type === 'sketch-probe') {
      if (!probeWanted) { probeWanted = true; if (loadedAt) settle() }
      return
    }
    if (data.type !== 'sketch-theme' || !data.vars) return
    for (const [key, value] of Object.entries(data.vars)) {
      if (key.startsWith('--fs-')) document.documentElement.style.setProperty(key, String(value))
      else if (key === 'color-scheme') document.documentElement.style.colorScheme = String(value)
    }
    window.dispatchEvent(new Event('forsion:themechange'))
  })

  let lastHeight = 0
  function measure() {
    const height = Math.ceil(document.body?.getBoundingClientRect().height || 0)
    if (height && height !== lastHeight) {
      lastHeight = height
      PARENT.postMessage({ type: 'sketch-height', height }, '*')
    }
    if (height) noteVisible()
  }

  function selectTab(tab) {
    const list = tab.closest('.fs-tabs[role="tablist"]')
    if (!list || tab.disabled || tab.getAttribute('aria-disabled') === 'true') return
    for (const peer of list.querySelectorAll('[role="tab"]')) {
      const selected = peer === tab
      peer.setAttribute('aria-selected', String(selected))
      const panel = document.getElementById(peer.getAttribute('aria-controls'))
      if (panel?.getAttribute('role') === 'tabpanel') panel.hidden = !selected
    }
  }
  document.addEventListener('click', (event) => {
    const tab = event.target.closest?.('.fs-tabs [role="tab"]')
    if (tab) selectTab(tab)
  })
  document.addEventListener('keydown', (event) => {
    const tab = event.target.closest?.('.fs-tabs [role="tab"]')
    if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const tabs = [...tab.closest('.fs-tabs').querySelectorAll('[role="tab"]')]
      .filter((node) => !node.disabled && node.getAttribute('aria-disabled') !== 'true')
    const index = tabs.indexOf(tab)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
    event.preventDefault()
    tabs[next]?.focus()
    if (tabs[next]) selectTab(tabs[next])
  })

  // Wheel over the card, forwarded to the host (12-11). A wheel event inside this frame never reaches the chat outside:
  // scroll chaining still moves the chat, but the chat cannot tell a reader scrolled, keeps following the bottom and is
  // pulled back down as soon as content grows. Only the direction goes out, at most once a frame; the host re-dispatches
  // it as a bubbling wheel on the iframe element. Pinch zoom (ctrl + wheel) is not reading.
  let wheelDir = 0, wheelFrame = 0
  window.addEventListener('wheel', (event) => {
    if (!event.isTrusted || !event.deltaY || event.ctrlKey) return // card script cannot fake a reader's gesture
    const dir = event.deltaY < 0 ? -1 : 1
    if (wheelFrame && dir === wheelDir) return
    wheelDir = dir
    cancelAnimationFrame(wheelFrame)
    wheelFrame = requestAnimationFrame(() => { wheelFrame = 0 })
    send({ type: 'sketch-wheel', dir })
  }, { passive: true, capture: true })

  function ready() {
    window.__fsLoadedAt = Date.now() // 台架用:整张卡只加载一次(草稿 → 终稿不重载)
    if (window.ResizeObserver) new ResizeObserver(measure).observe(document.body)
    measure()
  }
  // once:终稿(sketch-final)会补发一次合成的 DOMContentLoaded 给模型脚本,运行时自己的就绪只跑一次
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true })
  else ready()
  window.addEventListener('load', () => {
    measure()
    // 只认文档自己那一次 load(终稿补发的合成 load 也会走到这里,那时 loadedAt 早有了)
    if (!loadedAt) { loadedAt = Date.now(); if (!initAt) initAt = loadedAt; if (probeWanted) settle() }
  })
})()
