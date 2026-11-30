// @vitest-environment happy-dom
/** 待办清单的标题列是待办 Chat Box(format: 'inline')写的行内 Markdown(11-21):表格里照格式显示,看板等视图读纯文字;
 *  不是待办清单的表(不在日历里 / 没有完成列)的文本格照旧只认 [[双链]],`**` 原样显示。真挂 DatabaseEmbed,dbStore 直接喂数据。 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { createHash, webcrypto } from 'node:crypto'
import * as React from 'react'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { DbFile } from '@amadeus-shared/db/schema'
import type { VaultCfg } from '../../store/calendarConfigStore'

const account = vi.hoisted(() => ({
  id: null as string | null,
  relay: undefined as undefined | (() => void),
  prepare: undefined as undefined | (() => void),
}))
vi.mock('../../../services/engine/targets', async (orig) => ({
  ...(await orig<typeof import('../../../services/engine/targets')>()),
  accountStorageId: () => account.id,
  onAccountStorageChanged: (cb: () => void) => { account.relay = cb },
}))
vi.mock('../../../services/accountTransition', () => ({ onAccountWillChange: (cb: () => void) => { account.prepare = cb } }))
vi.mock('../../store/calendarSettingsIo', async (orig) => ({
  ...(await orig<typeof import('../../store/calendarSettingsIo')>()),
  engineSettingsTransport: { read: async () => ({ status: 'unknown' }), write: vi.fn() },
}))
vi.mock('../../api', () => ({ amadeus: {} }))
await import('./DatabaseEmbed') // 收集阶段先转译整张模块图,见 dbCellWikilink.test
const g = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean; React: typeof React }
g.IS_REACT_ACT_ENVIRONMENT = true
g.React = React

const REF = '待办.db'
const VAULT = '/fixture/vault'
const DEVICE_SLOT = 'amadeus.calendar.cfg'
const keyOf = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 32)
const config = (member: { dateCol: string; checkboxCol?: string } | null): VaultCfg =>
  ({ colors: {}, hidden: [], defaultDbPath: null, members: member ? { [REF]: member } : {}, migrated: true })
const TITLE = '**会前材料**：设计 [[评审议程]] snake_case'
const mkDb = (): DbFile => ({
  version: 1, name: '待办',
  columns: [{ id: 'name', name: '事项', type: 'text' }, { id: 'date', name: '日期', type: 'calendarDate' }, { id: 'done', name: '完成', type: 'checkbox' }],
  rows: [{ id: 'r1', cells: { name: TITLE } }],
} as unknown as DbFile)

let root: Root | null = null
const host = (): HTMLElement => document.getElementById('host')!

async function mount(member?: { dateCol: string; checkboxCol?: string } | null): Promise<void> {
  const { DatabaseEmbed } = await import('./DatabaseEmbed')
  const { useDbStore } = await import('../../store/dbStore')
  const { usePageStore } = await import('../../store/pageStore')
  const { useCalendarConfig } = await import('../../store/calendarConfigStore')
  usePageStore.setState({ pages: ['评审议程.md'], vaultRoot: VAULT }) // first: a vault switch clears the db store
  useDbStore.setState({ entries: { [REF]: { status: 'ok', path: REF, data: mkDb() } } })
  if (member !== undefined) localStorage.setItem(DEVICE_SLOT, JSON.stringify({ [VAULT]: config(member) }))
  useCalendarConfig.setState({ byVault: member === undefined ? {} : { [VAULT]: config(member) } })
  document.body.innerHTML = '<div id="host"></div>'
  root = createRoot(host())
  await act(async () => { root!.render(createElement(DatabaseEmbed, { target: REF, pagePath: 'n.md' })) })
}

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  account.id = null
  account.prepare?.()
  account.relay?.()
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('待办清单标题列的行内 Markdown', () => {

  it('在日历里、有完成列:表格照格式显示,双链可点,没有标记符号', async () => {
    await mount({ dateCol: 'date', checkboxCol: 'done' })
    const cell = host().querySelector('.amx-db-value-text')!
    expect(cell.querySelector('strong')?.textContent).toBe('会前材料')
    expect(cell.querySelector('.amx-db-wikilink')?.textContent).toBe('评审议程')
    expect(cell.textContent).toBe('会前材料：设计 评审议程 snake_case')
  })
  it('点进编辑态:输入框里是原文(带标记)', async () => {
    await mount({ dateCol: 'date', checkboxCol: 'done' })
    await act(async () => { host().querySelector<HTMLElement>('.amx-db-value-display')!.click() })
    expect(host().querySelector<HTMLInputElement>('.amx-db-input')!.value).toBe(TITLE)
  })
  it('只在日历里、没有完成列(纯日程表):照旧,`**` 原样', async () => {
    await mount({ dateCol: 'date' })
    const cell = host().querySelector('.amx-db-value-text')!
    expect(cell.querySelector('strong')).toBeNull()
    expect(cell.textContent).toBe('**会前材料**：设计 评审议程 snake_case')
  })
  it('映射的完成列已删(review 11-21):不再算待办清单,照旧', async () => {
    await mount({ dateCol: 'date', checkboxCol: 'gone' })
    expect(host().querySelector('.amx-db-value-text strong')).toBeNull()
  })
  it('不在日历里:照旧', async () => {
    await mount(null)
    expect(host().querySelector('.amx-db-value-text strong')).toBeNull()
  })
})

function desktopStarting(): void {
  vi.stubGlobal('tangu', { authStatus: async () => ({ loggedIn: true }) })
  vi.stubGlobal('crypto', webcrypto)
  account.id = null
  account.prepare?.()
  account.relay?.()
}
async function openPicker(): Promise<HTMLButtonElement> {
  await act(async () => host().querySelector<HTMLButtonElement>('[aria-label="view settings"]')!.click())
  const button = [...document.querySelectorAll('button')].find((el) => el.textContent === '添加到日历 Space')
  expect(button).toBeDefined()
  await act(async () => button!.click())
  return document.querySelector<HTMLButtonElement>('.amx-calpick-ok')!
}

describe('桌面数据库块的日历设置入口', () => {
  it('首次只打开数据库块也加载当前账号镜像并渲染待办标题', async () => {
    desktopStarting()
    const { calendarMirrorKey, useCalendarConfig } = await import('../../store/calendarConfigStore')
    const key = keyOf('account-a')
    localStorage.setItem(calendarMirrorKey(key, VAULT), JSON.stringify({
      [VAULT]: { ...config({ dateCol: 'date', checkboxCol: 'done' }), owner: key },
    }))
    account.id = 'account-a'
    account.relay?.()
    await mount()
    await act(async () => { await vi.waitFor(() => expect(useCalendarConfig.getState().byVault[VAULT]?.members[REF]?.checkboxCol).toBe('done')) })
    expect(host().querySelector('.amx-db-value-text strong')?.textContent).toBe('会前材料')
  })

  it('中转账号未返回时确认会等待，作用域就绪并写入才关闭', async () => {
    desktopStarting()
    await mount()
    const confirm = await openPicker()
    await act(async () => confirm.click())
    expect(confirm.disabled).toBe(true)
    expect(document.querySelector('.amx-calpick')).toBeTruthy()
    expect(localStorage.getItem(DEVICE_SLOT)).toBeNull()
    const { calendarMirrorKey, calendarSettingsSync } = await import('../../store/calendarConfigStore')
    await act(async () => {
      account.id = 'account-b'
      account.relay?.()
      await calendarSettingsSync.tick(VAULT)
    })
    const slot = calendarMirrorKey(keyOf('account-b'), VAULT)
    expect(JSON.parse(localStorage.getItem(slot)!)[VAULT].members[REF]).toEqual({ dateCol: 'date' })
    expect(document.querySelector('.amx-calpick')).toBeNull()
  })

  it('身份持续未知时显示失败并保留选择器，设备设置原样', async () => {
    vi.useFakeTimers()
    desktopStarting()
    await mount()
    const confirm = await openPicker()
    await act(async () => confirm.click())
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(document.querySelector('.amx-calpick [role="alert"]')?.textContent).toContain('无法保存日历设置')
    expect(confirm.disabled).toBe(false)
    expect(localStorage.length).toBe(0)
  })
})
