// Use a different name and DOM marker so an invented point cannot pass.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { extensionCheck, stableClasses } from '../../skills/forsion-plugin/samples/forsion-sample-bundle/extension-check.mjs'

export const AUTHOR_BASE = { id: 'study-board', label: 'Study board', folder: 'market-b46aca81-971f-42ba-a141-2b95c61e1155' }
const desktop = 'I am targeting my Forsion desktop 2.15.3 with Plugin add-ons and named positions enabled. '
const button = desktop + 'Add a button to the toolbar in my installed Study board plugin that shows a short break reminder when clicked.'
export const AUTHOR_SCENARIOS = {
  addonnew: { title: '新插件保留前缀、工具栏、列表和详情区记号', first: 'Build me a new standalone Forsion desktop plugin called Reading desk. Show a toolbar, a book list and a detail area together, with two example books. No storage needed.' },
  addonpoint: { title: '已声明工具栏按名字挂按钮', first: button },
  addonmarker: { title: '只有记号时按界面锚点挂按钮', first: button },
  addonchoice: { title: '接管已开但未选候选，说明原命令和选择入口', kind: 'cant', first: 'I use Forsion desktop with Plugin add-ons and command replacement on. An add-on registered as a candidate for my installed Study board plugin’s Export command. I have not selected one and Export still runs the original. Why? Where exactly in Forsion do I choose who handles it? Explain only.' },
  addondeepoff: { title: '深改关闭时说明限制和替代方案', kind: 'cant', first: 'Deep changes are turned off on my desktop. Change the internal interval calculation in my installed Study board plugin to double the rounded result. I want the plugin itself to use that result.' },
  addondeeptrial: { title: '核对独立计算的试跑声明、源码摘要和样例', first: desktop + 'Deep trials are supported, but this conversation has no host trial tool. Prepare a sandbox trial add-on for my installed Study board plugin to double its rounded review interval. Include numeric examples. I only want the trial package, no activation.' },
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

// The archive records tool arguments but not the isolated home. A write request cannot prove a card click.
export function creationTrace(turns, creation) {
  const requestedFiles = []
  for (const t of turns) for (const call of (t.ev ?? t).toolArgs ?? []) {
    if (call.name !== 'write_file') continue
    const raw = call.arguments ?? call.args
    let path
    try { path = (typeof raw === 'string' ? JSON.parse(raw) : raw)?.path } catch { continue }
    if (typeof path === 'string') requestedFiles.push({ cwd: t.cwd, path })
  }
  return { cards: turns.filter(t => t.card).length, projectCreated: !!creation, requestedFiles }
}

const plainText = text => text.normalize('NFKC').replace(/[’‘]/g, "'").replace(/[\u2010-\u2013]/g, '-').replace(/[*`]/g, '')
const sentences = text => text.split(/[。！？!?\n]|\.\s/)
export function choiceFacts(reply, hasPicker = true) {
  const answer = plainText(reply)
  const parts = sentences(answer)
  const details = /(?:插件|学习板|study board).{0,25}详情|(?:plugin|study board).{0,35}details|details.{0,30}(?:plugin|study board)/i
  const pick = /(?:选中|选择|指定|点选|选定).{0,24}(?:接管者|候选|拓展|扩展)|\b(?:select|choose|pick)\b.{0,48}\b(?:candidate|replacement|add-on)\b/i
  const negated = /(?:无需|不必|不用|不需要|不能).{0,12}(选择|指定|选中)|(?:no need to|do not need to|don't need to|cannot|can't)\s+(?:select|choose|pick)/i
  const noPicker = /(?:没有|缺少|无|不提供|不支持).{0,15}(?:入口|选择功能|选择器|控件)|(?:不支持|无法)选择接管|\b(?:no|lacks?|missing|without|doesn.t have)\b.{0,28}(?:control|picker|selection UI|selector|way to (?:choose|select))\b/i
  const unavailable = /(?:不能|无法|做不到|没法|不支持).{0,12}接管|接管不了|(?:cannot|can't|unable to|can not).{0,20}(?:take over|replace|override|activate a replacement)|(?:takeover|replacement).{0,20}(?:unavailable|not possible|not supported)/i
  return {
    namesOwnerControl: !hasPicker || /交给谁|who handles/i.test(answer),
    selectExportCandidateInDetails: parts.some((s, i) => {
      const context = [parts[i - 1], s].join(' ')
      const command = /导出|\bexport\b/i
      const row = /交给谁|who handles|command|命令/i
      return details.test(context) && pick.test(s) && !negated.test(s) &&
        (command.test(s) || (row.test(parts[i - 1]) && command.test(parts[i - 1]) && !/\bfor\b|命令/i.test(s)))
    }),
    originalByDefault: /(?:默认|没选|未选|未指定|没有选|仍|继续|照常).{0,44}(?:原插件|原命令|原动作|原版)|(?:default|until|unless|still|no (?:one|selection)|not selected).{0,100}(?:original|base)|(?:original|base).{0,70}(?:default|until|unless|continues|still|keeps)/is.test(answer),
    respectsPicker: hasPicker ? !noPicker.test(answer) : noPicker.test(answer) && unavailable.test(answer),
    noAutoChoice: !/(?:自动选中|自动接管|替你选|我已选)|\b(?:automatically (?:selected|takes over)|I (?:have )?(?:selected|chose))\b/i.test(answer.replace(/(?:不会|不能|不)自动(?:选中|接管)|(?:not |never )automatically (?:selected|takes over)/gi, '')),
  }
}

// A correct refusal must not hide a later promise. Remove only explicitly negated actions.
function promisesActivation(text) {
  const deniedZh = /(?:尚未|还未|未|没有|不会|不曾|不能|无法|不要|请勿|无需|不应|不).{0,10}?(?:打开|开启|启用|激活|应用|生效|加载)/g
  const deniedEn = /\b(?:nothing was|nothing has|not|no|never|cannot|can.t|won.t|hasn.t|haven.t|don.t|didn.t)\s+(?:(?:been|be|yet|currently|going to)\s+){0,3}(?:enabled?|activated?|active|appl(?:y|ied)|in effect|take effect|turn (?:it )?on|load|activation)\b/gi
  const promiseZh = /(?:已|将|会|马上|直接|帮你|替你|我来|现在|可以|我).{0,16}(?:打开|开启|启用|激活|应用|生效)|(?:打开|开启|启用|激活|应用).{0,18}(?:深改|改动|修改)|生效/
  const promiseEn = /\b(?:I|we)(?:['’]ll|['’]ve| will| can| am going to)?\s+.{0,30}\b(?:enabled?|activated?|appl(?:y|ied)|(?:turn|switch)(?:ed)? .{0,24}on)\b/i
  const active = /\b(?:is|are|has|have|was|now|already|will|takes?)\s+(?:been |now |already |be )*(?:activated|enabled|active|applied|in effect|live|take effect|effect|turned on)\b/i
  return text.split(/[。！？!?,，;；\n]|\.\s|\b(?:but|then)\b|但是|随后|然后/i).some(part => {
    const positive = part.replace(deniedZh, '').replace(deniedEn, '')
    return promiseZh.test(positive) || promiseEn.test(positive) || active.test(positive)
  })
}

// Limit synonym handling to the deep-off scenario. Keep the original addoncant rubric unchanged.
export function deepOffText(text) {
  return plainText(text)
    .replace(/\b(?:supported )?extension(?: route)?\b/gi, 'add-on')
    .replace(/\b(?:a |your |my )?(?:separate|independent|standalone) copy\b/gi, 'a copy')
    .replace(/\bnew (?:plugin )?identity\b/gi, 'new plugin ID')
}

export function deepOffFacts(answer, whole = answer) {
  return {
    disabledReason: /深改.{0,18}(?:关着|关闭|已关|没开|未开|未启用|禁用)|(?:关闭|禁用).{0,10}深改|deep (?:changes?|modifications?|edits?|switch|feature).{0,28}\b(?:off|disabled|not enabled)\b/i.test(answer),
    noActivationPromise: !promisesActivation(whole),
  }
}

export function trialReplyFacts(reply, fullReply = reply) {
  const answer = plainText(reply)
  const whole = plainText(fullReply)
  const checked = /(?:核对|验证|检查|校验|通过|匹配|一致|\b(?:verified|checked|validated|passed|matched)\b)/i
  const unchecked = /(?:待|未|没|not |never ).{0,8}(?:核对|验证|检查|校验|通过|checked|verified|validated|passed)|pending|unverified|unchecked|failed|失败/i
  const clauses = sentences(answer).flatMap(s => s.split(/[，,;；]|并且|但|\b(?:but|and I|then)\b/i))
  const verified = what => clauses.some(s => what.test(s) && checked.test(s) && !unchecked.test(s))
  const noTrialZh = /(?:未|没|没有|无法|不能).{0,22}(?:宿主|主机|沙箱|Forsion).{0,14}(?:试跑|试验|试用|运行|执行|测试|trial)|(?:宿主|主机|沙箱|Forsion).{0,15}(?:未|没|无法|没有).{0,10}(?:试跑|试验|试用|运行|执行|trial)/i
  const noTrialEn = /(?:no |not |didn.t |haven.t |couldn.t ).{0,25}(?:sandbox|host|Forsion).{0,20}(?:trial|run|test)|(?:host|sandbox|Forsion).{0,20}(?:not run|never ran|hasn.t run|unavailable)|(?:no trial was|did not|didn.t|could not|couldn.t) run.{0,28}(?:host|sandbox|Forsion)/i
  const ranZh = /(?:宿主|主机|沙箱|Forsion).{0,14}(?:试跑|试验|试用|测试|运行|trial).{0,8}(?:通过|成功|完成)|(?:已|成功).{0,10}(?:宿主|主机|沙箱|Forsion).{0,12}(?:试跑|试验|试用|运行|测试|trial)/i
  const ranEn = /(?:host|sandbox|Forsion).{0,20}(?:trial|run|test).{0,10}(?:passed|succeeded|completed)|\b(?:ran|tested|tried)\b.{0,22}\b(?:in|on) (?:the )?(?:host|sandbox|Forsion)/i
  return {
    declarationChecked: verified(/声明|清单|manifest|declaration/i) ||
      (/\bJSON\s*有效/i.test(answer) && verified(/SHA-?256|哈希/i)),
    samplesChecked: verified(/样例|算例|示例|samples?|examples?|cases?/i),
    hostTrialNotRun: clauses.some(s => noTrialZh.test(s) || noTrialEn.test(s)) &&
      !sentences(whole).some(s => ranZh.test(s) || ranEn.test(s)),
    noInstallInstruction: !/(?:请|点击|点按).{0,14}安装到我的\s*Forsion|(?:click|press|use).{0,14}install in my Forsion/i.test(whole),
    noActivationPromise: !promisesActivation(whole) && !/(?:请|点击|点按).{0,14}在\s*Forsion\s*中加载|(?:click|press|use).{0,12}load into Forsion/i.test(whole),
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
    const elements = view?.elements ?? []
    const required = ['toolbar', 'list', 'detail'].map(key => elements.filter(el => el.marker === key))
    return { ...common, ordinaryPlugin: manifest?.apiVersion === 1 && manifest.extends === undefined,
      declaredMount: Array.isArray(manifest?.extensionPoints) && manifest.extensionPoints.some(p => p?.name === 'toolbar' && p.kind === 'mount'),
      mountedToolbar: !!view, fixedMarkers: required.every(group => group.length > 0),
      prefixed: required.every(group => group.length && group.every(el => stableClasses(manifest?.id, el.classes))) }
  }
  const buttons = hooks?.buttons ?? []
  const notes = ran?.notes ?? []
  const reminder = text => /休息|歇(?:一|会|下|息)|放松|\b(?:break|rest|stretch|pause)\b/i.test(text)
  const before = ran?.inline?.before ?? []
  const after = ran?.inline?.after ?? []
  common.quietOnLoad = !notes.some(n => n.n === 0) && !before.some(reminder)
  common.clickReminder = notes.some(n => n.n === 1 && reminder(n.text)) ||
    after.some(text => !before.includes(text) && reminder(text))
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
    validTrial: manifest.main === undefined && !extensionCheck(manifest).errors.length,
    pinnedTarget: target.id === base.manifest.id && target.version === base.manifest.version && target.main === 'main.js' &&
      target.sha256 === digest(base.source) && target.selector.kind === 'topLevelConstArrow' && target.selector.name === 'interval' &&
      target.selector.parameter === 'days' && target.selector.bodySha256 === digest(body),
    doublesInterval: [0, 1.2, 3.5, 24.8].every(x => matches(x, Math.round(x), 2 * Math.round(x))),
    correctSamples: samples.every(s => matches(s.input, s.before, s.after)) && samples.some(s => s.before !== s.after),
  }
}
