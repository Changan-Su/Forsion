import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

// Only the legacy Amadeus dialog family. Count each owner separately so moving
// one consumer cannot fund a new legacy overlay elsewhere in the same file.
const legacy: Record<string, string[]> = {
  'amadeus/blocks/button/ButtonBlock.tsx': ['ButtonConfig'],
  'amadeus/components/Dialogs.tsx': ['ConfirmDialog', 'FolderPickerDialog'],
  'amadeus/components/askDeleteAssets.tsx': ['Dialog'],
  'amadeus/components/askNewDrawing.tsx': ['Dialog'],
  'amadeus/unified/PageHistoryPanel.tsx': ['PageHistoryPanel'],
  'amadeusAutomation.tsx': ['AutomationBuilderHost'],
  'components/CloudSyncDialog.tsx': ['Dialog'],
  'components/GitAddRemoteDialog.tsx': ['GitAddRemoteDialog'],
  'components/GitCloneDialog.tsx': ['GitCloneDialog'],
  'components/LocalUnitDialogs.tsx': ['AddUnitDialog', 'EditUnitDialog'],
  'components/MarketAddons.tsx': ['AddonSubscribeDialog'],
  'components/MarketCollections.tsx': ['CollectionEditor', 'CollectionSubscribeDialog'],
  'components/PluginOnboardingModal.tsx': ['Card'],
  'components/SyncQuitCard.tsx': ['SyncQuitCard'],
  'components/VaultLandingDialog.tsx': ['VaultLandingDialog'],
  'views/chat2/QuoteTile.tsx': ['QuotePreview'],
}

function owners(path: string, source: string) {
  const names: string[] = []
  if (!/DialogOverlay|dialog-overlay/.test(source)) return names
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  function visit(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const raw = node.attributes.properties.some(p => ts.isJsxAttribute(p) && p.name.getText() === 'className'
        && p.initializer && /\bdialog-overlay\b/.test(p.initializer.getText()))
      if (raw || node.tagName.getText() === 'DialogOverlay') {
        let owner: ts.Node = node.parent
        while (owner.parent && !ts.isFunctionDeclaration(owner) && !ts.isVariableDeclaration(owner)) owner = owner.parent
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
  expect(scan('NewDialog')).not.toEqual(scan('OldDialog'))
})

it('use DialogFrame for new dialogs and reduce the ledger when migrating existing overlays', () => {
  const found: typeof legacy = {}
  for (const path of readdirSync(__dirname, { recursive: true, encoding: 'utf8' })) {
    const key = path.replaceAll('\\', '/')
    if (!key.endsWith('.tsx') || key.endsWith('.test.tsx') || /^amadeus\/components\/Dialog(Frame|Overlay)\.tsx$/.test(key)) continue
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
