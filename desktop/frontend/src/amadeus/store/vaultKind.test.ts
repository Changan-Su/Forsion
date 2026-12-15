import { expect, it } from 'vitest'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import { vaultKindOf, vaultRouteSide, vaultScopeKey, workspaceVaultFilter } from './vaultKind'

const ref: OnlineVaultRef = { kind: 'online', account: 'account-a', vaultId: 'notes', libraryId: 'notes', prefix: 'Amadeus/', name: 'Notes' }

it('D6 distinguishes web and mobile online surfaces, the compatibility mirror and the public viewer', () => {
  expect(vaultKindOf({ onlineVault: ref, vaultSide: 'local' })).toBe('online')
  expect(vaultKindOf({ vaultSurface: 'online' })).toBe('online')
  expect(vaultKindOf({ vaultSurface: 'local', vaultSide: 'cloud' })).toBe('local')
  expect(vaultKindOf({ vaultRoot: '/mirror', vaultSide: 'cloud' })).toBe('legacy-mirror')
  expect(vaultKindOf({ vaultSurface: 'shared', vaultRoot: 'share:fixture' })).toBe('shared')
  expect(vaultKindOf({ vaultRoot: 'cloud://notes' })).toBe('online')
  expect(vaultRouteSide({ vaultSurface: 'online' })).toBe('cloud')
})

it('D6 keys delayed callbacks by account for the same online root', () => {
  const state = { onlineVault: ref, vaultRoot: 'cloud://notes' }
  expect(vaultScopeKey(state)).not.toBe(vaultScopeKey({ ...state, onlineVault: { ...ref, account: 'account-b' } }))
  expect(vaultScopeKey(state)).not.toBe(vaultScopeKey({ ...state, onlineVault: null, vaultSurface: 'shared' }))
})

it('D6 filters the left desktop workspace by the mounted library kind', () => {
  // 在线打开 = mountVault(info, 'cloud', ref):旧的 side 位是 cloud,但左栏不分侧,本机 Agent / 项目照常显示
  expect(workspaceVaultFilter({ onlineVault: ref, vaultRoot: 'cloud://notes', vaultSide: 'cloud' }, true, true)).toBeUndefined()
  expect(workspaceVaultFilter({ onlineVault: ref, vaultSide: 'local' }, true, true)).toBeUndefined()
  expect(workspaceVaultFilter({ vaultRoot: '/Notes' }, true, true)).toBe('local')
  expect(workspaceVaultFilter({ vaultRoot: '/mirror', vaultSide: 'cloud' }, true, true)).toBe('cloud')
  expect(workspaceVaultFilter({ vaultSurface: 'shared', vaultRoot: 'share:fixture' }, true, true)).toBeUndefined()
  expect(workspaceVaultFilter({ onlineVault: ref }, false, true)).toBeUndefined()
  expect(workspaceVaultFilter({ onlineVault: ref }, true, false)).toBeUndefined()
})
