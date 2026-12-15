import { validateUIDocument } from '../../../../tangu-agent/src/contracts/intelligentUi'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import type { WidgetOriginal } from '../services/widgetClient'

// A dashboard contains only the random reference. Publisher capabilities never
// leave this device. Shared definitions have no engine actions, records or files.
export function dynamicDocument(value: unknown) {
  const doc = validateUIDocument(value, { widget: true, maxVersion: 2, data: true, inputs: true })
  if (
    doc.resources.length ||
    doc.blocks.some(
      (b) =>
        b.kind === 'app-card' || (b.kind === 'actions' && b.items.some((a) => a.kind !== 'set' && a.kind !== 'copy')),
    )
  )
    throw Error('External actions are not portable')
  return doc
}
export const portableKey = (key: string) => /^[0-9a-f]{32}$/.test(key)
export function widgetFile(key: string, rev: number) {
  if (!portableKey(key)) throw Error('Invalid reference')
  if (!Number.isSafeInteger(rev) || rev < 1) throw Error('Invalid revision')
  return 'Widget-' + key + '-' + rev + '.widget.json'
}
export function latestRevision(files: string[], key: string) {
  if (!portableKey(key)) throw Error('Invalid reference')
  const pattern = new RegExp('^Widget-' + key + '-([1-9][0-9]*)[.]widget[.]json$')
  return files.reduce((latest, f) => {
    const n = Number(pattern.exec(f)?.[1])
    return Number.isSafeInteger(n) ? Math.max(n, latest) : latest
  }, 0)
}
export function serializeWidget(w: WidgetOriginal, key: string) {
  if (!portableKey(key) || w.deletedAt || w.entry !== 'widget.json' || !Number.isSafeInteger(w.rev) || w.rev < 1)
    throw Error('Invalid source')
  const doc = dynamicDocument(JSON.parse(w.content))
  const raw = JSON.stringify({ format: 'forsion-widget', version: 1, key, rev: w.rev, doc })
  if (new TextEncoder().encode(raw).length > 300000) throw Error('Large widget')
  return raw
}
export function parseSharedWidget(raw: string, key: string) {
  if (!portableKey(key) || raw.length > 300000) throw Error('Invalid file')
  const data = JSON.parse(raw)
  if (
    data.format !== 'forsion-widget' ||
    data.version !== 1 ||
    data.key !== key ||
    !Number.isSafeInteger(data.rev) ||
    data.rev < 1
  )
    throw Error('Invalid version')
  return { rev: data.rev as number, doc: dynamicDocument(data.doc) }
}

export type Binding = { key: string; rev: number; base: string; source: string }
export interface WidgetIO {
  readTextFile(path: string): Promise<string | null>
  writeTextFile(
    path: string,
    text: string,
    opts: { base?: string; strictExisting?: boolean; expectedRoot: string; create?: boolean },
  ): Promise<void | { ok: boolean }>
}
export function sourceOf(w: WidgetOriginal) {
  return JSON.stringify([w.scope, w.agentSlug, w.id, w.createdAt])
}
export async function publishWidget(
  io: WidgetIO,
  root: string,
  w: WidgetOriginal,
  last: Binding | undefined,
  valid: () => boolean,
) {
  const key = last?.key ?? crypto.randomUUID().replaceAll('-', '')
  const path = widgetFile(key, w.rev)
  const raw = serializeWidget(w, key)
  const source = sourceOf(w)
  if (!root || !valid() || !w.createdAt || (last && (last.source !== source || w.rev < last.rev)))
    throw Error('Stale source')
  const base = textFingerprint(raw)
  if (last?.rev === 0 && last.base !== base) throw Error('Source changed before first publication')
  if (last?.rev) {
    const current = await io.readTextFile(widgetFile(key, last.rev))
    if (!current || !valid()) throw Error('Missing original')
    if (current === raw) return { key, rev: w.rev, base, source }
    if (textFingerprint(current) !== last.base || parseSharedWidget(current, key).rev !== last.rev || w.rev <= last.rev)
      throw Error('Conflicting widget')
  }
  if (!valid()) throw Error('Home changed')
  const result = await io.writeTextFile(path, raw, { create: true, expectedRoot: root })
  if (!valid() || (!result?.ok && (await io.readTextFile(path)) !== raw)) throw Error('Write failed')
  return { key, rev: w.rev, base, source }
}
