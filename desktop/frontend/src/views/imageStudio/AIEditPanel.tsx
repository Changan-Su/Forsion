import { useState } from 'react'
import { Sparkles } from 'lucide-react'
import { useI18n } from '../../i18n'
import { SelectField } from '../../components/SelectField'
import { useApp } from '../../stores/appStore'
import { useImageStudio } from '../../stores/imageStudioStore'
import type { ImageBoard, StudioImage } from './model'
import { runImageEdit } from './editRun'
import { EDIT_QUALITIES, EDIT_RATIOS, type EditMode } from './aiEditing'
import { outputRatioPlan, type ImageSourceMode } from './generation'

export function AIEditPanel({ board, images }: { board: ImageBoard; images: StudioImage[] }) {
  const { t } = useI18n()
  const [mode, setMode] = useState<EditMode>('edit'), [instruction, setInstruction] = useState('')
  const [ratio, setRatio] = useState('original'), [source, setSource] = useState<ImageSourceMode>('current')
  const [count, setCount] = useState(1), [margin, setMargin] = useState(.5), [quality, setQuality] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const running = useApp(s => !!(board.sessionId && s.runningBySession[board.sessionId]))
  const ratioPlan = outputRatioPlan(images[0], ratio)
  const submit = async () => {
    setBusy(true); setError('')
    try {
      await runImageEdit(board.id, images, { mode, instruction, ratio, count, margin, source, quality }, () => useImageStudio.getState().activeId === board.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
    finally { setBusy(false) }
  }
  return <details className="ims-ai" open><summary><Sparkles size={15} />{t('imageStudio.ai.title')}<span>{images.length} {t('imageStudio.ai.references')}</span></summary>
    <div className="ims-ai-body"><div className="ims-ai-modes" role="group" aria-label={t('imageStudio.ai.mode')}>
      {(['edit', 'background', 'expand'] as const).map(value => <button key={value} aria-pressed={mode === value} disabled={running || busy || (value !== 'edit' && images.length !== 1)} onClick={() => setMode(value)}>{t(`imageStudio.ai.${value}`)}</button>)}
    </div>
    <p className="ims-caption">{t(`imageStudio.ai.hint.${mode}`)}</p>
    <textarea aria-label={t('imageStudio.ai.instruction')} placeholder={t('imageStudio.ai.placeholder')} value={instruction} onChange={e => setInstruction(e.target.value)} maxLength={8000} rows={3} disabled={busy || running} />
    <label className="ims-ai-source">{t('imageStudio.ai.source')}<SelectField size="sm" field="ims-ai-source" ariaLabel={t('imageStudio.ai.source')} value={mode === 'expand' ? 'current' : source} onChange={v => setSource(v as ImageSourceMode)} disabled={busy || running || mode === 'expand'}
      options={[{ value: 'current', label: t('imageStudio.ai.source.current') }, { value: 'original', label: t('imageStudio.ai.source.original') }]} /></label>
    <div className="ims-fields"><label>{t('imageStudio.ai.ratio')}<SelectField size="sm" field="ims-ai-ratio" ariaLabel={t('imageStudio.ai.ratio')} value={ratio} onChange={setRatio} disabled={busy || running}
      options={[{ value: 'original', label: t('imageStudio.ai.ratio.original', { ratio: ratioPlan.originalLabel }) }, ...EDIT_RATIOS.map(r => ({ value: r, label: r }))]} /></label>
      <label>{t('imageStudio.ai.count')}<SelectField size="sm" field="ims-ai-count" ariaLabel={t('imageStudio.ai.count')} value={String(count)} onChange={v => setCount(Number(v))} disabled={busy || running}
        options={[1, 2, 3, 4].map(n => ({ value: String(n), label: String(n) }))} /></label>
      <label>{t('imageStudio.ai.quality')}<SelectField size="sm" field="ims-ai-quality" ariaLabel={t('imageStudio.ai.quality')} value={quality} onChange={setQuality} disabled={busy || running}
        options={[{ value: '', label: t('imageStudio.ai.quality.default') }, ...EDIT_QUALITIES.map(q => ({ value: q, label: t(`imageStudio.ai.quality.${q}`) }))]} /></label></div>
    {ratioPlan.requested !== ratioPlan.engine && <p className="ims-caption ims-ai-ratio-note">{t('imageStudio.ai.ratioFit', { ratio: ratioPlan.requested, engineRatio: ratioPlan.engine })}</p>}
    {(quality === 'xhigh' || quality === 'max') && <p className="ims-caption">{t('imageStudio.ai.qualityNote')}</p>}
    {mode === 'expand' && <label>{t('imageStudio.ai.margin')}<input aria-label={t('imageStudio.ai.margin')} type="range" min=".1" max="1" step=".1" value={margin} onChange={e => setMargin(Number(e.target.value))} /><output>{Math.round(margin * 100)}%</output></label>}
    <button className="ims-primary" disabled={busy || running || !images.length || images.length > 8 || (mode === 'edit' && !instruction.trim())} onClick={() => void submit()}><Sparkles size={15} />{t(running || busy ? 'imageStudio.ai.running' : 'imageStudio.ai.submit')}</button>
    <p className="ims-caption">{t('imageStudio.ai.preserve')}</p>{error && <p role="alert">{error}</p>}
    </div>
  </details>
}
