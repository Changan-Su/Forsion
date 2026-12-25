// Run with npm run bench:vault. All files are synthetic and confined to a temporary directory.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { VaultIndex } from '../electron/amadeus/fs/vaultIndex'
import { VaultManager } from '../electron/amadeus/fs/vaultManager'
import { resolveRenderPage } from '../frontend/src/amadeus/lib/renderPageLink'
import source from './performance-source.cjs'

const size = Number(process.env.NOTES ?? 1000)
const rounds = Number(process.env.ROUNDS ?? 5)
assert(Number.isSafeInteger(size) && size >= 16 && Number.isSafeInteger(rounds) && rounds >= 1)
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const pages = Array.from({ length: size }, (_, i) => `group-${i % 8}/Note-${i}.md`)
const corpus = pages.map((_, i) =>
  `# Note ${i}\n\n[[Note-${(i + 1) % size}]] [[${pages[(i + 7) % size]}|see also]] [[Missing-${i}]]\n\n#work/${i % 3} sample text\n`)
const tree = source()
const measurements: Record<string, unknown> = {}
async function measure(name: string, run: () => unknown) {
  const ms: number[] = []
  let sha256 = ''
  let firstMs = 0
  for (let i = 0; i <= rounds; i++) {
    const start = performance.now()
    const result = await run()
    const elapsed = performance.now() - start
    const hash = digest(result)
    if (i) {
      ms.push(elapsed)
      assert.equal(hash, sha256, name)
    } else {
      firstMs = elapsed
      sha256 = hash
    }
  }
  const median = [...ms].sort((a, b) => a - b)[Math.floor(rounds / 2)]
  measurements[name] = { firstMs, median, ms, sha256 }
}

const root = await mkdtemp(join(tmpdir(), 'vault-bench-'))
try {
  for (let i = 0; i < 8; i++) await mkdir(join(root, `group-${i}`))
  for (let i = 0; i < size; i += 32) {
    await Promise.all(pages.slice(i, i + 32).map((p, j) => writeFile(join(root, p), corpus[i + j])))
  }
  const vault = new VaultManager()
  vault.setRoot(root)
  const index = new VaultIndex(vault)
  await measure('build', async () => {
    await index.build()
    return index.noteReplaceCandidates('sample text')
  })
  await measure('backlinks', () => index.backlinks(pages[0]))
  await measure('backlinksNavigate', () => pages.slice(0, 16).map(page => index.backlinks(page)))
  await measure('relatedClosure', () => index.relatedClosure(pages[0], 'page'))
  await measure('resolveEmbeds', () => pages.map(p => index.resolveBlock(p)))
  await measure('resolveQualified', () => {
    const snapshot = [...pages]
    return pages.map(p => resolveRenderPage(p, snapshot))
  })
  await measure('search', () => index.search('sample text'))
  assert.equal(index.backlinks(pages[0]).length, 2)
  assert.equal((await index.relatedClosure(pages[0], 'page')).pages.length, size - 1)
  // A separate tree so changing NOTES cannot change the attachment workload.
  const assets = join(root, 'attachments')
  const folders = 150, perFolder = 12, count = 250
  const dir = (n: number) => 'folder-' + String(n % folders).padStart(3, '0')
  for (let i = 0; i < folders; i++) {
    const folder = join(assets, dir(i))
    await mkdir(folder, { recursive: true })
    await Promise.all(Array.from({ length: perFolder }, (_, n) =>
      writeFile(join(folder, 'bare-' + (n * folders + i) + '.txt'), 'Attachment')))
  }
  const ids = Array.from({ length: count }, (_, i) => i * 7 % (folders * perFolder))
  const refs = ids.map(id => '![[' + 'bare-' + id + '.txt]]').join('\n\n')
  await writeFile(join(assets, 'seed.md'), refs)
  vault.setRoot(assets)
  await index.build()
  const preview = async () => (await index.relatedClosure('seed.md', 'page')).files
  await measure('relatedClosureWikiBareNames', preview)
  assert.deepEqual(await preview(), ids.map(id => dir(id) + '/bare-' + id + '.txt').sort())
  assert.equal(tree.sourceSha256, source().sourceSha256, 'Source changed during measurement')
  console.log(JSON.stringify({ tree, node: process.version, cpu: cpus()[0].model, size, rounds, warmups: 1,
    corpus: digest(corpus), attachments: { folders, perFolder, count, corpus: digest(refs) }, measurements }, null, 2))
} finally {
  await rm(root, { recursive: true, force: true })
}
