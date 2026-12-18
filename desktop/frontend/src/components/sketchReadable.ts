/**
 * HTML 卡的只读文字投影(#1085):手机 App 不跑模型写的 HTML(Capacitor 原生桥对子 iframe 可见,见 SketchCard 的 isCapacitorNative),
 * 在手机上翻到桌面 / 网页画的卡时,给出卡里能读的文字,而不只是一句「不可用」。
 *
 * 安全边界:DOMParser 产出的是惰性文档 —— 不执行脚本、不加载图片 / 样式 / 子框架,也不挂进页面。这里只读 textContent 与
 * 内置部件(fs-chart / fs-flow / fs-compare / fs-choice / fs-checklist / fs-layers)的 JSON 数据,结果当纯文本渲染,绝不回写 innerHTML。
 * 控件(按钮、输入框、下拉)的文字是界面而不是内容,不收。
 */

const DROP = 'script,style,template,noscript,button,select,input,textarea,iframe,object,embed,canvas'
const BLOCK = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BR', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LABEL', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TR', 'UL'])
const FIGURE_TAGS = ['fs-chart', 'fs-flow', 'fs-compare', 'fs-choice', 'fs-checklist', 'fs-layers']
const MAX_ITEMS = 50

const str = (v: unknown): string => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim()
  : typeof v === 'number' && Number.isFinite(v) ? String(v) : ''

/** 内置部件的数据 → 几行文字:标题 / 问题,逐项「标签: 数值 单位 — 摘要 — 要点」,末尾说明。字段名与 sketchFigures.js 一致。 */
function figureLines(data: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const head of [data.title, data.question]) if (str(head)) out.push(str(head))
  const unit = str(data.unit)
  for (const key of ['data', 'steps', 'options', 'items']) {
    const list = data[key]
    if (!Array.isArray(list)) continue
    for (const it of list.slice(0, MAX_ITEMS)) {
      if (!it || typeof it !== 'object') { if (str(it)) out.push(`• ${str(it)}`); continue }
      const item = it as Record<string, unknown>
      const value = str(item.value)
      const head = [str(item.label), value && (unit ? `${value} ${unit}` : value)].filter(Boolean).join(': ')
      const points = Array.isArray(item.points) ? item.points.slice(0, MAX_ITEMS).map(str) : []
      const parts = [head, str(item.summary), str(item.detail), ...points].filter(Boolean)
      if (parts.length) out.push(`• ${parts.join(' — ')}`)
      // 流程图的分支(超限 → 停服 / 未超 → 继续):挂在所属步骤下面,一条一行
      if (Array.isArray(item.branches)) for (const b of item.branches.slice(0, MAX_ITEMS)) {
        const branch = b && typeof b === 'object' ? [str((b as Record<string, unknown>).label), str((b as Record<string, unknown>).detail)].filter(Boolean).join(' — ') : str(b)
        if (branch) out.push(`↳ ${branch}`)
      }
    }
  }
  if (str(data.caption)) out.push(str(data.caption))
  return out
}

/** 与桌面 sketchFigures.js 的 Layers.valid 同一套规则(两边对同一组样本的结论由 sketchReadable.test.ts 钉住):
 *  桌面判非法只画占位,手机也不投影内容。逐索引走,稀疏数组的空槽按非法算。 */
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isLabel = (v: unknown): boolean => typeof v === 'string' && v.trim() !== ''
const optStr = (v: unknown): boolean => v === undefined || typeof v === 'string'
const list = (v: unknown, min: number, max: number, ok: (x: unknown) => boolean): boolean => {
  if (!Array.isArray(v) || v.length < min || v.length > max) return false
  for (let i = 0; i < v.length; i++) if (!ok(v[i])) return false
  return true
}
const layerOk = (l: unknown): boolean => {
  if (!isObj(l)) return false
  if (l.row !== undefined) return l.label === undefined && l.detail === undefined && l.items === undefined &&
    list(l.row, 2, 5, (b) => isObj(b) && isLabel(b.label))
  return isLabel(l.label) && optStr(l.detail) && (l.items === undefined || list(l.items, 0, 6, (x) => isLabel(x) || (isObj(x) && isLabel(x.label))))
}
export function isLayersData(d: unknown): boolean {
  if (!isObj(d)) return false
  let size: number
  try { size = JSON.stringify(d).length } catch { return false }
  return size <= 4096 && optStr(d.title) && optStr(d.caption) && list(d.columns, 1, 6, (c) => isObj(c) && isLabel(c.label) && optStr(c.badge) &&
    list(c.layers, 1, 6, layerOk) && (c.notes === undefined || list(c.notes, 0, 4, (n) => typeof n === 'string')))
}

/** 分层结构图(fs-layers):标题,每栏一行「• 栏名（badge）」,下面逐层 ↳(并排的框用 / 连,框里的小条跟在后面),栏底说明逐行,末尾说明。
 *  只在 isLayersData 通过后调用,字段形状已核过。 */
function layersLines(data: Record<string, any>): string[] {
  const out: string[] = []
  if (str(data.title)) out.push(str(data.title))
  const label = (v: any) => typeof v === 'string' ? str(v) : str(v.label)
  for (const col of data.columns as any[]) {
    out.push(`• ${str(col.label)}${str(col.badge) ? `（${str(col.badge)}）` : ''}`)
    for (const layer of col.layers as any[]) {
      const line = layer.row ? layer.row.map(label).join(' / ')
        : [str(layer.label), str(layer.detail), ...(layer.items || []).map(label)].filter(Boolean).join(' — ')
      if (line) out.push(`↳ ${line}`)
    }
    for (const n of col.notes || []) if (str(n)) out.push(str(n))
  }
  if (str(data.caption)) out.push(str(data.caption))
  return out
}

function figureData(el: Element): Record<string, unknown> | undefined {
  try {
    const raw = el.querySelector('script[type="application/json"]')?.textContent
    const data = raw ? JSON.parse(raw) : undefined
    return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : undefined
  } catch { return undefined }
}

/** 卡里能读的文字,块级元素之间换行,空行压成一行;超过 max 截断并以省略号收尾。解析不了 / 没有文字 → ''。 */
export function sketchReadableText(html: string, max = 4000): string {
  if (!html || typeof DOMParser === 'undefined') return ''
  let doc: Document
  // 解析前先去掉 meta / link / base:它们不带可读文字,而部分 Chromium 版本解析惰性文档里的 <meta name="referrer"> 时
  // 会改到宿主页面的 referrer 策略(Codex 12-11 评审);手机 WebView 版本参差,不赌惰性实现。
  const source = html.replace(/<(?:meta|link|base)\b[^>]*>/gi, '')
  try { doc = new DOMParser().parseFromString(source, 'text/html') } catch { return '' }
  const body = doc.body
  if (!body) return ''
  // 内置部件先换成它们数据的文字(JSON 在 script 里,下一步会被丢掉)
  for (const el of [...body.querySelectorAll(FIGURE_TAGS.join(','))]) {
    const data = figureData(el)
    const block = doc.createElement('div')
    // 按标签分派:只有 fs-layers 读 columns(别的部件 JSON 里多带 columns 不串进来);fs-layers 不合法时与桌面一致,不投影内容
    const lines = !data ? [] : el.tagName.toLowerCase() === 'fs-layers' ? (isLayersData(data) ? layersLines(data) : []) : figureLines(data)
    block.textContent = lines.join('\n')
    el.replaceWith(block)
  }
  for (const el of [...body.querySelectorAll(DROP)]) el.remove()
  const chunks: string[] = []
  const walk = (node: Node): void => {
    if (node.nodeType === 3) { chunks.push((node.textContent || '').replace(/[ \t\r\f\v]+/g, ' ')); return }
    if (node.nodeType !== 1) return
    const tag = (node as Element).tagName.toUpperCase()
    const block = BLOCK.has(tag)
    if (block) chunks.push('\n')
    for (const child of node.childNodes) walk(child)
    if (block) chunks.push('\n')
    else if (tag === 'TD' || tag === 'TH') chunks.push(' · ') // 同一行的单元格之间留个分隔,行尾那个在下面按行 trim 时去掉
  }
  walk(body)
  const text = chunks.join('').split('\n').map((l) => l.trim().replace(/(?:\s*·)+$/, '').trim()).filter(Boolean).join('\n')
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}
