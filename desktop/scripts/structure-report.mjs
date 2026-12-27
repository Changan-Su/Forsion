// node desktop/scripts/structure-report.mjs --base <ref> [--head <ref>]
// --write-baseline 只创建缺失的基线，普通运行只读 Git 提交和基线文件。
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, linkSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { posix as path } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import ts from 'typescript'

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
const cell = file => '`' + file.replace(/##\[|[`|\x00-\x1f]/g, encodeURIComponent) + '`'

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

function readManifest() {
  try {
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
    if (!manifest || typeof manifest !== 'object' || !manifest.kernel || !manifest.modules) return null
    const groups = []
    for (const [kind, collection] of [['kernel', manifest.kernel], ['module', manifest.modules]]) {
      if (!collection || typeof collection !== 'object' || Array.isArray(collection)) return null
      for (const [id, item] of Object.entries(collection)) {
        if (!item || typeof item !== 'object' || !Array.isArray(item.patterns)
          || item.patterns.some(pattern => typeof pattern !== 'string' || !pattern)) return null
        groups.push({ kind, id, label: typeof item.label === 'string' ? item.label : id, patterns: item.patterns,
          matchers: item.patterns.map(globRegExp) })
      }
    }
    return { groups }
  } catch {
    return null
  }
}

function manifestFiles(files, manifest, metrics) {
  if (!manifest) return null
  const eligible = [...files].filter(([file, text]) => metrics.isInput(file) && metrics.kindOf(file, text) === 'src')
  const owners = new Map(), missing = [], conflicts = []
  for (const group of manifest.groups) {
    for (let index = 0; index < group.matchers.length; index++) {
      const matcher = group.matchers[index]
      const matched = eligible.filter(([file]) => matcher.test(file))
      if (!matched.length) missing.push(group.patterns[index])
      for (const [file] of matched) {
        const prior = owners.get(file)
        if (prior && prior.id !== group.id) conflicts.push([file, prior.id, group.id])
        else if (!prior) owners.set(file, group)
      }
    }
  }
  if (missing.length || conflicts.length) return null
  const groups = new Map(manifest.groups.map(group => [group.kind + ':' + group.id, { ...group, files: [] }]))
  for (const [file, text] of eligible) {
    const group = owners.get(file)
    if (group) groups.get(group.kind + ':' + group.id).files.push([file, text])
  }
  return { groups, eligible, unclassified: eligible.filter(([file]) => !owners.has(file)).map(([file]) => file) }
}

const importExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.css', '.d.ts', '.d.mts', '.d.cts']
const importSubstitutions = { '.js': ['.ts', '.tsx', '.jsx', '.d.ts'], '.jsx': ['.tsx'], '.mjs': ['.mts', '.ts', '.d.mts'], '.cjs': ['.cts', '.ts', '.d.cts'] }

function resolveManifestImport(from, spec, files) {
  const clean = spec.replace(/[?#].*$/, '')
  let name
  if (clean.startsWith('.')) name = path.normalize(path.join(path.dirname(from), clean))
  else if (clean.startsWith('@/')) name = path.normalize('desktop/frontend/src/' + clean.slice(2))
  else if (clean.startsWith('@shared/')) name = path.normalize('desktop/shared/' + clean.slice(8))
  else if (clean.startsWith('@engine/')) name = path.normalize('tangu-agent/src/' + clean.slice(8))
  else return null
  const candidates = [name]
  const extension = path.extname(name)
  for (const replacement of importSubstitutions[extension] ?? []) candidates.push(name.slice(0, -extension.length) + replacement)
  for (const extension of importExtensions) candidates.push(name + extension)
  for (const extension of importExtensions) candidates.push(name + '/index' + extension)
  return candidates.find(candidate => files.has(candidate)) ?? null
}

function manifestImports(file, text) {
  const edges = []
  const add = (node, typeOnly = false) => {
    if (node && ts.isStringLiteralLike(node)) edges.push({ spec: node.text, typeOnly })
  }
  if (file.endsWith('.css')) {
    const clean = text.replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, spec] of clean.matchAll(/@import\s+(?:url\(\s*)?['"]?([^'")\s;]+)/g)) {
      if (!/^(?:\w+:|\/\/)/.test(spec)) edges.push({ spec, typeOnly: false })
    }
    return edges
  }
  let source
  try {
    source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  } catch {
    return edges
  }
  const values = new Set()
  function isName(node) {
    const parent = node.parent
    return (ts.isBindingElement(parent) && parent.propertyName === node) || (parent.name === node && (
      ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isJsxAttribute(parent)
      || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertySignature(parent)
      || ts.isMethodSignature(parent) || ts.isGetAccessor(parent) || ts.isSetAccessor(parent) || ts.isEnumMember(parent)))
  }
  function collectValues(node, inType = false) {
    if (ts.isIdentifier(node)) {
      if (!inType && !isName(node)) values.add(node.text)
      return
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isImportEqualsDeclaration(node)) return
    const type = inType || ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)
      || ts.isTypeParameterDeclaration(node) || node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword)
    ts.forEachChild(node, child => collectValues(child, type))
  }
  collectValues(source)
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause
      const bindings = clause?.namedBindings
      const locals = clause?.name ? [clause.name.text] : []
      if (bindings && ts.isNamespaceImport(bindings)) locals.push(bindings.name.text)
      else for (const element of bindings?.elements ?? []) if (!element.isTypeOnly) locals.push(element.name.text)
      const allTypes = bindings && ts.isNamedImports(bindings) && bindings.elements.length > 0
        && bindings.elements.every(element => element.isTypeOnly)
      const onlyTypes = locals.length > 0 && locals.every(name => !values.has(name))
      add(node.moduleSpecifier, Boolean(clause?.isTypeOnly || allTypes || onlyTypes))
      return
    }
    if (ts.isExportDeclaration(node)) {
      const allTypes = node.exportClause && ts.isNamedExports(node.exportClause)
        && node.exportClause.elements.length > 0 && node.exportClause.elements.every(element => element.isTypeOnly)
      add(node.moduleSpecifier, Boolean(node.isTypeOnly || allTypes))
      return
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression, Boolean(node.isTypeOnly))
      return
    }
    if (ts.isImportTypeNode(node)) add(node.argument.literal, true)
    if (ts.isCallExpression(node)) {
      const call = node.expression.getText(source)
      if (call === 'require' || call === 'import' || call === 'require.resolve') add(node.arguments[0], false)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return edges
}

export function measureKernel(files, metrics, manifest = readManifest()) {
  const indexed = manifestFiles(files, manifest, metrics)
  if (!indexed) return null
  const parts = {}, moduleLabels = {}
  for (const group of indexed.groups.values()) {
    const rows = group.files.map(([file, text]) => metrics.linesOf(file, text))
    const item = { label: group.label, files: rows.length, code: rows.reduce((sum, row) => sum + row.code, 0) }
    if (group.kind === 'kernel') parts[group.id] = item
    else moduleLabels[group.id] = group.label
  }
  const references = {}
  const pairKinds = new Map()
  for (const group of indexed.groups.values()) {
    if (group.kind !== 'kernel') continue
    for (const [file, text] of group.files) {
      for (const edge of manifestImports(file, text)) {
        const target = resolveManifestImport(file, edge.spec, files)
        const targetGroup = target && [...indexed.groups.values()].find(item => item.kind === 'module' && item.files.some(([name]) => name === target))
        if (!targetGroup) continue
        const pair = group.id + '\0' + targetGroup.id + '\0' + file + '\0' + target
        const current = pairKinds.get(pair) ?? { kernel: group.id, module: targetGroup.id, runtime: false, typeOnly: false }
        current[edge.typeOnly ? 'typeOnly' : 'runtime'] = true
        pairKinds.set(pair, current)
      }
    }
  }
  for (const pair of pairKinds.values()) {
    const key = pair.kernel + '\0' + pair.module
    const item = references[key] ?? { kernel: pair.kernel, module: pair.module, runtime: 0, typeOnly: 0 }
    if (pair.runtime) item.runtime++
    else if (pair.typeOnly) item.typeOnly++
    references[key] = item
  }
  const topPairs = Object.values(references).sort((a, b) => (b.runtime + b.typeOnly) - (a.runtime + a.typeOnly)
    || a.kernel.localeCompare(b.kernel) || a.module.localeCompare(b.module)).slice(0, 20)
  return { parts, moduleLabels, references, topPairs, unclassified: indexed.unclassified.length }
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
      return [item.label, format(item.files), delta(item.files, old?.files), format(item.code), delta(item.code, old?.code)]
    }) : [['内核清单 / Kernel manifest', unknown, unknown, unknown, unknown]])
  out.push('', '未归类文件 / Unclassified files: ' + format(kernel?.unclassified)
    + '（较基线 / Δ ' + delta(kernel?.unclassified, oldKernel?.unclassified) + '）')

  const referenceMap = kernel?.references ?? {}
  const oldReferences = oldKernel?.references ?? {}
  const referenceKeys = kernel ? [...new Set([...Object.keys(referenceMap), ...Object.keys(oldReferences)])] : []
  const referenceLabel = (key, side) => {
    const item = side ?? kernel?.references?.[key] ?? oldReferences[key]
    if (!item) return [unknown, unknown]
    const part = kernel?.parts?.[item.kernel]?.label ?? oldKernel?.parts?.[item.kernel]?.label ?? item.kernel
    const module = kernel?.moduleLabels?.[item.module] ?? oldKernel?.moduleLabels?.[item.module] ?? item.module
    return [part, module]
  }
  const referenceRows = referenceKeys.sort((a, b) => {
    const totalOf = item => (item?.runtime ?? 0) + (item?.typeOnly ?? 0)
    return totalOf(referenceMap[b]) - totalOf(referenceMap[a]) || a.localeCompare(b)
  }).map((key, index) => {
    const item = referenceMap[key], old = oldReferences[key]
    const [part, module] = referenceLabel(key, item)
    const runtime = kernel ? (item?.runtime ?? 0) : undefined
    const typeOnly = kernel ? (item?.typeOnly ?? 0) : undefined
    return [index < 20 ? String(index + 1) : '—', part, module, format(runtime), delta(runtime, old?.runtime), format(typeOnly), delta(typeOnly, old?.typeOnly)]
  })
  table('内核到功能模块的引用 / Kernel to feature-module references',
    ['前 20 排名 / Top 20 rank', '内核部分 / Kernel section', '功能模块 / Feature module', '运行时 / Runtime', '较基线 / Δ', '纯类型 / Type only', '较基线 / Δ'],
    referenceRows.length ? referenceRows : [[unknown, unknown, unknown, unknown, unknown, unknown, unknown]])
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
  const now = metrics.measure(files)
  now.kernel = measureKernel(files, metrics)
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
