import type { AmadeusApi, LocalVaultRow } from '@amadeus-shared/ipc'
import type { BindingView, LibraryInfo, UnbindArgs } from './types'

type OnlineStop = { libraryId: string; vaultId: string; prefix: string }
type OnlinePlan = { target: OnlineStop } | { target: null } | { problem: string }

export function stopOnlinePlan(binding: BindingView, onlineCapable: boolean, libraries?: LibraryInfo[]): OnlinePlan {
  if (!onlineCapable || binding.target.kind !== 'penzor' || !binding.target.vaultId) return { target: null }
  if (!libraries) return { problem: 'offline' }
  const target = binding.target
  const library = libraries.find((lib) => !lib.deleted && lib.vaultId === target.vaultId && lib.prefix === target.prefix)
  return library ? { target: { libraryId: library.id, vaultId: library.vaultId, prefix: library.prefix } } : { target: null }
}

export function stopLocalPlan(rows: LocalVaultRow[], root: string, openRoot: string | null, online?: OnlineStop | null) {
  const row = rows.find((v) => v.root === root)
  const current = row?.current || openRoot === root
  const fallback = current ? rows.find((v) => v.root !== root && v.exists) : undefined
  const handoff = current && row?.current ? online : null
  return { row, current, fallback, online: handoff, blocked: !!current && !fallback && !handoff }
}

export function stopBindingConfirmation(binding: BindingView): (Pick<UnbindArgs, 'expectedTarget' | 'expectedGeneration'> & { identity: string }) | null {
  const target = binding.target
  if (target.kind !== 'penzor' || typeof target.vaultId !== 'string' || typeof target.prefix !== 'string') return null
  if (!target.vaultId && binding.state !== 'needs-card') return null
  return {
    identity: JSON.stringify([binding.id, binding.root, target.vaultId, target.prefix, target.placement,
      binding.scope, binding.role, binding.enabled, binding.paused, binding.state, binding.renamedFrom]),
    expectedTarget: { vaultId: target.vaultId, prefix: target.prefix },
    ...(typeof binding.generation === 'number' ? { expectedGeneration: binding.generation } : {}),
  }
}

const pinProblem = (outcome: string): string | null => outcome === 'moved' || outcome === 'unchanged' ? null : outcome

/** Check the local handoff and its prospective pin without writing either. */
export async function prepareStopLanding(api: AmadeusApi, root: string, openRoot: string | null, online?: OnlineStop | null): Promise<string | null> {
  if (!api.listVaults || !api.forgetVault || !api.moveSyncVaultPin) return 'channel_missing'
  try {
    const plan = stopLocalPlan(await api.listVaults(), root, openRoot, online)
    if (plan.blocked) return 'local-vault-unavailable'
    if (!plan.row) return 'vault_list_unreadable'
    if (plan.online) return pinProblem(await api.moveSyncVaultPin(root, {
      checkOnly: true, online: plan.online, ...(plan.fallback ? { nextRoot: plan.fallback.root } : {}),
    }))
    if (!plan.row.pinned) return null
    return pinProblem(await api.moveSyncVaultPin(root, { checkOnly: true, ...(plan.fallback ? { nextRoot: plan.fallback.root } : {}) }))
  } catch { return 'vault_list_unreadable' }
}

/** Only a committed unbind may reach this path. Re-read the local state before acting. */
export async function finishStopLanding(
  api: AmadeusApi, root: string, currentRoot: () => string | null, switchVault: (root: string) => Promise<void>,
  handoff?: { target: OnlineStop; open(): Promise<boolean> },
): Promise<string | null> {
  if (!api.listVaults || !api.moveSyncVaultPin) return 'channel_missing'
  try {
    const plan = stopLocalPlan(await api.listVaults(), root, currentRoot(), handoff?.target)
    if (plan.blocked) return 'local-vault-unavailable'
    if (!plan.row) return 'vault_list_unreadable'
    if (plan.online && handoff) {
      if (!await handoff.open() || currentRoot() === root) return 'vault-switch-failed'
      const moved = await api.moveSyncVaultPin(root, {
        checkOnly: false, online: plan.online, ...(plan.fallback ? { nextRoot: plan.fallback.root } : {}),
      })
      const problem = pinProblem(moved)
      if (problem) return problem
      const fresh = (await api.listVaults()).find((v) => v.root === root)
      return !fresh || fresh.current || fresh.pinned ? 'vault-switch-failed' : null
    }
    if (plan.fallback) await switchVault(plan.fallback.root)
    const fresh = plan.fallback ? (await api.listVaults()).find((v) => v.root === root) : plan.row
    if (!fresh) return 'vault_list_unreadable'
    if (fresh.current || currentRoot() === root) return 'vault-switch-failed'
    return fresh.pinned ? pinProblem(await api.moveSyncVaultPin(root)) : null
  } catch { return 'vault-switch-failed' }
}
