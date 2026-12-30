import { describe, expect, it } from 'vitest'
import { interruptChars, isFillerUtterance, isStopUtterance } from './voiceStopWords'

describe('spoken stop commands', () => {
  it('only stops on a whole command', () => {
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
