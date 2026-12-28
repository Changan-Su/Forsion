import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { markUserGesture } from '@lcl/engine/userGesture'
import { holdNativeSheetUp } from '@lcl/engine/nativeSheet'
import { PHONE, eventLevel, notifyApp, openOsNotice, resetNotificationThrottle, useNotifications, withdrawOsNotice } from './notificationStore'

const reset = (): void => {
  useNotifications.getState().setBanner(false)
  useNotifications.getState().dismissAll()
  resetNotificationThrottle()
  useNotifications.setState({ prefs: { enabled: true, osEnabled: true, events: {} }, paused: false })
}

beforeEach(() => {
  vi.useFakeTimers()
  reset()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('notificationStore', () => {
  it('an explicit non-sticky error expires, and a settled success clears inherited stickiness', () => {
    notifyApp({ text: 'temporary error', level: 'error', sticky: false, dedupeKey: 'temp' })
    const id = notifyApp({ text: 'failed', level: 'error', dedupeKey: 'operation' })
    notifyApp({ text: 'recovered', level: 'success', settle: true, dedupeKey: 'operation' })
    expect(useNotifications.getState().items.find((n) => n.id === id)?.sticky).toBe(false)
    vi.advanceTimersByTime(12_000)
    expect(useNotifications.getState().items).toHaveLength(0)
  })
  it('手机上把浏览器的原话 Failed to fetch 换成一句人话(单独出现 / 拼在别的话后面);桌面不换', () => {
    vi.stubGlobal('window', { tangu: { mobile: true } })
    try {
      notifyApp({ text: 'TypeError: Failed to fetch', level: 'error' })
      notifyApp({ text: '保存失败：Failed to fetch', level: 'error' })
      notifyApp({ text: 'Fetch failed for another reason', level: 'error' })
      expect(useNotifications.getState().items.map((n) => n.text)).toEqual(['网络不可用，请稍后再试', '保存失败：网络不可用，请稍后再试', 'Fetch failed for another reason'])
    } finally { vi.unstubAllGlobals() }
    reset()
    vi.stubGlobal('window', { tangu: {} })
    try {
      notifyApp({ text: 'Failed to fetch', level: 'error' })
      expect(useNotifications.getState().items.map((n) => n.text)).toEqual(['Failed to fetch'])
    } finally { vi.unstubAllGlobals() }
  })

  it('iOS 的断网原话同样换掉;Download failed 这类自己的话不动', () => {
    vi.stubGlobal('window', { tangu: { mobile: true } })
    try {
      for (const text of ['TypeError: Load failed', 'The network connection was lost.', 'Download failed', 'image load failed']) notifyApp({ text, level: 'error' })
      expect(useNotifications.getState().items.map((n) => n.text)).toEqual(['网络不可用，请稍后再试', '网络不可用，请稍后再试', 'Download failed', 'image load failed'])
    } finally { vi.unstubAllGlobals() }
  })

  it('info 自动消失,error 常驻', () => {
    notifyApp({ text: 'hi', level: 'info' })
    notifyApp({ text: 'boom', level: 'error' })
    expect(useNotifications.getState().items).toHaveLength(2)
    vi.advanceTimersByTime(10_000)
    const left = useNotifications.getState().items
    expect(left).toHaveLength(1)
    expect(left[0].level).toBe('error')
  })

  it('操作回执(receipt)不受总开关 / 事件开关过滤,也不跟发系统通知(Codex 第一轮 C-2)', () => {
    const os = vi.fn()
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => false })
    try {
      useNotifications.getState().setEnabled(false)
      useNotifications.setState((s) => ({ prefs: { ...s.prefs, events: { 'workspace.layout': false } } }))
      expect(notifyApp({ text: 'plain', event: 'workspace.layout' })).toBeNull()
      const id = notifyApp({ text: 'restored', event: 'workspace.layout', receipt: true, action: { label: 'Undo', run: () => {} } })
      expect(id).not.toBeNull()
      expect(useNotifications.getState().items.map((n) => n.text)).toEqual(['restored'])
      expect(os).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals() }
  })

  it('Windows 上窗口没抢到前台时页面仍说有焦点:外壳说不在前台,就照后台发系统通知', () => {
    const notify = vi.fn(), inForeground = vi.fn(() => false)
    vi.stubGlobal('window', { tangu: { notify, inForeground } })
    vi.stubGlobal('document', { hasFocus: () => true, visibilityState: 'visible' })
    try {
      notifyApp({ text: '在等你批准', event: 'agent.waiting' })
      expect(notify).toHaveBeenCalledTimes(1)
      inForeground.mockReturnValue(true)
      notifyApp({ text: '又一条', event: 'agent.waiting' })
      expect(notify).toHaveBeenCalledTimes(1)
    } finally { vi.unstubAllGlobals() }
  })

  it('系统通知点了去哪(os):卡收了照样能点,只跑一次;settle 换字不重发、不出 ×N;收走后点了没反应', () => {
    const notify = vi.fn(), closeNotice = vi.fn(), open = vi.fn()
    vi.stubGlobal('window', { tangu: { notify, closeNotice } })
    vi.stubGlobal('document', { hasFocus: () => false })
    try {
      const card = { event: 'agent.waiting', title: '整理访谈录音', dedupeKey: 'wait:s1', durationMs: 8000 }
      const id = notifyApp({ ...card, text: '在等你批准', os: { id: 'wait:s1', open } })!
      expect(notify).toHaveBeenCalledWith('整理访谈录音', '在等你批准', { event: 'agent.waiting', id: 'wait:s1' })
      notifyApp({ ...card, text: '有 2 项在等你', settle: true })
      expect(notify).toHaveBeenCalledTimes(1)
      expect(useNotifications.getState().items).toMatchObject([{ id, count: 1, text: '有 2 项在等你' }])
      vi.advanceTimersByTime(8000)
      expect(useNotifications.getState().items).toEqual([])
      openOsNotice('wait:s1'); openOsNotice('wait:s1')
      expect(open).toHaveBeenCalledTimes(1)
      notifyApp({ ...card, text: '在等你批准', os: { id: 'wait:s1', open } })
      withdrawOsNotice('wait:s1'); openOsNotice('wait:s1')
      expect(closeNotice).toHaveBeenCalledWith('wait:s1')
      expect(open).toHaveBeenCalledTimes(1)
    } finally { vi.unstubAllGlobals() }
  })

  it('总开关关闭 → 静默;force 穿透(测试通知)', () => {
    useNotifications.getState().setEnabled(false)
    expect(notifyApp({ text: 'a' })).toBeNull()
    expect(notifyApp({ text: 'b', force: true })).not.toBeNull()
    expect(useNotifications.getState().items).toHaveLength(1)
  })

  it('事件开关:显式关闭的事件不弹,重开后弹', () => {
    useNotifications.getState().setEventOn('sync.done', false)
    expect(notifyApp({ text: 'done', event: 'sync.done' })).toBeNull()
    useNotifications.getState().setEventOn('sync.done', true)
    expect(notifyApp({ text: 'done', event: 'sync.done' })).not.toBeNull()
  })

  it('三档:关 = 不弹;应用内 = 只弹卡片不跟发系统通知;系统通知 = 窗口在后台时跟发', () => {
    const os = vi.fn()
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => false, visibilityState: 'visible' })
    try {
      const { setEventLevel } = useNotifications.getState()
      setEventLevel('sync.done', 'off')
      expect(notifyApp({ text: 'a', event: 'sync.done' })).toBeNull()
      setEventLevel('sync.done', 'app')
      expect(notifyApp({ text: 'b', event: 'sync.done' })).not.toBeNull()
      expect(os).not.toHaveBeenCalled()
      setEventLevel('sync.done', 'os')
      notifyApp({ text: 'c', event: 'sync.done' })
      expect(os).toHaveBeenCalledTimes(1)
      // 旧开关同步写:老版本读回来 off = false、其余 true
      expect(useNotifications.getState().prefs.events['sync.done']).toBe(true)
      setEventLevel('sync.done', 'off')
      expect(useNotifications.getState().prefs.events['sync.done']).toBe(false)
    } finally { vi.unstubAllGlobals() }
  })

  it('改档对排着的卡也立刻生效:系统档排队的卡改成应用内后,退到后台不再补发系统通知', () => {
    const os = vi.fn()
    vi.stubGlobal('window', { tangu: { notify: os } })
    const doc = { focus: true }
    vi.stubGlobal('document', { hasFocus: () => doc.focus, visibilityState: 'visible' })
    try {
      useNotifications.getState().setBanner(true)
      notifyApp({ text: 'first', event: 'sync.done' })
      notifyApp({ text: 'queued', event: 'sync.done' }) // 手机横幅一次一条,这张排着、欠着系统通知
      useNotifications.getState().setEventLevel('sync.done', 'app')
      doc.focus = false
      useNotifications.getState().visibilityChanged()
      vi.advanceTimersByTime(20_000)
      expect(os).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals() }
  })

  it('同 key 的回执换上去时,旧卡欠的系统通知作废(不会把回执内容补发出去)', () => {
    const os = vi.fn()
    vi.stubGlobal('window', { tangu: { notify: os } })
    const doc = { focus: true }
    vi.stubGlobal('document', { hasFocus: () => doc.focus, visibilityState: 'visible' })
    try {
      useNotifications.getState().setBanner(true)
      notifyApp({ text: 'first', event: 'sync.done' })
      notifyApp({ text: 'queued', event: 'sync.done', dedupeKey: 'k' })
      notifyApp({ text: 'receipt', event: 'sync.done', dedupeKey: 'k', receipt: true })
      doc.focus = false
      useNotifications.getState().visibilityChanged()
      vi.advanceTimersByTime(20_000)
      expect(os.mock.calls.map((c) => c[1])).not.toContain('receipt')
    } finally { vi.unstubAllGlobals() }
  })

  it('退回老版本后在老版本里拨过开关:两份对不上时照老开关读', () => {
    expect(eventLevel({ events: { x: false }, levels: { x: 'app' } }, 'x')).toBe('off')
    expect(eventLevel({ events: { x: true }, levels: { x: 'off' } }, 'x')).toBe('os')
    expect(eventLevel({ events: { x: true }, levels: { x: 'app' } }, 'x')).toBe('app')
  })

  it('读档位:选过的优先;只拨过旧开关的按 true → 系统通知、false → 关;都没设回落缺省(其他来信缺省关)', () => {
    expect(eventLevel({ events: { x: true }, levels: { x: 'app' } }, 'x')).toBe('app')
    expect(eventLevel({ events: { 'sync.done': true } }, 'sync.done')).toBe('os')
    expect(eventLevel({ events: { 'agent.done': false } }, 'agent.done')).toBe('off')
    expect(eventLevel({ events: {} }, 'agent.done')).toBe('os')
    expect(eventLevel({ events: {} }, 'inbox.letter')).toBe('off')
    expect(eventLevel({ events: {} }, 'plugin:any')).toBe('os')
  })

  it('插件事件默认开,可按插件关闭', () => {
    expect(notifyApp({ text: 'p', event: 'plugin:foo' })).not.toBeNull()
    useNotifications.getState().setEventOn('plugin:foo', false)
    expect(notifyApp({ text: 'p2', event: 'plugin:foo' })).toBeNull()
  })

  it('dedupeKey 合并计数并更新文案', () => {
    const a = notifyApp({ text: 'v1', dedupeKey: 'k' })
    const b = notifyApp({ text: 'v2', dedupeKey: 'k' })
    expect(b).toBe(a)
    const items = useNotifications.getState().items
    expect(items).toHaveLength(1)
    expect(items[0].text).toBe('v2')
    expect(items[0].count).toBe(2)
  })

  it('replace:同 key 的后一条整条顶掉前一条 —— 不出 ×N,标题 / 按钮 / 停留 / 常驻都换成新的,停留从顶替那一刻重算', () => {
    const run = (): void => {}
    const a = notifyApp({ text: '乙组：第一条', title: '乙组', dedupeKey: 'p', replace: true, action: { label: '打开', run }, durationMs: 8000 })
    vi.advanceTimersByTime(3000)
    const b = notifyApp({ text: '丙组：第二条', title: '丙组', dedupeKey: 'p', replace: true, action: undefined, sticky: false })
    expect(b).toBe(a) // 原地换:同一张卡,不先滑走再滑进
    const [n] = useNotifications.getState().items
    expect(n).toMatchObject({ text: '丙组：第二条', title: '丙组', count: 1, sticky: false })
    expect(n.action).toBeUndefined()
    expect(n.durationMs).toBeUndefined() // 前一条的 8 秒不沿用:这一条没按钮,按 info 缺省 5 秒
    vi.advanceTimersByTime(4900)
    expect(useNotifications.getState().items).toHaveLength(1)
    vi.advanceTimersByTime(200)
    expect(useNotifications.getState().items).toHaveLength(0)
    // 没给标题的那一条不沿用前一条的标题
    notifyApp({ text: 'x', title: '旧标题', dedupeKey: 'q', replace: true })
    notifyApp({ text: 'y', dedupeKey: 'q', replace: true })
    expect(useNotifications.getState().items[0]).toMatchObject({ text: 'y', title: undefined, count: 1 })
    // 前一条常驻、这一条不常驻:跟这一条
    notifyApp({ text: 's1', dedupeKey: 's', replace: true, sticky: true })
    notifyApp({ text: 's2', dedupeKey: 's', replace: true })
    expect(useNotifications.getState().items.find((i) => i.dedupeKey === 's')).toMatchObject({ text: 's2', sticky: false, count: 1 })
  })

  it('settle:原地换成结果,计数回 1、拿掉动作钮', () => {
    const run = (): void => {}
    const a = notifyApp({ text: '已删除', dedupeKey: 'u', action: { label: '撤销', run } })
    notifyApp({ text: '已删除', dedupeKey: 'u', action: { label: '撤销', run } })
    const b = notifyApp({ text: '已撤销', dedupeKey: 'u', action: undefined, durationMs: 1200, settle: true })
    expect(b).toBe(a)
    const [n] = useNotifications.getState().items
    expect(n).toMatchObject({ text: '已撤销', count: 1, settle: true, durationMs: 1200 })
    expect(n.action).toBeUndefined()
  })

  it('同屏上限 4 条,溢出排队,关掉顶上补位', () => {
    for (let i = 0; i < 6; i++) notifyApp({ text: `n${i}`, level: 'error' })
    let st = useNotifications.getState()
    expect(st.items.map((n) => n.text)).toEqual(['n0', 'n1', 'n2', 'n3'])
    expect(st.queue).toHaveLength(2)
    st.dismiss(st.items[0].id)
    st = useNotifications.getState()
    expect(st.items.map((n) => n.text)).toEqual(['n1', 'n2', 'n3', 'n4'])
    expect(st.queue).toHaveLength(1)
  })

  it('hover 暂停期间不消失,恢复后按剩余时间消失', () => {
    notifyApp({ text: 'hi', level: 'info' }) // 5000ms
    vi.advanceTimersByTime(3000)
    useNotifications.getState().pause()
    vi.advanceTimersByTime(60_000)
    expect(useNotifications.getState().items).toHaveLength(1)
    useNotifications.getState().resume()
    vi.advanceTimersByTime(2500) // 剩余 2000ms(≥下限 800)
    expect(useNotifications.getState().items).toHaveLength(0)
  })

  it('超长文本截断(防插件轰炸)', () => {
    notifyApp({ text: 'x'.repeat(2000) })
    expect(useNotifications.getState().items[0].text).toHaveLength(500)
  })

  it('durationMs 覆盖 level 缺省停留(撤销提示留够 8 秒),补位与去重重置都沿用它', () => {
    notifyApp({ text: 'undo', level: 'info', durationMs: 8000, dedupeKey: 'k' })
    vi.advanceTimersByTime(6000) // info 缺省 5000 早该走了
    expect(useNotifications.getState().items).toHaveLength(1)
    notifyApp({ text: 'undo again', level: 'info', dedupeKey: 'k' }) // 去重重置停留:仍按 8000
    vi.advanceTimersByTime(7000)
    expect(useNotifications.getState().items).toHaveLength(1)
    vi.advanceTimersByTime(1500)
    expect(useNotifications.getState().items).toHaveLength(0)
  })

  it('系统通知:页面看不见也算在后台(安卓 WebView 退后台仍报有焦点);桥收到这是哪类事件', () => {
    const osNotify = vi.fn()
    vi.stubGlobal('window', { tangu: { notify: osNotify } })
    try {
      vi.stubGlobal('document', { hasFocus: () => true, visibilityState: 'visible' })
      notifyApp({ text: 'seen', event: 'inbox.message' })
      expect(osNotify).not.toHaveBeenCalled()
      vi.stubGlobal('document', { hasFocus: () => true, visibilityState: 'hidden' })
      notifyApp({ text: 'unseen', title: 'Inbox', event: 'inbox.message' })
      notifyApp({ text: 'untyped' })
      expect(osNotify.mock.calls).toEqual([['Inbox', 'unseen', { event: 'inbox.message' }], ['Forsion', 'untyped', { event: 'system.generic' }]])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('replace 顶替也跟发系统通知(在后台时上一张还停着又来一件,照样有横幅;排队中的那张被顶替也算);宿主自己的合并不重发;门控一条不少', () => {
    const os = vi.fn()
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => true, visibilityState: 'hidden' }) // 安卓退到后台:有焦点、看不见
    try {
      const key = 'plugin:biz:phone'
      notifyApp({ text: '乙组：第一条', title: '乙组', event: 'plugin:biz', sourceLabel: '商业版', dedupeKey: key, replace: true })
      notifyApp({ text: '丙组：第二条', event: 'plugin:biz', sourceLabel: '商业版', dedupeKey: key, replace: true })
      expect(useNotifications.getState().items).toHaveLength(1)
      // 不急的卡不把 key 交给原生:照旧每个来源一条(宿主不少键是逐条的,带上就一条消息一条系统通知)
      expect(os.mock.calls).toEqual([['乙组', '乙组：第一条', { event: 'plugin:biz' }], ['商业版', '丙组：第二条', { event: 'plugin:biz' }]])
      // 排队中的那张:先占满同屏 4 条,第 5 条进队列,再顶替它
      for (const k of ['a', 'b', 'c']) notifyApp({ text: k, dedupeKey: `x:${k}` })
      notifyApp({ text: '排队的', dedupeKey: 'plugin:biz:queued', replace: true })
      expect(useNotifications.getState().queue.map((n) => n.text)).toEqual(['排队的'])
      os.mockClear()
      notifyApp({ text: '顶替排队的', title: 'Q', dedupeKey: 'plugin:biz:queued', replace: true })
      expect(useNotifications.getState().queue.map((n) => n.text)).toEqual(['顶替排队的'])
      expect(os.mock.calls).toEqual([['Q', '顶替排队的', { event: 'system.generic' }]])
      // 宿主自己的去重合并(不带 replace):计数,不重发
      useNotifications.getState().dismissAll()
      os.mockClear()
      notifyApp({ text: '同步失败', dedupeKey: 'sync.error:x' })
      notifyApp({ text: '同步失败', dedupeKey: 'sync.error:x' })
      expect(useNotifications.getState().items[0].count).toBe(2)
      expect(os).toHaveBeenCalledTimes(1)
      // 门控:前台(有焦点且看得见)不发 —— 日历「已完成 · 撤销」、行内补全的开关提示这类带 key 的前台即时反馈靠的就是这一条
      os.mockClear()
      vi.stubGlobal('document', { hasFocus: () => true, visibilityState: 'visible' })
      notifyApp({ text: '已完成', event: 'plugin:cal', dedupeKey: 'plugin:cal:todo-completed', replace: true })
      notifyApp({ text: '又完成一个', event: 'plugin:cal', dedupeKey: 'plugin:cal:todo-completed', replace: true })
      expect(os).not.toHaveBeenCalled()
      // inAppOnly / receipt / 系统通知开关关了:顶替时也不发
      vi.stubGlobal('document', { hasFocus: () => false, visibilityState: 'visible' })
      notifyApp({ text: 'i', dedupeKey: 'plugin:cal:todo-completed', replace: true, inAppOnly: true })
      notifyApp({ text: 'r', dedupeKey: 'plugin:cal:todo-completed', replace: true, receipt: true })
      useNotifications.getState().setOsEnabled(false)
      notifyApp({ text: 'o', dedupeKey: 'plugin:cal:todo-completed', replace: true })
      expect(os).not.toHaveBeenCalled()
      // 事件开关关了:整条不弹,也就不顶替、不发
      useNotifications.setState((s) => ({ prefs: { ...s.prefs, osEnabled: true, events: { 'plugin:cal': false } } }))
      expect(notifyApp({ text: 'muted', event: 'plugin:cal', dedupeKey: 'plugin:cal:todo-completed', replace: true })).toBeNull()
      expect(useNotifications.getState().items.find((n) => n.dedupeKey === 'plugin:cal:todo-completed')?.text).toBe('o')
      expect(os).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('系统通知只给有人在等的(urgent)卡带 key:审批按「来源 + key」各占一条;不急的带 key 也按来源一条(负对照:都带 / 都不带 → 这里红)', () => {
    const os = vi.fn()
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => true, visibilityState: 'hidden' })
    try {
      notifyApp({ text: 'approve 7', event: 'plugin:demo', dedupeKey: 'demo:approval:7', replace: true, urgent: true })
      notifyApp({ text: 'approve 8', event: 'plugin:demo', dedupeKey: 'demo:approval:8', replace: true, urgent: true })
      notifyApp({ text: 'waiting', event: 'plugin:demo', urgent: true }) // 有人在等、没有 key:按来源
      notifyApp({ text: 'merged', event: 'plugin:demo', dedupeKey: 'demo:merged', replace: true })
      // 宿主逐条的键(Agent 私聊带最新一条消息的时刻):每条各带 key 的话,一条消息一条系统通知
      for (const sig of [100, 200]) notifyApp({ text: 'dm', event: 'dm.message', dedupeKey: `dm:s1:${sig}` })
      expect(os.mock.calls.map((c) => c[2])).toEqual([
        { event: 'plugin:demo', key: 'demo:approval:7' },
        { event: 'plugin:demo', key: 'demo:approval:8' },
        { event: 'plugin:demo' },
        { event: 'plugin:demo' },
        { event: 'dm.message' },
        { event: 'dm.message' },
      ])
    } finally { vi.unstubAllGlobals() }
  })

  it('inAppOnly:窗口无焦点也不跟发系统通知;缺省照发', () => {
    const osNotify = vi.fn()
    // node 环境:没有 window / document,按需桩(store 用 typeof document 判定有无 DOM)。
    vi.stubGlobal('window', { tangu: { notify: osNotify } })
    vi.stubGlobal('document', { hasFocus: () => false })
    try {
      notifyApp({ text: 'restored', inAppOnly: true })
      expect(osNotify).not.toHaveBeenCalled()
      expect(useNotifications.getState().items).toHaveLength(1)
      notifyApp({ text: 'plain' })
      expect(osNotify).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

// 手机横幅(窄屏手机壳):方案页「我替你定的细节」那张表逐条一例。负对照见各例注释。
describe('手机横幅模式(banner)', () => {
  const st = () => useNotifications.getState()
  const shown = () => st().items.map((n) => n.text)
  beforeEach(() => { st().setBanner(true) })

  it('停留:5 秒;撤销回执 8 秒;读屏开着 10 秒;sticky / error 一直留着(桌面的 durationMs、success 3.2 秒都不看)', () => {
    notifyApp({ text: 'plain', level: 'success', durationMs: 8000 }) // 插件带按钮时宿主给的 8000:手机上不算撤销
    vi.advanceTimersByTime(4999)
    expect(shown()).toEqual(['plain'])
    vi.advanceTimersByTime(1)
    expect(shown()).toEqual([])
    vi.advanceTimersByTime(300)
    notifyApp({ text: 'undo', undo: true, event: 'plugin:cal' })
    vi.advanceTimersByTime(7999)
    expect(shown()).toEqual(['undo'])
    vi.advanceTimersByTime(1)
    expect(shown()).toEqual([])
    vi.advanceTimersByTime(300)
    // 宿主自己的回执(receipt + action)视同撤销
    notifyApp({ text: 'receipt', receipt: true, action: { label: 'Undo', run() {} } })
    vi.advanceTimersByTime(5000)
    expect(shown()).toEqual(['receipt'])
    vi.advanceTimersByTime(3000)
    expect(shown()).toEqual([])
    vi.advanceTimersByTime(300)
    vi.stubGlobal('document', { documentElement: { hasAttribute: (a: string) => a === 'data-reader' }, hasFocus: () => true, visibilityState: 'visible' })
    try {
      notifyApp({ text: 'reader', event: 'plugin:x' })
      vi.advanceTimersByTime(9999)
      expect(shown()).toEqual(['reader'])
      vi.advanceTimersByTime(1)
      expect(shown()).toEqual([])
    } finally { vi.unstubAllGlobals() }
    vi.advanceTimersByTime(300)
    notifyApp({ text: 'boom', level: 'error' })
    vi.advanceTimersByTime(600_000)
    expect(shown()).toEqual(['boom'])
  })

  it('一次一条,其余排队(先来后到;有人在等的排到不急的前面);前一条走后 300ms 才出下一条', () => {
    notifyApp({ text: 'a', event: 'plugin:a' })
    notifyApp({ text: 'b', event: 'plugin:b' })
    notifyApp({ text: 'c', event: 'plugin:c' })
    notifyApp({ text: 'wait', event: 'plugin:d', urgent: true })
    expect(shown()).toEqual(['a'])
    expect(st().queue.map((n) => n.text)).toEqual(['wait', 'b', 'c'])
    vi.advanceTimersByTime(5000)
    expect(shown()).toEqual([])
    vi.advanceTimersByTime(299)
    expect(shown()).toEqual([])
    vi.advanceTimersByTime(1)
    expect(shown()).toEqual(['wait'])
    // 屏上空着、但还在间隔里:新来的也等间隔
    st().dismiss(st().items[0].id, 'action')
    notifyApp({ text: 'late', event: 'plugin:e' })
    expect(shown()).toEqual([])
    vi.advanceTimersByTime(300)
    expect(shown()).toEqual(['b'])
  })

  it('同一个键:直接换文案和按钮,不出 ×N,停留从第一次出现起算、不顺延(负对照:按桌面重新计时 → 第 5 秒还在)', () => {
    const run1 = vi.fn(), run2 = vi.fn()
    const id = notifyApp({ text: '(1) 张三', dedupeKey: 'plugin:biz:phone', replace: true, event: 'plugin:biz', action: { label: '打开', run: run1 } })
    vi.advanceTimersByTime(3000)
    expect(notifyApp({ text: '(2) 张三', dedupeKey: 'plugin:biz:phone', replace: true, event: 'plugin:biz', action: { label: '打开', run: run2 } })).toBe(id)
    // 宿主自己的去重(不带 replace)在手机上也不出 ×N
    notifyApp({ text: '(3) 张三', dedupeKey: 'plugin:biz:phone', event: 'plugin:biz' })
    expect(st().items[0]).toMatchObject({ text: '(3) 张三', count: 1 })
    st().activate(id!)
    expect(run2).toHaveBeenCalledTimes(1)
    expect(run1).not.toHaveBeenCalled()
    // activate 收起了它;再来一遍看计时
    vi.advanceTimersByTime(300 + 30_000)
    notifyApp({ text: 'x1', dedupeKey: 'k', event: 'plugin:k' })
    vi.advanceTimersByTime(4000)
    notifyApp({ text: 'x2', dedupeKey: 'k', event: 'plugin:k' })
    vi.advanceTimersByTime(999)
    expect(shown()).toEqual(['x2'])
    vi.advanceTimersByTime(1)
    expect(shown(), '同 key 换了内容,停留被往后顺延了').toEqual([])
  })

  it('同一个键:剩下不足 800ms 也露够 800ms;撤销回执与收尾(settle)重新计时', () => {
    notifyApp({ text: 'x1', dedupeKey: 'k', event: 'plugin:k' })
    vi.advanceTimersByTime(4900)
    notifyApp({ text: 'x2', dedupeKey: 'k', event: 'plugin:k' })
    vi.advanceTimersByTime(799)
    expect(shown()).toEqual(['x2'])
    vi.advanceTimersByTime(1)
    expect(shown()).toEqual([])
    vi.advanceTimersByTime(300)
    // 日历连删两次:第二个「撤销」是新的退路,重新给满 8 秒
    notifyApp({ text: '已删除 A', dedupeKey: 'plugin:cal:undo', replace: true, undo: true, event: 'plugin:cal', action: { label: '撤销', run() {} } })
    vi.advanceTimersByTime(6000)
    notifyApp({ text: '已删除 B', dedupeKey: 'plugin:cal:undo', replace: true, undo: true, event: 'plugin:cal', action: { label: '撤销', run() {} } })
    vi.advanceTimersByTime(7999)
    expect(shown()).toEqual(['已删除 B'])
    // 点了撤销 → 「已撤销」按调用方给的 1.2 秒
    notifyApp({ text: '已撤销', dedupeKey: 'plugin:cal:undo', action: undefined, durationMs: 1200, settle: true, event: 'plugin:cal' })
    vi.advanceTimersByTime(1199)
    expect(shown()).toEqual(['已撤销'])
    vi.advanceTimersByTime(1)
    expect(shown()).toEqual([])
  })

  it('节流:同一来源到点走后 30 秒内不出卡(插件照常调、不报错),别的来源不受影响;过了 30 秒照常', () => {
    notifyApp({ text: 'm1', event: 'plugin:biz' })
    vi.advanceTimersByTime(5000 + 300)
    expect(notifyApp({ text: 'm2', event: 'plugin:biz' })).toBeNull()
    expect(shown()).toEqual([])
    expect(notifyApp({ text: 'other', event: 'plugin:cal' })).not.toBeNull()
    expect(shown()).toEqual(['other'])
    st().dismiss(st().items[0].id, 'timeout')
    vi.advanceTimersByTime(35_000 - 5300 - 1) // m1 在第 5 秒走:冷却到第 35 秒
    expect(notifyApp({ text: 'm3', event: 'plugin:biz' })).toBeNull()
    vi.advanceTimersByTime(1)
    expect(notifyApp({ text: 'm4', event: 'plugin:biz' })).not.toBeNull()
    vi.advanceTimersByTime(300)
    expect(shown()).toEqual(['m4'])
  })

  it('节流:用户自己收的(上滑 / 点 ×)冷却 2 分钟;点了动作 30 秒;程序自己撤的不算', () => {
    const id = notifyApp({ text: 'm1', event: 'plugin:biz' })!
    st().dismiss(id, 'user')
    vi.advanceTimersByTime(119_999)
    expect(notifyApp({ text: 'm2', event: 'plugin:biz' })).toBeNull()
    vi.advanceTimersByTime(1)
    const id2 = notifyApp({ text: 'm3', event: 'plugin:biz', action: { label: 'Open', run() {} } })!
    vi.advanceTimersByTime(300)
    st().activate(id2)
    vi.advanceTimersByTime(29_999)
    expect(notifyApp({ text: 'm4', event: 'plugin:biz' })).toBeNull()
    vi.advanceTimersByTime(1)
    const id3 = notifyApp({ text: 'm5', event: 'plugin:biz' })!
    vi.advanceTimersByTime(300)
    st().dismiss(id3) // 程序自己撤
    vi.advanceTimersByTime(300)
    expect(notifyApp({ text: 'm6', event: 'plugin:biz' })).not.toBeNull()
  })

  it('节流管不着:sticky / error / urgent / 撤销 / 回执 / 宿主即时反馈(system.generic);它们收起也不开始冷却', () => {
    const id = notifyApp({ text: 'm1', event: 'plugin:biz' })!
    st().dismiss(id, 'user')
    for (const input of [
      { text: 'sticky', sticky: true }, { text: 'err', level: 'error' as const }, { text: 'approve', urgent: true },
      { text: 'undo', undo: true }, { text: 'receipt', receipt: true, action: { label: 'U', run() {} } },
    ]) {
      expect(notifyApp({ event: 'plugin:biz', ...input }), input.text).not.toBeNull()
    }
    expect(notifyApp({ text: 'copied' })).not.toBeNull() // system.generic
    // urgent 那张收起后,别的来源 / 同来源的冷却不因它延长
    useNotifications.getState().dismissAll()
    resetNotificationThrottle()
    const u = notifyApp({ text: 'approve', urgent: true, event: 'plugin:biz' })!
    st().dismiss(u, 'user')
    vi.advanceTimersByTime(300)
    expect(notifyApp({ text: 'next', event: 'plugin:biz' })).not.toBeNull()
  })

  it('被节流的那一条照样跟发系统通知(App 在后台的横幅不受节流;负对照:把 sendOs 挪到节流之后 → 这里红)', () => {
    const os = vi.fn()
    let hidden = false
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      const id = notifyApp({ text: 'm1', event: 'plugin:biz', sourceLabel: '商业版' })!
      st().dismiss(id, 'timeout') // 在前台到点走:冷却 30 秒
      hidden = true
      st().visibilityChanged()
      expect(notifyApp({ text: 'm2', event: 'plugin:biz', sourceLabel: '商业版' })).toBeNull()
      expect(os.mock.calls.map((c) => c[1])).toEqual(['m2'])
    } finally { vi.unstubAllGlobals() }
  })

  it('排队中的同来源卡:前一张走后进入冷却,它被丢下(不在 30 秒里再弹一次)', () => {
    notifyApp({ text: 'b1', event: 'plugin:biz', dedupeKey: 'plugin:biz:conv-1', replace: true })
    notifyApp({ text: 'b2', event: 'plugin:biz', dedupeKey: 'plugin:biz:conv-2', replace: true })
    notifyApp({ text: 'c1', event: 'plugin:cal' })
    vi.advanceTimersByTime(5000 + 300)
    expect(shown()).toEqual(['c1'])
    expect(st().queue).toHaveLength(0)
  })

  it('常驻那张让一让:新来的先上,新来的走了它再回来(不然一张常驻把后面的全堵住)', () => {
    notifyApp({ text: 'reminder', sticky: true, event: 'note.reminder' })
    notifyApp({ text: 'msg', event: 'plugin:biz' })
    expect(shown()).toEqual([])
    vi.advanceTimersByTime(300)
    expect(shown()).toEqual(['msg'])
    vi.advanceTimersByTime(5000 + 300)
    expect(shown()).toEqual(['reminder'])
  })

  it('常驻让位的间隔里又来一条:新来的都走完了常驻才回来(负对照:按先来后到 → 第三条永远出不来)', () => {
    notifyApp({ text: 'reminder', sticky: true, event: 'note.reminder' })
    notifyApp({ text: 'msg', event: 'plugin:biz' })
    notifyApp({ text: 'later', event: 'plugin:cal' }) // 300ms 间隔里到的
    vi.advanceTimersByTime(300)
    expect(shown()).toEqual(['msg'])
    vi.advanceTimersByTime(5000 + 300)
    expect(shown()).toEqual(['later'])
    vi.advanceTimersByTime(5000 + 300)
    expect(shown()).toEqual(['reminder'])
    expect(st().queue).toHaveLength(0)
  })

  it('常驻卡的动作自己弹了一条(重试 → 进度):常驻那张照样收掉、onClose 一次,不在新的走后又回来', () => {
    const closed = vi.fn()
    const id = notifyApp({ text: 'failed', level: 'error', event: 'plugin:sync', onClose: closed,
      action: { label: 'retry', run: () => { notifyApp({ text: 'retrying', event: 'plugin:sync2' }) } } })!
    st().activate(id)
    expect(closed).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(300)
    expect(shown()).toEqual(['retrying'])
    vi.advanceTimersByTime(5000 + 300)
    expect(shown()).toEqual([])
    expect(st().queue).toHaveLength(0)
  })

  it('排着队时 App 退到后台:排着的卡在退到后台那一刻补发系统通知(来时在前台没发),不重发;回到前台照队列出,一张不丢', () => {
    const os = vi.fn()
    let hidden = false
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => !hidden, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      const aClosed = vi.fn(), bClosed = vi.fn()
      notifyApp({ text: 'a', event: 'plugin:biz' })
      notifyApp({ text: 'b same source', event: 'plugin:biz', onClose: bClosed })
      notifyApp({ text: 'c other', event: 'plugin:cal' })
      notifyApp({ text: 'quiet', event: 'plugin:x', inAppOnly: true, onClose: aClosed })
      expect(os).not.toHaveBeenCalled() // 在前台:卡片就是提醒
      hidden = true
      // 退到后台:屏上的 a 撤回队首、停表(第五轮;它在前台上过屏,不补发);排着的 b、c 在后台不会上屏 → 现在补发;quiet 是应用内回执,不发
      st().visibilityChanged()
      expect(os.mock.calls.map((c) => c[1])).toEqual(['b same source', 'c other'])
      expect(shown()).toEqual([])
      vi.advanceTimersByTime(5000 + 300) // 在后台:a 不到点走,后面的也不上屏
      expect(st().queue.map((n) => n.text)).toEqual(['a', 'b same source', 'c other', 'quiet'])
      st().visibilityChanged() // 还在后台:不再补发
      expect(os).toHaveBeenCalledTimes(2)
      hidden = false
      // 回到前台:照队列出,不按「系统通知响过、早该走了」丢 —— 系统通知可能根本没出(没权限 / 关了渠道,桥照样回成功),
      // 手机外壳回到前台还会把它清掉(Codex 评审 P1;负对照:按停留丢 → 这里红)
      st().visibilityChanged()
      expect(bClosed).not.toHaveBeenCalled()
      expect(aClosed).not.toHaveBeenCalled()
      vi.advanceTimersByTime(300)
      expect(shown(), '撤下的 a 先回来').toEqual(['a'])
      vi.advanceTimersByTime(4999)
      expect(shown(), 'a 重新停满 5 秒').toEqual(['a'])
      vi.advanceTimersByTime(1 + 300)
      expect(shown(), 'b 带 onClose、不受节流:a 走后照出').toEqual(['b same source'])
      notifyApp({ text: 'd', event: 'plugin:d' }) // 回到前台再来的:不发
      expect(os).toHaveBeenCalledTimes(2)
      expect(st().queue.map((n) => n.text)).toEqual(['c other', 'quiet', 'd'])
    } finally { vi.unstubAllGlobals() }
  })

  it('用户在前台看到过的卡不补发:常驻让位后在后台回屏、宽屏的卡收窄后在后台轮到,都不发系统通知', () => {
    const os = vi.fn()
    let hidden = false
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => !hidden, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      notifyApp({ text: 'reminder', sticky: true, event: 'note.reminder' })
      notifyApp({ text: 'msg', event: 'plugin:biz' })
      vi.advanceTimersByTime(300)
      expect(shown()).toEqual(['msg'])
      hidden = true
      st().visibilityChanged()
      vi.advanceTimersByTime(5000 + 300)
      expect(os, '常驻那张用户看过了,退到后台不该再发').not.toHaveBeenCalled()
      hidden = false
      st().visibilityChanged()
      vi.advanceTimersByTime(300)
      expect(shown(), '退到后台时撤下的 msg 先回来(第五轮)').toEqual(['msg'])
      vi.advanceTimersByTime(5000 + 300)
      expect(shown(), '常驻的不会「早该走了」,回到前台照出').toEqual(['reminder'])
      st().dismissAll()
      st().setBanner(false)
      notifyApp({ text: 'w1', event: 'plugin:w1' })
      notifyApp({ text: 'w2', event: 'plugin:w2' })
      st().setBanner(true)
      hidden = true
      st().visibilityChanged()
      vi.advanceTimersByTime(5000 + 300)
      expect(os, '宽屏时就在屏上的卡,收窄后退到后台不该再发').not.toHaveBeenCalled()
      hidden = false
      st().visibilityChanged()
      vi.advanceTimersByTime(300)
      expect(shown(), '退到后台时撤下的 w1 先回来(第五轮)').toEqual(['w1'])
      vi.advanceTimersByTime(5000 + 300)
      expect(shown(), '没响过系统通知的回到前台照出').toEqual(['w2'])
    } finally { vi.unstubAllGlobals() }
  })

  it('App 在后台:来的卡不上屏、不开冷却(回到前台已走、30 秒里同来源全哑 —— 安卓真壳实测);系统通知照发;回来照队列出,撤销卡一张不丢', () => {
    const os = vi.fn()
    let hidden = true
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      st().visibilityChanged()
      const committed = vi.fn()
      expect(notifyApp({ text: 'bg 1', event: 'plugin:biz' }), '调用照常成功').not.toBeNull()
      expect(shown(), '在后台不上屏(上了屏用户看不见,却开始计时)').toEqual([])
      notifyApp({ text: 'deleted', event: 'plugin:cal', undo: true, action: { label: 'Undo', run() {} }, onClose: committed })
      notifyApp({ text: 'pinned', event: 'note.reminder', sticky: true })
      expect(os.mock.calls.map((c) => c[1])).toEqual(['bg 1', 'deleted', 'pinned'])
      vi.advanceTimersByTime(60_000) // 在后台待了一分钟
      expect(shown()).toEqual([])
      expect(committed, '撤销卡在后台没上屏,不能到点落定').not.toHaveBeenCalled()
      hidden = false
      st().visibilityChanged()
      vi.advanceTimersByTime(300)
      expect(shown()).toEqual(['bg 1'])
      vi.advanceTimersByTime(5000 + 300)
      expect(shown(), '撤销卡回到前台照出:系统通知上没有撤销').toEqual(['deleted'])
      expect(committed).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals() }
  })

  it('屏上是常驻卡时退到后台,后台来的卡回到前台照样让常驻让位(否则排在常驻后面,用户收掉它之前都出不来)', () => {
    let hidden = false
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      notifyApp({ text: 'reminder', sticky: true, event: 'note.reminder' })
      expect(shown()).toEqual(['reminder'])
      hidden = true
      st().visibilityChanged()
      notifyApp({ text: 'plain', event: 'plugin:a' })
      notifyApp({ text: 'approve', event: 'plugin:b', urgent: true })
      expect(shown(), '在后台不让位').toEqual(['reminder'])
      hidden = false
      st().visibilityChanged()
      vi.advanceTimersByTime(300)
      expect(shown(), '回到前台:有人在等的先上').toEqual(['approve'])
      expect(st().queue.map((n) => n.text), '常驻排到后台来的那些后面').toEqual(['plain', 'reminder'])
      vi.advanceTimersByTime(5000 + 300)
      expect(shown()).toEqual(['plain'])
      vi.advanceTimersByTime(5000 + 300)
      expect(shown(), '都走完了常驻再回来').toEqual(['reminder'])
    } finally { vi.unstubAllGlobals() }
  })

  it('后台来的只有错误(错误缺省也常驻)时,回到前台常驻照样让:和在前台一样,错误先上,收了它常驻再回来', () => {
    let hidden = false
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      notifyApp({ text: 'reminder', sticky: true, event: 'note.reminder' })
      hidden = true
      st().visibilityChanged()
      notifyApp({ text: 'sync failed', level: 'error' })
      expect(shown()).toEqual(['reminder'])
      hidden = false
      st().visibilityChanged()
      vi.advanceTimersByTime(300)
      expect(shown(), '错误不排在常驻后面').toEqual(['sync failed'])
      st().dismiss(st().items[0].id)
      vi.advanceTimersByTime(300)
      expect(shown()).toEqual(['reminder'])
    } finally { vi.unstubAllGlobals() }
  })

  it('屏上那张在 App 退到后台时撤回、不在后台到点走、不开冷却;回来重新上屏停满,之后同来源照常节流(第五轮;负对照:照开冷却 → 回来同来源被吞)', () => {
    let hidden = false
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      notifyApp({ text: 'on screen', event: 'plugin:biz' })
      hidden = true
      st().visibilityChanged()
      vi.advanceTimersByTime(5000 + 300)
      expect(shown()).toEqual([])
      expect(st().queue.map((n) => n.text)).toEqual(['on screen'])
      hidden = false
      st().visibilityChanged()
      expect(notifyApp({ text: 'back', event: 'plugin:biz' }), '它没在用户眼前走掉,同来源不在冷却里').not.toBeNull()
      vi.advanceTimersByTime(300)
      expect(shown()).toEqual(['on screen'])
      vi.advanceTimersByTime(4999)
      expect(shown()).toEqual(['on screen'])
      vi.advanceTimersByTime(1 + 300)
      expect(shown(), '回来后停满走掉:同来源照常进冷却(节流规则不变)').toEqual([])
      expect(st().queue).toEqual([])
    } finally { vi.unstubAllGlobals() }
  })

  it('回到前台的重放:有人在等的按「来源 + key」各留一张(两张审批都在),不急的每个来源留最新一张;有人在等的全留、不急的补满 3 张里剩下的名额并丢最早的(负对照:按来源去重 / 封顶留早的 / 封顶丢有人在等的 / 不收拾 → 这里红)', () => {
    const os = vi.fn()
    let hidden = false
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      hidden = true
      st().visibilityChanged()
      const committed = vi.fn(), kept = vi.fn()
      const later = (input: Parameters<typeof notifyApp>[0]): void => { vi.advanceTimersByTime(10); notifyApp(input) }
      // 后台来的(真壳那一轮的样子):同一插件两张审批(各自的键、有人在等)夹着它的一张普通合成卡,日历一条、两条私聊、
      // 三条宿主即时反馈,外加一张撤销卡和一张带 onClose 的
      later({ text: 'approve 1', event: 'plugin:demo', dedupeKey: 'demo:approval:1', replace: true, urgent: true })
      later({ text: 'demo msgs', event: 'plugin:demo', dedupeKey: 'demo:merged', replace: true })
      later({ text: 'approve 2', event: 'plugin:demo', dedupeKey: 'demo:approval:2', replace: true, urgent: true })
      later({ text: 'cal', event: 'plugin:cal' })
      later({ text: 'dm 1', event: 'dm.message' })
      later({ text: 'dm 2', event: 'dm.message' })
      for (const i of [1, 2, 3]) later({ text: `generic ${i}` })
      later({ text: 'deleted', event: 'plugin:files', undo: true, action: { label: 'Undo', run() {} }, onClose: committed })
      later({ text: 'export done', event: 'plugin:files', onClose: kept })
      expect(os, '在后台:每一条都跟发了系统通知').toHaveBeenCalledTimes(11)
      hidden = false
      st().visibilityChanged()
      // 两张审批各自留着(按来源去重只剩 approve 2);名额剩一张,给最新的那个来源(宿主即时反馈的最新一条),
      // 早来的合成卡、日历、私聊丢下;两张留着的不占名额
      expect(st().queue.map((n) => n.text)).toEqual(['approve 1', 'approve 2', 'generic 3', 'deleted', 'export done'])
      const seen: string[] = []
      for (let i = 0; i < 600; i++) { // 一分钟,每 100ms 看一眼屏上那张
        vi.advanceTimersByTime(100)
        const t = shown()[0]
        if (t && seen[seen.length - 1] !== t) seen.push(t)
      }
      expect(seen).toEqual(['approve 1', 'approve 2', 'generic 3', 'deleted', 'export done'])
      expect(committed).toHaveBeenCalledTimes(1)
      expect(kept).toHaveBeenCalledTimes(1)
      expect(st().queue).toHaveLength(0)
      // 有人在等的超过 3 张:全留(外壳回到前台会收掉通知栏里的插件通知,丢下的审批就哪儿都看不到了),
      // 不急的没有名额了、丢下;同一个 key 的审批照旧只留最新一张
      hidden = true
      st().visibilityChanged()
      for (const i of [1, 2, 3, 4]) later({ text: `ask ${i}`, event: 'plugin:demo', dedupeKey: `demo:approval:${10 + i}`, replace: true, urgent: true })
      later({ text: 'ask 4 again', event: 'plugin:demo', dedupeKey: 'demo:approval:14', replace: true, urgent: true })
      later({ text: 'plain', event: 'plugin:other' })
      hidden = false
      st().visibilityChanged()
      expect(st().queue.map((n) => n.text), '封顶不丢有人在等的').toEqual(['ask 1', 'ask 2', 'ask 3', 'ask 4 again'])
      st().dismissAll()
      // 有人在等的两张:不急的补满剩下的一个名额,留最新的那个来源
      hidden = true
      st().visibilityChanged()
      later({ text: 'p old', event: 'plugin:p1' })
      later({ text: 'ask 5', event: 'plugin:demo', dedupeKey: 'demo:approval:15', replace: true, urgent: true })
      later({ text: 'p new', event: 'plugin:p2' })
      later({ text: 'ask 6', event: 'plugin:demo', dedupeKey: 'demo:approval:16', replace: true, urgent: true })
      hidden = false
      st().visibilityChanged()
      expect(st().queue.map((n) => n.text)).toEqual(['ask 5', 'ask 6', 'p new'])
      st().dismissAll()
      // 在前台排着的不收拾:多报一次「看得见」(没退到过后台)什么都不丢
      for (const i of [1, 2, 3, 4, 5]) notifyApp({ text: `fg ${i}`, event: `plugin:fg${i}` })
      st().visibilityChanged()
      expect(st().queue.map((n) => n.text)).toEqual(['fg 2', 'fg 3', 'fg 4', 'fg 5'])
    } finally { vi.unstubAllGlobals() }
  })

  it('回到前台一律留着的:只带 undo 的撤销卡、常驻、error、inAppOnly / receipt、系统通知没发出去的;同来源后来的普通卡顶不掉它们(负对照:逐条拿掉 → 这里红)', () => {
    const os = vi.fn()
    let hidden = false
    // 桥对「no os」那条抛错:系统通知没发出去(欠着)
    vi.stubGlobal('window', { tangu: { notify: (title: string, text: string, meta: unknown) => { if (text === 'no os') throw new Error('bridge'); os(title, text, meta) } } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      hidden = true
      st().visibilityChanged()
      const later = (input: Parameters<typeof notifyApp>[0]): void => { vi.advanceTimersByTime(10); notifyApp(input) }
      // 每张只靠一条规则留着:都没有 onClose、都不急,同一来源最后还来了一张更新的普通卡(没有那条规则就被它顶掉)
      later({ text: 'undo only', event: 'plugin:x', undo: true, action: { label: 'Undo', run() {} } })
      later({ text: 'pinned', event: 'plugin:x', sticky: true })
      later({ text: 'write conflict', event: 'plugin:x', level: 'error', sticky: false })
      later({ text: 'in app', event: 'plugin:x', inAppOnly: true })
      later({ text: 'receipt', event: 'plugin:x', receipt: true })
      later({ text: 'no os', event: 'plugin:x' })
      later({ text: 'newest', event: 'plugin:x' })
      hidden = false
      st().visibilityChanged()
      expect(st().queue.map((n) => n.text)).toEqual(['undo only', 'pinned', 'write conflict', 'in app', 'receipt', 'no os', 'newest'])
      st().dismissAll()
      // 系统通知开关关着:回到前台时一张都不丢(后台时发出去的,开关关了以后也一样)
      hidden = true
      st().visibilityChanged()
      for (const i of [1, 2, 3]) later({ text: `a ${i}`, event: 'plugin:a' })
      for (const s of ['b', 'c', 'd']) later({ text: s, event: `plugin:${s}` })
      st().setOsEnabled(false)
      hidden = false
      st().visibilityChanged()
      expect(st().queue.map((n) => n.text)).toEqual(['a 1', 'a 2', 'a 3', 'b', 'c', 'd'])
    } finally { vi.unstubAllGlobals() }
  })

  it('屏上那张在后台被顶替、系统通知又没发出去:撤回队列时记成欠着,回到前台不丢(负对照:按「原来在屏上」不记 → 这里红)', () => {
    let hidden = false
    vi.stubGlobal('window', { tangu: { notify: (_t: string, text: string) => { if (text === 'v2') throw new Error('bridge') } } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      notifyApp({ text: 'v1', event: 'plugin:demo', dedupeKey: 'demo:merged', replace: true })
      expect(shown()).toEqual(['v1'])
      hidden = true
      st().visibilityChanged()
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'v2', event: 'plugin:demo', dedupeKey: 'demo:merged', replace: true })
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'newer', event: 'plugin:demo' })
      hidden = false
      st().visibilityChanged()
      expect(st().queue.map((n) => n.text)).toEqual(['v2', 'newer'])
    } finally { vi.unstubAllGlobals() }
  })

  it('没有系统通知的地方(网页版手机,桥不存在):后台来的卡回到前台一张不丢', () => {
    let hidden = true
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      st().visibilityChanged()
      for (const i of [1, 2, 3, 4]) { vi.advanceTimersByTime(10); notifyApp({ text: `m${i}`, event: 'plugin:demo' }) }
      hidden = false
      st().visibilityChanged()
      expect(st().queue.map((n) => n.text)).toEqual(['m1', 'm2', 'm3', 'm4'])
    } finally { vi.unstubAllGlobals() }
  })

  it('后台时同 key 换了屏上那张:当成新来的排着,不在后台到点走掉;回到前台再出、停留重新算(负对照:原地换 → 回来什么都没有)', () => {
    let hidden = false
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      const key = 'demo:merged'
      notifyApp({ text: 'msg 1', event: 'plugin:biz', dedupeKey: key, replace: true })
      expect(shown()).toEqual(['msg 1'])
      hidden = true
      st().visibilityChanged()
      vi.advanceTimersByTime(1200)
      notifyApp({ text: 'msg 2', event: 'plugin:biz', dedupeKey: key, replace: true })
      expect(shown(), '在后台不原地换字(换了也看不见,还会到点走掉)').toEqual([])
      // 宿主自己的同 key 合并(不带 replace)也一样
      hidden = false
      st().visibilityChanged()
      vi.advanceTimersByTime(300)
      expect(shown()).toEqual(['msg 2'])
      vi.advanceTimersByTime(4999)
      expect(shown(), '停留从回到前台上屏那一刻重新算').toEqual(['msg 2'])
      vi.advanceTimersByTime(1 + 300)
      notifyApp({ text: 'sync failed', event: 'sync.error', dedupeKey: 'sync.error:x', level: 'warning' })
      hidden = true
      st().visibilityChanged()
      notifyApp({ text: 'sync failed again', event: 'sync.error', dedupeKey: 'sync.error:x', level: 'warning' })
      vi.advanceTimersByTime(60_000)
      expect(st().queue.map((n) => n.text), '在后台待了一分钟也还排着').toEqual(['sync failed again'])
      hidden = false
      st().visibilityChanged()
      vi.advanceTimersByTime(300)
      expect(shown()).toEqual(['sync failed again'])
    } finally { vi.unstubAllGlobals() }
  })

  it('冷启动就在后台(没收到过「看不见」):后台来的卡回到前台照样按重放规则收拾', () => {
    let hidden = true
    vi.stubGlobal('window', { tangu: { notify: vi.fn() } }) // 系统通知发出去了(没发出去的一律留着,见上)
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      for (const i of [1, 2, 3, 4]) { vi.advanceTimersByTime(10); notifyApp({ text: `m${i}`, event: 'plugin:biz' }) }
      hidden = false
      st().visibilityChanged()
      expect(st().queue.map((n) => n.text)).toEqual(['m4'])
    } finally { vi.unstubAllGlobals() }
  })

  it('常驻卡前后台来回:后台什么都没来就不让位,真来了才让(负对照:队列非空就让 → 两张常驻每次来回都轮换)', () => {
    let hidden = false
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      notifyApp({ text: 'A', sticky: true, event: 'note.reminder' })
      notifyApp({ text: 'B', sticky: true, event: 'plugin:x' }) // A 给 B 让位,排回队里
      vi.advanceTimersByTime(300)
      expect(shown()).toEqual(['B'])
      expect(st().queue.map((n) => n.text)).toEqual(['A'])
      for (let i = 0; i < 3; i++) {
        hidden = true
        st().visibilityChanged()
        hidden = false
        st().visibilityChanged()
        vi.advanceTimersByTime(300)
        expect(shown(), `第 ${i + 1} 次来回`).toEqual(['B'])
      }
      hidden = true
      st().visibilityChanged()
      notifyApp({ text: 'C', event: 'plugin:c' })
      hidden = false
      st().visibilityChanged()
      vi.advanceTimersByTime(300)
      expect(shown(), '后台来了卡:常驻让位').toEqual(['C'])
      expect(st().queue.map((n) => n.text)).toEqual(['A', 'B'])
    } finally { vi.unstubAllGlobals() }
  })

  it('用户手势里同步弹出、带按钮的卡(旧插件不带 undo 的「撤销」):不受节流、不开冷却、停 8 秒;同 key 第二件重新计满', () => {
    // 手机随包的日历插件勾完待办:「已完成 A · 撤销」,不带 undo。勾第二件时 A 那张到点走了、来源在冷却
    const tap = (fn: () => void): void => { markUserGesture(); fn(); vi.advanceTimersByTime(0) }
    const cal = { event: 'plugin:forsion-calendar', dedupeKey: 'plugin:forsion-calendar:todo-completed', replace: true }
    const undoA = vi.fn(), undoB = vi.fn()
    tap(() => notifyApp({ ...cal, text: 'done A', action: { label: '撤销', run: undoA } }))
    expect(shown()).toEqual(['done A'])
    vi.advanceTimersByTime(7999)
    expect(shown(), '撤销一类停 8 秒').toEqual(['done A'])
    vi.advanceTimersByTime(1)
    expect(shown()).toEqual([])
    vi.advanceTimersByTime(300)
    let idB: string | null = null
    tap(() => { idB = notifyApp({ ...cal, text: 'done B', action: { label: '撤销', run: undoB } }) })
    expect(idB, '到点走的撤销卡不该让下一张进冷却').not.toBeNull()
    expect(shown()).toEqual(['done B'])
    // A、B 同一张卡:B 在 A 还停着时来(+3 秒) → 按撤销回执重新计满 8 秒,不是 A 剩下的那点
    vi.advanceTimersByTime(3000)
    tap(() => notifyApp({ ...cal, text: 'done C', action: { label: '撤销', run: undoB } }))
    vi.advanceTimersByTime(7999)
    expect(shown(), '同 key 第二件只剩前一张的余下时间').toEqual(['done C'])
    st().dismiss(st().items[0].id, 'user')
    vi.advanceTimersByTime(300)
    tap(() => { idB = notifyApp({ ...cal, text: 'done D', action: { label: '撤销', run: undoB } }) })
    expect(idB, '用户点 × 收掉撤销卡后,下一件的撤销照出').not.toBeNull()
  })

  it('手势判据不放过普通提示:定时器里弹的带按钮卡、手势里弹的不带按钮卡照样节流(负对照:不看手势 / 不看按钮 → 这里红)', () => {
    const id = notifyApp({ text: 'm1', event: 'plugin:biz', action: { label: 'Open', run() {} } })!
    st().dismiss(id, 'timeout')
    // 用户刚点了一下(手势那个任务结束了),随后网络 / 定时器里来的消息:不算
    markUserGesture()
    let fromTimer: string | null | undefined
    setTimeout(() => { fromTimer = notifyApp({ text: 'from a timer', event: 'plugin:biz', action: { label: 'Open', run() {} } }) }, 10)
    vi.advanceTimersByTime(10)
    expect(fromTimer, '用户点完之后定时器里来的带按钮卡,不该被当成手势的结果').toBeNull()
    // 手势里同步弹、但没有按钮:不是退路,照样节流
    markUserGesture()
    expect(notifyApp({ text: 'no button', event: 'plugin:biz' })).toBeNull()
    vi.advanceTimersByTime(0)
    expect(shown()).toEqual([])
  })

  it('到点收掉的那一刻用户点的(点按晚到一次桥往返):PHONE.lateTap 之内照样执行,只一次;带 onClose 的已经落定、不执行;用户自己收的不留', () => {
    const run = vi.fn()
    const id = notifyApp({ text: 'open conv', event: 'plugin:biz', action: { label: 'Open', run } })!
    vi.advanceTimersByTime(5000) // 到点
    expect(shown()).toEqual([])
    vi.advanceTimersByTime(PHONE.lateTap - 100)
    st().activate(id)
    st().activate(id)
    expect(run, '晚到的点按该执行,且只一次').toHaveBeenCalledTimes(1)
    // 手机忙的时候一次桥往返会超过 500ms(真壳高负载下 23 次里有 1 次):1.2 秒后才报回来的照样执行(负对照:宽限 500ms → 这里红)
    resetNotificationThrottle()
    vi.advanceTimersByTime(300)
    const slow = vi.fn()
    const idSlow = notifyApp({ text: 'slow bridge', event: 'plugin:slow', action: { label: 'Open', run: slow } })!
    vi.advanceTimersByTime(5000 + 1200)
    st().activate(idSlow)
    expect(slow).toHaveBeenCalledTimes(1)
    // 过了宽限:不执行
    resetNotificationThrottle()
    vi.advanceTimersByTime(300)
    const late = vi.fn()
    const id2 = notifyApp({ text: 'late', event: 'plugin:biz2', action: { label: 'Open', run: late } })!
    vi.advanceTimersByTime(5000 + PHONE.lateTap + 1)
    st().activate(id2)
    expect(late).not.toHaveBeenCalled()
    // 带 onClose(撤销回执一类):到点那一刻 onClose 已经落定,迟到的「撤销」不跑
    vi.advanceTimersByTime(300)
    const undo = vi.fn(), commit = vi.fn()
    const id3 = notifyApp({ text: 'deleted', event: 'plugin:c', action: { label: 'Undo', run: undo }, onClose: commit })!
    vi.advanceTimersByTime(5000)
    expect(commit).toHaveBeenCalledTimes(1)
    st().activate(id3)
    expect(undo).not.toHaveBeenCalled()
    // 用户自己点 × 收的:不留宽限
    vi.advanceTimersByTime(300)
    const gone = vi.fn()
    const id4 = notifyApp({ text: 'x', event: 'plugin:d', action: { label: 'Open', run: gone } })!
    st().dismiss(id4, 'user')
    st().activate(id4)
    expect(gone).not.toHaveBeenCalled()
  })

  it('横幅 ↔ 堆叠:收窄时只留最早那条、其余回队首;放宽时队列补满 4 条', () => {
    st().setBanner(false)
    for (const t of ['a', 'b', 'c']) notifyApp({ text: t, level: 'error' })
    st().setBanner(true)
    expect(shown()).toEqual(['a'])
    expect(st().queue.map((n) => n.text)).toEqual(['b', 'c'])
    st().setBanner(false)
    expect(shown()).toEqual(['a', 'b', 'c'])
  })

  // 原生半屏(安卓 Compose 画在 WebView 之上)盖着页面:展开到全屏的把原生横幅整个盖住(真壳实拍),横幅照样计时、到点走、还开冷却。
  // sheetsUp 是模块级计数,resetNotificationThrottle 清不到:每个 hold 都在 finally 里放掉
  describe('原生半屏盖着(nativeSheetUp)', () => {
    it('不上屏、不计时;期间同 key 照常顶替排着的那张;收起后照队列出,停留从那时算(负对照:不看半屏 → 盖着时就上屏)', () => {
      const release = holdNativeSheetUp()
      try {
        expect(notifyApp({ text: 'msg 1', event: 'plugin:demo', dedupeKey: 'demo:merged', replace: true }), '调用照常成功').not.toBeNull()
        expect(shown(), '盖着不上屏').toEqual([])
        vi.advanceTimersByTime(20_000)
        expect(st().queue.map((n) => n.text), '排着、不计时').toEqual(['msg 1'])
        notifyApp({ text: 'msg 2', event: 'plugin:demo', dedupeKey: 'demo:merged', replace: true })
        notifyApp({ text: 'approve', event: 'plugin:demo', dedupeKey: 'demo:approval:1', replace: true, urgent: true })
        expect(st().queue.map((n) => n.text)).toEqual(['approve', 'msg 2'])
        expect(st().queue.some((n) => n.bg), '半屏底下来的不记成后台来的').toBe(false)
        vi.advanceTimersByTime(1000) // 出卡的间隔早过了:收起后能出,只靠半屏收起那一下
        release()
        vi.advanceTimersByTime(299)
        expect(shown()).toEqual([])
        vi.advanceTimersByTime(1)
        expect(shown(), '收起后照队列出(有人在等的在前)').toEqual(['approve'])
        vi.advanceTimersByTime(4999)
        expect(shown(), '停留从上屏那一刻算').toEqual(['approve'])
        vi.advanceTimersByTime(1 + 300)
        expect(shown()).toEqual(['msg 2'])
      } finally { release() }
    })

    it('屏上那张在半屏盖上时撤回、不在底下到点走、不开冷却;屏上那张在半屏底下被同 key 换了内容:排着,收起后再出、停留重新算(第五轮;负对照:照开冷却 / 原地换字 → 这里红)', () => {
      let release = (): void => {}
      try {
        notifyApp({ text: 'on screen', event: 'plugin:demo' })
        expect(shown()).toEqual(['on screen'])
        release = holdNativeSheetUp()
        expect(shown(), '盖上那一刻撤回').toEqual([])
        vi.advanceTimersByTime(5000)
        expect(st().queue.map((n) => n.text), '半屏底下不到点走').toEqual(['on screen'])
        release()
        expect(notifyApp({ text: 'after sheet', event: 'plugin:other2' }), '收起后照常能弹').not.toBeNull()
        vi.advanceTimersByTime(300)
        expect(shown(), '撤回的那张先回来').toEqual(['on screen'])
        vi.advanceTimersByTime(4999)
        expect(shown(), '停留给满').toEqual(['on screen'])
        vi.advanceTimersByTime(1 + 300)
        expect(shown()).toEqual(['after sheet'])
        vi.advanceTimersByTime(5000 + 300)
        // 同 key 换内容
        notifyApp({ text: 'v1', event: 'plugin:other', dedupeKey: 'demo:merged', replace: true })
        expect(shown()).toEqual(['v1'])
        release = holdNativeSheetUp()
        vi.advanceTimersByTime(1000)
        notifyApp({ text: 'v2', event: 'plugin:other', dedupeKey: 'demo:merged', replace: true })
        expect(shown(), '半屏底下不原地换字(换了也看不见,还会到点走掉)').toEqual([])
        vi.advanceTimersByTime(10_000)
        expect(st().queue.map((n) => n.text)).toEqual(['v2'])
        release()
        vi.advanceTimersByTime(300)
        expect(shown()).toEqual(['v2'])
        vi.advanceTimersByTime(4999)
        expect(shown(), '停留从收起后上屏那一刻重新算').toEqual(['v2'])
      } finally { release() }
    })

    it('屏上是常驻卡时半屏底下来了新卡:常驻照常让位,收起后新卡先出、常驻再回来(不堵在常驻后面)', () => {
      let release = (): void => {}
      try {
        notifyApp({ text: 'reminder', sticky: true, event: 'note.reminder' })
        release = holdNativeSheetUp()
        notifyApp({ text: 'new', event: 'plugin:demo' })
        vi.advanceTimersByTime(1000)
        expect(shown()).toEqual([])
        expect(st().queue.map((n) => n.text)).toEqual(['new', 'reminder'])
        release()
        vi.advanceTimersByTime(300)
        expect(shown()).toEqual(['new'])
        vi.advanceTimersByTime(5000 + 300)
        expect(shown()).toEqual(['reminder'])
      } finally { release() }
    })

    it('开着半屏退到后台再回来(真壳走过这条路):回到前台照样收拾,但等半屏收起才上屏', () => {
      let hidden = false
      vi.stubGlobal('window', { tangu: { notify: vi.fn() } })
      vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
      const release = holdNativeSheetUp()
      try {
        hidden = true
        st().visibilityChanged()
        for (const s of ['a', 'b', 'c', 'd']) { vi.advanceTimersByTime(10); notifyApp({ text: s, event: `plugin:${s}` }) }
        hidden = false
        st().visibilityChanged()
        expect(st().queue.map((n) => n.text), '收拾了').toEqual(['b', 'c', 'd'])
        vi.advanceTimersByTime(1000)
        expect(shown(), '半屏还盖着').toEqual([])
        release()
        vi.advanceTimersByTime(300)
        expect(shown()).toEqual(['b'])
      } finally { release(); vi.unstubAllGlobals() }
    })
  })
})

describe('手机横幅:遮挡与系统通知投递(第五轮 Codex 评审)', () => {
  const st = () => useNotifications.getState()
  const shown = () => st().items.map((n) => n.text)
  const queued = () => st().queue.map((n) => n.text)
  beforeEach(() => { st().setBanner(true) })

  it('原生半屏盖上:屏上那张撤下、停表、不调 onClose、不开冷却;收起后重新上屏并给满停留(负对照:不撤 → 盖着 9 秒后已走、onClose 已调)', () => {
    let release = (): void => {}
    try {
      const commit = vi.fn()
      const id = notifyApp({ text: 'deleted', event: 'plugin:demo', undo: true, action: { label: 'Undo', run() {} }, onClose: commit })!
      expect(shown()).toEqual(['deleted'])
      vi.advanceTimersByTime(100)
      release = holdNativeSheetUp()
      expect(shown(), '盖上那一刻撤下').toEqual([])
      vi.advanceTimersByTime(9000)
      expect(commit, '盖着期间不到点落定').not.toHaveBeenCalled()
      expect(st().queue.map((n) => n.id), '放回队首、内容还在').toEqual([id])
      release()
      vi.advanceTimersByTime(300)
      expect(shown(), '收起后重新上屏').toEqual(['deleted'])
      vi.advanceTimersByTime(7999)
      expect(shown(), '撤销卡重新给满 8 秒').toEqual(['deleted'])
      expect(commit).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(shown()).toEqual([])
      expect(commit).toHaveBeenCalledTimes(1)
      // 普通卡:收起后同样给满 5 秒,也不因为它自己被盖住而开冷却
      vi.advanceTimersByTime(300)
      notifyApp({ text: 'plain', event: 'plugin:p' })
      vi.advanceTimersByTime(4900)
      release = holdNativeSheetUp()
      vi.advanceTimersByTime(60_000)
      release()
      vi.advanceTimersByTime(300)
      expect(shown()).toEqual(['plain'])
      vi.advanceTimersByTime(4999)
      expect(shown(), '普通卡重新给满 5 秒').toEqual(['plain'])
      vi.advanceTimersByTime(1)
      expect(shown()).toEqual([])
    } finally { release() }
  })

  it('App 退到后台:屏上那张撤下、停表、不调 onClose;回到前台 replayQueue 留着它(同来源后来的卡顶不掉),重新给满停留(负对照:不撤 / 重放不留 → 这里红)', () => {
    let hidden = false
    vi.stubGlobal('window', { tangu: { notify: vi.fn() } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      const commit = vi.fn()
      notifyApp({ text: 'deleted', event: 'plugin:demo', undo: true, action: { label: 'Undo', run() {} }, onClose: commit })
      vi.advanceTimersByTime(100)
      hidden = true
      st().visibilityChanged()
      expect(shown()).toEqual([])
      vi.advanceTimersByTime(9000)
      expect(commit, '在后台不到点落定').not.toHaveBeenCalled()
      hidden = false
      st().visibilityChanged()
      vi.advanceTimersByTime(300)
      expect(shown()).toEqual(['deleted'])
      vi.advanceTimersByTime(7999)
      expect(shown(), '回来后给满 8 秒').toEqual(['deleted'])
      vi.advanceTimersByTime(1)
      expect(commit).toHaveBeenCalledTimes(1)
      // 普通卡:上屏 100ms 就退到后台,后台又来了同来源更新的一张(系统通知发了);回来时它不被顶掉
      vi.advanceTimersByTime(300)
      notifyApp({ text: 'plain', event: 'plugin:demo2' })
      vi.advanceTimersByTime(100)
      hidden = true
      st().visibilityChanged()
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'newer', event: 'plugin:demo2' })
      vi.advanceTimersByTime(60_000)
      hidden = false
      st().visibilityChanged()
      expect(queued(), '撤下来的那张留着').toEqual(['plain', 'newer'])
      vi.advanceTimersByTime(300)
      expect(shown()).toEqual(['plain'])
      vi.advanceTimersByTime(4999)
      expect(shown(), '给满 5 秒').toEqual(['plain'])
      // 取舍(节流规则不变):撤下的那张回来停满、到点走,同来源开始冷却 —— 后台来的 newer 不受节流管、已经发过系统通知,这时被冷却丢下
      vi.advanceTimersByTime(1 + 300)
      expect(shown()).toEqual([])
      expect(queued()).toEqual([])
    } finally { vi.unstubAllGlobals() }
  })

  it('系统通知的投递结果:桥回 Promise 时没确认投了就一直欠着;{ posted: false } / 拒绝 = 没投递,回到前台不丢;{ posted: true } 与旧外壳的 undefined 算投了(负对照:交给桥就算投了 → 这里红)', async () => {
    let hidden = true
    const answer: Record<string, unknown> = { 'no perm': { posted: false }, rejected: 'reject', posted: { posted: true }, 'old shell': undefined }
    const os = vi.fn((_t: string, text: string) => (answer[text] === 'reject' ? Promise.reject(new Error('bridge')) : Promise.resolve(answer[text])))
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      st().visibilityChanged()
      const later = (input: Parameters<typeof notifyApp>[0]): void => { vi.advanceTimersByTime(10); notifyApp(input) }
      later({ text: 'no perm', event: 'plugin:a' })
      later({ text: 'rejected', event: 'plugin:b' })
      later({ text: 'posted', event: 'plugin:c' })
      later({ text: 'old shell', event: 'plugin:d' })
      // 同来源后来的一张(投了):没投递的那张不能被它顶掉,投了的那张照旧被顶掉
      for (const s of ['a', 'b', 'c']) later({ text: `${s} newer`, event: `plugin:${s}` })
      expect(st().queue.filter((n) => n.osOwed).map((n) => n.text), '回话之前一律欠着').toEqual(queued())
      // 回话之前又报了一次「看不见」:在路上的不重发(同一条会再响一次)
      st().visibilityChanged()
      expect(os).toHaveBeenCalledTimes(7)
      await vi.advanceTimersByTimeAsync(0)
      expect(st().queue.filter((n) => n.osOwed).map((n) => n.text), '确认投了的清掉,没投的留着').toEqual(['no perm', 'rejected'])
      // 在路上时被要求补发、回话又说没投:补一次(当时可能是在前台被原生挡掉的),只补一次
      expect(os.mock.calls.slice(7).map((c) => c[1])).toEqual(['no perm', 'rejected'])
      await vi.advanceTimersByTimeAsync(0)
      expect(os).toHaveBeenCalledTimes(9)
      hidden = false
      st().visibilityChanged()
      // 没投的两张一律留;其余每个来源留最新一张、最多 3 张(最早的 old shell 被封顶丢下)
      expect(queued()).toEqual(['no perm', 'rejected', 'a newer', 'b newer', 'c newer'])
    } finally { vi.unstubAllGlobals() }
  })

  it('看不见的卡被普通合并(不带 replace)换了内容:按实际投递重算欠账 —— 新内容没发过系统通知,回到前台不被同来源后来的卡顶掉(负对照:只在 replace 分支记 → 这里红)', () => {
    let hidden = false
    const os = vi.fn()
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      // Codex 原样:屏上的 A 在后台被同 key 普通合并,随后同来源、不同 key 的 B 到来
      notifyApp({ text: 'A v1', event: 'plugin:demo', dedupeKey: 'demo:a' })
      expect(shown()).toEqual(['A v1'])
      hidden = true
      st().visibilityChanged()
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'A v2', event: 'plugin:demo', dedupeKey: 'demo:a' })
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'B', event: 'plugin:demo', dedupeKey: 'demo:b' })
      hidden = false
      st().visibilityChanged()
      expect(queued()).toEqual(['A v2', 'B'])
      st().dismissAll()
      // 排着的那张:来时在后台、发了系统通知(旧内容);在后台被普通合并换了内容,新内容哪儿都没出现过
      hidden = true
      st().visibilityChanged()
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'C v1', event: 'plugin:demo', dedupeKey: 'demo:c' })
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'C v2', event: 'plugin:demo', dedupeKey: 'demo:c' })
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'D', event: 'plugin:demo', dedupeKey: 'demo:d' })
      expect(os.mock.calls.map((c) => c[1]), '宿主自己的合并照旧不重发').toEqual(['B', 'C v1', 'D'])
      hidden = false
      st().visibilityChanged()
      expect(queued()).toEqual(['C v2', 'D'])
      st().dismissAll()
      // 屏上的常驻卡在后台被普通合并成不常驻:撤回队列,同样欠着
      notifyApp({ text: 'E pinned', event: 'plugin:demo', dedupeKey: 'demo:e', sticky: true })
      expect(shown()).toEqual(['E pinned'])
      hidden = true
      st().visibilityChanged()
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'E done', event: 'plugin:demo', dedupeKey: 'demo:e', sticky: false })
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'F', event: 'plugin:demo', dedupeKey: 'demo:f' })
      hidden = false
      st().visibilityChanged()
      expect(queued()).toEqual(['E done', 'F'])
    } finally { vi.unstubAllGlobals() }
  })

  it('普通合并落在系统通知回话之前(安卓的桥都是异步的):前一发晚到的「投了」不清合并后内容的账(负对照:合并时不作废在路上的那一发 → 这里红)', async () => {
    let hidden = true
    const answers: Array<(v: unknown) => void> = []
    const os = vi.fn(() => new Promise((resolve) => { answers.push(resolve) }))
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      st().visibilityChanged()
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'C v1', event: 'plugin:demo', dedupeKey: 'demo:c' })
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'C v2', event: 'plugin:demo', dedupeKey: 'demo:c' }) // 宿主自己的合并:不重发
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'D', event: 'plugin:demo', dedupeKey: 'demo:d' })
      expect(os.mock.calls.map((c) => (c as unknown[])[1])).toEqual(['C v1', 'D'])
      for (const answer of answers) answer({ posted: true }) // C v1 那一发晚到:投了(投的是旧内容)
      await vi.advanceTimersByTimeAsync(0)
      expect(st().queue.filter((n) => n.osOwed).map((n) => n.text), '合并后的内容没发过系统通知:还欠着').toEqual(['C v2'])
      hidden = false
      st().visibilityChanged()
      expect(queued()).toEqual(['C v2', 'D'])
    } finally { vi.unstubAllGlobals() }
  })
})

describe('手机横幅:系统通知回话的时效(第六轮 Codex 复审)', () => {
  const st = () => useNotifications.getState()
  const shown = () => st().items.map((n) => n.text)
  const queued = () => st().queue.map((n) => n.text)
  const owed = () => st().queue.filter((n) => n.osOwed).map((n) => n.text)
  const posted = (os: ReturnType<typeof vi.fn>) => os.mock.calls.map((c) => (c as unknown[])[1])
  beforeEach(() => { st().setBanner(true) })

  it('同 key 顶替没发新的一发(App 在前台、卡还没上屏):前一份内容晚到的「投了」不清新内容的账 —— 再退到后台补发新内容,回来时同来源后来的卡顶不掉它(Codex 原样;负对照:顶替时不作废在路上的那一发 → 这里红)', async () => {
    let hidden = true
    const answers: Array<(v: unknown) => void> = []
    const os = vi.fn(() => new Promise((resolve) => { answers.push(resolve) }))
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    try {
      st().visibilityChanged()
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'A1', event: 'plugin:demo', dedupeKey: 'demo:a', replace: true }) // 后台:发了,回话还在路上
      hidden = false
      st().visibilityChanged() // 回到前台:A1 欠着、留着;间隔(PHONE.gap)还没过,没上屏
      expect(shown()).toEqual([])
      expect(queued()).toEqual(['A1'])
      notifyApp({ text: 'A2', event: 'plugin:demo', dedupeKey: 'demo:a', replace: true }) // 前台顶替:不发系统通知
      expect(posted(os)).toEqual(['A1'])
      answers[0]({ posted: true }) // A1 那一发晚到:投了(投的是旧内容)
      await vi.advanceTimersByTimeAsync(0)
      expect(owed(), 'A2 哪儿都没出现过:还欠着').toEqual(['A2'])
      hidden = true
      st().visibilityChanged() // 间隔没过就又退到后台:补发 A2
      expect(posted(os)).toEqual(['A1', 'A2'])
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'B', event: 'plugin:demo', dedupeKey: 'demo:b', replace: true })
      answers[2]({ posted: true }) // B 投了;A2 补发的那一发还没回话
      await vi.advanceTimersByTimeAsync(0)
      hidden = false
      st().visibilityChanged()
      expect(queued(), 'A2 没确认投递:留着').toEqual(['A2', 'B'])
      st().dismissAll()
      // 在后台顶替、发了新的一发:前一发晚到的「投了」同样不清(说的是旧内容),新的一发投了才清
      hidden = true
      st().visibilityChanged()
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'C1', event: 'plugin:demo', dedupeKey: 'demo:c', replace: true })
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'C2', event: 'plugin:demo', dedupeKey: 'demo:c', replace: true })
      expect(posted(os).slice(-2)).toEqual(['C1', 'C2'])
      const [c1, c2] = answers.slice(-2)
      c1({ posted: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(owed(), 'C1 的回话说的是旧内容').toEqual(['C2'])
      c2({ posted: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(owed()).toEqual([])
    } finally { vi.unstubAllGlobals() }
  })

  it('桥一直不回话:在路上的那一发过了 PHONE.osWait 算没确认,之后退到后台照样补发;同一份内容第一发之后最多补发 PHONE.osRetry 次;超时后才到的回话 —— 没投不动,投了照样清账(Codex 原样:五天五轮前后台;负对照:在路上的不超时 / 不封顶 → 这里红)', async () => {
    let hidden = true
    const answers: Array<(v: unknown) => void> = []
    const os = vi.fn(() => new Promise((resolve) => { answers.push(resolve) }))
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    // 回到前台待一小会儿(不到 PHONE.gap,卡还没上屏)又退到后台
    const flip = (): void => { hidden = false; st().visibilityChanged(); vi.advanceTimersByTime(100); hidden = true; st().visibilityChanged() }
    try {
      st().visibilityChanged()
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'A', event: 'plugin:demo', dedupeKey: 'demo:a', replace: true })
      expect(os).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(5000)
      flip()
      expect(os, '等回话的时限之内:不重发(同一条会再响一次)').toHaveBeenCalledTimes(1)
      const sent: number[] = []
      for (let day = 1; day <= 5; day++) {
        vi.advanceTimersByTime(24 * 3600_000)
        flip()
        sent.push(os.mock.calls.length)
      }
      expect(sent, '超时没确认:每次退到后台补发一次,补满 PHONE.osRetry 次为止').toEqual([2, 3, 4, 4, 4])
      expect(PHONE.osRetry).toBe(3)
      expect(owed(), '一直没确认:还欠着').toEqual(['A'])
      // 超时后才到的回话:第一发说没投 —— 不动(不再补发、账还在)
      answers[0]({ posted: false })
      await vi.advanceTimersByTimeAsync(0)
      expect(os).toHaveBeenCalledTimes(4)
      expect(owed()).toEqual(['A'])
      // 回到前台:没确认的留着,同来源后来的卡顶不掉
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'B', event: 'plugin:demo', dedupeKey: 'demo:b', replace: true })
      answers[4]({ posted: true })
      await vi.advanceTimersByTimeAsync(0)
      hidden = false
      st().visibilityChanged()
      expect(queued()).toEqual(['A', 'B'])
      // 第二发(早已超时、后面又补过)晚到说投了:内容没变,照样清账
      answers[1]({ posted: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(queued()).toEqual(['A', 'B'])
      expect(owed(), '这份内容有一发确认投了:不再欠').toEqual([])
    } finally { vi.unstubAllGlobals() }
  })

  it('最近一发过了时限才回「没投」:不动 —— 在路上时有人要过补发也不当场补,账还在;下一次退到后台照常补发、算进 PHONE.osRetry(负对照:过了时限的「没投」照样当场补发 → 这里红)', async () => {
    let hidden = true
    const answers: Array<(v: unknown) => void> = []
    const os = vi.fn(() => new Promise((resolve) => { answers.push(resolve) }))
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    const flip = (): void => { hidden = false; st().visibilityChanged(); vi.advanceTimersByTime(100); hidden = true; st().visibilityChanged() }
    try {
      st().visibilityChanged()
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'A', event: 'plugin:demo', dedupeKey: 'demo:a', replace: true })
      vi.advanceTimersByTime(5000)
      flip() // 在路上:记下有人要它补发
      expect(os).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(PHONE.osWait)
      answers[0]({ posted: false }) // 过了时限才回:没投
      await vi.advanceTimersByTimeAsync(0)
      expect(os, '过了时限才到的「没投」:不当场补发').toHaveBeenCalledTimes(1)
      expect(owed()).toEqual(['A'])
      flip()
      expect(os, '下一次退到后台照常补发').toHaveBeenCalledTimes(2)
      const sent: number[] = []
      for (let day = 1; day <= 3; day++) {
        vi.advanceTimersByTime(24 * 3600_000)
        flip()
        sent.push(os.mock.calls.length)
      }
      expect(sent, '那次补发算进了上限').toEqual([3, 4, 4])
      expect(owed()).toEqual(['A'])
    } finally { vi.unstubAllGlobals() }
  })

  it('桥每次都明确回「没投」(没通知权限、渠道关着):这类补发不算在 PHONE.osRetry 里 —— 每次退到后台照旧补一次,和第五轮一样;权限给了之后照样能发出去(负对照:明确没投也算进上限 → 这里红)', async () => {
    let hidden = true
    let allowed = false
    const os = vi.fn(() => Promise.resolve({ posted: allowed }))
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    const flip = async (): Promise<void> => {
      hidden = false; st().visibilityChanged(); vi.advanceTimersByTime(100); hidden = true; st().visibilityChanged()
      await vi.advanceTimersByTimeAsync(0)
    }
    try {
      st().visibilityChanged()
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'A', event: 'plugin:demo', dedupeKey: 'demo:a', replace: true })
      await vi.advanceTimersByTimeAsync(0)
      const sent: number[] = []
      for (let day = 1; day <= 5; day++) {
        vi.advanceTimersByTime(24 * 3600_000)
        await flip()
        sent.push(os.mock.calls.length)
      }
      expect(sent).toEqual([2, 3, 4, 5, 6])
      expect(owed()).toEqual(['A'])
      allowed = true // 用户给了通知权限
      await flip()
      expect(os).toHaveBeenCalledTimes(7)
      expect(owed(), '这次投了:不再欠').toEqual([])
    } finally { vi.unstubAllGlobals() }
  })

  it('两处相交:A1 没回话、超时后补发过;回到前台(没上屏)顶替成 A2 —— A1 补发的那一发晚到说投了,不清 A2 的账;A2 没回话的补发次数从零算(负对照:顶替时不作废 → 这里红)', async () => {
    let hidden = true
    const answers: Array<(v: unknown) => void> = []
    const os = vi.fn(() => new Promise((resolve) => { answers.push(resolve) }))
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    const flip = (): void => { hidden = false; st().visibilityChanged(); vi.advanceTimersByTime(100); hidden = true; st().visibilityChanged() }
    try {
      st().visibilityChanged()
      vi.advanceTimersByTime(10)
      notifyApp({ text: 'A1', event: 'plugin:demo', dedupeKey: 'demo:a', replace: true })
      vi.advanceTimersByTime(PHONE.osWait + 1)
      flip() // 超时没回话:补发一次
      expect(posted(os)).toEqual(['A1', 'A1'])
      hidden = false
      st().visibilityChanged()
      notifyApp({ text: 'A2', event: 'plugin:demo', dedupeKey: 'demo:a', replace: true }) // 前台顶替、卡没上屏:不发
      expect(os).toHaveBeenCalledTimes(2)
      answers[1]({ posted: true }) // A1 补发的那一发晚到:投了(投的是 A1)
      answers[0]({ posted: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(owed(), 'A2 哪儿都没出现过:还欠着').toEqual(['A2'])
      hidden = true
      st().visibilityChanged()
      expect(posted(os)).toEqual(['A1', 'A1', 'A2'])
      const sent: number[] = []
      for (let day = 1; day <= 4; day++) {
        vi.advanceTimersByTime(24 * 3600_000)
        flip()
        sent.push(os.mock.calls.length)
      }
      expect(sent, 'A2 没回话的补发:从零算,补满 PHONE.osRetry 次').toEqual([4, 5, 6, 6])
      hidden = false
      st().visibilityChanged()
      expect(queued()).toEqual(['A2'])
      expect(owed()).toEqual(['A2'])
    } finally { vi.unstubAllGlobals() }
  })
})

describe('手机横幅:离开期间哪儿都没送到的卡回来逐张出(第五轮真壳复验)', () => {
  const st = () => useNotifications.getState()
  const shown = () => st().items.map((n) => n.text)
  /** 每 100ms 看一眼屏上那张,记下先后出过哪些、各停多久 */
  const watch = (ms: number): Array<[string, number]> => {
    const seen: Array<[string, number]> = []
    for (let t = 0; t < ms; t += 100) {
      vi.advanceTimersByTime(100)
      const cur = shown()[0]
      const last = seen[seen.length - 1]
      if (cur && (!last || last[0] !== cur)) seen.push([cur, 100])
      else if (cur && last) last[1] += 100
    }
    return seen
  }
  beforeEach(() => { st().setBanner(true) })

  const away = async (answer: unknown, osOn = true): Promise<{ seen: Array<[string, number]>; os: ReturnType<typeof vi.fn> }> => {
    let hidden = true
    const os = vi.fn(() => Promise.resolve(answer))
    vi.stubGlobal('window', { tangu: { notify: os } })
    vi.stubGlobal('document', { hasFocus: () => true, get visibilityState() { return hidden ? 'hidden' : 'visible' } })
    if (!osOn) st().setOsEnabled(false)
    st().visibilityChanged()
    // 真壳那一轮的样子:同一个插件、不同的 key、不带 urgent,隔 1.2 秒来三张
    for (const [i, text] of ['one', 'two', 'three'].entries()) {
      vi.advanceTimersByTime(1200)
      notifyApp({ text, event: 'plugin:demo', dedupeKey: `demo:k${i}`, replace: true })
    }
    await vi.advanceTimersByTimeAsync(0)
    hidden = false
    st().visibilityChanged()
    return { seen: watch(30_000), os }
  }

  it('没给通知权限(桥回 posted: false):回来三张逐张出、各停满 5 秒,不被同来源冷却丢掉(负对照:上屏不认这个记号 → 只出 one)', async () => {
    try {
      const { seen, os } = await away({ posted: false })
      expect(os).toHaveBeenCalledTimes(3)
      expect(seen.map(([t]) => t), '离开期间哪儿都没送到:一张都不能丢').toEqual(['one', 'two', 'three'])
      for (const [, ms] of seen) expect(ms).toBe(PHONE.dwell)
      // 回来以后前台的节流照旧:刚走的这一来源在冷却里,前台再来一张同来源的普通卡照样丢
      notifyApp({ text: 'fg', event: 'plugin:demo', dedupeKey: 'demo:fg', replace: true })
      expect(shown(), '前台来的不带这个记号,照常吃冷却').toEqual([])
    } finally { vi.unstubAllGlobals() }
  })

  it('系统通知开关关着:同样逐张出(负对照同上)', async () => {
    try {
      const { seen, os } = await away({ posted: true }, false)
      expect(os).not.toHaveBeenCalled()
      expect(seen.map(([t]) => t)).toEqual(['one', 'two', 'three'])
    } finally { vi.unstubAllGlobals() }
  })

  it('对照:系统通知投了(posted: true),回来只出这个来源最新的一张(其余在通知栏里响过)', async () => {
    try {
      const { seen } = await away({ posted: true })
      expect(seen.map(([t]) => t)).toEqual(['three'])
    } finally { vi.unstubAllGlobals() }
  })
})
