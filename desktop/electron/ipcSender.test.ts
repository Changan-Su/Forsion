import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { Script } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'
import { SYNC_RECORDS_IPC } from '../shared/vaultSync'

const requests = [
  'localUnits:businessPlace', 'config:get', 'config:set', 'units:p2pOpen', 'units:pairedList',
  'units:pairedRemove', 'dialog:pickDirectory', 'dialog:saveTextFile', 'fs:readFile',
  'codeProjects:root', 'fs:writeFile', 'fs:rename', 'fs:mkdir', 'fs:trash', 'fs:copy', 'fs:copyBundle',
  'fs:move', 'backend:restart', 'env:check', 'env:run', 'env:test-mirror', 'mcp:read', 'mcp:write',
  'mcp:import', 'themes:openDir', 'agents:openDir', 'skills:openDir', 'plugins:openDir',
  'discovery:scan', 'discovery:importMcp', 'providers:list', 'providers:save', 'providers:scanLocal',
  'providers:importLocal', 'providers:delete', 'asr:transcribe', 'asr:transcribeFile',
  'asr:localDownload', 'asr:localRemove', 'updater:check', 'updater:setBeta', 'updater:setSource',
  'updater:switchSource', 'updater:download', 'app:clearData', 'market:list', 'market:detail',
  'spaces:save', 'spaces:delete', 'plugins:uninstall', 'auth:providers', 'auth:providerLogin',
  'window:openDetached', 'window:dropView', 'clipExt:prepare',
  SYNC_RECORDS_IPC.list,
]
const channels = new Set([...requests, 'activity:append', 'window:closeSelf', 'pluginSandbox:childAction', 'pluginSandbox:saveRecording'])

// Importing the entry point starts Electron. Run just the registered callbacks and the actual sender check with inert dependencies.
function callbacks(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(new URL(file, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const parts: string[] = []
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'isTrustedSender') parts.push(node.getText(source))
    if (ts.isCallExpression(node) && /^ipcMain\.(handle|on)$/.test(node.expression.getText(source))) {
      const channel = node.arguments[0]
      const name = ts.isStringLiteral(channel) ? channel.text : channel.getText(source)
      if (channels.has(name) || name === 'SYNC_RECORDS_IPC.list') parts.push(node.getText(source))
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return parts
}

const program = new Script(ts.transpile([
  ...callbacks('./main.ts'),
  'const opts = { isTrustedSender }',
  ...callbacks('./sandboxChild.ts'),
  ...callbacks('./clipExtension.ts'),
  ...callbacks('./syncRecordsIpc.ts'),
].join(';\n'), { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }))

function page(type = 'window', destroyed = false) {
  const sender = { mainFrame: {}, getType: () => type, isDestroyed: () => destroyed }
  return { sender, senderFrame: sender.mainFrame }
}
const main = page(), settings = page(), detached = page()
const guest = page('webview'), child = { sender: main.sender, senderFrame: {} }
const destroyed = page('window', true)
const owners = new Set([main.sender, settings.sender, detached.sender, guest.sender, destroyed.sender])

function register(deps: Record<string, unknown> = {}) {
  type Handler = (event: typeof main, ...args: unknown[]) => unknown
  const handlers = new Map<string, Handler>()
  const add = (channel: string, fn: Handler) => { handlers.set(channel, fn) }
  const close = vi.fn()
  const logActivity = vi.fn()
  const send = vi.fn()
  program.runInNewContext({
    exports: {}, ipcMain: { handle: add, on: add }, SYNC_RECORDS_IPC, logActivity, send,
    BrowserWindow: { fromWebContents: (sender: typeof main.sender) => owners.has(sender) ? { close } : null },
    ...deps,
  })
  const call = async (channel: string, event: typeof main, ...args: unknown[]) => handlers.get(channel)!(event, ...args)
  return { call, logActivity, close, send }
}

it.each(requests)('%s refuses a webview and a subframe before processing arguments', async channel => {
  const { call } = register()
  for (const event of [guest, child]) await expect(call(channel, event)).rejects.toThrow('forbidden')
})

it('checks the sender before reading metadata or file contents', async () => {
  const stat = vi.fn().mockResolvedValue({ size: 1, mtimeMs: 12 })
  const readFile = vi.fn().mockResolvedValue(Buffer.from('a'))
  const { call } = register({ stat, readFile, MIME_BY_EXT: { md: 'text/markdown' }, MAX_PREVIEW_BYTES: 10 })
  for (const event of [guest, child]) await expect(call('fs:readFile', event, 'Notes.md')).rejects.toThrow('forbidden')
  expect(stat).not.toHaveBeenCalled()
  expect(readFile).not.toHaveBeenCalled()
  await expect(call('fs:readFile', main, 'Notes.md')).resolves.toEqual({
    mimeType: 'text/markdown', content: 'YQ==', size: 1, mtimeMs: 12,
  })
  expect(readFile).toHaveBeenCalledWith('Notes.md')
})

it('forwards file arguments and results only for live application windows', async () => {
  const answer = { ok: true, mtimeMs: 10 }
  const writeHostTextFile = vi.fn().mockResolvedValue(answer)
  const { call } = register({ writeHostTextFile })
  const args = ['Notes.md', 'text', 9, false]
  for (const event of [guest, child, destroyed, page()]) {
    await expect(call('fs:writeFile', event, ...args)).rejects.toThrow('forbidden')
  }
  expect(writeHostTextFile).not.toHaveBeenCalled()
  for (const event of [main, settings, detached]) {
    await expect(call('fs:writeFile', event, ...args)).resolves.toBe(answer)
  }
  expect(writeHostTextFile.mock.calls).toEqual([args, args, args])
})

it('accepts the settings window and preserves config, provider and MCP results', async () => {
  const patch = { modelId: 'local' }
  const provider = { providerId: 'local', baseUrl: 'https://example.invalid' }
  const config = { mode: 'external' }
  const saveConfig = vi.fn().mockResolvedValue(config)
  const providers: unknown[] = []
  const mcpServers = { local: {} }
  const loadTanguCreds = vi.fn(() => ({}))
  const readMcpServers = vi.fn(() => ({}))
  const updateProvidersFile = vi.fn((update: (current: unknown[]) => unknown[]) => update(providers))
  const { call } = register({
    mainWindow: null, computerHistory: null, saveConfig, isDeepStrictEqual, loadTanguCreds,
    effectiveConfig: () => config, loadConfig: () => config, telemetry: { count: vi.fn() },
    updateProvidersFile, readMcpServers, newReservedMcpNames: () => [],
    saveHomeSection: (_key: string, update: () => unknown) => update(),
    applyMcpSnapshot: (_current: unknown, next: unknown) => next,
  })
  for (const event of [guest, child]) {
    await expect(call('config:set', event, patch)).rejects.toThrow('forbidden')
    await expect(call('providers:save', event, provider, null)).rejects.toThrow('forbidden')
    await expect(call('mcp:write', event, { mcpServers })).rejects.toThrow('forbidden')
  }
  for (const fn of [loadTanguCreds, saveConfig, updateProvidersFile, readMcpServers]) expect(fn).not.toHaveBeenCalled()
  await expect(call('config:set', settings, patch)).resolves.toBe(config)
  expect(saveConfig).toHaveBeenCalledWith(patch, {})
  await expect(call('providers:save', settings, provider, null)).resolves.toEqual([provider])
  await expect(call('providers:save', settings, provider, null)).rejects.toThrow('provider-exists')
  await expect(call('mcp:write', settings, { mcpServers })).resolves.toEqual({ mcpServers })
})

it('preserves the extension copy and sync history responses for the main window', async () => {
  const copy = { dir: 'Work', version: '1', bundled: '1' }
  const ensureClipCopy = vi.fn().mockReturnValue(copy)
  const list = vi.fn().mockReturnValue([])
  const { call } = register({
    clipSourceDir: () => 'Source', clipCopyDir: () => 'Work', ensureClipCopy,
    recordStore: () => ({ list }), currentCloudAccountId: () => null,
  })
  await expect(call('clipExt:prepare', main, true)).resolves.toBe(copy)
  expect(ensureClipCopy).toHaveBeenCalledWith('Source', 'Work', true)
  await expect(call(SYNC_RECORDS_IPC.list, main, { limit: 10 })).resolves.toEqual([])
  expect(list).toHaveBeenCalledWith(null, { limit: 10 })
})

it('ignores embedded notifications and keeps the sandbox refusal values', async () => {
  const { call, close, logActivity, send } = register()
  for (const event of [guest, child]) {
    await call('activity:append', event, { event: 'open' })
    await call('window:closeSelf', event)
    await expect(call('pluginSandbox:childAction', event, 'install')).resolves.toBe(false)
    await expect(call('pluginSandbox:saveRecording', event)).resolves.toBeNull()
  }
  expect(close).not.toHaveBeenCalled()
  expect(logActivity).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  await call('activity:append', main, { event: 'open' })
  await call('window:closeSelf', detached)
  await expect(call('pluginSandbox:childAction', main, 'install')).resolves.toBe(true)
  expect(close).toHaveBeenCalledTimes(1)
  expect(logActivity).toHaveBeenCalledWith('open', undefined)
  expect(send).toHaveBeenCalledWith({ event: 'install' })
})
