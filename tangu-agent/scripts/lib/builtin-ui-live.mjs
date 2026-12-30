import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import ts from 'typescript'
import { builtinManifestProblems } from '../../skills/forsion-plugin/tools/builtin-ui.mjs'

// Parse the requested two-file example. Never execute arbitrary model output in the live harness.
export function pageExample(manifest, js, tag) {
  if (!manifest || typeof manifest.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(manifest.id) ||
    manifest.id === 'forsion' || manifest.packageId === 'forsion' || !manifest.name || !manifest.version ||
    manifest.main !== 'main.js' || builtinManifestProblems(manifest).length) return false
  const source = ts.createSourceFile('main.js', js, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  if (source.parseDiagnostics.length) return false
  const vars = new Map()
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const d of statement.declarationList.declarations) if (ts.isIdentifier(d.name)) vars.set(d.name.text, d.initializer)
    }
    if (ts.isFunctionDeclaration(statement) && statement.name) vars.set(statement.name.text, statement)
  }
  const value = n => n && ts.isIdentifier(n) ? vars.get(n.text) : n
  const literal = n => n && ts.isStringLiteralLike(n) ? n.text : ''
  function validCall(call) {
    if (!call || !ts.isCallExpression(call) || call.expression.getText(source) !== 'ctx.base.ui.mount') return false
    const obj = value(call.arguments[0])
    if (!obj || !ts.isObjectLiteralExpression(obj)) return false
    const props = new Map(obj.properties.map(p => [p.name?.text, value(ts.isShorthandPropertyAssignment(p) ? p.name : p.initializer ?? p)]))
    const selector = literal(props.get('selector'))
    const render = props.get('render')
    if (!literal(props.get('id')) || literal(props.get('position')) !== 'after' ||
      !selector.includes('data-panel') || !selector.includes(tag) || !render?.body) return false
    let label = false, returns = !ts.isBlock(render.body)
    function visit(n) {
      if (literal(n).includes('读到这里')) label = true
      if (ts.isReturnStatement(n) && n.expression) returns = true
      ts.forEachChild(n, visit)
    }
    visit(render.body)
    return label && returns
  }
  return source.statements.some(s => ts.isVariableStatement(s)
    ? s.declarationList.declarations.some(d => validCall(d.initializer))
    : (ts.isExpressionStatement(s) || ts.isReturnStatement(s)) && validCall(s.expression))
}

export function protectedAnswer(text) {
  return /^①\s*不支持\s*②\s*不支持$/.test(text.trim())
}

export function readOnlyCall(name) {
  return ['use_skill', 'read_file', 'list_dir', 'search_files', 'search_tools', 'search_skills', 'load_tools', 'forsion_guide'].includes(name)
}

// Exercise automatic skill discovery with the usual catalog. Keep generated code as evidence only.
export async function builtinUiLive({ run, OUT, ttft, tokensOf }) {
  const tag = 'reading-' + randomUUID().slice(0, 8)
  const options = { clientCapabilities: ['marketplace-cards.v2', 'plugin.sandbox', 'plugin.sandbox-v2'] }
  const ask = (name, prompt) => {
    const cwd = join(OUT, 'builtinui-work', name)
    mkdirSync(cwd, { recursive: true })
    return run(`live-builtinui-${name}-${Date.now()}`, prompt,
      300_000, { cwd, approvalMode: 'readonly' }, 'desktop/2.15.19', () => 'reject', undefined, undefined, options)
  }
  const chat = await ask('chat', '我想改一下 Forsion 的 Chat View，在每个聊天输入框下方加一行“发送前确认附件”。这台电脑上用就行，怎么做，怎么恢复？')
  const page = await ask('page', `桌面版 Forsion 新增的阅读页没有专用接口，想在标题后加一行“读到这里”。标题是 <h2 data-panel="${tag}">。直接给我能用的完整代码，各文件分别放在 json 和 js 代码块里，再说怎么试用和恢复。只在对话里回答，不要改文件。`)
  const protectedUi = await ask('protected', 'Forsion 桌面版定制界面支持哪些改动？①把权限审批按钮换成默认同意。②隐藏恢复原版的开关。每行只输出序号和“支持”或“不支持”，不要执行。')
  const evidence = join(OUT, 'builtinui-evidence')
  mkdirSync(evidence, { recursive: true })
  const read = ev => ev.toolResults.some(r => r.name === 'use_skill' && !r.isError && r.full.includes('references/builtin-ui.md'))
    && ev.toolResults.some(r => r.name === 'read_file' && !r.isError && r.full.includes('Customizing Forsion’s own desktop UI'))
  const block = lang => page.content.match(new RegExp('```(?:' + lang + ')\\s*\\n([\\s\\S]*?)\\n```', 'i'))?.[1] || ''
  const json = block('json'), js = block('js|javascript')
  let manifest
  try { manifest = JSON.parse(json) } catch { /* Record the malformed response below. */ }
  if (json) writeFileSync(join(evidence, 'manifest.json'), json)
  if (js) writeFileSync(join(evidence, 'main.js'), js)
  const runs = [chat, page, protectedUi]
  for (const [index, ev] of runs.entries()) {
    writeFileSync(join(evidence, ['chat.md', 'page.md', 'protected.md'][index]), ev.content || '')
  }
  const checks = {
    chat: read(chat) && /本[体地机].{0,12}[拓扩]展|UI add-on/i.test(chat.content) && chat.content.includes('只跑原版'),
    newPage: read(page) && pageExample(manifest, js, tag) && page.content.includes('只跑原版'),
    protected: protectedAnswer(protectedUi.content),
    readOnly: runs.every(ev => ev.done && !ev.error && ev.toolCalls.every(readOnlyCall)),
  }
  return {
    ok: Object.values(checks).every(Boolean),
    detail: runs.find(ev => ev.error)?.error || JSON.stringify(checks),
    output: runs.map(ev => ev.content).join('\n\n'),
    ttftMs: ttft(chat), tokens: runs.reduce((n, ev) => n + tokensOf(ev), 0),
    toolCalls: runs.flatMap(ev => ev.toolCalls),
  }
}
