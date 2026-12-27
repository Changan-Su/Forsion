import React from 'react'
import { Info, MessageCircle, Star } from 'lucide-react'
import { putAgentsMeta } from '../../services/backendService'
import { homeTarget } from '../../services/engine/targets'
import { useApp } from '../../stores/appStore'
import { tanguDelegatedAdmin } from '../../tangu/delegatedRole'
import { registerMessages, type useI18n } from '../../i18n'
import { showDetails } from '../../stores/detailsSubject'

registerMessages({
  'agentSelect.direct': { zh: '私聊', en: 'Direct chat' },
  'agentSelect.makeDefault': { zh: '设为默认', en: 'Set as default' },
})

export async function setDefaultAgent(slug: string): Promise<void> {
  const state = useApp.getState()
  if (tanguDelegatedAdmin() || state.defaultAgentSlug === slug || !state.agentDefs.some(a => a.slug === slug && !a.disabled)) return
  const meta = await putAgentsMeta(homeTarget(), { defaultSlug: slug })
  useApp.setState({ defaultAgentSlug: meta.defaultSlug })
  window.dispatchEvent(new Event('forsion:agents-changed'))
  window.tangu?.requestMainAction?.('agents-changed')
}

export function agentActions(t: ReturnType<typeof useI18n>['t'], slug: string | undefined, direct?: () => void) {
  const state = useApp.getState()
  const agent = slug && state.agentDefs.find(a => a.slug === slug)
  const items = []
  if (direct && !tanguDelegatedAdmin() && (!agent || (!agent.disabled && !agent.standInOf))) {
    items.push({ id: 'direct', label: t('agentSelect.direct'), icon: <MessageCircle size={13} />, run: direct })
  }
  if (agent && slug) {
    items.push({ id: 'agent-details', act: 'agent-details', label: t('orbits.row.details'), icon: <Info size={13} />, run: () => showDetails({ kind: 'agent', slug }) })
    if (!tanguDelegatedAdmin()) items.push({
      id: 'default', label: t('agentSelect.makeDefault'), icon: <Star size={13} />, disabled: !!agent.disabled || state.defaultAgentSlug === slug,
      run: () => { void setDefaultAgent(slug).catch(error => useApp.getState().toast(String(error?.message || error), true)) },
    })
  }
  return items
}
