import { createHash, randomBytes } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { mock } from 'node:test'

const skill = new URL('../../skills/forsion-plugin/', import.meta.url)
const read = path => readFileSync(new URL(path, skill), 'utf8')
const guide = read('SKILL.md').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
const files = { 'forsion-plugin/guide.md': guide }
for (const name of readdirSync(new URL('references/', skill))) {
  if (name.endsWith('.md')) files[`forsion-plugin/references/${name}`] = read(`references/${name}`)
}

// Only the published reference contains this selector. Neither the bundled skill nor the user message knows it.
const reference = 'forsion-plugin/references/builtin-ui.md'
const marker = randomBytes(8).toString('hex')
const row = `| Chat View / attachment preview strip below each composer | \`[data-attachment-strip="preview-${marker}"]\` | \`div\` |`
files[reference] = files[reference].replace(/^\| Chat View \/.*$/m, match => `${match}\n${row}`)
if (!files[reference].includes(row)) throw new Error('Missing chat selector table in builtin-ui.md')

const body = Buffer.from(JSON.stringify({
  schema: 1, edition: 'v2-15-19', minClient: '2.15.19', maxClient: '2.16.0', files,
}))
const etag = `"${createHash('sha256').update(body).digest('hex')}"`
const url = 'https://forsion.net/api/website/docs/manuals?client=2.15.19'
const moduleId = import.meta.resolve('../../dist/core/util/publicHttp.js')
const real = await import(moduleId)
mock.module(moduleId, {
  namedExports: {
    ...real,
    async fetchPublic(request, init, resolver) {
      if (request !== url || init.method !== 'GET') return real.fetchPublic(request, init, resolver)
      const unchanged = init.headers?.['If-None-Match'] === etag
      const stream = Readable.from(unchanged ? [] : [body])
      return {
        status: unchanged ? 304 : 200, statusText: unchanged ? 'Not Modified' : 'OK',
        headers: { 'content-type': 'application/json', etag },
        finalUrl: new URL(url), body: stream, raw: stream, destroy: () => stream.destroy(),
      }
    },
  },
})
