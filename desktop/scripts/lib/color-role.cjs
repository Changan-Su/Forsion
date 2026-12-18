/**
 * Color-role rules for component CSS (AGENTS.md "Genesis 选色"). Pure: CSS text in, hit list out.
 *
 *  accent-raw    var(--accent) used directly as a color. Not counted when it is the fallback of another var()
 *                or sits inside color-mix() (that is hand-mix's job).
 *  hand-mix      color-mix() whose direct argument is var(--accent) / var(--accent-ink) / var(--signal)
 *                (with or without fallback), or rgb()/rgba() wrapping var(--accent-rgb).
 *  hover-chroma  a :hover selector segment without a selected / focused context paints border* / outline* /
 *                box-shadow from --accent* / --signal* / --sel-line. Hover is neutral: --hover-line.
 *  skin-hardcode a selector reads [data-skin…]. Block background data ([data-bg=…]) is not a palette axis.
 *
 * In base.css the definitions of the scale tokens themselves (--accent-*, --signal-*, --sel-*, --action-fill*,
 * --hover-line) are exempt from every rule; everything else in base.css is scanned like a component file.
 */
const postcss = require('postcss')

const BASE_REL = 'desktop/frontend/src/styles/base.css'
const TOKEN_DEF = /^--(?:accent|signal|sel)(?:-|$)|^--action-fill(?:-|$)|^--hover-line$/
// Selected / focused context: the static list from focus-ring.check.cjs plus pressed / selected / current ARIA states.
const SEL_CTX = /:focus|\[data-active\]|\.active\b|\.selected\b|aria-selected|:checked|\[aria-pressed|\[aria-selected|\[aria-current/i
const HOVER_PROPS = /^(?:border|outline|box-shadow$)/
const HOVER_VARS = /^--(?:accent|signal)(?:-|$)|^--sel-line$/
const MIX_VARS = new Set(['--accent', '--accent-ink', '--signal'])

const HINTS = {
  'accent-raw': '字和实心小记号用 --accent-ink,主按钮用 --action-fill,原生控件的 accent-color 用 --action-fill',
  'hover-chroma': '悬停一律中性:--hover-line',
  'skin-hardcode': '提示色读 --signal,不按配色写死',
}
const PROBLEMS = {
  'accent-raw': '直接把 var(--accent) 当颜色用',
  'hand-mix': '手工混主题色 / 强调色',
  'hover-chroma': '悬停改了带色的边框 / 描边',
  'skin-hardcode': '按配色写死([data-skin])',
}

const squash = (s) => s.replace(/\s+/g, ' ').trim()
const clip = (s, n) => (s.length > n ? '…' + s.slice(-(n - 1)) : s)

/** Function-call tree of a declaration value: [{ name, args: [string], start, end, children }], parens balanced. */
function parseFns(val, offset = 0) {
  const out = []
  const re = /([a-zA-Z-]+)\(/g
  let m
  while ((m = re.exec(val))) {
    const start = m.index
    let depth = 0, j = start + m[1].length
    const commas = []
    for (; j < val.length; j++) {
      const c = val[j]
      if (c === '(') depth++
      else if (c === ')' && --depth === 0) break
      else if (c === ',' && depth === 1) commas.push(j)
    }
    const open = start + m[1].length
    const bounds = [open, ...commas, j]
    const args = bounds.slice(0, -1).map((b, i) => val.slice(b + 1, bounds[i + 1]).trim())
    const inner = val.slice(open + 1, j)
    out.push({ name: m[1].toLowerCase(), args, start: start + offset, end: j + 1 + offset, text: val.slice(start, j + 1), children: parseFns(inner, open + 1 + offset) })
    re.lastIndex = j + 1
  }
  return out
}
const varName = (fn) => (fn.name === 'var' ? fn.args[0] : undefined)

/** Visit every function node with its ancestor chain. */
function walkFns(nodes, visit, ancestors = []) {
  for (const n of nodes) {
    visit(n, ancestors)
    walkFns(n.children, visit, [...ancestors, n])
  }
}

/** The accent share (%) in a color-mix argument list, or alpha of rgb()/rgba(). */
function percentOf(fn, idx) {
  const pct = (s) => { const m = /(?:^|\s)(\d*\.?\d+)%(?:\s|$)/.exec(s); return m ? parseFloat(m[1]) : null }
  if (fn.name === 'color-mix') {
    const colors = fn.args.slice(1)
    const own = pct(fn.args[idx])
    if (own !== null) return own
    const other = colors.map(pct).find((p, i) => i + 1 !== idx && p !== null)
    return other != null ? 100 - other : 50
  }
  // rgb(var(--accent-rgb) / a) · rgba(var(--accent-rgb), a)
  const tail = fn.args.length > 1 ? fn.args[fn.args.length - 1] : (fn.args[0].split('/')[1] || '').trim()
  if (!tail) return 100
  if (/%$/.test(tail)) return parseFloat(tail)
  const n = parseFloat(tail)
  return Number.isFinite(n) ? n * 100 : null
}
function mixHint(kind, p) {
  if (kind === 'signal') return '强调色用具名色阶:--signal-line(50%) / --signal-mark(72%)'
  if (p !== null && p <= 20) return `主题色 ${p}% → --accent-wash(7%) / --accent-tint(11%)`
  if (p !== null && p >= 35 && p < 70) return `主题色 ${p}% → --accent-line(50%)`
  return '用具名色阶'
}

/**
 * @param {string} css
 * @param {string} rel  path relative to the repo root (base.css gets the token-definition exemption)
 * @returns {{ line: number, selector: string, rule: string, sig: string, hint: string, problem: string }[]}
 */
function colorRole(css, rel = '') {
  const hits = []
  const isBase = rel === BASE_REL || rel.endsWith('/' + BASE_REL)
  const push = (node, selector, rule, frag, hint) => {
    const sel = clip(squash(selector), 90)
    hits.push({ line: node.source?.start?.line || 0, selector: sel, rule, sig: `${sel} | ${rule}: ${clip(squash(frag), 90)}`, hint, problem: PROBLEMS[rule] })
  }
  const root = postcss.parse(css)
  root.walkRules((rule) => {
    // skin-hardcode: one hit per selector segment
    for (const seg of rule.selectors) if (/\[\s*data-skin\b/.test(seg)) push(rule, rule.selector, 'skin-hardcode', seg, HINTS['skin-hardcode'])
  })
  root.walkDecls((decl) => {
    const parent = decl.parent
    const selector = parent?.type === 'rule' ? parent.selector : parent?.type === 'atrule' ? `@${parent.name} ${parent.params}` : '(顶层)'
    if (isBase && TOKEN_DEF.test(decl.prop)) return
    const val = decl.value
    const fns = parseFns(val)
    walkFns(fns, (fn, anc) => {
      // accent-raw
      if (varName(fn) === '--accent') {
        const inMix = anc.some((a) => a.name === 'color-mix')
        const asFallback = anc.some((a) => a.name === 'var')
        if (!inMix && !asFallback) push(decl, selector, 'accent-raw', `${decl.prop}: ${val}`, HINTS['accent-raw'])
      }
      // hand-mix
      if (fn.name === 'color-mix') {
        fn.args.forEach((arg, i) => {
          if (i === 0) return
          // direct argument only: a top-level var() of this argument (`var(--accent) 20%` or `20% var(--accent)`)
          const name = parseFns(arg).map(varName).find((n) => MIX_VARS.has(n))
          if (!name) return
          push(decl, selector, 'hand-mix', fn.text, mixHint(name === '--signal' ? 'signal' : 'accent', percentOf(fn, i)))
        })
      }
      if ((fn.name === 'rgb' || fn.name === 'rgba') && fn.children.some((c) => varName(c) === '--accent-rgb')) {
        push(decl, selector, 'hand-mix', fn.text, mixHint('accent', percentOf(fn)))
      }
    })
    // hover-chroma
    if (parent?.type === 'rule' && HOVER_PROPS.test(decl.prop)) {
      const segs = parent.selectors.filter((s) => s.includes(':hover') && !SEL_CTX.test(s))
      if (segs.length) {
        let refs = false
        walkFns(fns, (fn) => { if (fn.name === 'var' && HOVER_VARS.test(varName(fn))) refs = true })
        if (refs) push(decl, segs.join(', '), 'hover-chroma', `${decl.prop}: ${val}`, HINTS['hover-chroma'])
      }
    }
  })
  return hits.sort((a, b) => a.line - b.line)
}

module.exports = { colorRole, BASE_REL }
