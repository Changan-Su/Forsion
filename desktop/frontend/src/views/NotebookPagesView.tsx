/** 右栏「页面」标签:主区前台那一本笔记本的页面总览。前台不是笔记本时说明去哪开。 */
import { activeMainPanel, useWorkspace } from '@lcl/engine'
import { registerMessages, useI18n } from '../i18n'
import { PageOverview } from '@amadeus/notebook/PageOverview'
import { slashRel } from '@amadeus/lib/vaultFiles'
import { usePageStore } from '@amadeus/store/pageStore'

registerMessages({
  'notebook.pagesTab': { zh: '页面', en: 'Pages' },
  'notebook.pagesTab.none': { zh: '打开一本笔记本后，它的页面显示在这里。', en: 'Open a notebook to see its pages here.' },
})

export function NotebookPagesView() {
  const { t } = useI18n()
  useWorkspace((s) => s.mainTabs) // 主区前台换了 → 重算
  const vault = usePageStore((s) => s.vaultRoot)
  const api = useWorkspace.getState().api
  const params = ((api && activeMainPanel(api))?.params ?? {}) as { __type?: string; notebookPath?: unknown }
  const path = params.__type === 'amadeus-notebook' && typeof params.notebookPath === 'string' ? slashRel(params.notebookPath, vault) : ''
  if (!path) return <div className="amx-boardlib amx-boardlib--empty"><p className="amx-boardlib-empty">{t('notebook.pagesTab.none')}</p></div>
  return <PageOverview key={path} path={path} layout="side" />
}
