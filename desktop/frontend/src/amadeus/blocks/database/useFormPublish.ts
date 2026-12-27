/** 一张表单视图现在的发布状态。编辑页的状态条用它;题目清单、填空和条件被不认识它们的客户端丢掉时,也靠它带回来的 keep 补。
 *
 *  「不会发布过」(none)和「不知道」(unknown)要分开:清单丢了又不知道发布过没有,就不能让改,
 *  按表推出来的清单可能带着后来加的列,写回去就成了公开的题目。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { usePageStore } from '@amadeus/store/pageStore'
import { vaultKindOf } from '@amadeus/store/vaultKind'
import { useShareTarget } from '../../../stores/shareTarget'
import { useSyncMode } from '../../../sync/v2/mode'
import type { FormKeep } from '@amadeus-shared/db/formView'
import type { AmadeusViewPublish } from '../../../types'

export type FormPublish =
  | { kind: 'none' }      // 没有云端那份,或服务端没有这个功能:不会发布过
  | { kind: 'unknown' }   // 别人共享来的表,只有主人查得到
  | { kind: 'loading' }
  | { kind: 'failed'; retry: () => void }
  /** here = 在这里就能开分享卡发布;否则要去网页版。 */
  | { kind: 'ok'; live: AmadeusViewPublish | null; here: boolean }

/** 服务端替发布过的问卷留的那份设置。编辑和填写都拿它过一遍 withKeep,两边看到的才是同一份问卷。 */
export const keptOf = (p: FormPublish): FormKeep | undefined => (p.kind === 'ok' ? p.live?.keep ?? undefined : undefined)
/** 还没读到、这会儿也没读成:表里缺的设置可能是丢了,别当成没设过往下写。 */
export const isUnread = (p: FormPublish): boolean => p.kind === 'loading' || p.kind === 'failed'

const FOCUS_GAP_MS = 15_000
const fileOf = (p: string): string => p.normalize('NFC').split('/').pop()!

/** dbPath 传 null = 不查(只读、内存表、临时视图)。hasFields 从有变没有时重查一次。 */
export function useFormPublish(dbPath: string | null, viewId: string, hasFields: boolean): FormPublish {
  const { target } = useShareTarget(dbPath ?? '')
  const shared = usePageStore((s) => vaultKindOf(s) === 'shared')
  // 桌面上查不准这张表在云端哪里时(没同步、停着、组件太旧),仍可能有发布出去的链接:按视图编号查(按账号查,不分库)
  const byView = usePageStore((s) => !!s.onlineVault || vaultKindOf(s) === 'local')
  const blind = useSyncMode((s) => ['full', 'unknown', 'unreadable'].includes(s.mode))
  const online = usePageStore((s) => !!s.onlineVault)
  const collab = window.amadeusCollab
  const path = target.kind === 'ready' ? target.path : '', api = target.kind === 'ready' ? target.api : null
  const ask = !collab || dbPath === null ? null : api ? 'path' : target.kind === 'checking' ? 'wait' : byView && (online || blind) && collab.publishesOfView ? 'view' : null
  const key = JSON.stringify([ask, target.kind === 'ready' ? target.vaultId : null, path, viewId, hasFields])
  const [state, setState] = useState<{ key: string; value: FormPublish }>({ key, value: { kind: 'loading' } })
  const seq = useRef(0)
  const load = useCallback((): void => {
    const mine = ++seq.current
    const put = (value: FormPublish): void => { if (mine === seq.current) setState({ key, value }) }
    const work: Promise<AmadeusViewPublish[]> = ask === 'path' ? api!.viewPublishes!(path).then((r) => r.publishes)
      : collab!.publishesOfView!(viewId).then((all) => all.filter((p) => fileOf(p.path) === fileOf(dbPath!)))
    work.then(
      (all) => put({ kind: 'ok', here: ask === 'path' || online || !(target.kind === 'stopped' && ['remote', 'outdated'].includes(target.why)), live: all.find((p) => p.viewId === viewId && p.kind === 'form') ?? null }),
      (e: { status?: number; message?: string }) => {
        const code = String(e?.status ?? /\[(\d{3})\]/.exec(String(e?.message ?? ''))?.[1] ?? '')
        // 老服务端没有这个接口、没登录:当作没发布过,别拦着编辑
        if (['404', '401'].includes(code) || /unknown collab fn/.test(String(e?.message ?? ''))) { put({ kind: 'none' }); return }
        // 之前读到过就留着上次的,不闪成「没读到」
        if (mine === seq.current) setState((s) => (s.key === key && s.value.kind === 'ok' ? s : { key, value: { kind: 'failed', retry: () => { setState({ key, value: { kind: 'loading' } }); load() } } }))
      },
    )
  }, [key, api]) // eslint-disable-line react-hooks/exhaustive-deps -- key 就是全部输入
  const on = ask === 'view' || (ask === 'path' && !!api?.viewPublishes)
  useEffect(() => {
    if (!on) return
    load()
    let last = Date.now()
    const changed = (): void => load()
    const focus = (): void => { if (Date.now() - last > FOCUS_GAP_MS) { last = Date.now(); load() } }
    window.addEventListener('amadeus:shares-changed', changed)
    window.addEventListener('focus', focus)
    return () => { seq.current++; window.removeEventListener('amadeus:shares-changed', changed); window.removeEventListener('focus', focus) }
  }, [on, load])
  if (dbPath !== null && shared) return { kind: 'unknown' }
  if (ask === 'wait') return { kind: 'loading' }
  return !on ? { kind: 'none' } : state.key === key ? state.value : { kind: 'loading' }
}
