/** node verify.mjs <vault folder> <expected.json: path → sha256>. Fails on a missing, extra or different file. */
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

const [root, list] = process.argv.slice(2)
const expected = JSON.parse(readFileSync(list, 'utf8'))
const found = readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(root, join(e.parentPath, e.name)))
const own = found.filter((f) => f.split('/').some((part) => part.startsWith('.'))), files = found.filter((f) => !own.includes(f)) // dot files are the Unit's own
const missing = Object.keys(expected).filter((f) => !files.includes(f)), extra = files.filter((f) => !(f in expected))
const different = files.filter((f) => f in expected && createHash('sha256').update(readFileSync(join(root, f))).digest('hex') !== expected[f])
console.log(JSON.stringify({ expected: Object.keys(expected).length, files: files.length, missing: missing.length, extra: extra.slice(0, 10), different: different.length, own }))
if (missing.length || extra.length || different.length) process.exit(1)
