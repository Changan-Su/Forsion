import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

// Existing custom panels and out-of-scope sync surfaces. Count each owner separately so moving
// one consumer cannot fund a new legacy overlay elsewhere in the same file.
const legacy: Record<string, string[]> = {
  'amadeus/unified/PageHistoryPanel.tsx': ['PageHistoryPanel'],
  'amadeusAutomation.tsx': ['AutomationBuilderHost'],
  'components/CloudSyncDialog.tsx': ['Dialog'],
  'components/GitAddRemoteDialog.tsx': ['GitAddRemoteDialog'],
  'components/GitCloneDialog.tsx': ['GitCloneDialog'],
  'components/LocalUnitDialogs.tsx': ['AddUnitDialog', 'EditUnitDialog'],
  'components/MarketAddons.tsx': ['AddonSubscribeDialog'],
  'components/MarketCollections.tsx': ['CollectionEditor', 'CollectionSubscribeDialog'],
  'components/PluginOnboardingModal.tsx': ['Card'],
  'components/SyncSetupCard.tsx': ['LegacySyncSetupHost', 'SyncSetupV2Card'],
  'components/SyncQuitCard.tsx': ['SyncQuitCard'],
  'components/VaultLandingDialog.tsx': ['VaultLandingDialog'],
  'views/chat2/QuoteTile.tsx': ['QuotePreview'],
}

function owners(path: string, source: string) {
  const names: string[] = []
  if (!/DialogOverlay|dialog-overlay|u-backdrop|cmd-overlay|mb-sheet-scrim|modal-overlay|<dialog\b/.test(source)) return names
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  function visit(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const raw = node.attributes.properties.some(p => ts.isJsxAttribute(p) && p.name.getText() === 'className'
        && p.initializer && /\bdialog-overlay\b/.test(p.initializer.getText()))
      const tag = node.tagName.getText()
      const classes = node.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText() === 'className')
      const layer = tag === 'div' && classes && /\b(u-backdrop|cmd-overlay|mb-sheet-scrim|modal-overlay)\b/.test(classes.getText())
      const managed = node.attributes.properties.some(p => ts.isJsxAttribute(p) && p.name.getText() === 'data-viewport-layer')
      let scope: ts.Node = node
      while (scope.parent && !ts.isFunctionDeclaration(scope) && !ts.isVariableDeclaration(scope)) scope = scope.parent
      const native = tag === 'dialog' && path !== 'sync/SyncRecordList.tsx' &&
        (!scope.getText().includes('observeViewport(') || (scope.getText().match(/<dialog\b/g)?.length ?? 0) > 1)
      if (raw || (layer && !managed) || native || tag === 'DialogOverlay') {
        const owner = scope
        names.push((ts.isFunctionDeclaration(owner) || ts.isVariableDeclaration(owner)) && owner.name ? owner.name.getText() : '<anonymous>')
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return names.sort()
}

it('detects a replacement even when the file total is unchanged', () => {
  const scan = (name: string) => owners('sample.tsx', 'function ' + name + '(){ return <DialogOverlay /> }')
  expect(owners('sample.tsx', 'function Managed(){ observeViewport(el); return <dialog/> } function Other(){ return <dialog/> }')).toEqual(['Other'])
  expect(owners('sample.tsx', 'function Mixed(){ observeViewport(el); return <><dialog/><dialog/></> }')).toHaveLength(2)
  expect(scan('NewDialog')).not.toEqual(scan('OldDialog'))
  expect(owners('sample.tsx', 'function NewDialog(){ return <div className="u-backdrop" /> }')).toEqual(['NewDialog'])
  expect(owners('sample.tsx', 'function Native(){ return <dialog /> }')).toEqual(['Native'])
})

it('use DialogFrame for new dialogs and reduce the ledger when migrating existing overlays', () => {
  const found: typeof legacy = {}
  for (const path of readdirSync(__dirname, { recursive: true, encoding: 'utf8' })) {
    const key = path.replaceAll('\\', '/')
    if (!key.endsWith('.tsx') || key.endsWith('.test.tsx') || /^amadeus\/components\/Dialog(Frame|Overlay)\.tsx$/.test(key) || key === 'components/MobileSheet.tsx') continue
    const source = readFileSync(join(__dirname, path), 'utf8')
    const names = owners(key, source)
    // #1347 predates the frame and ships its own viewport + short-screen strategy.
    // Only its one existing responsive surface may coexist during the transition.
    if (key === 'tangu/PersonaMigration.tsx' && names.length === 1 && names[0] === 'PersonaMigration'
      && source.includes('dialog-overlay persona-move') && source.includes('window.visualViewport')) continue
    if (names.length) found[key] = names
  }
  expect(found).toEqual(legacy)
})
