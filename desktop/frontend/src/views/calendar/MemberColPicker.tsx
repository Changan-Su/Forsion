/** Select the date and optional completion columns for a calendar member. */
import { useLayoutEffect, useRef, useState } from 'react'
import type { DbColumn } from '@amadeus-shared/db/schema'
import { isDateCol, isCheckboxCol } from '../../amadeus/store/dbAggregateStore'
import { saveCalendarMember, type CalMember } from '../../amadeus/store/calendarConfigStore'
import { registerMessages, useI18n } from '../../i18n'

registerMessages({
  'calendar.memberDate': { zh: '日期属性 *', en: 'Date property *' },
  'calendar.memberNoDate': { zh: '该库没有日期列', en: 'This database has no date column' },
  'calendar.memberDone': { zh: '完成勾选', en: 'Completion checkbox' },
  'calendar.memberNoDone': { zh: '不设（纯日历）', en: 'None (calendar only)' },
  'calendar.memberCancel': { zh: '取消', en: 'Cancel' },
  'calendar.memberConfirm': { zh: '确定', en: 'Confirm' },
  'calendar.memberSaving': { zh: '正在保存…', en: 'Saving…' },
  'calendar.memberSaveFailed': { zh: '无法保存日历设置。请确认账号和智库已就绪后重试。', en: 'Could not save calendar settings. Wait for your account and library to be ready, then try again.' },
})

export function MemberColPicker({ vault, dbPath, dbName, columns, initial, onSaved, onCancel }: {
  vault: string
  dbPath: string
  dbName: string
  columns: DbColumn[]
  initial?: CalMember
  onSaved: () => void
  onCancel: () => void
}) {
  const { t } = useI18n()
  const dateCols = columns.filter(isDateCol)
  const checkCols = columns.filter(isCheckboxCol)
  const [selectedDate, setDateCol] = useState<string>()
  const [selectedCheck, setCheckCol] = useState<string>()
  const dateCol = selectedDate ?? initial?.dateCol ?? dateCols[0]?.id ?? ''
  const checkCol = selectedCheck ?? initial?.checkboxCol ?? ''
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const active = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => active.current?.abort(), [vault, dbPath])

  const confirm = async (): Promise<void> => {
    if (!dateCol || active.current) return
    const submission = new AbortController()
    active.current = submission
    setSaving(true)
    setFailed(false)
    let saved = false
    try { saved = await saveCalendarMember(vault, dbPath, dateCol, checkCol || undefined, submission.signal) }
    catch { /* The user can retry with the same selections. */ }
    active.current = null
    if (submission.signal.aborted) return
    setSaving(false)
    if (saved) onSaved()
    else setFailed(true)
  }

  return (
    <div className="amx-calpick" aria-busy={saving}>
      <div className="amx-calpick-title">{dbName}</div>
      <label className="amx-calpick-row">
        <span>{t('calendar.memberDate')}</span>
        <select value={dateCol} disabled={saving} onChange={(e) => setDateCol(e.target.value)}>
          {dateCols.length === 0 && <option value="">{t('calendar.memberNoDate')}</option>}
          {dateCols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className="amx-calpick-row">
        <span>{t('calendar.memberDone')}</span>
        <select value={checkCol} disabled={saving} onChange={(e) => setCheckCol(e.target.value)}>
          <option value="">{t('calendar.memberNoDone')}</option>
          {checkCols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      {failed && <div role="alert">{t('calendar.memberSaveFailed')}</div>}
      <div className="amx-calpick-actions">
        <button className="amx-db-opt" onClick={() => { active.current?.abort(); onCancel() }}>{t('calendar.memberCancel')}</button>
        <button className="amx-calpick-ok" disabled={!dateCol || saving} onClick={() => void confirm()}>
          {saving ? t('calendar.memberSaving') : t('calendar.memberConfirm')}
        </button>
      </div>
    </div>
  )
}
