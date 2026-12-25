/**
 * 单独发布的多维表视图(/share/<token>,meta.mode = 'view')的访客页:整页就是这张表,用应用里同一个
 * DatabaseEmbed 只读渲染。服务端 /view 已经只发这个视图看得到的列和行,这里不再裁。
 *
 * ⚠️ 与 shareViewer 同一条纪律:静态 import 图会拉到 amadeus/api.ts 与 dbStore,只能在装好 shareBridge 之后动态 import。
 */
import React, { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import '@/styles/base.css'
import '@/amadeus-host.css'
import '@/i18n.generated'
import { LocaleProvider, registerMessages, useI18n } from '@/i18n'
import { applyTheme } from '@/theme/loader'
import { resolveInitialBg, resolveInitialEffectiveMode, resolveInitialLang, resolveInitialSkin } from '@/theme/registry'
import { useTheme } from '@/stores/themeStore'
import { usePageStore } from '@amadeus/store/pageStore'
import { DatabaseEmbed } from '@amadeus/blocks/database/DatabaseEmbed'
import { PUBLIC_DB_PATH } from '@amadeus-shared/db/publishView'
import '@amadeus/blocks' // 属性类型注册
import '@tangu/ui/tangu/store/standalone'

registerMessages({
  'sharedb.footer': { zh: '由 Forsion 云端笔记分享 · 只读', en: 'Shared from Forsion cloud notes · read-only' },
})

const CSS = `
.shd { min-height: calc(100vh / var(--uiz, 1)); min-height: calc(100dvh / var(--uiz, 1)); display: flex; flex-direction: column; background: var(--bg); color: var(--text); }
.shd > .amx-dbview { flex: 1; min-height: 0; }
.shd-foot { padding: 16px 24px 24px; font: var(--ui-font-meta, 12px) var(--font-ui); color: var(--text-muted); }
`

function ShareDbPage({ title }: { title: string }): React.ReactElement {
  const { t } = useI18n()
  const mode = useTheme((s) => s.mode)
  useEffect(() => { document.title = `${title} · Forsion` }, [title])
  return (
    <div className="shd">
      <div className="am-app tangu-lovable amx-pane amx-dbview" data-mode={mode}>
        <DatabaseEmbed target={PUBLIC_DB_PATH} pagePath={PUBLIC_DB_PATH} readOnly />
      </div>
      <footer className="shd-foot">{t('sharedb.footer')}</footer>
    </div>
  )
}

export function mountShareDbPage(props: { token: string; title: string }): void {
  applyTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), resolveInitialEffectiveMode())
  // vaultRoot 只是 localStorage 记忆的命名空间(同 shareViewer),按 token 隔开
  usePageStore.setState({ vaultRoot: `share:${props.token}`, vaultSurface: 'shared', pages: [], folders: [], files: [], icons: {}, status: 'ready', vaultLoading: false })
  const style = document.createElement('style')
  style.textContent = CSS
  document.head.appendChild(style)
  const el = document.getElementById('root') ?? document.body.appendChild(document.createElement('div'))
  createRoot(el).render(<LocaleProvider><ShareDbPage title={props.title} /></LocaleProvider>)
}
