import { HomeDialog } from './src/views/HomeDialog'
import { WidgetLibrary } from './src/views/WidgetLibrary'
import { FileText } from 'lucide-react'
import './src/i18n.generated'
import { openPluginDialog } from './src/amadeus/plugins/partsSurface'
import { Surfaces } from './uiFitSurfaces'
import './src/styles/layers.css'
import './src/styles/base.css'
import './src/amadeus-host.css'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { LocaleProvider, setLocaleGlobal } from './src/i18n'
import { UninstallDialog } from './src/components/UninstallDialog'
import { askDeleteAssets, DeleteAssetsHost } from './src/amadeus/components/askDeleteAssets'
import { askNewDrawing, NewDrawingHost } from './src/amadeus/components/askNewDrawing'
import { askAddRemote, GitAddRemoteHost } from './src/components/GitAddRemoteDialog'
import { McpImportDialog } from './src/components/McpImportDialog'
import { ConfirmDialog, FolderPickerDialog, PromptDialog } from './src/amadeus/components/Dialogs'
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
  const [draft, setDraft] = useState({ name: '', json: '{' })
  const close = () => setOpen('')
  return <div className="am-app tangu-lovable">
    <button id="home-fit" onClick={() => setOpen('home')}>Home</button>
    <button id="library-fit" onClick={() => setOpen('widgets')}>Widgets</button>
    {open === 'home' && <HomeDialog title={name} kind="home-fit" close={close} hint={name}
      action={<button className="home-primary" onClick={() => { setResult('home'); close() }}>OK</button>}>
      <div>{'X'.repeat(256)}</div>
    </HomeDialog>}
    {open === 'widgets' && <WidgetLibrary dismiss={close} items={Array.from({ length: 8 }, (_, i) => ({
      id: 'fit-' + i, title: name + i, Icon: FileText, group: 'content' as const, apply: () => setResult('item-' + i),
    }))} />}
    <button id="remove" onClick={() => setOpen('remove')}>Uninstall</button>
    <button id="prompt" onClick={() => setOpen('prompt')}>Rename</button>
    <button id="confirm" onClick={() => setOpen('confirm')}>Confirm</button>
    <button id="folder" onClick={() => setOpen('folder')}>Move</button>
    <button id="mcp" onClick={() => setOpen('mcp')}>Import</button>
    <button id="assets" onClick={() => void askDeleteAssets(name, Array.from({ length: 7 }, (_, i) => i + 'w'.repeat(96))).then(r => setResult(String(r)))}>Attachments</button>
    <button id="drawing" onClick={() => void askNewDrawing(name, name).then(r => setResult(r?.name ?? ''))}>Drawing</button>
    <button id="plugin" onClick={() => openPluginDialog({
      title: name, body: 'W'.repeat(220), actions: [{ label: zh ? '取消' : 'Cancel' }, { label: name, primary: true }],
    }, fn => fn(), () => setResult('plugin-closed'))}>Plugin</button>
    <button id="remote" onClick={() => void askAddRemote(async () => ({
      forsion: { name }, github: { linked: true, login: 'W'.repeat(80), name }, connect: true, hasRemotes: true,
    })).then(r => setResult(r ? 'picked' : 'cancelled'))}>Remote</button>
    <GitAddRemoteHost /><DeleteAssetsHost /><NewDrawingHost />
    {open === 'mcp' && <McpImportDialog draft={draft} onDraft={setDraft} onClose={close} pluginNames={[]} onSaved={close} />}
    {open === 'confirm' && <ConfirmDialog title={name} message={'w'.repeat(120)} onConfirm={() => setResult('confirmed')} onClose={close} />}
    {open === 'folder' && <FolderPickerDialog title={name} folders={Array.from({ length: 10 }, (_, i) => name + i)}
      currentFolder="" onPick={f => setResult(f.slice(-1))} onClose={close} />}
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
