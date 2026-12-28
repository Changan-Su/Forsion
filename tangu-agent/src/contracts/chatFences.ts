/**
 * 消息末尾的两种围栏 —— 助手在回复里写:
 *   ```forsion-suggest  一行一条「用户原话」建议 → 渲染成一排可点芯片(点了=用户把这句话发出去);
 *   ```forsion-task     一张自包含任务卡(title/tldr/track 头部 + `---` + prompt 任务书)→ 渲染成卡片,
 *                        落点:开始(开个子会话)/ 在这里做 / 交给 Muse / 忽略(右上角 ✕)(2026-09-10 对标 Claude Code 的 spawn_task;10-17 起 7 天有效、
 *                        `id:` + 后续 `withdraw: <id>` 撤回、`ask: true` 先问卡)。
 *   ```forsion-approval 一条待审批引用(`{"id":"…"}`,引擎在 ask 档排队时写进收件箱消息,2026-09-11)→ 渲染成审批卡;
 *                        卡上的工具/预览/理由按 id 从 pending_approvals 读,**正文里的字一个不信**(见 InboxBody)。
 *   ```forsion-creation 把这条对话里做的东西变成「造物」(`name:` + 可选 `path:`,2026-09-27;写法教在内置技能 forsion-creations)→
 *                        渲染成作品卡(CreationCard);点了宿主才建文件夹 / 复制并把会话挪过去。只有桌面端认(按钮要宿主 IPC)。
 * 这里把它们从正文摘出来 —— 正文照常走 Markdown,芯片/卡片单独渲染(见 EditorialMessage / InboxBody)。
 * 12-07 起这份放在契约目录:桌面(desktop/frontend/src/views/chat2/suggest.ts 转出)、引擎收尾检查(services/creationCardCheck.ts)
 *  和真模型台架(scripts/lib/addon-write-live.mjs 读 dist)认作品卡都用它,规则只有一套。
 * 调用方用 `kinds` 声明自己认哪几种(缺省 suggest+task):收件箱传 task+approval —— 没有会话,不认 suggest(芯片没处发);
 * 聊天不认 approval(没有渲染它的卡)。不认的围栏原样留在正文当代码块;**超过上限的合法卡也还回正文**,绝不静默吞掉。
 *
 * 为什么是围栏不是工具:建议/任务卡本身**什么也不做**(点了才发消息 / 建日程),
 * 为一个纯展示的东西给每轮请求加一条 tool schema 不划算。写法教在内置技能 automation-suggest 里。
 *
 * ⚠️必须按 CommonMark 的围栏规则走,不能逐行独立匹配:模型讲解这个功能本身时会写
 * ````markdown ```forsion-suggest … ``` ```` 或 ~~~markdown … ~~~,逐行匹配会把教学示例变成真芯片/真卡片
 * (卡片能发消息、建日程,误判就是把示例文本升格成用户指令)。
 * 故:① 只认「不在任何围栏里」时开的 forsion-suggest / forsion-task 栏;② 反引号与波浪线两种围栏都要认,
 * 收口必须**同一种字符**且反引号数 ≥ 开栏数;③ 缩进 ≤3 空格(4 空格是缩进代码块)。
 */

import type { ThinkingLevel } from './clientTypes.js'

/** 开/收栏行:≤3 空格缩进 + ≥3 个同种字符(` 或 ~)+ info 串。反引号围栏的 info 里不能有反引号(CommonMark)。 */
const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*?)[ \t]*\r?$/
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+/
/** 任务卡头部 `key: value` 行(键只认字母/数字/-/_;未知键忽略 = 扩展契约)。 */
const HEADER = /^\s*([A-Za-z_][\w-]*)\s*:\s*(.*?)\s*$/
const DIVIDER = /^\s*---\s*$/

/** 一条建议的长度窗:太短(「继续」「好的」)不是自成一句的请求,太长就不像「能直接发出去的一句话」。 */
const MIN_LEN = 4
const MAX_LEN = 80
const MAX_ITEMS = 3
/** 任务卡:每条消息最多 2 张;标题/摘要/任务书各自封顶(任务书是新会话的第一条消息,给足空间)。 */
const MAX_TASKS = 2
const TITLE_MAX = 120
const TLDR_MAX = 200
export const PROMPT_MAX = 8000

export type FenceKind = 'suggest' | 'task' | 'approval' | 'creation'
/** 缺省(聊天)不认 approval:聊天链只渲染芯片与任务卡,认了就等于把围栏悄悄吃掉(Codex 09-11 P1);收件箱显式开。 */
const DEFAULT_KINDS: FenceKind[] = ['suggest', 'task']
/** 作品卡:每条消息最多一张;名字 / 路径各自封顶(名字还会过 Launchpad 的文件夹名校验)。 */
const MAX_CREATIONS = 1
const CREATION_NAME_MAX = 100
const CREATION_PATH_MAX = 500
/** 审批 id 只认引擎生成的形态(uuid / 短 id);别的一律当写坏还回正文。 */
const APPROVAL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
/** 任务卡 `model:`(模型 id 或名字的一部分,如 `codex/gpt-6-luna`、`Kimi K3`):短、单行、不含尖括号、引号这类 id / 名字里不会出现的字符;
 *  写坏了只丢这个键(卡照出,子会话照会话缺省模型开)。引擎那边还会按模型目录再认一遍。 */
const MODEL_RE = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} _./:@+()·-]{0,119}$/u
const MAX_APPROVALS = 2
/** 任务卡 `thinking:`(思考档):只认档名,写坏了只丢这个键。`light` 是界面上的叫法,存值是 low。 */
const THINKING_WORDS: Record<string, ThinkingLevel> = { off: 'off', minimal: 'minimal', low: 'low', light: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', 'x-high': 'xhigh', max: 'max' }

/** 任务卡:title 必填;prompt = 自包含任务书(新会话不共享上下文,路径/症状/文件都得写死在里面);
 *  track=true 表示「不必马上做 / 要持续跟进」→ 卡片主按钮变「交给 Muse」。 */
export interface TaskCard {
  title: string
  tldr?: string
  track?: boolean
  /** Muse TODO 的行 id(引擎在 add_muse_todo 的收件箱投影里写 `todo: <id>`):落点回写这条 TODO,「交给 Muse」= 批准它去做(见 taskLanding)。
   *  只有调用方显式开 `todo` 才解析(收件箱里 Muse 自己的信);别处的 `todo:` 按未知键忽略 —— 别的 agent 不能冒充 Muse 的待办。 */
  todo?: string
  /** 卡的短标识(模型写 `id:`):之后能用 `withdraw: <id>` 撤回。 */
  id?: string
  /** 开子会话时交给哪个 Agent(模型写 `agent: coding`;引擎认得这个 slug 才用)。 */
  agent?: string
  /** 开子会话 / 新会话时用哪个模型(模型写 `model: kimi-k3`;id 或名字的一部分,只有引擎按模型目录认)。 */
  model?: string
  /** 开子会话 / 新会话时用哪个思考档(模型写 `thinking: low`);不写 = 跟当前会话。 */
  thinking?: ThinkingLevel
  /** 先问卡(`ask: true`):用户点名的事、但该另开会话 —— 按钮只有「新会话 / 在这里做」,选之前什么都不开始。 */
  ask?: boolean
  /** 撤回标记(只有 `withdraw: <id>` + 可选 `reason:` 的围栏):不画卡,让同会话里那张 id 的卡变成「已撤回」。 */
  withdraw?: string
  reason?: string
  /** 卡头 `skill:` 点名的技能(原样,如 `forsion-plugin`)。「在这里做 / 新会话」走引擎的 /skill 通道交给模型(隐藏附注,不进用户气泡)。 */
  skill?: string
  /** 去掉技能引导语的任务书正文:隐藏附注那条路发它。没有 `skill:` 时不带(= prompt)。 */
  brief?: string
  /** 任务书全文(带 `skill:` 时以 `Load the … skill first.` 开头)。卡的身份键按它算,改它会让旧卡的处理状态对不上,别动它的形状。 */
  prompt: string
}

/** 作品卡:name = 作品名(也是文件夹名的来源);path = 已经做好的东西在会话工作目录里的相对位置(有 = 「加入造物」,没有 = 「做成作品」)。
 *  ⚠️两个字段都是模型写的:path 由卡片在渲染层限定在会话工作目录之内,宿主复制时再过一遍目录闸。 */
export interface CreationCard {
  name: string
  path?: string
}

/** 跨段续读用的围栏状态(段之间可能插着工具块,一道围栏会被切断)。 */
export interface SuggestState {
  /** 当前打开的围栏字符数;0 = 不在围栏里。 */
  fence: number
  /** 围栏字符(` 或 ~);收口必须同种。 */
  fenceChar: '`' | '~' | ''
  /** 这道围栏是 forsion-suggest / forsion-task,还是普通代码块(null)。 */
  kind: FenceKind | null
  /** 未收口的建议/任务围栏原文(含开栏行)——收口才认;没收口要么丢弃要么还回正文。 */
  pending: string[]
  /** 前面各段已经收下的卡数:按段续读时上限按整条消息算(超出的还回正文,不在后面的段里凭空消失)。 */
  taken?: { tasks: number; creations: number }
}

export interface Suggestions {
  /** 摘掉围栏之后的正文 —— 渲染、复制、朗读都用它,别让用户看见/听见围栏原文。 */
  text: string
  items: string[]
  tasks: TaskCard[]
  /** 待审批行 id(forsion-approval 围栏;去重)。 */
  approvals: string[]
  /** 作品卡(forsion-creation 围栏;调用方 kinds 里带 creation 才解析)。 */
  creations: CreationCard[]
  /** 喂给下一段的续读状态(每次调用返回新对象,不改调用方传入的那份)。 */
  state: SuggestState
}

const FRESH = (): SuggestState => ({ fence: 0, fenceChar: '', kind: null, pending: [] })

/** 围栏正文(不含开栏行)→ 任务卡;缺 title/prompt → null(整块还回正文由调用方决定:这里只认合法卡)。 */
export function parseTaskCard(lines: string[], opts?: { todo?: boolean }): TaskCard | null {
  const idx = lines.findIndex((l) => DIVIDER.test(l))
  let header: string[]
  let body: string[]
  if (idx >= 0) {
    header = lines.slice(0, idx)
    body = lines.slice(idx + 1)
  } else {
    // 没有 --- 分隔:只有首行是已知键(title/tldr/track)时才把开头连续的 key: value 行当头部,
    // 其余整段是任务书 —— 英文任务书里 "Note: …" 这类行不能被误吃成头部。
    const known = (l: string): boolean => /^\s*(title|tldr|track)\s*:/i.test(l)
    let n = 0
    if (lines.length && known(lines[0])) while (n < lines.length && HEADER.test(lines[n])) n++
    header = lines.slice(0, n)
    body = lines.slice(n)
  }
  let title = ''
  let tldr = ''
  let track = false
  let todo = ''
  let id = ''
  let agent = ''
  let model = ''
  let thinking: ThinkingLevel | undefined
  let skill = ''
  let ask = false
  let withdraw = ''
  let reason = ''
  for (const h of header) {
    const m = HEADER.exec(h)
    if (!m) continue
    const k = m[1].toLowerCase()
    if (k === 'title') title = m[2]
    else if (k === 'tldr') tldr = m[2]
    else if (k === 'track') track = /^(true|yes|1)$/i.test(m[2])
    else if (k === 'todo') todo = m[2]
    else if (k === 'id') id = m[2]
    else if (k === 'agent') agent = m[2]
    else if (k === 'model') model = m[2]
    else if (k === 'thinking' || k === 'thinking_level') thinking = Object.hasOwn(THINKING_WORDS, m[2].toLowerCase()) ? THINKING_WORDS[m[2].toLowerCase()] : undefined
    else if (k === 'skill') skill = m[2]
    else if (k === 'ask') ask = /^(true|yes|1)$/i.test(m[2])
    else if (k === 'withdraw') withdraw = m[2]
    else if (k === 'reason') reason = m[2]
    // 未知键忽略:将来加字段不破旧客户端
  }
  // 撤回标记:没有任务书也成立(没 --- 时头部只认 title/tldr/track 开头,故撤回行单独认)
  const w = withdraw || (/^\s*withdraw\s*:\s*(\S+)/i.exec(lines.find((l) => l.trim()) || '')?.[1] ?? '')
  if (w && APPROVAL_ID_RE.test(w)) {
    const r = reason || (/^\s*reason\s*:\s*(.*?)\s*$/i.exec(lines.find((l) => /^\s*reason\s*:/i.test(l)) || '')?.[1] ?? '')
    return { title: '', prompt: '', withdraw: w, ...(r ? { reason: r.slice(0, TLDR_MAX) } : {}) }
  }
  // `skill:` 头:任务书开头固定一句。模型抄头部很稳,让它在正文里写这句它会改写或省掉(10-30 live:3 次里 2 次)
  const brief = body.join('\n').trim()
  const skilled = !!brief && APPROVAL_ID_RE.test(skill)
  const prompt = (skilled ? `Load the ${skill} skill first.\n\n${brief}` : brief).slice(0, PROMPT_MAX)
  if (!title) title = (body.find((l) => l.trim()) || '').trim()
  title = title.trim().slice(0, TITLE_MAX)
  if (!title || !prompt) return null
  // todo id 与审批 id 同一形态约束;不合法只丢这个键(卡照出,只是不回写 TODO)。
  return { title, ...(tldr ? { tldr: tldr.slice(0, TLDR_MAX) } : {}), ...(track ? { track: true } : {}), ...(opts?.todo && APPROVAL_ID_RE.test(todo) ? { todo } : {}), ...(APPROVAL_ID_RE.test(agent) ? { agent } : {}), ...(MODEL_RE.test(model) ? { model } : {}), ...(thinking ? { thinking } : {}), ...(APPROVAL_ID_RE.test(id) ? { id } : {}), ...(ask ? { ask: true } : {}), ...(skilled ? { skill, brief: brief.slice(0, PROMPT_MAX) } : {}), prompt }
}

/** 围栏正文 → 作品卡:只认 `key: value` 行(name 必填,path 可选,未知键忽略);写坏的 → null(整块还回正文)。 */
export function parseCreationCard(lines: string[]): CreationCard | null {
  let name = ''
  let path = ''
  for (const line of lines) {
    if (!line.trim()) continue
    const m = HEADER.exec(line)
    if (!m) return null
    const k = m[1].toLowerCase()
    if (k === 'name') name = m[2].trim()
    else if (k === 'path') path = m[2].trim().replace(/^["'`]|["'`]$/g, '')
  }
  if (!name || name.length > CREATION_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) return null
  if (path.length > CREATION_PATH_MAX || /[\u0000-\u001f\u007f]/.test(path)) return null
  return path ? { name, path } : { name }
}

/** 围栏正文 → 审批行 id:认 `{"id":"…"}` JSON、`id: …` 行、或单独一行裸 id;别的 → null(整块还回正文)。 */
export function parseApprovalId(lines: string[]): string | null {
  const text = lines.join('\n').trim()
  if (!text) return null
  let id = ''
  if (text.startsWith('{')) {
    try { const o = JSON.parse(text); id = typeof o?.id === 'string' ? o.id : '' } catch { return null }
  } else {
    const m = /^\s*id\s*:\s*(\S+)\s*$/i.exec(text)
    id = m ? m[1] : text
  }
  return APPROVAL_ID_RE.test(id) ? id : null
}

/**
 * @param kinds 认哪几种围栏(缺省全部);不认的围栏按普通代码块留在正文。
 * @param todo 任务卡的 `todo:` 头是否生效(缺省否;只有收件箱里 Muse 自己的信才开,见 InboxBody)。
 * @param streaming 后面还可能有文本(还在流式打字,或这只是消息里靠前的一段)→ 没收口的围栏先藏起来
 *                  (否则用户会先看见一段裸代码块再看它消失);整条消息**已完成且这是最后一段**却没收口 =
 *                  模型写坏了,把内容**还回正文**,绝不吞用户看得见的字。
 */
export function splitSuggestions(
  raw: string,
  opts?: { streaming?: boolean; state?: SuggestState; kinds?: FenceKind[]; todo?: boolean },
): Suggestions {
  const kinds = opts?.kinds ?? DEFAULT_KINDS
  // 续读状态深拷贝 pending:调用方常把上一段的 state 存起来复用,这里就地 push 会污染它。
  const st: SuggestState = opts?.state ? { ...opts.state, pending: [...opts.state.pending] } : FRESH()
  const taken = { tasks: 0, creations: 0, ...opts?.state?.taken }
  st.taken = taken
  if (!st.fence && !raw.includes('forsion-suggest') && !raw.includes('forsion-task') && !raw.includes('forsion-approval') && !raw.includes('forsion-creation')) return { text: raw, items: [], tasks: [], approvals: [], creations: [], state: st } // 绝大多数消息走这条快路
  const body: string[] = []
  const items: string[] = []
  const tasks: TaskCard[] = []
  const approvals: string[] = []
  const creations: CreationCard[] = []

  const take = (line: string): void => {
    const s = line.replace(BULLET, '').trim()
    if (s.length >= MIN_LEN && s.length <= MAX_LEN && items.length < MAX_ITEMS) items.push(s)
  }
  /** 收口:芯片按行收;任务卡解析,写坏的卡连同真实的收口行原样还回正文(不吞字、不改写围栏)。 */
  const close = (closingLine: string): void => {
    if (st.kind === 'suggest') for (const l of st.pending.slice(1)) take(l)
    else if (st.kind === 'task') {
      const card = parseTaskCard(st.pending.slice(1), { todo: opts?.todo })
      if (card && (card.withdraw || taken.tasks < MAX_TASKS)) { tasks.push(card); if (!card.withdraw) taken.tasks += 1 } // 撤回标记不占卡数
      else body.push(...st.pending, closingLine) // 写坏的、或超过上限的:原样还回正文(Codex 09-11 P2:第三张不能凭空消失)
    } else if (st.kind === 'approval') {
      const id = parseApprovalId(st.pending.slice(1))
      if (id && approvals.includes(id)) { /* 同 id 重复:只渲染一张卡,围栏也不必还回 */ }
      else if (id && approvals.length < MAX_APPROVALS) approvals.push(id)
      else body.push(...st.pending, closingLine)
    } else if (st.kind === 'creation') {
      const card = parseCreationCard(st.pending.slice(1))
      if (card && taken.creations < MAX_CREATIONS) { creations.push(card); taken.creations += 1 }
      else body.push(...st.pending, closingLine)
    }
    st.pending = []
  }

  for (const line of raw.split('\n')) {
    const m = FENCE.exec(line)
    if (!st.fence) {
      // 反引号围栏的 info 不许含反引号;波浪线围栏无此限制(CommonMark)。
      if (m && (m[1][0] === '~' || !m[2].includes('`'))) {
        st.fence = m[1].length
        st.fenceChar = m[1][0] as '`' | '~'
        const kind: FenceKind | null = m[2] === 'forsion-suggest' ? 'suggest' : m[2] === 'forsion-task' ? 'task' : m[2] === 'forsion-approval' ? 'approval' : m[2] === 'forsion-creation' ? 'creation' : null
        st.kind = kind && kinds.includes(kind) ? kind : null
        if (st.kind) { st.pending = [line]; continue }
      }
      body.push(line)
      continue
    }
    // 围栏里:只有「同种字符 + 数量 ≥ 开栏数 + info 为空」才收口。异种/更短的只是内容。
    if (m && m[1][0] === st.fenceChar && m[1].length >= st.fence && !m[2]) {
      if (st.kind) close(line)
      else body.push(line)
      st.fence = 0
      st.fenceChar = ''
      st.kind = null
      continue
    }
    if (st.kind) st.pending.push(line)
    else body.push(line)
  }

  if (st.fence && st.kind && !opts?.streaming) {
    body.push(...st.pending) // 已完成却没收口 → 还回正文
    st.pending = []
    st.fence = 0
    st.fenceChar = ''
    st.kind = null
  }
  // 只削掉围栏留下的空行,不动行内缩进(4 空格缩进代码块的语义靠它)。
  return { text: body.join('\n').replace(/^\n+|\s+$/g, ''), items, tasks, approvals, creations, state: st }
}

/**
 * 整段读完后还停在没收口的围栏里时,返回能把它收口的那一行(同种字符、同长度),否则 ''。开 / 收栏规则与 splitSuggestions 同一条
 * (FENCE + 同种字符、数量 ≥ 开栏数、info 为空才收口);这里不走它的快路,光秃秃的 ``` 也要认。
 * 引擎补作品卡时用:原回复把开栏写在句尾(「…按钮。```forsion-creation」),下一行的 ``` 反倒开了一个空围栏,
 * 接在后面的卡会整块被吞进去,桌面照样看不到。
 */
export function unclosedFence(raw: string): string {
  let fence = 0
  let ch = ''
  for (const line of String(raw || '').split('\n')) {
    const m = FENCE.exec(line)
    if (!fence) {
      if (m && (m[1][0] === '~' || !m[2].includes('`'))) { fence = m[1].length; ch = m[1][0] }
      continue
    }
    if (m && m[1][0] === ch && m[1].length >= fence && !m[2]) { fence = 0; ch = '' }
  }
  return fence ? ch.repeat(fence) : ''
}
