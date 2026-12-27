/**
 * CloudHost.museControl():把后台下发的卜算子设置转交给本机引擎(/agent/special/muse/control),并读回生效情况。
 * 宿主只转交:形状、账号、版本先后都由引擎判断(tangu-agent/src/services/museControl.ts),这里不存、不改 config.json。
 */
export type MuseControlFailure = 'invalid' | 'account' | 'read-failed' | 'engine-not-ready' | 'unsupported'
export type MuseControlApplied = { ok: true; changed: boolean } | { ok: false; reason: MuseControlFailure }
export interface MuseControlHost {
  /** envelope = 服务端回的原样。ownerNamespace = sha256(accountId()),和引擎当前账号对不上就回 account。 */
  apply(ownerNamespace: string, envelope: unknown): Promise<MuseControlApplied>
  /** 解除这个账号的受控层。只在服务端明确回 managed:false 时调。 */
  release(ownerNamespace: string, revision: number): Promise<MuseControlApplied>
  /** 引擎的 MuseControlSnapshot;引擎没就绪 / 超时 / 引擎太老 = null。 */
  read(): Promise<unknown | null>
}
/** mark = 只有主进程和引擎知道的每次启动密钥;渲染层拿得到 token,拿不到它。 */
interface Engine { url: string; token: string; mark: string }

const TIMEOUT_MS = 15_000
const FAILURES: readonly unknown[] = ['invalid', 'account', 'read-failed']

export function createMuseControlHost(engine: () => Engine | null, doFetch: typeof fetch = fetch): MuseControlHost {
  const call = async (method: 'GET' | 'POST', body?: unknown): Promise<{ status: number; json: any } | null> => {
    const at = engine()
    if (!at) return null
    try {
      const r = await doFetch(`${at.url}/agent/special/muse/control`, {
        method, signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Authorization: `Bearer ${at.token}`, 'x-forsion-host-mark': at.mark, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      })
      return { status: r.status, json: await r.json().catch(() => null) }
    } catch { return null }
  }
  const apply = async (ownerNamespace: string, envelope: unknown): Promise<MuseControlApplied> => {
    const r = await call('POST', { ownerNamespace, envelope })
    if (r?.status === 404 || r?.status === 403) return { ok: false, reason: 'unsupported' }
    const result = r?.status === 200 ? r.json?.result : null
    if (result?.ok === true) return { ok: true, changed: result.changed === true }
    return { ok: false, reason: FAILURES.includes(result?.reason) ? result.reason : 'engine-not-ready' }
  }
  return {
    apply,
    release: (ownerNamespace, revision) => apply(ownerNamespace, { v: 1, revision, managed: false }),
    read: async () => { const r = await call('GET'); return r?.status === 200 ? r.json?.control ?? null : null },
  }
}
