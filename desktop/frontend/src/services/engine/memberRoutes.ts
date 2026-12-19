/**
 * 组织成员页(Unit 页面声明了 member、带成员引擎)上,本页的引擎是多账号引擎:白名单外的读按设计一律 403。
 * 这类读不发出去,由调用的入口(backendService.request / blobFetch、engineFetch)直接给和 403 LOCAL_ONLY 同形的失败,
 * 免得每次加载刷一串失败请求。判定用引擎与宿主共用的那份路由契约;写请求照常发,由那边判。别的页面一律不管。
 */
import { accountReadAllowed } from '../../../../../tangu-agent/src/contracts/accountRoutes'

export function memberEngineRefuses(t: { key: string }, path: string, init?: RequestInit): boolean {
  if (t.key !== 'home' || (init?.method && init.method.toUpperCase() !== 'GET')) return false
  const page = typeof window === 'undefined' ? undefined
    : (window as unknown as { __FORSION_UNIT_PAGE__?: { member?: { engineAvailable?: boolean } } }).__FORSION_UNIT_PAGE__
  return !!page?.member?.engineAvailable && !accountReadAllowed(path)
}

/** 给按 Response 判断的入口用:不发请求,回一个 403 LOCAL_ONLY。 */
export const memberRefusal = (): Response =>
  new Response(JSON.stringify({ code: 'LOCAL_ONLY', detail: 'Not available on this page' }), { status: 403, headers: { 'Content-Type': 'application/json' } })
