/** What a card or a tab shows when the table it is tied to is not at its path: in the trash (only with proof), moved, or not
 *  readable right now. Never "deleted" on a guess. */
import { useEffect, useState } from 'react'
import { registerMessages, useI18n } from '../../../i18n'
import { panelToast } from '../../../components/PanelNotice'
import { openDbAt } from '../../../amadeusNav'
import { amadeus } from '../../api'
import { useDbStore } from '../../store/dbStore'
import { usePageStore } from '../../store/pageStore'

registerMessages({
  'dblost.gone': { zh: '「{name}」不在了，可以从回收站恢复', en: '{name} was deleted. You can restore it from the trash' },
  'dblost.moved': { zh: '「{name}」挪了位置，请从这张卡的菜单里重新选一次', en: '{name} was moved. Choose it again from this card’s menu' },
  'dblost.movedTab': { zh: '「{name}」挪了位置', en: '{name} was moved' },
  'dblost.unread': { zh: '「{name}」现在读不到，可能还没同步过来', en: "{name} can't be read right now. It may not have synced yet" },
  'dblost.restore': { zh: '从回收站恢复', en: 'Restore from trash' },
  'dblost.restoreFailed': { zh: '没能恢复，请到回收站里看看', en: "Couldn't restore it. Look in the trash" },
  'dblost.open': { zh: '打开它', en: 'Open it' },
  'dblost.retry': { zh: '再读一次', en: 'Try again' },
  'dblost.view': { zh: '这张卡用的视图不在了，请从卡的菜单里重新选一个', en: "This card's view is gone. Choose another from the card's menu" },
  'dblost.column': { zh: '这张卡用的那一列不在了，请从卡的菜单里重新选', en: "The column this card uses is gone. Choose another from the card's menu" },
  'dblost.changed': { zh: '「{name}」在别处改过，这台设备认不准是不是同一张，请从卡的菜单里重新选一次', en: '{name} was changed elsewhere and this device cannot tell whether it is the same table. Choose it again from the card’s menu' },
})

type Found = { status: 'gone'; trash: string } | { status: 'moved'; path: string } | { status: 'unread' }
export function LostSource({ path, table, card }: { path: string; table?: string; card?: boolean }): React.JSX.Element | null {
  const { t } = useI18n()
  const files = usePageStore((s) => s.files)
  const [found, setFound] = useState<Found | null>(null)
  const [again, setAgain] = useState(0)
  const name = (path.split('/').pop() || path).replace(/\.db$/i, '')
  useEffect(() => {
    let live = true
    void (async (): Promise<Found> => {
      if (table && amadeus.findDatabaseByTableId) {
        const hit = await amadeus.findDatabaseByTableId(table, path).catch(() => null)
        if (hit?.status === 'found' && hit.path !== path) return { status: 'moved', path: hit.path }
        if (hit?.status !== 'none') return { status: 'unread' }
      }
      if (files.includes(path)) return { status: 'unread' } // another table is at this path now
      const entry = (await amadeus.listTrash?.().catch(() => null))?.find((x) => !x.dir && (table ? x.tableId === table : x.original === path))
      return entry ? { status: 'gone', trash: entry.name } : { status: 'unread' }
    })().then((f) => { if (live) setFound(f) })
    return () => { live = false }
  }, [path, table, files, again])
  if (!found) return null
  const retry = (): void => { setAgain((n) => n + 1); void useDbStore.getState().reload(path, path) }
  const restore = (trash: string): void => void amadeus.restoreTrash!(trash).then(() => usePageStore.getState().refreshStructure()).then(retry, () => panelToast(t('dblost.restoreFailed'), true))
  return <div className="amx-db amx-db-state" role="status" data-db-lost={found.status}>
    {t(found.status === 'moved' && !card ? 'dblost.movedTab' : `dblost.${found.status}`, { name })}
    {found.status === 'gone' && amadeus.restoreTrash && <button className="amx-db-linkbtn" onClick={() => restore(found.trash)}>{t('dblost.restore')}</button>}
    {found.status === 'moved' && <button className="amx-db-linkbtn" onClick={() => openDbAt(found.path, { table })}>{t('dblost.open')}</button>}
    {found.status === 'unread' && <button className="amx-db-linkbtn" onClick={retry}>{t('dblost.retry')}</button>}
  </div>
}
