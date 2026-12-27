/** 内置通知事件接线(仅主窗 Root 装一次):把现有系统事件流翻成右上角通知。
 *  - 智库同步(读状态源,syncNotices.ts):进出错 / 一轮多了没传上的文件 / 有了等你定才弹,说清哪个库、哪个文件;一轮跑完弹完成(事件默认关)
 *  - remotesync:一轮结束按报告弹完成/失败/冲突
 *  - agent 会话:runningBySession 键消失 = run 结束;当前正看的会话不打扰,后台会话才提醒
 *  - 本机任务停下来等用户(只有桌面壳有这条流):waitingNotify.ts
 *  - 笔记正文 `@remind:2026-09-01T09:00`:到点弹一条,点「查看」跳回那篇笔记
 *  收件箱新消息在 inboxStore 轮询处就地接线(检测逻辑在那边)。文案走 appStore.tr(bootstrap 注入)。 */
import { useApp } from './appStore'
import { notifyApp, openOsNotice, useNotifications, windowInFront } from './notificationStore'
import { ipcErrorText } from '../ipcError'
import { useMdMarkStore } from '../amadeus/store/mdMarkStore'
import { usePageStore } from '../amadeus/store/pageStore'
import { openNoteAtHeading } from '../amadeusNav'
import { toLocalDate } from '../views/calendar/dateUtils'
import type { MdMark } from '@amadeus-shared/mdMarks'
import type { SyncFeedReport } from '../../../shared/vaultSync'
import { translate } from '../i18n'
import { claimLegacyStopNotice, ensureVaultSyncSubscribed, feedsOf, useVaultSyncRaw } from '../sync/vaultSyncStore'
import { newLegacyStopMemo, takeFollowed, takeLegacyStopNotice, takeSyncNotices, type FeedMemo } from '../sync/syncNotices'
import { isFullSync } from '../sync/v2/mode'
import type { StatusBindingExtras } from '../sync/v2/feed'
import { requestVaultSyncPanel } from '../sync/panelBus'
import { openSyncSettings } from '../sync/vaultSyncActions'
import { failureCodeKey, failureText, followedText } from '../sync/vaultSyncText'
import { openPenzorSync, penzorSyncReady } from '../services/syncSetup'
import { checkQuotaAlerts } from './quotaAlerts'
import { sessionOnScreen } from './childChatStore'

/** 已弹过的提醒(localStorage:key → 弹出时刻)。key **不含行号** —— 行号会随编辑上下漂,
 *  用「路径 + 提醒时刻 + 文本」才认得出是同一条。7 天前的条目每次启动顺手清掉。 */
const FIRED_KEY = 'forsion.noteRemind.fired'
const WEEK = 7 * 24 * 3600_000
/** 迟到多久就不补弹了:关着应用错过的提醒开机补一条有用,补一周前的只是噪音。 */
const CATCHUP = 24 * 3600_000

function readFired(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(FIRED_KEY) || '{}') as Record<string, number>
    const now = Date.now()
    return Object.fromEntries(Object.entries(raw).filter(([, t]) => now - t < WEEK))
  } catch { return {} }
}

/** 一条提醒的去重键。
 *  **不含行号** —— 行号随编辑上下漂,同一条提醒会被当成新的重复弹。
 *  **含 vault** —— `m.path` 是库内相对路径,两个库里常见的同名模板(`Daily.md`)如果时刻与文本也一样,
 *  第一个库弹过就会把第二个库的静默压掉(Codex 评审)。 */
export const remindKey = (vault: string, m: Pick<MdMark, 'path' | 'remind' | 'text'>): string =>
  `${vault}|${m.path}|${m.remind}|${m.text}`

/** 此刻该弹哪些提醒:到点了、还没迟到太久、且没弹过。纯函数,单测在 notificationWiring.test.ts。 */
export function pendingReminders(marks: MdMark[], now: number, fired: Record<string, number>, vault: string): MdMark[] {
  return marks.filter((m) => {
    if (!m.remind) return false
    const at = toLocalDate(m.remind.split('/')[0]).getTime()
    return at <= now && now - at < CATCHUP && !fired[remindKey(vault, m)]
  })
}

/** 一轮活动轮询里,哪些 Historian 提名(action=harness_candidates)是「这轮才出现的」,以及轮询后的已见集合。
 *  首轮(seen=null)一律不报 —— 打开一个旧会话不该被过去的提名轰炸;之后按活动 id 去重。
 *  判定与记账放同一个函数:调用方只拿返回值,不可能先记后判(那会让首轮全部漏成「新」)。
 *  接线在 chat2/HistorianStatus(它本来就每 2.5s 轮询会话活动),这里只放纯逻辑好单测。 */
const NOMINATION_ACTIONS = new Set(['harness_candidates', 'harness_adopted', 'harness_confirm', 'project_memory_candidates', 'project_memory_compacted'])
export function takeFreshNominations<T extends { id: string; action: string }>(activity: T[], seen: ReadonlySet<string> | null): { fresh: T[]; seen: Set<string> } {
  // harness_adopted(10-04):后台提名被直接写进了进化记录 —— 同样要告诉用户,只是按钮不同(去看 / 撤销,而不是去复盘)。
  // harness_confirm / project_memory_candidates(10-04):带网址、命令或权限字眼的候选,后台没有写,等用户逐条点头 —— 不提醒就没人知道有东西在等。
  // project_memory_compacted(10-05):项目记忆写满被压缩了一遍(有损)—— 不提醒,用户不打开项目详情就不知道有原句被合并 / 去掉、还能恢复。
  const fresh = seen ? activity.filter((a) => NOMINATION_ACTIONS.has(a.action) && !seen.has(a.id)) : []
  const next = new Set(seen ?? [])
  for (const a of activity) next.add(a.id)
  return { fresh, seen: next }
}

const tr = (k: string, vars?: Record<string, string | number>): string => useApp.getState().tr(k, vars)

function syncRoundErrorText(error: string, errorCode?: string): string {
  const hint = errorCode === 'server' ? 'vsync.code.server' : errorCode === 'busy' ? 'vsync.code.fileBusy' : failureCodeKey(errorCode)
  if (hint) return translate(hint)
  if (!error) return translate('vsync.error')
  // IPC unwraps Electron errors. A filesystem error can still include "EBUSY: …" and a path.
  const message = ipcErrorText(error)
  const code = message.replace(/^Error:\s*/, '').split(':', 1)[0]
  const key = failureCodeKey(code)
  return key ? translate(key) : message
}

let installed = false
export function installNotificationWiring(): void {
  if (installed) return
  installed = true

  // A. 智库同步(旧的文件夹 / 条目同步 + 整库镜像 + 新同步):读状态源,状态转移才弹、启动时读到的不弹(syncNotices.ts)。
  //    远程服务按它的报告在 B 里弹。
  ensureVaultSyncSubscribed()
  let syncMemo: Map<string, FeedMemo> | null = null
  const vaultName = (v: SyncFeedReport['vault']): string =>
    v.side === 'cloud' || !v.root ? translate('vsync.rec.mirror') : (v.root.split(/[\\/]/).filter(Boolean).pop() ?? v.root)
  const viewAction = { label: tr('ntf.syncView'), run: () => { if (!requestVaultSyncPanel()) openSyncSettings() } }
  // The notification can be queued in the background. Keep its actual id until dismissed,
  // independent of the completion preference and whether we observed the running poll.
  const syncErrors = new Map<string, { feed: string; root: string | null; since: number; id: string }>()
  const onFeeds = (errorsOnly: boolean): void => {
    const feeds = feedsOf(useVaultSyncRaw.getState())
    const { notices, memo } = takeSyncNotices(syncMemo, feeds, errorsOnly)
    for (const card of syncErrors.values()) {
      // content:other only exists while there are failures outside the notes folder.
      const source = card.feed === 'content:other' ? 'content' : card.feed
      const feed = feeds.find(f => f.id === source)
      if (!feed || feed.vault.root !== card.root || feed.phase !== 'idle' || feed.error ||
          !feed.lastSyncAt || feed.lastSyncAt <= card.since) continue
      if (card.feed === 'content:other') {
        if (feeds.some(f => f.id === card.feed)) continue
      } else if (feed.pendingChanges || feed.failures.length || feed.failuresTotal) continue
      useNotifications.getState().dismiss(card.id)
    }
    syncMemo = memo
    for (const n of notices) {
      if (n.kind === 'error' || n.kind === 'failed') {
        const dedupeKey = `sync.${n.kind}:${n.feed}`
        const feed = feeds.find(f => f.id === (n.feed === 'content:other' ? 'content' : n.feed))!
        let text: string
        if (n.kind === 'error') {
          text = translate('vsync.ntf.error', { name: vaultName(n.vault), e: syncRoundErrorText(n.error, n.errorCode) })
        } else {
          const first = n.failures[0]
          const reason = failureText(first, n.target)
          text = n.failures.length > 1 ? translate('vsync.ntf.failedMore', { path: first.path, more: n.failures.length - 1, reason }) : translate('vsync.ntf.failed', { path: first.path, reason })
        }
        const id = notifyApp({ event: 'sync.error', level: 'error', text, dedupeKey, action: viewAction,
          onClose: () => { syncErrors.delete(dedupeKey) } })
        if (id) syncErrors.set(dedupeKey, { feed: n.feed, root: feed.vault.root, since: feed.lastSyncAt ?? 0, id })
      } else if (n.kind === 'review') {
        notifyApp({ event: 'sync.error', level: 'warning', text: translate('vsync.ntf.review', { name: vaultName(n.vault), n: n.n }), dedupeKey: `sync.review:${n.feed}`, action: viewAction })
      } else {
        notifyApp({ event: 'sync.doneOnline', level: 'success', text: tr('ntf.syncDone'), dedupeKey: 'sync.done' })
      }
    }
  }
  // 「旧同步已停」:独立于上面的变化检测(首次见到也要说),先认领、拿到 true 才弹一次(syncNotices.ts takeLegacyStopNotice);
  //  不受「同步出错」开关约束(12-13 用户定:总是弹一次),总开关照旧。
  //  认领失败的下次状态变化(至少每 30 秒 now 走一格)再试。
  const legacyStopMemo = newLegacyStopMemo()
  const onLegacyStop = (): void => {
    void takeLegacyStopNotice(legacyStopMemo, useVaultSyncRaw.getState().legacyStop, claimLegacyStopNotice, (noticeId) => {
      notifyApp({
        event: 'sync.error', level: 'warning',
        title: translate('ssync.legacy.disabled.title'), text: translate('ssync.legacy.disabled.desc'),
        dedupeKey: `sync.legacyStop:${noticeId}`, action: viewAction,
        ignoreEventPref: true, // 总是弹一次:同步通知关了也照样说(认领 true 才到这里,一个 noticeId 一次)
      })
    }, isFullSync)
  }
  onLegacyStop()
  // 应用内改名、云端已经自动跟过去的:只告知,点开是同步记录
  const followedSeen = new Set<string>(), openedAt = Date.now()
  const onFollowed = (): void => {
    const v2 = useVaultSyncRaw.getState().v2
    if (!v2?.decideV1) return
    const moves = v2.bindings.flatMap((b) => (b as StatusBindingExtras).review?.decide?.followed ?? [])
    for (const m of takeFollowed(followedSeen, moves, openedAt)) {
      notifyApp({
        event: 'sync.moved', level: 'success', title: translate('vsync.ntf.followed'), text: followedText(m), dedupeKey: `sync.moved:${m.id}`,
        action: { label: translate('vsync.ntf.records'), run: () => { void import('../sync/SyncRecordList').then((x) => x.openSyncRecords()) } },
      })
    }
  }
  useVaultSyncRaw.subscribe((st, prev) => {
    if (st.v2 !== prev.v2) onFollowed()
    // A binding's first status and its retry can both arrive without a content update.
    const v2Only = st.legacy === prev.legacy && st.entryVaults === prev.entryVaults && st.content === prev.content && st.pinnedRoot === prev.pinnedRoot
    if (!v2Only || st.v2 !== prev.v2) onFeeds(v2Only)
    onLegacyStop()
  })

  // B. remotesync:running true→false 收一份报告。
  let remoteWas = false
  const remoteErrors = new Map<string, { id: string; at: number }>()
  // 蓬洲云额度满:服务端对放不下的逐个回 413,文件留在本地。只在刚满的那一轮提醒一次(之后每 5 分钟一轮不再刷),
  // 换成人话 + 「查看」到蓬洲云「同步」页;额度回来(某轮没有额度错误)再重新武装。
  // 只认服务端的错误码(413 + {"code":"QUOTA"}):整条消息里有文件路径,quota.md 的权限错误不能当额度满藏起来
  const isQuota = (e: string): boolean => /"code"\s*:\s*"QUOTA"/.test(e)
  let quotaWarned = false
  window.remoteSync?.onStatus?.((s) => {
    if (remoteWas && !s.running && s.lastReport) {
      const r = s.lastReport
      const scope = s.lastReportScope
      const errs = r.errors ?? []
      const quotaN = errs.filter(isQuota).length
      if (!quotaN) quotaWarned = false
      if (errs.length && quotaN === errs.length) {
        if (!quotaWarned) {
          quotaWarned = true
          notifyApp({
            event: 'sync.error', level: 'warning',
            text: tr('ntf.remoteSyncQuota', { n: quotaN }),
            dedupeKey: 'remotesync.quota',
            ...(penzorSyncReady() ? { action: { label: tr('ntf.syncView'), run: openPenzorSync } } : {}),
          })
        }
      } else if (!r.ok || errs.length) {
        const id = notifyApp({
          event: 'sync.error', level: 'error',
          text: tr('ntf.remoteSyncFail', { e: errs.find((e) => !isQuota(e)) || errs[0] || '' }),
          dedupeKey: scope ? `remotesync.error:${scope}` : 'remotesync.error',
          onClose: () => { if (scope) remoteErrors.delete(scope) },
        })
        if (id && scope) remoteErrors.set(scope, { id, at: r.finishedAt })
      } else {
        const remoteError = scope && remoteErrors.get(scope)
        if (remoteError && r.finishedAt > remoteError.at && !r.plan && !r.skippedLarge?.length) {
          useNotifications.getState().dismiss(remoteError.id)
        }
        if (r.conflicts > 0) {
          notifyApp({
            event: 'sync.error', level: 'warning',
            text: tr('ntf.remoteSyncConflicts', { n: r.conflicts }),
            dedupeKey: 'remotesync.conflict',
          })
        }
        // 删除闸挂起:定时轮触发时用户不在设置页,不提醒的话删除永远悬着
        if (r.pendingDeletions > 0) {
          notifyApp({
            event: 'sync.error', level: 'warning',
            text: tr('ntf.remoteSyncPendingDel', { n: r.pendingDeletions }),
            dedupeKey: 'remotesync.pendingDel',
            action: { label: tr('ntf.actionReview'), run: () => useApp.getState().openSettings('sync') },
          })
        }
        const n = r.pushed + r.pulled + r.deletedLocal + r.deletedRemote
        if (n > 0) notifyApp({ event: 'sync.done', level: 'success', text: tr('ntf.remoteSyncDone', { n }), dedupeKey: 'remotesync.done' })
      }
    }
    remoteWas = s.running
  })

  // C. agent 会话结束。结局从该会话末条助手消息读(endRun 前 patchMessage 已落终态):error → 失败红卡、done → 完成;
  // stopped = 用户亲手停的,不打扰;看不到结局(消息已不在)也不报 —— 外部模式切号会把 runningBySession 与消息同拍整表清空,
  // 那不是 run 结束。
  let prevRunning = useApp.getState().runningBySession
  useApp.subscribe((s) => {
    if (s.runningBySession === prevRunning) return
    const prev = prevRunning
    prevRunning = s.runningBySession
    if (Object.keys(prev).some((sid) => !s.runningBySession[sid])) void checkQuotaAlerts() // F 段:用完一轮,额度可能变了
    for (const sid of Object.keys(prev)) {
      if (s.runningBySession[sid]) continue
      // 正看着的会话,结果就在眼前 —— 但只在窗口确实在前台时算「正看着」:发完任务就切去别的应用,这个会话仍是选中的,
      // 不报的话它跑完时应用内、系统都没有任何提醒(用户实报「任务完成没有系统通知」)。在后台照常报,notifyApp 会跟发系统通知。
      // 挂在插件视图、分屏或小窗里的对话不是主区选中的那条,同样算「正看着」
      if (windowInFront() && (sid === s.activeId || (typeof document !== 'undefined' && sessionOnScreen(sid)))) continue
      const msgs = s.messagesBySession[sid] || []
      const last = [...msgs].reverse().find((m) => m.role === 'assistant')
      if (last?.status !== 'done' && last?.status !== 'error') continue
      const failed = last.status === 'error'
      const sess = s.sessions.find((x) => x.id === sid) || s.archivedSessions.find((x) => x.id === sid)
      notifyApp({
        event: 'agent.done', level: failed ? 'error' : 'success',
        text: tr(failed ? 'ntf.agentFail' : 'ntf.agentDone', { name: sess?.title || 'Agent' }),
        ...(failed ? {} : { durationMs: 5000 }), // 有按钮,多留一会儿够把鼠标移过去
        action: { label: tr('ntf.view'), run: () => { void import('./attentionOpen').then((m) => m.viewSession(sid)) } },
        os: { id: `done:${sid}`, open: () => { void import('./attentionOpen').then((m) => m.openSessionFromApproval(sid)) } },
      })
    }
  })

  // D. 任务停下来等用户批准或回答;点系统通知打开对应的会话。两样都只有桌面壳有。
  window.tangu?.onNoticeClick?.(openOsNotice)
  if (window.tangu?.onWaitingPrompt) void import('./waitingNotify').then((m) => m.installWaitingNotify())

  // F. 额度提醒(stores/quotaAlerts.ts,缺省关):不另起轮询 —— 拿到 / 换了模型目录、窗口回到前台、一轮 run 结束(C 段)时
  //    各判一次;引擎按来源缓存 5 分钟,checkQuotaAlerts 自己再限 60s 一次。
  useApp.subscribe((s, prev) => { if (s.modelsResp !== prev.modelsResp) void checkQuotaAlerts() })
  window.addEventListener?.('focus', () => { void checkQuotaAlerts() })

  // E. 笔记正文的 `@remind:` 到点提醒。
  // ponytail: 60s 轮询 + 每轮重拉全库标记(主进程索引已在内存里,只是遍历字符串)。天花板 =
  // **只在应用开着时会响**,没有主进程调度器;真要后台/关机也响,那是另一轮(系统级日程注册)。
  let fired = readFired()
  /** 判一次当前这批标记。⚠️ 必须同时挂在 store 订阅上:装配发生在 Root 挂载,那一刻 vault 往往还没开,
   *  首跑 load() 拿回空数组 —— 只靠 60s 轮询的话,启动时就该响的那条要等一整轮。 */
  const sweep = (): void => {
    const now = Date.now()
    const vault = usePageStore.getState().vaultRoot ?? ''
    for (const m of pendingReminders(useMdMarkStore.getState().marks, now, fired, vault)) {
      fired = { ...fired, [remindKey(vault, m)]: now }
      try { localStorage.setItem(FIRED_KEY, JSON.stringify(fired)) } catch { /* 满了就当没记,顶多重复弹一次 */ }
      notifyApp({
        event: 'note.reminder', level: 'info', sticky: true,
        title: tr('ntf.noteReminder', { src: m.title }),
        text: m.text,
        action: { label: tr('ntf.view'), run: () => { void openNoteAtHeading(m.path, m.heading) } },
      })
    }
  }
  const tick = async (): Promise<void> => {
    await useMdMarkStore.getState().load()
    sweep()
  }
  useMdMarkStore.subscribe(sweep) // 别处(待办视图/换页/structureChange)拉回新标记时立刻判一次
  void tick()
  setInterval(() => { void tick() }, 60_000)
}
