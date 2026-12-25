/**
 * 锁定窗口里的「登录」:浏览器登录(和 `tangu login` 同一组端点)。锁着的时候不装 Extend,平时那套登录不在。
 * 只收这份 Unit 所属账号的登录;登成别的账号就不写,原来的登录留着。无 Electron 依赖,vitest 直测。
 */
import { orgUnitLogin, type OrgUnitLogin } from './orgUnits'

export type OrgLockLoginResult = { state: 'ok'; login: OrgUnitLogin } | { state: 'other' | 'expired' | 'failed' | 'cancelled' }
export interface OrgLockLoginInput {
  cloudUrl: string
  /** 这份 Unit 所属的账号。 */
  accountId: string
  request(url: string, init: RequestInit): Promise<Response>
  /** 链接和验证码拿到了:打开浏览器、把验证码显示出来。 */
  onCode(url: string, code: string): void
  signal: AbortSignal
  sleep?(ms: number): Promise<void>
}

export async function orgLockLogin(o: OrgLockLoginInput): Promise<OrgLockLoginResult> {
  const base = o.cloudUrl.replace(/\/+$/, '')
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const post = async (path: string, body: object): Promise<Response> =>
    o.request(`${base}/api/auth/cli/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.any([o.signal, AbortSignal.timeout(15_000)]) })
  let start: Record<string, unknown>
  try {
    const res = await post('start', {})
    if (!res.ok) return { state: 'failed' }
    start = (await res.json()) as Record<string, unknown>
    const url = new URL(typeof start.verification_uri_complete === 'string' ? start.verification_uri_complete : `${String(start.verification_uri)}?code=${encodeURIComponent(String(start.user_code))}`)
    if (typeof start.device_code !== 'string' || (url.protocol !== 'https:' && url.protocol !== 'http:')) return { state: 'failed' }
    if (o.signal.aborted) return { state: 'cancelled' }
    o.onCode(url.href, typeof start.user_code === 'string' ? start.user_code : '')
  } catch { return { state: o.signal.aborted ? 'cancelled' : 'failed' } }
  const interval = Math.max(1, Number(start.interval) || 2) * 1000
  for (let left = (Number(start.expires_in) || 600) * 1000; left > 0; left -= interval) {
    await sleep(interval)
    if (o.signal.aborted) return { state: 'cancelled' }
    let res: Response
    try { res = await post('poll', { device_code: start.device_code }) } catch { continue }
    if (res.status === 410) return { state: 'expired' }
    const j = (await res.json().catch(() => null)) as { status?: unknown; token?: unknown } | null
    if (o.signal.aborted) return { state: 'cancelled' }
    if (j?.status !== 'approved' || typeof j.token !== 'string' || !j.token) continue
    const login = orgUnitLogin({ cloudUrl: base, token: j.token })
    return login?.accountId === o.accountId ? { state: 'ok', login } : { state: 'other' }
  }
  return { state: 'expired' }
}
