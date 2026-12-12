import { useId, useState } from 'react'
import type { UIBlock } from '../../../../tangu-agent/src/contracts/intelligentUi'
import { registerMessages, useI18n } from '../i18n'
import { confirmedField, formFieldKey, formIssue, type UIUserState } from './intelligentUiState'

registerMessages({
  'iui.multi.count': { zh: '可选 {min} 至 {max} 项，已选 {count} 项', en: 'Choose {min} to {max} options. Selected {count}.' },
  'iui.multi.min': { zh: '至少选 {min} 项才会带入对话', en: 'Choose at least {min} to include your selection in the chat.' },
  'iui.form.required': { zh: '必填', en: 'Required' },
  'iui.form.choose': { zh: '请选择', en: 'Choose an option' },
  'iui.form.confirm': { zh: '确认填写内容', en: 'Confirm answers' },
  'iui.form.hint': { zh: '确认后，填写的内容会随下一条消息发送。', en: 'Confirmed answers will be included with your next message.' },
  'iui.form.confirmed': { zh: '已确认。修改后请再次确认。', en: 'Answers confirmed. Confirm again after editing.' },
  'iui.form.error.store': { zh: '未能保存，填写的内容还在这里。请重试。', en: 'Could not save. Your answers are still here. Try again.' },
  'iui.form.error.required': { zh: '请填写此项', en: 'Complete this field.' },
  'iui.form.error.length': { zh: '请填写一行，最多 {limit} 个字符', en: 'Enter one line of up to {limit} characters.' },
  'iui.form.error.number': { zh: '请输入有效数字', en: 'Enter a valid number.' },
  'iui.form.error.min': { zh: '数值不能小于 {limit}', en: 'Enter at least {limit}.' },
  'iui.form.error.max': { zh: '数值不能大于 {limit}', en: 'Enter at most {limit}.' },
  'iui.form.error.step': { zh: '请从 {base} 起按 {step} 的间隔填写', en: 'Use increments of {step} from {base}.' },
  'iui.form.error.date': { zh: '请输入有效日期，格式为 YYYY-MM-DD', en: 'Enter a valid date in YYYY-MM-DD format.' },
  'iui.form.error.choice': { zh: '请选择列表中的选项', en: 'Choose an option from the list.' },
})

type FormBlock = Extract<UIBlock, { kind: 'form' }>

/** Only edits belong to this view. Untouched fields follow confirmed state (including another view's changes).
 * Keep raw strings for numbers and dates so the browser cannot turn a partial/invalid entry into an empty field. */
export function ShortForm({ block, values, ready, readOnly, onConfirm }: {
  block: FormBlock; values: UIUserState['values']; ready: boolean; readOnly: boolean; onConfirm: (changes: Record<string, string>) => boolean
}): React.JSX.Element {
  const { t } = useI18n()
  const prefix = useId()
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [attempted, setAttempted] = useState(false)
  const [status, setStatus] = useState<'hint' | 'confirmed' | 'error.store'>('hint')
  const rows = block.fields.map(field => {
    const key = formFieldKey(block.id, field)
    const raw = Object.hasOwn(draft, key) ? draft[key] : confirmedField(values, block.id, field)
    return { field, key, raw, issue: formIssue(field, raw) }
  })
  return <form className="iui-form" autoComplete="off" noValidate onSubmit={e => {
    e.preventDefault()
    if (!ready || readOnly) return
    const invalid = rows.findIndex(row => row.issue)
    if (invalid >= 0) {
      setAttempted(true)
      e.currentTarget.querySelectorAll<HTMLElement>('input, select')[invalid]?.focus()
      return
    }
    const patch = Object.fromEntries(rows.filter(r => r.key in draft).map(r => [r.key, r.raw.trim()]))
    if (!onConfirm(patch)) { setStatus('error.store'); return }
    setDraft({})
    setAttempted(false)
    setStatus('confirmed')
  }}>
    {rows.map(({ field, key, raw, issue }, index) => {
      const id = `${prefix}-${index}`
      const error = attempted && issue ? t(`iui.form.error.${issue}`, {
        limit: field.kind === 'text' ? field.maxLength : field.kind === 'number' ? (issue === 'max' ? field.max : field.min) ?? 0 : 0,
        base: field.kind === 'number' ? field.min ?? 0 : 0, step: field.kind === 'number' ? field.step ?? 1 : 1,
      }) : ''
      const props = {
        id, required: field.required, disabled: readOnly, value: raw, 'aria-invalid': !!error, 'aria-describedby': error ? id + '-error' : undefined,
        onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
          if (readOnly) return
          const value = e.currentTarget.value
          setDraft(old => ({ ...old, [key]: value }))
          setStatus('hint')
        },
      }
      return <div className="iui-form-field" key={key}>
        <label htmlFor={id}>{field.label}{field.required && <small> · {t('iui.form.required')}</small>}</label>
        {field.kind === 'choice' ? <select {...props}><option value="">{t('iui.form.choose')}</option>
          {field.options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
          : <input {...props} type="text" inputMode={field.kind === 'number' ? 'decimal' : 'text'}
            maxLength={field.kind === 'text' ? field.maxLength : undefined} placeholder={field.kind === 'date' ? 'YYYY-MM-DD' : undefined} />}
        {error && <small className="iui-field-error" id={id + '-error'} role="alert">{error}</small>}
      </div>
    })}
    <div className="iui-actions"><button type="submit" disabled={!ready || readOnly}>{t('iui.form.confirm')}</button>
      <small role="status" className={status === 'error.store' ? 'iui-field-error' : undefined}>{t(`iui.form.${status}`)}</small></div>
  </form>
}
