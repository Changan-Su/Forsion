// @vitest-environment happy-dom
/** ctx.databases / ctx.noteTasks:订阅不引发重读风暴(一张坏表)、ready 区分「还在加载」与「真没有表」、
 *  写口的信任边界(未知列 / 盖章列 / 非法值一律 false)、删除的撤销只生效一次且不跨库、笔记任务改动的校验。 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { DbFile } from '@amadeus-shared/db/schema'
import type { MdMark } from '@amadeus-shared/mdMarks'

let disk: DbFile
let version = 'v0'
const readDatabase = vi.fn(async (p: string) => (p === 'T.db'
  ? { status: 'ok' as const, path: 'T.db', data: structuredClone(disk), version }
  : { status: 'missing' as const }))
const writeDatabaseCas = vi.fn(async (_p: string, d: DbFile) => { disk = structuredClone(d); version += '+'; return { ok: true, version } })
const patchMarkIpc = vi.fn(async () => true)
const listMarks = vi.fn(async (): Promise<MdMark[]> => [])
vi.mock('../api', () => ({
  amadeus: {
    get readDatabase() { return readDatabase },
    get writeDatabaseCas() { return writeDatabaseCas },
    writeDatabase: async () => {},
    get listMarks() { return listMarks },
    get patchMark() { return patchMarkIpc },
    onDbExternalChange: undefined,
  },
}))
vi.mock('../store/automationKick', () => ({ kickAutomation: () => {}, setAutomationKick: () => {} }))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))

const { useDbStore } = await import('../store/dbStore')
const { usePageStore } = await import('../store/pageStore')
const { useMdMarkStore } = await import('../store/mdMarkStore')
const { createDatabasesApi, createNoteTasksApi, pluginDbStep } = await import('./pluginData')

const base = (): DbFile => ({
  version: 1,
  name: 'T',
  columns: [
    { id: 'c1', name: '名称', type: 'text' },
    { id: 'd1', name: '日期', type: 'calendarDate' },
    { id: 'no', name: '编号', type: 'autonumber', prefix: 'E-' },
  ],
  rows: [{ id: 'r1', cells: { c1: '甲', d1: '2026-09-01', no: 3 } }],
})
const scope = { alive: () => true, own: (off: () => void) => off }
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const rowsNow = (): DbFile['rows'] => (useDbStore.getState().entries['T.db'].data as DbFile).rows

describe('ctx.databases', () => {
  beforeEach(() => {
    disk = base()
    version = 'v0'
    vi.clearAllMocks()
    useDbStore.setState({ entries: {} })
    usePageStore.setState({ vaultRoot: '/V', vaultSide: 'local', files: ['T.db', 'Broken.db'], filesPendingFor: null })
  })
  afterEach(async () => { await useDbStore.getState().flushAll() })

  it('一张坏表(missing)只读一次,不跟着每次 store 变化重读;ready 在两张都落定后才为真', async () => {
    const api = createDatabasesApi(scope)
    const seen: Array<{ ready: boolean; n: number }> = []
    const off = api.subscribe((s) => seen.push({ ready: s.ready, n: s.databases.length }))
    await flush(); await flush()
    expect(readDatabase.mock.calls.filter((c) => c[0] === 'Broken.db')).toHaveLength(1)
    expect(seen[0]).toEqual({ ready: false, n: 0 })
    expect(seen.at(-1)).toEqual({ ready: true, n: 1 })
    // 再改一格:触发回调,但不会再去读那张坏表
    api.setCell('T.db', 'r1', 'c1', '乙')
    await flush()
    expect(readDatabase.mock.calls.filter((c) => c[0] === 'Broken.db')).toHaveLength(1)
    off()
  })

  it('库里真没有表:ready 为真、列表为空', async () => {
    usePageStore.setState({ files: ['a.md'] })
    const seen: boolean[] = []
    createDatabasesApi(scope).subscribe((s) => seen.push(s.ready))()
    expect(seen).toEqual([true])
  })

  it('setCell 的信任边界:未知表 / 行 / 列、盖章列、非法值都不写', async () => {
    await useDbStore.getState().reload('T.db', 'T.db')
    const api = createDatabasesApi(scope)
    expect(api.setCell('Nope.db', 'r1', 'c1', 'x')).toBe(false)
    expect(api.setCell('T.db', 'rX', 'c1', 'x')).toBe(false)
    expect(api.setCell('T.db', 'r1', 'zz', 'x')).toBe(false)
    expect(api.setCell('T.db', 'r1', 'no', 9)).toBe(false)
    expect(api.setCell('T.db', 'r1', 'c1', { evil: 1 } as never)).toBe(false)
    expect(api.setCell('/T.db', 'r1', 'd1', '2026-10-20')).toBe(true) // 路径归一
    expect(rowsNow()[0].cells).toMatchObject({ c1: '甲', d1: '2026-10-20', no: 3 })
  })

  it('addRow 只收已有列;删除给一次性撤销,换了库不撤', async () => {
    await useDbStore.getState().reload('T.db', 'T.db')
    const api = createDatabasesApi(scope)
    const id = await api.addRow('T.db', { d1: '2026-10-21', ghost: 'x' }, '新行')
    expect(rowsNow().find((r) => r.id === id)?.cells).toMatchObject({ c1: '新行', d1: '2026-10-21', no: 4 })
    expect(rowsNow().find((r) => r.id === id)?.cells).not.toHaveProperty('ghost')

    const undo = api.deleteRow('T.db', 'r1')!
    expect(rowsNow().some((r) => r.id === 'r1')).toBe(false)
    undo(); undo()
    expect(rowsNow().filter((r) => r.id === 'r1')).toHaveLength(1)

    const undo2 = api.deleteRow('T.db', 'r1')!
    usePageStore.setState({ vaultSide: 'cloud' }) // 换到另一侧的库(同一份内存表还在,撤了就会写进去)
    undo2()
    expect(rowsNow().some((r) => r.id === 'r1')).toBe(false)
  })

  it('conditional cells reject a stale value without changing the snapshot or disk', async () => {
    await useDbStore.getState().reload('T.db', 'T.db')
    const api = createDatabasesApi(scope)
    expect(api.setCell('T.db', 'r1', 'c1', '乙', { value: '旧值' })).toBe(false)
    expect(rowsNow()[0].cells.c1).toBe('甲')
    expect(api.setCell('T.db', 'r1', 'c1', '乙', { value: '甲' })).toBe(true)
    await useDbStore.getState().flushAll()
    expect(disk.rows[0].cells.c1).toBe('乙')
    expect(api.setCell('T.db', 'r1', 'c1', '丙', { value: '甲' })).toBe(false)
    expect(rowsNow()[0].cells.c1).toBe('乙')
  })

  it('addColumn:和行写入同一条路 —— 刚加还没落盘的行不丢;新列马上能写;笔记视图 / 坏类型不加', async () => {
    await useDbStore.getState().reload('T.db', 'T.db')
    const api = createDatabasesApi(scope)
    const rowId = await api.addRow('T.db', {}, '刚加的')
    const col = api.addColumn!('T.db', { name: '标签', type: 'multiselect' })!
    expect(col).toBeTruthy()
    expect(api.setCell('T.db', rowId!, col, ['工作'], { value: undefined })).toBe(true)
    expect(api.addColumn!('T.db', { name: 'x', type: 'page' })).toBeNull()
    expect(api.addColumn!('T.db', { name: ' ', type: 'text' })).toBeNull()
    expect(api.addColumn!('Nope.db', { name: 'x', type: 'text' })).toBeNull()
    await useDbStore.getState().flushAll()
    expect(disk.columns.at(-1)).toMatchObject({ id: col, name: '标签', type: 'multiselect' })
    expect(disk.rows.find((r) => r.id === rowId)?.cells[col]).toEqual(['工作'])
  })

  it('readBody / setBody:只写经典表;expected 对不上不写;落盘重放时正文已被改过也不写', async () => {
    await useDbStore.getState().reload('T.db', 'T.db')
    const api = createDatabasesApi(scope)
    expect(api.readBody!('T.db', 'r1')).toBe('')
    expect(api.readBody!('T.db', 'nope')).toBeNull()
    expect(api.setBody!('T.db', 'r1', '- [ ] a', { body: '别的' })).toBe(false)
    expect(api.setBody!('T.db', 'nope', 'x')).toBe(false)
    expect(api.setBody!('T.db', 'r1', 1 as unknown as string)).toBe(false)
    expect(api.setBody!('T.db', 'r1', '- [ ] a', { body: '' })).toBe(true)
    expect(api.readBody!('T.db', 'r1')).toBe('- [ ] a')
    await useDbStore.getState().flushAll()
    expect(disk.rows[0].body).toBe('- [ ] a')
    // 同一份 expected 第二次:当前正文已变 → 拒
    expect(api.setBody!('T.db', 'r1', '- [x] a', { body: '' })).toBe(false)
    expect(api.setBody!('T.db', 'r1', '- [x] a', { body: '- [ ] a' })).toBe(true)
    expect(api.readBody!('T.db', 'r1')).toBe('- [x] a')
  })

  it('mutate:和表格同一个写口 —— 改列名、加选项、挪行、建视图一次写完;盖章列伪造不了;刚加没落盘的行不丢', async () => {
    await useDbStore.getState().reload('T.db', 'T.db')
    const api = createDatabasesApi(scope)
    const fresh = await api.addRow('T.db', {}, '刚加的')
    const newRow = 'r-new', view = 'v-board'
    expect(api.mutate!('T.db', (d) => {
      d.columns[0].name = '事项' // 原地改也行:拿到的是拷贝
      d.columns.push({ id: 's1', name: '状态', type: 'select', options: ['待办', '完成'] })
      d.rows.unshift({ id: newRow, cells: { c1: '乙', no: 99, s1: '待办' } })
      d.rows[2].cells.no = 42
      d.views = [{ id: view, name: '看板', type: 'kanban', groupBy: 's1' }]
      return d
    })).toBe(true)
    const now = useDbStore.getState().entries['T.db'].data as DbFile
    expect(now.columns.map((c) => c.name)).toEqual(['事项', '日期', '编号', '状态'])
    expect(now.rows.map((r) => r.id)).toEqual([newRow, 'r1', fresh])
    expect(now.rows.find((r) => r.id === 'r1')?.cells.no).toBe(3) // 已有行的编号不让改
    expect(now.rows.find((r) => r.id === newRow)?.cells.no).not.toBe(99) // 新行的编号由宿主盖
    await useDbStore.getState().flushAll()
    expect(disk.views).toEqual([{ id: view, name: '看板', type: 'kanban', groupBy: 's1' }])
    expect(disk.rows.map((r) => r.id)).toEqual([newRow, 'r1', fresh])
  })

  it('mutate 不收的:换掉首列、id 重复、结构不对、回调抛错、改成笔记视图、没改动、找不到的表', async () => {
    await useDbStore.getState().reload('T.db', 'T.db')
    const api = createDatabasesApi(scope)
    const before = structuredClone(useDbStore.getState().entries['T.db'].data)
    vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(api.mutate!('T.db', (d) => ({ ...d, columns: [...d.columns].reverse() }))).toBe(false)
    expect(api.mutate!('T.db', (d) => ({ ...d, rows: [...d.rows, { id: 'r1', cells: {} }] }))).toBe(false)
    expect(api.mutate!('T.db', (d) => ({ ...d, rows: 'nope' } as unknown as DbFile))).toBe(false)
    expect(api.mutate!('T.db', () => { throw new Error('boom') })).toBe(false)
    expect(api.mutate!('T.db', (d) => ({ ...d, source: { folder: 'Notes' } }))).toBe(false)
    expect(api.mutate!('T.db', () => null)).toBe(false)
    expect(api.mutate!('T.db', (d) => ({ ...d, columns: d.columns.map((c, i) => i ? c : { ...c, type: 'updated' as const }) }))).toBe(false)
    expect(api.mutate!('T.db', (d) => ({ ...d, rows: d.rows.filter((r) => r.cells.c1 !== '没有这行') }))).toBe(false) // 内容没变 = 不排队
    expect(writeDatabaseCas).not.toHaveBeenCalled()
    expect(pluginDbStep({ ...base(), source: { folder: 'N' } } as DbFile, (d) => ({ ...d, source: undefined }))).toBeNull() // 重放时输入已是笔记视图
    // tableId is host-owned (a card's to-do target is bound to it): a plugin can neither drop nor change it, and a rebuild that only
    // loses it changes nothing (no write is queued).
    const tagged = { ...base(), tableId: 'T1' }
    expect(pluginDbStep(tagged, ({ tableId: _t, ...rest }) => rest as DbFile)).toBe(tagged)
    expect(pluginDbStep(tagged, (d) => ({ ...d, tableId: 'T2' }))).toBe(tagged)
    expect(pluginDbStep(tagged, (d) => ({ ...d, name: 'Renamed', tableId: undefined }))).toMatchObject({ name: 'Renamed', tableId: 'T1' })
    expect(pluginDbStep(base(), (d) => ({ ...d, tableId: 'forged' }))).not.toHaveProperty('tableId')
    expect(api.mutate!('Nope.db', (d) => d)).toBe(false)
    expect(useDbStore.getState().entries['T.db'].data).toEqual(before)
    vi.restoreAllMocks()
  })

  it('mutate 落盘前撞上别人的新版本:重读后把 fn 重放到新数据上,别人刚加的行还在', async () => {
    await useDbStore.getState().reload('T.db', 'T.db')
    const api = createDatabasesApi(scope)
    expect(api.mutate!('T.db', (d) => ({ ...d, columns: d.columns.map((c) => c.id === 'c1' ? { ...c, name: '事项' } : c) }))).toBe(true)
    // 别的写者在防抖窗口里往磁盘加了一行,版本号变了 —— 第一次 CAS 失败,宿主重读后重放
    disk = { ...disk, rows: [...disk.rows, { id: 'other', cells: { c1: '别人加的' } }] }; version = 'v-other'
    writeDatabaseCas.mockImplementationOnce(async () => ({ ok: false, conflict: true, version } as never))
    await useDbStore.getState().flushAll()
    expect(writeDatabaseCas).toHaveBeenCalledTimes(2) // 第一次撞版本,重读重放后第二次写成
    expect(disk.columns[0].name).toBe('事项')
    expect(disk.rows.map((r) => r.id)).toContain('other')
  })

  it('快照是拷贝:插件原地改它不动宿主的表;插件停用后旧撤销函数不再写', async () => {
    await useDbStore.getState().reload('T.db', 'T.db')
    let snap: { databases: Array<{ rows: Array<{ cells: Record<string, unknown> }> }> } | null = null
    createDatabasesApi(scope).subscribe((x) => { snap = x })()
    snap!.databases[0].rows[0].cells.no = 999
    expect(rowsNow()[0].cells.no).toBe(3)

    let alive = true
    const api = createDatabasesApi({ alive: () => alive, own: (off) => off })
    const undo = api.deleteRow('T.db', 'r1')!
    alive = false
    undo()
    expect(rowsNow().some((r) => r.id === 'r1')).toBe(false)
  })
})

describe('ctx.noteTasks.subscribe', () => {
  it('withdraws the old tasks and edits on a root change and keeps a failed index unknown', async () => {
    vi.useFakeTimers()
    const api = createNoteTasksApi(scope)
    const received = vi.fn()
    const off = api.subscribe(received)
    try {
      usePageStore.setState({ vaultRoot: 'Notes' })
      listMarks.mockResolvedValueOnce([{ path: 'Today.md', title: 'Today', heading: '', text: 'Task', isTask: true,
        checked: false, due: '2026-10-20', line: 1, raw: '- [ ] Task @2026-10-20', occ: 0 }])
      await useMdMarkStore.getState().load()
      const old = useMdMarkStore.getState().marks[0]
      expect(api.update('Today.md:1', { checked: true })).toBe(true)
      usePageStore.setState({ vaultRoot: 'Work' })
      expect(received).toHaveBeenLastCalledWith({ ready: false, tasks: [] })
      expect(useMdMarkStore.getState().overlay).toEqual({})
      expect(api.update('Today.md:1', { checked: true })).toBe(false)
      useMdMarkStore.getState().patch(old, { checked: true })
      listMarks.mockRejectedValueOnce(Error('vault-index-incomplete'))
      await vi.advanceTimersByTimeAsync(500)
      expect(received).toHaveBeenLastCalledWith({ ready: false, tasks: [] })
      expect(useMdMarkStore.getState().ready).toBe(false)
      expect(patchMarkIpc).not.toHaveBeenCalled()
    } finally { off(); vi.useRealTimers() }
  })

  it('ready 同 ctx.databases:库没恢复时为假(空列表 ≠ 没有任务),订阅自己重拉过当前库才为真,换库那一刻翻回假', async () => {
    vi.useFakeTimers()
    try {
      usePageStore.setState({ vaultRoot: null })
      await useMdMarkStore.getState().load() // 库没恢复时也拉过一次:store 自己的 ready 已为真
      const seen: boolean[] = []
      const off = createNoteTasksApi(scope).subscribe((s) => seen.push(s.ready))
      expect(seen).toEqual([false])
      await vi.advanceTimersByTimeAsync(300) // 订阅自己那一发重拉:库仍没恢复 → 仍是假
      expect(seen.at(-1)).toBe(false)
      usePageStore.setState({ vaultRoot: '/V' }) // 不手动 load:靠订阅的换库重拉翻真
      await vi.advanceTimersByTimeAsync(300)
      expect(seen.at(-1)).toBe(true)
      usePageStore.setState({ vaultRoot: '/W' })
      expect(seen.at(-1)).toBe(false)
      await vi.advanceTimersByTimeAsync(300)
      expect(seen.at(-1)).toBe(true)
      off()
    } finally { vi.useRealTimers() }
  })
})

describe('ctx.noteTasks.update', () => {
  const mark = (over: Partial<MdMark> = {}): MdMark => ({ path: 'n.md', title: 'n', heading: '', text: '交周报', isTask: true, checked: false, due: '2026-10-20', line: 3, raw: '- [ ] 交周报 @2026-10-20', occ: 0, ...over })
  beforeEach(() => { useMdMarkStore.setState({ marks: [mark(), mark({ line: 5, isTask: false, raw: '交周报 @2026-10-20' })], overlay: {}, ready: true }) })

  it('只认得到的 id、真任务才能勾、日期必须是真实存在的日子', () => {
    const api = createNoteTasksApi(scope)
    expect(api.update('n.md:9', { checked: true })).toBe(false)
    expect(api.update('n.md:5', { checked: true })).toBe(false)
    expect(api.update('n.md:3', { due: '2026-02-30' })).toBe(false)
    expect(api.update('n.md:3', { due: '2026-10-20/oops' })).toBe(false)
    expect(api.update('n.md:3', {})).toBe(false)
    expect(api.update('n.md:3', { checked: true, due: '2026-10-21T09:00' })).toBe(true)
    expect(useMdMarkStore.getState().overlay['n.md:3']).toEqual({ checked: true, due: '2026-10-21T09:00' })
  })

  it('空日期 = 清日期:任务行收(回写成 @todo),普通行不收', () => {
    const api = createNoteTasksApi(scope)
    expect(api.update('n.md:5', { due: '' })).toBe(false)
    expect(api.update('n.md:3', { due: '' })).toBe(true)
    expect(useMdMarkStore.getState().overlay['n.md:3']).toEqual({ due: '' })
  })

  it('子任务:给 parentId 与 tags,没写 @ 的子任务也能勾', () => {
    useMdMarkStore.setState({ marks: [mark({ tags: ['工作'] }), mark({ line: 4, text: '子项', due: '', parentId: 'n.md:3', raw: '  - [ ] 子项' })], overlay: {}, ready: true })
    let tasks: Array<{ id: string; parentId?: string; tags?: string[] }> = []
    createNoteTasksApi(scope).subscribe((x) => { tasks = x.tasks })()
    expect(tasks.map((t) => [t.id, t.parentId ?? null, t.tags])).toEqual([['n.md:3', null, ['工作']], ['n.md:4', 'n.md:3', []]])
    expect(createNoteTasksApi(scope).update('n.md:4', { checked: true })).toBe(true)
    expect(useMdMarkStore.getState().overlay['n.md:4']).toEqual({ checked: true })
  })

  it('防抖期间换了库:排着的改动丢掉,不写到新库同位置的另一条上', async () => {
    vi.useFakeTimers()
    try {
      usePageStore.setState({ vaultRoot: '/A' })
      useMdMarkStore.setState({ marks: [mark()], ready: true })
      expect(createNoteTasksApi(scope).update('n.md:3', { checked: true })).toBe(true)
      usePageStore.setState({ vaultRoot: '/B' })
      await vi.advanceTimersByTimeAsync(500)
      expect(patchMarkIpc).not.toHaveBeenCalled()
      expect(useMdMarkStore.getState().overlay['n.md:3']).toBeUndefined()
    } finally { vi.useRealTimers() }
  })

  it('checks the root again when the editor finishes saving before a task update', async () => {
    vi.useFakeTimers()
    const original = usePageStore.getState().flushSave
    const save = vi.fn(async () => { usePageStore.setState({ vaultRoot: 'Work' }) })
    patchMarkIpc.mockClear()
    try {
      usePageStore.setState({ vaultRoot: 'Notes', flushSave: save })
      useMdMarkStore.setState({ marks: [mark()], ready: true })
      expect(createNoteTasksApi(scope).update('n.md:3', { checked: true })).toBe(true)
      await vi.advanceTimersByTimeAsync(500)
      expect(patchMarkIpc).not.toHaveBeenCalled()
      expect(save).toHaveBeenCalledOnce()
    } finally { usePageStore.setState({ flushSave: original }); vi.useRealTimers() }
  })
})
