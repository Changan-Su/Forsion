import type { InstalledPackage } from './packages'

/** Resolve a projection from the installed graph in installation order.
 * A missing, denied or cyclic dependency cannot promote any of its dependants. */
export function selectPackages(packages: InstalledPackage[], allow: (pack: InstalledPackage) => boolean,
  requires: (pack: InstalledPackage) => readonly string[] = pack => pack.manifest.requires ?? []) {
  const candidates = packages.filter(allow)
  const selected = new Set<string>()
  for (let previous = -1; selected.size !== previous;) {
    previous = selected.size
    for (const pack of candidates) {
      if (!selected.has(pack.manifest.id) && requires(pack).every(id => selected.has(id))) selected.add(pack.manifest.id)
    }
  }
  return candidates.filter(pack => selected.has(pack.manifest.id))
}
