/** Child process of unitNotesLinkEngine.test.ts: one Unit runtime with the real account bundle, driven over IPC so the test can SIGKILL it. */
import { join } from 'node:path'
import { createCloudRuntime } from '../../unit/cloudHost'
import { createLocalVault } from '../../unit/localVault'

const [packageDir, dataDir, vaultDir, ask] = process.argv.slice(2)
const vault = await createLocalVault({ root: vaultDir, stateDir: join(dataDir, 'vault-state'), log: () => {} } as Parameters<typeof createLocalVault>[0])
const runtime = await createCloudRuntime({
  packageDir, dataDir, workspaceDir: dataDir, version: '99.0.0', relay: false, syncVault: false, ...(ask === 'ask' ? { vaultConnect: 'ask' as const } : {}),
  vault: () => vault, engine: () => undefined, web: () => null, log: (m) => process.send!({ log: m }),
})
await runtime.setPackages!([])
process.on('message', (m: { id: number; call: 'status' | 'connect' | 'account' | 'close' }) => void (async () => {
  const value = m.call === 'connect' ? await runtime.notes!.connect() : m.call === 'account' ? await runtime.account!.status() : m.call === 'close' ? await runtime.close!() : await runtime.notes!.status(true)
  process.send!({ id: m.id, value: value ?? null })
})().catch((e) => process.send!({ id: m.id, error: String(e) })))
process.send!({ ready: true })
