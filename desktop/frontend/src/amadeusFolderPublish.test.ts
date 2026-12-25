/** Execute the actual folder-menu click handler with a controlled bridge. This
 * covers the UI entry point, not merely cloudPathFor's already-tested mapping. */
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VaultKind } from './amadeus/store/vaultKind'
import { cloudPathFor } from './stores/entrySyncStore'
import type { AmadeusEntrySyncVault } from './types'

const source = ts.createSourceFile('amadeusViews.tsx', readFileSync(new URL('./amadeusViews.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
let handler: ts.Expression | undefined
function visit(node: ts.Node): void {
  if (ts.isObjectLiteralExpression(node) && node.properties.some(p =>
    ts.isPropertyAssignment(p) && p.name.getText(source) === 'label' && p.initializer.getText(source) === "t('amxv.menu.publishFolder')")) {
    const run = node.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(source) === 'run')
    if (run && ts.isPropertyAssignment(run)) handler = run.initializer
  }
  ts.forEachChild(node, visit)
}
visit(source)
if (!handler) throw new Error('Folder publish menu handler not found')
// TS 6 起 strict 缺省开,transpile 会在前面加 "use strict";——这里要的是单个表达式,关掉它
const js = ts.transpile(`(${handler.getText(source)})`, { target: ts.ScriptTarget.ES2022, alwaysStrict: false })
const buildClick = new Function('window', 'f', 'navigator', 'useApp', 't', 'entryVaults', 'vaultRoot', 'vaultKind', 'cloudPathFor', 'openCloudSyncDialog', 'fullSync', `return ${js}`)
const vaults: AmadeusEntrySyncVault[] = [{ vaultRoot: '/vault', cloudName: 'Cloud notes', entries: [{ path: 'Docs', kind: 'folder' }] }]

async function click(path: string, {
  vaultKind = 'local',
  missing = false,
  fullSync = false,
}: { vaultKind?: VaultKind; missing?: boolean; fullSync?: boolean } = {}) {
  const createPublish = vi.fn(async (_mode: string, _path: string) => {
    if (missing) throw { status: 404 }
    return { url: 'https://example.test/p/token' }
  })
  const toast = vi.fn()
  const openCloudSyncDialog = vi.fn()
  const window = { amadeusCollab: { createPublish }, amadeusSync: {} }
  vi.stubGlobal('window', window)
  const fn = buildClick(window, path, { clipboard: { writeText: vi.fn(async () => {}) } },
    { getState: () => ({ toast }) }, (key: string) => key, vaults, '/vault', vaultKind, cloudPathFor, openCloudSyncDialog, fullSync)
  fn()
  for (let i = 0; i < 8; i++) await Promise.resolve()
  return { createPublish, toast, openCloudSyncDialog }
}
afterEach(() => vi.unstubAllGlobals())

describe('folder context-menu publishing', () => {
  it('publishes the mapped cloud folder from local mode', async () => {
    const { createPublish } = await click('Docs')
    expect(createPublish).toHaveBeenCalledWith('subtree', 'Cloud notes/Docs')
  })
  it('guides an unsynced local folder to sync without publishing an unrelated cloud path', async () => {
    const { createPublish, openCloudSyncDialog } = await click('Private')
    expect(createPublish).not.toHaveBeenCalled()
    expect(openCloudSyncDialog).toHaveBeenCalledWith('Private', 'folder')
  })
  it('keeps an already-cloud path unchanged', async () => {
    const { createPublish } = await click('Cloud notes/Docs', { vaultKind: 'legacy-mirror' })
    expect(createPublish).toHaveBeenCalledWith('subtree', 'Cloud notes/Docs')
  })
  it('reports an unavailable cloud folder without incorrectly declaring that the user is not its owner', async () => {
    const { toast } = await click('Docs', { missing: true })
    expect(toast).toHaveBeenCalledWith('amxv.publish.notUploaded', true)
  })

  it('智库同步完整模式:本机库不按旧注册前缀发布,只说明为什么不能整个发布(Codex P1-5)', async () => {
    const { createPublish, toast, openCloudSyncDialog } = await click('Docs', { fullSync: true })
    expect(createPublish).not.toHaveBeenCalled()
    expect(openCloudSyncDialog).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('ssync.share.folder')
  })
})
