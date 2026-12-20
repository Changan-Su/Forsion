import { MessageChannelMain, type WebContents } from 'electron'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractZipToDir, MARKET_MANIFEST } from './marketInstall'
import { modeChanges, type ModeNotice } from './modeDisclosure'

type ReviewOptions = { slot?: string; codeNotice?: boolean; version?: string | null }

export async function confirmModes(sender: WebContents, bytes: Buffer, dest: string, type: string, slug: string, review: ReviewOptions) {
  if (type !== 'plugin' && type !== 'amadeus-plugin') return
  const dir = await mkdtemp(join(tmpdir(), 'mode-review-'))
  const rows = await (async () => {
    try {
      await extractZipToDir(bytes, dir, MARKET_MANIFEST[type])
      return await modeChanges(dir, dest, type === 'amadeus-plugin')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })()
  if (!await requestModeReview(sender, slug, rows, undefined, review)) throw new Error('install: cancelled')
}

export async function requestModeReview(sender: WebContents, slug: string, rows: ModeNotice[], signal?: AbortSignal, review: ReviewOptions = {}) {
  if (!rows.length && !review.codeNotice) return true
  if (signal?.aborted || sender.isDestroyed()) return false
  const approved = await new Promise<boolean>((resolve) => {
    const { port1, port2 } = new MessageChannelMain()
    const cancel = () => finish(false)
    const timeout = setTimeout(cancel, 180000)
    function finish(ok: boolean) {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', cancel)
      sender.off('destroyed', cancel)
      port1.removeAllListeners()
      port1.close()
      resolve(ok)
    }
    signal?.addEventListener('abort', cancel)
    sender.once('destroyed', cancel)
    port1.once('close', cancel)
    port1.once('message', event => finish(event.data === true))
    port1.start()
    try { sender.postMessage('market:reviewModes', { slug, rows, slot: review.slot, version: review.version }, [port2]) } catch { cancel() }
  })
  return approved
}
