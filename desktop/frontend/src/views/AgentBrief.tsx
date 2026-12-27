import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { getView, type ViewProps } from '@lcl/engine'
import { usePageStore } from '@amadeus/store/pageStore'
import { registerMessages, useI18n } from '../i18n'
import { agentName } from '../agentName'
import { useApp } from '../stores/appStore'
import { useHomeAgentAvatars, useHomeAgentDefs } from '../stores/homeCatalog'
import { homeTarget } from '../services/engine/targets'
import { displayAccountOf } from '../services/musePortrait'
import { onSuperChange, superFlags, superSettings } from '../services/backendService'
import { homeActivity } from './homeActivity'
import { openAgentProfile, openSuperCenter } from './agentProfileNav'
import { briefAuthors, briefSource } from './briefSource'

registerMessages({
  'brief.source': { zh: '简报来源', en: 'Brief source' },
  'brief.auto': { zh: '自动选择', en: 'Automatic' },
  'brief.choose': { zh: '选择一位 Super Agent 查看简报。', en: 'Choose a Super Agent to see their brief.' },
  'brief.none': { zh: '尚未启用 Super Agent。可前往管理，或在编辑主页时移除此组件。', en: 'No Super Agent is enabled. Manage agents or remove this card when editing Home.' },
  'brief.unavailable': { zh: '已选的 Agent 暂不可用。可切换来源或等待恢复。', en: 'The selected agent is unavailable. Switch sources or wait for it to return.' },
  'brief.empty': { zh: '这位 Agent 暂无已发布的进展。', en: 'This agent hasn’t published an update yet.' },
  'brief.manage': { zh: '管理 Super Agent', en: 'Manage Super Agents' },
  'brief.failed': { zh: '暂时无法读取简报来源。', en: 'Brief sources are unavailable.' },
  'brief.saveFailed': { zh: '无法保存简报来源。', en: 'Could not save the brief source.' },
})

const changed = 'forsion-brief-source'
function subscribe(update: () => void) {
  window.addEventListener(changed, update)
  window.addEventListener('storage', update)
  return () => {
    window.removeEventListener(changed, update)
    window.removeEventListener('storage', update)
  }
}
function readSource(key: string) {
  try { return localStorage.getItem(key) } catch { return undefined }
}

// Only published, non-directed updates belong on the general dashboard.
// A user's permission to maintain a private page does not publish that page.
export async function publishedBrief(slug: string, valid: () => boolean) {
  const target = homeTarget()
  if (!valid() || target.via !== 'local') throw Error('Unavailable')
  const settings = await superSettings(target, slug)
  if (!valid() || target.via !== 'local') throw Error('Unavailable')
  return homeActivity(slug, settings)?.entries[0]?.text ?? ''
}

export function AgentBrief({ leaf, params, children }: ViewProps & { children: ReactNode }) {
  const account = useApp(s => displayAccountOf(s.authInfo))
  const vault = usePageStore(s => s.vaultRoot)
  const scope = JSON.stringify([account, vault, params.briefCard ?? leaf.id])
  return <ScopedBrief key={scope} {...{ leaf, params, account, children }} storageKey={'forsion.brief.' + scope}/>
}

function ScopedBrief({ leaf, params, children, storageKey, account }: ViewProps & {
  children: ReactNode; storageKey: string; account?: string
}) {
  const { t } = useI18n()
  const agents = useHomeAgentDefs()
  const avatars = useHomeAgentAvatars()
  const cfg = useApp(s => s.cfg)
  const choice = useSyncExternalStore(subscribe, () => readSource(storageKey))
  const [enabled, set] = useState<string[] | null>()
  const [error, fail] = useState(false)
  const [publication, show] = useState<{ slug: string; text?: string }>()
  const muse = !!getView('muse-brief')
  useEffect(() => {
    let generation = 0
    const valid = () => account !== undefined && account === displayAccountOf(useApp.getState().authInfo) && cfg === useApp.getState().cfg
    const load = async () => {
      const id = ++generation
      const fresh = () => id === generation && valid()
      try {
        const target = homeTarget()
        if (!valid() || target.via !== 'local') throw Error()
        const { enabled } = await superFlags(target)
        if (!fresh()) return
        const slugs = briefAuthors(enabled, muse, agents)
        set(slugs)
        const slug = choice === undefined ? undefined : briefSource(slugs, choice)
        if (slug && slug !== 'muse') {
          const text = await publishedBrief(slug, fresh).catch(() => undefined)
          if (fresh()) show({ slug, text })
        }
      } catch { if (id === generation) set(null) }
    }
    set(undefined)
    show(undefined)
    void load()
    const off = onSuperChange(() => { set(undefined); show(undefined); void load() })
    const refresh = () => { if (!document.hidden) void load() }
    const timer = setInterval(refresh, 30000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('forsion-home-changed', refresh)
    return () => {
      generation++
      clearInterval(timer)
      off()
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('forsion-home-changed', refresh)
    }
  }, [agents, account, cfg, muse, choice])

  const name = (slug: string) => slug === 'muse' ? t('space.muse') : agentName(agents.find(a => a.slug === slug)) || slug
  const slug = enabled && choice !== undefined ? briefSource(enabled, choice) : undefined
  const picker = enabled && choice !== undefined && (enabled.length > 1 || choice !== null) &&
    <select className="brief-source" aria-label={t('brief.source')} value={choice ?? ''} onChange={e => {
      if (readSource(storageKey) !== choice || displayAccountOf(useApp.getState().authInfo) !== account) return fail(true)
      try {
        if (e.target.value) localStorage.setItem(storageKey, e.target.value)
        else localStorage.removeItem(storageKey)
        window.dispatchEvent(new Event(changed))
        fail(false)
      } catch { fail(true) }
    }}>
      <option value="">{t('brief.auto')}</option>
      {choice !== null && !enabled.includes(choice) && <option disabled value={choice}>{name(choice)}</option>}
      {enabled.map(id => <option key={id} value={id}>{name(id)}</option>)}
    </select>
  const full = params.briefFull === true && slug === 'muse' && getView('muse-brief')
  if (full) return <div className="brief-full">{picker}{full.factory({ leaf, params: {} })}</div>
  return <div className="hc" data-card="brief">
    {picker}
    {error && <small role="alert">{t('brief.saveFailed')}</small>}
    {slug === 'muse' ? children : slug ? <>
      <header><button onClick={() => openAgentProfile(slug, 'super')}>
        {avatars[slug] && <img width={24} height={24} src={avatars[slug]} alt=""/>}{name(slug)}
      </button></header>
      <article>{publication?.slug !== slug ? t('dashcompact.loading') : publication.text ?? t('homeCard.failed')}
        {publication?.slug === slug && publication.text === '' && t('brief.empty')}</article>
      <button className="hc-ready" onClick={() => openAgentProfile(slug, 'super')}>{t('brief.manage')}</button>
    </> : <>
      <article>{t(enabled === null || choice === undefined ? 'brief.failed' : !enabled ? 'dashcompact.loading'
        : choice !== null ? 'brief.unavailable' : enabled.length ? 'brief.choose' : 'brief.none')}</article>
      {enabled && <button className="hc-ready" onClick={openSuperCenter}>{t('brief.manage')}</button>}
    </>}
  </div>
}
