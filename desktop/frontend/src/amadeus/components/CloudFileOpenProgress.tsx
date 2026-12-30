import { UploadBar } from '@lcl/components'
import { registerMessages, useI18n } from '../../i18n'
import './cloudFileOpenProgress.css'

registerMessages({
  'cloudFile.open.saving': { zh: '正在等待笔记保存…', en: 'Waiting for the note to save…' },
  'cloudFile.open.downloading': { zh: '正在下载文件…', en: 'Downloading file…' },
  'cloudFile.open.preparing': { zh: '正在准备预览…', en: 'Preparing preview…' },
})

export type FileOpenProgress = number | 'saving' | 'preparing' | null

/** Stops at 99 while bytes are still coming: the size from the file list can be older than the file. */
export const downloadPercent = (received: number, total: number | null): number | null =>
  total === null ? null : Math.min(99, Math.floor(received * 100 / total))

export function CloudFileOpenProgress({ progress }: { progress: FileOpenProgress }) {
  const { t, locale } = useI18n()
  const label = t(progress === 'saving' ? 'cloudFile.open.saving'
    : progress === 'preparing' ? 'cloudFile.open.preparing' : 'cloudFile.open.downloading')
  const fraction = typeof progress === 'number' ? progress / 100 : null
  return (
    <div className="amx-file-open-progress">
      <div>
        <span role="status">{label}</span>
        {fraction !== null && <span aria-hidden> {new Intl.NumberFormat(locale, { style: 'percent' }).format(fraction)}</span>}
      </div>
      <UploadBar label={label} value={fraction} />
    </div>
  )
}
