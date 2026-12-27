/**
 * 设置 › 同步里,一个库下面等用户定的文件(status 的 review.decide,Extend 带 decideV1 才画):
 * 移走了 / 本机找不到了 / 云端没有了 / 旧名字被一篇没同步过的内容占了。
 *
 * 规矩:
 *   - 每个按钮旁边写明云端会怎样、这台会怎样。会删东西的动作一次超过 CONFIRM_OVER 个,在原处再问一次,焦点停在「取消」。
 *   - 名单展开了却没取全(在取 / 读不出 / 变了),这一块不给按钮:不凭一个数字让人决定。
 *   - decide:apply 回 ok 只代表收下了。进度看那一批的 working,做完看 results,没成的留在原处(failed)。
 *   - token 对不上时引擎一个都不动;这里刷新名单请用户再看一眼,不拿新 token 自动重发。
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, FileText, Folder, Search } from 'lucide-react'
import { useI18n } from '../../i18n'
import { refreshVaultSync } from '../vaultSyncStore'
import { vaultSync } from './client'
import { syncErrorText } from './errors'
import type { DecideAction, DecideItem, DecideResult, DecideSet, DecideTarget, DecideView, MissingBlock, MovedGroup, Newcomer } from './types'
import '../../components/syncSettingsMessages'

const setsOf = (d: DecideView | null): DecideSet[] => (d ? [...d.moved.flatMap((g) => [g.sure, g.maybe]), d.missing, d.cloudGone].filter((s): s is DecideSet => !!s) : [])

type T = ReturnType<typeof useI18n>['t']

/** 一次删得比这多,再问一次。 */
export const CONFIRM_OVER = 20
/** 移动超过这么多处,后面的收成一行。 */
const GROUPS_SHOWN = 3
const PAGE = 1000
const SENT_WAIT_MS = 15_000
const DELETES: ReadonlySet<DecideAction> = new Set(['keepLocal', 'deleteCloud', 'deleteLocal'])

/** 给人看的位置:页面不带 .md,文件夹带 /。 */
export function placeText(path: string, kind: MovedGroup['kind']): string {
  return kind === 'folder' ? `${path.replace(/\/+$/, '')}/` : kind === 'page' ? path.replace(/\.md$/i, '') : path
}

/** 名单里去掉的公共前缀(页面的内容在同名 .fd/ 里)。 */
const listRoot = (g: MovedGroup): string =>
  g.kind === 'folder' ? `${g.from.replace(/\/+$/, '')}/` : g.kind === 'page' ? `${g.from.replace(/\.md$/i, '')}.fd/` : ''

export interface ListFolder { name: string; files: DecideItem[] }
/** 按第一层文件夹收拢;不在文件夹里的单独一组(name 为空)。 */
export function groupItems(items: DecideItem[], root: string): ListFolder[] {
  const map = new Map<string, DecideItem[]>()
  for (const it of items) {
    const rel = relOf(it.path, root), cut = rel.indexOf('/')
    const name = cut < 0 ? '' : rel.slice(0, cut)
    const list = map.get(name)
    if (list) list.push(it)
    else map.set(name, [it])
  }
  return [...map].map(([name, files]) => ({ name, files })).sort((a, b) => (a.name === '' ? 1 : b.name === '' ? -1 : a.name.localeCompare(b.name)))
}
const relOf = (path: string, root: string): string => (root && path.startsWith(root) ? path.slice(root.length) : path)

type Batch = { target: DecideTarget; set: Pick<DecideSet, 'token'> & { occupied?: number } }
type ListState = { state: 'loading' } | { state: 'ready'; items: DecideItem[] } | { state: 'failed'; error: string }

/** 取全几批名单。取一半变了 / 断了 = 整份不要。 */
export async function loadAll(bindingId: string, batches: Batch[], stop: () => boolean = () => false): Promise<{ ok: true; items: DecideItem[] } | { ok: false; error: string }> {
  const out: DecideItem[] = []
  for (const b of batches) {
    let offset = 0, got = 0
    for (;;) {
      const r = await vaultSync.decideList({ bindingId, target: b.target, token: b.set.token, offset, limit: PAGE })
      if (stop()) return { ok: false, error: 'cancelled' }
      if (!r.ok) return { ok: false, error: r.error }
      const { items, next, total } = r.value
      if (!Array.isArray(items)) return { ok: false, error: 'invalid_reply' }
      out.push(...items)
      got += items.length
      if (next === null) { if (got !== total) return { ok: false, error: 'incomplete' }; break }
      if (typeof next !== 'number' || next <= offset) return { ok: false, error: 'invalid_reply' }
      offset = next
    }
  }
  return { ok: true, items: out }
}

type Effect = { who: string; text: string; hot?: boolean }
function Effects({ list }: { list: Effect[] }) {
  return <div className="ssync-dc-fx">{list.map((e) => <span key={e.who}><em>{e.who}</em>{e.hot ? <span className="ssync-dc-hot">{e.text}</span> : e.text}</span>)}</div>
}

function Option({ title, effects, note, off, children }: { title: string; effects?: Effect[]; note?: string; off?: boolean; children: ReactNode }) {
  return (
    <div className="ssync-dc-opt" data-off={off || undefined}>
      <div><b>{title}</b>{effects && <Effects list={effects} />}{note && <div className="ssync-dc-why">{note}</div>}</div>
      {children}
    </div>
  )
}

function FileRows({ items, root = '' }: { items: DecideItem[]; root?: string }) {
  const { t } = useI18n()
  return <>{items.map((it) => (
    <div key={it.path} className="ssync-dc-row" title={it.to ? `${it.path} → ${it.to}` : it.path}>
      <FileText size={13} aria-hidden="true" /><span className="ssync-dc-name">{relOf(it.path, root)}</span>
      {it.occupied && <span className="ssync-dc-occ">{t('ssync.dc.occupied')}</span>}
    </div>
  ))}</>
}

function FullList({ list, root, onRetry }: { list: ListState; root: string; onRetry: () => void }) {
  const { t } = useI18n()
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const items = list.state === 'ready' ? list.items : null
  const folders = useMemo(() => (items ? groupItems(items, root) : []), [items, root])
  if (list.state === 'loading') return <div className="ssync-dc-why ssync-dc-files" role="status">{t('ssync.dc.listLoading')}</div>
  if (list.state === 'failed') return (
    <div className="ssync-dc-files" role="alert"><span className="ssync-dc-why">{t(list.error === 'list_changed' ? 'ssync.dc.err.changed' : 'ssync.dc.listFailed')}</span>{' '}
      <button type="button" className="ssync-link" onClick={onRetry}>{t('ssync.retry')}</button></div>
  )
  const want = q.trim().toLowerCase()
  const hits = want ? list.items.filter((it) => it.path.toLowerCase().includes(want)) : null
  return (
    <div className="ssync-dc-in">
      <label className="ssync-dc-find">
        <Search size={13} aria-hidden="true" />
        <input type="text" value={q} placeholder={t('ssync.dc.find', { n: list.items.length })} aria-label={t('ssync.dc.find', { n: list.items.length })} onChange={(e) => setQ(e.target.value)} />
      </label>
      <div className="ssync-dc-list" data-ssync-dc-list="">
        {hits ? (hits.length ? <FileRows items={hits} root={root} /> : <div className="ssync-dc-why">{t('ssync.dc.noHit')}</div>)
          : folders.map((f) => (f.name === '' ? <FileRows key="" items={f.files} root={root} /> : (
            <div key={f.name}>
              <button type="button" className="ssync-dc-row ssync-dc-folder" aria-expanded={open.has(f.name)}
                onClick={() => setOpen((s) => { const n = new Set(s); if (!n.delete(f.name)) n.add(f.name); return n })}>
                {open.has(f.name) ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                <Folder size={13} aria-hidden="true" /><span className="ssync-dc-name">{f.name}</span><span className="ssync-dc-n">{f.files.length}</span>
              </button>
              {open.has(f.name) && <div className="ssync-dc-sub-rows"><FileRows items={f.files} root={`${root}${f.name}/`} /></div>}
            </div>
          )))}
      </div>
    </div>
  )
}

/** 一个库这一段共用的东西,往下传。 */
interface Ctx {
  t: T
  bindingId: string
  /** 去处是网盘或本地文件夹 */
  remote: boolean
  busy: boolean
  /** 刚发出去、状态里还没看到动静的那一批(token):按钮先不给,免得同一个决定发两次 */
  sent: string | null
  apply: (target: DecideTarget, action: DecideAction, set: { token: string; count: number }) => void
}
/** 「云端」那几种写法({cloud} 句中、{inCloud} 带介词、{Cloud} 单独一个标签):网盘和本地文件夹换成「那边」。t 已经带上它们。 */
const placed = (t: T, remote: boolean): T => {
  const p = remote ? 'there' : 'cloud'
  const vars = { cloud: t(`ssync.dc.${p}`), inCloud: t(`ssync.dc.${p}.in`), InCloud: t(`ssync.dc.${p}.In`), Cloud: t(`ssync.dc.${p}.label`) }
  return ((key, v) => t(key, { ...vars, ...v })) as T
}

/** 展开的名单。batches 里任何一份变了就重取。 */
function useList(bindingId: string, batches: Batch[]): { shown: boolean; open: boolean; toggle: () => void; list: ListState; retry: () => void; blocked: boolean } {
  const [open, setOpen] = useState(false)
  const [held, setHeld] = useState<{ key: string; list: ListState }>({ key: '', list: { state: 'loading' } })
  const [n, setN] = useState(0)
  const key = batches.map((b) => `${b.set.token} ${b.set.occupied ?? ''}`).join('\n') // 原位置被占的个数变了不换 token,名单里的标记要跟着换
  // 按 token 认:换了 token 的那一次渲染就不再拿旧名单,按钮跟着灰掉
  const list: ListState = held.key === key ? held.list : { state: 'loading' }
  const ref = useRef(batches)
  ref.current = batches
  useEffect(() => {
    if (!open) return
    let gone = false
    setHeld({ key, list: { state: 'loading' } })
    void loadAll(bindingId, ref.current, () => gone).then((r) => {
      if (gone) return
      setHeld({ key, list: r.ok ? { state: 'ready', items: r.items } : { state: 'failed', error: r.error } })
      if (!r.ok && r.error === 'list_changed') refreshVaultSync()
    })
    return () => { gone = true }
  }, [open, key, bindingId, n])
  // 没读出来的名单收起后也还算没读出来:原因留在那儿,按钮不放开
  const failed = list.state === 'failed'
  return { shown: open || failed, open, toggle: () => setOpen((v) => !v), list, retry: () => { setOpen(true); setN((v) => v + 1) }, blocked: failed || (open && list.state !== 'ready') }
}

function ListLink({ l, title }: { l: ReturnType<typeof useList>; title: string }) {
  const { t } = useI18n()
  return <button type="button" className="ssync-link" aria-expanded={l.open} aria-label={`${t(l.open ? 'ssync.dc.hideList' : 'ssync.dc.showList')} · ${title}`} onClick={l.toggle}>{t(l.open ? 'ssync.dc.hideList' : 'ssync.dc.showList')}</button>
}

/** 正在做 / 上次没成的。 */
function SetState({ c, set }: { c: Ctx; set: DecideSet }) {
  const w = set.working, f = set.failed
  return (
    <>
      {w && (
        <div className="ssync-dc-work" role="status" data-ssync-dc-working={w.action}>
          <span>{c.t(`ssync.dc.doing.${w.action}`, { done: w.done, total: w.total })}</span>
          <div className="ssync-dc-bar"><span style={{ '--dc-p': w.total ? Math.min(1, w.done / w.total) : 0 } as CSSProperties} /></div>
        </div>
      )}
      {!w && !!f?.count && (
        <div className="ssync-dc-fail" role="alert">
          <span>{c.t('ssync.dc.failed', { n: f.count })}</span>
          {f.items.map((i) => <div key={i.path} title={i.path}>{i.path}<span className="ssync-dc-why"> · {c.t(`ssync.dc.code.${CODES.has(i.code) ? i.code : 'failed'}`)}</span></div>)}
          {f.count > f.items.length && <div className="ssync-dc-why">{c.t('ssync.dc.more', { n: f.count - f.items.length })}</div>}
        </div>
      )}
    </>
  )
}
const CODES = new Set(['occupied', 'changed', 'target_taken', 'rejected', 'failed'])

/** 按钮:直接做,或者会删很多时先换成确认。ask 只对当时那份名单有效(token、个数变了就收起)。 */
type Ask = { action: DecideAction; token: string; count: number }
function useAsk(c: Ctx, target: DecideTarget, set: DecideSet | null) {
  const [ask, setAsk] = useState<Ask | null>(null)
  const box = useRef<Element | null>(null)
  const live = ask && set && ask.token === set.token && ask.count === set.count && !set.working ? ask : null
  const act = (action: DecideAction): void => {
    if (!set) return
    box.current = document.activeElement?.closest('.ssync-dc-box') ?? null
    if (DELETES.has(action) && set.count > CONFIRM_OVER) setAsk({ action, token: set.token, count: set.count })
    else c.apply(target, action, set)
  }
  const cancel = (): void => {
    const from = ask?.action
    setAsk(null)
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-ssync-dc-act="${from}"]`)?.focus())
  }
  return { ask: live, act, cancel, go: () => { if (live) { setAsk(null); c.apply(target, live.action, live) } } }
}

function Confirm({ c, ask, detail, disabled, onCancel, onGo }: { c: Ctx; ask: Ask; detail: string; disabled: boolean; onCancel: () => void; onGo: () => void }) {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => { ref.current?.focus() }, [])
  const local = ask.action === 'deleteLocal'
  return (
    <div className="ssync-dc-ask ssync-dc-in" role="group" aria-label={c.t(local ? 'ssync.dc.askLocal' : 'ssync.dc.askCloud', { n: ask.count })} data-ssync-dc-ask={ask.action}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel() } }}>
      <b>{c.t(local ? 'ssync.dc.askLocal' : 'ssync.dc.askCloud', { n: ask.count })}</b>
      <div>{detail}</div>
      <div className="ssync-dc-acts">
        <button ref={ref} type="button" className="btn sm" onClick={onCancel}>{c.t('ssync.dc.cancel')}</button>
        <button type="button" className="btn danger sm" disabled={disabled} onClick={onGo}>{c.t(local ? 'ssync.dc.askLocalGo' : 'ssync.dc.askCloudGo', { n: ask.count })}</button>
      </div>
    </div>
  )
}

const isParked = (s: DecideSet | null): boolean => !!s && s.count > 0 && s.aside >= s.count && !s.working && !s.failed?.count

function Parked({ c, title, note, onReopen }: { c: Ctx; title: string; note?: string; onReopen: () => void }) {
  return (
    <div className="ssync-dc-parked" data-ssync-dc-parked="">
      <div><b>{title}</b>{note && <div className="ssync-dc-why">{note}</div>}</div>
      <button type="button" className="btn sm" onClick={onReopen}>{c.t('ssync.dc.reopen')}</button>
    </div>
  )
}

function Moved({ c, g }: { c: Ctx; g: MovedGroup }) {
  const { t } = c, Cloud = t('ssync.dc.label'), here = t('ssync.dc.here')
  const [reopened, setReopened] = useState(false)
  const sureT: DecideTarget = { block: 'moved', groupId: g.id, set: 'sure' }, maybeT: DecideTarget = { block: 'moved', groupId: g.id, set: 'maybe' }
  const l = useList(c.bindingId, [...(g.sure ? [{ target: sureT, set: g.sure }] : []), ...(g.maybe ? [{ target: maybeT, set: g.maybe }] : [])])
  const sureAsk = useAsk(c, sureT, g.sure)
  const { sure, maybe } = g
  const total = (sure?.count ?? 0) + (maybe?.count ?? 0)
  const from = placeText(g.from, g.kind), to = placeText(g.to, g.kind)
  const sets = [sure, maybe].filter((s): s is DecideSet => !!s)
  if (!reopened && sets.length && sets.every(isParked)) {
    return <div className="ssync-dc-box" data-ssync-dc="moved"><Parked c={c} title={t('ssync.dc.movedParked', { n: total })} note={t('ssync.dc.movedParkedWhy', { from, to })} onReopen={() => setReopened(true)} /></div>
  }
  const offFor = (s: DecideSet): boolean => c.busy || l.blocked || c.sent === s.token
  const blocked = g.follow.ok ? null : t(`ssync.dc.block.${g.follow.reason}`)
  const adds = g.follow.ok && g.follow.alsoAdds > 0 ? t('ssync.dc.alsoAdds', { n: g.follow.alsoAdds }) : undefined
  const parkedPart = (s: DecideSet): boolean => !reopened && isParked(s)
  return (
    <div className="ssync-dc-box" data-ssync-dc="moved" data-group={g.id}>
      <div className="ssync-dc-head"><b>{t(total === 1 ? 'ssync.dc.moved.one' : 'ssync.dc.moved', { n: total })}</b><span className="ssync-grow" />{total > 1 && <ListLink l={l} title={from} />}</div>
      <div className="ssync-dc-path"><span>{from}</span><i>→</i><span>{to}</span></div>
      <div className="ssync-dc-why">{t(g.follow.ok && g.follow.scope !== 'same' ? 'ssync.dc.movedWhyOut' : 'ssync.dc.movedWhy')}</div>
      {l.shown && <FullList list={l.list} root={listRoot(g)} onRetry={l.retry} />}
      {sure && (
        <div className="ssync-dc-opts">
          {(maybe || sure.aside > 0) && <div className="ssync-dc-why ssync-dc-count">{maybe ? t('ssync.dc.sure', { n: sure.count }) : ''}{sure.aside > 0 && sure.aside < sure.count ? ` ${t('ssync.dc.someAside', { n: sure.aside })}` : ''}</div>}
          <SetState c={c} set={sure} />
          {sure.working ? null : parkedPart(sure) ? <Parked c={c} title={t('ssync.dc.partParked', { n: sure.count })} onReopen={() => setReopened(true)} />
            : sureAsk.ask ? <Confirm c={c} ask={sureAsk.ask} detail={t('ssync.dc.askKeepWhy', { to })} disabled={offFor(sure)} onCancel={sureAsk.cancel} onGo={sureAsk.go} />
              : (
                <>
                  <Option title={t('ssync.dc.follow')} off={!!blocked} note={blocked ?? adds}
                    effects={blocked ? undefined : [{ who: Cloud, text: t('ssync.dc.followCloud') }, { who: here, text: t('ssync.dc.same') }]}>
                    <button type="button" className="btn primary sm" disabled={offFor(sure) || !!blocked} data-ssync-dc-act="follow" onClick={() => sureAsk.act('follow')}>{t('ssync.dc.followGo')}</button>
                  </Option>
                  <LaterOption c={c} set={sure} off={offFor(sure)} onLater={() => { setReopened(false); sureAsk.act('later') }} />
                  <Option title={t('ssync.dc.keep')} effects={[{ who: Cloud, text: t('ssync.dc.deletes', { n: sure.count }), hot: true }, { who: here, text: t('ssync.dc.keepHere') }]}>
                    <button type="button" className="btn danger sm" disabled={offFor(sure)} data-ssync-dc-act="keepLocal" onClick={() => sureAsk.act('keepLocal')}>{t('ssync.dc.deleteCloud')}</button>
                  </Option>
                </>
              )}
        </div>
      )}
      {maybe && !sureAsk.ask && (
        <div className="ssync-dc-sub" data-ssync-dc-maybe="">
          {parkedPart(maybe) ? <Parked c={c} title={t('ssync.dc.partParked', { n: maybe.count })} onReopen={() => setReopened(true)} /> : (
            <>
              <b>{t(sure ? 'ssync.dc.maybeMore' : 'ssync.dc.maybe', { n: maybe.count })}</b>
              <div className="ssync-dc-why">{t('ssync.dc.maybeWhy')}</div>
              <div className="ssync-dc-files"><FileRows items={maybe.sample} root={listRoot(g)} />{maybe.count > maybe.sample.length && <div className="ssync-dc-why">{t('ssync.dc.more', { n: maybe.count - maybe.sample.length })}</div>}</div>
              <SetState c={c} set={maybe} />
              {!maybe.working && (
                <>
                  <div className="ssync-dc-why">{blocked ?? t('ssync.dc.maybeFx')}{!blocked && adds ? ` ${adds}` : ''}</div>
                  <div className="ssync-dc-acts">
                    <button type="button" className="btn sm" disabled={offFor(maybe) || !!blocked} data-ssync-dc-act="same" onClick={() => c.apply(maybeT, 'follow', maybe)}>{t('ssync.dc.maybeSame')}</button>
                    <button type="button" className="btn sm" disabled={offFor(maybe)} data-ssync-dc-act="notSame" onClick={() => c.apply(maybeT, 'notSame', maybe)}>{t('ssync.dc.maybeNot')}</button>
                    {!isParked(maybe) && <button type="button" className="btn sm" disabled={offFor(maybe)} onClick={() => { setReopened(false); c.apply(maybeT, 'later', maybe) }}>{t('ssync.dc.later')}</button>}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

function LaterOption({ c, set, off, onLater }: { c: Ctx; set: DecideSet; off: boolean; onLater: () => void }) {
  if (isParked(set)) return null
  return (
    <Option title={c.t('ssync.dc.later')} effects={[{ who: c.t('ssync.dc.both'), text: c.t('ssync.dc.laterFx') }]}>
      <button type="button" className="btn sm" disabled={off} data-ssync-dc-act="later" onClick={onLater}>{c.t('ssync.dc.later')}</button>
    </Option>
  )
}

/** 「本机找不到了」和「云端没有了」:同一个骨架,各自两个动作。 */
function Lost({ c, side, set, onUnlatch }: { c: Ctx; side: 'missing' | 'cloudGone'; set: DecideSet | MissingBlock; onUnlatch: (() => void) | null }) {
  const { t } = c, Cloud = t('ssync.dc.label'), here = t('ssync.dc.here')
  const [reopened, setReopened] = useState(false)
  const target: DecideTarget = { block: side }
  const l = useList(c.bindingId, [{ target, set }])
  const q = useAsk(c, target, set)
  const missing = side === 'missing' ? (set as MissingBlock) : null
  if (!set.count) {
    // 名单空了、删除保护还闩着:没有东西可决定,只剩解开
    return missing?.latched && onUnlatch ? (
      <div className="ssync-dc-box" data-ssync-dc="latched">
        <div className="ssync-dc-parked"><div><b>{t('ssync.dc.latched')}</b><div className="ssync-dc-why">{t('ssync.dc.latchedWhy')}</div></div>
          <button type="button" className="btn sm" disabled={c.busy} onClick={onUnlatch}>{t('ssync.dc.unlatch')}</button></div>
      </div>
    ) : null
  }
  const title = t(`${missing ? 'ssync.dc.missing' : 'ssync.dc.gone'}${set.count === 1 ? '.one' : ''}`, { n: set.count })
  const latchNote = missing?.latched ? t('ssync.dc.latchNote') : undefined
  if (!reopened && isParked(set)) {
    return <div className="ssync-dc-box" data-ssync-dc={side}><Parked c={c} title={t(missing ? 'ssync.dc.missingParked' : 'ssync.dc.goneParked', { n: set.count })} note={latchNote} onReopen={() => setReopened(true)} /></div>
  }
  const off = c.busy || l.blocked || c.sent === set.token
  const back = missing ? Math.max(0, set.count - missing.occupied) : 0
  const later = <LaterOption c={c} set={set} off={off} onLater={() => { setReopened(false); q.act('later') }} />
  const gone = t(c.remote ? 'ssync.dc.noUndoThere' : 'ssync.dc.noUndo')
  return (
    <div className="ssync-dc-box" data-ssync-dc={side}>
      <div className="ssync-dc-head"><b>{title}</b><span className="ssync-grow" />{set.count > set.sample.length && <ListLink l={l} title={title} />}</div>
      <div className="ssync-dc-why">{t(missing ? 'ssync.dc.missingWhy' : 'ssync.dc.goneWhy')}{set.aside > 0 && set.aside < set.count ? ` ${t('ssync.dc.someAside', { n: set.aside })}` : ''}</div>
      {l.shown && set.count > set.sample.length ? <FullList list={l.list} root="" onRetry={l.retry} />
        : <div className="ssync-dc-files"><FileRows items={set.sample} />{set.count > set.sample.length && <div className="ssync-dc-why">{t('ssync.dc.more', { n: set.count - set.sample.length })}</div>}</div>}
      <div className="ssync-dc-opts">
        <SetState c={c} set={set} />
        {set.working ? null : q.ask ? <Confirm c={c} ask={q.ask} detail={missing ? gone : t('ssync.dc.askLocalWhy')} disabled={off} onCancel={q.cancel} onGo={q.go} />
          : missing ? (
            <>
              <Option title={t('ssync.dc.back')} off={!back} note={!back ? t('ssync.dc.backBlocked') : missing.occupied ? t('ssync.dc.backSome', { n: missing.occupied }) : undefined}
                effects={back ? [{ who: Cloud, text: t('ssync.dc.same') }, { who: here, text: t('ssync.dc.backHere') }] : undefined}>
                <button type="button" className="btn sm" disabled={off || !back} data-ssync-dc-act="bringBack" onClick={() => q.act('bringBack')}>{t('ssync.dc.backGo', { n: back || set.count })}</button>
              </Option>
              {later}
              <Option title={t('ssync.dc.alsoCloud')} note={gone} effects={[{ who: Cloud, text: t('ssync.dc.deletes', { n: set.count }), hot: true }, { who: here, text: t('ssync.dc.same') }]}>
                <button type="button" className="btn danger sm" disabled={off} data-ssync-dc-act="deleteCloud" onClick={() => q.act('deleteCloud')}>{t('ssync.dc.deleteCloud')}</button>
              </Option>
            </>
          ) : (
            <>
              <Option title={t('ssync.dc.put')} effects={[{ who: Cloud, text: t('ssync.dc.putCloud') }, { who: here, text: t('ssync.dc.same') }]}>
                <button type="button" className="btn sm" disabled={off} data-ssync-dc-act="reupload" onClick={() => q.act('reupload')}>{t('ssync.dc.putGo')}</button>
              </Option>
              {later}
              <Option title={t('ssync.dc.alsoHere')} effects={[{ who: Cloud, text: t('ssync.dc.same') }, { who: here, text: t('ssync.dc.toTrash', { n: set.count }), hot: true }]}>
                <button type="button" className="btn danger sm" disabled={off} data-ssync-dc-act="deleteLocal" onClick={() => q.act('deleteLocal')}>{t('ssync.dc.deleteHere')}</button>
              </Option>
            </>
          )}
      </div>
    </div>
  )
}

function NewcomerAsk({ c, n }: { c: Ctx; n: Newcomer }) {
  const { t } = c, target: DecideTarget = { block: 'newcomer', id: n.id }
  const name = placeText(n.path, n.kind)
  return (
    <div className="ssync-dc-box" data-ssync-dc="newcomer">
      <div>{t(n.kind === 'page' ? 'ssync.dc.newcomer' : 'ssync.dc.newcomer.other', { name, movedTo: placeText(n.movedTo, n.kind) })}{n.files > 1 ? ` ${t('ssync.dc.newcomerFiles', { n: n.files })}` : ''}</div>
      <div className="ssync-dc-acts">
        <button type="button" className="btn sm" disabled={c.busy} data-ssync-dc-act="sync" onClick={() => c.apply(target, 'sync', { token: n.token, count: n.files })}>{t('ssync.dc.newcomerYes')}</button>
        <button type="button" className="btn sm" disabled={c.busy} data-ssync-dc-act="skip" onClick={() => c.apply(target, 'skip', { token: n.token, count: n.files })}>{t('ssync.dc.newcomerNo')}</button>
      </div>
    </div>
  )
}

/** 做完那一句:「跟过去了 106 个，其中 4 个重新传了内容。」 */
export function resultText(r: DecideResult, remote: boolean, base: T): string {
  const t = placed(base, remote)
  const parts = [t(`ssync.dc.done.${r.action}`, { n: r.done })]
  if (r.action === 'follow' && r.reuploaded > 0) parts.push(t('ssync.dc.done.reuploaded', { n: r.reuploaded }))
  if (r.skipped > 0) parts.push(t('ssync.dc.done.skipped', { n: r.skipped }))
  if (r.failed > 0) parts.push(t('ssync.dc.done.failed', { n: r.failed }))
  return parts.join(t('ssync.dc.done.sep')) + t('ssync.dc.done.end')
}

export function applyErrorText(error: string, block: string | undefined, t: T, name: string): string {
  if (error === 'list_changed' || error === 'count_mismatch' || error === 'not_found') return t('ssync.dc.err.changed')
  if (error === 'not_available') return t(`ssync.dc.block.${block ?? 'target_unready'}`)
  if (error === 'nothing_to_do') return t('ssync.dc.backBlocked')
  if (error === 'busy') return t('ssync.dc.err.busy')
  if (error === 'first_round') return t('ssync.dc.err.firstRound')
  if (error === 'invalid') return t('ssync.dc.err.invalid')
  // 跟过去改了范围,引擎重建的那一刻:这次没记下,再点一次就行
  if (/\bcontent_sync_closed\b/.test(error)) return t('ssync.dc.err.restarting')
  return syncErrorText(error, t, name)
}

export function DecideReview({ bindingId, name, decide, waiting, remote, busy, onUnlatch, onChanged }: {
  bindingId: string
  /** 库名(报错时用) */
  name: string
  /** null = 引擎还没和云端核对完(刚启动、正在重建、断网),或这个绑定没在跑 */
  decide: DecideView | null
  /** 引擎报的等用户定的个数(decide 为 null 时只有它) */
  waiting: number
  remote: boolean
  busy: boolean
  /** 名单空而删除保护闩着时解开它;没有旧名单的 token = null */
  onUnlatch: (() => void) | null
  onChanged: () => void
}) {
  const { t } = useI18n()
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState<{ token: string; id: string; aside: number } | null>(null)
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null)
  const [mine, setMine] = useState<string | null>(null)
  const [allGroups, setAllGroups] = useState(false)
  const flight = useRef(false)
  const cur = sent ? setsOf(decide).find((s) => s.token === sent.token) : undefined
  const settled = !sent || !cur || !!cur.working || cur.aside !== sent.aside || !!decide?.results?.some((r) => r.decisionId === sent.id)
  useEffect(() => {
    if (!sent) return
    if (settled) { setSent(null); return }
    const timer = setTimeout(() => setSent(null), SENT_WAIT_MS) // 状态一直没动静:放开,重复的那次引擎会回 busy
    return () => clearTimeout(timer)
  }, [sent, settled])
  const c: Ctx = {
    t: placed(t, remote), bindingId, remote, busy: busy || sending, sent: sent && !settled ? sent.token : null,
    apply: (target, action, set) => {
      if (flight.current) return // 连点两下只发一次:按钮变灰要等下一次渲染
      flight.current = true
      setSending(true)
      setNote(null)
      void (async () => {
        try {
          const r = await vaultSync.decideApply({ bindingId, target, action, token: set.token, ...(DELETES.has(action) ? { deletes: set.count } : {}) })
          if (r.ok) {
            setMine(r.value.decisionId)
            setSent({ token: set.token, id: r.value.decisionId, aside: setsOf(decide).find((s) => s.token === set.token)?.aside ?? 0 })
            setNote(r.value.skipped > 0 ? { text: t('ssync.dc.accepted', { n: r.value.accepted, s: r.value.skipped }) } : null)
          } else setNote({ text: applyErrorText(r.error, r.detail?.followBlock, placed(t, remote), name), error: true })
          refreshVaultSync()
          onChanged()
        } finally { flight.current = false; setSending(false) }
      })()
    },
  }
  const done = mine ? decide?.results?.find((r) => r.decisionId === mine) : undefined
  const line = done ? { text: resultText(done, remote, t), error: false } : note
  const groups = decide?.moved ?? []
  const shown = allGroups || groups.length <= GROUPS_SHOWN ? groups : groups.slice(0, GROUPS_SHOWN)
  const restFiles = groups.slice(shown.length).reduce((n, g) => n + (g.sure?.count ?? 0) + (g.maybe?.count ?? 0), 0)
  return (
    <div className="ssync-dc" data-ssync-decide="">
      {!decide && waiting > 0 && <div className="ssync-note ssync-faint">{c.t('ssync.dc.notRunning', { n: waiting })}</div>}
      {shown.map((g) => <Moved key={g.id} c={c} g={g} />)}
      {groups.length > shown.length && (
        <div className="ssync-dc-box ssync-dc-parked">
          <b>{t('ssync.dc.moreGroups', { n: groups.length - shown.length, files: restFiles })}</b>
          <button type="button" className="ssync-link" onClick={() => setAllGroups(true)}>{t('ssync.dc.expand')}</button>
        </div>
      )}
      {decide && decide.movedTotal > groups.length && shown.length === groups.length && <div className="ssync-note ssync-faint">{t('ssync.dc.moreLater', { n: decide.movedTotal - groups.length })}</div>}
      {decide?.missing && <Lost c={c} side="missing" set={decide.missing} onUnlatch={onUnlatch} />}
      {decide?.cloudGone && <Lost c={c} side="cloudGone" set={decide.cloudGone} onUnlatch={null} />}
      {decide?.newcomers.map((n) => <NewcomerAsk key={n.id} c={c} n={n} />)}
      {decide && decide.newcomersTotal > decide.newcomers.length && <div className="ssync-note ssync-faint">{t('ssync.dc.moreLater', { n: decide.newcomersTotal - decide.newcomers.length })}</div>}
      {line && <div className={line.error ? 'ssync-error' : 'ssync-note'} role={line.error ? 'alert' : 'status'} data-ssync-dc-note="">{line.text}</div>}
    </div>
  )
}
