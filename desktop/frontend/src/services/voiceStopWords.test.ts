import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { interruptChars, isFillerUtterance, isStopUtterance, STOP_UTTERANCES } from './voiceStopWords'

// 引擎那份(tangu-agent/src/services/voiceStopWords.ts)不导出词表:读源码取出 Set 字面量和规则常量逐条比对。
const ENGINE = readFileSync(join(__dirname, '../../../../tangu-agent/src/services/voiceStopWords.ts'), 'utf8')

describe('stop words parity with the engine', () => {
  it('词表逐条相同', () => {
    const body = /new Set\(\[([\s\S]*?)\]\)/.exec(ENGINE)?.[1] || ''
    const engineWords = [...body.matchAll(/'([^']*)'/g)].map((m) => m[1])
    expect(engineWords.length).toBeGreaterThan(10)
    expect([...STOP_UTTERANCES].sort()).toEqual([...engineWords].sort())
  })
  it('判定规则相同:首尾标点、≤ 12 字、大小写', () => {
    expect(ENGINE).toContain('core.length > 0 && core.length <= 12')
    expect(ENGINE).toContain('/^[\\s\\p{P}]+|[\\s\\p{P}]+$/gu')
    for (const yes of ['停', '停！', '  停下来。', 'Stop.', 'STOP IT', '…算了']) expect(isStopUtterance(yes)).toBe(true)
    for (const no of ['别停', '停车场', '停下吧，先别放了', '$停', '取消吧～', 'stop the music please', '', null]) expect(isStopUtterance(no)).toBe(false)
  })
})

describe('fillers and interrupt threshold', () => {
  it('只有语气词不算插话', () => {
    for (const yes of ['嗯', '嗯嗯。', '啊？', 'Um...', 'uh hmm', '', '。']) expect(isFillerUtterance(yes)).toBe(true)
    for (const no of ['嗯好的', '等一下', 'wait', '不对']) expect(isFillerUtterance(no)).toBe(false)
  })
  it('≥ 2 个字才停放音', () => {
    expect(interruptChars('嗯')).toBe(1)
    expect(interruptChars('等等')).toBe(2)
    expect(interruptChars('，。')).toBe(0)
  })
})
