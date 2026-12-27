import { describe, expect, it } from 'vitest'
import { relayedSessions } from '../../unit/relayedSessions'

const ask = (via: 'lan' | 'tunnel' | 'p2p' | null, method: string, path: string) =>
  relayedSessions.gateEngine({ method, path, via, caller: { kind: 'account' } })

describe('Unit cloud.relayedSessions', () => {
  it('lets the relay start sessions and runs, and no other way in', () => {
    for (const path of ['/agent/sessions', '/agent/runs']) {
      expect(ask('tunnel', 'POST', path)).toEqual({ ok: true })
      for (const via of ['lan', 'p2p', null] as const) expect(ask(via, 'POST', path)).toMatchObject({ ok: false, status: 403, body: { code: 'REMOTE_SESSIONS_OFF' } })
    }
    expect(ask('lan', 'GET', '/agent/sessions')).toEqual({ ok: true })
  })
  it('reports the same thing to the page', async () => {
    expect(relayedSessions.status({ kind: 'account' })).toMatchObject({ remoteSessions: true, caller: 'trusted', maxApprovalMode: 'auto-edit' })
    expect(await relayedSessions.request({ kind: 'p2p' })).toMatchObject({ remoteSessions: false, caller: 'unconfirmed' })
  })
})
