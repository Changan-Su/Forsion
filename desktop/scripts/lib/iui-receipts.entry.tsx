/** iui-receipts.check.cjs 的页面:真 SketchCards + 真 sketchReceipts,回执 sink 记进 window.__iui.receipts(不发网络)。 */
import React from 'react'
import { createRoot } from 'react-dom/client'
import { SketchCards } from '../../frontend/src/components/SketchCard'
import { LocaleProvider } from '../../frontend/src/i18n'
import { markLiveSketch, setSketchReceiptSink, sketchReceiptKey } from '../../frontend/src/components/sketchReceipts'

type Card = { callId: string; html: string; title?: string; draft?: boolean; hidden?: boolean }
const receipts: Array<Record<string, unknown>> = []
setSketchReceiptSink((run, callId, body) => { receipts.push({ runId: run.runId, callId, ...body, at: Date.now() }) })

const cards = new Map<string, Card>()
const root = createRoot(document.getElementById('root')!)
const render = (): void => {
  root.render(<LocaleProvider>{[...cards.values()].map((c) => <div key={c.callId} style={{ marginBottom: 16, display: c.hidden ? 'none' : undefined }}><SketchCards items={[c]} stateScope="iui-check" /></div>)}</LocaleProvider>)
}

;(window as any).__iui = {
  receipts,
  live(callId: string) { markLiveSketch(sketchReceiptKey('iui-check', callId), { runId: 'run-check', sessionId: 'session-check', callId }) },
  mount(card: Card) { cards.set(card.callId, card); render() },
  finalize(callId: string, html: string) { const c = cards.get(callId); if (c) { cards.set(callId, { ...c, html, draft: undefined }); render() } },
  unmount(callId: string) { cards.delete(callId); render() },
}
