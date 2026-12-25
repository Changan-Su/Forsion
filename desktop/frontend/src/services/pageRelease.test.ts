// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { holdPageRelease, reportRunsForRelease, savePageBeforeRelease } from '../../../../tangu-agent/src/contracts/pageRelease'
import { installPageRelease } from './pageRelease'
import { useUploads } from './uploads'
import { clearDraft, setDraftField } from '../views/chat2/composerDrafts'

const ask = (): Promise<boolean> => window.__forsionPreparePageRelease!()
let off: Array<() => void> = []
beforeEach(() => { off = [installPageRelease()] })
afterEach(() => { off.forEach((f) => f()); document.body.innerHTML = '' })

const type = (html: string, selector: string, text: string): HTMLElement => {
  document.body.insertAdjacentHTML('beforeend', html)
  const el = document.querySelector<HTMLElement>(selector)!
  if ('value' in el) (el as HTMLInputElement).value = text
  else el.textContent = text
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  return el
}

describe('preparePageRelease', () => {
  it('waits for word about running Agents: nobody said yet = stays', async () => {
    expect(await ask()).toBe(false)
    reportRunsForRelease(() => false)
    expect(await ask()).toBe(true)
  })
  it('saves first and answers only after the save landed', async () => {
    let landed = (): void => {}
    off.push(savePageBeforeRelease(() => new Promise<void>((r) => { landed = r })))
    const done = vi.fn()
    const p = ask().then(done)
    await new Promise((r) => setTimeout(r))
    expect(done).not.toHaveBeenCalled()
    landed()
    await p
    expect(done).toHaveBeenCalledWith(true)
  })
  it('a save that failed keeps the page', async () => {
    const drop = savePageBeforeRelease(async () => { throw new Error('Disk full') })
    expect(await ask()).toBe(false)
    drop()
    expect(await ask()).toBe(true)
  })
  it('a hold keeps the page until it is over, also one that starts while saving or cannot tell', async () => {
    let busy = true
    off.push(holdPageRelease(() => busy))
    expect(await ask()).toBe(false)
    busy = false
    expect(await ask()).toBe(true)
    const drop = savePageBeforeRelease(() => { busy = true })
    expect(await ask()).toBe(false)
    drop(); busy = false
    off.push(holdPageRelease(async () => { throw new Error('Offline') }))
    expect(await ask()).toBe(false)
  })
})

describe('what the page holds', () => {
  it('an unsent message', async () => {
    setDraftField('s1', 'text', 'half a thought')
    expect(await ask()).toBe(false)
    clearDraft('s1')
    expect(await ask()).toBe(true)
  })
  it('an upload on its way; a finished one does not count', async () => {
    const entry = { id: 'u', name: 'a.txt', size: 1, sent: 0, phase: 'uploading' } as never
    useUploads.setState({ u: entry })
    expect(await ask()).toBe(false)
    useUploads.setState({ u: { ...(entry as object), phase: 'done' } as never })
    expect(await ask()).toBe(true)
    useUploads.setState({}, true)
  })
  it('a form field typed into, until it is emptied or gone', async () => {
    const a = type('<textarea id="a"></textarea>', '#a', 'draft') as HTMLTextAreaElement
    expect(await ask()).toBe(false)
    a.value = ''
    expect(await ask()).toBe(true)
    const b = type('<div id="b" contenteditable="true"></div>', '#b', 'draft')
    expect(await ask()).toBe(false)
    b.remove()
    expect(await ask()).toBe(true)
  })
  it('text the page came with, or a search, does not count', async () => {
    document.body.innerHTML = '<textarea>saved</textarea>'
    expect(await ask()).toBe(true)
    type('<input id="q" type="search">', '#q', 'cats')
    expect(await ask()).toBe(true)
  })
  it('a note body is saved by its own editor; a Chat Box inside a note is not', async () => {
    type('<div class="unified-page"><div class="ProseMirror" id="n"></div></div>', '#n', 'note')
    expect(await ask()).toBe(true)
    type('<div class="unified-page"><div class="t2c-ed-shell"><div class="ProseMirror" id="c"></div></div></div>', '#c', 'question')
    expect(await ask()).toBe(false)
  })
  it('a field a block shows inside a note body is not part of the note', async () => {
    type('<div class="unified-page"><div class="ProseMirror"><textarea id="t"></textarea></div></div>', '#t', 'draft')
    expect(await ask()).toBe(false)
  })
  it('a choice made in a dialog may wait for its Save button; elsewhere it took effect', async () => {
    type('<select id="s1"><option>a</option></select>', '#s1', 'a')
    expect(await ask()).toBe(true)
    type('<div role="dialog"><select id="s2"><option>a</option></select></div>', '#s2', 'a')
    expect(await ask()).toBe(false)
  })
  it('a frame someone worked in: nothing about it can be seen from here', async () => {
    document.body.innerHTML = '<iframe id="f" tabindex="0"></iframe>'
    const f = document.querySelector<HTMLElement>('#f')!
    expect(await ask()).toBe(true)
    f.focus()
    window.dispatchEvent(new Event('blur'))
    expect(await ask()).toBe(false)
    f.remove()
    expect(await ask()).toBe(true)
  })
})
