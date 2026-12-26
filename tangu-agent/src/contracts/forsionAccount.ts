/** Stable account identity for local cloud state. JWT decoding is identification only;
 * the server remains responsible for verifying the token before granting access. */
export function forsionAccountId(cloudUrl: string, token: string): string | null {
  const userId = forsionTokenUserId(token)
  return userId === null ? null : forsionAccountIdForUser(cloudUrl, userId)
}

export function forsionAccountIdForUser(cloudUrl: string, userId: string): string | null {
  try {
    const url = new URL(cloudUrl)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}::${String(userId)}`
  } catch {
    return null
  }
}

function tokenClaims(token: string) {
  try {
    const encoded = token.split('.')[1]
    if (!encoded) return null
    const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/')
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return null
  }
}

export function forsionTokenUserId(token: string): string | null {
  const claims = tokenClaims(token)
  const userId = claims?.userId ?? claims?.sub
  return (typeof userId === 'string' || typeof userId === 'number') && String(userId).trim() ? String(userId) : null
}

/** Invalid timestamps alone do not make a token with a session ID a legacy login. */
export function lacksForsionSessionId(token: string): boolean {
  const claims = tokenClaims(token)
  return !!claims && claims.jti === undefined
}

/** A renewal keeps its login's jti. Times are JWT seconds, never milliseconds. */
export function forsionSession(token: string): { jti: string; iat: number; exp: number } | null {
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return null
  const { jti, iat, exp } = tokenClaims(token) ?? {}
  if (typeof jti !== 'string' || !jti.trim() || !Number.isSafeInteger(iat) || !Number.isSafeInteger(exp)
    || iat <= 0 || exp <= iat || exp >= 10_000_000_000) return null
  return { jti, iat, exp }
}

export const CALENDAR_SETTINGS_ENDPOINT = '/agent/human/Settings/calendar.db'
export const SETTINGS_ACCOUNT_HEADER = 'X-Forsion-Account'
export const SETTINGS_ACCOUNT_PARTITION = '.account-settings'
export const SETTINGS_SYNC_SHADOW = '.cloudsync-settings.json'
/** First 32 lowercase hexadecimal digits of SHA-256 over the UTF-8 account identity. */
export function settingsAccountKeyOf(digest: Uint8Array): string {
  return Array.from(digest.subarray(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
