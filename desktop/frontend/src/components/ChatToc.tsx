/** Chat headings and questions appear in DOM order in both the floating rail and the outline tab. */
import { useLayoutEffect, useState, type RefObject } from 'react'
import { MessageSquare, Hash } from 'lucide-react'
import { scrollToElement } from '@lcl/engine'
import { useI18n } from '../i18n'

export const CHAT_TOC_SELECTOR = '[data-toc-msg-role="user"], [data-toc-level]'

export function readChatItem(el: HTMLElement) {
  const primary = el.dataset.tocMsgRole === 'user'
  const text = ((primary && el.dataset.tocTitle) || el.textContent || '').trim()
  if (!text || (!primary && !el.dataset.tocLevel)) return null
  return { text, primary, level: primary ? 0 : Number(el.dataset.tocLevel) || 1 }
}

type TocItem = NonNullable<ReturnType<typeof readChatItem>> & { id: string }

export function ChatToc({ containerRef, scanTrigger }: {
  containerRef: RefObject<HTMLDivElement | null>
  /** A changed message count forces a fallback scan even if no DOM mutation was observed. */
  scanTrigger?: number
}) {
  const { t } = useI18n()
  const [items, setItems] = useState<TocItem[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)

  useLayoutEffect(() => {
    const root = containerRef.current
    if (!root) { setItems(prev => prev.length ? [] : prev); return }
    // Keep DOM references local to this subscription. Hiding the tab releases the previous transcript.
    let targets: HTMLElement[] = []
    const visible = new Set<Element>()
    const highlights = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (e.isIntersecting) visible.add(e.target)
        else visible.delete(e.target)
      }
      const next = targets.find(el => visible.has(el))
      if (next) setActiveId(next.id)
    }, { root, rootMargin: '0px 0px -65% 0px', threshold: 0 })

    let frame = 0
    const scan = () => {
      frame = 0
      const nodes: HTMLElement[] = [], list: TocItem[] = []
      for (const el of root.querySelectorAll<HTMLElement>(CHAT_TOC_SELECTOR)) {
        const item = el.id && readChatItem(el)
        if (!item) continue
        nodes.push(el)
        list.push({ id: el.id, ...item })
      }
      if (targets.length !== nodes.length || targets.some((el, i) => el !== nodes[i])) {
        highlights.disconnect()
        visible.clear()
        targets = nodes
        for (const el of nodes) highlights.observe(el)
      }
      setItems(prev => prev.length === list.length && prev.every((p, i) =>
        p.id === list[i].id && p.text === list[i].text && p.level === list[i].level && p.primary === list[i].primary) ? prev : list)
    }
    scan()
    const changes = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(scan) })
    changes.observe(root, { childList: true, subtree: true, characterData: true })
    return () => {
      cancelAnimationFrame(frame)
      changes.disconnect()
      highlights.disconnect()
    }
  }, [containerRef, scanTrigger])

  function jumpTo(id: string) {
    const root = containerRef.current
    if (!root || !globalThis.CSS?.escape) return
    const target = root.querySelector(`#${CSS.escape(id)}`)
    if (!target) return
    scrollToElement(root, target, 16)
    setActiveId(id)
  }

  if (items.length === 0) {
    return <div className="panel-note">{t('toc.emptyNote')}</div>
  }

  return (
    <div className="toc-list">
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          className={`toc-item${it.primary ? ' user' : ''}${activeId === it.id ? ' active' : ''}`}
          style={{ paddingLeft: 6 + it.level * 14 }}
          title={it.text}
          onClick={() => jumpTo(it.id)}
        >
          {it.primary ? (
            <MessageSquare size={12} className="toc-ico" />
          ) : (
            <Hash size={11} className="toc-ico" />
          )}
          <span className="toc-text">{it.text}</span>
        </button>
      ))}
    </div>
  )
}
