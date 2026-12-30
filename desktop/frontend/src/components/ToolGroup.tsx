/**
 * 回答里的「过程行」(10-17 用户选定,方案页 docs/ToBeImproved/借鉴Claude设计系统方案_2026-10-17/ 的 A;
 * 11-28 起按段落排,见文件后半的 segmentSteps):
 * 思考 + 一串连续的工具调用收成一行,不垫底、不画完成勾。
 * 折叠时:思考中→这一段思考的小标题(模型给了才有),没有就「思考中」;运行中→当前那一步「<动作> <目标>… · 第 N 步」,跑命令时模型写了说明就显示说明;完成→「思考 N 秒 · 编辑 3 文件 · 运行 6 命令」。
 * 两步之间的空档不退回汇总,换字的节奏在 tangu/calmLine.ts。
 * 展开:竖排步骤(图标列 + 步骤间细线),思考原文在第一步下;每个调用一行(动作 + 目标 + 可选 +增/-删),可再展开看参数/结果。
 * 复用 .tool-card-body/.label 样式;+增/-删 best-effort(算不出就只显目标)。
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { diffLines } from 'diff'
import { ChevronRight, ChevronDown, XCircle, PauseCircle, CircleHelp, Lightbulb, FilePlus2, Pencil, Terminal, FileText, FileSearch, Images, Search, Globe, Wrench, MessagesSquare, Split, type LucideIcon } from 'lucide-react'
import { AnimatedCollapse } from './AnimatedUI'
import { DiffView } from './DiffView'
import { toolDiffText } from './toolDiff'
import { registerMessages, translateFor, useI18n } from '../i18n'
import type { ApprovalRequest, ToolEvent } from '../../../../tangu-agent/src/contracts/clientTypes'
import { parseComputerUseUnavailable } from '../../../../tangu-agent/src/contracts/agentEngine'
import { isUserRejectedToolResult } from '../../../../tangu-agent/src/contracts/toolRejection'
import { ImageGenerationLoader } from '../views/chat2/ImageGenerationLoader'
import { MaskTag, MaskedText, collectMasked, type MaskedValue } from './MaskedValues'
import { isSelfWriteReceipt } from '../services/selfUpdates'
import '../tangu/messages' // Tangu 自己的文案片段(核心插件化 2c)
import { kickToolOwners, useEngineTools, useToolLabelOf, type HostToolLabel, type ToolLabelPhase } from '../amadeus/plugins/toolResultCards'
import { useAppIcon } from './appRefs'
import { DelegateModel, delegateTarget } from './DelegateModel'
import { inflightOf, inflightTextKey } from '../tangu/inflightTool'
import { extractStreamingString } from '../stores/deskPlan'
import { useCalmLine, type LineCandidate } from '../tangu/calmLine'

registerMessages({
  // 过程分段(11-28):看图那一段的摘要;段太多时中间折起来的那一行
  'tool.sum.viewedImages': { zh: '看了 {n} 张图', en: 'Viewed {n} image(s)' },
  'tool.seg.more': { zh: '另外 {n} 段', en: '{n} more steps' },
  'tool.parked.waiting': { zh: '已挂起，等你批准。Agent 先做别的，拍板后结果会补在这里。', en: 'Parked until you approve it. The agent carries on meanwhile; the result lands here once you decide.' },
  'tool.parked.past': { zh: '当时挂起等你批准，结局见后面的审批结果。', en: 'This call was parked for your approval; see the approval result further down.' },
  'tool.parked.askPast': { zh: '当时挂起等你回答，Agent 没停下来；答案见后面那一行。', en: 'This question was parked while the agent kept going; see your answer further down.' },
  // 断在半截的调用(引擎停在这一步,中断任务续跑方案 B 6.3 三分法):灰色一步,不算成功也不算报错
  'tool.inflight.label': { zh: '被打断', en: 'Interrupted' },
  'tool.inflight.notRun': { zh: '没有执行：引擎在这一步开始前停了。', en: 'Not run: the engine stopped before this step started.' },
  'tool.inflight.readCut': { zh: '被打断：引擎在这一步做完前停了。这一步只读取，不改动任何东西。', en: 'Interrupted: the engine stopped before this step finished. It only reads and changes nothing.' },
  'tool.inflight.unknown': { zh: '结果未知：这一步执行到一半引擎停了，可能已经部分或全部生效。', en: 'Outcome unknown: the engine stopped while this step was running. It may have partly or fully taken effect.' },
  // 折叠头里的那一段:被打断的步不算进「写入 N 文件」这类完成计数,单独说(评审 #9)
  'tool.sum.interrupted': { zh: '{n} 步被打断', en: '{n} interrupted' },
  // 折叠头里出错的那几步(11-23):后来同一个目标又做成了 = 重试;你自己拒绝的、插话时没来得及跑的各说各的,都不算失败;
  // 只有最后仍没做成的才写「N 个失败」并挂红叉
  'tool.sum.retried': { zh: '重试 {n} 次', en: 'Retried {n}×' },
  'tool.sum.rejected': { zh: '已拒绝 {n}', en: '{n} rejected' },
  'tool.sum.skipped': { zh: '已跳过 {n}', en: '{n} skipped' },
  'tool.sum.failed': { zh: '{n} 个失败', en: '{n} failed' },
  // 过程行尾的短状态字(和展开后的整句同一个三分法)
  'tool.inflight.short.notRun': { zh: '没执行', en: 'Not run' },
  'tool.inflight.short.readCut': { zh: '被打断', en: 'Interrupted' },
  'tool.inflight.short.unknown': { zh: '结果未知', en: 'Outcome unknown' },
  // 展开后:断在半截的那一步原本打算做的改动(不是已经写进去的)
  'tool.inflight.intended': { zh: '打算做的改动', en: 'Intended change' },
  // 不写「在输入框上方」:紧挨着的指路行 / 计划卡 / 团队 work 行已经说了在哪答,这里再写一遍是重复
  'tool.waitingYou': { zh: '等你回复', en: 'Waiting for your reply' },
  'tool.verb.readComputerHistory': { zh: '读取电脑历史', en: 'Read computer history' },
  'tool.verb.gitStatus': { zh: '查看 Git 状况', en: 'Checked Git status' },
  'tool.verb.gitCommit': { zh: '提交', en: 'Committed' },
  'tool.verb.gitPush': { zh: '推送', en: 'Pushed' },
  'tool.verb.gitPublish': { zh: '发布到 Forsion Git', en: 'Publish to Forsion Git' },
  'tool.verb.gitPull': { zh: '拉取', en: 'Pulled' },
  'tool.thought': { zh: '思考过程', en: 'Thought process' },
  'tool.thinkingNow': { zh: '思考中', en: 'Thinking' },
  'tool.thoughtSec': { zh: '思考 {n} 秒', en: 'Thought for {n}s' },
  'tool.thoughtMin': { zh: '思考 {m} 分 {s} 秒', en: 'Thought for {m}m {s}s' },
  'tool.step': { zh: '第 {n} 步', en: 'Step {n}' },
  // 「N 个工具」读着像「一共只用了 N 个工具」;这里数的是调用次数(和英文 calls 同一口径)
  'tool.sumN': { zh: '{n} 步', en: '{n} tool calls' },
  'tool.verb.session': { zh: '子会话', en: 'Sub-session' },
  'tool.verb.delegate': { zh: '子代理', en: 'Subagent' },
  'tool.sum.sessions': { zh: '开了 {n} 个子会话', en: 'Started {n} sub-session(s)' },
  // hand_off_task(11-08「另起话题」):把手头没做完的活挪进一个新会话接着做。摘要就是这一句(一轮里只会挪一次,不报个数)
  'tool.verb.handoff': { zh: '挪到子会话', en: 'Moved to a new session' },
  'tool.sum.handoff': { zh: '把手头的活挪到了子会话', en: 'Moved the unfinished task to a new session' },
  // 交给外部引擎的电脑控制没跑(模型看不见图 / 说不清):模型收到的是英文原话,这一行按界面语言写
  'tool.cuUnavailable.noImage': {
    zh: '没有执行：这个 Agent 现在用的模型看不见图，电脑控制要用能看图的模型。可以在输入框里换一个能看图的模型。',
    en: 'Not run: the model this agent is using can’t see images, and computer control needs one that can. You can switch to a model that sees images in the chat box.',
  },
  'tool.cuUnavailable.unknown': {
    zh: '没有执行：没能确认这个 Agent 现在用的模型能看图（比如引擎刚好没在跑），电脑控制只在确认能看图时才跑。',
    en: 'Not run: Forsion couldn’t confirm that the model this agent is using can see images (the engine may not have been running), and computer control only runs when it can.',
  },
  'tool.computerHistory.notSaved': {
    zh: '电脑历史摘录已交给模型，不会保存在对话记录里。',
    en: 'The computer history excerpt was passed to the model and isn’t saved in the conversation.',
  },
})

/**
 * 电脑历史:引擎只把占位句落库、也只把它推给渲染层(capabilities.persistPlaceholder;全文只进那一轮的模型上下文),
 * 那句英文不给人看 —— 成功结果一律换成本地化说明。认工具名不认占位原文(引擎可以改措辞);出错结果照原样显示(那是真原因)。
 */
const COMPUTER_HISTORY_TOOL = 'read_computer_history'
export function toolResultText(ev: ToolEvent, t: (key: string) => string): string {
  if (ev.name === COMPUTER_HISTORY_TOOL && !ev.isError) return t('tool.computerHistory.notSaved')
  const cu = ev.isError ? parseComputerUseUnavailable(ev.result) : null
  if (cu) return t(cu === 'no-image-input' ? 'tool.cuUnavailable.noImage' : 'tool.cuUnavailable.unknown')
  return ev.result || t('tool.empty')
}

/** 这两个工具就是「问你」本身:调用挂着 = 在等你在托盘里答,不是在跑,别用流光装忙。 */
const ASKS_YOU = new Set(['ask_user', 'exit_plan_mode'])

type Kind = 'write' | 'edit' | 'run' | 'read' | 'search' | 'browse' | 'session' | 'handoff' | 'other'
/** verbKey 空时 label 是现成的人话名字(MCP / 插件工具);两个都没有就退回原工具名。unowned = 插件名单里还没认出主人。 */
interface Desc { kind: Kind; verbKey: string; label?: string; unowned?: boolean; target: string; adds?: number; dels?: number; isFile: boolean
  /** 写 / 改到的文件全路径:摘要按文件数算(同一个文件改三次只算一个),不按调用数。 */
  file?: string
  /** 模型给这条命令写的一句说明。只用在「正在做」那一行;展开后的每一行和审批卡一律显示命令原文。 */
  note?: string
  /** 一次改了好几个文件(apply_patch):全部路径,摘要按它们算。 */
  files?: string[]
  /** label 是插件 describe 给的整句(ctx.registerToolLabel):不拼目标、不加插件名。 */
  sentence?: boolean
  /** 句子带的应用图标(bundle id);取不到图标时照旧用类别图标。 */
  appBundleId?: string }

/** 过程行里的动作名:内置工具走词条,MCP / 插件工具走人话名字,都取不到就是原名(不猜)。 */
export function toolVerb(d: Desc, ev: ToolEvent, t: (key: string) => string): string {
  return d.verbKey ? t(d.verbKey) : d.label || ev.name
}
const words = (s: string): string => s.replace(/[_-]+/g, ' ').trim()
/** 参数里第一个非空字符串(过程行的目标);取不到就是参数 JSON 的前 60 个字。 */
function firstString(a: any, raw: string | undefined): string {
  if (a && typeof a === 'object') for (const v of Object.values(a)) if (typeof v === 'string' && v.trim()) return v.split('\n')[0]
  return (raw || '').slice(0, 60)
}

/** 行数(末尾空行不计)。 */
function lineCount(s: string): number {
  if (!s) return 0
  const n = s.split('\n').length
  return s.endsWith('\n') ? n - 1 : n
}
/** 一次替换的真增减:按行比 old / new(只改了一行里几个字 = +1 −1,不是两段各自的行数)。太长就退回各数各的。 */
export function editStat(oldS: string, newS: string): { adds: number; dels: number } {
  // 逐行比是 O((N+M)·D),整段改写的大片段在渲染里同步算会卡(describeTool 每次渲染都调):
  // 行数大了就退回各数各的(只是过程行的估数,真增减看回执,那份是引擎算的)
  if (oldS.length + newS.length > 200_000 || lineCount(oldS) + lineCount(newS) > 800) return { adds: lineCount(newS), dels: lineCount(oldS) }
  // 片段末尾没有换行时补一个:「x」→「x\ny」是加了一行,不是删一行加两行
  const nl = (x: string): string => (x && !x.endsWith('\n') ? x + '\n' : x)
  let adds = 0, dels = 0
  for (const part of diffLines(nl(oldS), nl(newS))) {
    const n = part.count ?? lineCount(part.value)
    if (part.added) adds += n
    else if (part.removed) dels += n
  }
  return { adds, dels }
}
/** 统一 diff 文本里的 +增/-删 行数(忽略 +++/--- 文件头)。 */
function diffStat(patch: string): { adds: number; dels: number } {
  let adds = 0, dels = 0
  for (const ln of patch.split('\n')) {
    if (/^\+(?!\+\+)/.test(ln)) adds++
    else if (/^-(?!--)/.test(ln)) dels++
  }
  return { adds, dels }
}
const baseName = (p: string): string => p.split(/[/\\]/).filter(Boolean).pop() || p

/** apply_patch 里动到的全部文件(Codex 式 `*** Update File:` 与 git 式 `+++ b/…`;/dev/null 不算)。 */
function patchPaths(patch: string): string[] {
  const out = new Set<string>()
  for (const m of patch.matchAll(/^(?:\*\*\* (?:Update|Add|Delete) File: |\+\+\+ (?:b\/)?)(.+)$/gm)) {
    const p = m[1].trim()
    if (p && p !== '/dev/null') out.add(p)
  }
  return [...out]
}

/** 过程行摘要里「写入 N 文件 · 编辑 M 文件」的 N / M:按不同文件数,先写后改的同一个文件只算在写入里。导出给单测。 */
export function countFiles(descs: readonly Pick<Desc, 'kind' | 'file' | 'files'>[]): { write: number; edit: number } {
  const wrote = new Set<string>(), edited = new Set<string>()
  let w = 0, e = 0
  for (const d of descs) {
    const paths = d.files?.length ? d.files : d.file ? [d.file] : []
    if (d.kind === 'write') { if (paths.length) for (const p of paths) wrote.add(p); else w++ }
    else if (d.kind === 'edit') { if (paths.length) for (const p of paths) edited.add(p); else e++ }
  }
  for (const f of wrote) edited.delete(f)
  return { write: wrote.size + w, edit: edited.size + e }
}

/** 折叠头里一步的结局。ok = 做成了或还在路上(在跑 / 挂起等批准照旧进计数);其余都不进「编辑 N 文件」这类计数:
 *  cut 断在半截 · skipped 插话时没来得及跑 · rejected 你拒绝的 · retried 失败了但后面同一个目标又做成了 · failed 最后仍没做成。 */
export type StepOutcome = 'ok' | 'cut' | 'skipped' | 'rejected' | 'retried' | 'failed'

/**
 * 插话打断生成时没来得及跑的调用:桌面在 turn_boundary 收尾时自己补上 appstore.steerDiscardedCall 那句(当时的界面语言),
 * 只在这次的内存里,不落库。认法:引擎从没开始过它(没有 startedAt)+ 结果正好是那句话的中文或英文原文。
 * 这是认句子(集中在这一处);结构化的记号要在写那句话的 tanguSlice 里给调用补一个字段,另行跟进。
 */
const STEER_DISCARDED_KEY = 'appstore.steerDiscardedCall'
export function isSteerDiscarded(ev: Pick<ToolEvent, 'isError' | 'startedAt' | 'result'>): boolean {
  if (!ev.isError || ev.startedAt != null || !ev.result) return false
  return ev.result === translateFor('zh', STEER_DISCARDED_KEY) || ev.result === translateFor('en', STEER_DISCARDED_KEY)
}

const SEARCH_TOOLS = new Set(['grep', 'search_files', 'glob_files', 'web_search', 'image_search'])
/** 判「同一个目标」用的键(导出给单测):宁可认不出重试(照旧挂红叉),也不把另一件事的成功记成这次失败的重试。
 *  文件类按完整路径(apply_patch 按动到的全部文件,含改名的目标)、命令按整条命令 + 工作目录、搜索按整段参数(词 + 范围);
 *  认不出目标的按整段参数。不用过程行的 target:那只是文件名 / 命令第一行,不同目录的同名文件会被当成一个。 */
export function retryTarget(ev: Pick<ToolEvent, 'name' | 'arguments'>): string {
  const raw = ev.arguments || ''
  let a: any
  try { a = raw ? JSON.parse(raw) : {} } catch { return raw }
  if (!a || typeof a !== 'object' || SEARCH_TOOLS.has(ev.name)) return raw
  if (ev.name === 'apply_patch') {
    const patch = String(a.patch ?? a.input ?? a.diff ?? raw)
    const moved = [...patch.matchAll(/^\*\*\* Move to: (.+)$/gm)].map((m) => `→${m[1].trim()}`)
    return [...patchPaths(patch), ...moved].sort().join('\n') || raw
  }
  if (typeof a.path === 'string' && a.path) return `path:${a.path}`
  const cmd = [a.command, a.cmd, a.code].find((v) => typeof v === 'string' && v)
  if (cmd) return `cmd:${typeof a.cwd === 'string' ? a.cwd : ''}\n${cmd}`
  for (const k of ['url', 'file']) if (typeof a[k] === 'string' && a[k]) return `${k}:${a[k]}`
  if (typeof a.from === 'string' || typeof a.to === 'string') return `${a.from ?? ''}→${a.to ?? ''}`
  return raw
}

/** 一组调用逐个归类(按先后;「重试」只看同一组里后面的调用:同一个工具、同一个目标、真做成了)。导出给单测。 */
export function stepOutcomes(events: readonly ToolEvent[], running: boolean): StepOutcome[] {
  // 断在半截的占位只在这条回答已不在跑时算(与 ToolRow 同一口径):接上在跑的 run 时它会被回放的真事件换掉
  const cut = (e: ToolEvent): boolean => !running && !!inflightOf(e)
  const madeIt = (e: ToolEvent): boolean => e.done && !e.isError && !e.parked && !cut(e)
  // 参数只在真有待判的失败时才解析(多数组没有失败)
  const keys: Array<string | undefined> = []
  const keyAt = (i: number): string => (keys[i] ??= retryTarget(events[i]))
  return events.map((e, i) => {
    if (cut(e)) return 'cut'
    if (!e.done || !e.isError) return 'ok'
    if (isSteerDiscarded(e)) return 'skipped'
    if (isUserRejectedToolResult(e.result)) return 'rejected'
    for (let j = i + 1; j < events.length; j++) {
      if (events[j].name === e.name && madeIt(events[j]) && keyAt(j) === keyAt(i)) return 'retried'
    }
    return 'failed'
  })
}

/** 摘要的一段:note 是灰字附注(重试 / 已拒绝 / 已跳过 / 被打断),不跟主色。 */
type SumPart = { text: string; note?: boolean }
const SumParts: React.FC<{ parts: SumPart[] }> = ({ parts }) => (
  <>{parts.map((p, i) => <React.Fragment key={i}>{i ? ' · ' : ''}{p.note ? <span className="tool-group-note">{p.text}</span> : p.text}</React.Fragment>)}</>
)

/** 参数还在流、JSON 没闭合时先认出已经写完整的那几个字段:路径半截不认(「写入 核」会一个字一个字地变)。
 *  只看开头一段:path / user_note 都排在正文前面,正文再长也不用每次渲染从头扫。 */
const STREAM_HEAD = 4000
function streamedArgs(ev: ToolEvent): Record<string, string> {
  const head = (ev.arguments || '').slice(0, STREAM_HEAD)
  const out: Record<string, string> = {}
  for (const k of ev.name === 'run_bash' ? ['user_note'] : ['path']) {
    const v = extractStreamingString(head, k)
    if (v?.done) out[k] = v.value
  }
  return out
}
/** 流到一半的 apply_patch:只认已经换行的那几行,文件名才是完整的。 */
function streamedPatch(raw: string): string {
  const head = raw.slice(0, STREAM_HEAD)
  const text = ['patch', 'input', 'diff'].map((k) => extractStreamingString(head, k)).find(Boolean)?.value ?? head
  return text.slice(0, text.lastIndexOf('\n') + 1)
}
const TABLE_VERB: Record<string, string> = { amadeus_add_rows: 'tool.verb.addedRows', amadeus_edit_rows: 'tool.verb.editedRows', amadeus_delete_rows: 'tool.verb.deletedRows' }
const tableName = (v: unknown): string => baseName(typeof v === 'string' ? v : '').replace(/\.db$/i, '')
const oneLine = (v: unknown): string | undefined => (typeof v === 'string' ? v.trim().split('\n')[0].replace(/[\s.。…]+$/, '') : '') || undefined

/** 把一次工具调用描述成「动作 + 目标(+增/-删)」,供分组摘要与逐行展示。
 *  pluginName:工具名 → 所属插件的显示名(ToolGroup 从引擎插件名单里取;不给 = 插件工具照原名)。
 *  labelOf:插件给自家工具写的整句(ctx.registerToolLabel);只问内置工具以外的(default 分支),给不出就照旧写法。 */
export function describeTool(ev: ToolEvent, pluginName?: (tool: string) => string | undefined, labelOf?: (ev: ToolEvent) => HostToolLabel | undefined): Desc {
  let a: any = {}
  let cut = false
  try { a = ev.arguments ? JSON.parse(ev.arguments) : {} } catch { cut = !ev.done; if (cut) a = streamedArgs(ev) }
  const path = typeof a.path === 'string' ? a.path : ''
  switch (ev.name) {
    case 'write_file':
      return { kind: 'write', verbKey: 'tool.verb.wrote', target: baseName(path), adds: lineCount(String(a.content ?? '')), dels: 0, isFile: true, file: path || undefined }
    case 'edit_file':
      return { kind: 'edit', verbKey: 'tool.verb.edited', target: baseName(path), ...editStat(String(a.old_string ?? ''), String(a.new_string ?? '')), isFile: true, file: path || undefined }
    case 'multi_edit': {
      let adds = 0, dels = 0
      if (Array.isArray(a.edits)) for (const e of a.edits) { const d = editStat(String(e?.old_string ?? ''), String(e?.new_string ?? '')); adds += d.adds; dels += d.dels }
      return { kind: 'edit', verbKey: 'tool.verb.edited', target: baseName(path), adds, dels, isFile: true, file: path || undefined }
    }
    case 'apply_patch': {
      const patch = cut ? streamedPatch(ev.arguments || '') : String(a.patch ?? a.input ?? a.diff ?? ev.arguments ?? '')
      const { adds, dels } = cut ? { adds: 0, dels: 0 } : diffStat(patch)
      const m = patch.match(/(?:\*\*\* (?:Update|Add|Delete) File: |\+\+\+ |--- )([^\n]+)/)
      return { kind: 'edit', verbKey: 'tool.verb.edited', target: m ? baseName(m[1].trim()) : 'patch', adds, dels, isFile: true, file: m ? m[1].trim() : undefined, files: patchPaths(patch) }
    }
    case 'run_bash': case 'run_background':
      return { kind: 'run', verbKey: 'tool.verb.ran', target: String(a.command ?? a.cmd ?? '').split('\n')[0], note: oneLine(a.user_note), isFile: false }
    case 'run_python':
      return { kind: 'run', verbKey: 'tool.verb.ran', target: 'python: ' + String(a.code ?? '').split('\n')[0], isFile: false }
    case 'read_file': case 'read_document': case 'read_log': case 'view_image': case 'display_file':
      return { kind: 'read', verbKey: 'tool.verb.read', target: baseName(path || String(a.name ?? a.file ?? '')), isFile: true }
    case 'intelligent_ui':
      return { kind: 'other', verbKey: 'tool.verb.sketched', target: 'Intelligent UI', isFile: false }
    case 'intelligent_ui_html':
    case 'sketch': // 10-20 之前的名字
      return { kind: 'other', verbKey: 'tool.verb.sketched', target: String(a.title ?? '') || 'Intelligent UI', isFile: false }
    case 'desk_present': {
      const views = Array.isArray(a.views) ? a.views : []
      const names = views.map((v: any) => baseName(String(v?.path || ''))).filter(Boolean).join(', ')
      return { kind: 'read', verbKey: 'tool.verb.presented', target: names || 'Agent Desk', isFile: true }
    }
    // 跨平台文件操作(引擎 tools/hostFileOps.ts):挪 / 复制写成「原名 → 新名」,删除默认进 Forsion 回收站
    case 'move_path': case 'copy_path':
      return { kind: 'edit', verbKey: ev.name === 'move_path' ? 'tool.verb.moved' : 'tool.verb.copied', target: `${baseName(String(a.from ?? ''))} → ${baseName(String(a.to ?? ''))}`, isFile: true }
    case 'delete_path':
      return { kind: 'edit', verbKey: 'tool.verb.deleted', target: baseName(path), isFile: true, file: path || undefined }
    case 'open_path':
      return { kind: 'other', verbKey: 'tool.verb.opened', target: baseName(path), isFile: true }
    case 'list_dir': case 'list_files':
      return { kind: 'read', verbKey: 'tool.verb.listed', target: baseName(path || '.'), isFile: true }
    case 'search_files': case 'glob_files':
      return { kind: 'search', verbKey: 'tool.verb.searched', target: String(a.query ?? a.pattern ?? a.glob ?? ''), isFile: false }
    case 'grep':
      return { kind: 'search', verbKey: 'tool.verb.searched', target: String(a.pattern ?? a.query ?? ''), isFile: false }
    case 'start_session':
      return { kind: 'session', verbKey: 'tool.verb.session', target: String(a.title ?? ''), isFile: false }
    case 'delegate':
      return { kind: 'other', verbKey: 'tool.verb.delegate', target: delegateTarget(a), isFile: false }
    case 'hand_off_task':
      return { kind: 'handoff', verbKey: 'tool.verb.handoff', target: String(a.title ?? ''), isFile: false }
    case 'web_search': case 'image_search':
      return { kind: 'search', verbKey: 'tool.verb.searched', target: String(a.query ?? ''), isFile: false }
    case 'web_fetch':
      return { kind: 'browse', verbKey: 'tool.verb.browsed', target: String(a.url ?? ''), isFile: false }
    // 当前项目的 git(tangu-agent tools/builtin/git.ts):提交那行带信息首行,推送那行带「只推这一次」的远端名
    case 'git_status':
      return { kind: 'read', verbKey: 'tool.verb.gitStatus', target: '', isFile: false }
    case 'git_commit':
      return { kind: 'run', verbKey: 'tool.verb.gitCommit', target: String(a.message ?? '').split('\n')[0], isFile: false }
    case 'git_push':
      return { kind: 'run', verbKey: 'tool.verb.gitPush', target: typeof a.remote === 'string' ? a.remote : '', isFile: false }
    case 'git_pull':
      return { kind: 'run', verbKey: 'tool.verb.gitPull', target: '', isFile: false }
    case 'git_publish':
      return { kind: 'run', verbKey: 'tool.verb.gitPublish', target: typeof a.name === 'string' ? a.name : '', isFile: false }
    // 多维表(引擎 tools/builtin/tables.ts)
    case 'amadeus_list_tables':
      return { kind: 'search', verbKey: 'tool.verb.listedTables', target: a.table ? tableName(a.table) : String(a.query ?? ''), isFile: false }
    case 'amadeus_create_table':
      return { kind: 'other', verbKey: 'tool.verb.createdTable', target: tableName(a.name), isFile: false }
    case 'amadeus_change_table':
      return { kind: 'other', verbKey: 'tool.verb.changedTable', target: tableName(a.table), isFile: false }
    case 'amadeus_query_table':
      return { kind: 'search', verbKey: 'tool.verb.queriedTable', target: tableName(a.table), isFile: false }
    case 'amadeus_add_rows': case 'amadeus_edit_rows': case 'amadeus_delete_rows':
      return { kind: 'other', verbKey: TABLE_VERB[ev.name], target: tableName(a.table), isFile: false }
    case COMPUTER_HISTORY_TOOL:
      return { kind: 'read', verbKey: 'tool.verb.readComputerHistory', target: String(a.query ?? a.app ?? ''), isFile: false }
    default: {
      // 插件给自家工具写了整句(只认本捆绑包引擎半身名下的工具):整句照用,不拼插件名、不跟参数原文
      const lab = labelOf?.(ev)
      // kind 与有没有句子无关(折叠时不给看不见的行求句子,汇总计数不能因此变)
      if (lab) return { kind: ev.name.startsWith('browser_') ? 'browse' : 'other', verbKey: '', label: lab.text, sentence: true, ...(lab.appBundleId ? { appBundleId: lab.appBundleId } : {}), target: '', isFile: false }
      if (ev.name.startsWith('browser_')) return { kind: 'browse', verbKey: 'tool.verb.browsed', target: String(a.url ?? a.text ?? ev.name.replace('browser_', '')), isFile: false }
      const target = typeof a.command === 'string' ? a.command : typeof a.path === 'string' ? a.path : typeof a.query === 'string' ? a.query : firstString(a, ev.arguments)
      // mcp__github__search_issues → 「Github · search issues」:服务名首字母大写,不另猜品牌写法
      const mcp = /^mcp__(.+?)__(.+)$/.exec(ev.name)
      if (mcp) return { kind: 'other', verbKey: '', label: `${mcp[1].charAt(0).toUpperCase()}${words(mcp[1]).slice(1)} · ${words(mcp[2])}`, target, isFile: false }
      // 插件工具:插件显示名 + 工具名(去掉插件自己加的 `xxx__` 前缀);名单里没有就原名
      const owner = pluginName?.(ev.name)
      return { kind: 'other', verbKey: '', label: owner ? `${owner} · ${words(ev.name.split('__').pop() || ev.name)}` : undefined, unowned: !!pluginName && !owner, target, isFile: false }
    }
  }
}

const fmtArgs = (s: string): string => { try { return JSON.stringify(JSON.parse(s), null, 2) } catch { return s } }

const Stat: React.FC<{ d: Desc }> = ({ d }) =>
  (d.adds || d.dels) ? (
    <span className="tool-row-stat">
      {d.adds ? <span className="add">+{d.adds}</span> : null}
      {d.dels ? <span className="del">-{d.dels}</span> : null}
    </span>
  ) : null

const KIND_ICON: Record<Kind, LucideIcon> = { write: FilePlus2, edit: Pencil, run: Terminal, read: FileText, search: Search, browse: Globe, session: MessagesSquare, handoff: Split, other: Wrench }

/** 插件句子带了应用 bundle id:取得到图标就画应用图标,取不到(网页 / 手机 / 还没取回来)照旧类别图标。 */
const AppOrKindIcon: React.FC<{ bundleId: string; Fallback: LucideIcon }> = ({ bundleId, Fallback }) => {
  const src = useAppIcon(bundleId)
  return src ? <img className="tool-row-app-ic" src={src} alt="" width={13} height={13} draggable={false} style={{ display: 'block', borderRadius: 3 }} /> : <Fallback size={13} />
}

/** describe 的 phase:做完 = done / error;没做完而消息还在跑 = running;没做完但消息已经停了(被打断)= error。
 *  断在半截的占位(inflight,形状上 done: true)不算做完:插件拿不到 done 阶段,不会把没跑的一步说成做成了(评审 #9)。 */
export const labelPhase = (ev: ToolEvent, running: boolean): ToolLabelPhase =>
  ev.done && !inflightOf(ev) ? (ev.isError ? 'error' : 'done') : running ? 'running' : 'error'

/** 正在进行的那一步:三个小点(纯 CSS,减少动态效果时静止)。 */
const Dots: React.FC = () => <span className="proc-dots" aria-hidden="true"><i /><i /><i /></span>

/** 「思考 N 秒」;没有用时(历史消息,用时只在本次运行里记)就写「思考过程」。 */
export function thoughtLabel(t: (key: string, vars?: Record<string, string | number>) => string, ms?: number): string {
  if (!ms || ms <= 0) return t('tool.thought')
  const sec = Math.max(1, Math.floor(ms / 1000)) // 与回答下方统计行(fmtElapsed)同样取整,两处不差一秒
  return sec < 60 ? t('tool.thoughtSec', { n: sec }) : t('tool.thoughtMin', { m: Math.floor(sec / 60), s: sec % 60 })
}

/** 过程行换一步时滚动替换(借鉴 Comma 方案 §6,10-24):旧行上滑淡出、新行从下面进。`k` 变了才滚;挂上时不入场。
 *  两行叠在同一个 grid 格子里,不挤动后面的状态图标;动效与时长全在 base.css 的 .tool-roll。 */
const RollLine: React.FC<{ k: string; children: React.ReactNode }> = ({ k, children }) => {
  const cur = useRef({ k, node: children })
  const moved = useRef(false)
  const [out, setOut] = useState<{ k: string; node: React.ReactNode } | null>(null)
  if (cur.current.k !== k) moved.current = true
  useLayoutEffect(() => {
    if (cur.current.k === k) { cur.current.node = children; return }
    setOut(cur.current)
    cur.current = { k, node: children }
  })
  // 兜底:藏起来的容器里动画不放、animationend 不来,旧行别一直叠在那儿
  useEffect(() => { if (!out) return; const id = setTimeout(() => setOut(null), 250); return () => clearTimeout(id) }, [out])
  return (
    <span className="tool-roll">
      {out && <span key={`out-${out.k}`} className="tool-roll-item is-out" aria-hidden onAnimationEnd={() => setOut(null)}>{out.node}</span>}
      <span key={k} className={`tool-roll-item${moved.current ? ' is-in' : ''}`}>{children}</span>
    </span>
  )
}

/** 过程行尾的短状态字:与展开后的整句一一对应。 */
const INFLIGHT_SHORT = {
  'tool.inflight.notRun': 'tool.inflight.short.notRun',
  'tool.inflight.readCut': 'tool.inflight.short.readCut',
  'tool.inflight.unknown': 'tool.inflight.short.unknown',
} as const

const ToolRow: React.FC<{ ev: ToolEvent; desc: Desc; running: boolean; waiting: boolean; asking?: boolean; masked: MaskedValue[] }> = ({ ev, desc, running, waiting, asking, masked }) => {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  // 只在展开时构造 diff(P1:文件修改类工具详情渲染 diff 而非裸 JSON)
  const diff = useMemo(() => (open ? toolDiffText(ev.name, ev.arguments) : null), [open, ev.name, ev.arguments])
  const verb = toolVerb(desc, ev, t)
  // 工具结果帧可能在用户停止 run 时来不及抵达。此时 ev.done 仍为 false，
  // 但父消息已不再运行，不能继续显示「正在执行」的流光或 busy 语义。
  const active = running && !ev.done && !asking
  const Icon = KIND_ICON[desc.kind]
  // 只在这条回答已不在跑时算「被打断」:接上在跑的 run 时,历史里那一步的占位会被回放的真事件换掉
  const inflight = running ? undefined : inflightOf(ev)
  return (
    <div className="tool-row" data-inflight={inflight?.state}>
      <button className="tool-row-head" aria-busy={active} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="tool-row-ic">{active ? <Dots /> : desc.appBundleId ? <AppOrKindIcon bundleId={desc.appBundleId} Fallback={Icon} /> : <Icon size={13} />}</span>
        <span className="tool-row-copy">
          <span className={`tool-row-copy-text${active ? ' chat-run-shimmer-text' : ''}`}>
            {/* 插件整句可能带着脱敏过的原值(比如输入的文字):和目标一样过 MaskedText */}
            <span className="tool-row-verb">{desc.sentence ? <MaskedText text={verb} masked={masked} /> : verb}</span>
            {!desc.sentence && <span className={`tool-row-target${desc.isFile ? ' file' : ''}`}><MaskedText text={desc.target} masked={masked} /></span>}
          </span>
        </span>
        {ev.name === 'delegate' && <DelegateModel ev={ev} />}
        {/* 断在半截的一步不报 +N 行:写没写成都不知道 */}
        {!inflight && <Stat d={desc} />}
        <span className="tool-row-status">
          {asking ? <PauseCircle size={11} style={{ color: 'var(--accent-ink)' }} data-waiting-you="1" aria-label={t('tool.waitingYou')}><title>{t('tool.waitingYou')}</title></PauseCircle>
            : ev.parked ? <PauseCircle size={11} style={{ color: waiting ? 'var(--accent-ink)' : 'var(--text-faint)' }} />
            : inflight ? <span className="tool-row-inflight"><CircleHelp size={11} aria-hidden="true" />{t(INFLIGHT_SHORT[inflightTextKey(inflight)])}</span>
            : ev.done && ev.isError ? <XCircle size={11} style={{ color: 'var(--danger)' }} /> : null}
        </span>
        {open ? <ChevronDown size={12} className="tool-row-chev" /> : <ChevronRight size={12} className="tool-row-chev" />}
      </button>
      {/* 命令那一行露最后几行输出(做成了的;失败的尾巴挂在段下) */}
      {!open && !inflight && ev.done && !ev.isError && !ev.parked && RUN_TOOLS.has(ev.name) && !!ev.result && <OutputTail text={ev.result} />}
      <AnimatedCollapse open={open}>
        <div className="tool-card-body">
          {/* 断在半截的一步:先说结局,打算做的改动收进折叠里 —— 一上来整段绿色新增读起来像已经写进去了 */}
          {inflight ? (
            <>
              <div className="label">{t('tool.resultLabel')}</div>{t(inflightTextKey(inflight))}
              {diff ? (
                <details className="tool-raw-args">
                  <summary>{t('tool.inflight.intended')}</summary>
                  <DiffView text={diff} side={false} />
                </details>
              ) : ev.arguments ? (
                <details className="tool-raw-args">
                  <summary>{t('tool.argsLabel')}</summary>
                  <MaskedText text={fmtArgs(ev.arguments)} masked={masked} />
                </details>
              ) : null}
            </>
          ) : diff ? (
            <>
              <DiffView text={diff} side={false} />
              {ev.arguments && (
                <details className="tool-raw-args">
                  <summary>{t('tool.argsLabel')}</summary>
                  <MaskedText text={fmtArgs(ev.arguments)} masked={masked} />
                </details>
              )}
            </>
          ) : ev.arguments ? (<><div className="label">{t('tool.argsLabel')}</div><MaskedText text={fmtArgs(ev.arguments)} masked={masked} /></>) : null}
          {/* 挂起的占位结果是写给模型的英文说明,对人换成一句本地化的状态 */}
          {inflight ? null : ev.parked ? (<><div className="label">{t('tool.resultLabel')}</div>{t(ASKS_YOU.has(ev.name) ? (asking ? 'tool.waitingYou' : 'tool.parked.askPast') : waiting ? 'tool.parked.waiting' : 'tool.parked.past')}</>)
            : ev.result !== undefined && (<><div className="label">{t('tool.resultLabel')}</div><MaskedText text={toolResultText(ev, t)} masked={masked} /></>)}
        </div>
      </AnimatedCollapse>
    </div>
  )
}

/** 工具名 → 插件显示名(按当前语言),供 describeTool。 */
export function usePluginToolName(): (tool: string) => string | undefined {
  const owners = useEngineTools((s) => s.toolOwner)
  const { locale } = useI18n()
  return useMemo(() => (tool: string) => { const o = owners[tool]; return o && (locale === 'en' ? o.nameEn || o.name : o.name) }, [owners, locale])
}


/**
 * 过程分段(11-28 用户选 B,方案页 docs/ToBeImproved/Chat过程展示方案_2026-11-28/):一组调用按「在干什么」切成几段,一段一行、行首类别图标。
 * 读 / 搜 / 列目录 / 命令合成一段(explore);看图(image)、写 / 改文件(edit)各起一段,证据(缩略图 / 文件芯片)直接摆在段下。
 * 改的是本组前面已经改过的文件(返工)不另起段,并进当前那段。最终失败的命令不另起段:所在段下露输出尾巴。
 */
export type SegKind = 'explore' | 'image' | 'edit'
export interface ProcSegment { kind: SegKind; idx: number[] }

/** 一次补丁里每个文件的增删(Codex 式 `*** Update/Add/Delete File:` + `*** Move to:`,git 式 `--- a/x` / `+++ b/y`)。
 *  改名记到新名下,删除的文件标 deleted(芯片不画:点开也没有那个文件)。导出给单测。 */
export function patchFileStats(patch: string): Array<{ path: string; adds: number; dels: number; deleted: boolean; added: boolean }> {
  const out: Array<{ path: string; adds: number; dels: number; deleted: boolean; added: boolean }> = []
  let cur: (typeof out)[number] | null = null
  let gitFrom = ''
  for (const ln of patch.split('\n')) {
    let m: RegExpMatchArray | null
    if ((m = ln.match(/^\*\*\* (Update|Add|Delete) File: (.+)$/))) {
      cur = { path: m[2].trim(), adds: 0, dels: 0, deleted: m[1] === 'Delete', added: m[1] === 'Add' }
      out.push(cur)
    } else if (cur && (m = ln.match(/^\*\*\* Move to: (.+)$/))) {
      cur.path = m[1].trim()
    } else if ((m = ln.match(/^--- (?:a\/)?(.+)$/))) {
      gitFrom = m[1].trim()
    } else if ((m = ln.match(/^\+\+\+ (?:b\/)?(.+)$/))) {
      const to = m[1].trim()
      cur = to === '/dev/null'
        ? { path: gitFrom, adds: 0, dels: 0, deleted: true, added: false }
        : { path: to, adds: 0, dels: 0, deleted: false, added: gitFrom === '/dev/null' }
      out.push(cur)
    } else if (cur && /^\+(?!\+\+)/.test(ln)) cur.adds++
    else if (cur && /^-(?!--)/.test(ln)) cur.dels++
  }
  return out.filter((f) => f.path && f.path !== '/dev/null')
}

/** 一步写 / 改到的文件和各自增删(芯片与「返工」判定共用);移动 / 复制 / 删除路径不算(芯片画不出「改了什么」)。 */
type FileChange = { path: string; adds: number; dels: number; isNew: boolean; deleted?: boolean }
function fileChanges(ev: Pick<ToolEvent, 'name' | 'arguments'>, d: Pick<Desc, 'kind' | 'verbKey' | 'file' | 'files' | 'adds' | 'dels'>): FileChange[] {
  if (ev.name === 'apply_patch') {
    let a: any = {}
    try { a = ev.arguments ? JSON.parse(ev.arguments) : {} } catch { /* keep {} */ }
    return patchFileStats(String(a.patch ?? a.input ?? a.diff ?? ev.arguments ?? '')).map((f) => ({ path: f.path, adds: f.adds, dels: f.dels, isNew: f.added, deleted: f.deleted }))
  }
  if (d.kind === 'write' && d.file) return [{ path: d.file, adds: d.adds || 0, dels: d.dels || 0, isNew: true }]
  if (d.kind === 'edit' && d.verbKey === 'tool.verb.edited' && d.file) return [{ path: d.file, adds: d.adds || 0, dels: d.dels || 0, isNew: false }]
  return []
}
const editPaths = (ev: Pick<ToolEvent, 'name' | 'arguments'>, d: Pick<Desc, 'kind' | 'verbKey' | 'file' | 'files' | 'adds' | 'dels'>): string[] =>
  fileChanges(ev, d).filter((c) => !c.deleted).map((c) => c.path)

export function segmentSteps(events: readonly Pick<ToolEvent, 'name' | 'done' | 'isError' | 'arguments'>[], descs: readonly Pick<Desc, 'kind' | 'verbKey' | 'file' | 'files' | 'adds' | 'dels'>[], outcomes: readonly StepOutcome[]): ProcSegment[] {
  const segs: ProcSegment[] = []
  const touched = new Set<string>()
  // 没做成的步(重试前那次 / 你拒绝的 / 跳过的 / 断在半截的)不单独成段:后面紧跟着同一个工具做成了(重试)就并进后面那段,
  // 否则并进前一段;排在最前面、前面没有段的也等后面那段
  let pending: number[] = []
  const place = (i: number, kind: SegKind): void => {
    const last = segs[segs.length - 1]
    if (last && last.kind === kind) last.idx.push(...pending, i)
    else segs.push({ kind, idx: [...pending, i] })
    pending = []
  }
  events.forEach((ev, i) => {
    const d = descs[i]
    if (outcomes[i] !== 'ok') {
      const next = outcomes.findIndex((o, j) => j > i && o === 'ok')
      const last = segs[segs.length - 1]
      if (last && !(next >= 0 && events[next].name === ev.name)) last.idx.push(i)
      else pending.push(i)
      return
    }
    const last = segs[segs.length - 1]
    let kind: SegKind = 'explore'
    if (ev.name === 'view_image' && !(ev.done && ev.isError)) kind = 'image'
    else if (d.kind === 'write' || d.kind === 'edit') {
      const paths = editPaths(ev, d)
      const rework = paths.length > 0 && paths.every((p) => touched.has(p))
      paths.forEach((p) => touched.add(p))
      kind = rework && last && last.kind !== 'image' ? last.kind : 'edit'
    }
    place(i, kind)
  })
  if (pending.length) {
    const last = segs[segs.length - 1]
    if (last) last.idx.push(...pending)
    else segs.push({ kind: 'explore', idx: pending })
  }
  // 并进前一段 / 等后一段会让同一段里的先后乱掉:展开后的行一律按发生顺序
  segs.forEach((sg) => sg.idx.sort((a, b) => a - b))
  return segs
}

/** 段太多时只留头两段、最后四段,以及正在跑 / 挂着等你的段;其余连着的折成一行(导出给单测)。
 *  返回扁平列表(段号或折叠行),组件按它一次画完,展开时已开着的段不会因为挪位置被重挂。 */
export const SEG_FOLD_AT = 8
export type FoldItem = number | { fold: number; at: number }
export function foldSegments(count: number, keep: ReadonlySet<number>, expanded: boolean): FoldItem[] {
  const all = Array.from({ length: count }, (_, i) => i)
  if (expanded || count <= SEG_FOLD_AT) return all
  const out: FoldItem[] = []
  for (const i of all) {
    if (i < 2 || i >= count - 4 || keep.has(i)) { out.push(i); continue }
    const last = out[out.length - 1]
    if (typeof last === 'object') last.fold++
    else out.push({ fold: 1, at: i })
  }
  return out
}

/** 命令输出的最后几行(空行不算)。 */
export function outputTail(text: string, n = 3): string[] {
  // 引擎给长输出加的「[Full output: …]」脚注是写给模型的,不是命令的输出
  return text.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim() && !/^\[Full output\b/.test(l)).slice(-n)
}
const BAD_LINE = /\b(error|fail(ed|ure)?|exception|expected)\b|[×✗✘]/i
const RUN_TOOLS = new Set(['run_bash', 'run_background', 'run_python'])

/** 对话层注入的证据渲染:缩略图(本机读盘 / 沙箱工作区)与点开文件。没给 = 不出缩略图,芯片不可点。 */
export interface ProcessEvidence {
  Thumb?: React.FC<{ path: string; name: string }>
  openFile?: (path: string, name: string) => void
}
const MAX_THUMBS = 6

const pathOf = (ev: ToolEvent): string => { try { const a = JSON.parse(ev.arguments || '{}'); return typeof a.path === 'string' ? a.path : '' } catch { return '' } }

const SegChev: React.FC<{ open: boolean }> = ({ open }) => open ? <ChevronDown size={12} className="tool-seg-chev" /> : <ChevronRight size={12} className="tool-seg-chev" />

/** 段首图标:看图 / 改文件固定;探索段全是同一类就用那一类的图标,混着就用放大镜文件。 */
function segIcon(kind: SegKind, descs: readonly Desc[]): LucideIcon {
  if (kind === 'image') return Images
  if (kind === 'edit') return descs.every((d) => d.kind === 'write') ? FilePlus2 : Pencil
  const kinds = new Set(descs.map((d) => d.kind))
  return kinds.size === 1 ? KIND_ICON[descs[0].kind] : FileSearch
}

type SegShared = {
  events: ToolEvent[]; descs: Desc[]; outcomes: StepOutcome[]; running: boolean; curIdx: number
  approvals?: ApprovalRequest[]; awaitingAnswer?: boolean; sessionId?: string
  labelOf: (ev: ToolEvent) => HostToolLabel | undefined; pluginName: (tool: string) => string | undefined
  evidence?: ProcessEvidence
}

/** 正在进行的那一行写什么:某一步(ev),或一句话(思考小标题 / 「思考中」)。 */
type LiveLine = { key: string; ev?: ToolEvent; n?: number; text?: string }

const Seg: React.FC<SegShared & { seg: ProcSegment; chips: FileChange[]; live?: LiveLine }> = ({ seg, chips, live, events: all, descs: allDescs, outcomes: allOut, running, curIdx, approvals, awaitingAnswer, sessionId, labelOf, pluginName, evidence }) => {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const events = seg.idx.map((i) => all[i])
  // 展开时每行都要插件句子;折叠时只有头上那条「当前这步」要,在 liveDesc 里取(汇总是宿主算的,句子不影响计数)
  const descs = seg.idx.map((i) => (open ? describeTool(all[i], pluginName, labelOf) : allDescs[i]))
  const outcomes = seg.idx.map((i) => allOut[i])
  const nOf = (o: StepOutcome): number => outcomes.filter((x) => x === o).length
  const cutN = nOf('cut'), failedN = nOf('failed')
  const doneDescs = descs.filter((_, i) => outcomes[i] === 'ok')
  const counts = { write: 0, edit: 0, run: 0, read: 0, search: 0, browse: 0, session: 0, handoff: 0, other: 0 } as Record<Kind, number>
  doneDescs.forEach((d) => { counts[d.kind]++ })
  const fileCounts = countFiles(doneDescs)
  counts.write = fileCounts.write
  counts.edit = fileCounts.edit
  const SUM: Record<Kind, string> = {
    write: 'tool.sum.wrote', edit: 'tool.sum.edited', run: 'tool.sum.ran', read: 'tool.sum.read',
    search: 'tool.sum.searched', browse: 'tool.sum.browsed', session: 'tool.sum.sessions', handoff: 'tool.sum.handoff', other: 'tool.sum.other',
  }
  const order: Kind[] = ['write', 'edit', 'run', 'read', 'search', 'browse', 'session', 'handoff', 'other']
  const note = (key: string, n: number): SumPart[] => (n ? [{ text: t(key, { n }), note: true }] : [])
  const tail: SumPart[] = [
    ...note('tool.sum.rejected', nOf('rejected')), ...note('tool.sum.skipped', nOf('skipped')),
    ...note('tool.sum.interrupted', cutN), ...(failedN ? [{ text: t('tool.sum.failed', { n: failedN }) }] : []),
  ]
  const kinds = order.filter((k) => counts[k] > 0)
  const doneN = doneDescs.length
  // 看图段:「看了 N 张图」(读取计数在别的段里照旧是「读取 N 项」)
  const kindParts: SumPart[] = seg.kind === 'image'
    ? (doneN ? [{ text: t('tool.sum.viewedImages', { n: doneN }) }] : [])
    : kinds.map((k) => ({ text: t(k === 'other' && kinds.length === 1 ? 'tool.sumN' : SUM[k], { n: counts[k] }) }))
  const summaryParts: SumPart[] = [...kindParts, ...note('tool.sum.retried', nOf('retried')), ...tail]
  const allSessions = doneN > 0 && counts.session === doneN
  const allHandoff = doneN > 0 && counts.handoff === doneN
  const shortParts: SumPart[] = seg.kind === 'image' ? [...kindParts, ...tail]
    : [...(doneN ? [{ text: t(allHandoff ? 'tool.sum.handoff' : allSessions ? 'tool.sum.sessions' : 'tool.sumN', { n: doneN }) }] : []), ...tail]

  const asksYou = (e: ToolEvent): boolean => !!awaitingAnswer && ASKS_YOU.has(e.name) && (!!e.parked || (running && !e.done))
  const allDone = events.every((e) => e.done)
  const waitingIds = new Set((approvals || []).filter((a) => a.status === 'pending' && a.toolCallId).map((a) => a.toolCallId!))
  const anyParked = events.some((e) => e.parked)
  const parkedAsk = events.some((e) => e.parked && asksYou(e))
  const local = seg.idx.indexOf(curIdx)
  const curAsks = local >= 0 && asksYou(events[local])
  const active = running && !!live && !curAsks
  const liveDesc = live?.ev ? describeTool(live.ev, pluginName, labelOf) : null
  const liveVerb = liveDesc && live?.ev ? toolVerb(liveDesc, live.ev, t) : ''
  const masked = collectMasked(events)
  const Icon = segIcon(seg.kind, descs)

  // 证据:看图段的缩略图(只认做成了的;挂起等批准的不算;在看的那张占位),文件芯片(整组按文件汇总,挂在第一次改它的段下),
  // 最终失败的命令各露一截输出尾巴
  const images = seg.kind === 'image' ? events.filter((e, i) => outcomes[i] === 'ok' && e.done && !e.isError && !e.parked).map((e) => pathOf(e)).filter(Boolean) : []
  const viewingNow = seg.kind === 'image' && active && local >= 0
  const failedRuns = events.filter((e, i) => outcomes[i] === 'failed' && RUN_TOOLS.has(e.name) && !e.parked && !!e.result).slice(-3)
  const Thumb = evidence?.Thumb

  return (
    <div className="tool-group" data-seg={seg.kind}>
      <button className="tool-group-head" aria-busy={active} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="tool-group-ic">{active ? <Dots /> : <Icon size={13} />}</span>
        <RollLine k={open ? 'sum' : curAsks ? 'ask' : live ? live.key : 'sum'}>
          {!open && curAsks ? (
            <span className="tool-group-cur" data-waiting-you="1"><span className="tool-group-cur-copy">{t('tool.waitingYou')}</span></span>
          ) : !open && live ? (
            <span className="tool-group-cur">
              <span className="tool-group-cur-copy chat-run-shimmer-text">
                {!liveDesc ? live.text : liveDesc.sentence ? <>{liveVerb}…</> : liveDesc.note ? <>{liveDesc.note}…</> : <>{liveVerb}{' '}<span className={liveDesc.isFile ? 'file' : undefined}>{liveDesc.target}</span>…</>}
              </span>
              {all.length > 1 && live.n != null && <span className="tool-group-step"> · {t('tool.step', { n: live.n })}</span>}
            </span>
          ) : (
            <span key="sum" className={`tool-group-sum${active && local >= 0 ? ' chat-run-shimmer-text' : ''}`}>
              <span className="tool-group-sum-long"><SumParts parts={summaryParts} /></span>
              <span className="tool-group-sum-short"><SumParts parts={shortParts} /></span>
            </span>
          )}
        </RollLine>
        {masked.length > 0 && <MaskTag masked={masked} sessionId={sessionId} />}
        <span className="tool-group-status">
          {anyParked ? (parkedAsk
            ? <PauseCircle size={13} style={{ color: 'var(--accent-ink)' }} data-waiting-you="1" aria-label={t('tool.waitingYou')}><title>{t('tool.waitingYou')}</title></PauseCircle>
            : <PauseCircle size={13} style={{ color: events.some((e) => e.parked && waitingIds.has(e.id)) ? 'var(--accent-ink)' : 'var(--text-faint)' }} />)
            : allDone && !active && failedN > 0 ? <XCircle size={13} style={{ color: 'var(--danger)' }} aria-label={t('tool.sum.failed', { n: failedN })} />
            : cutN > 0 ? <CircleHelp size={13} style={{ color: 'var(--text-faint)' }} aria-label={t('tool.inflight.label')}><title>{t('tool.inflight.label')}</title></CircleHelp> : null}
        </span>
        <SegChev open={open} />
      </button>
      {Thumb && (images.length > 0 || viewingNow) && (
        <div className="tool-evidence">
          {images.slice(0, open ? images.length : MAX_THUMBS).map((p, i) => <Thumb key={`${p}-${i}`} path={p} name={baseName(p)} />)}
          {!open && images.length > MAX_THUMBS && <button type="button" className="tool-thumb tool-thumb--more" onClick={() => setOpen(true)}>+{images.length - MAX_THUMBS}</button>}
          {viewingNow && <span className="tool-thumb tool-thumb--wait" aria-hidden="true"><Dots /></span>}
        </div>
      )}
      {chips.length > 0 && (
        <div className="tool-evidence">
          {chips.map((c) => {
            const body = <>{c.isNew ? <FilePlus2 size={12} /> : <Pencil size={12} />}<span className="tool-chip-name">{baseName(c.path)}</span>{c.adds ? <span className="add">+{c.adds}</span> : null}{c.dels ? <span className="del">−{c.dels}</span> : null}</>
            return evidence?.openFile
              ? <button key={c.path} type="button" className="tool-chip" title={c.path} onClick={() => evidence.openFile!(c.path, baseName(c.path))}>{body}</button>
              : <span key={c.path} className="tool-chip" title={c.path}>{body}</span>
          })}
        </div>
      )}
      {failedRuns.map((e) => <OutputTail key={e.id} text={e.result || ''} err label={failedRuns.length > 1 ? describeTool(e).target : undefined} />)}
      <AnimatedCollapse open={open}>
        <div className="tool-group-list">
          {events.map((ev, i) => <ToolRow key={ev.id} ev={ev} desc={descs[i]} running={running} waiting={waitingIds.has(ev.id)} asking={asksYou(ev)} masked={masked} />)}
        </div>
      </AnimatedCollapse>
    </div>
  )
}

/** 命令输出的尾巴(失败的命令挂在段下;展开后成功的命令挂在那一行下)。 */
const OutputTail: React.FC<{ text: string; err?: boolean; label?: string }> = ({ text, err, label }) => {
  const lines = outputTail(text)
  if (!lines.length) return null
  return (
    <div className={`tool-tail${err ? ' is-err' : ''}`}>
      {label && <div className="tool-tail-label">{label}</div>}
      {lines.map((l, i) => <div key={i} className={err && BAD_LINE.test(l) ? 'bad' : undefined}>{l}</div>)}
    </div>
  )
}

/** 思考原文里最近的一个小标题:独占一行的 `**…**`(GPT 的思考摘要每段这样开头)。行内加粗不算;
 *  排在最前面的那个不等换行,后面的要等换行,免得把「**注意**:……」刚流出来的半句当成标题。导出给单测。 */
export function thinkHeadline(text: string): string | undefined {
  let last: string | undefined
  for (const m of text.matchAll(/^[ \t]*\*\*([^*\n]{1,80})\*\*[ \t]*(\n|$)/gm)) {
    if (m[2] || !text.slice(0, m.index).trim()) last = m[1].trim() || last
  }
  return last
}

/** 最近一轮思考的小标题。思考结束后仍留着,给紧跟着新开的那一组过程行接着显示;之后又写出了正文(textLength 变了)就作废。 */
export function useLastHeadline(reasoning: string, thinking: boolean, textLength: number): string | undefined {
  const from = useRef(0)
  const last = useRef<{ text?: string; at: number }>({ at: 0 })
  // 最后一段思考和后面的工具可能在同一次渲染里到:没在思考了,也把还没看过的那截找一遍
  if (thinking || reasoning.length > from.current) last.current = { text: thinkHeadline(reasoning.slice(from.current)), at: textLength }
  if (!thinking) from.current = reasoning.length
  return last.current.at === textLength ? last.current.text : undefined
}

/** 这一次思考里最近的小标题。整条回答的思考接在一份原文里:只在这一次新写的部分里找,不然刚开始想时会先闪一下上一次的。 */
function useThinkHeadline(reasoning: string, thinking: boolean): string | undefined {
  const from = useRef(0)
  if (!thinking) from.current = reasoning.length
  return thinking ? thinkHeadline(reasoning.slice(from.current)) : undefined
}

/** 回答末尾的「正在想什么」:思考原文挂在第一条过程行上,后面几轮思考在那里不亮,小标题改在这里显示。
 *  只有写了小标题的模型才出这一行;第一轮还停在过程行上时传 show=false。
 *  流式期间要一直挂着:它靠「没在思考」的那几次渲染记住这一轮从哪里开始。 */
export const ThinkTail: React.FC<{ reasoning: string; thinking: boolean; show: boolean }> = ({ reasoning, thinking, show }) => {
  const label = useThinkHeadline(reasoning, thinking)
  if (!label || !show) return null
  return (
    <div className="tool-proc">
      <div className="tool-group" data-seg="think-tail" role="status" aria-live="polite">
        <div className="tool-group-head">
          <span className="tool-group-ic"><Dots /></span>
          <RollLine k={label}><span className="tool-group-cur"><span className="tool-group-cur-copy chat-run-shimmer-text">{label}</span></span></RollLine>
        </div>
      </div>
    </div>
  )
}

/** 思考那一段:和工具段同一种行,点开看原文。 */
const ThinkSeg: React.FC<{ reasoning: string; label: string; thinking: boolean }> = ({ reasoning, label: plain, thinking }) => {
  const [open, setOpen] = useState(false)
  const label = useThinkHeadline(reasoning, thinking) || plain
  return (
    <div className="tool-group" data-seg="think">
      <button className="tool-group-head" aria-busy={thinking} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="tool-group-ic">{thinking ? <Dots /> : <Lightbulb size={13} />}</span>
        <RollLine k={thinking ? `think-${label}` : 'sum'}>
          {thinking
            ? <span className="tool-group-cur"><span className="tool-group-cur-copy chat-run-shimmer-text">{label}</span></span>
            : <span key="sum" className="tool-group-sum"><span className="tool-group-sum-long">{label}</span><span className="tool-group-sum-short">{label}</span></span>}
        </RollLine>
        <SegChev open={open} />
      </button>
      <AnimatedCollapse open={open}><div className="t2-think-body tool-think-body">{reasoning}</div></AnimatedCollapse>
    </div>
  )
}

/** 此刻该写什么。参数还没流出说明或文件名(「写入 …」「编辑 patch…」)时按空档算,免得先闪一个空动作。 */
function lineCandidate(ev: ToolEvent | undefined, d: Desc | undefined, o: { headline?: string; urgent: boolean }): LineCandidate {
  if (ev && d && (o.urgent || d.note || d.file || argsComplete(ev))) {
    return { key: `cur-${ev.id}`, kind: d.note ? 'intent' : 'step', urgent: o.urgent }
  }
  return !ev && o.headline ? { key: `think-${o.headline}`, kind: 'intent' } : { key: 'idle', kind: 'idle' }
}
const argsComplete = (ev: ToolEvent): boolean => { try { JSON.parse(ev.arguments || ''); return true } catch { return false } }

export const ToolGroup: React.FC<{
  events: ToolEvent[]
  running?: boolean
  approvals?: ApprovalRequest[]
  /** 这条消息有待答的提问 / 计划拍板(托盘里):挂着的 ask_user / exit_plan_mode 显示「等你回复」而不是在跑。 */
  awaitingAnswer?: boolean
  /** 这一条带着的思考原文(整条消息只有一份,挂在回答里第一条过程行上);没有工具时也画,只剩思考那一段。 */
  reasoning?: string
  /** 思考用时(本次运行里由 appStore 记;历史消息没有)。 */
  reasoningMs?: number
  /** 思考正在进行(tail 的那一组才传 true)。 */
  thinking?: boolean
  /** 这一组是正在写的回答里最后一组步骤,后面还没有正文(可以有结果卡):两步之间的空档接着显示在做什么,不退回汇总。 */
  tail?: boolean
  /** 最近一轮思考的小标题(useLastHeadline)。 */
  headline?: string
  /** 这组调用所在的会话(「从不遮住」写进跑这个会话的那台引擎)。 */
  sessionId?: string
  /** 整条回答的全部工具调用(按先后):插件句子的 earlier 从这里取「同一条回答里更早的本插件调用」。不给 = 只看这一组。 */
  context?: readonly ToolEvent[]
  /** 缩略图 / 点开文件(对话层给;外观预览等不给 = 只有文字)。 */
  evidence?: ProcessEvidence
}> = ({ events: allEvents, running, approvals, awaitingAnswer, reasoning, reasoningMs, thinking: thinkingProp, tail, headline, sessionId, context, evidence }) => {
  const { t, locale } = useI18n()
  const [showAll, setShowAll] = useState(false)
  const pluginName = usePluginToolName()
  const labelFor = useToolLabelOf(locale)
  const labelOf = (ev: ToolEvent): HostToolLabel | undefined => labelFor(ev, labelPhase(ev, !!running), context ?? allEvents)
  // Agent 自己写成了的记忆 / 进化记录 / 协作说明,由回复下面的回执行和请求卡呈现,这里不再重复列一行(没写成的照旧留着)。
  const events = allEvents.filter((ev) => !isSelfWriteReceipt(ev))
  // generate_image gets a full-size dot field while the request is in flight. Completed calls return
  // to the ordinary audit trail; only the active row is replaced, so mixed/parallel tool groups keep context.
  const activeImageJobs = running ? events.filter((event) => (event.name === 'generate_image' || event.name === 'edit_image') && !event.done) : []
  const groupedEvents = activeImageJobs.length ? events.filter((event) => !activeImageJobs.includes(event)) : events
  const thinkingNow = !!running && !!thinkingProp
  // 已经有工具行时,「在想什么」写在最后那一行上,打头的思考行不再亮(两行轮流亮看着像在跳)
  const liveTail = !!running && !!tail && groupedEvents.length > 0
  const thinking = thinkingNow && !!reasoning && !liveTail
  // 运行中:第一个未完成的调用是「当前」;思考中优先(它是最新的动静)
  const curIdx = running && !thinking ? groupedEvents.findIndex((e) => !e.done) : -1
  const descs = groupedEvents.map((ev) => describeTool(ev, pluginName))
  // 归属检查也包含独立展示的生图任务。其余步骤沿用已经解析的描述。
  const unowned = descs.some((desc) => desc.unowned) || activeImageJobs.some((ev) => describeTool(ev, pluginName).unowned)
  useEffect(() => { if (unowned) kickToolOwners() }, [unowned])
  const outcomes = stepOutcomes(groupedEvents, !!running)
  const segs = segmentSteps(groupedEvents, descs, outcomes)
  const curEv = curIdx >= 0 ? groupedEvents[curIdx] : undefined
  const stepLine = (i: number): LiveLine => ({ key: `cur-${groupedEvents[i].id}`, ev: groupedEvents[i], n: i + 1 })
  const liveSeg = segs.findIndex((sg) => sg.idx.includes(curIdx >= 0 ? curIdx : groupedEvents.length - 1))
  // 没有正在跑的步骤时,这两种不接着显示:最后一步挂起等人(行尾有暂停图标),下面正在生图(那边自己在动)
  const quiet = !curEv && (!!groupedEvents[groupedEvents.length - 1]?.parked || activeImageJobs.length > 0)
  const calm = useCalmLine(!(running && tail) || quiet ? null : lineCandidate(curEv, curEv && descs[curIdx], {
    headline: thinkingNow ? headline : undefined,
    urgent: !!curEv && ((!!awaitingAnswer && ASKS_YOU.has(curEv.name)) || !!approvals?.some((a) => a.status === 'pending' && a.toolCallId === curEv.id)),
  }), {
    // 新开的一组接着显示刚才思考的小标题
    initial: headline ? { key: `think-${headline}`, kind: 'intent' } : undefined,
    // 文件名只在它自己那一段上留着,不带到下一段去;挂起等人的那一步已经不在跑了,不接着显示
    stale: (shown) => shown.key.startsWith('cur-') && (groupedEvents.some((e) => e.parked && `cur-${e.id}` === shown.key)
      || (shown.kind === 'step' && !segs[liveSeg]?.idx.some((i) => `cur-${groupedEvents[i].id}` === shown.key))),
  })
  const calmIdx = calm ? groupedEvents.findIndex((e) => `cur-${e.id}` === calm.key) : -1
  const live: LiveLine | undefined = calm
    ? calmIdx >= 0 ? stepLine(calmIdx) : { key: calm.key, text: calm.key.startsWith('think-') ? calm.key.slice(6) : t('tool.thinkingNow') }
    : curIdx >= 0 ? stepLine(curIdx) : undefined
  if (!events.length && !reasoning) return null
  // 文件芯片按整组汇总(返工的增删也算进去),挂在第一次改它的那段下;挂起等批准的、没做成的不算
  const chipsBySeg = new Map<number, FileChange[]>()
  {
    const segOf = new Map<number, number>()
    segs.forEach((sg, k) => sg.idx.forEach((i) => segOf.set(i, k)))
    const byPath = new Map<string, FileChange & { seg: number }>()
    groupedEvents.forEach((ev, i) => {
      if (outcomes[i] !== 'ok' || !ev.done || ev.parked) return
      for (const c of fileChanges(ev, descs[i])) {
        if (c.deleted) { byPath.delete(c.path); continue }
        const cur = byPath.get(c.path)
        if (cur) { cur.adds += c.adds; cur.dels += c.dels; cur.isNew ||= c.isNew }
        else byPath.set(c.path, { ...c, seg: segOf.get(i)! })
      }
    })
    for (const { seg, ...c } of byPath.values()) chipsBySeg.set(seg, [...(chipsBySeg.get(seg) || []), c])
  }
  // 折叠时留着:正在跑的段、挂着等批准 / 等你回答的段
  const keep = new Set<number>()
  segs.forEach((sg, k) => { if ((live && k === liveSeg) || sg.idx.some((i) => groupedEvents[i].parked)) keep.add(k) })
  const plan = foldSegments(segs.length, keep, showAll)
  const thinkLabel = reasoning ? (thinking ? t('tool.thinkingNow') : thoughtLabel(t, reasoningMs)) : ''
  const shared: SegShared = { events: groupedEvents, descs, outcomes, running: !!running, curIdx, approvals, awaitingAnswer, sessionId, labelOf, pluginName, evidence }
  // key 认段里第一步做成的调用:没做成的步并进来、排到前面时,段不重挂(开着的不会被收起)
  const segKey = (sg: ProcSegment): string => `seg-${groupedEvents[sg.idx.find((i) => outcomes[i] === 'ok') ?? sg.idx[0]].id}`

  return (
    <>
      {(!!reasoning || groupedEvents.length > 0) && (
        <div className="tool-proc">
          {!!reasoning && <ThinkSeg reasoning={reasoning} label={thinkLabel} thinking={thinking} />}
          {plan.map((it) => typeof it === 'number'
            ? <Seg key={segKey(segs[it])} seg={segs[it]} live={it === liveSeg ? live : undefined} chips={chipsBySeg.get(it) || []} {...shared} />
            : (
              <div key={`fold-${it.at}`} className="tool-group" data-seg="more">
                <button className="tool-group-head" aria-expanded={false} onClick={() => setShowAll(true)}>
                  <span className="tool-group-ic"><ChevronRight size={13} /></span>
                  <span className="tool-group-sum">{t('tool.seg.more', { n: it.fold })}</span>
                </button>
              </div>
            ))}
        </div>
      )}
      {!!activeImageJobs.length && (
        <div className="image-generation-jobs" aria-busy="true">
          {activeImageJobs.map((event) => <ImageGenerationLoader key={event.id} />)}
        </div>
      )}
    </>
  )
}
