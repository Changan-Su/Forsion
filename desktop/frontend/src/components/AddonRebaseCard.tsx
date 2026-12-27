/**
 * 「让 Tangu 适配」的收件箱卡(插件拓展第 2 期第 6 步,amadeus/plugins/addons/rebase.ts 登记)。
 * 按信 id 找作业(只认作业自己记下的信);只有最新那封信给按钮。卡面照作业此刻的阶段画:重启后按钮由宿主接回来。
 * 宿主自己核出来的(少了 / 改成可有可无 / 新加的 / 多要的声明 / 样例改了几条)写在卡面上,不藏进「看改了什么」。
 */
import React, { useState } from 'react'
import { Layers } from 'lucide-react'
import { createTwoFilesPatch } from 'diff'
import { DiffView } from './DiffView'
import { useI18n } from '../i18n'
import { useAddonRebase, type RebaseJobView } from '../amadeus/plugins/addons/rebaseState'
import { useAddonEngine } from '../amadeus/plugins/addons/engineHalf'
import {
  addonRebaseDiff, dismissAddonRebase, openAddonRebaseSession, rebaseFailureText, restoreAddonRebase, retryAddonRebase, swapAddonRebase, type RebaseDiffFile,
} from '../amadeus/plugins/addons/rebase'
import type { AddonRebaseHook } from '../../../../tangu-agent/src/contracts/addonRebase'
import { addonFailureText } from '../amadeus/plugins/addons/failureText'
import '../amadeus/plugins/addons/rebaseMessages'
import './addonRebaseCard.css'

type T = ReturnType<typeof useI18n>['t']

const hookText = (t: T, h: AddonRebaseHook): string => `${t(`addonRebase.kind.${h.kind}`)} ${h.target}${h.selector ? ` ${h.selector}` : ''}`

/** 宿主核出来的改动,一条一行(卡面上)。 */
function changeLines(t: T, j: RebaseJobView, sep: string): string[] {
  const c = j.verify?.changes
  if (!c) return []
  const out: string[] = []
  if (c.baseline === 'unknown') out.push(t('addonRebase.card.baselineUnknown'))
  if (c.lost.length) out.push(t('addonRebase.card.lost', { list: c.lost.map((h) => hookText(t, h)).join(sep) }))
  if (c.demoted.length) out.push(t('addonRebase.card.demoted', { list: c.demoted.map((h) => hookText(t, h)).join(sep) }))
  if (c.added.length) out.push(t('addonRebase.card.added', { list: c.added.map((h) => hookText(t, h)).join(sep) }))
  if (c.retargeted.length) out.push(t('addonRebase.card.retargeted', { list: c.retargeted.map((x) => `${x.from.target} → ${x.to.target}`).join(sep) }))
  if (c.declarations.length) out.push(t('addonRebase.card.declarations', { list: c.declarations.join(sep) }))
  if (c.samplesChanged > 0) out.push(t('addonRebase.card.samplesChanged', { n: c.samplesChanged }))
  // 第 5 期第 6 步:副本多带的技能 / 引擎插件(工具名要换上、引擎装上后才知道)
  if (c.engine?.skills.length) out.push(t('addonRebase.card.engineSkills', { list: c.engine.skills.join(sep) }))
  if (c.engine?.enginePlugins.length) out.push(t('addonRebase.card.enginePlugins', { list: c.engine.enginePlugins.join(sep) }))
  return out
}

function checkedLine(t: T, j: RebaseJobView, semi: string): string | null {
  const v = j.verify
  if (!v?.pass) return null
  const hooks = v.check?.hooks.filter((h) => h.kind !== 'style').length ?? 0
  const bases = j.bases.map((b) => `${b.id} ${b.version}`).join(' + ')
  const s = v.samples.result === 'passed'
    ? `${semi}${t(v.samples.source === 'copy' ? 'addonRebase.card.samplesPassedCopy' : 'addonRebase.card.samplesPassed', { n: v.samples.cases ?? 0 })}` : ''
  return `${t('addonRebase.card.checked', { bases, hooks })}${s}`
}

const DiffList: React.FC<{ jobId: string }> = ({ jobId }) => {
  const { t } = useI18n()
  const [files, setFiles] = useState<RebaseDiffFile[] | { error: string } | null>(null)
  React.useEffect(() => { let live = true; void addonRebaseDiff(jobId).then((r) => { if (live) setFiles(r) }); return () => { live = false } }, [jobId])
  if (!files) return <div className="t2-taskcard-note">…</div>
  if (!Array.isArray(files)) return <div className="ibx-approval-err">{t('addonRebase.card.diffFailed', { error: files.error })}</div>
  if (!files.length) return <div className="t2-taskcard-note">{t('addonRebase.card.diffEmpty')}</div>
  return (
    <div className="addon-rebase-diff" data-addon-rebase-diff={jobId}>
      {files.map((f) => (
        <div key={f.path} className="addon-rebase-diff-file" data-diff-file={f.path} data-diff-status={f.status}>
          <div className="addon-rebase-diff-head"><code>{f.path}</code><span className="t2-taskcard-tag">{t(`addonRebase.card.status.${f.status}`)}</span></div>
          {f.binary
            ? <div className="t2-taskcard-note">{t('addonRebase.card.noTextDiff')}</div>
            : <DiffView side={false} text={createTwoFilesPatch(f.path, f.path, f.before ?? '', f.after ?? '', undefined, undefined, { context: 3 })} />}
        </div>
      ))}
    </div>
  )
}

export const AddonRebaseCard: React.FC<{ msgId: string }> = ({ msgId }) => {
  const { t, locale } = useI18n()
  const jobs = useAddonRebase((s) => s.jobs)
  const swapped = useAddonRebase((s) => s.swapped)
  // 第 5 期第 6 步:副本多带了引擎插件、已换上 → 引擎回报里这个拓展此刻装上的工具名(换上前查不出,换上后补进同一张卡)
  const engineRec = useAddonEngine((s) => s.byId)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [diffOpen, setDiffOpen] = useState(false)
  const job = jobs.find((j) => j.inbox.includes(msgId))
  if (!job) return <div className="t2-taskcard done" data-addon-rebase-card="gone"><div className="t2-taskcard-done">{t('addonRebase.card.gone')}</div></div>
  if (job.inbox[job.inbox.length - 1] !== msgId) {
    return <div className="t2-taskcard done" data-addon-rebase-card="old" data-addon-rebase-job={job.id}><div className="t2-taskcard-done">{t('addonRebase.card.superseded')}</div></div>
  }
  const run = (fn: () => Promise<unknown>) => async (): Promise<void> => {
    setBusy(true); setErr(null)
    try {
      const r = await fn() as { ok?: boolean; code?: string; error?: string; cause?: string } | undefined
      // 已过期 / 换上后没过已换回:卡面自己换成对应的样子,不再另报错;正在换 = 双击,不报。
      // 主进程的英文原文不上卡:按机器码说人话(换不回的按换回那一步的码),认不出的给通用的一句、原文进开发日志(G-ui ⑦)
      if (r && r.ok === false && !['expired', 'post-check', 'busy'].includes(r.code ?? '')) setErr(t('addonRebase.card.swapFailed', { error: addonFailureText(r.cause ? { code: r.cause, error: r.error } : r, 'swap') }))
    } catch (e) { setErr(t('addonRebase.card.actionFailed', { error: addonFailureText(e, 'rebase card action') })) } finally { setBusy(false) }
  }
  const btn = (key: string, act: string, fn: () => Promise<unknown>, primary = false): React.ReactNode => (
    <button key={act} type="button" className={primary ? 'primary' : undefined} data-addon-rebase-act={act} disabled={busy} onClick={() => { void run(fn)() }}>{t(key)}</button>
  )
  const diffBtn = (
    <button key="diff" type="button" data-addon-rebase-act="diff" onClick={() => setDiffOpen(!diffOpen)}>{t(diffOpen ? 'addonRebase.card.hideDiff' : 'addonRebase.card.diff')}</button>
  )
  const lines = changeLines(t, job, locale === 'zh' ? '、' : ', ')
  const checked = checkedLine(t, job, locale === 'zh' ? '；' : '; ')
  const tangu = job.failure?.tangu
  const canRestore = swapped[job.addon.id]?.jobId === job.id && swapped[job.addon.id]?.canRestore
  let body: React.ReactNode
  let actions: React.ReactNode[] = []
  switch (job.phase) {
    case 'ready':
      body = <>
        {checked && <div className="t2-taskcard-tldr" data-addon-rebase-checked="">{checked}</div>}
        {job.reason === 'data-changed' && <div className="t2-taskcard-note">{t('addonRebase.card.dataNote')}</div>}
      </>
      actions = [btn('addonRebase.card.use', 'use', () => swapAddonRebase(job.id), true), diffBtn, btn('addonRebase.card.discard', 'discard', () => dismissAddonRebase(job.id))]
      break
    case 'swapped': {
      const rec = job.verify?.changes.engine?.enginePlugins.length ? engineRec[job.addon.id] : undefined
      const tools = rec?.outcome === 'installed' ? rec.report?.tools ?? [] : []
      body = <>
        <div className="t2-taskcard-done" data-addon-rebase-swapped="">{t('addonRebase.card.swapped')}</div>
        {tools.length > 0 && <div className="t2-taskcard-note" data-addon-rebase-engine-tools="">{t('addonRebase.card.engineTools', { list: tools.join(locale === 'zh' ? '、' : ', ') })}</div>}
        {rec?.outcome === 'installed' && rec.report?.needsRestart && <div className="t2-taskcard-note">{t('addonRebase.card.engineRestart')}</div>}
      </>
      actions = [diffBtn, ...(canRestore ? [btn('addonRebase.restore', 'restore', () => restoreAddonRebase(job.id))] : [])]
      break
    }
    case 'expired':
      body = <div className="t2-taskcard-tldr">{t('addonRebase.card.expired')}</div>
      actions = [btn('addonRebase.card.retry', 'retry', () => retryAddonRebase(job.id), true), btn('addonRebase.card.discard', 'discard', () => dismissAddonRebase(job.id))]
      break
    case 'failed':
      body = <div className="t2-taskcard-tldr" data-addon-rebase-why={job.failure?.code ?? ''}>{rebaseFailureText(job)}</div>
      actions = [
        ...(job.sessionId ? [btn('addonRebase.card.openSession', 'open', () => openAddonRebaseSession(job.id))] : []),
        btn('addonRebase.card.retry', 'retry', () => retryAddonRebase(job.id)), btn('addonRebase.card.discard', 'discard', () => dismissAddonRebase(job.id)),
      ]
      break
    case 'void':
      body = <div className="t2-taskcard-tldr">{t('addonRebase.body.void')}</div>
      actions = [btn('addonRebase.card.retry', 'retry', () => retryAddonRebase(job.id)), btn('addonRebase.card.discard', 'discard', () => dismissAddonRebase(job.id))]
      break
    case 'interrupted':
      body = <div className="t2-taskcard-tldr">{t('addonRebase.body.interrupted')}</div>
      actions = [btn('addonRebase.card.restart', 'retry', () => retryAddonRebase(job.id), true), btn('addonRebase.card.discard', 'discard', () => dismissAddonRebase(job.id))]
      break
    case 'restored':
      body = <div className="t2-taskcard-tldr">{job.failure?.code === 'post-check' ? t('addonRebase.body.restored') : t('addonRebase.card.restoredByUser')}</div>
      actions = [diffBtn, btn('addonRebase.card.discard', 'discard', () => dismissAddonRebase(job.id))]
      break
    case 'dismissed':
      body = <div className="t2-taskcard-done">{t('addonRebase.card.dismissed')}</div>
      break
    default: // running / waiting-approval / verifying
      body = <div className="t2-taskcard-tldr">{job.phase === 'waiting-approval' ? t('addonRebase.body.approval', { tool: job.failure?.detail || '?' }) : t('addonRebase.card.running')}</div>
      actions = job.sessionId ? [btn('addonRebase.card.openSession', 'open', () => openAddonRebaseSession(job.id), true)] : []
  }
  const showChanges = lines.length > 0 && ['ready', 'swapped', 'expired', 'restored'].includes(job.phase)
  return (
    <div className={`t2-taskcard${job.phase === 'dismissed' ? ' done' : ''}`} data-addon-rebase-card={job.phase} data-addon-rebase-job={job.id}>
      <div className="t2-taskcard-head"><Layers size={13} /> <b>{job.addon.name || job.addon.packageId}</b><span className="t2-taskcard-tag">{job.addon.version}</span></div>
      {body}
      {showChanges && (
        <ul className="addon-rebase-changes" data-addon-rebase-changes="">
          {lines.map((l) => <li key={l}>{l}</li>)}
        </ul>
      )}
      {tangu && job.phase !== 'failed' && <div className="t2-taskcard-note" data-addon-rebase-tangu="">{t('addonRebase.card.tangu', { text: tangu })}</div>}
      {actions.length > 0 && <div className="t2-taskcard-actions">{actions}</div>}
      {err && <div className="ibx-approval-err">{err}</div>}
      {diffOpen && <DiffList jobId={job.id} />}
    </div>
  )
}
