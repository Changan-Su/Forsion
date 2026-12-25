import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import os from 'node:os'
import path from 'node:path'

const PROTOCOL_VERSION = 4

/** Same installed path used by the Tangu Computer Use Windows adapter. */
export function windowsCuHelperPath(env = process.env, home = os.homedir()): string {
  return env.PI_COMPUTER_USE_WINDOWS_HELPER_PATH || path.join(home, '.pi', 'agent', 'helpers', 'tangu-computer-use', 'windows-bridge.exe')
}

type Pending = {
  timer: NodeJS.Timeout
  resolve(value: unknown): void
  reject(error: Error): void
}

/** This private child has no CU observation state and isn't connected to the agent session. */
export class WindowsCuLink {
  private child: ChildProcessWithoutNullStreams | null = null
  private seq = 0
  private pending = new Map<string, Pending>()

  constructor(private readonly timeoutMs = 3000) {}

  request({ cmd, ...args }: Record<string, unknown>): Promise<unknown> {
    const child = this.child ?? this.connect()
    const id = String(++this.seq)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.close(Object.assign(new Error('Windows helper timed out'), { code: 'client_timeout' })), this.timeoutMs)
      this.pending.set(id, { timer, resolve, reject })
      child.stdin.write(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, id, cmd, args }) + '\n')
    })
  }

  close(error = new Error('Windows helper closed')): void {
    const child = this.child
    this.child = null
    child?.stdin.destroy()
    child?.kill()
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  private connect(): ChildProcessWithoutNullStreams {
    const child = spawn(windowsCuHelperPath(), ['desktop-window-bridge'], { windowsHide: true, stdio: 'pipe' })
    this.child = child
    child.stderr.resume()
    const close = (error?: Error) => { if (this.child === child) this.close(error) }
    child.on('error', close)
    child.on('close', () => close())
    child.stdin.on('error', close)
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (this.child !== child) return
      try {
        const reply = JSON.parse(line)
        if (reply.protocolVersion !== PROTOCOL_VERSION) return close(new Error('Incompatible Windows helper'))
        const pending = this.pending.get(reply.id)
        if (!pending) return
        this.pending.delete(reply.id)
        clearTimeout(pending.timer)
        if (reply.ok === true) pending.resolve(reply.result)
        else pending.reject(Object.assign(new Error(reply.error?.message ?? 'Windows helper failed'), { code: reply.error?.code }))
      } catch { close(new Error('Invalid Windows helper response')) }
    })
    return child
  }
}
