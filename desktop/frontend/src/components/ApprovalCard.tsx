/**
 * host-exec 审批卡片(approval_request 事件 → 内嵌聊天流;run_bash 命令可编辑后批准)。
 * 文件修改类工具批准前渲染 diff 预览(B4:破坏发生前可见)。已兑现(approval_result/410)置灰。
 *
 * 远端来路(设备页 window.tangu.remoteCaller;P1-K6 起还有手机把整端切到「我的电脑」):引擎拒收远端改参数(C9 → 400 REMOTE_ARGS_OVERRIDE_FORBIDDEN)、把「总允许」
 * 降成单次批准,所以这里命令只读、不给「总允许」—— 否则改了命令点批准什么都不发生,点「总允许」实际只批一次(Codex 终审 F#2)。
 *
 * 来源行(P1 · K1):远程会话发起的审批在标题下写「来自远程会话 · 设备名」(调用方经 hub → 本机 unitWeb 验过)或按来路写
 * 「账号下未识别的客户端 / 局域网配对设备 / 点对点直连」。本机 run 不带 remote,不显示。设备名是不可信串,只进文本节点。
 */
import React, { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ApprovalAddon, ApprovalRequest } from '../../../../tangu-agent/src/contracts/clientTypes'
import type { TableApproval, TableCardApproval } from '../../../../tangu-agent/src/contracts/tableChange'
import { DiffView } from './DiffView'
import { CardTop, ChoiceDeck, ChoiceRows, type Choice } from './ChoiceRows'
import { toolDiffText } from './toolDiff'
import { registerMessages, useI18n } from '../i18n'
import { alwaysAllowWorks, answeredByText, approvalAddonText, cleanApprovalText, approvalPreviewText, approvalReasonText, approvalRemoteText, approvalSiteHost, cleanTableText, MODE_KEY } from '../approvalReason'
import { capsForRef } from '../services/engine/targetCaps'
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import { pluginDisplayName } from '../amadeus/plugins/display'
import { refForSession, useSessionHostName } from '../services/engine/targets'

export { MODE_KEY }

registerMessages({
  'approval.remoteReadOnly': {
    zh: '远程连接下只能原样批准或拒绝，要改命令请在那台设备本机上操作',
    en: 'Over a remote connection you can only approve or reject as is. To change the command, use that device itself',
  },
  // P1-K1:审批卡来源行
  'approval.remote.caller': { zh: '来自远程会话 · {name}', en: 'From a remote session · {name}' },
  'approval.remote.device': { zh: '来自远程会话 · 已登记设备', en: 'From a remote session · a registered device' },
  'approval.remote.account': { zh: '来自远程会话 · 账号下未识别的客户端', en: 'From a remote session · an unidentified client on your account' },
  'approval.remote.lan': { zh: '来自远程会话 · 局域网配对设备', en: 'From a remote session · a LAN-paired device' },
  'approval.remote.p2p': { zh: '来自远程会话 · 点对点直连', en: 'From a remote session · a peer-to-peer connection' },
  'approval.remote.unknown': { zh: '来自远程会话', en: 'From a remote session' },
  // P1-K3:受保护项只在本机批准 + 收起时「在哪答的」
  'approval.localOnly': {
    zh: '这项操作涉及受保护的配置，只能在执行它的电脑上批准',
    en: 'This touches protected configuration and can only be approved on the computer running it',
  },
  // 工具来自拓展(approval_request.addon):和「来自远程会话」同位置同句式
  'approval.addon.from': { zh: '来自拓展 · {bases}上的「{addon}」', en: 'From an add-on · {addon} on {bases}' },
  'approval.addon.fromOnly': { zh: '来自拓展 · 「{addon}」', en: 'From an add-on · {addon}' },
  'approval.byHost': { zh: '在执行的电脑上', en: 'on the host computer' },
  'approval.byHostNamed': { zh: '在执行的电脑上（{device}）', en: 'on the host computer ({device})' },
  'approval.byDevice': { zh: '在 {device} 上', en: 'on {device}' },
  'approval.byRegisteredDevice': { zh: '在已登记设备上', en: 'on a registered device' },
  'approval.byOther': { zh: '在另一台设备上', en: 'on another device' },
  'approval.byChannel': { zh: '经消息通道', en: 'via a messaging channel' },
  // 散文类预览(approval_request.previewI18n):en 与引擎 webPublishPreview / accountActionPreview 逐字相同
  'approval.preview.webPublish': {
    zh: '把 {path} 发布为 Forsion 网页「{name}」（链接名：{slug}）。\n拿到链接的人都能打开。文件存进你的 Forsion 云盘，计入云盘用量。如果你已有名为 {slug} 的网页，它会被替换。',
    en: 'Publish {path} as a Forsion web page "{name}" (link name: {slug}).\nAnyone with the link can open it. The files go to your Forsion cloud drive and count toward its storage. If you already have a page called {slug}, it is replaced.',
  },
  'approval.preview.webUnpublish': {
    zh: '下线你的 Forsion 网页「{slug}」。它的链接会失效，文件会从你的云盘删除。',
    en: 'Take down your Forsion web page "{slug}". Its link stops working and its files are deleted from your cloud drive.',
  },
  'approval.preview.resetCard': {
    zh: 'Forsion 账号：使用 1 张重置卡（自动挑当前会员档能用的里最低的一张），把今日和本周的 AI 额度恢复到 100%。这张卡会被用掉。',
    en: "Forsion account: use 1 reset card (the lowest-tier one that works for your current membership) — restores today's and this week's AI quota to 100%. The card is spent.",
  },
  'approval.preview.moveQuota': {
    zh: 'Forsion 账号：把 AI 额度上限的 {percent}%（不够就转剩下的全部）转到后台额度（Super Agent 和自动化使用云端默认后台模型时用），只在当前周期有效。转过去就转不回来。',
    en: 'Forsion account: move {percent}% of the AI quota limit (or as much as is left) to the background quota (for Super Agents and automations on the cloud default background model) for the current period. It cannot be moved back.',
  },
  'approval.preview.feedback': {
    zh: 'Forsion 账号：把这条反馈发给 Forsion 团队：\n{message}',
    en: 'Forsion account: send this feedback to the Forsion team:\n{message}',
  },
})

/** P1-K3:本页点过决定的审批 id(托盘与内嵌两处渲染同一张卡,状态放模块级)。收起后「在哪答的」对答复方自己不写。 */
const decidedHere = new Set<string>()
/** 这张审批是不是本页点的决定(聊天流的 <approval_update> 结局行据此不给答复方自己写「在哪答的」,M1B)。 */
export const wasDecidedHere = (approvalId: string): boolean => decidedHere.has(approvalId)

/** 这张审批卡所属会话的引擎是以远端身份被驱动的(设备页 x-forsion-remote / 手机经 hub 打「我的电脑」):
 *  审批改参数 / 总允许都不兑现(C9)。P1-K6(INTEGRATION R-31):按会话所在的目标求值 ——
 *  `targetCaps(targetForSession(sid)).remoteApprover`;设备页里 home 目标的 remoteApprover 仍按 window.tangu.remoteCaller。
 *  不铸目标(refForSession + capsForRef),没装引擎宿主的单测里也能判。 */
export const isRemoteApprover = (sessionId?: string): boolean => capsForRef(refForSession(sessionId)).remoteApprover
import { SPOOF_RE, WIDE_BLANK_RE } from './approvalText'
import { TableRowsView } from '../views/chat2/TableRowsView'
import { DesignAsk, designQuestion } from '../views/chat2/TableDesignView'
import '../tangu/messages' // Tangu 自己的文案片段(核心插件化 2c)
import { useGitApproval } from '../views/chat2/GitToolCard'

const TA_MAX_PX = 480

/** 拓展和原插件的显示名:拓展按目录名(其次生效 id)在插件表里找,原插件按 id 找;换不出来就用包名 / id 原样。 */
function useApprovalAddonNames(a: ApprovalAddon | undefined, locale: 'zh' | 'en'): { addon: string; bases: string[] } | undefined {
  const plugins = usePluginStore((s) => s.plugins)
  return useMemo(() => {
    if (!a) return undefined
    // 拓展:目录名对上、且事件带的 id 对得上(目录被别的拓展复用过就不认);其次按 id 找拓展。原插件按 id / 包名找。
    const sameId = (p: (typeof plugins)[number]): boolean => !a.id || p.id === a.id || p.packageId === a.id
    const addon = plugins.find((p) => !!p.extends?.length && p.dir === a.package && sameId(p))
      ?? (a.id ? plugins.find((p) => !!p.extends?.length && (p.id === a.id || p.packageId === a.id)) : undefined)
    const shown = (p: (typeof plugins)[number] | undefined, raw: string): string => (p ? cleanApprovalText(pluginDisplayName(p, locale)) : '') || raw
    const bases = a.extends.map((id) => shown(plugins.find((x) => x.id === id) ?? plugins.find((x) => x.packageId === id), id))
    return { addon: shown(addon, a.package), bases }
  }, [a, plugins, locale])
}

type Tr = (k: string, v?: Record<string, unknown>) => string

/** 写文件类工具的目标路径(问话用);认不出就不写路径。 */
function argPath(args?: string): string {
  if (!args) return ''
  try {
    const a = JSON.parse(args)
    const p = a?.path ?? a?.file_path ?? a?.filePath ?? a?.target
    return typeof p === 'string' ? p : ''
  } catch { return '' }
}

/**
 * 卡顶一行(A 细节 1):「事由 · 为什么问你」。事由用人话(运行命令 / 写文件 / 操作网页 / 其他工具),不露工具名;
 * 为什么 = 引擎给的判定理由,没有就退到网站、远程来源。卡片堆里由托盘画(右边还有翻页),卡片堆外由卡自己画;
 * 没进顶行的那几句仍在卡里各占一行(安全说明一句不丢)。
 */
export function approvalHead(req: ApprovalRequest, t: Tr): { kind: string; why: string; whyFrom: 'reason' | 'site' | 'source' | ''; whyAttrs?: Record<string, string> } {
  const isBash = req.name === 'run_bash'
  const browser = req.browser
  const host = browser?.site ? approvalSiteHost(browser.site) : ''
  const hostShort = host.length > 40 ? `…${host.slice(-39)}` : host
  const diff = isBash ? null : toolDiffText(req.name, req.arguments)
  const kind = t(isBash ? 'approval.kind.run' : req.table ? 'approval.kind.table' : browser ? 'approval.kind.site' : diff ? 'approval.kind.write' : 'approval.kind.tool')
  const reason = approvalReasonText(req.reason, t)
  if (reason) return { kind, why: reason, whyFrom: 'reason', whyAttrs: { className: 'approval-why' } }
  if (browser) return { kind, why: host ? t('approval.site', { host: hostShort }) : t('approval.userTab'), whyFrom: 'site', whyAttrs: { 'data-approval-site': '', ...(host ? { title: host } : {}) } }
  const source = approvalRemoteText(req.remote, t)
  if (source) return { kind, why: source, whyFrom: 'source', whyAttrs: { 'data-approval-remote': '' } }
  return { kind, why: '', whyFrom: '' }
}

const tableTotal = (a: TableApproval): number => a.counts.added + a.counts.edited + a.counts.deleted

/** 「从「账单」删掉 5 行？」:问话、回执和任务摘要里的「需要批准」都用它。 */
export function tableQuestion(a: TableCardApproval, t: Tr, ask = true): string {
  const n = a.action === 'design' ? 0 : tableTotal(a)
  const what = a.action === 'design' ? designQuestion(a, t) : t(`approval.table.${a.action}${n === 1 ? 'One' : ''}`, { name: cleanTableText(a.name).slice(0, 60), n })
  return ask ? t('approval.table.ask', { what }) : what
}

export const ApprovalCard: React.FC<{
  req: ApprovalRequest
  onDecide: (action: 'approve' | 'approve_always' | 'approve_site' | 'reject', argsOverride?: Record<string, any>) => void
  /** P1-K6:这张卡属于哪个会话(远端判定按会话所在的目标);缺省 = 焦点(S2 整端切换下两者相同)。 */
  sessionId?: string
}> = ({ req, onDecide, sessionId }) => {
  const { t, locale } = useI18n()
  const deck = useContext(ChoiceDeck)
  const remote = isRemoteApprover(sessionId)
  const hostName = useSessionHostName(sessionId) // M1B:「在执行的电脑上(名字)」;只取名册给的名字,不取兜底称呼(S4:本会话所在的那台)
  const isBash = req.name === 'run_bash'
  const initialCmd = (() => {
    if (!isBash || !req.arguments) return ''
    try { return String(JSON.parse(req.arguments).command ?? '') } catch { return '' }
  })()
  const [cmd, setCmd] = useState(initialCmd)
  // A 细节 3:命令放淡底块;行尾悬停出「改」,点了块变成可编辑(Bash 改参数照旧)。远端只读,没有「改」。
  const [editing, setEditing] = useState(false)
  // 命令块按内容自适应高度(上限 TA_MAX_PX),还放不下就明说 —— 尾部不能藏在折叠线下(Codex 09-25 复审:原先封顶 6 行)。
  // 只数 \n 不够:一条长单行 + 挂在行尾的大段空白,软换行后照样把 `rm -rf` 推到可见区外(替补评审实测),所以量真实 scrollHeight。
  // 淡底块和编辑框都量(同一个 ref):编辑框量完把高度设成内容高,块靠 max-height 滚。
  const cmdRef = useRef<HTMLElement | null>(null)
  const [cmdOverflow, setCmdOverflow] = useState(false)
  useLayoutEffect(() => {
    const el = cmdRef.current
    if (!el) return
    if (el instanceof HTMLTextAreaElement) {
      el.style.height = 'auto'
      const h = el.scrollHeight
      el.style.height = `${Math.min(h, TA_MAX_PX)}px`
      setCmdOverflow(h > TA_MAX_PX)
    } else setCmdOverflow(el.scrollHeight > TA_MAX_PX)
  }, [cmd, editing])
  const cmdHidden = SPOOF_RE.test(cmd)
  const cmdWideBlank = WIDE_BLANK_RE.test(cmd)
  const resolved = req.status !== 'pending'
  const diff = useMemo(() => (isBash ? null : toolDiffText(req.name, req.arguments)), [isBash, req.name, req.arguments])
  const table = req.table?.action === 'design' ? undefined : req.table, design = req.table?.action === 'design' ? req.table : undefined
  // git_commit / git_push / git_pull / git_publish:标题与卡身换成结构化的(提交哪些文件、推到哪个站、用谁的账号,现读);读不到照旧显示引擎写的说明
  const git = useGitApproval(req.name, req.arguments, sessionId, !resolved && !remote)

  // 动作落在用户自己的浏览器标签上(12-07 按网站放行,用户定):卡上写网站;「总允许」换成「允许 <网站>」——
  // 只在引擎说这个网站管得到(siteGrant:有网站、不是页内执行 JS)时给;远端页不给(引擎也只按单次批准算)。
  const browser = req.browser
  const host = browser?.site ? approvalSiteHost(browser.site) : ''
  const hostShort = host.length > 40 ? `…${host.slice(-39)}` : host // 长主机名留尾巴(mail.google.com 那段才认得出),全名在 title 里
  // 「总允许」对 escalate / custom-ask / protected 无效(引擎不落),那一行不给 —— 规则见 approvalReason.ts。
  const alwaysWorks = alwaysAllowWorks(req.reason) && !remote && !browser
  const siteWorks = !!browser?.siteGrant && !!host && alwaysAllowWorks(req.reason) && !remote
  const why = approvalReasonText(req.reason, t as Tr)
  const source = approvalRemoteText(req.remote, t as Tr)
  const head = approvalHead(req, t as Tr)
  const addonNames = useApprovalAddonNames(req.addon, locale)
  const addonSource = approvalAddonText(req.addon, addonNames, locale, t as Tr)

  // P1-K3:受保护路径的审批只能在执行它的电脑上批准 —— 远端页不给「批准 / 总允许」(引擎也会 403),「拒绝」照留。
  const approveHere = !(req.localOnly && remote)
  const answeredWhere = resolved
    ? answeredByText(req.answeredBy, { remotePage: remote, answeredHere: decidedHere.has(req.approvalId), hostName }, t as Tr)
    : ''

  const decide = (action: 'approve' | 'approve_always' | 'approve_site' | 'reject') => {
    if (resolved) return
    if (action !== 'reject' && !approveHere) return
    decidedHere.add(req.approvalId)
    const argsOverride = isBash && !remote && cmd.trim() && cmd !== initialCmd ? { command: cmd } : undefined
    onDecide(action, action === 'reject' ? undefined : argsOverride)
  }

  // 问话(A 细节 2):一句话。git 卡按结构化标题;写文件写路径;其余工具写工具名(事由行不露,问话里得看得见是哪个工具)。
  const path = diff ? argPath(req.arguments) : ''
  const question = git ? git.title
    : isBash ? t('approval.q.run')
    : browser ? t('approval.q.site')
    : req.table ? tableQuestion(req.table, t as Tr)
    : path ? t('approval.q.write', { path })
    : t('approval.q.tool', { name: req.name })

  // 编号行(A 细节 4–6):批准 / 本会话总是允许 / 允许 <网站> / 拒绝。拒绝是普通一行,不染红。
  const choices: Choice[] = []
  if (!resolved) {
    if (approveHere) choices.push({ id: 'approve', label: t('approval.approve'), onPick: () => decide('approve') })
    if (alwaysWorks && approveHere) {
      choices.push({ id: 'approve_always', label: t('approval.approveAlways'), hint: isBash ? t('approval.alwaysHint.run') : t('approval.alwaysHint', { name: req.name }), onPick: () => decide('approve_always') })
    }
    if (siteWorks && approveHere) {
      choices.push({ id: 'approve_site', label: t('approval.allowSite', { host: hostShort }), hint: t('approval.allowSiteShort'), title: t('approval.allowSiteHint', { host }), onPick: () => decide('approve_site'), attrs: { 'data-approval-allow-site': '' } })
    }
    choices.push({ id: 'reject', label: t('approval.reject'), onPick: () => decide('reject') })
  }

  return (
    <div className={`approval-card${resolved ? ' resolved' : ''}`}>
      {!deck.inDeck && (
        <CardTop kind={head.kind} why={head.why} whyAttrs={head.whyAttrs}>
          {resolved && (
            <span className="approval-status">
              {req.status === 'approved' ? t('approval.statusApproved') : req.status === 'rejected' ? t('approval.statusRejected') : t('approval.statusExpired')}
              {answeredWhere && <span data-answered-by> · {answeredWhere}</span>}
            </span>
          )}
        </CardTop>
      )}
      {/* B3「为什么问你」:判定分支在引擎里已经算过,不带出来客户端只能猜(尤其猜不到生效档)。顶行只放一句,其余的各占一行。
          注意这是**规则判定理由**,不是 Claude Code 那种模型生成的安全性论证 —— 便宜、且糊弄不了。 */}
      {source && head.whyFrom !== 'source' && <div className="approval-why" data-approval-remote>{source}</div>}
      {addonSource && <div className="approval-why" data-approval-addon={req.addon?.package}>{addonSource}</div>}
      {browser && head.whyFrom !== 'site' && <div className="approval-why" data-approval-site title={host || undefined}>{host ? t('approval.site', { host: hostShort }) : t('approval.userTab')}</div>}
      {why && head.whyFrom !== 'reason' && <div className="approval-why">{why}</div>}
      <div className="cr-q approval-q">{question}</div>
      {isBash && !resolved && !remote ? (
        editing ? (
          <textarea
            className="approval-edit cr-code"
            value={cmd}
            onChange={(e) => setCmd(e.target.value)}
            ref={(el) => { cmdRef.current = el }}
            rows={1}
            spellCheck={false}
            autoFocus
          />
        ) : (
          <div className="cr-code approval-cmd" data-approval-cmd ref={(el) => { cmdRef.current = el }}>
            {cmd}
            <button type="button" className="approval-cmd-edit" onClick={() => setEditing(true)}>{t('approval.edit')}</button>
          </div>
        )
      ) : null}
      {isBash && !resolved && (cmdOverflow || cmdHidden || cmdWideBlank) && (
        <>
          <div className="approval-why">
            {cmdOverflow && <div>{t('approval.cmdOverflow')}</div>}
            {cmdHidden && <div>{t('approval.cmdHiddenChars')}</div>}
            {cmdWideBlank && <div>{t('approval.cmdWideBlank')}</div>}
          </div>
          {/* 引擎净化过的预览(控制字符转义、长空白标成 [N spaces]):可疑时摆出来,原始命令块看不出的东西在这里看得出 */}
          {(cmdHidden || cmdWideBlank) && <div className="approval-preview">{req.preview}</div>}
        </>
      )}
      {isBash && !resolved && !remote ? null : (
        <>
          {/* preview 恒显:引擎把越界警示(英文「⚠ Write outside the workspace · 」)与控制面要害(建什么、到点无人值守跑什么)
              拼进这个字符串;本地化的原因走上面的 why 行。旧事件没有 reason 时它仍是唯一的警示载体,diff 只能附加不能替换 */}
          {/* 改多维表:行直接列出来,引擎那份文字说的是同一件事(⚠ 开头的警示照样显示) */}
          {design && <DesignAsk table={design} />}
          {table && <TableRowsView rows={table} first={tableTotal(table) > 5 ? 3 : 5} mode="ask" foot={table.overwrites ? <span data-table-overwrites={table.overwrites}>{t(table.overwrites === 1 ? 'approval.table.overwriteOne' : 'approval.table.overwrites', { n: table.overwrites })}</span> : undefined} />}
          {((!git && !req.table) || /^⚠/.test(req.preview || '')) && <div className="approval-preview">{approvalPreviewText(req, t as Tr)}</div>}
          {git?.body}
          {diff && <div className="approval-diff"><DiffView text={diff} side={false} /></div>}
          {remote && !resolved && approveHere && <div className="approval-why" data-remote-readonly>{t('approval.remoteReadOnly')}</div>}
        </>
      )}
      {!resolved && !approveHere && <div className="approval-why" data-local-only>{t(design ? 'approval.table.designLocalOnly' : table ? 'approval.table.localOnly' : 'approval.localOnly')}</div>}
      {!resolved && <ChoiceRows choices={choices} keys="keyboard" className="approval-choices" />}
    </div>
  )
}
