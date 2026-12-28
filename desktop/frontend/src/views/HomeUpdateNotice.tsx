import { useState } from 'react'
import { X } from 'lucide-react'
import { getView, label } from '@lcl/engine'
import { registerMessages, useI18n } from '../i18n'
import { preference } from './homeDestination'

registerMessages({
  'homeUpdate.done': { zh: '「{home}」已更新', en: '{home} was updated' },
  'homeUpdate.added': { zh: '「{home}」已更新，新增{cards}', en: '{home} was updated with {cards}' },
  'homeUpdate.undo': { zh: '撤销', en: 'Undo' },
  'homeUpdate.dismiss': { zh: '知道了', en: 'Dismiss' },
  'homeUpdate.undoFailed': { zh: '没能撤销，主页保持现在的样子', en: 'Could not undo. Your home is unchanged' },
})

const seenKey = (name: string) => 'forsion.home.updateSeen.' + name
/** The update was dismissed. It can come back only as a new update, whose version differs. */
export const updateSeen = (name: string, after: string) => preference(seenKey(name)) === after

export function HomeUpdateNotice({ name, after, types, fresh, busy, onUndo, onClose }: {
  name: string; after: string; types: string[]; fresh: boolean; busy: boolean; onUndo: () => void; onClose: () => void
}) {
  const { t, locale } = useI18n()
  // Entering is for an update that just happened, not for one still undoable from an earlier visit.
  const [enter] = useState(fresh)
  const home = name.replace(/\.dashboard\.md$/i, '')
  const cards = types.flatMap(type => { const view = getView(type); return view ? [label(view.displayName)] : [] })
  const dismiss = () => {
    try { localStorage.setItem(seenKey(name), after) } catch { /* It shows again next time. */ }
    onClose()
  }
  return <div role="status" className="home-update" data-motion={enter ? 'enter' : undefined}>
    <span>{cards.length
      ? t('homeUpdate.added', { home, cards: new Intl.ListFormat(locale, { type: 'conjunction' }).format(cards) })
      : t('homeUpdate.done', { home })}</span>
    <button type="button" className="btn ghost sm" disabled={busy} onClick={onUndo}>{t('homeUpdate.undo')}</button>
    <button type="button" className="icon-btn" aria-label={t('homeUpdate.dismiss')} title={t('homeUpdate.dismiss')} onClick={dismiss}><X size={14}/></button>
  </div>
}
