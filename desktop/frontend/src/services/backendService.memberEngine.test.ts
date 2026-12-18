// @vitest-environment happy-dom
/**
 * 组织成员页(Unit 页面声明 member、带成员引擎):本页引擎是多账号引擎,白名单外的读按设计一律 403。
 * 这类读不发出去,直接抛和 403 LOCAL_ONLY 同形的错;白名单里的读、写请求、别的页面照常发。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authFetch } from './http'
import { getAgentsMeta, listPlugins, memberEngineRefuses, request } from './backendService'
import { connectionTarget } from './engine/targets'

vi.mock('./http', () => ({ authFetch: vi.fn() }))
const page = window as unknown as { __FORSION_UNIT_PAGE__?: unknown }
const home = { key: 'home' } as const

beforeEach(() => {
  vi.mocked(authFetch).mockReset()
  vi.mocked(authFetch).mockImplementation(() => Promise.resolve(new Response('{}', { status: 200 })))
})
afterEach(() => { delete page.__FORSION_UNIT_PAGE__ })

describe('memberEngineRefuses', () => {
  it('成员页 + 本页引擎:白名单外的 GET 不发', () => {
    page.__FORSION_UNIT_PAGE__ = { member: { engineAvailable: true } }
    for (const p of ['/agent/commands', '/agent/processes', '/agent/plugins', '/agent/projects', '/agent/engines', '/agent/special/config', '/agent/agents-meta', '/agent/teams']) {
      expect(memberEngineRefuses(home, p), p).toBe(true)
    }
    for (const p of ['/agent/sessions?archived=false', '/agent/agents', '/agent/agents/xyra/avatar', '/agent/inbox/unread-count', '/agent/models?app_id=tangu']) {
      expect(memberEngineRefuses(home, p), p).toBe(false)
    }
    expect(memberEngineRefuses(home, '/agent/teams', { method: 'POST' }), '写请求照常发,由那边判').toBe(false)
    expect(memberEngineRefuses({ key: 'unit:x' } as any, '/agent/teams'), '别的目标不管').toBe(false)
  })

  it('不是成员页 / 成员页没有引擎:一律不拦', () => {
    expect(memberEngineRefuses(home, '/agent/teams')).toBe(false)
    page.__FORSION_UNIT_PAGE__ = { instanceId: 'x' }
    expect(memberEngineRefuses(home, '/agent/teams')).toBe(false)
    page.__FORSION_UNIT_PAGE__ = { member: { engineAvailable: false } }
    expect(memberEngineRefuses(home, '/agent/teams')).toBe(false)
  })
})

describe('request() 在成员页上', () => {
  it('白名单外的读直接抛 403 LOCAL_ONLY,不发请求;调用方原有的兜底照旧生效', async () => {
    page.__FORSION_UNIT_PAGE__ = { member: { engineAvailable: true } }
    const t = { ...connectionTarget({ backendUrl: 'http://unit/engine/u1', token: 't' } as any), key: 'home' } as any
    const err = await request(t, '/agent/engines').catch((e) => e)
    expect([err.status, err.code]).toEqual([403, 'LOCAL_ONLY'])
    expect(await listPlugins(t)).toEqual([])
    expect(await getAgentsMeta(t)).toEqual({ order: [], defaultSlug: 'xyra' })
    expect(authFetch).not.toHaveBeenCalled()
    await request(t, '/agent/agents')
    expect(authFetch).toHaveBeenCalledTimes(1)
  })
})
