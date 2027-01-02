// This tool runs standalone. Keep its manifest checks in sync with Forsion Genesis.
// https://github.com/Changan-Su/Forsion/blob/main/desktop/shared/builtinAddon.ts
function release(value, limit = 64) {
  if (typeof value !== 'string' || value.length > 64 || value.trim().length > limit) return
  const parts = /^[vV]?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(value.trim())
  if (!parts || parts[5]?.split('.').some(x => !x)) return
  const pre = parts[4]?.split('.') ?? []
  if (pre.some(x => !x || /^0\d+$/.test(x))) return
  return { core: parts.slice(1, 4).map(BigInt), pre, build: BigInt(/^build\.(\d+)$/.exec(parts[5])?.[1] ?? '0') }
}

function order(a, b) {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1
  if (!a.pre.length !== !b.pre.length) return a.pre.length ? -1 : 1
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i]
    if (x === y) continue
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y)
    if (nx !== ny) return nx ? -1 : 1
    return (nx ? BigInt(x) < BigInt(y) : x < y) ? -1 : 1
  }
  return a.build === b.build ? 0 : a.build < b.build ? -1 : 1
}

export function builtinManifestProblems(manifest, entries = []) {
  const problems = []
  const bases = Array.isArray(manifest.extends) ? manifest.extends : [manifest.extends]
  const base = bases[0]
  if (manifest.apiVersion !== 2 || bases.length !== 1 || base?.id !== 'forsion' || base.market !== undefined || base.uses !== undefined) {
    problems.push('A Forsion UI add-on requires apiVersion 2 and extends only {"id":"forsion"} without market or uses.')
  }
  const min = release(manifest.minAppVersion, 40)
  if (!min || order(min, release('2.15.19')) < 0) problems.push('A Forsion UI add-on needs minAppVersion 2.15.19 or later.')
  if (manifest.maxAppVersion != null) {
    const max = release(manifest.maxAppVersion)
    if (!max || !min || order(max, min) <= 0) problems.push('maxAppVersion must be greater than minAppVersion.')
  }
  if (base?.minVersion !== undefined && (!release(base.minVersion, 32) || base.minVersion.trim().startsWith('V'))) {
    problems.push('Use a release version for extends.minVersion.')
  }
  if (['deep', 'overlay', 'samples'].some(k => manifest[k] !== undefined)) problems.push('A Forsion UI add-on cannot declare deep, overlay or samples.')
  if (entries.some(name => ['skills', 'agents', 'tangu-plugins'].includes(name.toLowerCase()))) {
    problems.push('A Forsion UI add-on cannot bundle skills, agents or engine plugins.')
  }
  return problems
}
