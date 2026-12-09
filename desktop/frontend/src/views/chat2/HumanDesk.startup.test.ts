import { expect, it, vi } from 'vitest'
import './HumanDesk'
import { useWorkspace } from '@lcl/engine'
import { useApp } from '../../stores/appStore'

it('handles workspace changes before the Tangu store slice is installed', async () => {
  const original = useApp.getState().humanDeskBySession
  const queue: VoidFunction[] = []
  try {
    vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(fn => { queue.push(fn) })
    useApp.setState({ humanDeskBySession: undefined as unknown as typeof original })
    useWorkspace.setState({})
    expect(queue.length).toBeGreaterThan(0)
    for (const run of queue.splice(0)) expect(run).not.toThrow()
  } finally {
    vi.restoreAllMocks()
    useApp.setState({ humanDeskBySession: original })
  }
})
