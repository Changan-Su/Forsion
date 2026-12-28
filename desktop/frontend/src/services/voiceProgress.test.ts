import { translateFor } from '../i18n'
import { describe, expect, it } from 'vitest'
import { createProgressGate, voiceProgressKey, VOICE_PROGRESS_KEYS } from './voiceProgress'

describe('voiceProgressKey', () => {
  it('电脑操作按第一步的动作播报', () => {
    expect(voiceProgressKey('ensure_app', { bundleId: 'com.apple.Notes' })).toBe('livecall.progress.openApp')
    expect(voiceProgressKey('observe_ui', {})).toBe('livecall.progress.lookScreen')
    expect(voiceProgressKey('wait_for', {})).toBe('livecall.progress.waitScreen')
    expect(voiceProgressKey('navigate_browser', {})).toBe('livecall.progress.openPage')
    expect(voiceProgressKey('evaluate_browser', {})).toBe('livecall.progress.readPage')
    expect(voiceProgressKey('act_ui', JSON.stringify({ actions: [{ action: 'click' }] }))).toBe('livecall.progress.click')
    expect(voiceProgressKey('act_ui', { actions: [{ action: 'typeText' }] })).toBe('livecall.progress.type')
    expect(voiceProgressKey('jev_ui', { steps: [{ action: 'keypress' }] })).toBe('livecall.progress.key')
    expect(voiceProgressKey('act_ui', { actions: [{ action: 'scroll' }] })).toBe('livecall.progress.scroll')
    expect(voiceProgressKey('act_ui', { actions: [{ action: 'drag' }] })).toBe('livecall.progress.drag')
    expect(voiceProgressKey('act_ui', 'not json')).toBe('livecall.progress.working')
  })
  it('插件命名空间前缀按最后一段认', () => {
    expect(voiceProgressKey('tangu-computer-use__act_ui', { actions: [{ action: 'click' }] })).toBe('livecall.progress.click')
  })
  it('其他工具', () => {
    expect(voiceProgressKey('web_search')).toBe('livecall.progress.search')
    expect(voiceProgressKey('read_file')).toBe('livecall.progress.readFile')
    expect(voiceProgressKey('list_dir')).toBe('livecall.progress.readFile')
    expect(voiceProgressKey('edit_file')).toBe('livecall.progress.writeFile')
    expect(voiceProgressKey('run_bash')).toBe('livecall.progress.command')
    expect(voiceProgressKey('something_new')).toBe('livecall.progress.working')
  })
  it('返回值都在固定表里(接通时整表预合成)', () => {
    for (const n of ['ensure_app', 'act_ui', 'web_search', 'run_bash', 'x']) expect(VOICE_PROGRESS_KEYS).toContain(voiceProgressKey(n))
  })
})

describe('progress gate', () => {
  it('工具跑满 1.5 s、2.5 s 没出声、离上一句进度 ≥ 4 s、不连念同一句', () => {
    const g = createProgressGate()
    expect(g.shouldSpeak('livecall.progress.click', 1499, 10_000, 0)).toBe(false)
    expect(g.shouldSpeak('livecall.progress.click', 1500, 10_000, 7_600)).toBe(false)
    expect(g.shouldSpeak('livecall.progress.click', 1500, 10_000, 7_500)).toBe(true)
    g.spoke('livecall.progress.click', 10_000)
    expect(g.shouldSpeak('livecall.progress.type', 2000, 13_999, 0)).toBe(false)
    expect(g.shouldSpeak('livecall.progress.click', 2000, 20_000, 0)).toBe(false)
    expect(g.shouldSpeak('livecall.progress.type', 2000, 14_000, 0)).toBe(true)
  })
})


it('37 names deletion, moves and copies separately in both languages', () => {
  for (const [verb, zh, en] of [['delete', '删除', 'Deleting'], ['move', '移动', 'Moving'], ['copy', '复制', 'Copying']]) {
    const key = voiceProgressKey(verb + '_path')
    expect(translateFor('zh', key)).toContain(zh)
    expect(translateFor('en', key)).toContain(en)
  }
})
