import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { translate } from './i18n'

// Test the real host gate without mounting the workspace/editor dependency graph.
const source = ts.createSourceFile('amadeusViews.tsx', readFileSync(new URL('./amadeusViews.tsx', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
let gate: ts.Expression | undefined
let subtitle: ts.Expression | undefined
let onlineName: ts.Expression | undefined
function visit(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'onlineCollab') gate = node.initializer
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'onlineVaultName') onlineName = node.initializer
  if (ts.isCallExpression(node) && node.expression.getText(source) === 'useNativeChromeExtras') {
    function findSubtitle(child: ts.Node): void {
      if (ts.isPropertyAssignment(child) && child.name.getText(source) === 'sub') subtitle = child.initializer
      ts.forEachChild(child, findSubtitle)
    }
    findSubtitle(node)
  }
  ts.forEachChild(node, visit)
}
visit(source)
if (!gate || !subtitle) throw new Error('Online picker gate or phone title not found')
const onlineCollab = new Function('cloudBridge', 'vaultKind', 'window', `return ${gate.getText(source)}`)
const phoneSubtitle = new Function('cloudLib', 'onlineVaultName', 'vaultRoot', 'baseName', 't', `return ${subtitle.getText(source)}`)

it('offers the online picker on the web and the mobile cloud bridge', () => {
  const collab = {}
  expect(onlineCollab(true, 'online', { tangu: { cloudWeb: true }, amadeusCollab: collab })).toBe(collab)
  expect(onlineCollab(true, 'online', { tangu: { cloudWeb: true, mobile: true }, amadeusCollab: collab })).toBe(collab)
})

it('keeps the native local vault and desktop mirror out of the online picker even if collab is installed', () => {
  const collab = {}
  expect(onlineCollab(true, 'local', { tangu: { cloudWeb: true, mobile: true }, amadeusCollab: collab })).toBeUndefined()
  expect(onlineCollab(true, 'legacy-mirror', { amadeusCollab: collab })).toBeUndefined()
  expect(onlineCollab(false, 'online', { amadeusCollab: collab })).toBeUndefined()
})

it.each(['Work', '云端笔记', 'Cloud notes'])('shows %s from the current cloud library in the phone list title', (name) => {
  const readName = new Function('onlineVault', 'onlineLibraries', 't', `return ${onlineName?.getText(source)}`)
  expect(phoneSubtitle(true, readName(null, { currentName: name }, translate), 'cloud://fixture', () => 'fixture', translate)).toBe(name)
})
