// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { showModeReview } from './modeReview'

const study = {
  slug: 'forsion-study', slot: '1/study', rows: [{
    key: 'study/study', name: { zh: '学习', en: 'Study' }, host: ['read_file'], own: ['study_record'],
    memory: 'agent', approval: 'readonly', contract: '<img src="example">', settings: '{}',
  }],
}

function mount() {
  document.documentElement.lang = 'zh-CN'
  const slot = document.createElement('div')
  slot.dataset.modeSlot = study.slot
  const note = document.createElement('p')
  note.className = 'mk-permission-note'
  slot.append(note)
  document.body.append(slot)
  return slot
}

afterEach(() => document.body.replaceChildren())

it('keeps the permission note and a single decision inline, with literal expandable instructions', () => {
  const slot = mount()
  const reply = vi.fn()
  showModeReview(study, reply)
  expect(document.querySelector('dialog')).toBeNull()
  expect(slot.querySelector('strong')?.textContent).toContain('「学习模式」')
  expect(slot.querySelector('.mk-mode-head strong')?.textContent).toBe('学习')
  expect(slot.querySelectorAll('button')).toHaveLength(2)
  expect(slot.querySelector('.mk-permission-note')).not.toBeNull()
  expect(Array.from(slot.querySelectorAll('.mk-tags'), e => [e.previousElementSibling?.textContent, e.textContent]))
    .toEqual([['内置工具', '读文件'], ['插件工具', '记录答题']])
  expect(slot.querySelector('details')?.open).toBe(false)
  expect(slot.querySelector('pre')?.textContent).toBe(study.rows[0].contract)
  expect(slot.querySelector('img')).toBeNull()
  slot.querySelector<HTMLButtonElement>('.primary')!.click()
  expect(reply).not.toHaveBeenCalled()
  slot.querySelector('button')!.click()
  expect(reply).toHaveBeenCalledExactlyOnceWith(false)
})

it('drops stale requests and cancels on navigation even for code without chat modes', async () => {
  const reply = vi.fn()
  showModeReview(study, reply)
  expect(reply).toHaveBeenCalledExactlyOnceWith(false)
  const slot = mount()
  const next = vi.fn()
  showModeReview({ ...study, rows: [] }, next)
  expect(slot.querySelectorAll('button')).toHaveLength(2)
  slot.remove()
  await vi.waitFor(() => expect(next).toHaveBeenCalledExactlyOnceWith(false))
})

it('labels only added tools on update and keeps unknown plugin tool names distinct', () => {
  const slot = mount()
  document.documentElement.lang = 'en'
  slot.dataset.name = 'Custom title'
  slot.dataset.installed = '1.0'
  const reply = vi.fn()
  showModeReview({ ...study, version: '1.1', rows: [{ ...study.rows[0], changed: true, host: [], own: ['quiz_tool'] }] }, reply)
  expect(slot.querySelector('strong')?.textContent).toContain('Custom title')
  expect(slot.querySelector('dt')?.textContent).toBe('New plugin tools')
  expect(slot.querySelector('.mk-tags')?.textContent).toBe('quiz_tool')
  expect(slot.querySelector('button')?.textContent).toBe('Keep 1.0')
  slot.querySelector('button')!.click()
  expect(reply).toHaveBeenCalledExactlyOnceWith(false)
})
