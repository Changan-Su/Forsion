/** 待批操作的说明块:用途 → 影响 → 要核对的原文。收件箱审批卡和 Muse 面板的待批清单共用,原文框的外观由各自的卡给。
 *  Agent 自己写的说明单独标成「未核实」,和界面认出的影响分开;界面认出的也可能不全,不全时要说出来。 */
import type { CSSProperties } from 'react'
import { previewNeedsScrollHint } from '../../components/approvalText'
import { registerMessages, useI18n } from '../../i18n'
import type { ApprovalExplanation, ApprovalRisk } from './approvalExplanation'
import './approvalSummary.css'

registerMessages({
  'inbox.approval.purposeLabel': { zh: '用途', en: 'Purpose' },
  'inbox.approval.impactLabel': { zh: '影响', en: 'Impact' },
  'inbox.approval.commandLabel': { zh: '实际命令', en: 'Actual command' },
  'inbox.approval.previewLabel': { zh: '预览', en: 'Preview' },
  'inbox.approval.actionLabel': { zh: '具体操作', en: 'Requested action' },
  'inbox.approval.noPurpose': { zh: '没有附用途说明。', en: 'No purpose was given.' },
  'inbox.approval.stated': { zh: 'Agent 自述（未核实）：{text}', en: 'Stated by the agent (unverified): {text}' },
  'inbox.approval.risk.delete': { zh: '可能删除文件或数据。', en: 'May delete files or data.' },
  'inbox.approval.risk.move': { zh: '可能移走或重命名文件，原位置不再保留。', en: 'May move or rename files, removing them from their original location.' },
  'inbox.approval.risk.write': { zh: '可能新建或改写文件。', en: 'May create or overwrite files.' },
  'inbox.approval.risk.config': { zh: '可能更改应用里的设置、任务、Agent 或其他数据。', en: 'May change settings, tasks, agents, or other data in the app.' },
  'inbox.approval.risk.network': { zh: '可能访问网络或影响外部服务。', en: 'May access the network or affect an external service.' },
  'inbox.approval.risk.partial': { zh: '以上只是识别出的影响，可能还有其他影响。', en: 'Only recognized effects are listed. There may be others.' },
  'inbox.approval.risk.unknown': { zh: '无法自动判断影响，请核对下方内容。', en: 'The impact can’t be determined automatically. Review the details below.' },
})

const RISK_KEYS: Record<ApprovalRisk, string> = {
  delete: 'inbox.approval.risk.delete',
  move: 'inbox.approval.risk.move',
  write: 'inbox.approval.risk.write',
  config: 'inbox.approval.risk.config',
  network: 'inbox.approval.risk.network',
}

export function ApprovalSummary({ explanation, boxClassName, boxStyle, hintClassName }: {
  explanation: ApprovalExplanation
  boxClassName: string
  boxStyle?: CSSProperties
  hintClassName: string
}) {
  const { t } = useI18n()
  const { purpose, impact, risks, partial, command, argsCommand, shell } = explanation
  const label = argsCommand ? 'inbox.approval.previewLabel' : shell ? 'inbox.approval.commandLabel' : 'inbox.approval.actionLabel'
  return (
    <>
      <div className="apv-summary" data-approval-explanation>
        <span className="apv-summary-label">{t('inbox.approval.purposeLabel')}</span>
        <div data-approval-purpose={purpose ? 'stated' : 'none'}>
          {purpose ? t('inbox.approval.stated', { text: purpose }) : t('inbox.approval.noPurpose')}
        </div>
        <span className="apv-summary-label">{t('inbox.approval.impactLabel')}</span>
        <div data-approval-impact={risks.join(' ') || 'unknown'}>
          {risks.map((risk) => <div key={risk} className={risk === 'delete' ? 'apv-summary-danger' : undefined}>{t(RISK_KEYS[risk])}</div>)}
          {partial && <div data-approval-partial>{t('inbox.approval.risk.partial')}</div>}
          {risks.length === 0 && <div>{t('inbox.approval.risk.unknown')}</div>}
          {impact && <div>{t('inbox.approval.stated', { text: impact })}</div>}
        </div>
      </div>
      {(previewNeedsScrollHint(command) || previewNeedsScrollHint(argsCommand)) && <div className={hintClassName}>{t('approval.previewScrollHint')}</div>}
      <div className="apv-summary-label">{t(label)}</div>
      <div className={boxClassName} style={boxStyle} data-approval-command>{command}</div>
      {argsCommand && (
        <>
          <div className="apv-summary-label">{t('inbox.approval.commandLabel')}</div>
          <div className={boxClassName} style={boxStyle} data-approval-args>{argsCommand}</div>
        </>
      )}
    </>
  )
}
