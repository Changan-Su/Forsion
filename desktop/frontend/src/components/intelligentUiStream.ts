import { useLayoutEffect, useMemo, useRef } from 'react'
import type { ToolEvent } from '../../../../tangu-agent/src/contracts/clientTypes'
import { readUIDocument, readUIDraft, type UIDocument } from '../../../../tangu-agent/src/contracts/intelligentUi'
import { createUIDraftParser, createUITitleReader } from '../../../../tangu-agent/src/contracts/intelligentUiDraft'
import { intelligentDocOf } from '../../../../tangu-agent/src/contracts/intelligentUiSurface'
import { streamingArgString } from '../views/streamingWrite'

/** title: a live card's heading, set only until its first block arrives. */
type Reading = { doc?: UIDocument; title?: string; complete: boolean }
/** Only sourceRef can change the normalized representation of a previously valid command card. */
export function uiActionIdentity(scope: string, ev: ToolEvent, doc: UIDocument): string | undefined {
  let identityDoc = doc
  if (doc.resources.some(r => r.kind === 'source' && r.sourceRef)) {
    if (!ev.arguments) return undefined
    try { identityDoc = readUIDocument(JSON.parse(JSON.parse(ev.arguments).document), 'actionIdentity') }
    catch { return undefined }
  }
  return JSON.stringify([scope, ev.id, doc.id, JSON.stringify(identityDoc)])
}

export function intelligentDocumentOf(ev: ToolEvent, live: boolean, parse?: ReturnType<typeof createUIDraftParser>, readTitle?: ReturnType<typeof createUITitleReader>): Reading {
  if (ev.name !== 'intelligent_ui' || !ev.arguments) return { complete: false }
  const doc = intelligentDocOf(ev)
  if (doc) return { doc, complete: true }
  // History and cancellation use the stateless fallback. No actions until the full call succeeds.
  const text = streamingArgString(ev.arguments, 'document')
  if (!text) return { complete: false }
  const draft = live && parse ? parse(text) : readUIDraft(text)
  return { doc: draft, title: draft || !live || ev.done ? undefined : readTitle?.(text), complete: false }
}

/** A reconnect can replay a shorter prefix. Retain the committed blocks until it catches up, but
 * never retain action readiness. A successful, fully validated replacement always wins. */
export function useIntelligentDocument(event: ToolEvent, live: boolean, sessionId?: string, messageId?: string): Reading {
  const parse = useMemo(() => createUIDraftParser(), [event.id, sessionId, messageId])
  const readTitle = useMemo(() => createUITitleReader(), [parse])
  const reading = useMemo(() => intelligentDocumentOf(event, live, parse, readTitle),
    [parse, readTitle, event.name, event.arguments, event.done, event.isError, event.result, live])
  const last = useRef<{ parse: typeof parse; doc: UIDocument; args: string } | undefined>(undefined)
  const previous = last.current?.parse === parse ? last.current : undefined
  const next = reading.doc
  const args = event.arguments ?? ''
  // An interrupted replacement may keep the id and early blocks, but change the document header.
  // Only retain a shorter, malformed live replay if *all* of its validated data matches the prefix.
  const rewind = previous && next && !reading.complete && next.blocks.length < previous.doc.blocks.length
    && (previous.args.startsWith(args) || (live && !event.done
      && JSON.stringify(next) === JSON.stringify({ ...previous.doc, blocks: previous.doc.blocks.slice(0, next.blocks.length) })))
  const doc = rewind ? previous.doc : next ?? previous?.doc
  useLayoutEffect(() => {
    if (next && !rewind) last.current = { parse, doc: next, args }
    else if (!previous) last.current = undefined
  }, [parse, next, args, rewind, previous])
  return { doc, title: doc ? undefined : reading.title, complete: reading.complete }
}
