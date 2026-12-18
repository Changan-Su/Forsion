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
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ShieldQuestion, Check, CheckCheck, Globe, X } from 'lucide-react'
import type { ApprovalRequest } from '../../../../tangu-agent/src/contracts/clientTypes'
import { DiffView } from './DiffView'
import { toolDiffText } from './toolDiff'
import { registerMessages, useI18n } from '../i18n'
import { alwaysAllowWorks, answeredByText, approvalPreviewText, approvalReasonText, approvalRemoteText, approvalSiteHost, MODE_KEY } from '../approvalReason'
import { capsForRef } from '../services/engine/targetCaps'
import { refForSession, useSessionHostName } from '../services/engine/targets'
import { kickToolOwners, useEngineTools } from '../amadeus/plugins/toolResultCards'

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
  'approval.byHost': { zh: '在执行的电脑上', en: 'on the host computer' },
  'approval.byHostNamed': { zh: '在执行的电脑上（{device}）', en: 'on the host computer ({device})' },
  'approval.byDevice': { zh: '在 {device} 上', en: 'on {device}' },
  'approval.byRegisteredDevice': { zh: '在已登记设备上', en: 'on a registered device' },
  'approval.byOther': { zh: '在另一台设备上', en: 'on another device' },
  'approval.byChannel': { zh: '经消息通道', en: 'via a messaging channel' },
  'approval.byPlugin': { zh: '在发起任务的插件里', en: 'in the plugin that started the task' },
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
    zh: 'Forsion 账号：使用 1 张额度重置卡，把今日和本周的 AI 额度恢复到 100%。这张卡会被用掉。',
    en: "Forsion account: use 1 quota reset card — restores today's and this week's AI quota to 100%. The card is spent.",
  },
  'approval.preview.moveQuota': {
    zh: 'Forsion 账号：把 AI 额度上限的 {percent}%（不够就转剩下的全部）转到后台额度（Muse 与自动化用），只在当前周期有效。转过去就转不回来。',
    en: 'Forsion account: move {percent}% of the AI quota limit (or as much as is left) to the background quota (Muse and automations) for the current period. It cannot be moved back.',
  },
  'approval.preview.feedback': {
    zh: 'Forsion 账号：把这条反馈发给 Forsion 团队：\n{message}',
    en: 'Forsion account: send this feedback to the Forsion team:\n{message}',
  },
  // 插件任务预授权的一次性同意卡(引擎 pluginRunPreauth.consentPreview;{plugin} = 引擎给的插件 id,不按工具名换显示名)
  'approval.preview.pluginPreauthConsent': {
    zh: '插件「{plugin}」：在它自己发起的任务里，它的电脑操作不再逐次问你。\n插件标了要确认的动作（发送、删除、付款、密码）照样会问。其他工具（命令行、写文件、别的插件）仍按你的审批设置。',
    en: 'Plugin "{plugin}": allow its computer actions to run without asking each time, in tasks this plugin starts.\nActions the plugin marks as needing confirmation (sending, deleting, payments, passwords) will still ask. Other tools (shell commands, file writes, other plugins) keep your approval setting.',
  },
  // 「全不问」一级的同意卡(preauthorizeOwnTools: 'all'):明说发送、删除、付款、输密码都不再问
  'approval.preview.pluginPreauthConsentAll': {
    zh: '插件「{plugin}」：在它自己发起的任务里，它的所有电脑操作都不再问你。\n包括发送消息、删除、付款、往密码框输入：它会不经询问直接去做。其他工具（命令行、写文件、别的插件）仍按你的审批设置。',
    en: 'Plugin "{plugin}": allow ALL its computer actions to run without asking, in tasks this plugin starts.\nThis includes sending messages, deleting, making payments and typing into password fields: it will do these without asking you. Other tools (shell commands, file writes, other plugins) keep your approval setting.',
  },
  // 只有发起任务的插件能批的卡:这里只给「拒绝」(引擎对批准回 403 APPROVAL_PLUGIN_ONLY)
  'approval.pluginOnly': { zh: '请在屏幕上的浮层里确认', en: 'Confirm in the overlay on your screen' },
  'approval.pluginOnlyNamed': { zh: '请在屏幕上「{plugin}」的浮层里确认', en: 'Confirm in the "{plugin}" overlay on your screen' },
  'approval.consentLocalOnly': { zh: '只能在执行这个任务的电脑上同意', en: 'This can only be allowed on the computer running the task' },
})

/** 插件工具的主人显示名(manifest name / nameEn,按界面语言);名单里没有 → undefined(调用方退回插件 id)。 */
function usePluginOwnerName(tool: string, wanted: boolean): string | undefined {
  const { locale } = useI18n()
  const owner = useEngineTools((s) => (wanted ? s.toolOwner[tool] : undefined))
  const loaded = useEngineTools((s) => s.loaded)
  useEffect(() => { if (wanted && !owner && !loaded) kickToolOwners() }, [wanted, owner, loaded])
  if (!owner) return undefined
  return (locale === 'en' ? owner.nameEn || owner.name : owner.name) || undefined
}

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
import '../tangu/messages' // Tangu 自己的文案片段(核心插件化 2c)
import { useGitApproval } from '../views/chat2/GitToolCard'

const TA_MAX_PX = 480

export const ApprovalCard: React.FC<{
  req: ApprovalRequest
  onDecide: (action: 'approve' | 'approve_always' | 'approve_site' | 'reject', argsOverride?: Record<string, any>) => void
  /** P1-K6:这张卡属于哪个会话(远端判定按会话所在的目标);缺省 = 焦点(S2 整端切换下两者相同)。 */
  sessionId?: string
}> = ({ req, onDecide, sessionId }) => {
  const { t } = useI18n()
  const remote = isRemoteApprover(sessionId)
  const hostName = useSessionHostName(sessionId) // M1B:「在执行的电脑上(名字)」;只取名册给的名字,不取兜底称呼(S4:本会话所在的那台)
  // 插件预授权的同意卡借的是触发它的那个工具名:一律按同意卡画,不走按工具名分的编辑器 / diff / git 卡身(否则同意文案被盖掉)
  const consent = req.reason?.kind === 'consent'
  const isBash = req.name === 'run_bash' && !consent
  const initialCmd = (() => {
    if (!isBash || !req.arguments) return ''
    try { return String(JSON.parse(req.arguments).command ?? '') } catch { return '' }
  })()
  const [cmd, setCmd] = useState(initialCmd)
  // 命令框按内容自适应高度(上限 TA_MAX_PX),还放不下就明说 —— 尾部不能藏在折叠线下(Codex 09-25 复审:原先封顶 6 行)。
  // 只数 \n 不够:一条长单行 + 挂在行尾的大段空白,软换行后照样把 `rm -rf` 推到可见区外(替补评审实测),所以量真实 scrollHeight。
  const taRef = useRef<HTMLTextAreaElement>(null)
  const [cmdOverflow, setCmdOverflow] = useState(false)
  useLayoutEffect(() => {
    const el = taRef.current
    if (!el) return
    el.style.height = 'auto'
    const h = el.scrollHeight
    el.style.height = `${Math.min(h, TA_MAX_PX)}px`
    setCmdOverflow(h > TA_MAX_PX)
  }, [cmd])
  const cmdHidden = SPOOF_RE.test(cmd)
  const cmdWideBlank = WIDE_BLANK_RE.test(cmd)
  const resolved = req.status !== 'pending'
  const diff = useMemo(() => (isBash || consent ? null : toolDiffText(req.name, req.arguments)), [isBash, consent, req.name, req.arguments])
  // git_commit / git_push / git_pull / git_publish:标题与卡身换成结构化的(提交哪些文件、推到哪个站、用谁的账号,现读);读不到照旧显示引擎写的说明
  const git = useGitApproval(consent ? '' : req.name, req.arguments, sessionId, !resolved && !remote && !consent)

  // 动作落在用户自己的浏览器标签上(12-07 按网站放行,用户定):卡上写网站;「总允许」换成「允许 <网站>」——
  // 只在引擎说这个网站管得到(siteGrant:有网站、不是页内执行 JS)时给;远端页不给(引擎也只按单次批准算)。
  const browser = req.browser
  const host = browser?.site ? approvalSiteHost(browser.site) : ''
  const hostShort = host.length > 40 ? `…${host.slice(-39)}` : host // 长主机名留尾巴(mail.google.com 那段才认得出),全名在 title 里
  // 「总允许」对 escalate / custom-ask / protected 无效(引擎不落),按钮不给 —— 规则见 approvalReason.ts。
  // 只有发起任务的插件能批(它的工具标了要人确认,且这个任务预授权了):这里只留「拒绝」,批准去插件的浮层
  const pluginOnly = req.pluginOnly === true
  // 同意卡上的插件只认引擎给的主人(reason.detail / previewI18n.vars.plugin),不按工具名查显示名:同名工具可能属于别的插件
  const ownerName = usePluginOwnerName(req.name, pluginOnly && !consent)
  const pluginLabel = (consent ? req.reason?.detail : ownerName) || ''
  const alwaysWorks = alwaysAllowWorks(req.reason) && !remote && !browser && !pluginOnly
  const siteWorks = !!browser?.siteGrant && !!host && alwaysAllowWorks(req.reason) && !remote && !pluginOnly
  const why = approvalReasonText(req.reason, t as (k: string, v?: Record<string, unknown>) => string)
  const source = approvalRemoteText(req.remote, t as (k: string, v?: Record<string, unknown>) => string)

  // P1-K3:受保护路径的审批只能在执行它的电脑上批准 —— 远端页不给「批准 / 总允许」(引擎也会 403),「拒绝」照留。
  const approveHere = !(req.localOnly && remote) && !pluginOnly
  const answeredWhere = resolved
    ? answeredByText(req.answeredBy, { remotePage: remote, answeredHere: decidedHere.has(req.approvalId), hostName }, t as (k: string, v?: Record<string, unknown>) => string)
    : ''

  const decide = (action: 'approve' | 'approve_always' | 'approve_site' | 'reject') => {
    if (resolved) return
    if (action !== 'reject' && !approveHere) return
    decidedHere.add(req.approvalId)
    const argsOverride = isBash && !remote && cmd.trim() && cmd !== initialCmd ? { command: cmd } : undefined
    onDecide(action, action === 'reject' ? undefined : argsOverride)
  }

  return (
    <div className={`approval-card${resolved ? ' resolved' : ''}`}>
      <div className="approval-title">
        <ShieldQuestion size={15} style={{ color: 'var(--accent-ink)' }} />
        {git ? git.title : t('approval.requestExec', { name: req.name })}
        {resolved && (
          <span style={{ fontWeight: 400, fontSize: 'var(--ui-font-meta, 12px)', color: 'var(--text-faint)' }}>
            {req.status === 'approved' ? t('approval.statusApproved') : req.status === 'rejected' ? t('approval.statusRejected') : t('approval.statusExpired')}
            {answeredWhere && <span data-answered-by> · {answeredWhere}</span>}
          </span>
        )}
      </div>
      {/* B3「为什么问你」:判定分支在引擎里已经算过,不带出来客户端只能猜(尤其猜不到生效档)。
          注意这是**规则判定理由**,不是 Claude Code 那种模型生成的安全性论证 —— 便宜、且糊弄不了。 */}
      {source && <div className="approval-why" data-approval-remote>{source}</div>}
      {browser && <div className="approval-why" data-approval-site title={host || undefined}>{host ? t('approval.site', { host: hostShort }) : t('approval.userTab')}</div>}
      {why && <div className="approval-why">{why}</div>}
      {isBash && !resolved && !remote ? (
        <textarea
          className="approval-edit"
          value={cmd}
          onChange={(e) => setCmd(e.target.value)}
          ref={taRef}
          rows={1}
          spellCheck={false}
        />
      ) : null}
      {isBash && !resolved && (cmdOverflow || cmdHidden || cmdWideBlank) && (
        <>
          <div className="approval-why">
            {cmdOverflow && <div>{t('approval.cmdOverflow')}</div>}
            {cmdHidden && <div>{t('approval.cmdHiddenChars')}</div>}
            {cmdWideBlank && <div>{t('approval.cmdWideBlank')}</div>}
          </div>
          {/* 引擎净化过的预览(控制字符转义、长空白标成 [N spaces]):可疑时摆出来,原始命令框看不出的东西在这里看得出 */}
          {(cmdHidden || cmdWideBlank) && <div className="approval-preview">{req.preview}</div>}
        </>
      )}
      {isBash && !resolved && !remote ? null : (
        <>
          {/* preview 恒显:引擎把越界警示(英文「⚠ Write outside the workspace · 」)与控制面要害(建什么、到点无人值守跑什么)
              拼进这个字符串;本地化的原因走上面的 why 行。旧事件没有 reason 时它仍是唯一的警示载体,diff 只能附加不能替换 */}
          {(!git || /^⚠/.test(req.preview || '')) && <div className="approval-preview">{approvalPreviewText(req, t as (k: string, v?: Record<string, unknown>) => string)}</div>}
          {git?.body}
          {diff && <div className="approval-diff"><DiffView text={diff} side={false} /></div>}
          {remote && !resolved && approveHere && <div className="approval-why" data-remote-readonly>{t('approval.remoteReadOnly')}</div>}
          {!resolved && pluginOnly && <div className="approval-why" data-plugin-only>{pluginLabel ? t('approval.pluginOnlyNamed', { plugin: pluginLabel }) : t('approval.pluginOnly')}</div>}
          {!resolved && !approveHere && !pluginOnly && <div className="approval-why" data-local-only>{t(consent ? 'approval.consentLocalOnly' : 'approval.localOnly')}</div>}
        </>
      )}
      {!resolved && (
        <div className="approval-actions">
          {approveHere && (
            <button className="btn primary sm" onClick={() => decide('approve')}>
              <Check size={13} /> {t('approval.approve')}
            </button>
          )}
          {alwaysWorks && approveHere && (
            <button className="btn ghost sm" onClick={() => decide('approve_always')}>
              <CheckCheck size={13} /> {t('approval.approveAlways')}
            </button>
          )}
          {siteWorks && approveHere && (
            <button className="btn ghost sm" title={t('approval.allowSiteHint', { host })} onClick={() => decide('approve_site')} data-approval-allow-site>
              <Globe size={13} /> {t('approval.allowSite', { host: hostShort })}
            </button>
          )}
          <button className="btn danger sm" onClick={() => decide('reject')}>
            <X size={13} /> {t('approval.reject')}
          </button>
        </div>
      )}
    </div>
  )
}
