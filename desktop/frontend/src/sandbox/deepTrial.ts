import type { AmadeusPlugin, PluginContext } from '../amadeus/plugins/types'

// Capture the constructor before plug-ins start. Only the host's checked sample copy enters this path.
const compile = Function

/** Keep the probe in an enclosing lexical scope. Setup still sees just ctx, even via arguments. */
export async function runTrialEntry(
  code: string, offset: number, name: string, inputs: number[], ctx: PluginContext, deadline: number,
): Promise<number[] | null> {
  if (Date.now() >= deadline) return null
  const probe = '__sample_' + crypto.randomUUID().replaceAll('-', '')
  const text = code.slice(0, offset) + '\n;' + probe + '(' + name + ')\n' + code.slice(offset)
  let calculate: ((input: number) => unknown) | undefined
  const capture = (fn: unknown) => {
    if (calculate || typeof fn !== 'function') throw new Error('Invalid sample binding')
    calculate = fn as (input: number) => unknown
  }
  const setup: AmadeusPlugin['setup'] = new compile(probe, 'return function(ctx) {\n' + text + '\n}')(capture)
  let dispose: (() => void) | undefined
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const ready = Promise.resolve(setup(ctx)).then(d => {
      if (typeof d === 'function') {
        if (closed) d()
        else dispose = d
      }
      return true
    })
    const timeout = new Promise<false>(resolve => {
      timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()))
    })
    if (!await Promise.race([ready, timeout]) || !calculate || Date.now() >= deadline) return null
    const values: number[] = []
    for (const input of inputs) {
      const value = calculate(input)
      if (typeof value !== 'number' || !Number.isFinite(value)) return null
      values.push(value)
    }
    return values
  } finally {
    closed = true
    clearTimeout(timer)
    calculate = undefined
    dispose?.()
  }
}
