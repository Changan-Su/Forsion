// @vitest-environment happy-dom
import React, { act } from 'react'
import { Composer2 } from './Composer2'
import '../../tangu/store/standalone'
import { noteTypedWhileStarting, useApp } from '../../stores/appStore'
import { useComposerStarting } from '../../components/TargetHealthNotice'
import { AUTH_PROBE_PATH } from '../../services/agentRunService'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendCanvasReferences, appendCreationPick, NEW_CHAT_DRAFT, sessionCreatedFor, appendReviewDraft, bindDraftRecall, clearDraft, moveDraft, moveDraftSend, sendReplyOnce, setDraftField, useComposerDrafts, useDraftField } from './composerDrafts'

// 用户报的:在一个会话里打了没发的字,切到别的会话被带了过去。草稿按会话存,输入框只是它的视图。
let host: HTMLDivElement
let root: Root
let setText: (v: string | ((d: string) => string)) => void
const Box = ({ sessionId }: { sessionId: string | null }): React.ReactElement => {
  const [text, set] = useDraftField(sessionId ?? NEW_CHAT_DRAFT, 'text')
  setText = set
  return React.createElement('textarea', { value: text, readOnly: true })
}
const show = (sessionId: string | null) => act(async () => { root.render(React.createElement(Box, { sessionId })) })
const shown = (): string => host.querySelector('textarea')!.value

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  useComposerDrafts.setState({}, true)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => { root.unmount() }); host.remove() })

it('普通消息等待确认时重复点击和回车只提交一次，失败可重试，成功后可再发相同内容', async () => {
  const sent: string[] = []
  let finish!: (ok: boolean) => void
  setDraftField('A', 'text', 'hello')
  await act(async () => {
    root.render(React.createElement(Composer2, {
      sessionId: 'A', disabled: false, running: false, execConfig: { execMode: 'host', approvalMode: 'auto-edit' },
      onExecConfigChange() {}, onStop() {},
      onSend(text) {
        sent.push(text)
        return new Promise<boolean>(resolve => { finish = resolve })
      },
    }))
  })
  const button = () => host.querySelector<HTMLButtonElement>('.t2c-send')!
  await act(async () => { button().click() })
  await act(async () => {
    button().click()
    host.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(sent).toEqual(['hello'])
  expect(button().disabled).toBe(true)
  await act(async () => { finish(false) })
  expect(shown()).toBe('hello')
  await act(async () => { button().click() })
  await act(async () => { finish(true) })
  expect(shown()).toBe('')
  await act(async () => { setDraftField('A', 'text', 'hello') })
  await act(async () => { button().click() })
  await act(async () => { finish(true) })
  expect(sent).toEqual(['hello', 'hello', 'hello'])
})

describe('本机引擎启动中先打字', () => {
  const sent: string[] = []
  const compacted: unknown[] = []
  // 与聊天页、主页同一种接法:发不发看连接态,能不能打字另看「启动中」
  const Wired = ({ sessionId = 'A' }: { sessionId?: string | null }): React.ReactElement => {
    const connected = useApp(s => s.connState === 'ok')
    const starting = useComposerStarting(sessionId)
    return React.createElement(Composer2, {
      sessionId, disabled: !connected, editableWhileDisabled: starting, running: false,
      onTypeWhileDisabled: sessionId ? undefined : noteTypedWhileStarting,
      execConfig: { execMode: 'host', approvalMode: 'auto-edit' },
      onExecConfigChange() {}, onStop() {}, onCompact(focus) { compacted.push(focus) },
      async onSend(text) { sent.push(text); return true },
    })
  }
  const area = () => host.querySelector('textarea')!
  const sendKey = () => host.querySelector<HTMLButtonElement>('.t2c-send')!
  const addKey = () => host.querySelector<HTMLButtonElement>('.add-pill-btn')!
  const type = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area(), text)
    area().dispatchEvent(new Event('input', { bubbles: true }))
  })
  const enter = () => act(async () => { area().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  const pasteFile = () => act(async () => {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    const data = { files: [new File(['x'], 'x.png', { type: 'image/png' })], types: ['Files'], getData: () => '' }
    Object.defineProperty(event, 'clipboardData', { value: data })
    area().dispatchEvent(event)
  })
  const draft = () => useComposerDrafts.getState().A

  beforeEach(async () => {
    sent.length = compacted.length = 0
    useApp.setState({ connState: 'idle', desktopMode: 'managed', desktopConfig: null })
    await act(async () => { root.render(React.createElement(Wired)) })
  })
  afterEach(() => { useApp.setState({ connState: 'idle', desktopMode: null, desktopConfig: null }) })

  it('启动中:能打字、草稿照存,发送和附件不可用;就绪后都恢复', async () => {
    expect(area().disabled).toBe(false)
    await type('先写下来')
    expect(draft().text).toBe('先写下来')
    expect(sendKey().disabled).toBe(true)
    expect(addKey().disabled).toBe(true)
    await enter()
    await pasteFile()
    expect(sent).toEqual([])
    expect(draft()).toMatchObject({ text: '先写下来', attachments: [], wsFiles: [], refChips: [] })

    await act(async () => { useApp.setState({ connState: 'ok' }) })
    expect(sent).toEqual([]) // 就绪不会替用户发
    expect(area().value).toBe('先写下来')
    expect(sendKey().disabled).toBe(false)
    expect(addKey().disabled).toBe(false)
    await pasteFile()
    expect(draft().attachments).toHaveLength(1)
    await act(async () => { setDraftField('A', 'attachments', []) })
    await enter()
    expect(sent).toEqual(['先写下来'])
  })

  it('启动中按回车不执行本地斜杠命令,命令留在输入框里', async () => {
    await type('/compact 重点')
    await enter()
    expect(compacted).toEqual([])
    expect(draft().text).toBe('/compact 重点')
  })

  it('启动中在空白新对话里打过字:连上后仍是空白新对话,字还在输入框里', async () => {
    const before = useApp.getState()
    // 只让连接探针通过,连上后拉的那些列表照旧当离线
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
      if (String(url).endsWith(AUTH_PROBE_PATH) || String(url).endsWith('/health')) return new Response('{}', { status: 200 })
      throw new Error('offline')
    }))
    const refreshSessions = vi.fn(async () => [{ id: 'recent' }] as any)
    const Chat = (): React.ReactElement => React.createElement(Wired, { sessionId: useApp(s => s.activeId) })
    try {
      useApp.setState({ activeId: null, refreshSessions, toast: () => {} })
      await act(async () => { root.render(React.createElement(Chat)) })
      await type('边等边写')
      await act(async () => { await useApp.getState().connect({ backendUrl: 'http://127.0.0.1:1', token: 'tok' } as any) })
      expect(useApp.getState().connState).toBe('ok')
      expect(refreshSessions).toHaveBeenCalledTimes(1)
      expect(useApp.getState().activeId).toBeNull()
      expect(area().value).toBe('边等边写')
      expect(sendKey().disabled).toBe(false)
    } finally {
      await act(async () => { useApp.setState(before, true) })
      vi.unstubAllGlobals()
    }
  })

  it('启动失败、凭据被拒、外部后端没连上:编辑区也锁住,草稿留着', async () => {
    await type('半句')
    await act(async () => { useApp.setState({ connState: 'err' }) })
    expect(area().disabled).toBe(true)
    expect(area().value).toBe('半句')
    await act(async () => { useApp.setState({ connState: 'idle', desktopMode: 'external' }) })
    expect(area().disabled).toBe(true)
  })
})

describe('草稿按会话存', () => {
  it('切到别的会话不带过去,切回来还在;新对话同理', async () => {
    await show('A')
    await act(async () => { setText('写给 A 的半句') })
    await show('B')
    expect(shown()).toBe('')
    await act(async () => { setText('B 的') })
    await show(null)
    expect(shown()).toBe('')
    await act(async () => { setText('新对话的') })
    await show('A')
    expect(shown()).toBe('写给 A 的半句')
    await show('B')
    expect(shown()).toBe('B 的')
    await show(null)
    expect(shown()).toBe('新对话的')
  })

  it('输入框卸载再挂回来(关标签 / 换 Space)草稿还在', async () => {
    await show('A')
    await act(async () => { setText('没发的') })
    await act(async () => { root.unmount() })
    root = createRoot(host)
    await show('A')
    expect(shown()).toBe('没发的')
  })

  it('setter 写的是此刻对着的会话(函数式更新读的也是它)', async () => {
    await show('A')
    const first = setText
    await show('B')
    expect(setText).toBe(first) // 身份稳定:带缓存的命令项闭包里捏着的还是它
    await act(async () => { first((d) => d + 'x') })
    expect(useComposerDrafts.getState().A).toBeUndefined()
    expect(shown()).toBe('x')
  })
})

describe('发送后的收尾', () => {
  it('新对话的第一句:发出时是「新对话」,回来时输入框已在新会话上 —— 清的是新对话那份', () => {
    setDraftField(NEW_CHAT_DRAFT, 'text', '第一句')
    setDraftField('created', 'text', '') // 输入框换到刚建的会话上
    clearDraft(NEW_CHAT_DRAFT)
    expect(useComposerDrafts.getState()[NEW_CHAT_DRAFT]).toBeUndefined()
  })

  it('发送途中切到别的会话:那边的草稿不受影响', () => {
    setDraftField('A', 'text', '发出去的')
    setDraftField('B', 'text', 'B 没发的')
    clearDraft('A')
    expect(useComposerDrafts.getState().B.text).toBe('B 没发的')
  })

  it('keepText:发的不是输入框里的字(实时转写)→ 字留着,附件 / 引用 / @ 绑定清掉', () => {
    setDraftField('A', 'text', '还在写')
    setDraftField('A', 'mentionAgents', ['alice'])
    setDraftField('A', 'refChips', [{ token: '[[x]]', name: 'x', kind: 'file' }])
    clearDraft('A', true)
    expect(useComposerDrafts.getState().A).toMatchObject({ text: '还在写', mentionAgents: [], refChips: [] })
  })

  it('没发出去:新对话那份跟到刚建的会话;那边已有草稿就不动', () => {
    setDraftField(NEW_CHAT_DRAFT, 'text', '第一句')
    setDraftField(NEW_CHAT_DRAFT, 'mentionAgents', ['alice'])
    moveDraft(NEW_CHAT_DRAFT, 'created')
    expect(useComposerDrafts.getState().created).toMatchObject({ text: '第一句', mentionAgents: ['alice'] })
    expect(useComposerDrafts.getState()[NEW_CHAT_DRAFT]).toBeUndefined()

    setDraftField(NEW_CHAT_DRAFT, 'text', '又一句')
    moveDraft(NEW_CHAT_DRAFT, 'created')
    expect(useComposerDrafts.getState().created.text).toBe('第一句')
    expect(useComposerDrafts.getState()[NEW_CHAT_DRAFT].text).toBe('又一句')
    moveDraft(NEW_CHAT_DRAFT, NEW_CHAT_DRAFT) // 主页:输入框一直对着新对话
    expect(useComposerDrafts.getState()[NEW_CHAT_DRAFT].text).toBe('又一句')
  })
})

it('preserves a PR request added after the sent snapshot', () => {
  setDraftField('A', 'text', 'sent\n\nreview #128')
  clearDraft('A', false, 'sent')
  expect(useComposerDrafts.getState().A.text).toBe('review #128')
  setDraftField('A','text','replacement')
  clearDraft('A', false, 'earlier')
  expect(useComposerDrafts.getState().A.text).toBe('replacement')
  clearDraft('A', false, 'replacement')
  expect(useComposerDrafts.getState().A).toBeUndefined()
})

it('leaves history recall before appending a private review', () => {
  setDraftField('A', 'text', 'old message')
  const stop = bindDraftRecall('A', () => setDraftField('A','text','pending'))
  appendReviewDraft('A', 'review')
  stop()
  appendReviewDraft('A', 'review')
  expect(useComposerDrafts.getState().A.text).toBe('pending\n\nreview')
})

it('keeps the quote and note with their session across composer remounts', async () => {
  const quote = { sid: 'A', list: ['128'], notes: { '128': 'appendix' } }
  setDraftField('A', 'quoteDraft', quote)
  await show('A')
  await show('B')
  expect(useComposerDrafts.getState().B).toBeUndefined()
  await show('A')
  expect(useComposerDrafts.getState().A.quoteDraft).toEqual(quote)
  await act(async () => clearDraft('A'))
  expect(useComposerDrafts.getState().A).toBeUndefined()
})

it('serializes Activity submits by session through rejection and retry', async () => {
  let resolve!: (v: boolean) => void
  const first = sendReplyOnce('A', () => new Promise<boolean>(done => { resolve = done }))
  expect(await sendReplyOnce('A', async () => true)).toBe(false)
  expect(await sendReplyOnce('B', async () => true)).toBe(true)
  resolve(false)
  expect(await first).toBe(false)
  expect(await sendReplyOnce('A', async () => true)).toBe(true)
})

it('a first message keeps its text and its lock when the new session replaces the new-chat draft', async () => {
  let finish!: (ok: boolean) => void
  const sent: string[] = []
  const before = { sessions: useApp.getState().sessions, activeId: useApp.getState().activeId }
  const composer = (sessionId: string | null) => act(async () => {
    root.render(React.createElement(Composer2, {
      sessionId, disabled: false, running: false, execConfig: { execMode: 'host', approvalMode: 'auto-edit' },
      onExecConfigChange() {}, onStop() {},
      onSend(text) { sent.push(text); return new Promise<boolean>(resolve => { finish = resolve }) },
    }))
  })
  const button = () => host.querySelector<HTMLButtonElement>('.t2c-send')!
  try {
    setDraftField(NEW_CHAT_DRAFT, 'text', 'first words')
    await composer(null)
    await act(async () => { button().click() })
    // another session created and opened meanwhile is not the one this message is creating
    await act(async () => { useApp.setState((s) => ({ sessions: [{ id: 'other' } as (typeof s.sessions)[number], ...s.sessions], activeId: 'other' })) })
    await composer('other')
    expect(shown()).toBe('')
    expect(button().getAttribute('aria-busy')).toBeNull()
    // what sendNow does once the engine has created the session
    await act(async () => { sessionCreatedFor('first words', 'fresh') })
    await composer('fresh')
    expect(shown()).toBe('first words')
    expect(button().getAttribute('aria-busy')).toBe('true')
    await act(async () => { button().click() })
    expect(sent).toEqual(['first words'])

    // the new-chat slot is free again: another chat can be started meanwhile
    expect(await sendReplyOnce(NEW_CHAT_DRAFT, async () => true)).toBe(true)

    await act(async () => { setDraftField('fresh', 'text', 'typed while waiting') })
    await act(async () => { finish(true) })
    expect(shown()).toBe('typed while waiting')
    expect(button().getAttribute('aria-busy')).toBeNull()
  } finally { useApp.setState(before) }
})

it('a failed first message stays in the new session, ready to send again', async () => {
  let finish!: (ok: boolean) => void
  setDraftField(NEW_CHAT_DRAFT, 'text', 'keep me')
  const sending = sendReplyOnce(NEW_CHAT_DRAFT, () => new Promise<boolean>(resolve => { finish = resolve }))
  moveDraftSend(NEW_CHAT_DRAFT, 'fresh')
  expect(await sendReplyOnce('fresh', async () => true)).toBe(false)
  finish(false)
  await sending
  expect(useComposerDrafts.getState().fresh.text).toBe('keep me')
  expect(await sendReplyOnce('fresh', async () => true)).toBe(true)
})

it('keeps only new or re-edited picks when an older send settles, scoped to its draft', async () => {
  const pick = { id: 'one', url: '/site/index.html', host: 'index.html', title: 'Site', tag: 'a', text: 'Home', selector: '#home', image: null, note: '' }
  const restore = () => setDraftField('A', 'text', 'stashed')
  const off = bindDraftRecall('A', restore)
  appendCreationPick('A', pick)
  off()
  expect(useComposerDrafts.getState().A.text).toBe('stashed')
  const sent = useComposerDrafts.getState().A.elements
  const updated = { ...pick, note: 'new note' }
  setDraftField('A', 'elements', [updated])
  appendCreationPick('A', { ...pick, id: 'two' })
  appendCreationPick('B', pick)
  clearDraft('A', false, 'stashed', sent)
  expect(useComposerDrafts.getState().A.elements.map(e => e.note)).toEqual(['new note', ''])
  expect(useComposerDrafts.getState().B.elements).toEqual([pick])
  clearDraft('A', false, '', useComposerDrafts.getState().A.elements)
  expect(useComposerDrafts.getState().A).toBeUndefined()
})

it('restores the draft before appending a canvas reference during recall', () => {
  setDraftField('A', 'text', 'history')
  const off = bindDraftRecall('A', () => setDraftField('A', 'text', 'unfinished'))
  const file = { name: 'poster.png', data: 'AA==', size: 1, mimeType: 'image/png' }
  appendCanvasReferences('A', [file])
  off()
  expect(useComposerDrafts.getState().A).toMatchObject({ text: 'unfinished', attachments: [file] })
})
