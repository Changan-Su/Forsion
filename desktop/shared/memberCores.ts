// The approved web digest binds the renderer entry, capabilities and complete
// layouts to a reviewed desktop package. No other core identity can be claimed.
export const memberCores: ReadonlyArray<{
  plugin: string; version: string; webDigest: string; spaces: string[]; capabilities: string[]
}> = [{
  plugin: 'forsion-calendar', version: '0.1.18',
  webDigest: '5aa11f24c5a5b770c350d227e1b2d7d53966c06b51045abab1d47faca62ff448',
  spaces: ['forsion-calendar', 'forsion-todo'], capabilities: ['databases', 'noteTasks', 'calendar'],
}]

export function memberCore(row: { plugin: string; version?: string; webDigest?: string; profile?: { spaces?: string[]; workFolder: boolean } }) {
  return memberCores.find(c => c.plugin === row.plugin && c.version === row.version && c.webDigest === row.webDigest &&
    row.profile?.workFolder === false && JSON.stringify(row.profile.spaces) === JSON.stringify(c.spaces))
}
