import { useState } from 'react'
import { CheckSquare, Database, FilePlus, Link2, MoreHorizontal } from 'lucide-react'
import { closePreview } from '@lcl/engine'
import { registerMessages, useI18n } from '../../i18n'
import { CapabilityMenu } from '../../components/CapabilityMenu'
import { usePageStore, birthNoteFile } from '@amadeus/store/pageStore'
import { pinnedWritesSupported, writePinnedDb } from '@amadeus/store/dbStore'
import { newRowCells } from '@amadeus/blocks/database/propertyTypes'
import { openNote } from '../../amadeusNav'
import { useApp } from '../../stores/appStore'
import { accountStorageId } from '../../services/engine/targets'
import { addTodos, todoRowId } from '../../components/intelligentUiCommands'
import { letterLink } from './letterReference'

registerMessages({
  'activity.saveMenu': { zh:'引用与保存', en:'Reference and save' },
  'activity.link': { zh:'复制原信链接', en:'Copy letter link' },
  'activity.linked': { zh:'已复制原信链接', en:'Letter link copied' },
  'activity.saveNote': { zh:'另存为笔记', en:'Save as note' },
  'activity.addTask': { zh:'添加到待办', en:'Add to tasks' },
  'activity.savedTask': { zh:'已添加到待办', en:'Added to tasks' },
  'activity.table': { zh:'加入多维表', en:'Add to database' },
  'activity.savedRow': { zh:'原信链接已保存在记录正文中', en:'Letter link saved in the record body' },
  'activity.backlink': { zh:'查看原信', en:'View original letter' },
  'activity.saveError': { zh:'未能确认保存，请检查目标后重试', en:'Could not confirm the save. Check the destination before retrying.' },
  'activity.noDb': { zh:'当前智库没有多维表', en:'No databases in this vault' },
  'activity.noVault': { zh:'请先打开智库', en:'Open a vault first' },
  'activity.dbUnsupported': { zh:'请选择本地多维表，首列需为文本', en:'Choose a local database with a text first column' },
})

export function LetterActions({ id, title, body }: { id:string; title:string; body:string }) {
  const { t } = useI18n()
  const files = usePageStore(s => s.files)
  const root = usePageStore(s => s.vaultRoot)
  const [busy,setBusy] = useState(false)
  const link = letterLink(id)
  const source = '[' + t('activity.backlink') + '](' + link + ')'
  const toast = useApp.getState().toast
  const owner = accountStorageId()
  const valid = () => root === usePageStore.getState().vaultRoot && owner === accountStorageId()
  const run = async (work:()=>Promise<void>) => {
    if (busy || !valid()) return
    setBusy(true)
    try { await work() }
    catch { if (valid()) toast(t('activity.saveError'),true) }
    finally { setBusy(false) }
  }
  const saveNote = async () => {
    if (!root) return toast(t('activity.noVault'),true)
    const stem = title.replace(/[^\p{L}\p{N} _-]+/gu,' ').trim().slice(0,65) || 'Letter'
    for (let n = 0; n < 100 && valid(); n++) {
      const path = stem + (n ? ' ' + n : '') + '.md'
      const result = await birthNoteFile(path, { initial: source + '\n\n' + body })
      if (result === 'exists') continue
      if (result !== 'created' || !valid()) throw Error()
      await usePageStore.getState().refreshStructure()
      if (valid()) { closePreview(); await openNote(path, { focus:'body' }) }
      return
    }
    throw Error()
  }
  const addTask = async () => {
    const result = await addTodos({ identity: 'inbox/' + id, items:[{ id:'letter', label:title, sourceLink:source }] })
    if (result.status !== 'success') throw Error()
    if (valid()) toast(t('activity.savedTask'))
  }
  const addRow = async (path:string) => {
    const rowId = await todoRowId('letter-reference', id)
    const table = crypto.randomUUID()
    let pinned: string | undefined
    const result = await writePinnedDb(path, d => {
      if (pinned && (d.tableId || table) !== pinned) return null
      pinned = d.tableId || table
      const field = d.columns[0]
      if (d.source || d.tableId === 'human' || field?.type !== 'text') return null
      const row = d.rows.find(r => r.id === rowId)
      if (row && !row.body?.includes(link)) return null
      return { table:pinned, claim:!d.tableId, next:row ? d : { ...d,
        rows:[...d.rows, { id:rowId, cells:{ ...newRowCells(d), [field.id]:title }, body:source }] } }
    }, Date.now()+8000, valid)
    if (result.status === 'mismatch') return toast(t('activity.dbUnsupported'),true)
    if (result.status !== 'ok') throw Error()
    if (valid()) toast(t('activity.savedRow'))
  }
  const dbs = files.filter(path => /\.db$/i.test(path) && !path.split('/').some(p => p.startsWith('.')))
  return <CapabilityMenu selection searchLabel={dbs.length > 5 ? t('activity.find') : undefined} label={t('activity.saveMenu')} disabled={busy} className="ibx-iconbtn" items={[
    { id:'link', label:t('activity.link'), icon:<Link2 size={15}/>, onSelect:()=>void run(async () => {
      await navigator.clipboard.writeText(link); toast(t('activity.linked'))
    }) },
    { id:'note', label:t('activity.saveNote'), icon:<FilePlus size={15}/>, onSelect:()=>void run(saveNote) },
    { id:'task', label:t('activity.addTask'), icon:<CheckSquare size={15}/>, onSelect:()=>void run(addTask) },
    ...dbs.map(path => ({ id:'db/'+path, label:t('activity.table') + ' · ' + path, icon:<Database size={15}/>,
      disabled:!pinnedWritesSupported(), onSelect:()=>void run(()=>addRow(path)) })),
    ...(!dbs.length ? [{ id:'none', label:t('activity.noDb'), disabled:true, onSelect:()=>{} }] : []),
  ]}><MoreHorizontal size={15}/></CapabilityMenu>
}
