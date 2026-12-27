import { posix as path } from 'node:path'
import ts from 'typescript'

const script = /\.(?:[jt]sx?|[mc]js)$/i
const config = /^(desktop|mobile|web|tangu-agent)\/tsconfig\.json$/
const excluded = /(^|\/)(node_modules|dist|out|coverage|__snapshots__|vendor)\/|^archived\/|\.min\.(js|css)$/
const declaration = /\.d\.[mc]?ts$/
const extra = /\.(html|[mc]ts)$/
const frontend = 'desktop/frontend/src/'
const amadeus = frontend + 'amadeus/'

export function isInput(file) {
  if (excluded.test(file)) return false
  return config.test(file) || script.test(file) || /\.(css|java|kt|swift)$/i.test(file)
    || (extra.test(file) && !/(^|\/)fixtures\//.test(file))
}

export function kindOf(file, text) {
  if (!isInput(file) || config.test(file) || extra.test(file) || declaration.test(file)) return null
  if (/\.generated\.|(^|\/)generated\//.test(file) || text.split('\n').some(line => line.length > 5000)) return 'generated'
  if (/(^|\/)scripts\//.test(file)) return 'scripts'
  if (/\.(test|spec|check|probe|bench|e2e)\.|(^|\/)(__tests__|tests?|e2e|testing)\//.test(file)) return 'test'
  return 'src'
}

const K = ts.SyntaxKind
const expressionEnds = new Set([
  K.Identifier, K.PrivateIdentifier, K.NumericLiteral, K.BigIntLiteral, K.StringLiteral,
  K.NoSubstitutionTemplateLiteral, K.TemplateTail, K.RegularExpressionLiteral,
  K.CloseParenToken, K.CloseBracketToken, K.CloseBraceToken, K.PlusPlusToken, K.MinusMinusToken,
  K.ThisKeyword, K.SuperKeyword, K.TrueKeyword, K.FalseKeyword, K.NullKeyword,
])

function scriptLines(file, text) {
  const variant = /\.[jt]sx$/i.test(file) ? ts.LanguageVariant.JSX : ts.LanguageVariant.Standard
  const scan = ts.createScanner(ts.ScriptTarget.Latest, true, variant, text)
  const braces = []
  let previous, nextLine = 0, count = 0
  for (let k = scan.scan(); k !== K.EndOfFileToken; k = scan.scan()) {
    // 分词器需要表达式上下文，才能区分正则与注释、模板插值与普通花括号。
    if (k === K.OpenBraceToken && braces.length) braces[braces.length - 1]++
    if (k === K.CloseBraceToken && braces.length) {
      if (braces.at(-1)) braces[braces.length - 1]--
      else {
        k = scan.reScanTemplateToken(false)
        if (k === K.TemplateTail) braces.pop()
      }
    }
    if ((k === K.SlashToken || k === K.SlashEqualsToken) && !expressionEnds.has(previous)) k = scan.reScanSlashToken()
    if (k === K.TemplateHead) braces.push(0)
    previous = k
    while (nextLine < scan.getTokenEnd() && nextLine < text.length) {
      const end = text.indexOf('\n', Math.max(nextLine, scan.getTokenStart()))
      nextLine = end < 0 ? text.length : end + 1
      count++
    }
  }
  return count
}

export function linesOf(file, text) {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  const nonblank = lines.filter(line => line.trim()).length
  let code
  if (script.test(file)) {
    code = scriptLines(file, text)
  } else {
    let body = text.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ''))
    if (!/\.css$/i.test(file)) body = body.replace(/(^|[^:"'])\/\/[^\n]*/g, '$1')
    code = body.split('\n').filter(line => line.trim()).length
  }
  return { lines: lines.length, code: Math.min(code, nonblank) }
}

export function netLines(before, after) {
  const totals = { src: { lines: 0, code: 0 }, test: { lines: 0, code: 0 }, scripts: { lines: 0, code: 0 } }
  for (const [files, sign] of [[before, -1], [after, 1]]) {
    for (const [file, text] of files) {
      const row = totals[kindOf(file, text)]
      if (!row) continue
      const { lines, code } = linesOf(file, text)
      row.lines += sign * lines
      row.code += sign * code
    }
  }
  return totals
}

function isName(node) {
  const p = node.parent
  return (ts.isBindingElement(p) && p.propertyName === node) || (p.name === node && (
    ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p) || ts.isJsxAttribute(p)
    || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p)
    || ts.isMethodSignature(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p) || ts.isEnumMember(p)))
}

function imports(file, text, product) {
  const edges = []
  const add = (spec, kind = 'static', locals = []) => {
    if (spec) edges.push({ spec, kind, locals })
  }
  if (file.endsWith('.css')) {
    const clean = text.replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, spec] of clean.matchAll(/@import\s+(?:url\(\s*)?['"]?([^'")\s;]+)/g)) {
      if (/^(?:\w+:|\/\/)/.test(spec)) continue
      add(/^[./@~]/.test(spec) ? spec : './' + spec)
    }
    return edges
  }
  if (file.endsWith('.html')) {
    const clean = text.replace(/<!--[\s\S]*?-->/g, '')
    for (const [, spec] of clean.matchAll(/<(?:script\b[^>]*\bsrc|link\b[^>]*\bhref)\s*=\s*["']([^"'?#]+)/gi)) {
      if (/\.(m?[jt]sx?|cjs|css)$/.test(spec) && !/^(?:\w+:|\/\/)/.test(spec)) add(/^[./]/.test(spec) ? spec : './' + spec)
    }
    for (const [, body] of clean.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
      if (body.trim()) edges.push(...imports(file + '.js', body, false))
    }
    return edges
  }

  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  if (product && source.parseDiagnostics.length) throw new Error('Invalid source syntax')
  const values = new Set()
  const literal = n => n && ts.isStringLiteralLike(n) ? n.text : null
  function visit(n, inType) {
    if (ts.isIdentifier(n)) {
      if (!inType && !isName(n)) values.add(n.text)
      return
    }
    if (ts.isImportDeclaration(n)) {
      const clause = n.importClause
      const bindings = clause?.namedBindings
      const locals = clause?.name ? [clause.name.text] : []
      if (bindings && ts.isNamespaceImport(bindings)) locals.push(bindings.name.text)
      else for (const item of bindings?.elements ?? []) if (!item.isTypeOnly) locals.push(item.name.text)
      const type = clause?.isTypeOnly || (bindings?.elements?.length && !locals.length)
      add(literal(n.moduleSpecifier), type ? 'type' : 'static', locals)
      return
    }
    if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) {
      add(literal(n.moduleReference.expression), n.isTypeOnly ? 'type' : 'static')
      return
    }
    if (ts.isExportDeclaration(n)) {
      const items = n.exportClause?.elements
      if (n.moduleSpecifier) {
        add(literal(n.moduleSpecifier), n.isTypeOnly || (items?.length && items.every(e => e.isTypeOnly)) ? 'type' : 'static')
      } else if (!n.isTypeOnly) {
        for (const e of items ?? []) if (!e.isTypeOnly) values.add((e.propertyName ?? e.name).text)
      }
      return
    }
    if (ts.isImportTypeNode(n)) add(literal(n.argument.literal), 'type')
    if (ts.isCallExpression(n)) {
      const call = n.expression.getText(source)
      const arg = n.arguments[0]
      if (call === 'require') add(literal(arg))
      if (call === 'import' || call === 'require.resolve') add(literal(arg), 'lazy')
      if (call === 'import.meta.glob' || call === 'import.meta.globEager') {
        const options = n.arguments[1]?.getText(source) ?? ''
        const eager = !/raw|url/.test(options) && (/eager\s*:\s*true/.test(options) || call.endsWith('Eager'))
        const patterns = arg && ts.isArrayLiteralExpression(arg) ? arg.elements : [arg]
        edges.push({ glob: patterns.map(literal).filter(Boolean), kind: eager ? 'static' : 'lazy' })
      }
    }
    if (ts.isNewExpression(n) && n.expression.getText(source) === 'URL' && n.arguments?.[1]?.getText(source) === 'import.meta.url') {
      const spec = literal(n.arguments[0])
      if (spec) add(/^[./]|^\w+:/.test(spec) ? spec : './' + spec, 'url')
    }
    if (ts.isHeritageClause(n)) {
      for (const base of n.types) {
        visit(base.expression, inType || n.token === K.ImplementsKeyword || ts.isInterfaceDeclaration(n.parent))
        base.typeArguments?.forEach(arg => visit(arg, true))
      }
      return
    }
    const type = inType || ts.isTypeNode(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)
      || ts.isTypeParameterDeclaration(n) || n.modifiers?.some(m => m.kind === K.DeclareKeyword)
    ts.forEachChild(n, child => visit(child, type))
  }
  visit(source, false)
  // TS 里只用在类型位置的绑定会被擦掉。副作用导入没有绑定，仍是运行时依赖。
  if (/\.[mc]?tsx?$/.test(file)) {
    for (const edge of edges) {
      if (edge.locals?.length && edge.locals.every(name => !values.has(name))) edge.kind = 'type'
    }
  }
  return edges
}

const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.css', '.d.ts', '.d.mts', '.d.cts']
const substitutions = { '.js': ['.ts', '.tsx', '.jsx', '.d.ts'], '.jsx': ['.tsx'], '.mjs': ['.mts', '.ts', '.d.mts'], '.cjs': ['.cts', '.ts', '.d.cts'] }

// 只读取路径表达式，不执行 PR 中的配置代码。
function viteAliases(file, text, pkg) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
  if (source.parseDiagnostics.length) throw new Error('Invalid Vite config')
  const constants = new Map(), aliases = new Map()
  const dir = '/' + path.dirname(file)
  const root = '/' + pkg
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const item of statement.declarationList.declarations) {
      if (ts.isIdentifier(item.name)) constants.set(item.name.text, item.initializer)
    }
  }
  function value(expr, depth = 0) {
    if (!expr || depth > 8) return null
    const read = arg => value(arg, depth + 1)
    if (ts.isStringLiteralLike(expr)) return expr.text
    if (ts.isIdentifier(expr)) return expr.text === '__dirname' ? dir : read(constants.get(expr.text))
    if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr)) return read(expr.expression)
    if (ts.isBinaryExpression(expr) && [K.BarBarToken, K.QuestionQuestionToken].includes(expr.operatorToken.kind)) return read(expr.right)
    if (ts.isNewExpression(expr) && expr.expression.getText(source) === 'URL') {
      const part = read(expr.arguments?.[0])
      return part === null ? null : path.resolve(dir, part)
    }
    if (ts.isCallExpression(expr)) {
      const name = expr.expression.getText(source).split('.').at(-1)
      if (name === 'fileURLToPath') return read(expr.arguments[0])
      if (name === 'resolve' || name === 'join') {
        const parts = expr.arguments.map(read)
        if (!parts.includes(null)) return name === 'resolve' ? path.resolve(root, ...parts) : path.join(...parts)
      }
    }
    return null
  }
  function add(key, expr) {
    const target = value(expr)
    if (key) aliases.set(key, target ? path.resolve(root, target).slice(1) : null)
  }
  function visit(node) {
    if (ts.isPropertyAssignment(node) && node.name.text === 'alias') {
      const init = node.initializer
      if (ts.isObjectLiteralExpression(init)) {
        for (const prop of init.properties) if (ts.isPropertyAssignment(prop)) add(prop.name.text, prop.initializer)
      } else if (ts.isArrayLiteralExpression(init)) {
        for (const item of init.elements) {
          if (!ts.isObjectLiteralExpression(item)) continue
          const field = key => item.properties.find(prop => prop.name?.text === key)?.initializer
          add(value(field('find')), field('replacement'))
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return aliases
}

function resolver(files, graph) {
  const aliases = new Map()
  for (const pkg of ['desktop', 'mobile', 'web', 'tangu-agent']) {
    const entries = new Map()
    let file = pkg + '/tsconfig.json'
    try {
      if (files.has(file)) {
        const { config: parsed, error } = ts.parseConfigFileTextToJson(file, files.get(file))
        if (error) throw new Error('Invalid import paths')
        const { paths = {}, baseUrl = '.' } = parsed.compilerOptions ?? {}
        for (const [key, [target]] of Object.entries(paths)) {
          entries.set(key.replace(/\/\*$/, ''), path.join(pkg, baseUrl, target.replace(/\/?\*$/, '')))
        }
      }
      const configs = pkg === 'desktop' ? ['frontend/vite.config.ts', 'electron.vite.config.ts'] : ['vite.config.ts']
      for (const name of configs) {
        file = pkg + '/' + name
        if (!files.has(file)) continue
        for (const [key, target] of viteAliases(file, files.get(file), pkg)) entries.set(key, target)
      }
    } catch {
      throw new Error('Invalid import paths', { cause: file })
    }
    aliases.set(pkg, [...entries].sort(([a], [b]) => b.length - a.length))
  }
  function probe(name) {
    if (graph.has(name)) return name
    const ext = path.extname(name)
    for (const sub of substitutions[ext] ?? []) {
      const file = name.slice(0, -ext.length) + sub
      if (graph.has(file)) return file
    }
    for (const ext of extensions) if (graph.has(name + ext)) return name + ext
    for (const ext of extensions) if (graph.has(name + '/index' + ext)) return name + '/index' + ext
  }
  function localPath(from, spec) {
    const pkg = from.split('/')[0]
    if (spec.startsWith('/')) {
      const root = from.endsWith('.html') ? path.dirname(from) : pkg === 'desktop' ? 'desktop/frontend' : pkg
      return path.join(root, spec)
    }
    if (spec.startsWith('.')) return path.join(path.dirname(from), spec)
    const paths = aliases.get(pkg) ?? aliases.get('desktop')
    const match = paths.find(([key]) => spec === key || spec.startsWith(key + '/'))
    if (!match) return
    return match[1] === null ? null : path.normalize(match[1] + spec.slice(match[0].length))
  }
  return (from, edge) => {
    if (edge.glob) {
      const include = [], exclude = []
      for (const pattern of edge.glob) {
        const name = localPath(from, pattern.replace(/^!/, ''))
        if (name === null) return [null]
        if (name) (pattern.startsWith('!') ? exclude : include).push(name)
      }
      return [...graph.keys()].filter(file => include.some(p => path.matchesGlob(file, p))
        && !exclude.some(p => path.matchesGlob(file, p)))
    }
    const name = localPath(from, edge.spec.replace(/[?#].*$/, ''))
    if (name === undefined) return []
    if (name === null) return [null]
    const target = probe(name) || (name.includes('/dist/') ? probe(name.replace('/dist/', '/src/')) : undefined)
    if (target) return [target]
    // 绝对路径也可指向公开资源。外部依赖和非源码资源不进图。
    if (edge.spec.startsWith('/') || excluded.test(name) || (path.extname(name) && !isInput(name))) return []
    return [null]
  }
}

function indexFiles(files) {
  const graph = new Map()
  const largeFiles = {}
  for (const [file, text] of files) {
    if (!isInput(file) || config.test(file)) continue
    const kind = kindOf(file, text)
    const product = kind === 'src' || kind === 'generated'
    const { lines, code } = !declaration.test(file) && (kind === 'src' || script.test(file) || file.endsWith('.css'))
      ? linesOf(file, text) : { lines: 0, code: 0 }
    if (kind === 'src' && lines >= 3000) largeFiles[file] = lines
    if (script.test(file) || file.endsWith('.css') || extra.test(file)) {
      graph.set(file, { product, code, deps: new Set() })
    }
  }
  return { graph, largeFiles }
}

function buildGraph(files, graph, issue, importPairs) {
  const resolve = resolver(files, graph)
  const upward = { runtime: 0, typeOnly: 0 }
  for (const [file, node] of graph) {
    if (declaration.test(file)) continue
    const parents = new Map()
    const inAmadeus = node.product && file.startsWith(amadeus)
    const requested = importPairs?.has(file)
    let complete = true
    try {
      for (const edge of imports(file, files.get(file), node.product)) {
        const eager = edge.kind === 'static' && !/\?.*\b(raw|url|worker|sharedworker)\b/.test(edge.spec)
        for (const to of resolve(file, edge)) {
          if (!to) {
            // new URL('../..', import.meta.url) 取目录，本身不引用源码文件。
            if (edge.kind !== 'url' || !/^(?:\.{1,2}\/)*\.{1,2}\/?$/.test(edge.spec)) complete = false
            if (eager) node.incomplete = true
            if (inAmadeus) issue(file, 'amadeus')
            continue
          }
          if (to === file) continue
          if (eager && !declaration.test(to)) node.deps.add(to)
          if (requested || inAmadeus) {
            parents.set(to, parents.get(to) || (edge.kind !== 'type' && !declaration.test(to)))
          }
        }
      }
    } catch {
      node.incomplete = true
      if (inAmadeus) issue(file, 'amadeus')
    }
    if (node.incomplete && node.product) issue(file, 'cycles')
    if (requested && complete && !node.incomplete) importPairs.set(file, parents)
    if (inAmadeus) {
      for (const [to, runtime] of parents) {
        if (to.startsWith(frontend) && !to.startsWith(amadeus)) upward[runtime ? 'runtime' : 'typeOnly']++
      }
    }
  }
  return upward
}

function mobileTarget(file) {
  if (file.endsWith('/engine/workspaceStore.ts')) return 'lcl/engine/singleColumnStore.ts'
  if (/\/engine\/(Shell|WorkspaceHost)\.tsx$/.test(file)) return 'mobile/src/engine/emptyHost.tsx'
  return file
}

function startup(graph, roots, key, issue) {
  const seen = new Set(roots)
  let files = 0, code = 0, incomplete = false
  for (const file of seen) {
    const node = graph.get(file)
    if (!node) return null
    if (node.incomplete) {
      issue(file, key)
      incomplete = true
    }
    if (!extra.test(file)) {
      files++
      code += node.code
    }
    for (const target of node.deps) seen.add(key === 'mobile' ? mobileTarget(target) : target)
  }
  return files && !incomplete ? { files, code } : null
}

// 用显式栈遍历，依赖链增长不会耗尽 JS 调用栈。单文件不计作环。
function largestCycles(graph) {
  const index = new Map(), low = new Map(), active = new Set(), stack = []
  const included = file => graph.get(file).product
  const largest = { renderer: 0, engine: 0 }
  function enter(file) {
    low.set(file, index.size)
    index.set(file, index.size)
    active.add(file)
    stack.push(file)
    return { file, deps: graph.get(file).deps.values() }
  }
  for (const root of graph.keys()) {
    if (!included(root) || index.has(root)) continue
    const work = [enter(root)]
    while (work.length) {
      const { file, deps } = work.at(-1)
      const { done, value: to } = deps.next()
      if (!done) {
        if (!included(to)) continue
        if (!index.has(to)) work.push(enter(to))
        else if (active.has(to)) low.set(file, Math.min(low.get(file), index.get(to)))
        continue
      }
      work.pop()
      const parent = work.at(-1)?.file
      if (parent) low.set(parent, Math.min(low.get(parent), low.get(file)))
      if (low.get(file) !== index.get(file)) continue
      const packages = new Map()
      let size = 0, member, renderer = false, engine = false
      do {
        member = stack.pop()
        active.delete(member)
        renderer ||= member.startsWith(frontend)
        engine ||= member.startsWith('tangu-agent/src/')
        const pkg = member.split('/')[0]
        packages.set(pkg, (packages.get(pkg) ?? 0) + 1)
        size++
      } while (member !== file)
      if (size < 2) continue
      const [owner] = [...packages].sort((a, b) => b[1] - a[1])[0]
      if (renderer && owner === 'desktop') largest.renderer = Math.max(largest.renderer, size)
      if (engine && owner === 'tangu-agent') largest.engine = Math.max(largest.engine, size)
    }
  }
  return largest
}

// 请求统计的源文件以 null 占位。只有全部引用可解析时才填入文件对，空 Map 表示确实没有引用。
export function measure(files, importPairs) {
  const { graph, largeFiles } = indexFiles(files)
  const now = { startup: {}, cycles: {}, largeFiles, amadeus: null }
  const issues = new Map(), affected = new Set()
  function issue(file, key) {
    if (!issues.has(file)) issues.set(file, new Set())
    issues.get(file).add(key)
    affected.add(key)
  }
  try {
    const upward = buildGraph(files, graph, issue, importPairs)
    const mobileEntry = name => graph.has(name + '.tsx') ? name + '.tsx' : name + '.ts'
    const roots = {
      renderer: ['desktop/frontend/index.html'],
      main: ['desktop/electron/main.ts'],
      engine: ['tangu-agent/src/standalone/main.ts'],
      capsule: ['desktop/frontend/dictation.html'],
      // 登录后的界面要跨过两次动态加载，三个起点的静态依赖只计一次。
      mobile: ['mobile/index.html', mobileEntry('mobile/src/main'), mobileEntry('mobile/src/mobileEntry')],
    }
    for (const [key, paths] of Object.entries(roots)) now.startup[key] = startup(graph, paths, key, issue)
    if (!affected.has('cycles')) now.cycles = largestCycles(graph)
    if (!affected.has('amadeus')) now.amadeus = upward
  } catch (error) {
    if (typeof error.cause !== 'string') throw error
    issue(error.cause, 'graph')
  }
  if (issues.size) now.issues = [...issues].map(([file, keys]) => ({ file, keys: [...keys] }))
  return now
}
