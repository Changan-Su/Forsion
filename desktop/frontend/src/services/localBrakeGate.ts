/** Debounces the renderer's acoustic brake until a short, independent packet
 * confirms the onset. Server speech_started or a semantic transcript can still
 * interrupt earlier on the realtime path. This only controls the local
 * live.interrupt hint and never grants permission to resume a task. */
export interface LocalBrakeGate {
  arm(run: () => void): void
  cancel(): void
}

export function createLocalBrakeGate(delayMs = 16, schedule: typeof setTimeout = setTimeout, cancelTimer: typeof clearTimeout = clearTimeout): LocalBrakeGate {
  let token = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = (): void => {
    token++
    if (timer !== undefined) cancelTimer(timer)
    timer = undefined
  }
  return {
    arm(run) {
      cancel()
      const mine = token
      timer = schedule(() => {
        timer = undefined
        if (mine === token) run()
      }, delayMs)
    },
    cancel,
  }
}
