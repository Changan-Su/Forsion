/** Which account a signed-in status belongs to (null = signed out): the key of this device's per-account record. */
export const accountKeyOf = (st: { loggedIn?: boolean; accountId?: string | null; username?: string | null } | null | undefined): string | null =>
  st?.loggedIn ? (st.accountId || st.username || null) : null
