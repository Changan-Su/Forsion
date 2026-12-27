// The user chooses the destination. A quote only determines where to insert within that note.
import { usePageStore } from '@amadeus/store/pageStore'
import { currentAuthGeneration } from '../../stores/appStore'
import type { UiMessage } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { normalizeMath } from '../../services/mathNormalize'
import { hasUnifiedInstance, unifiedInsertReply, type ReplyAnchor } from '../../amadeus/unified/lifecycle'
import { notifyApp } from '../../stores/notificationStore'
import { registerMessages, translate } from '../../i18n'

registerMessages({
  'chat.action.insertNote': { zh: '插入笔记', en: 'Insert into note' },
  'chat.insertNote.pick': { zh: '选择要插入的笔记', en: 'Choose a note to insert into' },
  'chat.insertNote.done': { zh: '已插入「{name}」', en: 'Inserted into “{name}”' },
  'chat.insertNote.failed': { zh: '未能插入，请确认所选笔记仍可编辑。', en: 'Could not insert. Check that the selected note is still editable.' },
  'chat.insertNote.undo': { zh: '撤销', en: 'Undo' },
  'chat.insertNote.undoStale': { zh: '笔记之后又有改动，请在笔记里撤销', en: 'The note has changed since — undo it in the note' },
})

/** 「问 Tangu」发起的出处:哪篇 + 标题锚 + 被引用的原文。 */
export interface AskOrigin {
  path: string
  anchor: ReplyAnchor
}

// Composer 把引用条拼成 `> 行` 前缀(composeOutgoing);askTanguQuote 的末行是 `— [[路径#标题]]`。
const ORIGIN_RE = /^> — \[\[([^\]|#\n]+)(?:#([^\]|\n]+))?\]\]\s*$/

/** 一条用户消息里的「问 Tangu」出处;没有 → null。原文 = 出处行之前连着的那几行引用(去掉 `> `)。 */
export function parseAskOrigin(content: string): AskOrigin | null {
  const lines = content.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = ORIGIN_RE.exec(lines[i])
    if (!m) continue
    const quoted: string[] = []
    for (let k = i - 1; k >= 0 && lines[k].startsWith('>'); k--) quoted.unshift(lines[k].replace(/^> ?/, ''))
    const heading = m[2]?.trim()
    const text = quoted.join('\n').trim()
    return { path: m[1].trim(), anchor: { ...(heading ? { heading } : {}), ...(text ? { text } : {}) } }
  }
  return null
}

/** assistantId 那条回答所在的对话由哪次「问 Tangu」发起:往回找最近一条带出处的用户消息(追问几轮后插回的也算)。 */
export function askOriginOf(messages: UiMessage[], assistantId: string): AskOrigin | null {
  const at = messages.findIndex((m) => m.id === assistantId)
  for (let i = (at < 0 ? messages.length : at) - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role !== 'user') continue
    const hit = parseAskOrigin(m.content)
    if (hit) return hit
  }
  return null
}

/** 要插进笔记的 markdown:正文原样(代码块 / 公式保留),公式定界符与聊天渲染同口径。 */
export function replyMarkdown(body: string): string {
  return normalizeMath(body).trim()
}

function noteName(path: string): string {
  return (path.split('/').pop() || path).replace(/\.md$/i, '')
}

/** Pass the same body as Copy (suggestions, tasks and artifact fences removed), or a complete HTML card fence. */
export async function insertReplyToNote(body: string, origin: AskOrigin | null): Promise<void> {
  const md = replyMarkdown(body)
  if (!md) return
  const { vaultRoot, onlineVault, vaultSide } = usePageStore.getState()
  const auth = currentAuthGeneration()
  const fail = () => notifyApp({ text: translate('chat.insertNote.failed'), level: 'warning', inAppOnly: true })
  try {
    const { pickNote, openNote, fileViewRef } = await import('../../amadeusNav')
    const valid = (path: string) => {
      const s = usePageStore.getState()
      return vaultRoot && s.vaultRoot === vaultRoot && s.onlineVault === onlineVault && s.vaultSide === vaultSide
        && auth === currentAuthGeneration() && s.pages.includes(path) && fileViewRef(path)?.type === 'amadeus-editor'
    }
    let picked = false
    await pickNote(translate('chat.insertNote.pick'), async (path) => {
      if (picked) return
      picked = true
      try {
        if (!valid(path)) return fail()
        if (!hasUnifiedInstance(path)) await openNote(path, { newTab: true })
        if (!valid(path)) return fail()
        const done = unifiedInsertReply(md, { path, anchor: origin?.path === path ? origin.anchor : null })
        if (!done) return fail()
        showReceipt(done)
      } catch { fail() }
    })
  } catch { fail() }
}

function showReceipt(done: { path: string; undo: () => boolean }): void {
  notifyApp({
    text: translate('chat.insertNote.done', { name: noteName(done.path) }),
    level: 'success',
    receipt: true,
    durationMs: 8000,
    action: {
      label: translate('chat.insertNote.undo'),
      run: () => {
        if (!done.undo()) notifyApp({ text: translate('chat.insertNote.undoStale'), level: 'info', inAppOnly: true })
      },
    },
  })
}
