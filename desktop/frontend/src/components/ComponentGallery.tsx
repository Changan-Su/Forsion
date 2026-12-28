import React, { useEffect, useRef, useState } from 'react'
import { Blocks, Copy, ListChecks } from 'lucide-react'
import { Surface, type SurfaceElevation } from '@lcl/components'
import { registerMessages, useI18n } from '../i18n'
import { SettingsPanel } from './SettingsPrimitives'
import { SettingsItem } from './SettingsPage'
import { EmptyState } from './EmptyState'
import { MotionThemeGrid } from './MotionThemeSection'
import type { PluginSettingsItem } from '../../../shared/settingsPage'
import type { PluginToolbarControl } from '../amadeus/plugins/types'
import { useTheme } from '../stores/themeStore'
import { signalPick } from '../theme/loader'
import './componentGallery.css'

registerMessages({
  'gallery.title': { zh: '组件中心', en: 'Component gallery' },
  'gallery.intro': { zh: '试用插件可调用的原生组件。预览不会修改你的外观设置。', en: 'Try native components available to plugins. Preview changes stay here.' },
  'gallery.open': { zh: '展开预览', en: 'Show previews' },
  'gallery.hide': { zh: '收起', en: 'Collapse' },
  'gallery.part': { zh: '组件', en: 'Component' },
  'gallery.card': { zh: '内容卡片', en: 'Content card' },
  'gallery.group': { zh: '分组列表', en: 'Grouped rows' },
  'gallery.list': { zh: '平铺列表', en: 'Plain list' },
  'gallery.segmented': { zh: '工具栏 · 分段', en: 'Toolbar · segments' },
  'gallery.select': { zh: '工具栏 · 下拉', en: 'Toolbar · dropdown' },
  'gallery.switch': { zh: '设置 · 开关', en: 'Settings · switch' },
  'gallery.input': { zh: '设置 · 输入框', en: 'Settings · input' },
  'gallery.stepper': { zh: '设置 · 步进器', en: 'Settings · stepper' },
  'gallery.meters': { zh: '设置 · 进度', en: 'Settings · meters' },
  'gallery.empty': { zh: '空状态', en: 'Empty state' },
  'gallery.mode': { zh: '明暗', en: 'Mode' },
  'gallery.light': { zh: '浅色', en: 'Light' },
  'gallery.dark': { zh: '深色', en: 'Dark' },
  'gallery.skin': { zh: '预览配色', en: 'Preview palette' },
  'gallery.depth': { zh: '层级', en: 'Elevation' },
  'gallery.flat': { zh: '贴底', en: 'Flat' },
  'gallery.low': { zh: '半浮', en: 'Low' },
  'gallery.raised': { zh: '浮起', en: 'Raised' },
  'gallery.more': { zh: '其他宿主组件与适用场景', en: 'More host components and when to use them' },
  'gallery.actions': { zh: '按钮菜单、锚定浮层与确认', en: 'Menus, anchored panels and confirmations' },
  'gallery.views': { zh: '视图标题、工具和模式切换', en: 'View headings, tools and view modes' },
  'gallery.text': { zh: '正文、编辑与划线操作', en: 'Reading, editing and selection actions' },
  'gallery.chat': { zh: '对话输入、模型选择、消息列与资料卡', en: 'Chat input, model selection, message lists and profile cards' },
  'gallery.special': { zh: '记录、白板与网页', en: 'Records, boards and web content' },
  'gallery.optional': { zh: '以下接口需要对应的宿主能力和业务数据。使用前请检查 ctx.ui 上是否存在该方法。', en: 'These APIs need host support and view data. Check each method on ctx.ui before use.' },
  'gallery.paper': { zh: '整理本周阅读笔记', en: 'Organize this week’s reading notes' },
  'gallery.outline': { zh: '准备组会提纲', en: 'Prepare the meeting outline' },
  'gallery.review': { zh: '复核引用与页码', en: 'Check citations and page numbers' },
  'gallery.example': { zh: '本周阅读', en: 'Reading this week' },
  'gallery.all': { zh: '全部', en: 'All' },
  'gallery.saved': { zh: '收藏', en: 'Saved' },
  'gallery.details': { zh: '显示摘要', en: 'Show summary' },
  'gallery.limit': { zh: '显示条数', en: 'Visible rows' },
  'gallery.name': { zh: '列表名称', en: 'List name' },
  'gallery.none': { zh: '还没有收藏', en: 'No saved items' },
  'gallery.usage': { zh: '在视图挂载时调用 mount(ctx, root)，卸载时调用返回的清理函数。旧版缺少接口时可保留原有界面。', en: 'Call mount(ctx, root) in your view and run the returned cleanup on unmount. Keep an existing UI as a fallback on older hosts.' },
  'gallery.rows': { zh: '独立内容用卡片。长列表共用一层分组，组内每个直接子节点是一行。', en: 'Use cards for individual items. For long lists use one group with a direct child for each row.' },
  'gallery.motion': { zh: '动效示例 · 悬停或用键盘聚焦播放', en: 'Motion examples · hover or focus to play' },
  'gallery.motionNote': { zh: '控件和弹出菜单跟随当前宿主动效，弹层使用窗口配色。减少动态效果和扁平模式始终优先。', en: 'Controls follow host motion. Overlays use the window palette. Reduced motion and flat mode take priority.' },
  'gallery.copy': { zh: '复制代码', en: 'Copy code' },
  'gallery.copied': { zh: '已复制', en: 'Copied' },
  'gallery.manual': { zh: '请手动选择下方代码复制', en: 'Select the code below to copy it manually' },
})

const parts = ['card', 'group', 'list', 'segmented', 'select', 'switch', 'input', 'stepper', 'meters', 'empty'] as const
const palettes = ['cream', 'sage', 'teal', 'coral', 'lavender', 'ink', 'zhi', 'genesis2']
type Part = typeof parts[number]

function ToolbarExample({ control }: { control: PluginToolbarControl }) {
  const node = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let alive = true
    let handle: { dispose(): void } | undefined
    void import('../amadeus/plugins/partsSurface').then(({ mountPluginControl }) => {
      if (alive && node.current) handle = mountPluginControl(node.current, control, fn => fn())
    })
    return () => { alive = false; handle?.dispose() }
  }, [control])
  return <div ref={node} />
}

function ExampleCode({ code }: { code: string }) {
  const { t } = useI18n()
  const [status, setStatus] = useState('gallery.copy')
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setStatus('gallery.copied') }
    catch { setStatus('gallery.manual') }
  }
  return <div className="lcl-gallery-code">
    <button type="button" className="btn ghost sm" onClick={copy} aria-live="polite"><Copy size={13} />{t(status)}</button>
    <pre tabIndex={0}><code>{code}</code></pre>
    <p>{t('gallery.usage')}</p>
  </div>
}

function Examples() {
  const { t } = useI18n()
  const [part, setPart] = useState<Part>('card')
  const [level, setLevel] = useState<SurfaceElevation>('low')
  const [mode, setMode] = useState(document.documentElement.dataset.mode || 'light')
  const signal = useTheme(s => s.signal)
  const [skin, setSkin] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [value, setValue] = useState(3)
  const [name, setName] = useState('')
  const pick = (id: string, values: readonly string[], selected: string, change: (v: string) => void, select = false) =>
    <SettingsItem item={{ type: select ? 'select' : 'segmented', id, title: t(`gallery.${id}`), value: selected,
      options: values.map(v => ({ value: v, label: id === 'skin' ? t(`settings.theme.skin.${v}`) : t(`gallery.${v}`) })), onChange: change }} />
  const surface = part === 'card' || part === 'group' || part === 'list'
  const options = ['all', 'saved'].map(v => ({ value: v, label: t(`gallery.${v}`) }))
  let api: string
  let preview: React.ReactNode
  let props: object
  let prepare = ''
  if (part === 'card' || part === 'group' || part === 'list') {
    const rows = part === 'card' ? [t('gallery.paper'), t('gallery.example')] : [t('gallery.paper'), t('gallery.outline'), t('gallery.review')]
    props = { type: part, elevation: level }
    api = 'mountSurface'
    preview = <Surface type={part} elevation={level}><div>{rows.map(row => <div key={row}>{row}</div>)}</div></Surface>
    prepare = "  const content = document.createElement('div')\n  for (const label of " + JSON.stringify(rows) +
      ") {\n    const row = document.createElement('div')\n    row.textContent = label\n    content.append(row)\n  }\n"
  } else if (part === 'segmented' || part === 'select') {
    const control: PluginToolbarControl = { type: part, value: 'all', label: t('gallery.example'), options, onChange: () => {} }
    api = 'mountControl'
    props = control
    preview = <ToolbarExample control={control} />
  } else if (part === 'empty') {
    api = 'mountEmptyState'
    props = { icon: 'list-checks', title: t('gallery.none') }
    preview = <EmptyState icon={ListChecks} title={t('gallery.none')} />
  } else {
    const id = 'example'
    const item: PluginSettingsItem = part === 'switch' ? { id, type: part, title: t('gallery.details'), value: enabled, onChange: setEnabled }
      : part === 'input' ? { id, type: part, title: t('gallery.name'), value: name, placeholder: t('gallery.example'), onChange: setName }
      : part === 'stepper' ? { id, type: part, title: t('gallery.limit'), value, min: 1, max: 10, onChange: setValue }
      : { id, type: 'meters', meters: [{ label: t('gallery.example'), value: 0.6 }] }
    api = 'mountSettingsItem'
    props = item
    preview = <SettingsItem item={item} />
  }
  const args = JSON.stringify(props, null, 2).slice(0, -2).replace(/\n/g, '\n  ') +
    (surface ? ',\n    content' : 'onChange' in props ? ',\n    onChange(value) { /* update your view */ }' : '') + '\n  }'
  const code = 'function mount(ctx, root) {\n  if (!ctx.ui?.' + api + ') return () => {}\n' + prepare +
    '  const handle = ctx.ui.' + api + '(root, ' + args + ')\n  return () => handle.dispose()\n}'
  const palette = skin || (palettes.includes(document.documentElement.dataset.bg || '') ? document.documentElement.dataset.bg! : 'cream')
  return <>
    {pick('part', parts, part, v => { setPart(v as Part); setLevel(v === 'card' ? 'low' : 'flat') }, true)}
    {surface && pick('depth', ['flat', 'low', 'raised'], level, v => setLevel(v as SurfaceElevation))}
    {pick('skin', palettes, palette, setSkin, true)}
    {pick('mode', ['light', 'dark'], mode, setMode)}
    <div className={'lcl-gallery-preview' + (mode === 'dark' ? ' dark' : '')} data-skin={palette} data-bg={palette} data-mode={mode} data-part={part}
      style={{ '--signal-pick': signalPick(signal, mode === 'dark') || 'initial' } as React.CSSProperties}>
      {preview}
    </div>
    {surface && <p className="lcl-gallery-hint">{t('gallery.rows')}</p>}
    <details className="lcl-gallery-motion"><summary>{t('gallery.motion')}</summary>
      <MotionThemeGrid previewOnly /><p>{t('gallery.motionNote')}</p>
    </details>
    <ExampleCode key={code} code={code} />
    <details className="lcl-gallery-catalog"><summary>{t('gallery.more')}</summary>
      <p>{t('gallery.optional')}</p>
      <dl>{Object.entries({
        actions: ['contextMenu', 'popover', 'confirm', 'openDialog'],
        views: ['setViewHead', 'setViewModes', 'mountSettingsPage', 'mountToolIsland'],
        text: ['mountMarkdown', 'mountMarkdownEditor', 'mountSelectionBar', 'mountFloatingToc'],
        chat: ['mountChatBox', 'mountModelPicker', 'mountMessageList', 'splitChatText', 'mountConversationList', 'mountContactBar', 'mountContactHero', 'openProfileCard'],
        special: ['mountRecord', 'mountBoard', 'mountWebCard', 'mountWebSurface'],
      }).map(([section, methods]) => <React.Fragment key={section}>
        <dt>{t(`gallery.${section}`)}</dt>
        <dd>{methods.map(method => <code key={method}>{method}</code>)}</dd>
      </React.Fragment>)}</dl>
    </details>
  </>
}

export function ComponentGallery() {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  return <SettingsPanel anchor="component-gallery" icon={<Blocks size={16} />} title={t('gallery.title')} description={t('gallery.intro')}
    actions={<button type="button" className="btn sm ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{t(open ? 'gallery.hide' : 'gallery.open')}</button>}>
    {open && <Examples />}
  </SettingsPanel>
}
