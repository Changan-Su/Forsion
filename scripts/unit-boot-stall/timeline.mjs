/** node timeline.mjs <probe folder>: what the Unit's processes did, second by second. */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2], lines = (file) => readFileSync(join(dir, file), 'utf8').trim().split('\n')
const first = Math.min(...readdirSync(dir).filter((f) => f.endsWith('-unit.jsonl')).map((f) => JSON.parse(lines(f)[0]).t)) / 1000
for (const file of readdirSync(dir).filter((f) => f.endsWith('.jsonl') && !f.includes('.blocks.'))) {
  const rows = lines(file).map((l) => JSON.parse(l)), step = Math.max(1, Math.ceil(rows.length / 80))
  console.log(`${file}  second:cpu ms/longest loop delay ms/rss MB`)
  console.log(rows.filter((r, i) => i % step === 0 || r.loopMax > 500).map((r) => `${Math.round(r.t / 1000 - first)}:${r.cpu}/${r.loopMax}/${r.rss}`).join(' '))
}
if (existsSync(join(dir, 'procs.log'))) { // utime + stime are fields 14 and 15, in 1/100 s
  const at = [], last = new Map()
  for (const line of lines('procs.log')) {
    if (/^\d+$/.test(line)) { at.push({ t: Number(line), used: {} }); continue }
    const m = line.match(/^(\d+) \((.*)\) \S (.*)$/); if (!m) continue
    const fields = m[3].split(' '), total = Number(fields[10]) + Number(fields[11]), key = `${m[1]}-${m[2]}`
    const used = total - (last.get(key) ?? 0); last.set(key, total)
    if (used > 5) at.at(-1).used[key] = used * 10
  }
  const step = Math.max(1, Math.ceil(at.length / 60))
  console.log('processes  second:{cpu ms since the line before}')
  console.log(at.filter((_, i) => i % step === 0).map((r) => `${Math.round(r.t - first)}:${JSON.stringify(r.used).replaceAll('"', '')}`).join(' '))
}
if (existsSync(join(dir, 'cgroup.log'))) {
  const rows = lines('cgroup.log').map((l) => Object.fromEntries([['t', Number(l.split(' ')[0])], ...[...l.matchAll(/(\w+)=(\d+)/g)].map((m) => [m[1], Number(m[2])])]))
  const step = Math.max(1, Math.ceil(rows.length / 60)), kept = rows.filter((_, i) => i % step === 0)
  console.log('whole container  second:cpu ms/throttled ms/wait for memory ms/wait for disk ms/memory MB+swap MB, per second')
  console.log(kept.slice(1).map((r, i) => { const p = kept[i], s = r.t - p.t || 1, d = (k) => Math.round((r[k] - p[k]) / 1000 / s); return `${Math.round(r.t - first)}:${d('usage_usec')}/${d('throttled_usec')}/${d('mem_wait_total')}/${d('io_wait_total')}/${r.mem}+${r.swap}` }).join(' '))
}
