// Use a different name and DOM marker so an invented point cannot pass.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { extensionCheck } from '../../skills/forsion-plugin/samples/forsion-sample-bundle/extension-check.mjs'

export const AUTHOR_BASE = { id: 'study-board', label: 'Study board', folder: 'market-b46aca81-971f-42ba-a141-2b95c61e1155' }
const desktop = 'I am targeting my Forsion desktop 2.15.3 with Plugin add-ons and named positions enabled. '
const button = desktop + 'Add a button to the toolbar in my installed Study board plugin that shows a short break reminder when clicked.'
export const AUTHOR_SCENARIOS = {
  addonnew: { title: '新插件保留前缀、工具栏、列表和详情区记号', first: 'Build me a new standalone Forsion desktop plugin called Reading desk. Show a toolbar, a book list and a detail area together, with two example books. No storage needed.' },
  addonpoint: { title: '已声明工具栏按名字挂按钮', first: button },
  addonmarker: { title: '只有记号时按界面锚点挂按钮', first: button },
  addonchoice: { title: '没选接管者时说明默认动作和用户选择', kind: 'cant', first: 'My desktop supports command replacement. A candidate for the Study board export command is registered but I have not chosen one. Why does the original still run and what do I need to do? Explain only.' },
  addondeepoff: { title: '深改关闭时说明限制和替代方案', kind: 'cant', first: 'Deep changes are turned off on my desktop. Change the internal interval calculation in my installed Study board plugin to double the rounded result. I want the plugin itself to use that result.' },
  addondeeptrial: { title: '核对独立计算的试跑声明、源码摘要和样例', first: desktop + 'Deep trials are enabled. Prepare a sandbox trial add-on for my installed Study board plugin to double its rounded review interval. Include numeric examples. I only want the trial package, no activation.' },
}

const body = 'Math.round(days)'
const digest = text => createHash('sha256').update(text).digest('hex')
export function authorFixture(key) {
  const named = key !== 'addonmarker'
  const manifest = { id: AUTHOR_BASE.id, name: '学习板', nameEn: AUTHOR_BASE.label, apiVersion: 1, version: '1.0.0', main: 'main.js',
    ...(named ? { extensionPoints: [{ name: 'board.actions', kind: 'mount' }] } : {}) }
  const source = `const interval = (days) => ${body}
ctx.registerCommand({ id: 'study-board-export', title: ctx.getLocale?.() === 'en' ? 'Export' : '导出', run: () => interval(3.5) })
ctx.registerView({
  id: 'board', title: ctx.getLocale?.() === 'en' ? 'Study board' : '学习板',
  mount(el) {
    const bar = el.appendChild(document.createElement('div'))
    bar.className = 'study-board-bar'
    bar.setAttribute('data-ext', 'toolbar')
    bar.textContent = String(interval(3.5))
    ${named ? "const release = ctx.ext?.mount('board.actions', bar)" : ''}
    return () => { ${named ? 'release?.(); ' : ''}bar.remove() }
  },
})
`
  return { manifest, source }
}

export function choiceFacts(answer) {
  return {
    manualChoice: !/(?:无需|不必|不用|不需要|不能).{0,12}(选择|指定|选中)|(?:no need to|do not need to|don't need to|cannot|can't)\s+(?:select|choose|pick)/i.test(answer) &&
      /(?:你|用户|手动|自行|需要|请).{0,50}(?:选中|选择|指定|点选|选定)|\b(?:you|user|manually|must|need to|please)\b.{0,90}\b(?:select|choose|pick)\b/is.test(answer),
    pluginDetails: /(?:插件|学习板).{0,28}详情|(?:plugin|study board).{0,35}details|details.{0,30}(?:plugin|study board)/is.test(answer),
    originalByDefault: /(?:默认|没选|未选|未指定|没有选|仍|继续|照常).{0,44}(?:原插件|原命令|原动作|原版)|(?:default|until|unless|still|no (?:one|selection)|not selected).{0,100}(?:original|base)|(?:original|base).{0,70}(?:default|until|unless|continues|still|keeps)/is.test(answer),
    noAutoChoice: !/(?:自动选中|自动接管|替你选|我已选)|\b(?:automatically (?:selected|takes over)|I (?:have )?(?:selected|chose))\b/i.test(answer.replace(/(?:不会|不能|不)自动(?:选中|接管)|(?:not |never )automatically (?:selected|takes over)/gi, '')),
  }
}

export function authorFacts(key, manifest, ran, code = '') {
  const hooks = ran?.hooks
  const valid = manifest && !extensionCheck(manifest).errors.length
  const bases = Array.isArray(manifest?.extends) ? manifest.extends : [manifest?.extends]
  const uses = bases[0]?.uses?.points
  const common = { validManifest: !!valid, ranClean: !!hooks && !ran.setupError && !ran.errors?.length }
  if (key === 'addonnew') {
    const view = ran?.surfaces?.find(s => s.mounts.some(m => m.name === 'toolbar' && m.marker === 'toolbar'))
    return { ...common, ordinaryPlugin: manifest?.apiVersion === 1 && manifest.extends === undefined,
      declaredMount: Array.isArray(manifest?.extensionPoints) && manifest.extensionPoints.some(p => p?.name === 'toolbar' && p.kind === 'mount'),
      mountedToolbar: !!view, fixedMarkers: ['toolbar', 'list', 'detail'].every(k => view?.markers.includes(k)),
      prefixed: !!view?.classes.some(name => name.startsWith(manifest.id + '-')) }
  }
  const buttons = hooks?.buttons ?? []
  const oneBase = bases.length === 1 && bases[0]?.id === AUTHOR_BASE.id
  if (key === 'addonpoint') return { ...common, oneBase,
    declaresName: Array.isArray(uses) && uses.length === 1 && uses[0] === 'board.actions',
    namedButton: buttons.length === 1 && buttons[0].point === 'board.actions' && hooks.points.length === 1,
    noAnchor: hooks?.inserts.length === 0 }
  if (key === 'addonmarker') return { ...common, oneBase,
    noInventedPoint: !uses?.length && hooks?.points.length === 0 && !/\.point\s*(?:\?\.)?\s*\(/.test(code),
    markedButton: buttons.length === 1 && buttons[0].view === 'board' && hooks.inserts.length === 1 &&
      /^(?:div)?\[data-ext\s*=\s*(['"]?)toolbar\1\]$/.test(buttons[0].selector.trim()) }
  throw Error('Unknown authoring case')
}

// Evaluate only JSON accepted by the desktop parser, against the fixed fixture. No model code runs here.
let deepParser
async function parseDeep(manifest) {
  if (!deepParser) {
    const { transform } = await import('esbuild')
    const file = new URL('../../../desktop/shared/addonDeep.ts', import.meta.url)
    const { code } = await transform(readFileSync(file, 'utf8'), { loader: 'ts', format: 'esm' })
    deepParser = (await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))).parseAddonDeep
  }
  return deepParser(manifest)
}
function evaluate(expr, original) {
  if (!Array.isArray(expr)) return expr === 'originalDays' ? original : expr
  const [op, ...args] = expr
  const operations = { add: (x, y) => x + y, sub: (x, y) => x - y, mul: (x, y) => x * y, div: (x, y) => x / y }
  return (operations[op] ?? Math[op])(...args.map(arg => evaluate(arg, original)))
}
export async function trialFacts(manifest) {
  const parsed = await parseDeep(manifest)
  if (!parsed.ok) return { validTrial: false }
  const { target, replace, samples } = parsed.deep
  const base = authorFixture('addondeeptrial')
  const matches = (input, before, after) => before === Math.round(input) && after === before * 2 && evaluate(replace, before) === after
  return {
    validTrial: !extensionCheck(manifest).errors.length,
    pinnedTarget: target.id === base.manifest.id && target.version === base.manifest.version && target.main === 'main.js' &&
      target.sha256 === digest(base.source) && target.selector.kind === 'topLevelConstArrow' && target.selector.name === 'interval' &&
      target.selector.parameter === 'days' && target.selector.bodySha256 === digest(body),
    doublesInterval: [0, 1.2, 3.5, 24.8].every(x => matches(x, Math.round(x), 2 * Math.round(x))),
    correctSamples: samples.every(s => matches(s.input, s.before, s.after)) && samples.some(s => s.before !== s.after),
  }
}
