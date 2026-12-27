/** 设置 → 笔记:这台设备上笔记本怎么翻。只存在本机,不改笔记本自己的目录文件。 */
import { registerMessages, useI18n } from '../i18n'
import { useXuanCanScroll } from '../amadeus/blocks/excalidraw/xuanRuntime'
import { setNotebookScrollPref, useNotebookScrollPref, type NotebookScrollPref } from '../amadeus/lib/notebookScroll'
import { SettingsRow } from './SettingsPrimitives'

registerMessages({
  'settings.notes.notebookScrollLabel': { zh: '笔记本滚动方式', en: 'Notebook scrolling' },
  'settings.notes.notebookScrollHint': { zh: '只管这台设备。选「跟随笔记本」时，每一本按它自己的设置来。', en: 'Applies to this device only. "Follow the notebook" uses what each notebook is set to.' },
  'settings.notes.notebookScrollFollow': { zh: '跟随笔记本', en: 'Follow the notebook' },
  'settings.notes.notebookScrollFlip': { zh: '总是左右翻页', en: 'Always turn pages' },
  'settings.notes.notebookScrollVertical': { zh: '总是上下滚动', en: 'Always scroll vertically' },
  'settings.notes.notebookScrollUnsupported': { zh: '现在的白板组件还不支持上下滚动，笔记本会左右翻。', en: 'The whiteboard component cannot scroll vertically yet, so notebooks turn sideways.' },
})

export function NotebookScrollSetting(): React.JSX.Element {
  const { t } = useI18n()
  const pref = useNotebookScrollPref()
  const can = useXuanCanScroll()
  return (
    <SettingsRow anchor="notebook-scroll" label={t('settings.notes.notebookScrollLabel')} description={t(can === false ? 'settings.notes.notebookScrollUnsupported' : 'settings.notes.notebookScrollHint')}>
      <div className="settings-inline-row settings-row-wide-control">
        <select value={pref} onChange={(e) => setNotebookScrollPref(e.target.value as NotebookScrollPref)} aria-label={t('settings.notes.notebookScrollLabel')}>
          <option value="follow">{t('settings.notes.notebookScrollFollow')}</option>
          <option value="flip">{t('settings.notes.notebookScrollFlip')}</option>
          <option value="vertical">{t('settings.notes.notebookScrollVertical')}</option>
        </select>
      </div>
    </SettingsRow>
  )
}
