import { baseTierOnly } from '../desktop/electron/remoteSessionGate'
import type { UnitWebDeps } from '../desktop/electron/unitWeb'
import type { RemoteAccessStatus } from '../desktop/shared/remoteSessions'

const open: RemoteAccessStatus = { remoteSessions: true, principal: 'account', caller: 'trusted', maxApprovalMode: 'auto-edit' }

/** unit.json `cloud.relayedSessions`: requests from the relay get the session tier without an on-device confirmation.
 *  The relay has already checked who may reach this Unit. Any other way in keeps the default gate, and the engine route
 *  allow-list, the remote mark and the approval ceiling still apply. */
export const relayedSessions: NonNullable<UnitWebDeps['remoteAccess']> = {
  gateEngine: ({ method, path, via }) => via === 'tunnel' ? { ok: true } : baseTierOnly(method, path),
  status: (caller) => caller.kind === 'unit' || caller.kind === 'account' ? { ...open, principal: caller.kind }
    : { remoteSessions: false, principal: caller.kind === 'paired' ? 'lan' : caller.kind, caller: 'unconfirmed', maxApprovalMode: 'auto-edit' },
  request: async (caller) => relayedSessions.status(caller),
}
