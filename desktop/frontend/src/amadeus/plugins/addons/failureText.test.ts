// @vitest-environment happy-dom
/**
 * G-ui ⑦:拓展那几条路上主进程的英文原文不进界面(中文界面也是英文那几句)。
 *  ① 认得的三句(留不了底 ADDON_KEEP_FAILED、挪开了没挪回 'moved'、装着的那份读不出)和 rebase 回包的 code → 中英成对的人话,
 *    说清发生了什么、装着的那份动没动、能做什么;认不出的给通用的一句,原文只进开发日志。
 *    ADDON_KEEP_FAILED 从主进程那份常量只读拿来比(两边别漂)。
 *  ② 真调用点:rebase.ts 的「退回适配前」(restoreAddonRebase)、换上后没过又换不回(swapAddonRebase)弹的那句 —— 中文界面下 toast 不带英文原文。
 *  ③ 商店装 / 退回那两处(MarketModal)的取词:拓展那条路、开关开着才换;别的条目、开关关着照旧原文(逐字不变)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// 换上后的重载:列插件那一下抛错(重载失败 → 体检没过 → 换回);重载后的广播不发
vi.mock('../../api', () => ({ amadeus: { listPlugins: async () => { throw new Error('list failed') } } }))
vi.mock('../../../amadeusPlugins', () => ({ announceExtensionsChanged: vi.fn() }))
import { ADDON_KEEP_FAILED, PLUGIN_KEEP_FAILED } from '../../../../../electron/marketInstall'
import { setLocaleGlobal } from '../../../i18n'
import { useApp } from '../../../stores/appStore'
import type { AmadeusPlugin } from '../types'
import { usePluginStore } from '../pluginStore'
import { addonFailureText, knownAddonFailure, marketAddonFailText } from './failureText'
import { setAddonsEnabledForTest } from './flag'
import { resetAddonRebaseForTest, restoreAddonRebase, swapAddonRebase } from './rebase'
import { useAddonRebase, type RebaseJobView } from './rebaseState'

const IPC = (msg: string) => new Error(`Error invoking remote method 'market:install': Error: ${msg}`)
const MOVED = 'the installed copy was moved aside and could not be put back yet; it is kept in add-on job 0123456789abcdef and the next start puts it back: EBUSY: resource busy'
const UNREADABLE = 'install: the installed copy could not be read'
/** 英文词(产品名 Forsion 除外)。 */
const ENGLISH = /(?!Forsion\b)\b[A-Za-z]{4,}/

describe('① 认得的几句 → 人话;认不出 → 通用的一句,原文进开发日志', () => {
  afterEach(() => { setLocaleGlobal('zh'); vi.restoreAllMocks() })
  it.each([true, false])('G2 PLUGIN_KEEP_FAILED ordinary updates are localized, switch %s', (on) => {
    setAddonsEnabledForTest(on)
    try {
      const fallback = (e: unknown) => (e as Error).message
      for (const suffix of [' (unreadable)', ' (failed)']) {
        const e = IPC(PLUGIN_KEEP_FAILED + suffix)
        const text = marketAddonFailText(e, false, fallback)
        expect(text).toBe('没能备份旧版本，所以这次没有更新。装着的那份没动，可以稍后再试。')
        expect(text).not.toMatch(ENGLISH)
      }
      const other = IPC(UNREADABLE)
      expect(marketAddonFailText(other, false, fallback)).toBe(other.message)
      if (!on) expect(marketAddonFailText(other, true, fallback)).toBe(other.message)
      setLocaleGlobal('en')
      expect(marketAddonFailText(IPC(PLUGIN_KEEP_FAILED + ' (failed)'), false, fallback)).toContain('The installed copy is unchanged.')
    } finally { setAddonsEnabledForTest(undefined) }
  })
  it('三句英文原文(含主进程那份常量)在中文界面下都换成中文,一个英文词都不剩', () => {
    for (const raw of [`${ADDON_KEEP_FAILED}: the copy that is installed can't be kept (the backup folder can't be written), so nothing was replaced: EACCES`, MOVED, UNREADABLE]) {
      const text = knownAddonFailure(IPC(raw))!
      expect(text).toBeTruthy()
      expect(text).not.toMatch(ENGLISH)
    }
    expect(knownAddonFailure(IPC(`${ADDON_KEEP_FAILED}: x`))).toContain('装着的那份原样没动')
    expect(knownAddonFailure(IPC(MOVED))).toContain('下次启动 Forsion 时会自动放回')
    expect(knownAddonFailure(IPC(UNREADABLE))).toContain('读不出装着的那份')
  })
  it('拓展带工具和技能:主进程那几句原文(共享常量)都认得,中文界面说清楚怎么办', async () => {
    const { ADDON_ENGINE_HALF_REASON, ADDON_AGENTS_REASON, ADDON_ENGINE_MIN_APP_REASON } = await import('../../../../../shared/amadeus/ipc')
    const { ADDON_ENGINE_IN_PLACE_REASON } = await import('../../../../../electron/marketInstall')
    expect(knownAddonFailure(IPC(`install: ${ADDON_ENGINE_HALF_REASON}`))).toContain('还没打开「拓展的工具和技能」')
    expect(knownAddonFailure(IPC(`install: ${ADDON_AGENTS_REASON}`))).toContain('不能带')
    expect(knownAddonFailure(IPC(`install: ${ADDON_ENGINE_MIN_APP_REASON}`))).toContain('最低 Forsion 版本')
    expect(knownAddonFailure(IPC(ADDON_ENGINE_IN_PLACE_REASON))).toContain('先在设置 › 插件里卸载它')
  })
  it('英文界面:同一句的英文,接在冒号后面(首字母小写)', () => {
    setLocaleGlobal('en')
    expect(knownAddonFailure(IPC(`${ADDON_KEEP_FAILED}: x`))).toBe('couldn’t keep a backup of the installed copy first, so nothing was reinstalled. The installed copy is unchanged; try again later.')
  })
  it('rebase 回包按 code 认;认不出的 → 通用的一句,原文只进 console', () => {
    expect(knownAddonFailure({ ok: false, code: 'no-backup', error: 'the copy kept before the swap is gone' })).toContain('换上前留的那份')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const text = addonFailureText({ ok: false, code: 'io', error: 'EIO: i/o error, rename' }, 'restore')
    expect(text).toBe('没有完成，详细原因记在开发日志里。可以稍后再试。')
    expect(warn.mock.calls.flat().join(' ')).toContain('EIO: i/o error, rename')
  })
})

describe('② 真调用点:适配的换回 / 换上后换不回弹的那句', () => {
  const report = vi.fn(async () => ({ ok: true }))
  let toast: ReturnType<typeof vi.spyOn>
  const job = (over: Partial<RebaseJobView> = {}): RebaseJobView => ({
    id: '0123456789abcdef', addon: { id: 'anki', packageId: 'anki', name: 'Anki 同步', version: '0.1.0' }, source: { kind: 'plain', dir: '/x' },
    copyDir: '/x/copy', bases: [], reason: 'mismatch', createdAt: 1, updatedAt: 1, phase: 'swapped', inbox: [], ...over,
  }) as RebaseJobView
  beforeEach(() => {
    setAddonsEnabledForTest(true)
    resetAddonRebaseForTest()
    toast = vi.spyOn(useApp.getState(), 'toast').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    usePluginStore.setState({ plugins: [{ id: 'anki', name: 'Anki 同步', version: '0.1.0', extends: [{ id: 'flashcards' }], setup: () => {} } as unknown as AmadeusPlugin] })
  })
  afterEach(() => {
    toast.mockRestore(); vi.restoreAllMocks()
    delete (window as unknown as { tangu?: unknown }).tangu
    useAddonRebase.setState({ jobs: [], swapped: {} })
    usePluginStore.setState({ plugins: [] })
    setAddonsEnabledForTest(undefined)
  })
  it('「退回适配前」换不回:中文界面下 toast 不带主进程的英文原文', async () => {
    ;(window as unknown as { tangu: unknown }).tangu = { addonsRebase: { report, swapped: async () => ({}), restore: vi.fn(async () => ({ ok: false, code: 'no-backup', error: 'the copy kept before the swap is gone' })) } }
    useAddonRebase.setState({ jobs: [job()] })
    expect(await restoreAddonRebase('0123456789abcdef')).toBe(false)
    const text = String(toast.mock.calls[0]?.[0] ?? '')
    expect(text).not.toContain('the copy kept before the swap is gone')
    expect(text).toContain('换上前留的那份已经不在了')
    expect(text.replace('Anki 同步', '')).not.toMatch(ENGLISH) // 拓展的名字照原样
  })
  it('换上后没过、又换不回(主进程回 moved):toast 是中文的人话', async () => {
    ;(window as unknown as { tangu: unknown }).tangu = {
      addonsRebase: {
        report, swapped: async () => ({}),
        swap: vi.fn(async () => ({ ok: true })),
        restore: vi.fn(async () => ({ ok: false, code: 'moved', error: MOVED })),
      },
    }
    useAddonRebase.setState({ jobs: [job({ phase: 'ready' })] })
    const r = await swapAddonRebase('0123456789abcdef')
    expect(r.ok).toBe(false)
    const text = toast.mock.calls.map((c) => String(c[0])).join('\n')
    expect(text).not.toContain('moved aside')
    expect(text).toContain('下次启动 Forsion 时会自动放回')
    expect(text.replaceAll('Anki 同步', '')).not.toMatch(ENGLISH)
    expect(r).toMatchObject({ code: 'restore-failed', cause: 'moved' }) // 卡上按换回那一步的码说人话
  })
})

describe('③ 商店装 / 退回那两处的取词(MarketModal)', () => {
  afterEach(() => { setAddonsEnabledForTest(undefined); vi.restoreAllMocks() })
  const raw = (e: unknown) => String((e as Error).message)
  it('拓展那条路、开关开着:认得的换成人话,认不出的换成通用的一句', () => {
    setAddonsEnabledForTest(true)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(marketAddonFailText(IPC(UNREADABLE), true, raw)).toContain('读不出装着的那份')
    expect(marketAddonFailText(IPC('install: something new'), true, raw)).toBe('没有完成，详细原因记在开发日志里。可以稍后再试。')
  })
  it('关态逐字相同:开关关着、或不是拓展,一律照旧(交给调用方原来那一句)', () => {
    setAddonsEnabledForTest(false)
    expect(marketAddonFailText(IPC(UNREADABLE), true, raw)).toBe(raw(IPC(UNREADABLE)))
    setAddonsEnabledForTest(true)
    expect(marketAddonFailText(IPC(UNREADABLE), false, raw)).toBe(raw(IPC(UNREADABLE)))
  })
})
