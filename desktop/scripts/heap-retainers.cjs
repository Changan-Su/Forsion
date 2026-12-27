/**
 * 堆快照里「谁还留着它」:命中的节点到 GC 根的最短留住链,相同的链合并计数。
 *   node --max-old-space-size=6000 scripts/heap-retainers.cjs <文件.heapsnapshot> <名字正则> [--skip=<正则>] [--top=4]
 * 脱离文档的 DOM 节点名字前带「脱离 」,例:'^脱离 .*dv-groupview'。
 * --skip:走链时绕开这些节点。绕开后命中 0 个 = 不经过这些节点就到不了它(正则别匹配到目标自己,同名节点会一起绕开)。
 * 快照用 perf-footprint.probe.cjs heap --keep-snapshot=<文件> 存。@ 后面是「脚本号:行:列」,行列对应 out/ 里的产物。
 */
const fs = require('node:fs')
const [file, pat] = process.argv.slice(2), arg = (k) => process.argv.find((x) => x.startsWith(`--${k}=`))?.slice(k.length + 3)
const h = JSON.parse(fs.readFileSync(file)), re = new RegExp(pat), skip = arg('skip') && new RegExp(arg('skip'))
const { node_fields: nf, edge_fields: ef, node_types: [NT], edge_types: [ET] } = h.snapshot.meta
const { nodes: N, edges: E, strings: S } = h, NF = nf.length, EF = ef.length, n = N.length / NF
const iN = nf.indexOf('name'), iC = nf.indexOf('edge_count'), iD = nf.indexOf('detachedness')
const loc = {}; for (let k = 0; k < (h.locations || []).length; k += 4) loc[h.locations[k] / NF] = ` @${h.locations[k + 1]}:${h.locations[k + 2] + 1}:${h.locations[k + 3] + 1}`
const name = (i) => `${N[i * NF + iD] === 2 ? '脱离 ' : ''}${NT[N[i * NF]]} ${S[N[i * NF + iN]].slice(0, 60)}`
const first = new Uint32Array(n + 1); for (let i = 0; i < n; i++) first[i + 1] = first[i] + N[i * NF + iC]
const edge = (e) => { const t = ET[E[e * EF]]; return t === 'element' || t === 'hidden' ? '[]' : String(S[E[e * EF + 1]]).slice(0, 40).replace(/^\d+$/, '[]') }
const from = new Int32Array(n).fill(-1), via = new Int32Array(n), queue = [0]; from[0] = 0
for (let k = 0; k < queue.length; k++) for (let i = queue[k], e = first[i]; e < first[i + 1]; e++) {
  const to = E[e * EF + 2] / NF
  if (ET[E[e * EF]] === 'weak' || from[to] !== -1 || skip?.test(name(to))) continue
  from[to] = i; via[to] = e; queue.push(to)
}
const chains = {}; let hit = 0
for (let i = 1; i < n; i++) if (from[i] !== -1 && re.test(name(i))) {
  hit++; const c = []; for (let x = i; x && c.length < 26; x = from[x]) c.push(`${name(x)}${loc[x] || ''} ← ${edge(via[x])}`)
  const k = c.join('\n    '); chains[k] = (chains[k] || 0) + 1
}
console.log(`命中 ${hit} 个`)
for (const [k, v] of Object.entries(chains).sort((a, b) => b[1] - a[1]).slice(0, +(arg('top') || 4))) console.log(`×${v}\n    ${k}`)
