import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { creationTools, localChatImage, type CreationEntry, type Creation } from '../../components/InlineFiles'
import { translate } from '../../i18n'
import { useApp } from '../../stores/appStore'

// Keep temporary edits with this chat view, never in the active Studio store.
// Close releases the guest. Switching chats invalidates outstanding image decodes.
export function useCreationDesk(sid: string | null) {
  const [work, show] = useState<Creation | null>(null)
  const [expanded, expand] = useState(false)
  const recent = useRef(new Map<string, Creation>())
  const request = useRef(0)
  const owner = useRef(sid)
  useLayoutEffect(() => {
    owner.current = sid
    show(null)
    expand(false)
    return () => { owner.current = null; request.current++ }
  }, [sid])
  function open(item: Creation | null) {
    request.current++
    if (item) {
      const list = recent.current
      list.delete(item.key)
      list.set(item.key, item)
      // Evict clean previews first. Never silently drop unsaved edits or marks.
      for (const [key, old] of list) {
        if (list.size <= 6) break
        if (key !== item.key && (old.kind === 'web' || (!old.past.length && !old.future.length && !old.annotation))) list.delete(key)
      }
    }
    show(item)
    if (!item) expand(false)
  }
  const entry = useMemo<CreationEntry | null>(() => sid ? ({
    sid,
    web(input) {
      if (sid !== owner.current || !creationTools.codingInTangu()) return
      const key = JSON.stringify([sid, 'web', input.path || input.url])
      const previous = recent.current.get(key)
      open({ ...input, key, sid, device: previous?.kind === 'web' ? previous.device : 'desktop' })
    },
    async images(inputs, index) {
      if (owner.current !== sid || !creationTools.imageInTangu() || !inputs[index] || !inputs.every(i => localChatImage(i.src))) return false
      const ticket = ++request.current
      try {
        // Resolve blob URLs now, before virtual scrolling can revoke them.
        const bytes = await Promise.all(inputs.map(async i => (await fetch(i.src)).blob()))
        const { prepareCanvas } = await creationTools.canvas()
        const { key, create } = await prepareCanvas(sid, inputs, bytes)
        const item = recent.current.get(key) ?? await create()
        if (ticket !== request.current || item.kind !== 'images' || !creationTools.imageInTangu()) return false
        open({ ...item, selected: [item.images[index].id] })
        return true
      } catch {
        if (ticket === request.current) useApp.getState().toast(translate('viewer.canvasFailed'), true)
        return false
      }
    },
  }) : null, [sid])
  const available = (item: Creation) => item.sid === sid &&
    (item.kind === 'web' ? creationTools.codingInTangu() : creationTools.imageInTangu())
  const current = work && available(work) ? work : null
  const items = current ? [...recent.current.values()].filter(available).reverse() : []
  return { current, items, entry, expanded, expand, open }
}
