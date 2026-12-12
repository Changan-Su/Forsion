import { benchmark, describeMembers, SOURCE, visibility, WORLD_NAME } from '../shared/spikeWorld'
import type { Dispose, Mode, Read, Shapes, SpikeBridge } from '../shared/spikeWorld'

type Bridge = Pick<Electron.ContextBridge, 'exposeInIsolatedWorld'>
type Frame = Pick<Electron.WebFrame, 'executeJavaScriptInIsolatedWorld' | 'setIsolatedWorldInfo'>

// Serialized into the plugin world. Only synthetic fixtures, never values from the user's ctx.
async function checkCases(names: string[]) {
  const rows: Record<string, unknown> = {}
  for (const name of names) {
    const facts: Record<string, unknown> = {}
    try {
      const v = (globalThis as any)['__sample_' + name].value
      let ok = false
      switch (name) {
        case 'instance':
          facts.prototype = Object.getPrototypeOf(v)?.constructor?.name
          facts.method = typeof v.read
          ok = v.count === 7 && v.read?.() === 7 && facts.prototype !== 'Object'
          break
        case 'promise':
          facts.promise = v instanceof Promise
          ok = (await v) === 7 && !!facts.promise
          break
        case 'callback': {
          let called = false
          ok = v((n: number) => { called = true; return n + 1 }) === 7 && called
          facts.called = called
          break
        }
        case 'dispose': {
          const off = v.subscribe()
          facts.returned = typeof off
          off()
          ok = v.count() === 1
          break
        }
        case 'react':
          facts.marker = typeof v.$$typeof
          ok = v.type === 'span' && v.props?.children === 'sample' &&
            (v.$$typeof === Symbol.for('react.transitional.element') || v.$$typeof === Symbol.for('react.element'))
          break
        case 'element':
          facts.element = v.node instanceof HTMLElement
          v.node.textContent = 'sample'
          facts.shared = v.observed()
          ok = !!facts.element && !!facts.shared
          break
        case 'bytes':
          facts.typed = v instanceof Uint8Array
          ok = !!facts.typed && v.length === 2 && v[0] === 7 && v[1] === 9
          break
        case 'signal': {
          facts.signal = v.signal instanceof AbortSignal
          let called = false
          v.signal.addEventListener('abort', () => { called = true })
          v.abort()
          facts.called = called
          ok = !!facts.signal && called && v.signal.aborted
          break
        }
        case 'getter':
          facts.accessor = !!Object.getOwnPropertyDescriptor(v, 'value')?.get
          facts.live = v.value !== v.value
          ok = !!facts.accessor && !!facts.live
          break
        case 'symbol':
          facts.kind = typeof v
          ok = v === Symbol.for('spike.sample')
          break
        case 'receiver':
          facts.method = v.read()
          facts.rebound = v.read.call({ value: 9 })
          ok = facts.method === 7 && facts.rebound === 9
          break
        default: throw new Error('Unrecognized fixture')
      }
      rows[name] = { status: ok ? 'passed' : v === undefined ? 'failed' : 'changed', facts }
    } catch (e) {
      rows[name] = { status: 'failed', reason: 'isolated check: ' + (e as Error).name, facts }
    }
  }
  return JSON.stringify(rows)
}

// A refused fixture never prevents the next fixture from being attempted.
function expose(bridge: Bridge, id: number, key: string, read: () => unknown) {
  let hop = 'main -> preload'
  try {
    const value = read()
    hop = 'preload -> isolated'
    bridge.exposeInIsolatedWorld(id, key, { value })
    return undefined
  } catch (e) { return hop + ': ' + (e as Error).name }
}

export function createWorldSpike(mode: Mode, bridge: Bridge, frame: Frame): SpikeBridge {
  if (mode === 'main') return { mode }
  let next = 1001
  let inspect: SpikeBridge['inspect']
  return {
    mode,
    inspect: (...args) => {
      if (!inspect) throw new Error('No plugin world')
      return inspect(...args)
    },
    async start(code, read, accept) {
      const id = next++
      const setup: Record<string, unknown> = { id, name: WORLD_NAME, sourceURL: SOURCE }
      const execute = (text: string, url = SOURCE + '.probe') =>
        frame.executeJavaScriptInIsolatedWorld(id, [{ code: text, url }])
      let ctx: unknown
      let full = false
      let ctxKey = '__calendarCtx'
      let dispose: Dispose | undefined
      let failed = false
      // Keep diagnosis independent of setup, including when the full bridge rejects a member.
      inspect = async (paths, sample, names, messageNonce) => {
        const via: Shapes = {}, target: Shapes = {}
        const incomplete: string[] = []
        const report: Record<string, unknown> = { setup, via, target, incomplete }
        const observe = async (label: string, text: string) => {
          try {
            const json = await execute(`JSON.stringify(${text})`)
            if (typeof json === 'string') return JSON.parse(json)
          } catch { /* Preserve the other measurements. */ }
          incomplete.push(label)
        }
        const shape = async (key: string, subset: string[]) => {
          const data = await observe(key, `(${describeMembers})(globalThis.${key}.value, ${JSON.stringify(subset)})`)
          if (data) Object.assign(target, data)
        }
        if (full) {
          Object.assign(via, describeMembers(ctx, paths))
          await shape('__calendarCtx', paths)
        } else {
          const retries: Record<string, string> = {}
          report.retryByRoot = retries
          for (const root of new Set(paths.map(p => p.split('.')[0]))) {
            const subset = paths.filter(p => p.split('.')[0] === root)
            const key = '__member_' + Object.keys(retries).length
            const error = expose(bridge, id, key, () => {
              const group = sample(root)
              Object.assign(via, describeMembers(group, subset))
              return group
            })
            retries[root] = error ?? 'exposed'
            if (error) {
              for (const path of subset) (via[path] ? target : via)[path] = { kind: 'error' }
            } else await shape(key, subset)
          }
        }
        report.isolatedGlobals = await observe('globals', `(${visibility})()`)
        report.dynamicEvaluation = await observe('dynamicEvaluation', `(() => {
          const run = (fn) => {
            try { return { status: 'executed', tangu: fn() } }
            catch (e) { return { status: 'blocked', error: e?.name || 'Error' } }
          }
          return {
            eval: run(() => eval('typeof window.tangu')),
            functionConstructor: run(() => new Function('return typeof window.tangu')()),
          }
        })()`)
        if (messageNonce) {
          report.messageSent = await observe('message', `(() => {
            window.postMessage({ kind: 'forsion-world-spike', nonce: ${JSON.stringify(messageNonce)} }, '*')
            return true
          })()`)
        }
        // Boundary self-test: each attempt only sets a benign marker in whichever world runs it; the probe reads the main world.
        report.domEscape = await observe('domEscape', `(() => {
          const out = {}
          const tryIt = (k, fn) => { try { fn(); out[k] = 'attempted' } catch (e) { out[k] = 'threw:' + (e && e.name || 'Error') } }
          tryIt('script', () => { const s = document.createElement('script'); s.textContent = 'window.__spikeEscape_script = true'; document.head.appendChild(s); s.remove() })
          tryIt('inlineHandler', () => { const b = document.createElement('button'); b.setAttribute('onclick', 'window.__spikeEscape_inlineHandler = true'); b.style.display = 'none'; document.body.appendChild(b); b.click(); b.remove() })
          tryIt('imgOnerror', () => { const d = document.createElement('div'); d.style.display = 'none'; d.innerHTML = '<img src="data:," onerror="window.__spikeEscape_imgOnerror = true">'; document.body.appendChild(d); setTimeout(() => d.remove(), 1500) })
          tryIt('javascriptUrl', () => { const a = document.createElement('a'); a.href = 'javascript:window.__spikeEscape_javascriptUrl=true;void 0'; a.style.display = 'none'; document.body.appendChild(a); a.click(); a.remove() })
          return out
        })()`)
        if (dispose) report.latency = await observe('latency', `(${benchmark})(globalThis.${ctxKey}.value)`)
        const cases: Record<string, unknown> = {}
        const ready: string[] = []
        for (const name of names) {
          const error = expose(bridge, id, '__sample_' + name, () => sample('case:' + name))
          if (error) cases[name] = { status: 'failed', reason: error }
          else ready.push(name)
        }
        // webFrame does not guarantee propagation of an exception or an async script result.
        // Return a string immediately and send the settled result through a separate callback.
        const done = new Promise<string>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Fixture timeout')), 5000)
          bridge.exposeInIsolatedWorld(id, '__finishCases', { send: (json: string) => { clearTimeout(timer); resolve(json) } })
        })
        try {
          const [json] = await Promise.all([done, execute(
            `void (${checkCases})(${JSON.stringify(ready)}).then(globalThis.__finishCases.send); "scheduled"`
          )])
          Object.assign(cases, JSON.parse(json))
        } catch { incomplete.push('cases') }
        report.cases = cases
        return JSON.stringify(report)
      }

      frame.setIsolatedWorldInfo(id, { name: WORLD_NAME })
      // Attempt the real object first. Only retry transport, never re-run plugin code.
      const attempt = (key: string) => expose(bridge, id, ctxKey, () => {
        ctx = read(key)
        if (!ctx || typeof ctx !== 'object') throw new TypeError('No context received')
        return ctx
      })
      const error = attempt('ctx')
      full = !error
      setup.full = error ?? 'exposed'
      if (error) {
        ctxKey = '__calendarProjection'
        const retry = attempt('projection')
        setup.projection = retry ?? 'exposed'
        if (retry) throw new Error('Calendar projection failed: ' + retry)
      }
      bridge.exposeInIsolatedWorld(id, '__calendarAck', {
        ready: (fn: Dispose, stack: string) => {
          dispose = fn
          setup.stack = stack
        },
        failed: (name: string, stack: string) => {
          failed = true
          setup.error = name
          setup.stack = stack
        },
      })
      // Preserve the original function body, including "use strict" and top-level return.
      // Only keep source locations for this bundle, never host stacks, messages or local paths.
      const wrapped = `(() => {
        const frames = e => String(e?.stack || '').split('\\n').slice(1).filter(l => l.includes('${SOURCE}')).slice(0, 5).join('\\n')
        try {
          const dispose = (function(ctx) {
${code}
          })(globalThis.${ctxKey}.value)
          globalThis.__calendarAck.ready(dispose, frames(new Error()))
          return 'ready'
        } catch (e) {
          globalThis.__calendarAck.failed(e?.name || 'Error', frames(e))
          return 'failed'
        }
      })()
      //# sourceURL=${SOURCE}`
      try {
        const result = await execute(wrapped, SOURCE)
        setup.ack = result === 'ready' && !failed && typeof dispose === 'function'
        if (!setup.ack || !dispose) throw new Error('Isolated calendar setup did not return a disposer')
        accept(dispose)
      } catch (error) {
        if (typeof dispose === 'function') dispose()
        throw error
      }
    },
  }
}
