// @vitest-environment happy-dom
/**
 * 审批卡 × 按网站放行(12-07,用户定):动作落在用户自己的浏览器标签上(req.browser)时 ——
 *   ① 卡上写网站;「本会话总是允许」换成「允许 <网站>」,点它发 approve_site;
 *   ② 页内执行 JS(引擎给 siteGrant:false)只有 批准 / 拒绝;
 *   ③ 设备页(远端)不给「允许 <网站>」(引擎也只按单次算);
 *   ④ 说不准网站(没有 site)写「在你自己的浏览器标签上」,同样不给「总允许」;
 *   ⑤ reducer 的清洗:site 只认 http(s) 的 origin,siteGrant 没有 site 就是 false。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider, translateFor } from '../i18n'
import { ApprovalCard } from './ApprovalCard'
import { sanitizeApprovalBrowser } from '../approvalReason'
import type { ApprovalRequest } from '../types'
import '../tangu/store/standalone'

const base = (browser: ApprovalRequest['browser'], name = 'browser_click'): ApprovalRequest => ({
  approvalId: 'a1', runId: 'r1', name, arguments: JSON.stringify({ ref: 'e5' }), preview: 'browser_click {"ref":"e5"}',
  status: 'pending', reason: { kind: 'mode', mode: 'auto-edit' }, ...(browser ? { browser } : {}),
} as ApprovalRequest)

let host: HTMLDivElement
let root: Root
const onDecide = vi.fn()
async function render(req: ApprovalRequest, remote = false): Promise<void> {
  ;(window as any).tangu = remote ? { unitPage: true, remoteCaller: true } : {}
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(ApprovalCard, { req, onDecide }) })))
}
const buttons = (): string[] => [...host.querySelectorAll('.approval-choices .cr-row')].map((b) => (b.querySelector('.cr-label')?.textContent || '').trim())
const zh = (k: string, v?: Record<string, string>): string => translateFor('zh', k, v)

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  onDecide.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); delete (window as any).tangu })

describe('ApprovalCard × 按网站放行', () => {
  it('names the site and swaps "always allow this session" for "Allow <site>", which sends approve_site', async () => {
    await render(base({ site: 'https://mail.example.com', siteGrant: true }))
    expect(host.querySelector('[data-approval-site]')?.textContent).toBe(zh('approval.site', { host: 'mail.example.com' }))
    expect(buttons()).toEqual([zh('approval.approve'), zh('approval.allowSite', { host: 'mail.example.com' }), zh('approval.reject')])
    expect(host.querySelector('[data-approval-allow-site]')?.getAttribute('title')).toBe(zh('approval.allowSiteHint', { host: 'mail.example.com' }))
    await act(async () => (host.querySelector('[data-approval-allow-site]') as HTMLButtonElement).click())
    expect(onDecide).toHaveBeenCalledWith('approve_site', undefined)
  })

  it('running JS in the page: approve / reject only', async () => {
    await render(base({ site: 'https://mail.example.com', siteGrant: false }, 'browser_console'))
    expect(buttons()).toEqual([zh('approval.approve'), zh('approval.reject')])
    expect(host.querySelector('[data-approval-site]')?.textContent).toBe(zh('approval.site', { host: 'mail.example.com' }))
  })

  it('a remote approver gets no site button', async () => {
    await render(base({ site: 'https://mail.example.com', siteGrant: true }), true)
    expect(buttons()).toEqual([zh('approval.approve'), zh('approval.reject')])
  })

  it('unknown site: says it is the user\'s own tab, and still no "always allow"', async () => {
    await render(base({ siteGrant: false }))
    expect(host.querySelector('[data-approval-site]')?.textContent).toBe(zh('approval.userTab'))
    expect(buttons()).toEqual([zh('approval.approve'), zh('approval.reject')])
  })

  it('long host names keep their tail on the button; the full name is in the tooltip', async () => {
    const long = `${'a'.repeat(60)}.mail.example.com`
    await render(base({ site: `https://${long}`, siteGrant: true }))
    const btn = host.querySelector('[data-approval-allow-site]') as HTMLButtonElement
    expect(btn.textContent).toContain('…')
    expect(btn.textContent).toContain('mail.example.com')
    expect(btn.getAttribute('title')).toContain(long)
  })

  it('other tools keep their cards as before', async () => {
    await render({ ...base(undefined), name: 'run_bash', arguments: JSON.stringify({ command: 'ls' }), preview: '$ ls' } as ApprovalRequest)
    expect(buttons()).toContain(zh('approval.approveAlways'))
    expect(host.querySelector('[data-approval-site]')).toBeNull()
  })
})

describe('sanitizeApprovalBrowser', () => {
  it('keeps only an http(s) origin; siteGrant needs a site', () => {
    expect(sanitizeApprovalBrowser({ site: 'https://mail.example.com', siteGrant: true })).toEqual({ site: 'https://mail.example.com', siteGrant: true })
    expect(sanitizeApprovalBrowser({ site: 'https://mail.example.com/inbox', siteGrant: true })).toEqual({ siteGrant: false })
    expect(sanitizeApprovalBrowser({ site: 'javascript:alert(1)', siteGrant: true })).toEqual({ siteGrant: false })
    expect(sanitizeApprovalBrowser({ siteGrant: true })).toEqual({ siteGrant: false })
    expect(sanitizeApprovalBrowser({ site: 'https://a.example', siteGrant: 'yes' })).toEqual({ site: 'https://a.example', siteGrant: false })
    expect(sanitizeApprovalBrowser(null)).toBeUndefined()
    expect(sanitizeApprovalBrowser([1])).toBeUndefined()
  })
})
