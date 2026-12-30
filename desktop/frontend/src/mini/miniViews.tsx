import { miniFeatureAvailable } from '../features/runtime'
import { CoreViewSlot } from '../builtins/CoreViewSlot'
/** Native adapters share domain data/editors; each owns its compact interactions. */
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { Bot, ListTodo, NotebookText, Phone } from 'lucide-react'
import { registerView, useMiniChrome, type ViewProps } from '@lcl/engine'
import { syncMiniSelection } from '@lcl/engine/miniChrome'
import { useApp } from '../stores/appStore'
import { usePageStore } from '../amadeus/store/pageStore'
import { useI18n, registerMessages, translate } from '../i18n'
import { AmadeusOverlays } from '../amadeusOverlays'
import { VoiceCallView } from './VoiceCallView'
import { readTanguChatViews } from '../amadeus/plugins/tanguSeam'
import './miniViews.css'

const Editor = lazy(() => import('../amadeusViews').then((m) => ({ default: m.AmadeusEditorView })))
const Todos = lazy(() => import('../views/TodoListView').then((m) => ({ default: m.TodoListView })))
registerMessages({
  'mini.chat': { zh: '对话', en: 'Chat' },
  'mini.newChat': { zh: '新会话', en: 'New session' },
  'mini.notes': { zh: '笔记', en: 'Notes' },
  'mini.chooseNote': { zh: '选择笔记', en: 'Choose a note' },
  'mini.newNote': { zh: '新建笔记', en: 'New note' },
  'mini.noteHint': { zh: '选择或新建一篇笔记', en: 'Choose a note or create one' },
  'mini.chatHint': { zh: '有什么需要帮忙的？', en: 'How can I help?' },
})

/** Under the Suspense boundary: acknowledge only once the actual Chat has mounted. */
function MiniChat({ leaf, params }: ViewProps) {
  const sessionId = params.sessionId
  const Chat = readTanguChatViews()?.Chat // 对话视图是 Tangu 交出来的(核心插件化 2e-7;原来这里 lazy import ChatView)
  useEffect(() => {
    if (Chat && typeof sessionId === 'string') window.tangu?.miniSessionReady?.(sessionId) // 没装 Tangu 画的是空白,不报「已就绪」
  }, [Chat, sessionId])
  return useMemo(() => Chat ? <Chat leaf={{ ...leaf, type: 'chat' }} params={{ ...params, miniSurface: true }} /> : null, [Chat, leaf, params])
}

function MiniTangu({ leaf, params }: ViewProps) {
  const { t } = useI18n()
  const sessions = useApp((s) => s.sessions)
  const sessionId = useApp((s) => typeof params.sessionId === 'string' ? params.sessionId : s.activeId)
  const label = t('mini.chat')
  const items = useMemo(() => sessions.map((s) => ({ id: s.id, label: s.title || label })), [sessions, label])
  const select = (id: string): void => {
    useApp.getState().setActiveId(id || null)
    leaf.setParams({ sessionId: id || undefined, followActive: !id })
    // 只在本卡已切到所选会话时一起更新胶囊，避免先提交旧标题再补一次。
    if (id && leaf.params.sessionId === id) syncMiniSelection(picker, id)
  }
  // 会话下拉 + 新会话登记进宿主的胶囊顶栏(lcl/engine/miniChrome.ts),不再自己画一条栏
  const picker = { label, placeholder: t('mini.newChat'), value: sessionId ?? '', onSelect: select,
    items: sessionId && !items.some((item) => item.id === sessionId) ? [{ id: sessionId, label }, ...items] : items,
    create: { label: t('mini.newChat'), onCreate: () => select('') } }
  useMiniChrome(picker)
  return <div className="mini-native mini-tangu">
    <Suspense fallback={null}><MiniChat leaf={leaf} params={params} /></Suspense>
  </div>
}

function MiniAmadeus({ leaf, params }: ViewProps) {
  const { t } = useI18n()
  const pages = usePageStore((s) => s.pages)
  const vault = usePageStore((s) => s.vaultRoot)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const notePath = typeof params.notePath === 'string' ? params.notePath : ''
  const select = (path: string): void => leaf.setParams({ notePath: path || undefined })
  const create = async (): Promise<void> => {
    setError(''); setCreating(true)
    try { await usePageStore.getState().createPage() } catch (e) { setError(String(e)) }
    finally { setCreating(false) }
  }
  useMiniChrome({ label: t('mini.chooseNote'), placeholder: t('mini.chooseNote'), value: notePath, onSelect: select,
    items: pages.map((path) => ({ id: path, label: path.replace(/\.md$/i, '') })),
    create: { label: t('mini.newNote'), disabled: !vault || creating, onCreate: () => void create() } })
  return <div className="mini-native mini-amadeus">
    {/* Editing event routes/dialogs are independent of workspace navigation chrome. */}
    <AmadeusOverlays />
    {error && <div role="alert" className="mini-native-error">{error}</div>}
    {notePath ? <Suspense fallback={null}><Editor leaf={{ ...leaf, type: 'amadeus-editor', params: { ...params, miniSurface: true } }} params={params} /></Suspense>
      : <div className="mini-panel-empty">{t('mini.noteHint')}</div>}
  </div>
}

export function registerMiniViews(): void {
  if (miniFeatureAvailable('tangu')) registerView({ type: 'mini-tangu', kind: 'aux', displayName: () => translate('mini.chat'), icon: Bot, factory: (p) => <MiniTangu {...p} /> })
  if (miniFeatureAvailable('amadeus')) registerView({ type: 'mini-amadeus', kind: 'aux', displayName: () => translate('mini.notes'), icon: NotebookText, factory: (p) => <MiniAmadeus {...p} /> })
  // 语音通话只开在 Mini 里(输入框电话键 → openMini 直达);桌面独有,靠 openMini 判在不在 Electron。
  if (miniFeatureAvailable('tangu') && window.tangu?.openMini) registerView({ type: 'voice-call', kind: 'aux', displayName: () => translate('livecall.title'), icon: Phone, factory: (p) => <VoiceCallView {...p} /> })
  if (miniFeatureAvailable('calendar')) registerView({ type: 'mini-todo', kind: 'aux', displayName: 'ToDo List', icon: ListTodo,
    factory: (props) => <CoreViewSlot type="mini-todo" {...props} fallback={<div className="mini-native mini-todo"><Suspense fallback={null}><Todos params={{ ...props.params, miniSurface: true }} leaf={props.leaf} /></Suspense></div>} /> })
}
