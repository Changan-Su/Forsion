import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

function load(id: string, ...args: unknown[]) {
  const folder = new URL('../../examples/addons/flashcards-' + id + '/', import.meta.url)
  const manifest = JSON.parse(readFileSync(new URL('manifest.json', folder), 'utf8'))
  expect(manifest.apiVersion).toBe(2)
  expect(manifest.extends).toEqual({ id: 'flashcards', minVersion: '1.3.1' })
  return new Function('ctx', 'window', 'document', readFileSync(new URL(manifest.main, folder), 'utf8'))(...args)
}

const deck = '<!-- card:c1 -->\nQ: #1\n<hello>\t&\nA: "two"\n'
function exporter() {
  const stored = new Map<string, string>()
  let root = 'vault'
  const app = {
    workFolder: () => 'custom',
    vaultRoot: () => root,
    readFile: vi.fn(async (_path: string): Promise<string | null> => deck),
    writeFileScoped: vi.fn(async (path: string, value: string, expected: string, options: { create: boolean }) => {
      if (options.create !== true || expected !== root || stored.has(path)) return false
      stored.set(path, value)
      return true
    }),
  }
  let run!: () => Promise<void>
  const notify = vi.fn()
  const dispose = load('anki', { app, notify, base: { files: async () => ['a/a.deck.md', 'b/a.deck.md'] },
    registerCommand: (command: { run: typeof run }) => { run = command.run } })
  return { run, dispose, app, stored, notify, switchVault: () => { root = 'other' } }
}

describe('Flashcard developer examples', () => {
  it('escapes text, skips metadata and never replaces existing or same-name exports', async () => {
    const e = exporter()
    e.stored.set('custom/a.anki.txt', 'mine')
    e.app.readFile.mockResolvedValueOnce('\uFEFF---\n<!-- card:x -->\nQ: private\nA: data\n...\n' + deck.replaceAll('\n', '\r\n'))
    await Promise.all([e.run(), e.run()])
    expect(e.stored.size).toBe(3)
    await e.run()
    expect(e.stored.get('custom/a.anki.txt')).toBe('mine')
    expect(e.stored.size).toBe(5)
    for (const s of [...e.stored.values()].slice(1)) {
      expect(s).toBe('#separator:tab\n#html:true\n&#35;1<br>&lt;hello&gt;&#9;&amp;\t&quot;two&quot;\n')
    }
  })
  it('does not turn an indented preamble into a card', async () => {
    const e = exporter()
    e.app.readFile.mockResolvedValueOnce('    <!-- card:example -->\nQ: private\nA: preamble\n' + deck)
    await e.run()
    expect(e.stored.get('custom/a.anki.txt')).not.toContain('private')
  })
  it('skips incomplete decks and unreadable sources', async () => {
    const e = exporter()
    e.app.readFile.mockResolvedValueOnce(deck + '<!-- card:c2 -->\nQ: missing').mockRejectedValueOnce(new Error())
    await e.run()
    expect(e.app.writeFileScoped).not.toHaveBeenCalled()
    expect(e.notify).toHaveBeenCalledWith(expect.stringContaining('跳过 2'), { level: 'warning' })
  })
  it.each(['dispose', 'switchVault'] as const)('stops on %s while reading', async change => {
    const e = exporter()
    e.app.readFile.mockImplementationOnce(async () => { e[change](); return deck })
    await e.run()
    expect(e.app.writeFileScoped).not.toHaveBeenCalled()
  })
  it('reports a write failure and preserves the other export', async () => {
    const e = exporter()
    e.app.writeFileScoped.mockRejectedValueOnce(new Error())
    await e.run()
    expect(e.stored.size).toBe(1)
    expect(e.notify).toHaveBeenCalledWith(expect.stringContaining('跳过 1'), { level: 'warning' })
  })
  it('only reads the displayed face, stops on change, and leaves unrelated speech alone', () => {
    vi.useFakeTimers()
    try {
      let answer: string | null = null
      let click!: () => void
      const element = { isConnected: true, setAttribute: vi.fn(), removeEventListener: vi.fn(),
        addEventListener: (_: string, cb: () => void) => { click = cb } }
      const synth = { speak: vi.fn(), cancel: vi.fn(), speaking: false, getVoices: () => [
        { lang: 'en-US', localService: false }, { lang: 'en-US', localService: true }, { lang: 'zh-CN', localService: true },
      ] }
      const notify = vi.fn()
      const view = { text: (s: string) => s.includes('divider') ? answer : 'front', insert: vi.fn() }
      const stop = load('read-aloud', { base: { view: () => view }, notify }, { speechSynthesis: synth,
        SpeechSynthesisUtterance: class { constructor(public text: string) {} } }, { createElement: () => element })
      click()
      expect(synth.speak.mock.calls[0][0]).toMatchObject({ text: 'front', voice: { localService: true } })
      answer = '答案'
      vi.advanceTimersByTime(200)
      expect(synth.cancel).toHaveBeenCalledTimes(1)
      click()
      expect(synth.speak.mock.calls[1][0]).toMatchObject({ text: answer, lang: 'zh-CN' })
      synth.speak.mock.calls[0][0].onend()
      click()
      expect(synth.cancel).toHaveBeenCalledTimes(2)
      answer = ''
      click()
      expect(synth.speak).toHaveBeenCalledTimes(2)
      answer = '答案'
      synth.getVoices = () => [{ lang: 'zh-CN', localService: false }]
      click()
      expect(notify).toHaveBeenCalled()
      synth.speaking = true
      click()
      stop()
      expect(synth.speak).toHaveBeenCalledTimes(2)
      expect(synth.cancel).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
})
