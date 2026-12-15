import { Surfaces } from './uiFitSurfaces'
import './src/styles/layers.css'
import './src/styles/base.css'
import './src/amadeus-host.css'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { LocaleProvider, setLocaleGlobal } from './src/i18n'
import { UninstallDialog } from './src/components/UninstallDialog'
import { PromptDialog } from './src/amadeus/components/Dialogs'
import { applyTheme, preloadAllThemes } from './src/theme/loader'
import { resolveInitialLang, resolveInitialSkin, resolveInitialBg } from './src/theme/registry'

const zh = location.search.includes('zh')
setLocaleGlobal(zh ? 'zh' : 'en')
preloadAllThemes()
applyTheme(resolveInitialLang(), resolveInitialSkin(), resolveInitialBg(), zh ? 'dark' : 'light')
const name = zh ? '特别长的项目名称'.repeat(3) : 'ResearchCompanion'.repeat(2)
function Fixture() {
  const [open, setOpen] = useState('')
  const [result, setResult] = useState('')
  const close = () => setOpen('')
  return <div className="am-app tangu-lovable">
    <button id="remove" onClick={() => setOpen('remove')}>Uninstall</button>
    <button id="prompt" onClick={() => setOpen('prompt')}>Rename</button>
    <output>{result}</output>
    {open === 'remove' && <UninstallDialog title={zh ? '卸载「' + name + '」？' : 'Uninstall “' + name + '”?'}
      rows={Array.from({ length: 12 }, (_, i) => ({
        icon: null, title: name + i, sub: 'w'.repeat(64), dest: zh ? '回收站 · 30 天' : 'Trash · 30 days',
        check: { key: String(i), label: zh ? '保留设置' : 'Keep settings' },
      }))}
      note={zh ? '30 天内可从回收站恢复' : 'Restore within 30 days in Settings › Trash'}
      confirmLabel={zh ? '卸载' : 'Uninstall'} reasons onClose={close}
      onConfirm={(checks, reason) => setResult(JSON.stringify([checks, reason]))} />}
    {open === 'prompt' && <PromptDialog title={zh ? '重命名' : 'Rename'} label={name}
      initial={'w'.repeat(64)} onConfirm={setResult} onClose={close} />}
  </div>
}
createRoot(document.getElementById('root')!).render(<LocaleProvider>{location.search.includes('surfaces') ? <Surfaces /> : <Fixture />}</LocaleProvider>)
