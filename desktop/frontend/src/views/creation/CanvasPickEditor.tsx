import { createPortal } from 'react-dom'
import { useRef, useState } from 'react'
import { ImageMarkup } from '../../components/ImageMarkup'
import { buildAttachments, buildMarkupMessage, resolveSignal, type Mark } from '../../components/imageMarkupModel'
import { registerMessages, useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import type { ElementPick } from '@tangu/ui/views/chat2/elementPick'

registerMessages({
  'creation.add': { zh: '加入输入框', en: 'Add to draft' },
  'creation.update': { zh: '更新批注', en: 'Update marks' },
  'creation.hint': { zh: '和对话里的文字一起发送', en: 'Send with your message' },
})

export async function canvasPick(src: string, name: string, w: number, h: number, marks: Mark[]): Promise<ElementPick> {
  const [image, copy] = await buildAttachments([{ src, name, marks }], resolveSignal())
  return {
    id: crypto.randomUUID(), image, canvas: { marks, copy, w, h, message: offset => buildMarkupMessage([{ name, marks }], '', offset) },
    title: name, host: name, text: marks.map(m => m.text).filter(Boolean).join(' · '),
    selector: name, url: '', tag: name,
  }
}

// Re-edit the exact attached version, even when the canvas or source file has changed.
export default function CanvasPickEditor({ pick, replace, close }: { pick: ElementPick; replace(next: ElementPick | null): void; close(): void }) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const { w, h, marks } = pick.canvas!
  const src = 'data:' + pick.image!.mimeType + ';base64,' + pick.image!.data
  async function update(next: Mark[]) {
    if (busy) return
    setBusy(true)
    try {
      const updated = next.length ? await canvasPick(src, pick.title, w, h, next) : null
      if (!root.current) return
      replace(updated)
      close()
    } catch { useApp.getState().toast(t('viewer.canvasFailed'), true) }
    finally { setBusy(false) }
  }
  return createPortal(<div ref={root} className="forsion-image-viewer">
    <div className="iv-back" />
    <ImageMarkup mode="collect" src={src} name={pick.title} w={w} h={h} compact={innerWidth < 800} initial={marks}
      onCancel={close} onCollect={update} collectLabel={t('creation.update')} collectHint={t('creation.hint')} />
  </div>, document.body)
}
