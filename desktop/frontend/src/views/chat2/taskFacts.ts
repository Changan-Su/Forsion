/**
 * 任务概览的确定性投影:会话消息账本 → 事实视图模型。
 * 只归并已有事件(审批/询问/todo/展示文件/工具调用),不额外调模型生成摘要,
 * 也绝不回流进 agent 上下文 —— 依据《Forsion-Codex Claude 右侧卡片原型》§17.4 / §17.5。
 * 渲染在 TaskSummary.tsx。
 */
import { isMachineUserRow } from './machineRows'
import type { ApprovalRequest, DisplayFile, TodoItem, ToolEvent, UiMessage } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { citeEntryOf, citeHoverKey, citeIndexOf, type CiteIndex } from '../../../../../tangu-agent/src/contracts/citeSources'
import { isInflightTool } from '../../tangu/inflightTool'
import { isInterruptedRunError } from './continueTurn'

/** 一条「用过的来源」:agent 实际读到/搜到/取到的东西。用户给的附件不算(§7.4 两者不能混)。 */
export interface TaskSource {
  kind: 'file' | 'dir' | 'web' | 'search'
  /** 归并身份:文件/目录=路径,网页=URL,搜索=查询串。 */
  id: string
  /** 显示名:文件/目录=末段名,网页=域名(§7.4),搜索=查询串。 */
  label: string
  /** 命中次数 —— 同一来源访问多次只占一行,次数放这(§17.3)。 */
  hits: number
  /** web_search 这次搜到的结果(搜索来源编号):编号与正文一致(citeIndexOf),正文引用过的排前面;后来又读过的标 read。 */
  results?: TaskSourceResult[]
  /** web_fetch 读过的页:正文里的编号与悬停联动键(这一页被引用过才有号)。 */
  n?: number
  hoverKey?: string
}

/** 「来源」卡里挂在搜索词下面的一条结果。 */
export interface TaskSourceResult {
  key: string
  url: string
  /** 站点 · 标题;老会话没有标题 → 主机 + 路径。 */
  label: string
  /** 正文里的编号;正文没引用的没有。 */
  n?: number
  /** 也被 web_fetch 读过(并成这一行,不另出一行)。 */
  read: boolean
  /** 正文编号 ↔ 这一行的悬停联动键(citeHover)。 */
  hoverKey: string
}

const resultLabel = (url: string, title?: string, site?: string): string => {
  const host = site || hostOf(url)
  if (title) return `${host} · ${title}`
  try { const p = decodeURI(new URL(url).pathname).replace(/\/+$/, ''); return p ? `${host}${p}` : host } catch { return host }
}

/** 同一搜索词又搜了一次:新结果在前,旧结果里网址没重复的接在后面。 */
function mergeResults(next: TaskSourceResult[] | undefined, prev: TaskSourceResult[] | undefined): TaskSourceResult[] | undefined {
  if (!prev?.length) return next
  if (!next?.length) return prev
  const seen = new Set(next.map((r) => r.key))
  return [...next, ...prev.filter((r) => !seen.has(r.key))]
}

/** 一次 web_search 调用搜到的结果:正文引用过的按编号排前,其余照搜索顺序。 */
function resultsOf(idx: CiteIndex, callId: string): TaskSourceResult[] {
  const rows = idx.entries.filter((e) => e.searchCalls.includes(callId)).map((e): TaskSourceResult => ({
    key: e.key, url: e.url, label: resultLabel(e.url, e.src?.title, e.src?.site), n: e.n,
    read: e.fetchCalls.length > 0, hoverKey: citeHoverKey(idx.msgId, e.key),
  }))
  return rows.sort((a, b) => (a.n ?? Infinity) - (b.n ?? Infinity))
}

/** 哪些工具产出「来源」。写/改/执行类不算来源,它们是动作。 */
const SOURCE_KIND: Record<string, TaskSource['kind']> = {
  read_file: 'file', read_document: 'file', read_log: 'file', view_image: 'file',
  list_dir: 'dir', list_files: 'dir',
  search_files: 'search', glob_files: 'search', web_search: 'search',
  web_fetch: 'web',
}

/**
 * 哪些工具产出「产物」(写盘)。
 * ponytail: 只认参数里带路径的写工具。run_python / run_bash / pip_install 造出来的文件,
 * 参数里根本没有路径(是一段脚本),投影不出来 —— 要覆盖它们只能由引擎在工具前后对 cwd 做
 * 文件系统快照 diff,那是引擎侧的活,不是这层能补的。
 */
const WRITE_TOOLS = new Set(['write_file', 'edit_file', 'multi_edit'])
/** apply_patch 的目标路径藏在 patch 正文里。Delete 不算产物(文件已经没了)。 */
const PATCH_PATH_RE = /^\*\*\* (?:Add|Update) File: (.+)$/gm

const ABS_RE = /^([/~]|[A-Za-z]:[\\/])/
const lastSeg = (p: string): string => p.split(/[/\\]/).filter(Boolean).pop() || p
const hostOf = (u: string): string => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return u } }
/** 相对路径拼 cwd,统一成和 display_file 同一种形态,否则同一个文件会占两行。 */
const absolutize = (p: string, cwd?: string): string =>
  !cwd || ABS_RE.test(p) ? p : cwd.replace(/[/\\]+$/, '') + '/' + p

/** 已完成且未失败的调用才算数(§17.3):否则「尝试访问过」会被读成「已采信的资料」。断在半截的(结果未知)也不算。 */
const counts = (ev: ToolEvent): boolean => !!ev.done && !ev.isError && !isInflightTool(ev)

function argsOf(ev: ToolEvent): any {
  try { return ev.arguments ? JSON.parse(ev.arguments) : {} } catch { return null }
}

function sourceOf(ev: ToolEvent, cwd?: string): TaskSource | null {
  if (!counts(ev)) return null
  const kind = SOURCE_KIND[ev.name] || (ev.name.startsWith('browser_') ? 'web' : null)
  if (!kind) return null
  const a = argsOf(ev)
  if (!a) return null
  const raw = kind === 'web' ? a.url : kind === 'search' ? (a.query ?? a.pattern ?? a.glob) : a.path
  let id = typeof raw === 'string' ? raw.trim() : ''
  if (!id) return null
  if (kind === 'file' || kind === 'dir') id = absolutize(id, cwd)
  return { kind, id, label: kind === 'web' ? hostOf(id) : kind === 'search' ? id : lastSeg(id), hits: 1 }
}

/** 一次工具调用写出的文件路径(可能多个:apply_patch 一次改几份)。 */
function writesOf(ev: ToolEvent, cwd?: string): string[] {
  const write = WRITE_TOOLS.has(ev.name)
  if ((!write && ev.name !== 'apply_patch') || !counts(ev)) return []
  const a = argsOf(ev)
  if (!a) return []
  if (write) {
    const p = typeof a.path === 'string' ? a.path.trim() : ''
    return p ? [absolutize(p, cwd)] : []
  }
  const patch = typeof a.patch === 'string' ? a.patch : typeof a.input === 'string' ? a.input : ''
  return [...patch.matchAll(PATCH_PATH_RE)].map((m) => absolutize(m[1].trim(), cwd)).filter(Boolean)
}

export interface TaskFacts {
  /** 顶部主状态。等待用户永远压过「正在运行」(§17.10 验收:等待审批时不得显示为 Running)。
   *  stopped 单列一档:用户中途摁停不是成功完成,不许显示「已完成」。
   *  interrupted:不是用户按停、是退出 / 更新 / 引擎重启打断的(中断任务续跑方案 D1),不说成「已停止」暗示是用户停的。 */
  state: 'attention' | 'running' | 'error' | 'stopped' | 'interrupted' | 'done' | 'idle'
  /** 待处理的审批/询问。 */
  attention: { kind: 'approval' | 'inquiry'; text: string; table?: ApprovalRequest['table'] }[]
  /** 最新一版任务清单(todo 事件整单替换,故后来者覆盖)。 */
  todos: TodoItem[]
  /** 当前动作 = 最后一个未结束的工具调用;由渲染层转成「动词 + 对象」。跑完即无。 */
  action: ToolEvent | null
  /** 来源:agent 读过的文件/目录、搜过的查询、取过的网页,按身份归并;**最近使用的在最前**。 */
  sources: TaskSource[]
  /** 产物:agent 展示的文件(display_file/生图)+ 写盘工具改过的文件,按 path‖name 归并
   *  (§17.3 身份优先于显示文本);同 sources,**最近产出的在最前**。
   *  脚本(run_python/run_bash)造的文件覆盖不到,见 WRITE_TOOLS。 */
  outputs: DisplayFile[]
  /** 本轮起点(最后一条用户消息),用于「已运行」。 */
  startedAt: number | null
  /** 最近一条助手消息的错误;它成功了就清空(最新状态覆盖)。null=没失败,''=失败但没给原因。 */
  error: string | null
}

/** cwd:把工具参数里的相对路径拼成绝对路径,好跟 display_file 的形态归并成一行。
 *  只该在 host 会话传 —— 沙箱会话的路径本来就是工作区相对路径,拼上本机 cwd 反而错。 */
export function summarizeTask(messages: UiMessage[], running: boolean, cwd?: string): TaskFacts {
  const attention: TaskFacts['attention'] = []
  const sources = new Map<string, TaskSource>()
  const outputs = new Map<string, DisplayFile>()
  let todos: TodoItem[] = []
  let action: ToolEvent | null = null
  let startedAt: number | null = null
  let error: string | null = null
  let stopped = false
  let interrupted = false

  for (const m of messages) {
    const cites = m.role === 'assistant' ? citeIndexOf(m) : null
    // 新一轮开始:上一轮摁停留下的「未结束」工具不属于这一轮,必须清掉,
    // 否则新 run 刚起步(还没发工具)时会把上一轮那个残留动作重新显示成「正在做」。
    // 清单同理只看这一轮:这一轮没写清单,右栏「进度」不挂上一轮那份(插话切段时清单随新段走,见 tanguSlice turn_boundary;续跑 / 回执这类机器行不算新一轮)
    if (m.role === 'user') { startedAt = m.timestamp; action = null; if (!isMachineUserRow(m.content || '')) todos = [] }
    for (const a of m.approvals || []) if (a.status === 'pending') attention.push({ kind: 'approval', text: a.name, ...(a.table ? { table: a.table } : {}) })
    for (const q of m.inquiries || []) if (q.status === 'pending') attention.push({ kind: 'inquiry', text: q.question })
    // 判存在而非判长度:`todo_write([])` 是合法的「清空清单」,用 ?.length 会把它当没发生、继续显示旧计划。
    if (m.todos) todos = m.todos
    // 同一路径重新登记 = 又产出了一次:值取新的,位置挪到队尾(和 sources 同一套 LRU)。
    for (const f of m.displayFiles || []) { const k = f.path || f.name; outputs.delete(k); outputs.set(k, f) }
    for (const ev of m.toolEvents || []) {
      if (!ev.done) action = ev
      // 写盘产物:display_file 那条(带 mime/dataUrl)更权威,已经登记过就只挪位置、不覆盖值。
      for (const p of writesOf(ev, cwd)) {
        const prev = outputs.get(p)
        outputs.delete(p)
        outputs.set(p, prev || { name: lastSeg(p), path: p })
      }
      const src = sourceOf(ev, cwd)
      if (!src) continue
      // 搜索来源编号:搜索词下挂这次的结果;读过的页带上正文编号。同一行再次命中时换成最近那一次的
      if (cites && ev.name === 'web_search') src.results = resultsOf(cites, ev.id)
      if (cites && ev.name === 'web_fetch') {
        const e = citeEntryOf(cites, src.id)
        if (e) { src.n = e.n; src.hoverKey = citeHoverKey(cites.msgId, e.key) }
      }
      const key = `${src.kind}:${src.id}`
      const cur = sources.get(key)
      // 再次命中 = 又用了一次:先 delete 再 set,把它重新排到 Map 队尾(下面整体倒序 → 顶回最上面)。
      if (cur) {
        cur.hits++
        // 同一搜索词再搜:这次的结果在前,之前那几轮的(别处已引用、编号照旧)接在后面,不丢
        if (src.kind === 'search') cur.results = mergeResults(src.results, cur.results)
        if (src.kind === 'web') { cur.n = src.n; cur.hoverKey = src.hoverKey }
        sources.delete(key)
      }
      sources.set(key, cur || src)
    }
    if (m.role === 'assistant') {
      error = m.status === 'error' ? (m.error || '') : null
      stopped = m.status === 'stopped'
      interrupted = stopped && isInterruptedRunError(m.error)
    }
  }

  // 搜索结果在同一条回答里又被 web_fetch 读过:并进结果那一行(已标「读过」),读网页那行不再单出。
  // 按悬停键认 = 同一条回答 + 编号表里同一条(跳转前后的网址都已并好);别的回答里读的那页各有各的号,照旧单出一行
  const webRows = new Map<string, string>()
  for (const [k, sc] of sources) if (sc.kind === 'web' && sc.hoverKey) webRows.set(sc.hoverKey, k)
  if (webRows.size) {
    for (const sc of [...sources.values()]) {
      for (const r of sc.results || []) {
        const row = webRows.get(r.hoverKey)
        if (row && sources.get(row)?.kind === 'web') { r.read = true; sources.delete(row) }
      }
    }
  }

  return {
    // error 判存在而非判真值:失败但没带原因时 error='',用 `error ?` 会把它误判成成功。
    state: attention.length ? 'attention'
      : running ? 'running'
      : error !== null ? 'error'
      : interrupted ? 'interrupted'
      : stopped ? 'stopped'
      : messages.length ? 'done' : 'idle',
    attention,
    todos,
    // 停止/失败后残留的未结束工具不是「正在做」,不许继续显示成当前动作。
    action: running ? action : null,
    // Map 是「最近使用在队尾」,倒过来给渲染层 —— 顶上永远是刚用过的那个(CAP 截断也先保它)。
    sources: [...sources.values()].reverse(),
    outputs: [...outputs.values()].reverse(),
    startedAt,
    error,
  }
}

/** 有对话就出现(§17.2:宽屏默认固定显示;「有事实才出现」是分区级规则,不是整块面板级)。
 *  空会话(idle=一条消息都没有)不出——那会儿没有任何状态可报。 */
export const hasFacts = (f: TaskFacts): boolean => f.state !== 'idle'
