import { forwardRef, useId } from 'react'
import type { LucideProps } from 'lucide-react'
import { useHomeAgentAvatars } from '../stores/homeCatalog'
import { initialFor } from './agentInitial'
import { useI18n } from '../i18n'

// LCL uses SVG icons in tabs, the ribbon and the component picker. Keep the
// identity on the local catalog even if chat is focused on another computer.
export function homeAgentIcon(slug: string, nameKey: string) {
  return forwardRef<SVGSVGElement, LucideProps>(function HomeAgentIcon({ size = 20, absoluteStrokeWidth: _, ...props }, ref) {
    const { t } = useI18n()
    const url = useHomeAgentAvatars()[slug]
    const mask = useId().replace(/:/g, '')
    return <svg ref={ref} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" {...props} data-agent-avatar={slug}>
      {url ? <>
        <clipPath id={mask}><circle cx="12" cy="12" r="12"/></clipPath>
        <image href={url} width="24" height="24" preserveAspectRatio="xMidYMid slice" clipPath={'url(#' + mask + ')'}/>
      </> : <g stroke="none">
        <circle cx="12" cy="12" r="12" fill="var(--overlay-light)"/>
        <text x="12" y="12.5" textAnchor="middle" dominantBaseline="central" fill="var(--text)" fontSize="15" fontWeight="550">{initialFor(t(nameKey))}</text>
      </g>}
    </svg>
  })
}

export const MuseIcon = homeAgentIcon('muse', 'space.muse')
