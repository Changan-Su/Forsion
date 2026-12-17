import { useEffect, useState } from 'react'
import { HomeDialog } from './HomeDialog'
import { registerMessages, useI18n } from '../i18n'
import { usePageStore } from '@amadeus/store/pageStore'
import {
  rememberWidgetProject,
  invalidateWidgets,
  listWidgets,
  type WidgetListItem,
} from '../services/widgetClient'
import { widgetRefSource } from '@amadeus-shared/widgetBoard'

registerMessages({
  'homeWidgetPicker.LinkNativeWidget': { zh: '关联原生小组件', en: 'Link native widget' },
  'homeWidgetPicker.WidgetCatalogUnavailable': { zh: '无法读取组件目录', en: 'Widget catalog unavailable' },
  'homeWidgetPicker.NoNativeWidgetsAvailable': {
    zh: '暂无可关联的原生小组件',
    en: 'No native widgets available',
  },
})

export function HomeWidgetPicker({ choose, close }: { choose: (text: string) => void; close: () => void }) {
  const { t } = useI18n()
  const project = usePageStore((s) => s.vaultRoot)

  const [rows, show] = useState<WidgetListItem[]>()
  const [error, fail] = useState(false)
  useEffect(() => {
    let active = true

    void listWidgets(project)
      .then((list) => {
        if (!active) return
        const filtered = list.filter((r) => r.entry === 'widget.json' && /^w_[a-z0-9_-]+$/.test(r.id))
        show(filtered.filter((r) => list.filter((other) => other.id === r.id).length === 1))
      })
      .catch(() => {
        if (active) fail(true)
      })
    return () => {
      active = false
    }
  }, [project])
  return (
    <HomeDialog kind="home-link" close={close} title={t('homeWidgetPicker.LinkNativeWidget')}>
      <div>
        {rows?.map((w) => (
          <section key={w.id}>
            <button
              onClick={() => {
                const owner = w.agentSlug || w.scope
                if (!/^[a-zA-Z0-9_-]+$/.test(owner) || !Number.isSafeInteger(w.rev)) return
                if (w.scope === 'project') {
                  rememberWidgetProject(w.id, project)
                  invalidateWidgets()
                }
                choose(
                  widgetRefSource({ id: w.id }).replace(
                    '\n```',
                    '\nhomeOwner: ' + w.scope + '/' + owner + '\nhomeRev: ' + w.rev + '\n```',
                  ),
                )
                close()
              }}
            >
              {w.title}{' '}
              <small>
                {' '}
                · {w.agentSlug || w.scope} · v{w.rev}
              </small>
            </button>
          </section>
        ))}
        {error ? (
          <p role="alert">{t('homeWidgetPicker.WidgetCatalogUnavailable')}</p>
        ) : (
          !rows?.length && <p>{rows ? t('homeWidgetPicker.NoNativeWidgetsAvailable') : '…'}</p>
        )}
      </div>
    </HomeDialog>
  )
}
