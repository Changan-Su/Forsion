import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Script } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'
import { SYNC_RECORDS_IPC } from '../shared/vaultSync'
import { grantWrites, type GrantWrite } from '../shared/pluginHostChannels'
import { createHostIdentity } from './pluginHostIdentity'
import { unloadWrite } from './editorQuitSave'

const requests = [
  'localUnits:businessPlace', 'config:get', 'config:set', 'units:p2pOpen', 'units:pairedList',
  'units:pairedRemove', 'dialog:pickDirectory', 'dialog:saveTextFile', 'fs:readFile',
  'codeProjects:root', 'fs:openChatDirectory', 'fs:writeFile', 'fs:rename', 'fs:mkdir', 'fs:trash', 'fs:copy', 'fs:copyBundle',
  'fs:move', 'backend:restart', 'env:check', 'env:run', 'env:test-mirror', 'mcp:read', 'mcp:write',
  'mcp:import', 'themes:openDir', 'agents:openDir', 'skills:openDir', 'plugins:openDir',
  'discovery:scan', 'discovery:importMcp', 'providers:list', 'providers:save', 'providers:scanLocal',
  'providers:importLocal', 'providers:delete', 'asr:transcribe', 'asr:transcribeFile',
  'asr:localDownload', 'asr:localRemove', 'updater:check', 'updater:setBeta', 'updater:setSource',
  'updater:switchSource', 'updater:download', 'app:clearData', 'market:list', 'market:detail',
  'market:installed', 'spaces:save', 'spaces:delete', 'plugins:uninstall', 'auth:providers', 'auth:providerLogin',
  'window:openDetached', 'window:dropView', 'clipExt:prepare',
  SYNC_RECORDS_IPC.list,
]
const channels = new Set([
  ...requests, 'activity:append', 'window:closeSelf', 'window:detachedReady', 'window:canClaimDraft', 'fs:writeFileSync',
  'pluginSandbox:childAction', 'pluginSandbox:saveRecording', ...Object.values(grantWrites).map(g => g.channel),
])
const delegated = ['registerAmadeusIpc', 'registerPlatformAccountsIpc', 'registerRemoteSync', 'registerSyncTargetsIpc', 'registerDeepTrialData']
const registrations = new Set([...delegated, 'registerClipExtensionIpc', 'registerSyncRecordsIpc', 'startSandboxChild', 'registerDictation', 'h.bindCapsule'])
const helpers = new Set(['isTrustedSender', 'isTrustedAppSender', 'loadRenderer', 'loadRendererWith', 'requireGrantWindow', 'guardGrant',
  'transferView', 'registerClipExtensionIpc', 'registerSyncRecordsIpc'])

// Importing the entry point starts Electron. Keep the registration calls so the tests exercise the checks passed to other modules.
function callbacks(file: string, variables: string[] = []): string[] {
  const source = ts.createSourceFile(file, readFileSync(new URL(file, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const parts: string[] = []
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name && helpers.has(node.name.text)) {
      parts.push(node.getText(source))
      return
    }
    if (ts.isVariableStatement(node) && node.declarationList.declarations.some(d => variables.includes(d.name.getText(source)))) {
      parts.push(node.getText(source))
    }
    if (ts.isCallExpression(node) && registrations.has(node.expression.getText(source))) parts.push(node.getText(source))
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
  'function startSandboxChild(self, opts) {',
  ...callbacks('./sandboxChild.ts', ['win', 'outSeq', 'outDir', 'MAX_RECORDING_BYTES']),
  '}',
  'function registerDictation(h) {',
  ...callbacks('./dictation/index.ts'),
  '}',
  ...callbacks('./clipExtension.ts'),
  ...callbacks('./syncRecordsIpc.ts'),
  ...callbacks('./main.ts', ['appRenderers', 'dictationWindow', 'acceptViewSeq']),
  '({ loadRenderer, loadRendererWith, transferView })',
].join(';\n'), { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }))

function page(type = 'window', destroyed = false) {
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: {}, getType: () => type, isDestroyed: () => destroyed, ipc: new EventEmitter(), send: vi.fn(),
  })
  return { sender, senderFrame: sender.mainFrame }
}
type Message = { sender: ReturnType<typeof page>['sender']; senderFrame?: object | null }
const main = page(), settings = page(), detached = page(), market = page(), mini = page()
const guest = page('webview'), child = { sender: main.sender, senderFrame: {} }
const destroyed = page('window', true), external = page(), capsule = page()
const missing = { sender: main.sender, senderFrame: null }
const denied = [guest, child, missing, { sender: main.sender }, external]

function register(deps: Record<string, unknown> = {}) {
  type Handler = (event: Message, ...args: unknown[]) => unknown
  const handlers = new Map<string, Handler>()
  const add = (channel: string, fn: Handler) => { handlers.set(channel, fn) }
  const close = vi.fn()
  const logActivity = vi.fn()
  const send = vi.fn()
  const owners = new Map([main, settings, detached, market, mini, guest, destroyed, external, capsule].map(({ sender }) =>
    [sender, { webContents: sender, isDestroyed: sender.isDestroyed, close, loadFile: vi.fn() }] as const))
  const owner = (event: Message) => owners.get(event.sender)!
  const checks = new Map<string, (e: Message) => boolean>()
  const captureChecks = Object.fromEntries(delegated.map(name => [name, (...args: Array<(e: Message) => boolean>) => {
    checks.set(name, args[name === 'registerDeepTrialData' ? 3 : 0])
  }]))
  const { loadRenderer, loadRendererWith, transferView } = program.runInNewContext({
    exports: {}, ipcMain: { handle: add, on: add }, SYNC_RECORDS_IPC, logActivity, send, join, Buffer, unloadWrite,
    process: { env: {} }, __dirname: 'app', setTimeout, clearTimeout,
    BrowserWindow: { fromWebContents: (sender: Message['sender']) => owners.get(sender) ?? null },
    mainWindow: owner(main), detachedWindows: new Map([['work', owner(detached)]]),
    floatingWindows: new Map([['settings', owner(settings)], ['market', owner(market)]]),
    floatingTargets: new Map([['settings', { builtin: 'settings' }], ['market', { builtin: 'market' }]]),
    pluginHostIdentity: createHostIdentity(), pluginAddonsEnabled: () => true,
    SANDBOX: { root: 'Work', pluginId: 'sample' }, yieldPinnedWindows: vi.fn(), amadeusSyncFactory: null, onlineLandingHost: {},
    app: { getPath: () => 'Work' }, globalHotkeyPause: {}, pluginClipboard: {}, MACHINE_OWNER: true,
    capsule: { window: () => owner(capsule) },
    ...captureChecks,
    ...deps,
  })
  loadRenderer(owner(main))
  for (const event of [settings, detached, market, mini]) loadRendererWith(owner(event), {})
  const call = async (channel: string, event: Message, ...args: unknown[]) => handlers.get(channel)!(event, ...args)
  return { call, logActivity, close, send, checks, transferView }
}

it.each(requests)('%s requires a current app frame before processing arguments', async channel => {
  const { call } = register()
  for (const event of denied) await expect(call(channel, event)).rejects.toThrow('forbidden')
})

it.each(delegated)('%s receives the app frame check at registration', name => {
  const check = register().checks.get(name)!
  for (const event of [main, settings, detached, mini]) expect(check(event)).toBe(true)
  for (const event of denied) expect(check(event)).toBe(false)
})

it('checks the sender before reading metadata or file contents', async () => {
  const stat = vi.fn().mockResolvedValue({ size: 1, mtimeMs: 12 })
  const readFile = vi.fn().mockResolvedValue(Buffer.from('a'))
  const { call } = register({ stat, readFile, MIME_BY_EXT: { md: 'text/markdown' }, MAX_PREVIEW_BYTES: 10 })
  for (const event of denied) await expect(call('fs:readFile', event, 'Notes.md')).rejects.toThrow('forbidden')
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
  for (const event of [...denied, destroyed, page()]) {
    await expect(call('fs:writeFile', event, ...args)).rejects.toThrow('forbidden')
  }
  expect(writeHostTextFile).not.toHaveBeenCalled()
  for (const event of [main, settings, detached]) {
    await expect(call('fs:writeFile', event, ...args)).resolves.toBe(answer)
  }
  expect(writeHostTextFile.mock.calls).toEqual([args, args, args])
})

it('finishes an accepted save during navigation and still answers a closing page', async () => {
  const result = { ok: true, mtimeMs: 12 }
  let finish!: (value: typeof result) => void
  const writeHostTextFile = vi.fn().mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValue(result)
  const { call } = register({ writeHostTextFile })
  const args = ['Notes.md', 'text', 9, false]
  const saving = call('fs:writeFile', main, ...args)
  expect(writeHostTextFile).toHaveBeenCalledOnce()
  const previous = main.sender.mainFrame
  try {
    main.sender.mainFrame = {}
    finish(result)
    await expect(saving).resolves.toEqual(result)
    for (const stale of [main, missing]) await expect(call('fs:writeFile', stale, ...args)).rejects.toThrow('forbidden')
    const closing = { sender: main.sender, senderFrame: main.sender.mainFrame, returnValue: undefined }
    await call('fs:writeFileSync', closing, ...args)
    await vi.waitFor(() => expect(closing.returnValue).toEqual(result))
    expect(writeHostTextFile).toHaveBeenCalledTimes(2)
  } finally { main.sender.mainFrame = previous }
})

it('only accepts the dictation capsule on the voice input channel', async () => {
  const runTranscribe = vi.fn(() => 'text')
  const { call } = register({ runTranscribe })
  await expect(call('asr:transcribe', { sender: capsule.sender, senderFrame: {} })).rejects.toThrow('forbidden')
  await expect(call('config:get', capsule)).rejects.toThrow('forbidden')
  await expect(call('asr:transcribe', capsule, { audioBase64: 'YQ==' })).resolves.toBe('text')
  await expect(call('asr:transcribe', main, { audioBase64: 'YQ==' })).resolves.toBe('text')
  expect(runTranscribe).toHaveBeenCalledTimes(2)
})

it('checks the window before loading installation sources', async () => {
  const installs = vi.fn().mockResolvedValue([{ type: 'skill', slug: 'sample', version: '2' }])
  const { call } = register({
    storeSources: { installs }, MARKET_SUBDIR: { skill: 'skills' }, tanguHomeDir: () => 'Work',
    readdir: async () => [{ isDirectory: () => true, name: 'sample' }], readInstalledPluginId: async () => null,
  })
  for (const event of denied) await expect(call('market:installed', event)).rejects.toThrow('forbidden')
  expect(installs).not.toHaveBeenCalled()
  await expect(call('market:installed', market)).resolves.toMatchObject({ skill: [{ slug: 'sample', version: '2' }] })
  expect(installs).toHaveBeenCalledOnce()
})

it('allows only the main editor to claim a closed, non-restoring window', async () => {
  const ask = async (source: Message, id: unknown, loaded = true, kind = 'detached') => {
    const { call } = register({ detachedStateLoaded: loaded, persistedDetached: [{ id: 'opening' }], draftSessionStart: 100,
      miniSessionRestored: loaded, miniSessionFile: { readable: () => loaded }, miniWindows: () => [],
      liveMinis: () => [{ draftId: 'active' }] })
    const event = { ...source, returnValue: undefined }
    await call('window:canClaimDraft', event, kind === 'legacy' ? { kind, at: id } : { kind, id })
    return event.returnValue
  }
  expect(await ask(main, 'closed')).toBe(true)
  expect(await ask(main, 'closed', false)).toBe(false)
  expect(await ask(main, 'closed', true, 'mini')).toBe(true)
  expect(await ask(main, 'active', true, 'mini')).toBe(false)
  expect(await ask(main, 'closed', false, 'mini')).toBe(false)
  expect(await ask(main, 'settings', true, 'floating')).toBe(false)
  expect(await ask(main, 'closed', true, 'floating')).toBe(true)
  expect(await ask(detached, 99, true, 'legacy')).toBe(true)
  expect(await ask(detached, 100, true, 'legacy')).toBe(false)
  expect(await ask(settings, 99, true, 'legacy')).toBe(false)
  for (const id of ['opening', 'work', null, '', 'bad\0id', 'x'.repeat(257)]) expect(await ask(main, id)).toBe(false)
  for (const source of [...denied, detached, mini, settings, market]) expect(await ask(source, 'closed')).toBe(false)
})

it('reserves the initial views for the matching detached window', async () => {
  const views = [{ type: 'notes' }]
  const pendingDetachedViews = new Map([['work', views]])
  const { call } = register({ pendingDetachedViews })
  for (const event of [...denied, main, settings, { sender: detached.sender, senderFrame: {} }, { sender: detached.sender, senderFrame: null }]) {
    await expect(call('window:detachedReady', event, 'work')).resolves.toEqual([])
    expect(pendingDetachedViews.get('work')).toBe(views)
  }
  await expect(call('window:detachedReady', detached, 'work')).resolves.toBe(views)
  await expect(call('window:detachedReady', detached, 'work')).resolves.toEqual([])
})

it('accepts a view transfer only from the target main frame for the pending request', async () => {
  const { transferView } = register()
  const target = detached.sender
  const routed = transferView({ webContents: target }, { type: 'notes' }, {})
  const id = target.send.mock.lastCall![1]
  target.ipc.emit('window:viewAccepted', detached, id + 1, false)
  for (const event of [main, { sender: target, senderFrame: {} }, { sender: target, senderFrame: null }]) {
    target.ipc.emit('window:viewAccepted', event, id, false)
  }
  target.ipc.emit('window:viewAccepted', detached, id, true)
  await expect(routed).resolves.toBe(true)
  expect(target.ipc.listenerCount('window:viewAccepted')).toBe(0)
})

it.each(Object.entries(grantWrites))('checks %s before accounting and preserves plugin identity checks', async (op, { channel }) => {
  const observed = vi.fn()
  const identity = createHostIdentity()
  const pluginHostIdentity = {
    observeGrant(key: GrantWrite, handler: (...args: unknown[]) => unknown) {
      const run = identity.observeGrant(key, handler)
      return (event: Electron.IpcMainInvokeEvent, ...wire: unknown[]) => {
        observed(key, ...wire)
        return run(event, ...wire)
      }
    },
  }
  const business = vi.fn(() => ({ ok: true }))
  const addonDataAccess = { [op === 'set' ? 'update' : op]: business }
  const { call } = register({ pluginHostIdentity, addonDataAccess })
  const args = ['sample', null]
  for (const event of [guest, child, detached, mini, external, missing]) {
    await expect(call(channel, event, ...args)).rejects.toThrow('not available here')
    expect(observed).not.toHaveBeenCalled()
  }
  await expect(call(channel, main, 'plugin-host/v1:sample', 'invalid', null, args)).rejects.toThrow('Invalid plugin activation')
  expect(business).not.toHaveBeenCalled()
  for (const event of [main, settings, market]) await expect(call(channel, event, ...args)).resolves.toEqual({ ok: true })
  expect(observed).toHaveBeenLastCalledWith(op, ...args)
  expect(business.mock.calls).toEqual([args, args, args])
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
  const updateProvidersFile = vi.fn((update: (current: unknown[]) => unknown[]) => ({ list: update(providers), mode: 'external' }))
  const { call } = register({
    mainWindow: null, computerHistory: null, saveConfig, isDeepStrictEqual, loadTanguCreds,
    effectiveConfig: () => config, loadConfig: () => config, telemetry: { count: vi.fn() },
    updateProvidersFile, readMcpServers, newReservedMcpNames: () => [],
    providersChanged: async (saved: { list: unknown[] }) => saved.list, // the reload after a save is covered in engineStopReasons.test.ts
    saveHomeSection: (_key: string, update: () => unknown) => update(),
    applyMcpSnapshot: (_current: unknown, next: unknown) => next,
  })
  for (const event of denied) {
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
  for (const event of denied) {
    await call('activity:append', event, { event: 'open' })
    await call('window:closeSelf', event)
    await expect(call('pluginSandbox:childAction', event, 'install')).resolves.toBe(false)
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

it('reserves the single recording save for the stage main frame', async () => {
  const rec = { finalizing: true, saved: false }
  const mkdir = vi.fn(), writeFile = vi.fn()
  const { call } = register({ rec, mkdir, writeFile })
  const save = (event: Message) => call('pluginSandbox:saveRecording', event, new Uint8Array([1, 2]), 'webm')
  for (const event of [child, missing, guest, settings]) await expect(save(event)).resolves.toBeNull()
  expect(rec.saved).toBe(false)
  expect(mkdir).not.toHaveBeenCalled()
  expect(writeFile).not.toHaveBeenCalled()
  const file = join('Work', 'out', 'rec-1.webm')
  await expect(save(main)).resolves.toBe(file)
  await expect(save(main)).resolves.toBeNull()
  expect(writeFile).toHaveBeenCalledOnce()
  expect(writeFile).toHaveBeenCalledWith(file, Buffer.from([1, 2]), { flag: 'wx' })
})
