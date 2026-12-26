import { describe, it, expect, vi } from 'vitest'
import {
  saveLayout,
  loadLayout,
  clearLayout,
  saveNamedLayout,
  loadNamedLayout,
  listNamedLayouts,
  deleteNamedLayout,
  migrateLegacyLayout,
  layoutIsBlank,
  LAYOUT_KEY,
  LEGACY_LAYOUT_KEY,
  NAMED_LAYOUTS_KEY,
  type KV,
} from './layoutPersist'
import { nextPanelId } from './dockviewStore'

/** 内存版 Storage stub(node 环境,无 localStorage)。 */
function memKV(): KV {
  const m = new Map<string, string>()
  return {
    getItem: (k) => (m.has(k) ? m.get(k)! : null),
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  }
}

// 模拟 Dockview api.toJSON() 形状的布局 blob。
const dockviewBlob = {
  grid: { root: { type: 'branch', data: [] }, width: 1200, height: 800, orientation: 'HORIZONTAL' },
  panels: {
    sessions: { id: 'sessions', contentComponent: 'sessions', params: { __type: 'sessions', __loc: 'left' } },
    chat: { id: 'chat', contentComponent: 'chat', params: { sessionId: 's1', __type: 'chat', __loc: 'main' } },
    files: { id: 'files', contentComponent: 'files', params: { __type: 'files', __loc: 'right' } },
  },
  activeGroup: 'g1',
}
const sampleBlob = {
  version: 4 as const,
  dockview: dockviewBlob,
  sidebars: {
    left: { visible: true, stash: [] },
    right: { visible: false, stash: [{ type: 'files', params: {} }] },
  },
}

describe('layoutPersist', () => {
  it('saveLayout → loadLayout 往返保真', () => {
    const kv = memKV()
    expect(loadLayout(kv)).toBeNull()
    saveLayout(sampleBlob, kv)
    expect(loadLayout(kv)).toEqual(sampleBlob)
    expect(loadLayout(kv)?.sidebars.right).toEqual(sampleBlob.sidebars.right)
  })

  it('分屏 id 扫描现有 panel，跳过重启前留下的编号', () => {
    expect(nextPanelId(['chat', 'chat#1', 'chat#2', 'files'], 'chat')).toBe('chat#3')
    expect(nextPanelId(['chat', 'chat#2'], 'chat')).toBe('chat#1')
  })

  it('损坏 JSON → loadLayout 返回 null,不抛', () => {
    const kv = memKV()
    kv.setItem(LAYOUT_KEY, '{ not json')
    expect(loadLayout(kv)).toBeNull()
  })

  it('v3 完整三栏可迁移到 v4 envelope', () => {
    const kv = memKV()
    kv.setItem(LEGACY_LAYOUT_KEY, JSON.stringify(dockviewBlob))
    const loaded = loadLayout(kv)
    expect(loaded?.version).toBe(4)
    expect(loaded?.dockview).toEqual(dockviewBlob)
    expect(loaded?.sidebars.left.visible).toBe(true)
  })

  it('v3 缺侧栏视为有损布局并回退默认', () => {
    const onlyMain = { ...dockviewBlob, panels: { chat: dockviewBlob.panels.chat } }
    expect(migrateLegacyLayout(onlyMain)).toBeNull()
  })

  it('layoutIsBlank:一个视图都没有才算空白,收起栈里还有东西就不算', () => {
    const side = (stash: { type: string; params: Record<string, unknown> }[] = []) => ({ visible: false, stash })
    const mk = (panels: Record<string, unknown>, left = side(), bottom?: ReturnType<typeof side>) =>
      ({ version: 4 as const, dockview: { grid: {}, panels }, sidebars: { left, right: side(), ...(bottom ? { bottom } : {}) } })
    expect(layoutIsBlank(mk({}))).toBe(true)
    expect(layoutIsBlank(mk({}, side(), side()))).toBe(true)
    expect(layoutIsBlank(mk({ 'chat#1': {} }))).toBe(false)
    expect(layoutIsBlank(mk({}, side([{ type: 'workspace', params: {} }])))).toBe(false)
    expect(layoutIsBlank(mk({}, side(), side([{ type: 'terminal', params: {} }])))).toBe(false)
  })

  it('clearLayout 清除', () => {
    const kv = memKV()
    saveLayout(sampleBlob, kv)
    clearLayout(kv)
    expect(loadLayout(kv)).toBeNull()
  })

  it('命名布局 增 / 取 / 列 / 删 往返', () => {
    const kv = memKV()
    expect(listNamedLayouts(kv)).toEqual({})
    saveNamedLayout('writing', sampleBlob, kv)
    saveNamedLayout('review', { ...sampleBlob, dockview: { ...dockviewBlob, activeGroup: 'g2' } }, kv)
    expect(Object.keys(listNamedLayouts(kv)).sort()).toEqual(['review', 'writing'])
    expect(loadNamedLayout('writing', kv)).toEqual(sampleBlob)
    expect(loadNamedLayout('missing', kv)).toBeNull()
    deleteNamedLayout('writing', kv)
    expect(loadNamedLayout('writing', kv)).toBeNull()
    expect(Object.keys(listNamedLayouts(kv))).toEqual(['review'])
  })

  it.each(['{"space:work":', '', 'null', '[]', '"text"', '0'])('命名布局表读不出时保留原文和一份副本 (%j)', (raw) => {
    const kv = memKV()
    const writes: string[] = []
    const set = kv.setItem
    set(NAMED_LAYOUTS_KEY, raw)
    kv.setItem = (key, value) => { writes.push(key); set(key, value) }
    expect(loadNamedLayout('space:work', kv)).toBeNull()
    saveNamedLayout('space:notes', sampleBlob, kv)
    deleteNamedLayout('space:work', kv)
    saveNamedLayout('space:work', sampleBlob, kv)
    expect(kv.getItem(NAMED_LAYOUTS_KEY)).toBe(raw)
    expect(writes).toEqual([`lcl_layout_backup:${NAMED_LAYOUTS_KEY}`])
    expect(kv.getItem(writes[0])).toBe(raw)
  })

  it('存储拒读时不写，恢复后合并最新读到的布局', () => {
    const kv = memKV()
    saveNamedLayout('space:work', sampleBlob, kv)
    const get = kv.getItem
    kv.getItem = () => { throw Error('unavailable') }
    saveNamedLayout('space:notes', sampleBlob, kv)
    kv.getItem = get
    expect(loadNamedLayout('space:notes', kv)).toBeNull()
    saveNamedLayout('space:notes', sampleBlob, kv)
    expect(listNamedLayouts(kv)).toEqual({ 'space:work': sampleBlob, 'space:notes': sampleBlob })
  })

  it('备份写不进去也不覆盖原表', () => {
    const kv = memKV()
    const set = kv.setItem
    set(NAMED_LAYOUTS_KEY, '{')
    kv.setItem = (key, value) => {
      if (key !== NAMED_LAYOUTS_KEY) throw Error('quota')
      set(key, value)
    }
    saveNamedLayout('space:notes', sampleBlob, kv)
    expect(kv.getItem(NAMED_LAYOUTS_KEY)).toBe('{')
  })

  it('多个窗口备份同一键时在锁内选择空位，保留不同原文', async () => {
    const kv = memKV()
    const backup = `lcl_layout_backup:${NAMED_LAYOUTS_KEY}`
    let queue = Promise.resolve()
    const request = vi.fn((_key: string, write: () => void) => { queue = queue.then(write); return queue })
    vi.stubGlobal('navigator', { locks: { request } })
    try {
      kv.setItem(NAMED_LAYOUTS_KEY, '{')
      listNamedLayouts(kv)
      kv.setItem(NAMED_LAYOUTS_KEY, '[')
      listNamedLayouts(kv)
      expect(kv.getItem(backup)).toBeNull()
      await queue
      expect(request.mock.calls.map(([key]) => key)).toEqual([NAMED_LAYOUTS_KEY, NAMED_LAYOUTS_KEY])
      expect(kv.getItem(backup)).toBe('{')
      expect(kv.getItem(`${backup}:1`)).toBe('[')
      expect(kv.getItem(NAMED_LAYOUTS_KEY)).toBe('[')
    } finally { vi.unstubAllGlobals() }
  })

  it('等待备份时来源已清除，不再补写该账号的原文', async () => {
    const kv = memKV()
    let queue = Promise.resolve()
    vi.stubGlobal('navigator', { locks: { request: (_key: string, write: () => void) => (queue = queue.then(write)) } })
    try {
      kv.setItem(NAMED_LAYOUTS_KEY, '{')
      listNamedLayouts(kv)
      kv.removeItem(NAMED_LAYOUTS_KEY)
      await queue
      expect(kv.getItem(`lcl_layout_backup:${NAMED_LAYOUTS_KEY}`)).toBeNull()
    } finally { vi.unstubAllGlobals() }
  })

  it('保存和删除必须读回本次写入，不能凭旧槽报告成功', () => {
    const kv = memKV()
    saveNamedLayout('Work', sampleBlob, kv)
    kv.setItem = () => {}
    expect(saveNamedLayout('Work', { ...sampleBlob, space: 'notes' }, kv)).toBe(false)
    expect(deleteNamedLayout('Work', kv)).toBe(false)
    expect(loadNamedLayout('Work', kv)).toEqual(sampleBlob)
    expect(deleteNamedLayout('Notes', kv)).toBe(true)
  })

  it('不同的损坏原文分开留存，清除原键后可以重新保存', () => {
    const kv = memKV()
    const backup = `lcl_layout_backup:${NAMED_LAYOUTS_KEY}`
    for (const raw of ['{', '[', '{']) {
      kv.setItem(NAMED_LAYOUTS_KEY, raw)
      listNamedLayouts(kv)
    }
    expect(kv.getItem(backup)).toBe('{')
    expect(kv.getItem(`${backup}:1`)).toBe('[')
    expect(kv.getItem(`${backup}:2`)).toBeNull()
    kv.removeItem(NAMED_LAYOUTS_KEY)
    saveNamedLayout('space:work', sampleBlob, kv)
    expect(loadNamedLayout('space:work', kv)).toEqual(sampleBlob)
  })

  it('只改可读的目标，保留未识别的条目和其他布局的原格式', () => {
    const kv = memKV()
    const broken = { ...sampleBlob, sidebars: { ...sampleBlob.sidebars, bottom: null } }
    const original = { 'space:other': { version: 7 }, 'space:legacy': dockviewBlob, 'space:work': sampleBlob, 'space:broken': broken }
    kv.setItem(NAMED_LAYOUTS_KEY, JSON.stringify(original))
    expect(listNamedLayouts(kv)['space:legacy']?.version).toBe(4)
    expect(loadNamedLayout('space:other', kv)).toBeNull()
    saveNamedLayout('space:notes', sampleBlob, kv)
    expect(JSON.parse(kv.getItem(NAMED_LAYOUTS_KEY)!)).toEqual({ ...original, 'space:notes': sampleBlob })
    saveNamedLayout('space:other', sampleBlob, kv)
    deleteNamedLayout('space:other', kv)
    deleteNamedLayout('space:notes', kv)
    expect(JSON.parse(kv.getItem(NAMED_LAYOUTS_KEY)!)).toEqual(original)
  })

  it('序列化时原表变了就放弃这次写入', () => {
    const kv = memKV()
    const dockview = { toJSON() { kv.setItem(NAMED_LAYOUTS_KEY, '{'); return dockviewBlob } }
    saveNamedLayout('space:work', { ...sampleBlob, dockview }, kv)
    expect(kv.getItem(NAMED_LAYOUTS_KEY)).toBe('{')
  })
})
