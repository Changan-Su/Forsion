/** The decisions about a share that arrives on iOS (native half: ShareInboxPlugin.swift, ShareExtension/). No capacitor
 *  import: scripts/share-inbox.test.cjs runs this in node. */

/** `uri` is a document the share extension left in the App Group, `url` the address `convertFileSrc` made of it. That
 *  address is served by the route for any file this app can read, its sign-in included, so only the exact shape the native
 *  side writes is let through: `…/ShareInbox/<share>/<number>`, and nothing a browser would rewrite before asking for it. */
export function staysInShareInbox(uri: string, url: string): boolean {
  const path = /^file:\/\/((?:\/[^/\\?#%]+)+\/ShareInbox\/[0-9A-Za-z-]+\/\d+)$/.exec(uri)?.[1]
  if (!path || path.split('/').some((part) => part === '.' || part === '..')) return false
  try {
    return url === `capacitor://localhost/_capacitor_file_${path}` && new URL(url).pathname === `/_capacitor_file_${path}`
  } catch {
    return false
  }
}

/** A page shared from a browser comes as its address and its title: both are kept, title first, unless the text already
 *  opens with the title or has it as a line of its own (it can be a word of the address, so "contains" is not enough).
 *  A title without text is not text. Same rule as Android's SharedContent.withSubject. */
export function withSubject(subject: unknown, text: string): string {
  const s = typeof subject === 'string' ? subject.trim() : ''
  const t = text.trim()
  return !s || !t || t.startsWith(s) || t.split('\n').some((line) => line.trim() === s) ? t : `${s}\n${t}`
}
