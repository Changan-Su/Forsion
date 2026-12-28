import { expect, it } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { modeChanges } from './modeDisclosure'

it('reviews real bundle instructions, only adds new tools on upgrade, and rejects missing contracts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mode-test-'))
  const old = join(root, 'old')
  const incoming = join(root, 'new')
  async function seed(dir: string, host: string[], contract = 'prompt.md') {
    const folder = join(dir, 'tangu-plugins', 'quiz')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'prompt.md'), 'ask first')
    await writeFile(join(folder, 'tangu-plugin.json'), JSON.stringify({ id: 'quiz', modes: [
      { id: 'learn', name: { zh: '学习', en: 'Study' }, run: { contract, tools: { host }, memory: { write: 'agent' } } },
    ] }))
  }
  try {
    await seed(incoming, ['ask_user', 'remember'])
    expect(await modeChanges(incoming, old, true)).toMatchObject([{ contract: 'ask first', memory: 'agent' }])
    await seed(old, ['ask_user'])
    expect(await modeChanges(incoming, old, true)).toMatchObject([{ changed: true, host: ['remember'] }])
    await seed(old, ['remember', 'ask_user'])
    expect(await modeChanges(incoming, old, true)).toEqual([])
    await seed(old, ['remember', 'ask_user'], 'missing')
    expect(await modeChanges(incoming, old, true)).toMatchObject([{ host: ['ask_user', 'remember'] }])
    await seed(incoming, [], 'missing')
    await expect(modeChanges(incoming, old, true)).rejects.toThrow('missing')
    await seed(incoming, [], '../prompt.md')
    await expect(modeChanges(incoming, old, true)).rejects.toThrow('invalid')
  } finally { await rm(root, { recursive: true, force: true }) }
})
