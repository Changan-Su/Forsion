/* Small, offline figure primitives. Text and data are never interpreted as HTML. */
(() => {
  const svgNS = 'http://www.w3.org/2000/svg'
  const number = (value) => new Intl.NumberFormat(undefined, {
    maximumSignificantDigits: 6, notation: Math.abs(value) >= 1e15 || (value !== 0 && Math.abs(value) < 1e-4) ? 'scientific' : Math.abs(value) >= 1e6 ? 'compact' : 'standard',
  }).format(value)
  const node = (tag, cls, text) => {
    const el = document.createElement(tag)
    if (cls) el.className = cls
    if (text !== undefined) el.textContent = String(text)
    return el
  }
  const mark = (tag, attrs, text) => {
    const el = document.createElementNS(svgNS, tag)
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value))
    if (text !== undefined) el.textContent = String(text)
    return el
  }
  function heading(root, data) {
    if (data.title) root.append(node('h3', 'fs-figure-title', data.title))
  }
  function caption(root, data) {
    if (data.caption) root.append(node('p', 'fs-caption', data.caption))
  }
  class Figure extends HTMLElement {
    connectedCallback() {
      queueMicrotask(() => {
        if (!this.isConnected) return
        if (!this.figureData) {
          this._fsSrc = this.innerHTML // 直播补丁(sketchRuntime morph)拿它和新来的源码比,渲染后 innerHTML 就不是源码了
          try { this.figureData = JSON.parse(this.querySelector('script[type="application/json"]')?.textContent || '{}') }
          catch { this.figureData = {} }
        }
        this.render()
        this.observer?.disconnect()
        if (!window.ResizeObserver) return
        this.observer = new ResizeObserver(() => {
          const width = Math.round(this.clientWidth)
          if (width && width !== this.lastWidth) { this.lastWidth = width; this.render() }
        })
        this.observer.observe(this)
      })
    }
    disconnectedCallback() { this.observer?.disconnect() }
    setData(data) { this.figureData = data; if (this.isConnected) this.render() }
    error() {
      // No guessed labels or fabricated zeroes when the input is invalid.
      const label = this.figureData?.emptyLabel // 只认非空字符串:别的值(对象、没有 toString 的东西)连占位都会转换失败
      const error = node('p', 'fs-caption', typeof label === 'string' && label.trim() ? label : '—')
      error.setAttribute('role', 'alert')
      this.replaceChildren(error)
    }
  }

  class Chart extends Figure {
    render() {
      const data = this.figureData
      if (!['bar', 'line'].includes(this.getAttribute('type') || 'bar') ||
          !data || !Array.isArray(data.data) || !data.data.length || data.data.length > 100 ||
          data.data.some((item) => typeof item?.label !== 'string' || typeof item.value !== 'number' || !Number.isFinite(item.value))) {
        this.error(); return
      }
      this.replaceChildren()
      const root = node('figure', 'fs-chart-figure')
      heading(root, data)
      this.append(root)
      if (this.getAttribute('type') === 'line') this.line(root, data)
      else this.bars(root, data)
      caption(root, data)
    }
    bars(root, data) {
      // A zero baseline also handles negative-only and mixed-sign comparisons honestly.
      const magnitude = Math.max(1, ...data.data.map((item) => Math.abs(item.value)))
      const low = Math.min(0, ...data.data.map((item) => item.value / magnitude))
      const high = Math.max(0, ...data.data.map((item) => item.value / magnitude))
      const span = high - low || 1
      const zero = -low / span * 100
      const list = node('div', 'fs-chart-bars')
      list.setAttribute('role', 'list')
      list.setAttribute('aria-label', String(data.title || data.unit || data.data.map((item) => item.label).join(', ')))
      const narrow = this.clientWidth < 440
      list.classList.toggle('fs-chart-bars--narrow', narrow)
      for (const [index, item] of data.data.entries()) {
        const row = node('div', 'fs-chart-bar-row')
        row.setAttribute('role', 'listitem')
        const label = node('span', 'fs-chart-bar-label', item.label)
        const value = node('span', 'fs-chart-bar-value', number(item.value) + (data.unit ? ' ' + data.unit : ''))
        const track = node('span', 'fs-chart-track')
        track.setAttribute('aria-hidden', 'true')
        const bar = node('span', 'fs-chart-bar')
        bar.style.left = Math.min(zero, (item.value / magnitude - low) / span * 100) + '%'
        bar.style.width = Math.abs(item.value / magnitude) / span * 100 + '%'
        if (Number.isInteger(data.highlight) && data.highlight !== index) bar.classList.add('fs-chart-bar--context')
        track.style.setProperty('--fs-zero', zero + '%')
        track.append(bar)
        row.append(label, track, value)
        list.append(row)
      }
      root.append(list)
    }
    line(root, data) {
      const width = Math.max(1, this.clientWidth)
      const height = 238
      const values = data.data.map((item) => item.value)
      const maxAbs = Math.max(...values.map(Math.abs))
      const magnitude = maxAbs ? Math.pow(10, Math.floor(Math.log10(maxAbs))) || Number.MIN_VALUE : 1
      const min = Math.min(...values.map((v) => v / magnitude)), max = Math.max(...values.map((v) => v / magnitude))
      const pad = (max - min || Math.abs(max) || 1) * .12
      const limit = Number.MAX_VALUE / magnitude
      const paddedLow = min >= 0 ? Math.max(0, min - pad) : min - pad
      const paddedHigh = max <= 0 ? Math.min(0, max + pad) : max + pad
      const roughStep = (paddedHigh - paddedLow) / 4 || .25
      const power = Math.pow(10, Math.floor(Math.log10(roughStep)))
      const step = ([1, 2, 5, 10].find((factor) => factor >= roughStep / power) || 10) * power
      const low = Math.max(-limit, Math.floor(paddedLow / step) * step)
      const high = Math.min(limit, Math.ceil(paddedHigh / step) * step) || step
      const ticks = []
      for (let tick = Math.ceil(low / step) * step; tick <= high + step * 1e-8; tick += step) {
        ticks.push(Number((tick * magnitude).toPrecision(12)))
        if (ticks.length > 8) break
      }
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d')
      if (context) context.font = '12px ' + getComputedStyle(this).fontFamily
      const left = Math.min(width * .35, Math.max(48, ...ticks.map((v) => (context?.measureText(number(v)).width || 36) + 14)))
      const right = Math.max(left + 1, width - 8), top = 28, bottom = height - 32
      const x = (i) => left + (right - left) * (values.length === 1 ? .5 : i / (values.length - 1))
      const y = (value) => bottom - (value / magnitude - low) / (high - low) * (bottom - top)
      const field = node('div', 'fs-chart-field')
      const svg = mark('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': String(data.title || data.data.map((item) => item.label).join(', ')) })
      svg.append(mark('title', {}, data.data.map((v) => `${v.label}: ${number(v.value)} ${data.unit || ''}`).join('; ')))
      if (data.unit) svg.append(mark('text', { x: left, y: 14, class: 'fs-chart-unit' }, data.unit))
      for (const tick of ticks) {
        svg.append(mark('path', { d: `M${left} ${y(tick)}H${right}`, class: 'fs-chart-grid' }))
        svg.append(mark('text', { x: left - 10, y: y(tick) + 4, 'text-anchor': 'end', class: 'fs-chart-tick' }, number(tick)))
      }
      const count = Math.min(values.length, width < 440 ? 3 : 5)
      let previousRight = -Infinity
      for (let i = 0; i < count; i++) {
        const index = count === 1 ? 0 : Math.round(i * (values.length - 1) / (count - 1))
        const label = data.data[index].label
        const size = context?.measureText(label).width || label.length * 8
        const px = x(index)
        const labelLeft = i === 0 ? px : i === count - 1 ? px - size : px - size / 2
        if (labelLeft < previousRight + 8 || size > right - left) continue
        previousRight = labelLeft + size
        svg.append(mark('text', { x: px, y: height - 9, 'text-anchor': i === 0 ? 'start' : i === count - 1 ? 'end' : 'middle', class: 'fs-chart-tick' }, label))
      }
      const path = values.map((value, i) => `${i ? 'L' : 'M'}${x(i)} ${y(value)}`).join(' ')
      svg.append(mark('path', { d: path, class: 'fs-chart-line' }))
      for (const [i, value] of values.entries()) svg.append(mark('circle', { cx: x(i), cy: y(value), r: 2.5, class: 'fs-chart-point' }))
      const guide = mark('path', { class: 'fs-chart-guide', visibility: 'hidden' })
      const dot = mark('circle', { r: 4, class: 'fs-chart-point', visibility: 'hidden' })
      svg.append(guide, dot)
      const detail = node('output', 'fs-chart-detail')
      const hit = node('button', 'fs-chart-hit')
      hit.type = 'button'
      hit.setAttribute('aria-label', String(data.inspectLabel || data.title || data.data.map((item) => item.label).join(', ')))
      hit.style.left = left + 'px'; hit.style.top = top + 'px'
      hit.style.width = (right - left) + 'px'; hit.style.height = (bottom - top) + 'px'
      let current = 0
      const show = (position) => {
        current = Math.max(0, Math.min(values.length - 1, position))
        const a = Math.floor(current), b = Math.ceil(current), t = current - a
        const value = (values[a] / magnitude * (1 - t) + values[b] / magnitude * t) * magnitude
        const px = x(current)
        guide.setAttribute('d', `M${px} ${top}V${bottom}`)
        dot.setAttribute('cx', px); dot.setAttribute('cy', y(value))
        guide.setAttribute('visibility', 'visible'); dot.setAttribute('visibility', 'visible')
        const label = a === b ? data.data[a].label : `${data.data[a].label} – ${data.data[b].label}`
        detail.textContent = `${label} · ${number(value)} ${data.unit || ''}`
      }
      hit.addEventListener('pointermove', (event) => {
        detail.removeAttribute('aria-live')
        const bounds = hit.getBoundingClientRect()
        show((event.clientX - bounds.left) / bounds.width * (values.length - 1))
      })
      hit.addEventListener('focus', () => show(Math.round(current)))
      hit.addEventListener('click', (event) => {
        if (!event.detail) { show(Math.round(current)); return }
        const bounds = hit.getBoundingClientRect()
        show((event.clientX - bounds.left) / bounds.width * (values.length - 1))
      })
      hit.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        detail.setAttribute('aria-live', 'polite')
        show(event.key === 'Home' ? 0 : event.key === 'End' ? values.length - 1 : Math.round(current) + (event.key === 'ArrowRight' ? 1 : -1))
      })
      field.append(svg, hit)
      root.append(field, detail)
    }
  }

  class Flow extends Figure {
    render() {
      const data = this.figureData
      if (!data || !Array.isArray(data.steps) || !data.steps.length || data.steps.length > 12 ||
          data.steps.some((step) => !step || typeof step.label !== 'string' ||
            (step.branches !== undefined && (!Array.isArray(step.branches) || step.branches.length > 8 ||
              step.branches.some((branch) => !branch || typeof branch.label !== 'string'))))) { this.error(); return }
      this.replaceChildren()
      const root = node('figure', 'fs-flow-figure')
      heading(root, data)
      const list = node('ol', 'fs-flow-steps')
      list.classList.toggle('fs-flow-steps--vertical', this.clientWidth < data.steps.length * 145)
      list.style.setProperty('--fs-step-count', data.steps.length)
      for (const [index, step] of data.steps.entries()) {
        const item = node('li', 'fs-flow-step')
        const status = ['done', 'active'].includes(step.status) ? step.status : 'pending'
        item.dataset.status = status
        if (status === 'active') item.setAttribute('aria-current', 'step')
        const marker = node('span', 'fs-flow-marker', String(index + 1).padStart(2, '0'))
        marker.setAttribute('aria-hidden', 'true')
        const content = node('div', 'fs-flow-content')
        content.append(node('span', 'fs-flow-label', step.label))
        if (step.detail) content.append(node('span', 'fs-flow-description', step.detail))
        if (Array.isArray(step.branches) && step.branches.length) {
          const branches = node('ul', 'fs-flow-branches')
          for (const branch of step.branches) {
            const branchNode = node('li', 'fs-flow-branch')
            branchNode.append(node('span', 'fs-flow-label', branch.label || ''))
            if (branch.detail) branchNode.append(node('span', 'fs-flow-description', branch.detail))
            branches.append(branchNode)
          }
          content.append(branches)
        }
        item.append(marker, content); list.append(item)
      }
      root.append(list); caption(root, data); this.append(root)
    }
  }

  // 10-09(对标 ChatGPT Intelligent UI「只能拼固定组件库」):统一的拼装部件,模型只给 JSON,外观由宿主定。
  const askOf = (text) => { try { window.forsionIntelligentUi.ask(String(text)) } catch (e) { console.warn(e) } }
  const button = (label, onClick) => { const b = node('button', 'fs-button', label); b.type = 'button'; b.addEventListener('click', onClick); return b }

  /** <fs-compare>:并排选项 {title?, caption?, options:[{label, summary?, points?:string[], ask?:{label?, text}}]}(2–6 项)。 */
  class Compare extends Figure {
    render() {
      const d = this.figureData
      const ok = d && Array.isArray(d.options) && d.options.length >= 2 && d.options.length <= 6 &&
        d.options.every((o) => o && typeof o.label === 'string' &&
          (o.points === undefined || (Array.isArray(o.points) && o.points.length <= 8 && o.points.every((p) => typeof p === 'string'))) &&
          (o.ask === undefined || (o.ask && typeof o.ask.text === 'string')))
      if (!ok) { this.error(); return }
      this.replaceChildren()
      const root = node('div', 'fs-compare')
      heading(root, d)
      const grid = node('div', 'fs-grid')
      for (const o of d.options) {
        const card = node('section', 'fs-option')
        card.append(node('h4', '', o.label))
        if (typeof o.summary === 'string' && o.summary) card.append(node('p', 'fs-muted', o.summary))
        if (Array.isArray(o.points) && o.points.length) { const ul = node('ul', 'fs-points'); for (const p of o.points) ul.append(node('li', '', p)); card.append(ul) }
        if (o.ask) { const act = node('div', 'fs-actions'); act.append(button(o.ask.label || o.label, () => askOf(o.ask.text))); card.append(act) }
        grid.append(card)
      }
      root.append(grid); caption(root, d); this.append(root)
    }
  }

  /** <fs-choice>:追问选择题 {question, options:[{label, ask?}], multiple?, ask?("{choices}" 占位), submitLabel?, caption?}。
   *  单选点了就把 ask(缺省 label)当用户消息发出;多选勾完按提交,把 ask 模板里的 {choices} 换成所选。 */
  class Choice extends Figure {
    render() {
      const d = this.figureData
      const ok = d && typeof d.question === 'string' && Array.isArray(d.options) && d.options.length >= 2 && d.options.length <= 8 &&
        d.options.every((o) => o && typeof o.label === 'string' && (o.ask === undefined || typeof o.ask === 'string'))
      if (!ok) { this.error(); return }
      this.picked ||= new Set() // 宽度变化重绘时保住已勾的
      for (const i of [...this.picked]) if (i >= d.options.length) this.picked.delete(i) // setData 换了更短的选项表:越界的勾作废(Codex 10-09)
      this.replaceChildren()
      const root = node('div', 'fs-choice')
      root.setAttribute('role', 'group')
      root.append(node('p', 'fs-choice-question', d.question))
      const opts = node('div', 'fs-choice-options')
      if (d.multiple) {
        for (const [i, o] of d.options.entries()) {
          const l = node('label', 'fs-check'); const c = node('input'); c.type = 'checkbox'; c.checked = this.picked.has(i)
          c.addEventListener('change', () => { if (c.checked) this.picked.add(i); else this.picked.delete(i) })
          l.append(c, node('span', '', o.label)); opts.append(l)
        }
        const act = node('div', 'fs-actions')
        act.append(button(d.submitLabel || 'OK', () => {
          const chosen = [...this.picked].sort((x, y) => x - y).map((i) => d.options[i]?.label).filter(Boolean)
          if (chosen.length) askOf(String(d.ask || '{choices}').replace('{choices}', chosen.join(', ')))
        }))
        root.append(opts, act)
      } else {
        for (const o of d.options) opts.append(button(o.label, () => askOf(typeof o.ask === 'string' ? o.ask : o.label)))
        root.append(opts)
      }
      caption(root, d); this.append(root)
    }
  }

  /** <fs-checklist>:勾选清单 {title?, caption?, items:[{label, detail?}]}(1–40 项);勾选状态经 forsionIntelligentUi.setState 存在本机
   *  (键 checklists[<元素 id 或 'checklist'>]),重开这张卡还在。 */
  class Checklist extends Figure {
    render() {
      const d = this.figureData
      const ok = d && Array.isArray(d.items) && d.items.length >= 1 && d.items.length <= 40 &&
        d.items.every((it) => it && typeof it.label === 'string' && (it.detail === undefined || typeof it.detail === 'string'))
      if (!ok) { this.error(); return }
      const key = this.id || 'checklist'
      const st = window.forsionIntelligentUi?.state
      const saved = st && typeof st === 'object' && st.checklists ? st.checklists[key] : undefined
      const done = new Set(Array.isArray(saved) ? saved.filter((i) => Number.isInteger(i)) : [])
      this.replaceChildren()
      const root = node('div', 'fs-checklist')
      heading(root, d)
      const ul = node('ul', 'fs-checklist-items')
      for (const [i, it] of d.items.entries()) {
        const li = node('li'); const l = node('label', 'fs-check'); const c = node('input'); c.type = 'checkbox'; c.checked = done.has(i)
        c.addEventListener('change', () => {
          if (c.checked) done.add(i); else done.delete(i)
          const cur = window.forsionIntelligentUi.state
          const base = cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : {}
          try { window.forsionIntelligentUi.setState({ ...base, checklists: { ...(base.checklists || {}), [key]: [...done].sort((x, y) => x - y) } }) } catch (e) { console.warn(e) }
        })
        const text = node('span', '', it.label)
        if (it.detail) text.append(node('small', 'fs-muted', ' ' + it.detail))
        l.append(c, text); li.append(l); ul.append(li)
      }
      root.append(ul); caption(root, d); this.append(root)
    }
  }

  /** <fs-layers>:分层结构图 {title?, caption?, columns:[{label, badge?, layers:[Layer], notes?:string[]}]}(1–6 栏)。
   *  Layer = {row:[{label, tone?}]}(并排 2–5 个)或 {label, detail?, tone?, items?:(string|{label, tone?})[]}(≤ 6)。
   *  层次只靠底色台阶(栏 → 框 → strong),不描边;tone 只认 strong / warn,其它值不落 data-tone。纯静态,宽度变了重排栏数。 */
  const LY_MIN_COL = 260, LY_GAP = 12, LY_ROW_GAP = 6, LY_MAX_CHARS = 4096
  const LY_TONES = ['strong', 'warn']
  const lyTone = (el, tone) => { if (LY_TONES.includes(tone)) el.dataset.tone = tone; return el }
  const isStr = (v) => typeof v === 'string'
  const isLabel = (v) => typeof v === 'string' && v.trim() !== ''
  const optStr = (v) => v === undefined || typeof v === 'string'
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
  // 逐索引走:setData 可以传稀疏数组,every / for…of 会跳过或读到空槽
  const lyList = (list, min, max, ok) => {
    if (!Array.isArray(list) || list.length < min || list.length > max) return false
    for (let i = 0; i < list.length; i++) if (!ok(list[i])) return false
    return true
  }
  // 一层只能是两种之一:row(并排 2–5 个 {label, tone?},不带 label / detail / items)或带 label 的框
  const lyLayerOk = (L) => {
    if (!isObj(L)) return false
    if (L.row !== undefined) return L.label === undefined && L.detail === undefined && L.items === undefined &&
      lyList(L.row, 2, 5, (b) => isObj(b) && isLabel(b.label))
    return isLabel(L.label) && optStr(L.detail) && (L.items === undefined || lyList(L.items, 0, 6, (x) => isLabel(x) || (isObj(x) && isLabel(x.label))))
  }
  const lyColumnOk = (c) => isObj(c) && isLabel(c.label) && optStr(c.badge) && lyList(c.layers, 1, 6, lyLayerOk) &&
    (c.notes === undefined || lyList(c.notes, 0, 4, isStr))
  // 连线落点:下一层是 row 就落到它每个框的中心(扇入;row→row 个数不同时按下一层),否则落在上一层每个框的中心。
  // 并排框之间有 6px 缝,按框的真实中心算,别用 (j+.5)/k 落进缝里。
  function lyLink(prev, next) {
    const k = next.row ? next.row.length : prev.row ? prev.row.length : 1
    const link = node('div', 'fs-ly-link')
    link.setAttribute('aria-hidden', 'true')
    for (let j = 0; j < k; j++) {
      const line = node('i')
      line.style.left = `calc(${((j + 0.5) / k) * 100}% + ${(LY_ROW_GAP * (2 * j - k + 1)) / (2 * k)}px)`
      link.append(line)
    }
    return link
  }
  function lyStack(layers) {
    const stack = node('div', 'fs-ly-stack')
    for (let i = 0; i < layers.length; i++) {
      const L = layers[i]
      if (i > 0) stack.append(lyLink(layers[i - 1], L))
      if (L.row) {
        const row = node('div', 'fs-ly-row'); row.style.setProperty('--fs-ly-k', L.row.length)
        for (let j = 0; j < L.row.length; j++) {
          const box = lyTone(node('div', 'fs-ly-box'), L.row[j].tone)
          box.append(node('span', 'fs-ly-label', L.row[j].label)); row.append(box)
        }
        stack.append(row)
      } else {
        const box = lyTone(node('div', 'fs-ly-box'), L.tone)
        box.append(node('span', 'fs-ly-label', L.label))
        if (L.items && L.items.length) {
          const items = node('div', 'fs-ly-items')
          for (let j = 0; j < L.items.length; j++) {
            const x = L.items[j]
            items.append(lyTone(node('span', 'fs-ly-item', isStr(x) ? x : x.label), isStr(x) ? undefined : x.tone))
          }
          box.append(items)
        }
        if (L.detail) box.append(node('span', 'fs-ly-detail', L.detail))
        stack.append(box)
      }
    }
    return stack
  }
  class Layers extends Figure {
    /** 校验与排版是纯函数,单测和 live 台架在 vm 里取出来用。上限按 JSON.stringify(data).length(字符数)计。 */
    static valid(d) {
      if (!isObj(d)) return false
      let size; try { size = JSON.stringify(d).length } catch { return false }
      return size <= LY_MAX_CHARS && optStr(d.title) && optStr(d.caption) && lyList(d.columns, 1, 6, lyColumnOk)
    }
    /** 栏最小 260、间距 12;放不下就按行均分(4 栏 2×2,5 栏 2+2+1),内容宽 < 532 单栏。 */
    static colsFor(width, count) {
      const max = Math.max(1, Math.floor((width + LY_GAP) / (LY_MIN_COL + LY_GAP)))
      const rows = Math.ceil(count / Math.min(max, count))
      return Math.ceil(count / rows)
    }
    render() {
      const d = this.figureData
      if (!Layers.valid(d)) { this.error(); return }
      // 隐藏时宽 0:先按 660 排,并让缓存失效,露出后 ResizeObserver 见到新宽度会重排(否则宽度等于旧缓存就跳过)
      const width = this.clientWidth
      if (!width) this.lastWidth = 0
      const root = node('figure', 'fs-ly') // 离线建好整张图再一次换上,中途出错不会留下半张
      heading(root, d)
      const grid = node('div', 'fs-ly-cols')
      grid.style.setProperty('--fs-ly-n', Layers.colsFor(width || 660, d.columns.length))
      for (let i = 0; i < d.columns.length; i++) {
        const c = d.columns[i]
        const col = node('section', 'fs-ly-col'), head = node('div', 'fs-ly-head')
        head.append(node('span', '', c.label))
        if (c.badge) head.append(node('span', 'fs-ly-badge', c.badge))
        col.append(head, lyStack(c.layers))
        if (c.notes && c.notes.length) {
          const ul = node('ul', 'fs-ly-notes')
          for (let j = 0; j < c.notes.length; j++) ul.append(node('li', '', c.notes[j]))
          col.append(ul)
        }
        grid.append(col)
      }
      root.append(grid); caption(root, d)
      this.replaceChildren(root)
    }
  }

  function register() {
    if (!customElements.get('fs-chart')) customElements.define('fs-chart', Chart)
    if (!customElements.get('fs-flow')) customElements.define('fs-flow', Flow)
    if (!customElements.get('fs-compare')) customElements.define('fs-compare', Compare)
    if (!customElements.get('fs-choice')) customElements.define('fs-choice', Choice)
    if (!customElements.get('fs-checklist')) customElements.define('fs-checklist', Checklist)
    if (!customElements.get('fs-layers')) customElements.define('fs-layers', Layers)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', register)
  else register()
})()
