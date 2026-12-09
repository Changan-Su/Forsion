import { describe, expect, it } from 'vitest'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAddonSampleRunner, installedAddonBaseDataGrant, type AddonSampleRequest } from './addonSamples'
import { sandboxPaths } from './pluginSandbox'
import type { AddonSampleStepAnswer } from '../shared/addonSamples'

const tmp = () => mkdtempSync(join(tmpdir(), 'smp-'))
const MARKET = 'market-7c1f0d2e-4b6a-4c3e-9f1a-2d5b8e6a0c41'

/** 用户那份里装着的原插件(商店装的,清单 id = flashcards)。 */
function installBase(home: string, version = '2.0.0'): void {
  const d = join(home, 'plugins', MARKET)
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ id: 'flashcards', name: 'Flashcards', version, main: 'main.js', apiVersion: 1 }))
  writeFileSync(join(d, 'main.js'), '')
}
const CASES = { cases: [
  { name: 'one day', steps: [{ command: 'flashcards-review', args: { rating: 3 } }, { command: 'next-days' }], expect: { contains: { days: 1 } } },
  { name: 'second', steps: [{ command: 'next-days' }], expect: { contains: { days: 1 } } },
] }
/** 用户那份里装着的拓展(目录名 = 包名)。 */
function installAddon(home: string, samples: unknown = CASES, extra: Record<string, unknown> = {}): AddonSampleRequest {
  const d = join(home, 'plugins', 'flashcards-next')
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ id: 'flashcards-next', name: 'Next review', version: '0.2.0', main: 'main.js', apiVersion: 2, extends: { id: 'flashcards' }, samples: 'samples.json', ...extra }))
  writeFileSync(join(d, 'main.js'), '')
  if (samples !== null) writeFileSync(join(d, 'samples.json'), typeof samples === 'string' ? samples : JSON.stringify(samples))
  return { folder: 'flashcards-next', id: 'flashcards-next', version: '0.2.0', baseVersion: '2.0.0', baseData: false }
}

type Step = (command: string, args?: Record<string, unknown>) => AddonSampleStepAnswer | Promise<AddonSampleStepAnswer>
/** 假的样例槽位:记下起停、清空;start 回的状态可以改。 */
function fakeSandbox(home: string, o: { step?: Step; status?: Record<string, unknown> | null; startOk?: boolean; startDelayMs?: number; wipeOk?: boolean } = {}) {
  const log: string[] = []
  const starts: { dir: string; baseData?: boolean }[] = []
  const sandbox = {
    startQuiet: async (dir: string, so: { baseData?: boolean } = {}) => {
      log.push(`start ${dir}`)
      starts.push({ dir, baseData: so.baseData })
      if (o.startDelayMs) await new Promise((r) => setTimeout(r, o.startDelayMs))
      if (o.startOk === false) return { ok: false, code: 'error' as const, error: 'the sandbox window did not start in time' }
      const st = o.status === null ? null : { state: 'running', addon: { found: true, version: '2.0.0' }, ...o.status }
      return { ok: true, text: st ? JSON.stringify(st) : 'not json' }
    },
    step: async (command: string, args?: Record<string, unknown>): Promise<AddonSampleStepAnswer> => {
      log.push(`step ${command}`)
      if (o.step) return o.step(command, args)
      return command === 'next-days' ? { kind: 'answer', ok: true, result: { kind: 'value', value: { days: 1, at: 'x' } } } : { kind: 'answer', ok: true, result: { kind: 'undefined' } }
    },
    wipe: async (id: string) => { log.push(`wipe ${id}`); return o.wipeOk ?? true },
  }
  return { sandbox, log, starts }
}
const copy = async (src: { dir: string; folder: string }, to: string): Promise<void> => { cpSync(src.dir, join(to, src.folder), { recursive: true }) }

function runner(home: string, fake: ReturnType<typeof fakeSandbox>, extra: { on?: boolean; roundMs?: number; copy?: typeof copy } = {}) {
  const logs: string[] = []
  const r = createAddonSampleRunner({ sandbox: fake.sandbox, forsionHome: () => home, addonsEnabled: () => extra.on ?? true, copyPackage: extra.copy ?? copy, log: (m) => logs.push(m), roundMs: extra.roundMs })
  return { r, logs }
}

describe('样例运行器', () => {
  it('过了:清空槽位 → 把拓展拷进槽位 → 安静地起 → 逐条跑 → 清空;跑的是拷贝,用户那份不动', async () => {
    const home = tmp(); installBase(home); const req = installAddon(home)
    const fake = fakeSandbox(home)
    const { r, logs } = runner(home, fake)
    expect(await r.run(req)).toEqual({ result: 'passed', cases: 2 })
    const root = sandboxPaths(home, 'flashcards-next', 'samples').root
    expect(fake.log).toEqual(['wipe flashcards-next', `start ${join(root, 'pkg', 'flashcards-next')}`, 'step flashcards-review', 'step next-days', 'step next-days', 'wipe flashcards-next'])
    expect(existsSync(join(root, 'pkg', 'flashcards-next', 'samples.json'))).toBe(true) // 拷贝在槽位里(假 wipe 不删;真 wipe 见 pluginSandbox.test)
    expect(logs[0]).toMatch(/flashcards-next@0\.2\.0 on base 2\.0\.0: passed/)
  })

  it('没过:第一条没过就停,说清哪条、期望、得到', async () => {
    const home = tmp(); installBase(home); const req = installAddon(home)
    const fake = fakeSandbox(home, { step: (c) => (c === 'next-days' ? { kind: 'answer', ok: true, result: { kind: 'value', value: { days: 0.000011574 } } } : { kind: 'answer', ok: true, result: null }) })
    const { r } = runner(home, fake)
    expect(await r.run(req)).toEqual({ result: 'failed', case: 'one day', index: 0, step: 2, expected: '$.days = 1', got: '$.days = 0.000011574' })
    expect(fake.log.filter((x) => x.startsWith('step'))).toHaveLength(2) // 第二条没跑
    expect(fake.log.at(-1)).toBe('wipe flashcards-next')
  })

  it('某一步抛错 / 没这条命令 = 没过(error);某一步没拿到回答 = 跑不起来(不是没过)', async () => {
    const home = tmp(); installBase(home); const req = installAddon(home)
    const thrown = fakeSandbox(home, { step: (c) => (c === 'flashcards-review' ? { kind: 'answer', ok: false, error: 'no command "flashcards-review"', result: null } : { kind: 'answer', ok: true, result: null }) })
    expect(await runner(home, thrown).r.run(req)).toMatchObject({ result: 'failed', case: 'one day', step: 1, got: 'error: no command "flashcards-review"' })
    const stuck = fakeSandbox(home, { step: () => ({ kind: 'infra', error: 'the command did not finish within 20s', timeout: true }) })
    expect(await runner(home, stuck).r.run(req)).toEqual({ result: 'unrunnable', reason: 'timeout', detail: 'the command did not finish within 20s' })
    const gone = fakeSandbox(home, { step: () => ({ kind: 'infra', error: 'the sandbox is not running' }) })
    expect(await runner(home, gone).r.run(req)).toEqual({ result: 'unrunnable', reason: 'sandbox', detail: 'the sandbox is not running' })
    expect(gone.log.at(-1)).toBe('wipe flashcards-next')
  })

  it('跑不起来的几种:开关关着 / 样例读不了 / 原插件没装 / 版本不是要核对的 / 沙箱没起来 / 拓展没起来 / 槽位是链接 —— 都不碰沙箱或照样清空', async () => {
    const home = tmp(); installBase(home); const req = installAddon(home)
    expect(await runner(home, fakeSandbox(home), { on: false }).r.run(req)).toMatchObject({ result: 'unrunnable', reason: 'off' })
    // 样例读不了:格式不对、文件没有
    installAddon(home, '{ "cases": [] }')
    expect(await runner(home, fakeSandbox(home)).r.run(req)).toEqual({ result: 'unrunnable', reason: 'unreadable', detail: '"cases" is empty' })
    const h2 = tmp(); installBase(h2); const req2 = installAddon(h2, null)
    expect(await runner(h2, fakeSandbox(h2)).r.run(req2)).toMatchObject({ result: 'unrunnable', reason: 'unreadable', detail: expect.stringMatching(/missing/) })
    // 原插件没装(开发副本拷不到)/ 装着的不是要核对的那一版
    const h3 = tmp(); const req3 = installAddon(h3)
    expect(await runner(h3, fakeSandbox(h3)).r.run(req3)).toMatchObject({ result: 'unrunnable', reason: 'base-missing' })
    const h4 = tmp(); installBase(h4, '1.0.0'); const req4 = installAddon(h4)
    expect(await runner(h4, fakeSandbox(h4)).r.run(req4)).toEqual({ result: 'unrunnable', reason: 'base-version', detail: 'the installed base is 1.0.0, not 2.0.0' })
    // 沙箱没起来 / 拓展在沙箱里没起来 / 拷进去的原插件不是那一版
    const h5 = tmp(); installBase(h5); const req5 = installAddon(h5)
    const noStart = fakeSandbox(h5, { startOk: false })
    expect(await runner(h5, noStart).r.run(req5)).toMatchObject({ result: 'unrunnable', reason: 'sandbox', detail: 'the sandbox window did not start in time' })
    expect(noStart.log.at(-1)).toBe('wipe flashcards-next')
    expect(await runner(h5, fakeSandbox(h5, { status: { state: 'failed', setupError: 'boom' } })).r.run(req5)).toMatchObject({ result: 'unrunnable', reason: 'sandbox', detail: expect.stringMatching(/did not start in the sandbox: boom/) })
    expect(await runner(h5, fakeSandbox(h5, { status: { addon: { found: false } } })).r.run(req5)).toMatchObject({ result: 'unrunnable', reason: 'base-missing' })
    expect(await runner(h5, fakeSandbox(h5, { status: { addon: { found: true, version: '2.0.1' } } })).r.run(req5)).toMatchObject({ result: 'unrunnable', reason: 'base-version' })
    // 槽位清不掉(链出去了):不拷、不起
    const linked = fakeSandbox(h5, { wipeOk: false })
    expect(await runner(h5, linked).r.run(req5)).toMatchObject({ result: 'unrunnable', reason: 'sandbox' })
    expect(linked.log.some((x) => x.startsWith('start'))).toBe(false)
  })

  it('请求对不上磁盘:目录名带路径 / 目录是链接 / 生效 id 或版本不同 → 跑不起来(error),不碰沙箱', async () => {
    const home = tmp(); installBase(home); const req = installAddon(home)
    const fake = fakeSandbox(home)
    const { r } = runner(home, fake)
    expect(await r.run({ ...req, folder: '../flashcards-next' })).toMatchObject({ result: 'unrunnable', reason: 'error' })
    expect(await r.run({ ...req, version: '0.1.0' })).toMatchObject({ result: 'unrunnable', reason: 'error', detail: expect.stringMatching(/not the version/) })
    expect(await r.run({ ...req, id: 'someone-else' })).toMatchObject({ result: 'unrunnable', reason: 'error' })
    const outside = join(tmp(), 'x'); cpSync(join(home, 'plugins', 'flashcards-next'), outside, { recursive: true })
    symlinkSync(outside, join(home, 'plugins', 'linked-addon'))
    expect(await r.run({ ...req, folder: 'linked-addon' })).toMatchObject({ result: 'unrunnable', reason: 'error', detail: expect.stringMatching(/link/) })
    expect(fake.log).toEqual([])
  })

  it('清单没写 id 的拓展:拷到以包名(目录名)命名的目录,沙箱里推出来的身份还是它(Codex 12-09)', async () => {
    const home = tmp(); installBase(home); const req = installAddon(home, CASES, { id: undefined })
    const fake = fakeSandbox(home)
    expect(await runner(home, fake).r.run(req)).toEqual({ result: 'passed', cases: 2 })
    expect(fake.log[1]).toBe(`start ${join(sandboxPaths(home, 'flashcards-next', 'samples').root, 'pkg', 'flashcards-next')}`)
  })

  it('读原插件数据的闸只能被渲染层收窄:请求里带 baseData: true,沙箱照样按主进程的结论(装在 plugins/ 里的不是开发副本 → 不给)起(12-09 Codex)', async () => {
    const home = tmp(); installBase(home); const req = installAddon(home)
    const fake = fakeSandbox(home)
    const { r } = runner(home, fake)
    expect(installedAddonBaseDataGrant()).toBe(false)
    expect(await r.run({ ...req, baseData: true })).toEqual({ result: 'passed', cases: 2 })
    expect(await r.run({ ...req, baseData: 'yes' as unknown as boolean })).toEqual({ result: 'passed', cases: 2 })
    expect(fake.starts.map((x) => x.baseData)).toEqual([false, false])
  })

  it('同一个请求在排 / 在跑:并进那一轮,不再排一次', async () => {
    const home = tmp(); installBase(home); const req = installAddon(home)
    const fake = fakeSandbox(home, { startDelayMs: 30 })
    const { r } = runner(home, fake)
    const [a, b] = await Promise.all([r.run(req), r.run({ ...req })])
    expect(a).toEqual({ result: 'passed', cases: 2 })
    expect(b).toBe(a)
    expect(fake.log.filter((x) => x.startsWith('start'))).toHaveLength(1)
    // 跑完之后再请:照样再跑一轮
    await r.run(req)
    expect(fake.log.filter((x) => x.startsWith('start'))).toHaveLength(2)
  })

  it('超时时还在拷包:不和拷贝同时清槽位,拷完它自己收尾、不起沙箱', async () => {
    const home = tmp(); installBase(home); const req = installAddon(home)
    const fake = fakeSandbox(home)
    const slowCopy = async (src: { dir: string; folder: string }, to: string): Promise<void> => {
      fake.log.push('copy start'); await new Promise((r) => setTimeout(r, 120)); await copy(src, to); fake.log.push('copy end')
    }
    const { r } = runner(home, fake, { roundMs: 30, copy: slowCopy })
    expect(await r.run(req)).toMatchObject({ result: 'unrunnable', reason: 'timeout' })
    expect(fake.log).toEqual(['wipe flashcards-next', 'copy start', 'copy end', 'wipe flashcards-next'])
  })

  it('核完到拷之间拓展换了版:按拷进来的那一份再核,对不上 → 跑不起来(结果不记在旧版头上);样例从拷贝里读', async () => {
    const home = tmp(); installBase(home); const req = installAddon(home)
    const fake = fakeSandbox(home)
    const swap = async (src: { dir: string; folder: string }, to: string): Promise<void> => {
      const m = JSON.parse(readFileSync(join(src.dir, 'manifest.json'), 'utf8'))
      writeFileSync(join(src.dir, 'manifest.json'), JSON.stringify({ ...m, version: '0.3.0' }))
      await copy(src, to)
    }
    expect(await runner(home, fake, { copy: swap }).r.run(req)).toEqual({ result: 'unrunnable', reason: 'error', detail: 'the add-on changed while it was being copied' })
    expect(fake.log.some((x) => x.startsWith('start'))).toBe(false)
    // 版本没变、样例文件换了:跑的是拷贝里的样例
    const h2 = tmp(); installBase(h2); const req2 = installAddon(h2)
    const f2 = fakeSandbox(h2)
    const swapSamples = async (src: { dir: string; folder: string }, to: string): Promise<void> => {
      writeFileSync(join(src.dir, 'samples.json'), JSON.stringify({ cases: [{ name: 'only', steps: [{ command: 'next-days' }], expect: { contains: { days: 1 } } }] }))
      await copy(src, to)
    }
    expect(await runner(h2, f2, { copy: swapSamples }).r.run(req2)).toEqual({ result: 'passed', cases: 1 })
  })

  it('核完之后只按真实路径读、拷:目录名指向的就是 plugins 下那个目录', async () => {
    const home = tmp(); installBase(home); const req = installAddon(home)
    let from = ''
    const fake = fakeSandbox(home)
    await runner(home, fake, { copy: async (src, to) => { from = src.dir; await copy(src, to) } }).r.run(req)
    expect(from).toBe(join(realpathSync(join(home, 'plugins')), 'flashcards-next'))
    expect(JSON.parse(readFileSync(join(from, 'manifest.json'), 'utf8')).id).toBe('flashcards-next')
  })

  it('排队一个个跑;整轮超时 = 跑不起来(timeout),清掉槽位、等它收拾完才轮到下一个', async () => {
    const home = tmp(); installBase(home); const req = installAddon(home)
    // 第二个拓展(另一个目录、另一个身份):两个不同的请求才排队(同一个会并进去)
    cpSync(join(home, 'plugins', 'flashcards-next'), join(home, 'plugins', 'flashcards-other'), { recursive: true })
    const m2 = JSON.parse(readFileSync(join(home, 'plugins', 'flashcards-other', 'manifest.json'), 'utf8'))
    writeFileSync(join(home, 'plugins', 'flashcards-other', 'manifest.json'), JSON.stringify({ ...m2, id: 'flashcards-other' }))
    const req2 = { ...req, folder: 'flashcards-other', id: 'flashcards-other' }
    let active = 0; let peak = 0
    const slow = fakeSandbox(home, { startDelayMs: 120 })
    const orig = slow.sandbox.startQuiet
    slow.sandbox.startQuiet = async (dir: string) => { active++; peak = Math.max(peak, active); try { return await orig(dir) } finally { active-- } }
    const { r } = runner(home, slow, { roundMs: 60 })
    const [a, b] = await Promise.all([r.run(req), r.run(req2)])
    expect(a).toMatchObject({ result: 'unrunnable', reason: 'timeout', detail: expect.stringMatching(/did not finish within 0 s/) })
    expect(b).toMatchObject({ result: 'unrunnable', reason: 'timeout' })
    expect(peak).toBe(1)
    // 每一轮都清了槽位(起之前一次、超时时一次、收尾一次),第二轮在第一轮收尾之后才起
    const starts = slow.log.flatMap((x, i) => (x.startsWith('start') ? [i] : []))
    expect(starts).toHaveLength(2)
    expect(slow.log.slice(starts[0] + 1, starts[1]).filter((x) => x === 'wipe flashcards-next').length).toBeGreaterThanOrEqual(2) // 超时那次 + 收尾那次
    expect(slow.log.slice(starts[0] + 1, starts[1]).at(-1)).toBe('wipe flashcards-other') // 第二轮起之前先清它自己的槽位
    expect(slow.log.filter((x) => x.startsWith('step'))).toEqual([]) // 超时之后不再跑用例
    const fast = fakeSandbox(home)
    expect(await runner(home, fast, { roundMs: 5_000 }).r.run(req)).toEqual({ result: 'passed', cases: 2 })
  })

  it('退出之后排着的不再跑', async () => {
    const home = tmp(); installBase(home); const req = installAddon(home)
    const fake = fakeSandbox(home)
    const { r } = runner(home, fake)
    r.dispose()
    expect(await r.run(req)).toMatchObject({ result: 'unrunnable', reason: 'error', detail: 'Forsion is quitting' })
    expect(fake.log).toEqual([])
  })
})
