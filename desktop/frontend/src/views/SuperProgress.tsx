import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { homeTarget } from '../services/engine/targets'
import { superSettings } from '../services/backendService'
import { useApp } from '../stores/appStore'
import { registerMessages, useI18n } from '../i18n'
import { formatDayTime } from '../format/time'
import { showAgentCard } from './agentProfileNav'
import { homeActivity } from './homeActivity'

registerMessages({
  'homeActivity.title': { zh: '工作进展', en: 'Work in progress' },
  'homeActivity.profile': { zh: '管理 Super Agent', en: 'Manage Super Agent' },
  'homeActivity.empty': { zh: '暂无已发布或已派发的工作。', en: 'No published or dispatched work yet.' },
})

export default function SuperProgress({ slug }: { slug: string }) {
  const { t } = useI18n()
  const account = useApp((s) => s.authInfo?.accountId)
  const [data, set] = useState<ReturnType<typeof homeActivity>>(null)
  useEffect(() => {
    const target = homeTarget()
    let disposed = false
    let pending = false
    const load = async () => {
      if (disposed || pending || document.hidden) return
      pending = true
      try {
        if (target.via !== 'local') throw Error('Unavailable')
        const value = await superSettings(target, slug)
        if (!disposed)
          set(
            target.via === 'local' && account === useApp.getState().authInfo?.accountId
              ? homeActivity(slug, value)
              : null,
          )
      } catch {
        if (!disposed) set(null)
      } finally {
        pending = false
      }
    }
    void load()
    const timer = setInterval(load, 30000)
    document.addEventListener('visibilitychange', load)
    return () => {
      disposed = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', load)
    }
  }, [slug, account])
  if (!data) return null
  return (
    <details className="home-progress">
      <summary>
        <ChevronRight size={16} />
        <strong>{t('homeActivity.title')}</strong>
        <span>{data.question || data.entries[0]?.text || t('homeActivity.empty')}</span>
        {data.progress && <small>{data.progress.join(' / ')}</small>}
      </summary>
      {data.question && <p>{data.question}</p>}
      {data.entries.map((e) => (
        <p key={e.id}>
          <small>{formatDayTime(e.at)}</small> {e.text}
        </p>
      ))}
      {/* 随用随走:先贴着按钮弹资料卡(卡上「资料」开浮动面板),⌘ 点照旧整页 */}
      <button className="btn" data-agent-card={slug} onClick={(e) => showAgentCard(slug, e, e.currentTarget.closest<HTMLElement>('.home-grid') || undefined)}>
        {t('homeActivity.profile')}
      </button>
    </details>
  )
}
