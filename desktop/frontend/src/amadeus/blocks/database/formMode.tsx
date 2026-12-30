/** 表单视图的「编辑 / 填写 / 结果」:每张视图记着上次停在哪边。没记过时,有题目清单的从编辑开始,老表单照旧直接能填;
 *  嵌在笔记里的先是填写,放在那里多半是给人填的。 */
import { useEffect, useRef, useState } from 'react'
import { useSegDir } from '@lcl/engine'
import { useSegFlow } from '@lcl/engine/segFlow'
import type { DbView } from '@amadeus-shared/db/schema'
import { registerMessages, useI18n } from '../../../i18n'

registerMessages({
  'dbform.mode': { zh: '编辑、填写还是看结果', en: 'Edit, fill in or see results' },
  'dbform.mode.edit': { zh: '编辑', en: 'Edit' },
  'dbform.mode.fill': { zh: '填写', en: 'Fill in' },
  'dbform.mode.results': { zh: '结果', en: 'Results' },
})

export type FormMode = 'edit' | 'fill' | 'results'
const MODES: readonly FormMode[] = ['edit', 'fill', 'results']
const keyOf = (scope: string, viewId: string): string => `forsion.form.mode:${scope}:${viewId}`
const saved = (key: string): FormMode | null => {
  try { const v = localStorage.getItem(key); return MODES.find((m) => m === v) ?? null } catch { return null }
}

/** 不经过界面记一次:刚建的问卷停在编辑,马上要被写进题目清单的老表单停在填写。已经记过的不动。 */
export function seedFormMode(scope: string, viewId: string, mode: FormMode): void {
  const key = keyOf(scope, viewId)
  if (!saved(key)) try { localStorage.setItem(key, mode) } catch { /* 记不住就用缺省 */ }
}
/** 嵌在某一页里的,和单独打开的分开记。 */
export const formScope = (dbPath: string, pagePath: string): string => (pagePath && pagePath !== dbPath ? `${dbPath}@${pagePath}` : dbPath)

export function useFormMode(scope: string, view: DbView, embedded = false): [FormMode, (m: FormMode) => void] {
  const key = keyOf(scope, view.id)
  // 打开那一刻定下来:老表单第一次改过以后就有题目清单了,不能因此自己换边
  const pick = (): FormMode => saved(key) ?? (view.form?.fields && !embedded ? 'edit' : 'fill')
  const [state, setState] = useState(() => ({ key, mode: pick() }))
  const now = state.key === key ? state : { key, mode: pick() }
  useEffect(() => { if (now !== state) setState(now) })
  return [now.mode, (mode) => { try { localStorage.setItem(key, mode) } catch { /* 记不住就下次从缺省开始 */ } setState({ key, mode }) }]
}

/** results = 这张表有没有结果可看(内存里的表没有)。记着「结果」却没有时显示成填写,和正文一致。 */
export function FormModeSwitch({ mode: want, onChange, results }: { mode: FormMode; onChange: (m: FormMode) => void; results: boolean }) {
  const { t } = useI18n()
  const modes = results ? MODES : MODES.slice(0, 2), mode = modes.includes(want) ? want : 'fill', at = modes.indexOf(mode)
  const thumb = useRef<HTMLDivElement>(null)
  const dir = useSegDir(at)
  useSegFlow(at, thumb)
  return (
    <div className="t2s-vaultseg amx-db-formseg" role="tablist" aria-label={t('dbform.mode')}>
      <div className="t2s-vaultseg-thumb" ref={thumb} data-dir={dir} style={{ '--seg-n': modes.length, '--seg-i': at } as React.CSSProperties} />
      {modes.map((m) => (
        <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? 'on' : ''} data-form-mode={m} onClick={() => onChange(m)}>{t(`dbform.mode.${m}`)}</button>
      ))}
    </div>
  )
}
