// Run on the author's build output. Parse source without loading the plugin or any of its dependencies.
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { Script } from 'node:vm'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { extensionCheck } from '../samples/forsion-sample-bundle/extension-check.mjs'

function scan(ts, src) {
  // The TypeScript parser also accepts syntax the host cannot execute.
  new Script('(function(ctx){\n' + src + '\n})', { filename: 'main.js' })
  const file = ts.createSourceFile('main.js', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const issues = [], found = new Map()
  const report = (node, reason) => issues.push(`main.js:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${reason}`)
  if (file.parseDiagnostics.length) throw Error('Cannot parse main.js / 无法解析入口文件')
  const literal = n => n && ts.isStringLiteralLike(n) ? n.text : undefined
  const pathOf = n => {
    if (ts.isIdentifier(n)) return n.text
    if (ts.isParenthesizedExpression(n)) return pathOf(n.expression)
    if (ts.isPropertyAccessExpression(n)) return pathOf(n.expression) + '.' + n.name.text
    if (ts.isElementAccessExpression(n)) return pathOf(n.expression) + '.' + (literal(n.argumentExpression) ?? '?')
    return ''
  }
  const add = (node, kind, name) => {
    if (name === undefined) return report(node, `Dynamic ${kind} name / 请手动补全动态位置名`)
    if (found.has(name) && found.get(name).kind !== kind) return report(node, `Conflicting kinds / 同名位置类型冲突 (${name})`)
    found.set(name, { name, kind })
  }
  const visit = node => {
    if ((ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node) ||
         ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name?.text === 'ctx') {
      report(node, 'Shadowed ctx / 无法确认 ctx 是否来自宿主')
    }
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectBindingPattern(node.name) &&
        pathOf(node.initializer) === 'ctx' && node.name.elements.some(e => ['ext', 'ui'].includes((e.propertyName ?? e.name).text))) {
      report(node, 'Check indirect registration / 请手动核对间接登记')
    }
    if (ts.isCallExpression(node)) {
      const path = pathOf(node.expression)
      const kind = /^ctx\.ext\.(mount|collection|data)$/.exec(path)?.[1]
      const args = node.arguments
      if (kind) {
        if (args.length < (kind === 'collection' ? 1 : 2)) report(node, 'Incomplete registration / 登记参数不完整')
        else add(node, kind, literal(args[0]))
      } else if (['ctx.ui.contextMenu', 'ctx.host.ui.surface.contextMenu'].includes(path) && args.length >= 3) {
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
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const path = pathOf(node)
      const parent = node.parent
      if ((['ctx.ext', 'ctx.ui', 'ctx.host.ui.surface'].includes(path) && ts.isVariableDeclaration(parent)) ||
          (/^ctx\.(ext\.(mount|collection|data|\?)|ui\.contextMenu)$/.test(path) &&
           (path.endsWith('?') || !ts.isCallExpression(parent) || parent.expression !== node))) {
        report(node, 'Check indirect registration / 请手动核对间接登记')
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
  let ts
  try { ts = createRequire(import.meta.url)('typescript') }
  catch { throw Error('Provide TypeScript in the build tools or declare positions manually / 构建工具缺少 TypeScript，请手动声明位置') }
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
    try {
      if (read(file) !== text || read(entry) !== source) throw Error('Build changed / 构建产物已变化，请重试')
      renameSync(temp, file)
    } catch (e) { unlinkSync(temp); throw e }
  }
  console.log(JSON.stringify({ extensionPoints: merged }, null, 2))
}

try { main() } catch (error) { console.error(error.message); process.exitCode = 1 }
