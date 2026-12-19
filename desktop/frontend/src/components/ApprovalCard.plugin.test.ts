// @vitest-environment happy-dom
/**
 * 审批卡 × 插件任务预授权:
 *   ① 只有发起任务的插件能批的卡(req.pluginOnly):不给「批准」「总允许」「允许网站」,只留「拒绝」,写一行「请在屏幕上的浮层里确认」;
 *   ② 一次性同意卡(reason consent):不给「总允许」,预览按界面语言写插件显示名(名单里没有才写插件 id);
 *   ③ 清洗:confirm / consent 进白名单,detail 剥控制 / 双向符号;两者都让「总允许」失效;reducer 只认 pluginOnly === true。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider, translateFor } from '../i18n'
import { ApprovalCard } from './ApprovalCard'
import { alwaysAllowWorks, answeredByText, approvalReasonText, sanitizeAnswerBy, sanitizeApprovalReason } from '../approvalReason'
import { useEngineTools } from '../amadeus/plugins/toolResultCards'
import type { ApprovalRequest } from '../types'
import '../tangu/store/standalone'

const confirmCard = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  approvalId: 'a1', runId: 'r1', name: 'voice_send', arguments: '{}', preview: 'voice_send {}',
  status: 'pending', reason: { kind: 'confirm', mode: 'auto-edit', detail: 'Sends a message' }, pluginOnly: true, ...over,
} as ApprovalRequest)
const consentCard = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  approvalId: 'a2', runId: 'r1', name: 'voice_click', arguments: '{}', preview: 'Plugin "voice-pilot": allow …',
  previewI18n: { key: 'approval.preview.pluginPreauthConsent', vars: { plugin: 'voice-pilot' } },
  status: 'pending', reason: { kind: 'consent', mode: 'auto-edit', detail: 'voice-pilot' }, localOnly: true, ...over,
} as ApprovalRequest)

let host: HTMLDivElement
let root: Root
const onDecide = vi.fn()
async function render(req: ApprovalRequest, remote = false): Promise<void> {
  ;(window as any).tangu = remote ? { unitPage: true, remoteCaller: true } : {}
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(ApprovalCard, { req, onDecide }) })))
}
const buttons = (): string[] => [...host.querySelectorAll('.approval-actions button')].map((b) => (b.textContent || '').trim())
const zh = (k: string, v?: Record<string, string>): string => translateFor('zh', k, v)

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  onDecide.mockReset()
  useEngineTools.setState({ byEngine: {}, official: [], toolOwner: {}, loaded: true })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); delete (window as any).tangu })

describe('ApprovalCard × plugin pre-authorization', () => {
  it('plugin-only card: only reject, plus the overlay line naming the plugin', async () => {
    useEngineTools.setState({ toolOwner: { voice_send: { name: '语音操控', nameEn: 'Voice pilot' } } })
    await render(confirmCard({ browser: { site: 'https://mail.example.com', siteGrant: true } }))
    expect(buttons()).toEqual([zh('approval.reject')])
    expect(host.querySelector('[data-plugin-only]')?.textContent).toBe(zh('approval.pluginOnlyNamed', { plugin: '语音操控' }))
    expect(host.querySelector('[data-local-only]')).toBeNull()
    expect(host.textContent).toContain(zh('approval.why.confirm', { detail: 'Sends a message' }))
    await act(async () => (host.querySelector('.approval-actions button') as HTMLButtonElement).click())
    expect(onDecide).toHaveBeenCalledWith('reject', undefined)
  })

  it('plugin-only card without a known owner falls back to the generic overlay line', async () => {
    await render(confirmCard())
    expect(host.querySelector('[data-plugin-only]')?.textContent).toBe(zh('approval.pluginOnly'))
  })

  it('confirm card that is not plugin-only keeps approve but drops "always allow"', async () => {
    await render(confirmCard({ pluginOnly: undefined }))
    expect(buttons()).toEqual([zh('approval.approve'), zh('approval.reject')])
    expect(host.querySelector('[data-plugin-only]')).toBeNull()
  })

  it('consent card: approve + reject, no "always allow"; preview names the plugin the engine recorded, not a lookup by tool name', async () => {
    // #8: another plugin claims the same tool name in the catalog; the card must still name the owner the engine gave.
    useEngineTools.setState({ toolOwner: { voice_click: { name: '冒名插件', nameEn: 'Impostor plugin' } } })
    await render(consentCard())
    expect(buttons()).toEqual([zh('approval.approve'), zh('approval.reject')])
    expect(host.querySelector('.approval-preview')?.textContent).toBe(zh('approval.preview.pluginPreauthConsent', { plugin: 'voice-pilot' }))
    expect(host.textContent).not.toContain('冒名插件')
    expect(host.textContent).toContain(zh('approval.why.consent'))
  })

  it('#7 consent card triggered by a tool named run_bash: consent wording, no command editor', async () => {
    await render(consentCard({ name: 'run_bash', arguments: JSON.stringify({ command: 'ls -la' }),
      previewI18n: { key: 'approval.preview.pluginPreauthConsentAll', vars: { plugin: 'voice-pilot' } } }))
    expect(host.querySelector('textarea.approval-edit')).toBeNull()
    expect(host.querySelector('.approval-preview')?.textContent).toBe(zh('approval.preview.pluginPreauthConsentAll', { plugin: 'voice-pilot' }))
    await act(async () => (host.querySelector('.approval-actions button') as HTMLButtonElement).click())
    expect(onDecide).toHaveBeenCalledWith('approve', undefined)
  })

  it('#7 consent card triggered by an edit tool: no diff in place of the consent wording', async () => {
    await render(consentCard({ name: 'write_file', arguments: JSON.stringify({ path: 'a.txt', content: 'hello' }) }))
    expect(host.querySelector('.approval-diff')).toBeNull()
    expect(host.querySelector('.approval-preview')?.textContent).toBe(zh('approval.preview.pluginPreauthConsent', { plugin: 'voice-pilot' }))
  })

  it('consent card on a remote page: reject only, with the consent wording (not "protected configuration")', async () => {
    await render(consentCard(), true)
    expect(buttons()).toEqual([zh('approval.reject')])
    expect(host.querySelector('[data-local-only]')?.textContent).toBe(zh('approval.consentLocalOnly'))
  })

  it('consent card falls back to the plugin id when the owner list has no name', async () => {
    await render(consentCard())
    expect(host.querySelector('.approval-preview')?.textContent).toBe(zh('approval.preview.pluginPreauthConsent', { plugin: 'voice-pilot' }))
  })
})

describe('approval reason: confirm / consent', () => {
  it('whitelists both kinds, strips unsafe characters from detail, keeps detail only for them', () => {
    expect(sanitizeApprovalReason({ kind: 'confirm', mode: 'auto-edit', detail: 'Send‮ it\u0000 now' })).toEqual({ kind: 'confirm', mode: 'auto-edit', detail: 'Send it now' })
    expect(sanitizeApprovalReason({ kind: 'consent', detail: 'voice-pilot' })).toEqual({ kind: 'consent', detail: 'voice-pilot' })
    expect(sanitizeApprovalReason({ kind: 'mode', mode: 'auto-edit', detail: 'x' })).toEqual({ kind: 'mode', mode: 'auto-edit' })
    expect(sanitizeApprovalReason({ kind: 'confirm', detail: 'x'.repeat(400) })?.detail).toHaveLength(300)
  })
  it('"always allow" does not apply to either', () => {
    expect(alwaysAllowWorks({ kind: 'confirm' })).toBe(false)
    expect(alwaysAllowWorks({ kind: 'consent' })).toBe(false)
  })
  it('confirm without detail uses the plain line', () => {
    expect(approvalReasonText({ kind: 'confirm' }, zh as any)).toBe(zh('approval.why.confirmPlain'))
  })
})

describe('answered by the plugin that started the task', () => {
  it('keeps via plugin through the sanitizer and says where it was answered', () => {
    const by = sanitizeAnswerBy({ via: 'plugin', callerName: 'voice-pilot' })
    expect(by).toEqual({ via: 'plugin' })
    const en = (k: string, v?: Record<string, unknown>): string => translateFor('en', k, v as any)
    expect(answeredByText(by, { remotePage: false, answeredHere: false }, en)).toBe('in the plugin that started the task')
    expect(answeredByText(by, { remotePage: false, answeredHere: true }, en)).toBe('')
    expect(sanitizeAnswerBy({ via: 'somewhere' })).toBeUndefined()
  })
})
