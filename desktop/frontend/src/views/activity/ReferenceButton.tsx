import { Link2 } from 'lucide-react'
import { useApp } from '../../stores/appStore'
import { registerMessages, useI18n } from '../../i18n'
import { activityLink, type ActivityTarget } from './references'

registerMessages({
  'activity.copyRef': {zh:'复制消息链接',en:'Copy message link'},
  'activity.copied': {zh:'已复制消息链接',en:'Message link copied'},
  'activity.copyFailed': {zh:'未能复制链接',en:'Could not copy link'},
})
export function ReferenceButton({target}: {target:ActivityTarget}) {
  const { t } = useI18n()
  return <button type="button" className="btn ghost sm" title={t('activity.copyRef')}
    aria-label={t('activity.copyRef')} data-activity-reference="" onClick={() => {
      void navigator.clipboard.writeText(activityLink(target)).then(
        () => useApp.getState().toast(t('activity.copied')),
        () => useApp.getState().toast(t('activity.copyFailed'),true))
    }}><Link2 size={14}/>{t('activity.copyRef')}</button>
}
