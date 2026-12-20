// Run on the author's build output. Parse source without running main.js. Only use a trusted build project and its TypeScript compiler.
import { linkSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { Script } from 'node:vm'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { extensionCheck } from '../samples/forsion-sample-bundle/extension-check.mjs'

function scan(ts, src) {
  // The TypeScript parser also accepts syntax the host cannot execute.
  new Script('(function(ctx){\n' + src + '\n})', { filename: 'main.js' })
  const file = ts.createSourceFile('main.js', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const issues = [], found = new Map()
  const report = (node, reason) => issues.push(`main.js:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${reason}`)
  if (file.parseDiagnostics.length) throw Error('Cannot parse main.js / 无法解析入口文件')
  const literal = n => n && ts.isStringLiteralLike(n) ? n.text : undefined
  // Bind this one file only. Use lexical symbols so a nested parameter cannot inherit an outer alias.
  const opts = { allowJs: true, noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.Latest }
  const host = ts.createCompilerHost(opts)
  host.getSourceFile = name => name === file.fileName ? file : undefined
  const checker = ts.createProgram([file.fileName], opts, host).getTypeChecker()
  const indirect = node => report(node, 'Check indirect registration / 请手动核对间接登记')
  const immutable = d => ts.isVariableDeclaration(d) && ts.isIdentifier(d.name) && (d.parent.flags & ts.NodeFlags.Const)
  const pathOf = (n, seen = new Set()) => {
    if (ts.isIdentifier(n)) {
      const symbol = checker.getSymbolAtLocation(n)
      const decl = symbol?.valueDeclaration
      if (!decl) return n.text === 'ctx' ? 'ctx' : ''
      if (immutable(decl) && decl.initializer && !seen.has(decl)) {
        seen.add(decl)
        return pathOf(decl.initializer, seen)
      }
      return n.text === 'ctx' ? 'shadow' : ''
    }
    if (ts.isParenthesizedExpression(n)) return pathOf(n.expression, seen)
    if (ts.isPropertyAccessExpression(n)) return pathOf(n.expression, seen) + '.' + n.name.text
    if (ts.isElementAccessExpression(n)) return pathOf(n.expression, seen) + '.' + (literal(n.argumentExpression) ?? '?')
    return ''
  }
  const add = (node, kind, name) => {
    if (name === undefined) return report(node, `Dynamic ${kind} name / 请手动补全动态位置名`)
    if (found.has(name) && found.get(name).kind !== kind) return report(node, `Conflicting kinds / 同名位置类型冲突 (${name})`)
    found.set(name, { name, kind })
  }
  const method = /^(?:ctx|shadow)\.(?:ext\.(?:mount|collection|data)|(?:ui|host\.ui\.surface)\.contextMenu)$/
  function checkReference(node) {
    const parent = node.parent
    if (parent.name === node || ts.isParenthesizedExpression(parent)) return
    const path = pathOf(node)
    if (/^(?:ctx|shadow)(?:\.ext|\.ui|\.host\.ui\.surface)?\.\?$/.test(path)) return indirect(node)
    if (method.test(path) && path.startsWith('shadow.')) return indirect(node)
    if (!method.test(path) && !['ctx', 'ctx.ext', 'ctx.ui', 'ctx.host.ui.surface'].includes(path)) return
    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node) {
      if (method.test(path)) indirect(node) // e.g. .bind() or .call()
      return
    }
    if (ts.isCallExpression(parent) && parent.expression === node) return
    if (immutable(parent) && parent.initializer === node) return
    if (path === 'ctx' && ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name) &&
        parent.name.elements.every(e => !e.dotDotDotToken && !['host', 'ext', 'ui'].includes((e.propertyName ?? e.name).text))) return
    // Mere presence checks do not register a position. An escaped or mutable reference needs human review.
    if (ts.isVariableDeclaration(parent) || ts.isCallExpression(parent) || ts.isPropertyAssignment(parent) ||
        ts.isArrayLiteralExpression(parent) || ts.isReturnStatement(parent) || ts.isSpreadAssignment(parent) ||
        (ts.isConditionalExpression(parent) && parent.condition !== node) ||
        (ts.isBinaryExpression(parent) && [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(parent.operatorToken.kind))) indirect(node)
  }
  const visit = node => {
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node) || ts.isParenthesizedExpression(node)) checkReference(node)
    if (ts.isCallExpression(node)) {
      const path = pathOf(node.expression)
      const kind = /^ctx\.ext\.(mount|collection|data)$/.exec(path)?.[1]
      const args = node.arguments
      if (kind) {
        if (args.length < (kind === 'collection' ? 1 : 2)) report(node, 'Incomplete registration / 登记参数不完整')
        else add(node, kind, literal(args[0]))
      } else if (['ctx.ui.contextMenu', 'ctx.host.ui.surface.contextMenu'].includes(path)) {
        if (args.some(ts.isSpreadElement)) return indirect(node)
        if (args.length < 3) return ts.forEachChild(node, visit)
        // Both (at, items, options) and (x, y, items, options) are public.
        const opts = args.at(-1)
        if (ts.isObjectLiteralExpression(opts) && opts.properties.every(p => p.name && !ts.isComputedPropertyName(p.name))) {
          const entries = opts.properties.filter(p => p.name.text === 'point')
          if (entries.length) add(node, 'menu', entries.length === 1 && ts.isPropertyAssignment(entries[0]) ? literal(entries[0].initializer) : undefined)
        } else if (args.length !== 3 || !ts.isArrayLiteralExpression(opts)) {
          report(node, 'Check menu options / 请手动核对菜单 point')
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return { points: [...found.values()], issues }
}

function main() {
  const args = process.argv.slice(2)
  const write = args.includes('--write')
  const dirs = args.filter(a => a !== '--write' && a !== '--check')
  if (dirs.length !== 1 || !dirs[0] || dirs[0].startsWith('-') || args.length > 2) {
    throw Error('Usage / 用法: node extension-points.mjs <plugin> [--check|--write]')
  }
  const file = join(dirs[0], 'manifest.json')
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1) throw Error('Expected a regular manifest.json / 清单须为普通文件')
  const read = path => new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path))
  const text = read(file)
  let manifest
  try { manifest = JSON.parse(text) }
  catch { throw Error('Cannot parse manifest.json / 无法解析清单') }
  if (!manifest || Array.isArray(manifest) || typeof manifest !== 'object' || (manifest.main !== undefined && manifest.main !== 'main.js')) {
    throw Error('Expected a manifest for main.js / 仅支持入口为 main.js 的插件清单')
  }
  const entry = join(dirs[0], 'main.js')
  if (!lstatSync(entry).isFile()) throw Error('Expected a regular main.js / 入口须为普通文件')
  const source = read(entry)
  let ts
  for (const base of [import.meta.url, resolve(file)]) {
    const require = createRequire(base)
    let compiler
    try { compiler = require.resolve('typescript') } catch { continue }
    ts = require(compiler)
    break
  }
  if (!ts) {
    // Line hints only. With no parser they may include comments or miss aliases. Never certify or edit the build.
    const lines = source.split(/\r?\n/).flatMap((line, i) => {
      const hints = [...new Set(line.match(/\b(?:ctx|ext|mount|collection|data|contextMenu|point)\b/g))]
      return hints.length ? [`main.js:${i + 1}  ${hints.join(', ')}`] : []
    })
    throw Error(['TypeScript unavailable. Check these possible registrations and any aliases manually. No changes made.',
      '缺少 TypeScript，请手动核对以下调用及别名，清单未改动。', ...lines].join('\n'))
  }
  const { points, issues } = scan(ts, source)
  const jsonFile = ts.parseJsonText('manifest.json', text)
  const object = jsonFile.statements[0].expression
  const fields = object.properties.filter(p => p.name.text === 'extensionPoints')
  if (fields.length > 1) throw Error('Duplicate extensionPoints / 清单字段重复')
  const declared = manifest.extensionPoints ?? []
  const errors = extensionCheck(manifest).errors
  if (errors.length) throw Error(errors.join('\n'))
  const additions = []
  for (const point of points) {
    const old = declared.find(p => p.name === point.name)
    if (!old) additions.push(point)
    else if (old.kind !== point.kind) issues.push(`Kind mismatch / 类型不符 (${point.name}, ${old.kind} → ${point.kind})`)
  }
  for (const p of declared) if (!points.some(q => q.name === p.name)) {
    console.warn(`Verify manually / 未找到直接调用，请手动核对 ${p.name}`)
  }
  const merged = [...declared, ...additions]
  issues.push(...extensionCheck({ extensionPoints: merged }).errors)
  if (issues.length) throw Error(issues.join('\n'))
  if (!write && additions.length) throw Error(`Missing extensionPoints / 清单缺少位置\n${JSON.stringify(additions, null, 2)}`)
  if (write && additions.length) {
    // Insert only missing entries. Preserve manual versions, unrelated fields and their exact spelling.
    const target = fields[0]?.initializer ?? object
    const end = (fields.length ? target.elements : target.properties).at(-1)?.end
    const offset = end ?? target.getStart(jsonFile) + 1
    const json = additions.map(p => JSON.stringify(p)).join(', ')
    const next = text.slice(0, offset) + (end ? ',' : '') + (fields.length ? ' ' + json : '\n  "extensionPoints": [' + json + ']') + text.slice(offset)
    JSON.parse(next)
    const temp = file + '.' + randomUUID()
    writeFileSync(temp, next, { flag: 'wx', mode: stat.mode })
    // Move the actual current file aside before comparing. A concurrent save at the
    // manifest path wins: linkSync never replaces it. Preserve both versions on conflict.
    const backup = temp + '.original'
    try {
      // Check exclusive hard-link support before moving the author's manifest.
      linkSync(temp, backup)
      try { renameSync(file, backup) }
      catch (error) { unlinkSync(backup); throw error }
      try {
        const current = lstatSync(backup)
        if (!current.isFile() || current.nlink !== 1 || current.ino !== stat.ino ||
            read(backup) !== text || read(entry) !== source) throw Error('Build changed / 构建产物已变化，请重试')
        linkSync(temp, file)
      } catch (error) {
        try { linkSync(backup, file) }
        catch { throw Error(`Save conflict. Original retained at / 保存冲突，原件保留在 ${backup}`) }
        unlinkSync(backup)
        throw error
      }
      if (read(backup) !== text) throw Error(`Concurrent edit retained at / 并发修改已保留在 ${backup}`)
      unlinkSync(backup)
    } finally { unlinkSync(temp) }
  }
  console.log(JSON.stringify({ extensionPoints: merged }, null, 2))
}

try { main() } catch (error) { console.error(error.message); process.exitCode = 1 }
