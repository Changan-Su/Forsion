// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { usePageStore } from '../amadeus/store/pageStore'
import { otherSideKey, useOtherSideCal } from './otherVaultCalStore'

afterEach(() => vi.unstubAllGlobals())

it('D6 keeps replies from the parked mirror out of the active online library', async () => {
  let finish!: (result: unknown) => void
  const cal = vi.fn(() => new Promise((resolve) => { finish = resolve }))
  vi.stubGlobal('amadeusSync', { otherSideCalDbs: cal })
  usePageStore.setState({ vaultRoot: '/Notes' })
  const loading = useOtherSideCal.getState().refresh()
  usePageStore.setState({ vaultRoot: 'cloud://notes', vaultSurface: 'online' })
  await useOtherSideCal.getState().refresh()
  expect(cal).toHaveBeenCalledOnce()
  finish({ root: '/mirror', vaultName: 'Notes', dbs: [] })
  await loading
  expect(useOtherSideCal.getState()).toMatchObject({ loadedFor: otherSideKey(), dbs: [] })
})
