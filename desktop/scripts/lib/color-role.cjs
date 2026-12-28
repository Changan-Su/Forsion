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
 * --hover-line) inside the `:root` / `.lcl-gallery-preview` blocks are exempt from every rule; everything else
 * in base.css is scanned like a component file.
 *
 * Ledger (pure helpers below): per file { why, items: [sig], exceptions?: [{ sig, why }] }. A hit is on record
 * when it matches an item or an exception. --update only removes what is gone; it never adds.
 */
const postcss = require('postcss')

const BASE_REL = 'desktop/frontend/src/styles/base.css'
const isTokenBlock = (sel) => sel.trim() === ':root' || sel.includes('.lcl-gallery-preview')
const TOKEN_DEF = /^--(?:accent|signal|sel)(?:-|$)|^--action-fill(?:-|$)|^--hover-line$/
// Selected / focused context: the static list from focus-ring.check.cjs plus pressed / selected / current ARIA states.
// Matched exactly: `.active-icon` is not `.active`, and `[aria-selected="false"]` is not a selected context.
const CTX = [
  /:focus(?:-visible|-within)?(?![\w-])/i,
  /\[\s*data-active\s*\]/i,
  /\.active(?![\w-])/,
  /\.selected(?![\w-])/,
  /:checked(?![\w-])/i,
]
const ARIA_CTX = /\[\s*aria-(?:selected|pressed|current)\s*(?:\]|[~|^$*]?=\s*([^\]]*)\])/gi
function hasContext(seg) {
  if (CTX.some((re) => re.test(seg))) return true
  for (const m of seg.matchAll(ARIA_CTX)) {
    const v = (m[1] || '').trim().replace(/\s+[is]$/i, '').replace(/^(['"])(.*)\1$/, '$2').trim()
    if (v.toLowerCase() !== 'false') return true
  }
  return false
}
/** Index of the paren matching the one at `open`. */
function closeParen(s, open) {
  let depth = 0
  for (let j = open; j < s.length; j++) {
    if (s[j] === '(') depth++
    else if (s[j] === ')' && --depth === 0) return j
  }
  return s.length - 1
}
const splitTop = (s) => {
  const out = []; let depth = 0, from = 0
  for (let j = 0; j < s.length; j++) {
    if (s[j] === '(') depth++
    else if (s[j] === ')') depth--
    else if (s[j] === ',' && depth === 0) { out.push(s.slice(from, j)); from = j + 1 }
  }
  out.push(s.slice(from))
  return out.map((x) => x.trim())
}
/** Drop every :not(…) (balanced), then expand :is() / :where() into one selector per top-level branch. */
function hoverBranches(seg) {
  let s = seg
  for (let i = s.search(/:not\(/i); i >= 0; i = s.search(/:not\(/i)) s = s.slice(0, i) + s.slice(closeParen(s, i + 4) + 1)
  const expand = (x, budget = 64) => {
    const m = /:(?:is|where)\(/i.exec(x)
    if (!m || budget <= 0) return [x]
    const open = m.index + m[0].length - 1, close = closeParen(x, open)
    const head = x.slice(0, m.index), tail = x.slice(close + 1)
    return splitTop(x.slice(open + 1, close)).flatMap((b) => expand(head + b + tail, budget - 1))
  }
  return expand(s)
}
/** A selector segment hovers without a selected / focused context on at least one branch. */
const plainHover = (seg) => hoverBranches(seg).some((b) => /:hover(?![\w-])/i.test(b) && !hasContext(b))
// Properties that paint a color: border* / outline* / box-shadow, minus geometry-only longhands.
const isHoverProp = (p) => /^(?:border|outline)(?:-|$)|^box-shadow$/.test(p) && !/-(?:radius|width|style|offset|spacing|collapse)$/.test(p) && !/^border-image/.test(p)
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
    const sel = squash(selector)
    // sig is the full normalized text (no truncation, so two long selectors never collide); `selector` is for display
    hits.push({ line: node.source?.start?.line || 0, selector: clip(sel, 90), rule, sig: `${sel} | ${rule}: ${squash(frag)}`, hint, problem: PROBLEMS[rule] })
  }
  const root = postcss.parse(css)
  root.walkRules((rule) => {
    // skin-hardcode: one hit per selector segment
    for (const seg of rule.selectors) if (/\[\s*data-skin\b/.test(seg)) push(rule, rule.selector, 'skin-hardcode', seg, HINTS['skin-hardcode'])
  })
  root.walkDecls((decl) => {
    const parent = decl.parent
    const selector = parent?.type === 'rule' ? parent.selector : parent?.type === 'atrule' ? `@${parent.name} ${parent.params}` : '(顶层)'
    // base.css: only the scale definitions in the :root / gallery-preview blocks are exempt
    if (isBase && TOKEN_DEF.test(decl.prop) && parent?.type === 'rule' && isTokenBlock(parent.selector)) return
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
          push(decl, selector, 'hand-mix', `${decl.prop}: ${fn.text}`, mixHint(name === '--signal' ? 'signal' : 'accent', percentOf(fn, i)))
        })
      }
      if ((fn.name === 'rgb' || fn.name === 'rgba') && fn.children.some((c) => varName(c) === '--accent-rgb')) {
        push(decl, selector, 'hand-mix', `${decl.prop}: ${fn.text}`, mixHint('accent', percentOf(fn)))
      }
    })
    // hover-chroma
    if (parent?.type === 'rule' && isHoverProp(decl.prop)) {
      const segs = parent.selectors.filter(plainHover)
      if (segs.length) {
        let refs = false
        walkFns(fns, (fn) => { if (fn.name === 'var' && HOVER_VARS.test(varName(fn))) refs = true })
        if (refs) push(decl, segs.join(', '), 'hover-chroma', `${decl.prop}: ${val}`, HINTS['hover-chroma'])
      }
    }
  })
  return hits.sort((a, b) => a.line - b.line)
}

// ── Ledger
const validWhy = (w) => typeof w === 'string' && w.trim() !== '' && !/^TODO/i.test(w.trim())

/** Multiset match of hits against one ledger entry: items first, then hand-written exceptions. */
function ledgerDiff(hits, entry = {}) {
  const items = [...(entry.items || [])]
  const exceptions = [...(entry.exceptions || [])]
  const keptItems = [], keptExceptions = [], extra = []
  for (const h of hits) {
    let i = items.indexOf(h.sig)
    if (i >= 0) { keptItems.push(items.splice(i, 1)[0]); continue }
    i = exceptions.findIndex((e) => e && e.sig === h.sig)
    if (i >= 0) { keptExceptions.push(exceptions.splice(i, 1)[0]); continue }
    extra.push(h)
  }
  return { extra, gone: items, goneExceptions: exceptions, keptItems, keptExceptions }
}

/** What is wrong with an entry itself (missing reasons). */
function entryProblems(entry = {}) {
  const out = []
  if ((entry.items || []).length && !validWhy(entry.why)) out.push('台账里没写理由')
  for (const e of entry.exceptions || []) {
    if (!e || typeof e.sig !== 'string' || !e.sig.trim()) out.push('exceptions 里有一条没写 sig')
    else if (!validWhy(e.why)) out.push(`例外没写理由(why 为空或以 TODO 开头):${e.sig}`)
  }
  return out
}

/**
 * --update: drop items / exceptions that are gone, never add. Any new hit → { extra } non-empty and the caller
 * must not write. Files without anything left are removed.
 * @param {Record<string, { why?: string, items?: string[], exceptions?: { sig: string, why: string }[] }>} ledger
 * @param {Record<string, { sig: string }[]>} sites  file → hits
 */
function updateLedger(ledger, sites) {
  const next = {}, extra = []
  for (const f of [...new Set([...Object.keys(ledger), ...Object.keys(sites)])].sort()) {
    const entry = ledger[f] || {}
    const d = ledgerDiff(sites[f] || [], entry)
    for (const h of d.extra) extra.push({ file: f, hit: h })
    if (!d.keptItems.length && !d.keptExceptions.length) continue
    next[f] = { why: entry.why || '', items: d.keptItems.sort() }
    if (d.keptExceptions.length) next[f].exceptions = d.keptExceptions
  }
  return { next, extra }
}

module.exports = { colorRole, BASE_REL, ledgerDiff, entryProblems, updateLedger, plainHover }
