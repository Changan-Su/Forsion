/** 一张表单视图现在的发布状态。编辑页的状态条用它;题目清单被老客户端丢掉时,也靠它带回来的 keep 补。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSharePath } from '../../../stores/sharePath'
import type { AmadeusViewPublish } from '../../../types'

export type FormPublish =
  | { kind: 'none' }      // 没有云端那份,或服务端没有这个功能:发布不了
  | { kind: 'loading' }
  | { kind: 'failed'; retry: () => void }
  | { kind: 'ok'; live: AmadeusViewPublish | null }

const FOCUS_GAP_MS = 15_000

/** dbPath 传 null = 不查(只读、内存表、不是表单视图)。 */
export function useFormPublish(dbPath: string | null, viewId: string): FormPublish {
  const path = useSharePath(dbPath ?? '')
  const on = dbPath !== null && !!path && !!window.amadeusCollab?.viewPublishes
  const [state, setState] = useState<FormPublish>({ kind: 'loading' })
  const seq = useRef(0)
  const load = useCallback((): void => {
    const mine = ++seq.current
    window.amadeusCollab!.viewPublishes!(path).then(
      (r) => { if (mine === seq.current) setState({ kind: 'ok', live: r.publishes.find((p) => p.viewId === viewId && p.kind === 'form') ?? null }) },
      (e: { status?: number; message?: string }) => {
        if (mine !== seq.current) return
        // 老服务端没有这个接口:当作不能发布,别拦着编辑
        if (e?.status === 404 || /\[404\]|unknown collab fn/.test(String(e?.message ?? ''))) setState({ kind: 'none' })
        // 之前读到过就留着上次的,不闪成「没读到」
        else setState((s) => (s.kind === 'ok' ? s : { kind: 'failed', retry: () => { setState({ kind: 'loading' }); load() } }))
      },
    )
  }, [path, viewId])
  useEffect(() => {
    if (!on) return
    setState({ kind: 'loading' })
    load()
    let last = Date.now()
    const changed = (): void => load()
    const focus = (): void => { if (Date.now() - last > FOCUS_GAP_MS) { last = Date.now(); load() } }
    window.addEventListener('amadeus:shares-changed', changed)
    window.addEventListener('focus', focus)
    return () => { seq.current++; window.removeEventListener('amadeus:shares-changed', changed); window.removeEventListener('focus', focus) }
  }, [on, load])
  return on ? state : { kind: 'none' }
}
