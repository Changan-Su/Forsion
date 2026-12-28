/**
 * Agent 私聊「像聊天」的界面零件(方案 docs/ToBeImproved/私聊聊天化方案_2026-12-18 · A,第一步界面):
 *  - DmContactBar:对话列顶上的联系人条(头像、名字、状态小字;右端「话题 N」)。点头像 / 名字开资料卡。没有「⋯」。
 *  - DmTopicRows:话题列表(联系人条弹出的、概览里话题卡的、手机原生抽屉的都是这一份数据)。点一行 = 对话跳到那一段。
 *  - DmTopicsCard:右栏「概览」里的话题卡(卡 id topics,顶替私聊 Desk 首页「委托与自主任务」)。
 *  - DmTimeRow / DmEmpty / DmWorkLine:时间行、没聊过时的空状态、「用了 N 分钟 · 看过程」。
 * 第二步:时间行在换话题时写上话题名,点名字能改名、能把这一段挪到别的话题(TopicEditPop);列表里也有聊天里自动分出的话题。
 */
import React, { Fragment, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { OverlayAt, nativeSheetPresenter, presentNativeMenu, presentNativePrompt, scrollToElement, type NativeChromeExtras, type NativeChromePageAction } from '@lcl/engine'
import { MessagesSquare } from 'lucide-react'
import { registerMessages, useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { useChildChat } from '../../stores/childChatStore'
import { agentName } from '../../agentName'
import { AgentAvatar, initialFor } from '../../components/AgentAvatar'
import { agentDescription } from '../../components/builtinAgentDescriptions'
import { displaySessionTitle } from '../../sessionTitle'
import { formatDateName, formatMessageTime, formatRowTime, formatTime } from '../../format/time'
import { useAttention } from '../../stores/attentionStore'
import { CHAT_TOPIC_PREFIX, dmPresence, dmTagsNow, refreshDmTags, useDmTags, useDmTopics, type DmTaskStart, type DmTopic } from './dm'
import { stopDmTask } from './dmTaskStop'
import { moveDmTopic, renameDmTopic } from '../../services/backendService'
import { targetForSession } from '../../services/engine/targets'

registerMessages({
  'dm.topics': { zh: '话题', en: 'Topics' },
  'dm.topicsN': { zh: '话题 {n}', en: 'Topics {n}' },
  'dm.topicsWaiting': { zh: '有话题在等你回复', en: 'A topic is waiting for you' },
  'dm.topics.older': { zh: '更早', en: 'Earlier' },
  'dm.topic.stop': { zh: '停下', en: 'Stop' },
  'dm.topic.open': { zh: '看这件任务', en: 'Open task' },
  'dm.tasks.now': { zh: '任务', en: 'Tasks' },
  'dm.topic.run': { zh: '在做', en: 'In progress' },
  'dm.topic.wait': { zh: '等你回复', en: 'Waiting for you' },
  'dm.topic.done': { zh: '做完了', en: 'Done' },
  'dm.topic.edit': { zh: '话题「{name}」', en: 'Topic "{name}"' },
  'dm.topic.rename': { zh: '改名', en: 'Rename' },
  'dm.topic.save': { zh: '保存', en: 'Save' },
  'dm.topic.moveTo': { zh: '这一段挪到', en: 'Move this part to' },
  'dm.topic.newTopic': { zh: '新话题', en: 'New topic' },
  'dm.topic.move': { zh: '挪过去', en: 'Move' },
  'dm.topic.failed': { zh: '没改成，稍后再试', en: 'Couldn’t change the topic. Try again later.' },
  'dm.st.online': { zh: '在线', en: 'Online' },
  'dm.st.typing': { zh: '正在输入…', en: 'Typing…' },
  'dm.st.working': { zh: '正在{title}…', en: 'Working on {title}…' },
  'dm.st.workingMore': { zh: '正在{title}… 等 {n} 件', en: 'Working on {title}… ({n} tasks)' },
  'dm.st.waiting': { zh: '等你回复', en: 'Waiting for you' },
  'dm.st.offline': { zh: '离线', en: 'Offline' },
  'dm.work.show': { zh: '看过程', en: 'Show work' },
  'dm.work.hide': { zh: '收起过程', en: 'Hide work' },
  'dm.work.took': { zh: '用了 {d}', en: 'Took {d}' },
  'dm.work.min': { zh: '{n} 分钟', en: '{n} min' },
  'dm.work.underMin': { zh: '不到 1 分钟', en: 'under a minute' },
  'dm.day.today': { zh: '今天', en: 'Today' },
  'dm.day.yesterday': { zh: '昨天', en: 'Yesterday' },
  'dm.greet': { zh: '你好，我是{name}。', en: 'Hi, I’m {name}.' },
  'dm.placeholder': { zh: '发消息给 {name}', en: 'Message {name}' },
  'dm.startOverConfirm': { zh: '归档这条对话并总结进记忆？', en: 'Archive this chat and save a summary to memory?' },
  'dm.openProfile': { zh: '{name} 的资料', en: '{name}’s profile' },
})

type T = ReturnType<typeof useI18n>['t']

const DAY = 86_400_000
const dayStart = (at: number): number => { const d = new Date(at); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }

/** 时间行的字:一天里第一行带日子(今天 14:02 / 昨天 21:14 / 周三 09:10 / 日期),其余只写时刻。 */
export function dmTimeLabel(at: number, withDay: boolean, t: T, now = Date.now()): string {
  if (!withDay) return formatTime(at)
  const days = Math.round((dayStart(now) - dayStart(at)) / DAY)
  if (days <= 0) return `${t('dm.day.today')} ${formatTime(at)}`
  if (days === 1) return `${t('dm.day.yesterday')} ${formatTime(at)}`
  if (days < 7) return `${formatDateName(new Date(at), 'weekdayShort')} ${formatTime(at)}`
  return formatMessageTime(at, { now })
}

/** 时间行。换了话题的那一行后面写话题名;点名字 = 改名 / 把这一段(这一行管到下一行之前的消息)挪到别的话题。
 *  从这里交出去的后台任务也写在这一行,点名字 = 看它的过程。聊天话题和任务同名时只写任务。 */
export function DmTimeRow({ at, withDay, topic, tasks, segment, sessionId }: { at: number; withDay: boolean; topic?: string; tasks?: DmTaskStart[]; segment?: string[]; sessionId?: string | null }): React.ReactElement {
  const { t } = useI18n()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const editable = !!topic && !!sessionId
  const showTopic = !!topic && !tasks?.some((x) => x.title === topic)
  return (
    <div className="t2-dm-time" data-dm-time="" data-dm-topic={topic || undefined}>
      {dmTimeLabel(at, withDay, t)}
      {showTopic && <span aria-hidden="true"> · </span>}
      {showTopic && (editable
        ? <button type="button" className="t2-dm-time-topic" aria-haspopup="dialog" aria-expanded={!!anchor} onClick={(e) => {
            const el = e.currentTarget
            if (anchor) { setAnchor(null); return }
            // 手机有原生半屏宿主:改名 / 挪段走原生菜单 + 原生输入框(和「话题」抽屉同一路);宿主没接住再画网页浮层
            if (nativeSheetPresenter()) { void editTopicNative(sessionId!, topic!, segment ?? [], t).then((ok) => { if (!ok) setAnchor(el) }); return }
            setAnchor(el)
          }}>{topic}</button>
        : <span className="t2-dm-time-topic">{topic}</span>)}
      {tasks?.map((x) => (
        <Fragment key={x.id}>
          <span aria-hidden="true"> · </span>
          <button type="button" className="t2-dm-time-topic" data-dm-task={x.id} disabled={!sessionId} onClick={() => openTask(sessionId!, x, t)}>{displaySessionTitle(x.title, t)}</button>
        </Fragment>
      ))}
      {anchor && editable && <TopicEditPop anchor={anchor} sessionId={sessionId!} topic={topic!} segment={segment ?? []} onClose={() => setAnchor(null)} />}
    </div>
  )
}

/** 手机:改话题名 / 挪段的原生版(桌面浮层 TopicEditPop 的同一套动作和词条)。宿主没接住 → false(调用方退回网页浮层);
 *  用户关掉半屏 / 输入框取消 = 接住了、什么也不做。写完重拉一次;失败给一句提示。 */
let nativeTopicEditing = false
async function editTopicNative(sessionId: string, topic: string, segment: string[], t: T): Promise<boolean> {
  // 连点两下:第二下不再起一张(安卓起第二张会把第一张顶掉,流程断在半路)
  if (nativeTopicEditing) return true
  nativeTopicEditing = true
  try {
    const others = [...new Set(dmTagsNow(sessionId).map((x) => x.topic))].filter((x) => x !== topic)
    const MOVE = 'move:', NEW = 'new'
    const out = await presentNativeMenu({
      title: t('dm.topic.edit', { name: topic }),
      sections: [
        { items: [{ id: 'rename', label: t('dm.topic.rename') }] },
        ...(segment.length ? [{ title: t('dm.topic.moveTo'), items: [...others.map((x) => ({ id: MOVE + x, label: x })), { id: NEW, label: t('dm.topic.newTopic') }] }] : []),
      ],
    })
    if (!out.handled) return false
    const id = out.value?.id
    if (!id) return true
    // 输入框:宿主没接住 = undefined(退回网页浮层,别当成取消);取消 = null;话题名照引擎的规矩截到 40 字
    const ask = (title: string, initial: string, confirm: string): Promise<string | null | undefined> =>
      presentNativePrompt({ title, initial, ...(initial ? {} : { placeholder: t('dm.topic.newTopic') }), confirm, cancel: t('common.cancel') })
        .then((r) => (!r.handled ? undefined : r.value ? [...r.value.text.trim()].slice(0, 40).join('').trim() || null : null))
    const target = targetForSession(sessionId)
    let job: Promise<unknown> | null = null
    if (id === 'rename') {
      const to = await ask(t('dm.topic.rename'), topic, t('dm.topic.save'))
      if (to === undefined) return false
      if (to && to !== topic) job = renameDmTopic(target, sessionId, topic, to)
    } else if (segment.length) {
      const to = id === NEW ? await ask(t('dm.topic.newTopic'), '', t('dm.topic.move')) : id.startsWith(MOVE) ? id.slice(MOVE.length) : null
      if (to === undefined) return false
      if (to && to !== topic) job = moveDmTopic(target, sessionId, segment, to)
    }
    // 失败:提示一句,并重拉一次(名字可能已被别处改掉,下次从现在的样子开始)
    if (job) await job.then(() => refreshDmTags(sessionId), () => { useApp.getState().toast(t('dm.topic.failed')); return refreshDmTags(sessionId) })
    return true
  } finally {
    nativeTopicEditing = false
  }
}

/** 改话题名 / 把这一段挪到别的话题(新名字也行)。写完重拉一次;失败给一句提示,不改界面上的名字。 */
function TopicEditPop({ anchor, sessionId, topic, segment, onClose }: { anchor: HTMLElement; sessionId: string; topic: string; segment: string[]; onClose: () => void }): React.ReactElement {
  const { t } = useI18n()
  const ref = useRef<HTMLDivElement | null>(null)
  const tags = useDmTags(sessionId)
  const others = [...new Set(tags.map((x) => x.topic))].filter((x) => x !== topic)
  const [name, setName] = useState(topic)
  const [fresh, setFresh] = useState('')
  const [busy, setBusy] = useState(false)
  // 开着的时候这一行的话题名或这一段变了(别处改了名、重拉到新的):关掉,免得对着旧的名字 / 旧的一段写
  const opened = useRef({ topic, segment: segment.join(',') })
  useEffect(() => { if (opened.current.topic !== topic || opened.current.segment !== segment.join(',')) onClose() }, [topic, segment, onClose])
  useEffect(() => {
    const down = (e: PointerEvent): void => {
      const n = e.target instanceof Node ? e.target : null
      if (n && (ref.current?.contains(n) || anchor.contains(n))) return
      onClose()
    }
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true) }
  }, [anchor, onClose])
  const act = (job: Promise<unknown>): void => {
    setBusy(true)
    void job.then(() => refreshDmTags(sessionId)).then(onClose, () => { setBusy(false); useApp.getState().toast(t('dm.topic.failed')) })
  }
  const target = targetForSession(sessionId)
  const rename = (): void => { const to = name.trim(); if (to && to !== topic) act(renameDmTopic(target, sessionId, topic, to)); else onClose() }
  const move = (to: string): void => { const v = to.trim(); if (v && v !== topic && segment.length) act(moveDmTopic(target, sessionId, segment, v)) }
  const r = anchor.getBoundingClientRect()
  return createPortal(
    <OverlayAt className="t2-dm-topics-pop t2-dm-topic-edit" x={r.left} y={r.bottom + 6} margin={8} innerRef={(el) => { ref.current = el }}>
      <div className="t2-dm-topic-edit-head">{t('dm.topic.edit', { name: topic })}</div>
      <form className="t2-dm-topic-edit-row" onSubmit={(e) => { e.preventDefault(); rename() }}>
        <input aria-label={t('dm.topic.rename')} value={name} maxLength={40} disabled={busy} onChange={(e) => setName(e.target.value)} autoFocus />
        <button type="submit" disabled={busy || !name.trim() || name.trim() === topic}>{t('dm.topic.save')}</button>
      </form>
      {segment.length > 0 && <>
        <div className="t2-dm-topic-edit-head">{t('dm.topic.moveTo')}</div>
        {others.map((x) => <button key={x} type="button" className="t2-dm-topic" disabled={busy} onClick={() => move(x)}><span className="t2-dm-topic-title">{x}</span></button>)}
        <form className="t2-dm-topic-edit-row" onSubmit={(e) => { e.preventDefault(); move(fresh) }}>
          <input aria-label={t('dm.topic.newTopic')} placeholder={t('dm.topic.newTopic')} value={fresh} maxLength={40} disabled={busy} onChange={(e) => setFresh(e.target.value)} />
          <button type="submit" disabled={busy || !fresh.trim()}>{t('dm.topic.move')}</button>
        </form>
      </>}
    </OverlayAt>,
    document.body,
  )
}

/** 「用了 N 分钟 · 看过程」:过程(思考 / 工具)照常跑,只是收起来不摆在聊天里;点了展开这一条的过程行。 */
export function DmWorkLine({ spanMs, open, onToggle, summary }: { summary?: string; spanMs: number | null; open: boolean; onToggle: () => void }): React.ReactElement {
  const { t } = useI18n()
  const d = spanMs == null ? null : spanMs < 60_000 ? t('dm.work.underMin') : t('dm.work.min', { n: Math.round(spanMs / 60_000) })
  return (
    <div className="t2-dm-work" data-dm-work={open ? 'open' : 'closed'}>
      {summary ? <span>{summary}</span> : d && <span>{t('dm.work.took', { d })}</span>}
      {(summary || d) && <span aria-hidden="true"> · </span>}
      <button type="button" aria-expanded={open} onClick={onToggle}>{t(open ? 'dm.work.hide' : 'dm.work.show')}</button>
    </div>
  )
}

/** 话题那一行右边的字:等你回复 / 在做 / 做完了(没看)/ 最近提到的时间。 */
/** 聊天里的话题名是用户 / 判官起的原文,不经会话标题的占位翻译(用户起名「New Chat」也原样显示)。 */
function topicTitle(x: DmTopic, t: T): string {
  return x.id.startsWith(CHAT_TOPIC_PREFIX) ? (x.title ?? '') : displaySessionTitle(x.title, t)
}

function topicState(x: DmTopic, t: T): string {
  if (x.status === 'wait') return t('dm.topic.wait')
  if (x.status === 'run') return t('dm.topic.run')
  if (x.status === 'done') return t('dm.topic.done')
  return x.at ? formatRowTime(x.at) : ''
}

/** 在这条私聊右边的面板里打开一件任务的过程(手机是盖上来的那一页)。 */
export function openTask(sessionId: string, x: Pick<DmTopic, 'id' | 'title'>, t: T): void {
  useChildChat.getState().open(sessionId, { id: x.id, sessionId: x.id, title: displaySessionTitle(x.title, t) })
}

/** 点一行 = 对话跳到那一段(任务是写着它名字的时间行);那一段不在当前页上就在右边打开它。
 *  在等用户的任务跳过去的同时也打开:计划审批这类等待只能在任务自己那里处理。 */
export function jumpToTopic(sessionId: string, topic: Pick<DmTopic, 'id' | 'title'> & { status?: DmTopic['status'] }, t: T, from?: Element | null): void {
  // 同一条私聊开在两格里时:先找带着焦点的那一格,再退到第一格
  const views = Array.from(document.querySelectorAll<HTMLElement>(`.t2-chat-view[data-session-id="${CSS.escape(sessionId)}"]`))
  const view = (from && views.find((v) => v.contains(from))) || views[0]
  const root = view?.querySelector<HTMLElement>('.t2-stream') ?? null
  // 聊天里的话题(id = chat:名字):跳到这个话题最近一次出现的时间行;不在当前页上就什么也不做(没有子会话可开)
  const chat = topic.id.startsWith(CHAT_TOPIC_PREFIX) ? topic.id.slice(CHAT_TOPIC_PREFIX.length) : null
  const el = chat != null
    ? [...(root?.querySelectorAll<HTMLElement>(`[data-dm-topic="${CSS.escape(chat)}"]`) ?? [])].pop() ?? null
    : root?.querySelector<HTMLElement>(`[data-dm-task="${CSS.escape(topic.id)}"]`)?.closest<HTMLElement>('.t2-dm-time')
      ?? root?.querySelector<HTMLElement>(`[data-child-session="${CSS.escape(topic.id)}"]`)?.closest<HTMLElement>('.t2-asst') ?? null
  if (root && el) {
    const flash = (): void => { el.classList.add('t2-jump-flash'); window.setTimeout(() => el.classList.remove('t2-jump-flash'), 1100) }
    scrollToElement(root, el, 24, flash)
    if (chat == null && topic.status === 'wait') openTask(sessionId, topic, t)
    return
  }
  if (chat == null) openTask(sessionId, topic, t)
}

export function DmTopicRows({ topics, onPick, limit }: { topics: DmTopic[]; onPick: (x: DmTopic) => void; limit?: number }): React.ReactElement {
  const { t } = useI18n()
  const recent = topics.filter((x) => !x.older)
  const older = topics.filter((x) => x.older)
  const shown = limit ? topics.slice(0, limit) : recent // 卡里那 6 行:排好序的前 6 个(「更早」排在最后,只剩它们时也有行)
  const row = (x: DmTopic): React.ReactElement => (
    <button key={x.id} type="button" className="t2-dm-topic" data-topic={x.id} data-status={x.status || 'seen'} onClick={() => onPick(x)}>
      <span className="t2-dm-topic-title">{topicTitle(x, t)}</span>
      <span className={`t2-dm-topic-state${x.status === 'wait' ? ' wait' : ''}`}>{topicState(x, t)}</span>
      {x.status === 'wait' && <i className="t2-dm-wait-dot" aria-hidden="true" />}
    </button>
  )
  return (
    <div className="t2-dm-topics" role="list">
      {shown.map(row)}
      {!limit && older.length > 0 && (
        <details className="t2-dm-topics-older">
          <summary>{t('dm.topics.older')} · {older.length}</summary>
          {older.map(row)}
        </details>
      )}
    </div>
  )
}

/** 「话题」全部列表:桌面是贴着按钮的浮层;手机有原生半屏宿主时走原生底部抽屉(同一份数据),没有宿主再画浮层。 */
function openTopicsNative(topics: DmTopic[], t: T, pick: (x: DmTopic) => void): Promise<boolean> {
  const recent = topics.filter((x) => !x.older)
  const older = topics.filter((x) => x.older)
  const item = (x: DmTopic) => ({ id: x.id, label: topicTitle(x, t), detail: topicState(x, t) })
  return presentNativeMenu({
    title: t('dm.topics'),
    sections: [{ items: recent.map(item) }, ...(older.length ? [{ title: t('dm.topics.older'), items: older.map(item) }] : [])],
  }).then((out) => {
    if (!out.handled) return false
    const hit = out.value && topics.find((x) => x.id === out.value!.id)
    if (!hit) return true
    if (hit.status !== 'run' || !activeDmTasks([hit]).length) { pick(hit); return true }
    // 抽屉的一行只有一个点击区,放不下「停下」:在做的任务点了再问一层
    return presentNativeMenu({
      title: topicTitle(hit, t),
      sections: [{ items: [{ id: 'open', label: t('dm.topic.open') }, { id: 'stop', label: t('dm.topic.stop') }] }],
    }).then((next) => {
      if (next.handled && next.value?.id === 'stop') void stopDmTask(hit.id)
      else if (!next.handled || next.value?.id === 'open') pick(hit)
      return true
    })
  })
}

/** 贴着 `anchor` 的小浮层外壳:点外面、按 Escape 都收起。`align='end'` 右对齐(「话题」按钮),`'start'` 左对齐(状态小字)。 */
function DmPop({ anchor, align, className, label, onClose, children }: {
  anchor: HTMLElement; align: 'start' | 'end'; className?: string; label: string; onClose: () => void; children: React.ReactNode
}): React.ReactElement {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const down = (e: PointerEvent): void => {
      const n = e.target instanceof Node ? e.target : null
      if (n && (ref.current?.contains(n) || anchor.contains(n))) return
      onClose()
    }
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true) }
  }, [anchor, onClose])
  const r = anchor.getBoundingClientRect()
  const inside = r.height > 160 // 贴着整列(原生栏的退路)时放在列里面的右上角
  const end = align === 'end'
  const x = end ? (inside ? r.right - 8 : r.right) : r.left - 8
  return createPortal(
    <OverlayAt className={className ? `t2-dm-topics-pop ${className}` : 't2-dm-topics-pop'} x={x} y={inside ? r.top + 8 : r.bottom + 6} alignEnd={end} margin={8}
      role="group" aria-label={label} innerRef={(el) => { ref.current = el }}>
      {children}
    </OverlayAt>,
    document.body,
  )
}

/** 在做或在等用户的后台任务。聊天里自己起的话题(`CHAT_TOPIC_PREFIX`)背后没有会话,不算。 */
export function activeDmTasks(topics: DmTopic[]): DmTopic[] {
  return topics.filter((x) => (x.status === 'run' || x.status === 'wait') && !x.id.startsWith(CHAT_TOPIC_PREFIX))
}

/** 状态小字点开的那几行:点任务名跳到聊天里它开始的位置,在做的可以直接停。 */
function DmTaskRow({ task, onPick }: { task: DmTopic; onPick: (x: DmTopic) => void }): React.ReactElement {
  const { t } = useI18n()
  const [stopping, setStopping] = useState(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const stop = (): void => {
    setStopping(true)
    // stopDmTask 等列表刷新完才返回:停成了这一行多半已经消失;还在(没停成、刷新失败)就放开让用户再点
    void stopDmTask(task.id).then(() => { if (mounted.current) setStopping(false) })
  }
  return (
    <div className="t2-dm-task" data-dm-task={task.id} data-status={task.status}>
      <button type="button" className="t2-dm-task-main" onClick={() => onPick(task)}>
        <span className="t2-dm-task-name">{topicTitle(task, t)}</span>
        <span className="t2-dm-task-state">{topicState(task, t)}</span>
      </button>
      {task.status === 'run' && (
        <button type="button" className="t2-dm-task-stop" disabled={stopping} aria-label={`${t('dm.topic.stop')} ${topicTitle(task, t)}`} onClick={stop}>{t('dm.topic.stop')}</button>
      )}
    </div>
  )
}

/** 「话题 N」按钮 + 它弹出的全部列表(联系人条和概览话题卡卡头共用)。 */
export function useTopicsOpener(sessionId: string, topics: DmTopic[]): { open: (el: HTMLElement) => void; pop: React.ReactNode } {
  const { t } = useI18n()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const from = useRef<HTMLElement | null>(null)
  const pick = (x: DmTopic): void => jumpToTopic(sessionId, x, t, from.current)
  const open = (el: HTMLElement): void => {
    from.current = el
    if (anchor) { setAnchor(null); return }
    if (nativeSheetPresenter()) { void openTopicsNative(topics, t, pick).then((ok) => { if (!ok) setAnchor(el) }); return }
    setAnchor(el)
  }
  const close = (): void => setAnchor(null)
  const pop = anchor ? (
    <DmPop anchor={anchor} align="end" label={t('dm.topics')} onClose={close}>
      <DmTopicRows topics={topics} onPick={(x) => { close(); pick(x) }} />
    </DmPop>
  ) : null
  return { open, pop }
}

/** 联系人条的数据(桌面的联系人条和手机原生顶栏读同一份):名字、头像、状态小字、话题。 */
export function useDmContact(sessionId: string | null, slug: string, running: boolean) {
  const { t } = useI18n()
  const def = useApp((s) => s.agentDefs.find((a) => a.slug === slug))
  const defs = useApp((s) => s.agentDefs)
  const url = useApp((s) => s.agentAvatars[slug])
  const online = useApp((s) => s.connState === 'ok')
  const awaiting = useAttention((s) => !!sessionId && !!s.dm[sessionId]?.awaiting)
  const askedYou = useApp((s) => !!sessionId && !!s.sessions.find((x) => x.id === sessionId)?.awaiting_user)
  const topics = useDmTopics(sessionId)
  const name = agentName(def) || slug
  const names = defs.map((a) => agentName(a))
  const p = dmPresence({ online, running, waiting: awaiting || askedYou, topics })
  // 话题标题可能很长:状态小字里只放前 24 个字(原生栏的副标题有长度上限,超了整条栏会退回网页栏)
  const clip = (x: string): string => (Array.from(x).length > 24 ? `${Array.from(x).slice(0, 24).join('')}…` : x)
  const status = p.kind === 'working'
    ? (p.more > 0 ? t('dm.st.workingMore', { title: clip(displaySessionTitle(p.title, t)), n: p.more + 1 }) : t('dm.st.working', { title: clip(displaySessionTitle(p.title, t)) }))
    : t(`dm.st.${p.kind}`)
  // 「话题 N」的 N 不含「更早」那组(方案 a.html「定下来的细节」);只剩更早的话题时按钮照样在,只写「话题」,点开够得着
  const recent = topics.filter((x) => !x.older).length
  const label = recent ? t('dm.topicsN', { n: recent }) : t('dm.topics')
  return { name, names, url, presence: p.kind, status, topics, recent, label, waiting: topics.some((x) => x.status === 'wait') }
}

export function DmContactBar({ sessionId, slug, running, onProfile, profileOpen }: {
  sessionId: string | null
  slug: string
  running: boolean
  onProfile: (anchor: HTMLElement, from: 'avatar' | 'name') => void
  profileOpen?: 'avatar' | 'name'
}): React.ReactElement {
  const { t } = useI18n()
  const c = useDmContact(sessionId, slug, running)
  const { open, pop } = useTopicsOpener(sessionId || '', c.topics)
  const tasks = sessionId ? activeDmTasks(c.topics) : []
  const [statusAt, setStatusAt] = useState<HTMLElement | null>(null)
  // 最后一件停下 / 做完时按钮变回普通文字,浮层跟着收;不清掉的话下一件任务开始时它会自己弹出来
  useEffect(() => { if (!tasks.length) setStatusAt(null) }, [tasks.length])
  const hit = (from: 'avatar' | 'name') => ({
    role: 'button' as const, tabIndex: 0, 'aria-label': t('dm.openProfile', { name: c.name }), 'aria-expanded': profileOpen === from, 'data-profile-hit': from,
    onClick: (e: React.MouseEvent<HTMLElement>) => onProfile(e.currentTarget, from),
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onProfile(e.currentTarget, from) } },
  })
  return (
    <div className="t2-dm-bar" data-dm-bar={slug} data-presence={c.presence}>
      <span className="t2-dm-bar-avatar" {...hit('avatar')}><AgentAvatar name={c.name} url={c.url} siblings={c.names} fill /></span>
      <span className="t2-dm-bar-id">
        <span className="t2-dm-bar-name" {...hit('name')}>{c.name}</span>
        {tasks.length
          ? <button type="button" className="t2-dm-bar-status" data-dm-status={c.presence} aria-haspopup="dialog" aria-expanded={!!statusAt} title={t('dm.tasks.now')}
              onClick={(e) => { const el = e.currentTarget; setStatusAt((at) => (at ? null : el)) }}>{c.status}</button>
          : <span className="t2-dm-bar-status" data-dm-status={c.presence}>{c.status}</span>}
      </span>
      <span className="grow" />
      {sessionId && c.topics.length > 0 && (
        <button type="button" className="t2-dm-bar-topics" data-dm-topics={c.recent} title={c.waiting ? t('dm.topicsWaiting') : undefined}
          onClick={(e) => open(e.currentTarget)}>
          {c.label}{c.waiting && <i className="t2-dm-wait-dot" aria-hidden="true" />}
        </button>
      )}
      {pop}
      {statusAt && sessionId && tasks.length > 0 && (
        <DmPop anchor={statusAt} align="start" className="t2-dm-tasks-pop" label={t('dm.tasks.now')} onClose={() => setStatusAt(null)}>
          {tasks.map((x) => <DmTaskRow key={x.id} task={x} onPick={(hitTask) => { setStatusAt(null); jumpToTopic(sessionId, hitTask, t, statusAt) }} />)}
        </DmPop>
      )}
    </div>
  )
}

/** 手机原生顶栏(私聊聊天化方案 A):左胶囊 = 头像 + 名字,名字下面一行状态小字,点了开资料卡;右胶囊头上「话题 N」,
 *  点了从底部升起「话题」抽屉(原生半屏菜单)。交给对话页的 `useChatPageMenu`,和它的「⋯」并在同一份 extras 里。
 *  老外壳不认头像 / 叠放 / 按钮:标题照样是「名字 | 状态」、点了开资料卡;「话题」另在「⋯」里留一行,不会够不着。 */
export function useDmNativeChrome(sessionId: string | null, slug: string, running: boolean, onProfile: () => void): Pick<NativeChromeExtras, 'title' | 'contact' | 'chip'> & { topicsRow?: NativeChromePageAction; pop: React.ReactNode } {
  const { t } = useI18n()
  const c = useDmContact(sessionId, slug, running)
  const { open, pop } = useTopicsOpener(sessionId || '', c.topics)
  // 原生抽屉出不来(没有宿主 / 宿主拒了)时退回网页浮层,贴着对话列右上角 —— 联系人条这时让给了原生栏,不能两头都够不着
  const openTopics = (): void => {
    const col = sessionId ? document.querySelector<HTMLElement>(`.t2-chat-view[data-session-id="${CSS.escape(sessionId)}"] .t2-chat-col`) : null
    if (col) open(col)
  }
  const chip = sessionId && c.topics.length ? { label: c.label, dot: c.waiting, run: openTopics } : undefined
  return {
    pop,
    title: { sub: c.status, run: onProfile },
    contact: { label: t('dm.openProfile', { name: c.name }), initial: initialFor(c.name, c.names), name: c.name, ...(c.url ? { src: c.url } : {}) },
    ...(chip ? { chip, topicsRow: { id: 'dm-topics', label: chip.label, icon: MessagesSquare, run: openTopics } } : {}),
  }
}

/** 没聊过的 Agent:头像、名字、一句简介,下面是一句固定的招呼(界面显示,不过模型、不进对话记录)。没有卜算子建议、没有示例问题。 */
function useDmHero(slug: string) {
  const { t } = useI18n()
  const def = useApp((s) => s.agentDefs.find((a) => a.slug === slug))
  const names = useApp((s) => s.agentDefs).map((a) => agentName(a))
  const url = useApp((s) => s.agentAvatars[slug])
  const name = agentName(def) || slug
  const about = def ? agentDescription({ slug: def.slug, description: def.description || '' }, t).trim() : ''
  const hero = (
    <div className="t2-dm-empty-hero" data-dm-hero={slug}>
      <span className="t2-dm-empty-avatar"><AgentAvatar name={name} url={url} siblings={names} fill /></span>
      <div className="t2-dm-empty-name">{name}</div>
      {about && <div className="t2-dm-empty-about">{about}</div>}
    </div>
  )
  return { name, names, url, hero }
}

/** 聊过以后,头像、名字、简介留在线的最上面(方案 a.html「空状态的招呼」):只在翻到最早那一页时画。 */
export function DmHero({ slug }: { slug: string }): React.ReactElement {
  return useDmHero(slug).hero
}

export function DmEmpty({ slug }: { slug: string }): React.ReactElement {
  const { t } = useI18n()
  const { name, names, url, hero } = useDmHero(slug)
  const [now] = useState(() => Date.now())
  return (
    <div className="t2-dm-empty" data-dm-empty={slug}>
      {hero}
      <DmTimeRow at={now} withDay />
      <div className="t2-asst" data-dm="" data-dm-greeting="">
        <div className="t2-avatar"><AgentAvatar name={name} url={url} siblings={names} fill /></div>
        <div className="t2-asst-col"><div className="t2-content">{t('dm.greet', { name })}</div></div>
      </div>
    </div>
  )
}
