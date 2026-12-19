// The account Home is drawn for. Until the engine reports auth status (authInfo === null and
// not yet asked) the real account is unknown; Home then uses the last account seen on this
// device, but only to pick the default home and its cached copy for display. Anything that
// reads, writes or decides ownership must check `known` (or the real authInfo) instead.
// Asked but no answer (no account bridge, the call failed, delegated admin) counts as signed out.
import { useEffect } from 'react'
import { useApp } from '../stores/appStore'

const LAST = 'forsion.home.lastAccount'

function lastAccount(): string {
  try {
    const value = JSON.parse(localStorage.getItem(LAST) ?? '""')
    return typeof value === 'string' ? value : ''
  } catch { return '' }
}

type Identity = { authInfo: unknown; authAsked: boolean; cfgLoaded: boolean; desktopMode: string | null }
/** Still waiting for the answer to "who is signed in". Only a managed engine has such a wait:
 *  with an external engine the question may never be asked (no token, failed connect), and Home
 *  then reads as the signed-out account, as it always did. */
export const homeIdentityPending = (s: Identity): boolean =>
  s.authInfo === null && !s.authAsked && (!s.cfgLoaded || s.desktopMode === 'managed')

export function useHomeAccount(): { account: string; known: boolean } {
  const known = useApp(s => !homeIdentityPending(s))
  const real = useApp(s => s.authInfo?.accountId ?? '')
  useEffect(() => {
    if (!known) return
    try { localStorage.setItem(LAST, JSON.stringify(real)) } catch { /* Display hint only. */ }
  }, [known, real])
  return known ? { account: real, known } : { account: lastAccount(), known }
}
