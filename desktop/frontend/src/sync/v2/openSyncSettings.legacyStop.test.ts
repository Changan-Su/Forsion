// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useApp } from '../../stores/appStore'
import { useVaultSyncRaw } from '../vaultSyncStore'
import { openPenzorSync } from '../../services/syncSetup'
import { openSyncSettings } from './openSyncSettings'

vi.mock('../../services/syncSetup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/syncSetup')>()
  return { ...actual, openPenzorSync: vi.fn(), penzorSyncReady: () => true }
})
vi.mock('./mode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./mode')>()
  return { ...actual, isFullSync: () => false, isLegacySync: () => true, isDesktopExtendOff: () => false }
})

const openSettings = vi.fn()
beforeEach(() => {
  vi.mocked(openPenzorSync).mockClear()
  openSettings.mockClear()
  useApp.setState({ openSettings } as unknown as Partial<ReturnType<typeof useApp.getState>>)
  useVaultSyncRaw.setState({ legacyStop: null })
})

describe('openSyncSettings with a legacy stop', () => {
  it('goes to the old Forsion Cloud sync page while legacy sync is running', () => {
    openSyncSettings()
    expect(openPenzorSync).toHaveBeenCalledTimes(1)
    expect(openSettings).not.toHaveBeenCalled()
  })

  it('opens Settings › Sync (stop notice) instead of the old page once legacy sync stopped', () => {
    useVaultSyncRaw.setState({ legacyStop: { noticeId: 'n1', delivered: true } })
    openSyncSettings()
    expect(openPenzorSync).not.toHaveBeenCalled()
    expect(openSettings).toHaveBeenCalledWith('sync')
  })
})
