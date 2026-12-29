/** Chat DOM adapter for the shared LCL FloatingToc. */
import type { RefObject } from 'react'
import { FloatingToc as LclFloatingToc } from '@lcl/engine'
import { CHAT_TOC_SELECTOR, readChatItem } from '../../components/ChatToc'
import { registerMessages, useI18n } from '../../i18n'

registerMessages({
  'ftoc.label': { zh: '目录', en: 'Table of contents' },
})

const composerInset = (scroll: HTMLElement): number =>
  parseFloat(getComputedStyle(scroll).getPropertyValue('--t2-composer-h')) || 96

/** Chat keeps only its source-DOM mapping here; scanning, navigation, focus, and visuals live in LCL. */
export function FloatingToc({ scrollContainerRef, scanTrigger }: {
  scrollContainerRef: RefObject<HTMLElement | null>
  scanTrigger?: number
}) {
  const { t } = useI18n()
  return (
    <LclFloatingToc
      scrollContainer={scrollContainerRef}
      selector={CHAT_TOC_SELECTOR}
      itemFromElement={readChatItem}
      label={t('ftoc.label')}
      scanTrigger={scanTrigger}
      bottomInset={composerInset}
    />
  )
}
