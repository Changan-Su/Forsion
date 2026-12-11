// @vitest-environment happy-dom
// #1203 走查(第 3 期 C5 顺带):适配好了、卡已进收件箱 → 原插件设置页「拓展」那一行指向收件箱,不再回到「让 Tangu 适配」。
import { describe, expect, it } from 'vitest'
import { addonRebaseReadyInInbox } from './PluginAddonsSection'
import type { RebaseJobView } from '../amadeus/plugins/addons/rebaseState'

const job = (over: Partial<RebaseJobView>): RebaseJobView => ({
  id: '0123456789abcdef', addon: { id: 'anki', packageId: 'anki', name: 'Anki', version: '0.1.0' },
  source: { kind: 'plain', dir: 'anki' }, copyDir: '/x', bases: [], reason: 'mismatch', createdAt: 1, updatedAt: 1,
  phase: 'ready', inbox: ['msg-1'], noticed: 'ready', ...over,
})

describe('适配好了、卡已进收件箱', () => {
  it('最近一个作业 ready + 那封信记下了 → 指向收件箱(带信的 id)', () => {
    expect(addonRebaseReadyInInbox('anki', [job({})])?.inbox).toEqual(['msg-1'])
  })
  it('负对照:还没发出信 / 信没记下 id / 不是 ready / 最近的是另一个作业 / 别的拓展 → 不指', () => {
    expect(addonRebaseReadyInInbox('anki', [job({ noticed: undefined })])).toBeUndefined()
    expect(addonRebaseReadyInInbox('anki', [job({ inbox: [] })])).toBeUndefined()
    for (const phase of ['running', 'failed', 'swapped', 'restored', 'expired'] as const) expect(addonRebaseReadyInInbox('anki', [job({ phase })])).toBeUndefined()
    expect(addonRebaseReadyInInbox('anki', [job({}), job({ id: 'fedcba9876543210', phase: 'running', createdAt: 2, inbox: [], noticed: undefined })])).toBeUndefined()
    expect(addonRebaseReadyInInbox('kanji', [job({})])).toBeUndefined()
  })
})
