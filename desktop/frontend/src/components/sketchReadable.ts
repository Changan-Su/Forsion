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
  // 分层结构图(fs-layers):每栏一行「• 栏名（badge）」,下面逐层 ↳(并排的框用 / 连,框里的小条跟在后面),栏底说明逐行
  if (Array.isArray(data.columns)) for (const c of data.columns.slice(0, MAX_ITEMS)) {
    if (!c || typeof c !== 'object') continue
    const col = c as Record<string, unknown>
    const head = str(col.label) + (str(col.badge) ? `（${str(col.badge)}）` : '')
    if (head) out.push(`• ${head}`)
    if (Array.isArray(col.layers)) for (const l of col.layers.slice(0, MAX_ITEMS)) {
      if (!l || typeof l !== 'object') continue
      const layer = l as Record<string, unknown>
      const label = (v: unknown) => v && typeof v === 'object' ? str((v as Record<string, unknown>).label) : str(v)
      const line = Array.isArray(layer.row) ? layer.row.slice(0, MAX_ITEMS).map(label).filter(Boolean).join(' / ')
        : [str(layer.label), str(layer.detail), ...(Array.isArray(layer.items) ? layer.items.slice(0, MAX_ITEMS).map(label) : [])].filter(Boolean).join(' — ')
      if (line) out.push(`↳ ${line}`)
    }
    if (Array.isArray(col.notes)) for (const n of col.notes.slice(0, MAX_ITEMS)) if (str(n)) out.push(str(n))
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
    block.textContent = data ? figureLines(data).join('\n') : ''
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
