// @vitest-environment happy-dom
import React, { act } from 'react'
import { Composer2 } from './Composer2'
import { NewChatComposer } from '../newChatComposer'
import '../../tangu/store/standalone'
import { useApp } from '../../stores/appStore'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useComposerReady } from '../../components/TargetHealthNotice'
import { bindSession, forgetSession, resetFocusForTests, useEngineFocus } from '../../services/engine/targets'
import { noteHealth, resetHealth } from '../../services/engine/health'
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
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  useComposerDrafts.setState({}, true)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => { root.unmount() }); host.remove(); vi.unstubAllGlobals() })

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

describe('本机引擎启动时的输入', () => {
  const original = useApp.getState()
  const remote = { kind: 'unit', unitId: '7f0e8a52-0000-4000-8000-00000000000b' } as const
  const sent = vi.fn(async (_session: string | null, _text: string) => true)
  const toast = vi.fn()
  function Chat({ id, locked }: { id: string | null; locked: boolean }) {
    return React.createElement(Composer2, {
      sessionId: id, disabled: locked, targetReady: useComposerReady(id),
      running: false, execConfig: { execMode: 'host', approvalMode: 'auto-edit' },
      onExecConfigChange() {}, onStop() {},
      onSend: text => sent(id, text),
    })
  }
  const renderChat = (id: string | null, locked = false) => act(async () => {
    root.render(React.createElement(Chat, { id, locked }))
  })
  const field = () => host.querySelector('textarea')!
  const button = () => host.querySelector<HTMLButtonElement>('.t2c-send')!
  const enter = () => field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  const type = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
  const connect = () => act(async () => { useApp.setState({ canDraftWhileStarting: false, connState: 'ok' }) })
  beforeEach(() => {
    sent.mockClear()
    toast.mockClear()
    useApp.setState({ desktopMode: 'managed', cfgLoaded: true, canDraftWhileStarting: true, connState: 'idle', toast, tr: key => key })
  })
  afterEach(async () => {
    await act(async () => {
      root.render(null)
      useApp.setState(original, true)
      forgetSession('A')
      resetFocusForTests()
      resetHealth()
    })
  })

  it('启动时能打字，按回车和点击只排一次，连接后发送按下时的内容，保留后来写的字', async () => {
    await renderChat('A')
    expect(field().disabled).toBe(false)
    await type('first')
    expect(useComposerDrafts.getState().A.text).toBe('first')
    expect(button().disabled).toBe(false)
    await act(async () => { enter(); button().click(); enter() })
    expect(button().getAttribute('aria-busy')).toBe('true')
    expect(sent).not.toHaveBeenCalled()
    await type('first next')
    await connect()
    await connect()
    expect(sent.mock.calls).toEqual([['A', 'first']])
    expect(shown()).toBe(' next')
  })

  it.each(['A', null])('切走再连上仍只发给原会话 %s，不清当前会话的草稿', async id => {
    setDraftField(id ?? NEW_CHAT_DRAFT, 'text', 'first')
    await renderChat(id)
    await act(async () => { button().click() })
    expect(sent).not.toHaveBeenCalled()
    await renderChat('B')
    await type('second')
    await connect()
    expect(sent.mock.calls).toEqual([[id, 'first']])
    expect(shown()).toBe('second')
    expect(useComposerDrafts.getState()[id ?? NEW_CHAT_DRAFT]).toBeUndefined()
  })

  it('主页排队后切到聊天页，两个入口仍只发一条新消息', async () => {
    await act(async () => {
      root.render(React.createElement(NewChatComposer, {
        onDispatch: text => sent(null, text), onInputModeChange() {},
      }))
    })
    expect(field().disabled).toBe(false)
    await type('from home')
    await act(async () => { enter() })
    await renderChat(null)
    expect(shown()).toBe('from home')
    await act(async () => { enter() })
    expect(sent).not.toHaveBeenCalled()
    await connect()
    expect(sent.mock.calls).toEqual([[null, 'from home']])
  })

  it('两个会话可以各等一条，某一条被拒不影响另一条', async () => {
    sent.mockImplementationOnce(async () => false)
    for (const id of ['A', 'B']) {
      await renderChat(id)
      await type(id)
      await act(async () => { enter(); enter() })
    }
    expect(sent).not.toHaveBeenCalled()
    await connect()
    expect(sent.mock.calls).toEqual([['A', 'A'], ['B', 'B']])
    expect(shown()).toBe('')
    await renderChat('A')
    expect(shown()).toBe('A')
  })

  it('等待时追加的长粘贴和引用留给下一条', async () => {
    await renderChat('A')
    await type('first')
    await act(async () => { enter() })
    await act(async () => {
      setDraftField('A', 'pastes', ['next'])
      setDraftField('A', 'refChips', [{ kind: 'note', name: 'Notes', token: '[[Notes]]' }])
    })
    await connect()
    expect(sent.mock.calls).toEqual([['A', 'first']])
    expect(useComposerDrafts.getState().A?.pastes).toEqual(['next'])
    expect(useComposerDrafts.getState().A?.refChips.map(chip => chip.name)).toEqual(['Notes'])
  })

  it('新会话没建成，草稿也不会移进等待期间打开的会话', async () => {
    sent.mockResolvedValueOnce(false)
    await renderChat(null)
    await type('first')
    await act(async () => { button().click() })
    await renderChat('B')
    await connect()
    expect(sent.mock.calls).toEqual([[null, 'first']])
    expect(shown()).toBe('')
    expect(useComposerDrafts.getState()[NEW_CHAT_DRAFT]?.text).toBe('first')
  })

  it('关掉输入框再打开也共用一次发送，等待回执时继续防重', async () => {
    let finish!: (accepted: boolean) => void
    sent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    setDraftField('A', 'text', 'pending')
    await renderChat('A')
    await act(async () => { button().click() })
    await act(async () => root.render(null))
    await renderChat('A')
    await act(async () => { enter() })
    await connect()
    await act(async () => { enter() })
    expect(sent).toHaveBeenCalledTimes(1)
    await act(async () => { finish(false) })
    expect(shown()).toBe('pending')
    expect(button().disabled).toBe(false)
  })

  it('启动失败后保留原草稿并提示，后续重连不补发，手动发送仍可用', async () => {
    await renderChat(null)
    await type('keep')
    await act(async () => { button().click() })
    await act(async () => { useApp.setState({ canDraftWhileStarting: false, connState: 'err' }) })
    expect(shown()).toBe('keep')
    expect(field().disabled).toBe(true)
    expect(toast).toHaveBeenCalledWith('engine.home.failed', true)
    await connect()
    expect(sent).not.toHaveBeenCalled()
    await act(async () => { button().click() })
    expect(sent.mock.calls).toEqual([[null, 'keep']])
  })

  it('排队后重写了输入框，启动失败仍保留待发原文和新输入', async () => {
    await renderChat('A')
    await type('first')
    await act(async () => { enter() })
    await type('second')
    await renderChat('B')
    await type('other')
    await act(async () => { useApp.setState({ canDraftWhileStarting: false, connState: 'err' }) })
    expect(shown()).toBe('other')
    await renderChat('A')
    expect(shown()).toBe('first\n\nsecond')
    await connect()
    expect(sent).not.toHaveBeenCalled()
  })

  it('切换到另一台设备后即使连接成功也不发送本机草稿', async () => {
    await renderChat(null)
    await type('local')
    await act(async () => { enter() })
    await act(async () => { useEngineFocus.setState({ ref: remote }) })
    await connect()
    expect(sent).not.toHaveBeenCalled()
    expect(shown()).toBe('local')
    expect(button().getAttribute('aria-busy')).toBeNull()
  })

  it('等待时会话改绑到另一台设备，保留原文且不补发', async () => {
    await renderChat('A')
    await type('local')
    await act(async () => { enter() })
    await act(async () => { bindSession('A', remote) })
    await connect()
    expect(sent).not.toHaveBeenCalled()
    expect(shown()).toBe('local')
  })

  it.each(['gone', 'engine-auth'] as const)('设备状态为 %s 时仍锁住输入和发送', async state => {
    bindSession('A', remote)
    noteHealth(`unit:${remote.unitId}`, state === 'gone' ? { state } : { state, since: 1 })
    setDraftField('A', 'text', 'locked')
    await renderChat('A')
    expect(field().disabled).toBe(true)
    expect(button().disabled).toBe(true)
  })

  it('只读、外部引擎和非启动的空闲状态都不放行', async () => {
    await renderChat('A', true)
    expect(field().disabled).toBe(true)
    await act(async () => { useApp.setState({ desktopMode: 'external' }) })
    await renderChat(null)
    expect(field().disabled).toBe(true)
    await act(async () => { useApp.setState({ desktopMode: 'managed', canDraftWhileStarting: false }) })
    expect(field().disabled).toBe(true)
    await connect()
    expect(field().disabled).toBe(false)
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
