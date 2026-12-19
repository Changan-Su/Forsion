import { describe, expect, it } from 'vitest'
import { defaultVoiceFor, effectiveRealtimeModel, isAudioFamily, resolveRealtimeCall } from './realtimeModel'

const cloudModel = { id: 'pr-0a1b', name: 'Forsion Voice', apiModelId: 'qwen3.5-omni-flash-realtime' }
const signedIn = { model: cloudModel, signedIn: true }

describe('语音通话用哪个模型', () => {
  it('从没动过 + 已登录 Forsion + 云端有通话模型 → 默认开,用云端那个', () => {
    expect(effectiveRealtimeModel({ realtimeModelId: '', realtimeModelUnset: true }, signedIn)).toBe('pr-0a1b')
  })
  it('没登录 / 没装 Extend / 云端没开通话 → 不替他开', () => {
    expect(effectiveRealtimeModel({ realtimeModelId: '', realtimeModelUnset: true }, { model: cloudModel, signedIn: false })).toBe('')
    expect(effectiveRealtimeModel({ realtimeModelId: '', realtimeModelUnset: true }, { model: null, signedIn: true })).toBe('')
    expect(effectiveRealtimeModel({ realtimeModelId: '', realtimeModelUnset: true }, { signedIn: true })).toBe('')
  })
  it('用户关掉过(存了空串)→ 登录着也不自己开回来', () => {
    expect(effectiveRealtimeModel({ realtimeModelId: '', realtimeModelUnset: false }, signedIn)).toBe('')
  })
  it('用户选过自己的百炼模型 → 不被云端缺省盖掉', () => {
    expect(effectiveRealtimeModel({ realtimeModelId: 'bailian/qwen3.8-omni-flash-realtime', realtimeModelUnset: false }, signedIn)).toBe('bailian/qwen3.8-omni-flash-realtime')
    // 老引擎 / 老主进程不给 realtimeModelUnset:当作动过,行为和以前一样
    expect(effectiveRealtimeModel({ realtimeModelId: '' }, signedIn)).toBe('')
  })
})

describe('拨出去时的音色', () => {
  it('云端模型没选音色:按上游模型名的家族把缺省音色明说出来(id 是 pr-<hash>,引擎看不出家族)', () => {
    expect(resolveRealtimeCall({ realtimeModelId: '', realtimeModelUnset: true, realtimeVoice: '' }, signedIn)).toEqual({ model: 'pr-0a1b', voice: 'Tina' })
    const audio = { model: { id: 'pr-9z', name: 'Audio', apiModelId: 'qwen-audio-3.1-realtime-plus' }, signedIn: true }
    expect(resolveRealtimeCall({ realtimeModelId: 'pr-9z', realtimeModelUnset: false, realtimeVoice: '' }, audio)).toEqual({ model: 'pr-9z', voice: 'longanqian' })
  })
  it('选了音色就用选的;自带百炼的模型没选音色时留空,交给引擎按 id 定', () => {
    expect(resolveRealtimeCall({ realtimeModelId: 'pr-0a1b', realtimeModelUnset: false, realtimeVoice: 'Cindy' }, signedIn).voice).toBe('Cindy')
    expect(resolveRealtimeCall({ realtimeModelId: 'bailian/qwen-audio-3.1-realtime-plus', realtimeModelUnset: false, realtimeVoice: '' }, signedIn)).toEqual({ model: 'bailian/qwen-audio-3.1-realtime-plus', voice: '' })
    expect(resolveRealtimeCall({ realtimeModelId: '', realtimeModelUnset: false, realtimeVoice: 'Cindy' }, signedIn)).toEqual({ model: '', voice: 'Cindy' })
  })
  it('家族判断:云端看 apiModelId(缺了退回 id),自带的看 id', () => {
    expect(isAudioFamily('pr-9z', { id: 'pr-9z', name: 'x', apiModelId: 'qwen-audio-3.1-realtime-plus' })).toBe(true)
    expect(isAudioFamily('qwen-audio-3.1-realtime-plus', { id: 'qwen-audio-3.1-realtime-plus', name: 'x' })).toBe(true)
    expect(isAudioFamily('bailian/qwen-audio-3.1-realtime-plus', cloudModel)).toBe(true)
    expect(defaultVoiceFor('bailian/qwen3.8-omni-flash-realtime', cloudModel)).toBe('Tina')
  })
})

// 12-19 豆包实时语音(Seeduplex):火山引擎豆包语音连接也能直连打;音色走豆包那一族。
describe('Doubao realtime voice', () => {
  it('is a direct call provider and has its own default voice', async () => {
    const { isRealtimeProvider, isVolcVoice, isDoubaoFamily, DOUBAO_DEFAULT_VOICE } = await import('./realtimeModel')
    expect(isVolcVoice({ baseUrl: 'https://openspeech.bytedance.com' })).toBe(true)
    expect(isVolcVoice({ baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' })).toBe(false) // 方舟不是
    expect(isRealtimeProvider({ baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' })).toBe(true)
    expect(isDoubaoFamily('volcengine/seeduplex')).toBe(true)
    expect(isDoubaoFamily('volcengine/1.2.6.1')).toBe(true)
    expect(isDoubaoFamily('bailian/qwen3.8-omni-flash-realtime')).toBe(false)
    expect(defaultVoiceFor('volcengine/seeduplex')).toBe(DOUBAO_DEFAULT_VOICE)
    expect(defaultVoiceFor('bailian/qwen3.8-omni-flash-realtime')).toBe('Tina')
  })
  it('unset call model falls back to Bailian first, then a Doubao connection', () => {
    const volc = { providerId: 'volcengine', baseUrl: 'https://openspeech.bytedance.com' }
    const ds = { providerId: 'bailian', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }
    expect(effectiveRealtimeModel({ realtimeModelUnset: true }, { signedIn: false, providers: [volc] })).toBe('volcengine/seeduplex')
    expect(effectiveRealtimeModel({ realtimeModelUnset: true }, { signedIn: false, providers: [volc, ds] })).toBe('bailian/qwen3.8-omni-flash-realtime')
  })
  it('does not carry a voice of the other family when the effective model changes by itself', async () => {
    const { resolveRealtimeCall } = await import('./realtimeModel')
    const ds = { providerId: 'bailian', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }
    const volc = { providerId: 'volcengine', baseUrl: 'https://openspeech.bytedance.com' }
    expect(resolveRealtimeCall({ realtimeModelUnset: true, realtimeVoice: 'zh_female_vv_jupiter_bigtts' }, { signedIn: false, providers: [volc, ds] })).toEqual({ model: 'bailian/qwen3.8-omni-flash-realtime', voice: '' })
    expect(resolveRealtimeCall({ realtimeModelUnset: true, realtimeVoice: 'Tina' }, { signedIn: false, providers: [volc] })).toEqual({ model: 'volcengine/seeduplex', voice: '' })
    expect(resolveRealtimeCall({ realtimeModelUnset: true, realtimeVoice: 'S_myclone' }, { signedIn: false, providers: [volc] }).voice).toBe('S_myclone')
    expect(resolveRealtimeCall({ realtimeModelId: 'bailian/qwen3.8-omni-flash-realtime', realtimeVoice: 'Cindy' }, { signedIn: false }).voice).toBe('Cindy')
  })
  it('recognises the Doubao host by hostname only', async () => {
    const { isVolcVoice } = await import('./realtimeModel')
    expect(isVolcVoice({ baseUrl: 'https://dashscope.aliyuncs.com/v1?h=openspeech.bytedance.com' })).toBe(false)
  })
})
