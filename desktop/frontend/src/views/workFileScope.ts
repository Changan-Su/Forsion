/** Only list normal workspace artifacts. Skip hidden or reserved trees and profile documents. */
export function workFileName(path: string): string | undefined {
  const parts = path.split(/[\\/]/).filter(Boolean)
  const name = parts.at(-1)
  if (!name || parts.some(p => p.startsWith('.') || /^(human|agents?|node_modules)$/i.test(p))) return
  if (/^(human|agents?|soul|memory)\.md$/i.test(name)) return
  return name
}
