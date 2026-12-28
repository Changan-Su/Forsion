// node desktop/scripts/structure-report.mjs --base <ref> [--head <ref>]
// --write-baseline 只创建缺失的基线，普通运行只读 Git 提交和基线文件。
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, linkSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const baselineFile = fileURLToPath(new URL('./structure-baseline.json', import.meta.url))
const manifestFile = fileURLToPath(new URL('./kernel-manifest.json', import.meta.url))
const cwd = fileURLToPath(new URL('../..', import.meta.url))
const git = (args, input) => execFileSync('git', args, { cwd, input, maxBuffer: 128 << 20, stdio: ['pipe', 'pipe', 'pipe'] })
const commit = ref => git(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).toString().trim()

function tree(ref, isInput) {
  const files = new Map()
  for (const row of git(['ls-tree', '-rz', ref]).toString().split('\0')) {
    const match = /^100\d+ blob ([a-f0-9]+)\t(.*)$/s.exec(row)
    if (match && isInput(match[2])) files.set(match[2], match[1])
  }
  return files
}

// 批量读取普通文件的 Git 对象，路径中有换行也不会干扰对象分隔。
function contents(tree) {
  const files = new Map()
  const entries = [...tree]
  for (let i = 0; i < entries.length; i += 512) {
    const batch = entries.slice(i, i + 512)
    const blobs = git(['cat-file', '--batch'], batch.map(([, id]) => id + '\n').join(''))
    let offset = 0
    for (const [file, id] of batch) {
      const end = blobs.indexOf(10, offset)
      const [oid, type, size] = blobs.toString('ascii', offset, end).split(' ')
      offset = end + 1
      if (oid !== id || type !== 'blob' || blobs[offset + Number(size)] !== 10) throw new Error('Unreadable Git object')
      files.set(file, blobs.toString('utf8', offset, offset + Number(size)))
      offset += Number(size) + 1
    }
  }
  return files
}

function changes(base, head, current, files, metrics) {
  const fork = git(['merge-base', commit(base), head]).toString().trim()
  const previous = tree(fork, metrics.isInput)
  const before = new Map(), after = new Map()
  for (const [file, id] of previous) if (id !== current.get(file)) before.set(file, id)
  for (const [file, id] of current) if (id !== previous.get(file)) after.set(file, files.get(file))
  return metrics.netLines(contents(before), after)
}

const entries = {
  renderer: '主窗 / Main window',
  main: '主进程 / Main process',
  engine: '引擎 / Standalone engine',
  capsule: '语音小窗 / Dictation window',
  mobile: '手机登录后 / Mobile after sign-in',
}
const unknown = '未知 / Unknown'
const count = n => Number.isSafeInteger(n) && n >= 0
const signed = n => n > 0 ? '+' + n : String(n)
const delta = (n, base) => count(n) && count(base) ? signed(n - base) : unknown
const format = n => count(n) ? String(n) : unknown
// 日志行中间的 ##[ 也可能被 Runner 当成命令前缀。
const escapeCell = value => typeof value === 'string' ? value.replace(/##\[|[`|\x00-\x1f]/g, encodeURIComponent) : unknown
const cell = file => '`' + escapeCell(file) + '`'

export function globRegExp(pattern) {
  let source = '^'
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]
    if (char === '*' && pattern[i + 1] === '*') {
      if (pattern[i + 2] === '/') {
        source += '(?:.*/)?'
        i += 2
      } else {
        source += '.*'
        i++
      }
    } else if (char === '*') {
      source += '[^/]*'
    } else if (char === '?') {
      source += '[^/]'
    } else {
      source += char.replace(/[\\^$+?.()|[\]{}]/g, '\\$&')
    }
  }
  return new RegExp(source + '$')
}

function readManifest(file) {
  try {
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    const groups = []
    for (const [kind, collection] of [['kernel', manifest.kernel], ['module', manifest.modules]]) {
      if (!collection || typeof collection !== 'object' || Array.isArray(collection) || !Object.keys(collection).length) return null
      for (const [id, item] of Object.entries(collection)) {
        const patterns = item?.patterns
        if (!id.trim() || id.includes('\0') || !Array.isArray(patterns) || !patterns.length
          || patterns.some(pattern => typeof pattern !== 'string' || !pattern.trim())) return null
        groups.push({ kind, id, label: typeof item.label === 'string' ? item.label : id, matchers: patterns.map(globRegExp) })
      }
    }
    return groups
  } catch {
    return null
  }
}

function manifestFiles(files, groups, metrics) {
  if (!groups) return null
  const eligible = [...files.keys()].filter(file => metrics.kindOf(file, files.get(file)) === 'src')
  const owners = new Map()
  for (const group of groups) {
    for (const matcher of group.matchers) {
      let matched = false
      for (const file of eligible) {
        if (!matcher.test(file)) continue
        if (owners.has(file) && owners.get(file) !== group) return null
        owners.set(file, group)
        matched = true
      }
      if (!matched) return null
    }
  }
  return { owners, unclassified: eligible.length - owners.size }
}

function kernelReferences(importPairs, owners) {
  const references = {}
  for (const [file, targets] of importPairs) {
    if (!targets) return null
    const kernel = owners.get(file).id
    for (const [to, runtime] of targets) {
      const group = owners.get(to)
      if (group?.kind !== 'module') continue
      const key = kernel + '\0' + group.id
      const item = references[key] ??= { kernel, module: group.id, runtime: 0, typeOnly: 0 }
      item[runtime ? 'runtime' : 'typeOnly']++
    }
  }
  return references
}

export function measureReport(files, metrics, file = manifestFile) {
  const groups = readManifest(file)
  const indexed = manifestFiles(files, groups, metrics)
  if (!indexed) return { ...metrics.measure(files), kernel: null }

  const { owners, unclassified } = indexed
  const parts = Object.create(null), moduleLabels = Object.create(null)
  for (const { kind, id, label } of groups) {
    if (kind === 'kernel') parts[id] = { label, files: 0, code: 0 }
    else moduleLabels[id] = label
  }
  const importPairs = new Map()
  for (const [name, group] of owners) {
    if (group.kind !== 'kernel') continue
    const part = parts[group.id]
    part.files++
    part.code += metrics.linesOf(name, files.get(name)).code
    importPairs.set(name, null)
  }
  const now = metrics.measure(files, importPairs)
  now.kernel = { parts, moduleLabels, references: kernelReferences(importPairs, owners), unclassified }
  return now
}

export function validBaseline(data) {
  return Object.keys(entries).every(key => count(data?.startup?.[key]?.files) && count(data?.startup?.[key]?.code))
    && count(data.cycles?.renderer) && count(data.cycles?.engine)
    && count(data.amadeus?.runtime) && count(data.amadeus?.typeOnly)
    && data.largeFiles != null && typeof data.largeFiles === 'object' && !Array.isArray(data.largeFiles)
    && Object.values(data.largeFiles).every(n => count(n) && n >= 3000)
}

export function createBaseline(file, data) {
  if (!validBaseline(data)) throw new Error('Incomplete baseline')
  const temp = file + '.' + randomUUID() + '.tmp'
  const fd = openSync(temp, 'wx')
  try {
    try {
      writeFileSync(fd, JSON.stringify(data, null, 2) + '\n')
    } finally {
      closeSync(fd)
    }
    // 硬链接只发布完整文件，已有同名文件时会失败。
    linkSync(temp, file)
  } finally {
    unlinkSync(temp)
  }
}

export function summary(now, baseline, net) {
  const out = ['## 结构报告 / Structure report', '', '仅供参考，不阻断合并。Δ 表示相对基线的变化。 / Informational only. Δ shows the change from the baseline.']
  function table(title, header, rows) {
    out.push('', '### ' + title, '', '| ' + header.join(' | ') + ' |', '|---|' + '---:|'.repeat(header.length - 1))
    for (const row of rows) out.push('| ' + row.join(' | ') + ' |')
  }
  if (!baseline) out.push('', '基线不可用，差值未知。 / Baseline unavailable. Deltas are unknown.')
  table('启动必载量 / Static startup dependencies',
    ['入口 / Entry', '文件 / Files', '较基线 / Δ', '代码行 / Code lines', '较基线 / Δ'],
    Object.entries(entries).map(([key, label]) => {
      const current = now.startup[key], base = baseline?.startup[key]
      return [label, format(current?.files), delta(current?.files, base?.files), format(current?.code), delta(current?.code, base?.code)]
    }))
  table('最大静态导入环 / Largest strongly connected component',
    ['范围 / Scope', '文件 / Files', '较基线 / Δ'],
    [['renderer', '渲染层 / Renderer'], ['engine', '引擎 / Engine']].map(([key, label]) =>
      [label, format(now.cycles[key]), delta(now.cycles[key], baseline?.cycles[key])]))

  const large = now.largeFiles, old = baseline?.largeFiles
  const rows = Object.entries(large).sort((a, b) => b[1] - a[1]).map(([file, lines]) =>
    [cell(file), lines, old && !Object.hasOwn(old, file) ? '新上榜 / New' : delta(lines, old?.[file])])
  for (const file of Object.keys(old ?? {})) {
    if (!Object.hasOwn(large, file)) rows.push([cell(file), '已移出 / Off list', '—'])
  }
  table('满 3,000 物理行的产品文件 / Product files with ≥ 3,000 physical lines (' + Object.keys(large).length + ')',
    ['文件 / File', '物理行 / Lines', '较基线 / Δ'], rows)

  const total = item => item && item.runtime + item.typeOnly
  const current = now.amadeus, base = baseline?.amadeus
  table('`amadeus/` 对上层目录的引用 / Imports from `amadeus/` to the rest of `frontend/src/`',
    ['引用 / Imports', '文件对 / File pairs', '较基线 / Δ'], [
      ['运行时 / Runtime', format(current?.runtime), delta(current?.runtime, base?.runtime)],
      ['纯类型 / Type only', format(current?.typeOnly), delta(current?.typeOnly, base?.typeOnly)],
      ['合计 / Total', format(total(current)), delta(total(current), total(base))],
    ])

  const kernel = now.kernel
  const oldKernel = baseline?.kernel
  const kernelGroups = kernel ? Object.entries(kernel.parts) : []
  table('内核各部分 / Kernel sections',
    ['部分 / Section', '文件 / Files', '较基线 / Δ', '代码行 / Code lines', '较基线 / Δ'],
    kernelGroups.length ? kernelGroups.map(([id, item]) => {
      const old = oldKernel?.parts?.[id]
      return [escapeCell(item.label), format(item.files), delta(item.files, old?.files), format(item.code), delta(item.code, old?.code)]
    }) : [['内核清单 / Kernel manifest', unknown, unknown, unknown, unknown]])
  out.push('', '未归类文件 / Unclassified files: ' + format(kernel?.unclassified)
    + '（较基线 / Δ ' + delta(kernel?.unclassified, oldKernel?.unclassified) + '）')

  const referenceMap = kernel?.references
  const oldReferences = oldKernel?.references
  const record = value => value && typeof value === 'object' && !Array.isArray(value)
  const hasBase = record(oldReferences) && record(oldKernel.parts) && record(oldKernel.moduleLabels)
    && Object.keys(oldKernel.parts).length && Object.keys(oldKernel.moduleLabels).length
    && Object.entries(oldReferences).every(([key, item]) => count(item?.runtime) && count(item?.typeOnly)
      && typeof item.kernel === 'string' && typeof item.module === 'string' && key === item.kernel + '\0' + item.module)
  const referenceKeys = referenceMap
    ? [...new Set([...Object.keys(referenceMap), ...Object.keys(hasBase ? oldReferences : {})])] : []
  const referenceRows = referenceKeys.sort((a, b) =>
    (total(referenceMap[b]) ?? 0) - (total(referenceMap[a]) ?? 0) || a.localeCompare(b)
  ).map((key, index) => {
    const item = referenceMap[key]
    const { kernel: section, module } = item ?? oldReferences[key]
    const partLabel = kernel.parts[section]?.label ?? oldKernel?.parts?.[section]?.label ?? section
    const moduleLabel = kernel.moduleLabels[module] ?? oldKernel?.moduleLabels?.[module] ?? module
    // 基线只存有引用的组合。两组都在基线里，缺席的组合才代表零。
    const known = hasBase && Object.hasOwn(oldKernel.parts, section) && Object.hasOwn(oldKernel.moduleLabels, module)
    const old = known ? oldReferences[key] ?? { runtime: 0, typeOnly: 0 } : null
    const runtime = item?.runtime ?? 0, typeOnly = item?.typeOnly ?? 0
    return [item && index < 20 ? String(index + 1) : '—', escapeCell(partLabel), escapeCell(moduleLabel),
      runtime, delta(runtime, old?.runtime), typeOnly, delta(typeOnly, old?.typeOnly)]
  })
  if (!referenceRows.length) {
    const n = referenceMap ? 0 : undefined
    const change = delta(n, hasBase ? 0 : undefined)
    referenceRows.push(['—', '合计 / Total', '—', format(n), change, format(n), change])
  }
  table('内核到功能模块的引用 / Kernel to feature-module references',
    ['前 20 排名 / Top 20 rank', '内核部分 / Kernel section', '功能模块 / Feature module', '运行时 / Runtime', '较基线 / Δ', '纯类型 / Type only', '较基线 / Δ'],
    referenceRows)
  table('PR 净增行（相对共同祖先） / Net change since the merge base',
    ['类别 / Category', '代码行 / Code lines', '物理行 / Physical lines'],
    [['src', '产品代码 / Product'], ['test', '测试 / Tests'], ['scripts', '台架脚本 / Scripts']].map(([key, label]) =>
      [label, net ? signed(net[key].code) : unknown, net ? signed(net[key].lines) : unknown]))
  if (now.issues?.length) {
    const labels = { ...entries, cycles: '最大环 / Cycles', amadeus: '`amadeus/` 引用 / Imports',
      graph: '启动量、最大环和上层引用 / Startup, cycles and imports' }
    out.push('', '以下文件的依赖解析不完整，所列指标未知。 / Incomplete dependencies make these measurements unknown.', '')
    for (const { file, keys } of now.issues) out.push('- ' + cell(file) + ' — ' + keys.map(key => labels[key]).join(', '))
  }
  out.push('', '启动量含 CSS。JS/TS 按非注释词元覆盖的行计数，跨行字符串内部的空行也可能计入，上限是全文件非空行数。'
    + ' / Startup includes CSS. JS/TS counts lines spanned by non-comment tokens, including blank lines inside multiline strings, capped at the number of nonblank lines in the file.')
  out.push('', '`scripts/` 下的测试文件归入台架脚本。 / Test files under `scripts/` count as scripts.')
  return out.join('\n') + '\n'
}

function readBaseline() {
  try {
    const data = JSON.parse(readFileSync(baselineFile, 'utf8'))
    if (validBaseline(data)) return data
  } catch {
    // 仍可输出当前值。
  }
  return null
}

async function run() {
  const { values } = parseArgs({ options: {
    base: { type: 'string' }, head: { type: 'string', default: 'HEAD' }, 'write-baseline': { type: 'boolean' },
  } })
  const metrics = await import('./lib/structure.mjs')
  const head = commit(values.head)
  const current = tree(head, metrics.isInput)
  const files = contents(current)
  const now = measureReport(files, metrics)
  if (values['write-baseline']) createBaseline(baselineFile, now)
  let net
  if (values.base) {
    try {
      net = changes(values.base, head, current, files, metrics)
    } catch {
      // 分叉点或旧文件不可读时，只把净增行标为未知。
    }
  }
  return summary(now, readBaseline(), net)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const body = await run().catch(error => error.code === 'EEXIST'
    ? '基线文件已存在，未覆盖。 / The existing baseline was left unchanged.\n'
    : '## 结构报告 / Structure report\n\n无法完成统计，结果未知。 / Measurement unavailable.\n')
  console.log(body)
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, body)
    } catch {
      console.warn('作业摘要写入失败，请查看日志。 / Summary unavailable. See the job log.')
    }
  }
}
