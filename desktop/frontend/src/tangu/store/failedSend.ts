/**
 * 发送失败留在原地(借 Comma,方案页 docs/ToBeImproved/借鉴Comma方案_2026-10-21/more.html §2.4,仓根):
 * startRun / steer 没成的那条不再只弹一条提示、字退回输入框,而是落在会话末尾一条淡掉的气泡,底下「没发出去:原因 · 丢弃 · 重试」。
 */
import type { Attachment } from '../../../../../tangu-agent/src/contracts/clientTypes'
import type { ComposerMake } from '../../../../../tangu-agent/src/contracts/composerMake'

/** offline = 没拿到状态码(网络断了 / 超时 / 引擎没起):请求可能已经到了引擎,重试前得先查一遍。 */
export type FailReason = 'offline' | 'quota' | 'refused'

export interface FailedSend {
  requestId?: string
  retryOf?: string
  scope?: string
  review?: boolean
  uncertain?: boolean
  id: string
  text: string
  attachments: Attachment[]
  /** 发出时输入框参数行的设置;重试用它,不取当下的 */
  make?: ComposerMake
  /** 没传上去的工作区文件(传上去了的不重传) */
  workspaceFiles?: Attachment[]
  skillIds?: string[]
  mentions?: { priorityAgent?: string; mentionAgents?: string[]; mentionProjects?: Array<{ name: string; path: string }> }
  reason: FailReason
  /** 错误原文,放悬停提示里 */
  detail: string
  at: number
  /** 失败时本地的消息 id，仅用来检查是否有新问题，受理以请求号为准 */
  known: string[]
}

export function failReason(e: unknown): FailReason {
  const status = (e as { status?: unknown } | null)?.status
  const msg = String((e as Error | null)?.message ?? e ?? '')
  if (status === 402 || /quota|credit|insufficient|余量|额度|积分不足/i.test(msg)) return 'quota'
  return typeof status === 'number' ? 'refused' : 'offline'
}

// The upload endpoint reports individual write failures in an HTTP 200 response.
export function requireUploaded(result: { success: boolean; saved: number; total: number; errors?: string[] }, count: number) {
  if (!result.success || result.saved !== count || result.total !== count || result.errors?.length) {
    throw new Error(result.errors?.[0] || `${result.saved}/${count}`)
  }
}
