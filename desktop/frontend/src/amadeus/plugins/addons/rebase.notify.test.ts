// @vitest-environment happy-dom
/**
 * G-ui 12:「让 Tangu 适配」结局信(rebase.ts notifyAll)套上收件箱期限(同 #1242 的第 1 期那封 / 汇总信):
 *  一封的回包挂住过了期限 → 不拖住同一轮后面的作业、不补发挂住的那封(引擎可能已经写进去了);晚到的回包照记「说过 + 信的 id」;
 *  最后失败了才进原来的 1 / 2 / 4 / 8 分钟退避。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { AddonRebaseCard } from '../../../components/AddonRebaseCard'
import { currentLocale, HostLocaleProvider, setLocaleGlobal } from '../../../i18n'
import { parseAddonRebaseRequest, useAddonRebase, type RebaseJobView } from './rebaseState'
import { handleAddonRebaseRequest, notifyAll, resetAddonRebaseForTest } from './rebase'
import { postInboxMessage } from '../../../services/backendService'
import { useApp } from '../../../stores/appStore'

vi.mock('../../../services/backendService', async (orig) => ({ ...(await orig<typeof import('../../../services/backendService')>()), postInboxMessage: vi.fn() }))

const A = 'aaaaaaaaaaaaaaaa'
const B = 'bbbbbbbbbbbbbbbb'
const job = (over: Partial<RebaseJobView>): RebaseJobView => ({
  id: A, addon: { id: 'review-boost', packageId: 'review-boost', name: 'Review boost', version: '1.0.0' }, source: { kind: 'plain', dir: '/x' },
  copyDir: '/x/copy', bases: [{ id: 'flashcards', version: '2.0.0', dir: '/b' }], reason: 'mismatch', createdAt: 1, updatedAt: 1, phase: 'running', inbox: [], ...over,
})
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
type Reply = { ok: boolean; id: string }

describe('G-ui 12 结局信的收件箱期限', () => {
  const post = vi.mocked(postInboxMessage)
  let toast: ReturnType<typeof vi.spyOn>
  const report = vi.fn(async () => ({ ok: true }))
  beforeEach(() => {
    resetAddonRebaseForTest({ inboxTimeoutMs: 30 })
    post.mockReset()
    report.mockClear()
    toast = vi.spyOn(useApp.getState(), 'toast').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    ;(window as unknown as { tangu?: unknown }).tangu = { addonsRebase: { report } }
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    delete (window as unknown as { tangu?: unknown }).tangu
    useAddonRebase.setState({ jobs: [] })
    resetAddonRebaseForTest()
  })

  it('idempotency: a persisted job retries the same outcome with the same key, distinct from other outcomes and jobs', async () => {
    post.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue({ ok: true, id: 'letter' })
    useAddonRebase.setState({ jobs: [job({ phase: 'ready' })] })
    await notifyAll()
    resetAddonRebaseForTest()
    await notifyAll()
    useAddonRebase.setState({ jobs: [job({ phase: 'interrupted' }), job({ id: B, phase: 'ready' })] })
    await notifyAll()
    const keys = post.mock.calls.map(([, m]) => m.idempotencyKey)
    expect(keys).toHaveLength(4)
    expect(keys[0]).toMatch(/^[a-zA-Z0-9_.:-]{1,128}$/)
    expect(keys[1]).toBe(keys[0])
    expect(new Set(keys).size).toBe(3)
  })

  it('一封挂住过了期限:同一轮接着发下一个作业的;挂住的那封不补发;晚到的回包照记说过 + 信的 id', async () => {
    let release: ((r: Reply) => void) | null = null
    post.mockImplementationOnce(() => new Promise((r) => { release = r as (r: Reply) => void }) as never).mockResolvedValue({ ok: true, id: 'letter-b' } as never)
    useAddonRebase.setState({ jobs: [job({ id: A, phase: 'ready' }), job({ id: B, phase: 'ready' })] })
    const finished = await Promise.race([notifyAll().then(() => true), wait(500).then(() => false)])
    expect(finished).toBe(true) // 负对照(旧):这一轮卡在第一封上,后面的作业等着
    expect(post).toHaveBeenCalledTimes(2)
    expect(report).toHaveBeenCalledWith(B, { noticed: 'ready', inbox: 'letter-b' })
    useAddonRebase.setState({ jobs: [job({ id: A, phase: 'ready' }), job({ id: B, phase: 'ready', noticed: 'ready' })] }) // 主进程镜像回来
    await notifyAll()
    await wait(80)
    await notifyAll()
    expect(post).toHaveBeenCalledTimes(2) // 挂着的那封不补发
    expect(report).not.toHaveBeenCalledWith(A, expect.anything())
    release!({ ok: true, id: 'letter-a' })
    await wait(0); await wait(0)
    expect(report).toHaveBeenCalledWith(A, { noticed: 'ready', inbox: 'letter-a' })
    expect(toast).not.toHaveBeenCalled()
  })

  it('挂住的那封最后失败了:进退避(第一次弹一句),到点再试;不到点不试', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    let fail: (() => void) | null = null
    post.mockImplementationOnce(() => new Promise((_res, rej) => { fail = () => rej(new Error('offline')) }) as never).mockResolvedValue({ ok: true, id: 'letter-2' } as never)
    useAddonRebase.setState({ jobs: [job({ id: A, phase: 'ready' })] })
    await notifyAll()
    expect(post).toHaveBeenCalledTimes(1)
    fail!()
    await wait(0); await wait(0)
    expect(toast).toHaveBeenCalledTimes(1)
    await notifyAll()
    expect(post).toHaveBeenCalledTimes(1) // 不到 1 分钟:不试
    vi.setSystemTime(1_000_000 + 60_000)
    await notifyAll()
    expect(post).toHaveBeenCalledTimes(2)
    expect(report).toHaveBeenLastCalledWith(A, { noticed: 'ready', inbox: 'letter-2' })
  })

  it.each(['zh', 'en'] as const)('G3 A7 letters and cards keep diagnostics in the developer log (%s)', async (locale) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const before = currentLocale()
    const el = document.createElement('div')
    const root = createRoot(el)
    post.mockResolvedValue({ ok: true, id: 'letter' } as never)
    try {
      setLocaleGlobal(locale)
      for (const code of ['checks', 'required-baseline', 'cannot', 'error', 'unknown', 'post-check']) {
        const detail = `raw diagnostic for ${code}`
        const failure = code === 'cannot' ? { code, tangu: detail } : { code: code === 'required-baseline' ? 'checks' : code, detail }
        const j = job({ phase: code === 'post-check' ? 'restored' : 'failed', failure, inbox: ['letter'] })
        if (code === 'checks') j.verify = { pass: false, problems: [{ key: 'hook', detail: 'raw hook mismatch' }] } as RebaseJobView['verify']
        if (code === 'required-baseline') j.verify = { pass: false, problems: [{ key: code, detail }] } as RebaseJobView['verify']
        await act(async () => {
          useAddonRebase.setState({ jobs: [j] })
          root.render(React.createElement(HostLocaleProvider, null, React.createElement(AddonRebaseCard, { msgId: 'letter' })))
        })
        await notifyAll()
        const body = post.mock.calls.at(-1)![1].body!
        if (code === 'required-baseline') expect(body).toContain(locale === 'zh' ? '必需挂接清单' : 'list of required hooks')
        expect.soft(body).toMatch(locale === 'zh' ? /[一-龥]/ : /^[A-Z]/)
        expect.soft(body).not.toContain('raw')
        expect.soft(el.textContent).toContain(body)
        expect.soft(el.textContent).not.toContain('raw')
        expect.soft(JSON.stringify(vi.mocked(console.warn).mock.calls)).toContain(detail)
      }
      expect(post).toHaveBeenCalledTimes(6)
      expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).toContain('raw hook mismatch')
    } finally {
      await act(async () => root.unmount())
      setLocaleGlobal(before)
      vi.unstubAllGlobals()
    }
  })

  it('G2 A6 the first pass reads B again after another pass delivered it', async () => {
    post.mockImplementationOnce(() => new Promise(() => {}) as never).mockResolvedValue({ ok: true, id: 'b' } as never)
    const a = job({ phase: 'ready' }), b = job({ id: B, phase: 'ready' })
    useAddonRebase.setState({ jobs: [a, b] })
    const first = notifyAll()
    await notifyAll()
    expect(report).toHaveBeenCalledWith(B, { noticed: 'ready', inbox: 'b' })
    useAddonRebase.setState({ jobs: [a, { ...b, noticed: 'ready' }] })
    await first
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('G2 A8 the fallback toast omits the main process check details', async () => {
    post.mockRejectedValueOnce(Error('offline'))
    useAddonRebase.setState({ jobs: [job({ phase: 'failed', failure: { code: 'checks', detail: 'local copy failed verification' } })] })
    await notifyAll()
    expect(toast).toHaveBeenCalledOnce()
    expect(toast.mock.calls[0][0]).not.toContain('local copy failed verification')
  })

  it.each([
    [{ ok: true, outcome: 'released' }, '好了。原来那份再留 7 天，之后自动清掉。'],
    [{ ok: true, outcome: 'resolved' }, '核对上了，已照常收尾。'],
    [{ ok: false, reason: 'busy' }, '现在核对不了，稍后再试。'],
    [{ ok: false, reason: 'unknown' }, '现在核对不了，稍后再试。'],
  ] as const)('G2 B6 settings requests release through the main window %j', async (reply, expected) => {
    const req = parseAddonRebaseRequest(JSON.stringify({ op: 'release', jobId: A }))
    expect(req).toEqual({ op: 'release', jobId: A })
    const release = vi.fn(async () => reply)
    ;(window.tangu as any).addonsRebase.releaseStuck = release
    useAddonRebase.setState({ jobs: [{ ...job({ phase: 'ready' }), stuck: 'digest-unreadable' }] })
    await handleAddonRebaseRequest(req!)
    expect(release).toHaveBeenCalledWith(A)
    expect(toast.mock.calls[0][0]).toBe(expected)
  })

  it.each([
    ['zh', '没能清理这次适配的副本。可以稍后到「动态」打开这次适配的通知，点「不要」再试。', '不要'],
    ['en', 'Couldn’t clean up the adaptation copy. Open the adaptation notification in Activity and try Discard again later.', 'Discard'],
  ] as const)('B2e a locked copy can be discarded from the inbox after cancellation (%s)', async (locale, message, discardLabel) => {
    const previousLocale = currentLocale()
    const previousAppState = useApp.getState()
    const sessionId = 'adaptation-session'
    const draft = job({ sessionId, inbox: ['letter'] })
    const ipcError = new Error("Error invoking remote method 'addons:rebase:dismiss': Error: EBUSY: resource busy or locked, rmdir '/fixture/copy'")
    const stop = vi.fn(async () => {
      useAddonRebase.setState({ jobs: [{ ...draft, phase: 'failed', failure: { code: 'stopped' } }] })
      return true
    })
    useApp.setState({ runningBySession: { [sessionId]: 'adaptation-run' }, stop })
    const dismiss = vi.fn().mockRejectedValueOnce(ipcError).mockImplementationOnce(async () => {
      useAddonRebase.setState({ jobs: [{ ...draft, phase: 'dismissed' }] })
      return { ok: true }
    })
    Object.assign(window.tangu!.addonsRebase!, { dismiss })
    useAddonRebase.setState({ jobs: [draft] })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const el = document.createElement('div')
    const root = createRoot(el)
    try {
      setLocaleGlobal(locale)
      const req = parseAddonRebaseRequest(JSON.stringify({ op: 'cancel', jobId: A }))!
      await expect(handleAddonRebaseRequest(req)).resolves.toBeUndefined()
      expect(stop).toHaveBeenCalledExactlyOnceWith(sessionId, 'automatic')
      expect(stop).toHaveBeenCalledBefore(dismiss)
      expect(dismiss).toHaveBeenCalledExactlyOnceWith(A)
      expect(toast).toHaveBeenCalledExactlyOnceWith(message, true)
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(A), ipcError)
      expect(report).not.toHaveBeenCalled()
      expect(useAddonRebase.getState().jobs[0]).toMatchObject({ phase: 'failed', failure: { code: 'stopped' } })

      await act(async () => root.render(React.createElement(HostLocaleProvider, null, React.createElement(AddonRebaseCard, { msgId: 'letter' }))))
      const discard = el.querySelector<HTMLButtonElement>('[data-addon-rebase-act="discard"]')!
      expect(discard.textContent).toBe(discardLabel)
      await act(async () => discard.click())
      expect(dismiss.mock.calls).toEqual([[A], [A]])
      expect(stop).toHaveBeenCalledTimes(1)
      expect(toast).toHaveBeenCalledTimes(1)
      expect(useAddonRebase.getState().jobs[0]?.phase).toBe('dismissed')
    } finally {
      await act(async () => root.unmount())
      useApp.setState(previousAppState, true)
      setLocaleGlobal(previousLocale)
      vi.unstubAllGlobals()
    }
  })

  it.each([true, false])('B2e preserves the normal dismiss reply (ok=%s)', async (ok) => {
    const draft = job({})
    const dismiss = vi.fn(async () => {
      if (ok) useAddonRebase.setState({ jobs: [{ ...draft, phase: 'dismissed' }] })
      return { ok }
    })
    Object.assign(window.tangu!.addonsRebase!, { dismiss })
    useAddonRebase.setState({ jobs: [draft] })
    await handleAddonRebaseRequest({ op: 'cancel', jobId: A })
    expect(dismiss).toHaveBeenCalledExactlyOnceWith(A)
    expect(toast).not.toHaveBeenCalled()
    expect(useAddonRebase.getState().jobs[0]?.phase).toBe(ok ? 'dismissed' : draft.phase)
  })
})
