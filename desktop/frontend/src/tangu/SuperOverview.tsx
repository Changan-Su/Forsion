import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronRight, Clock3, Pause, Play, RefreshCw, Settings2, ShieldCheck } from 'lucide-react'
import type {
  NormalAgentDef,
  SuperCenter,
  SuperCenterEdit,
  SuperPeriod,
  SuperPool,
} from '../../../../tangu-agent/src/contracts/clientTypes'
import { useApp } from '../stores/appStore'
import { useI18n } from '../i18n'
import { agentName } from '../agentName'
import { AgentAvatar } from '../components/AgentAvatar'
import { formatDateTime } from '../format/time'
import { msToDailyReset, weeklyResetTime } from '../services/accountQuota'
import { accountStorageId, onAccountStorageChanged, homeTarget, type EngineTarget } from '../services/engine/targets'
import {
  editSuperCenter,
  getSuperCenter,
  superFlags,
  onSuperChange,
  superSettings,
  type SuperSettings,
} from '../services/backendService'
import { openAgentProfile } from '../views/agentProfileNav'

export function useSuperAccount() {
  return useSyncExternalStore(onAccountStorageChanged, accountStorageId, () => null)
}

export function useSuperRoster(visible: boolean, agents: NormalAgentDef[]) {
  const account = useSuperAccount()
  const cfg = useApp((s) => s.cfg)
  const scope = useMemo(() => Symbol(), [account, cfg, visible, agents])
  const [flags, set] = useState<{ scope: symbol; active: Set<string> }>()
  useEffect(() => {
    if (!visible) return
    let id = 0
    const load = () => {
      const current = ++id
      void superFlags(homeTarget())
        .then(({ enabled }) => {
          if (current !== id) return
          const active = new Set(
            agents
              .filter((a) => !a.disabled && !a.engine && !a.standInOf && enabled.includes(a.slug))
              .map((a) => a.slug),
          )
          set({ scope, active })
        })
        .catch(() => {
          if (current === id) set(undefined)
        })
    }
    load()
    const off = onSuperChange(load)
    window.addEventListener('focus', load)
    return () => {
      id++
      off()
      window.removeEventListener('focus', load)
    }
  }, [scope, visible, agents])
  return flags?.scope === scope ? flags.active : undefined
}

type Member = SuperCenter['agents'][number]
type Change = (edit: SuperCenterEdit) => void

function PoolCard({ source, data, count }: { source: SuperPool; data: SuperCenter; count: number }) {
  const { t, locale } = useI18n()
  const q = data.balance
  const pool = q?.[source]
  if (!pool || !q) return null
  const floor = data.protection[source]
  const weekly = weeklyResetTime(q.reset)
  const axis = (key: 'daily' | 'weekly', value: SuperPeriod, reset?: number) => {
    const pct = typeof value === 'number' ? value : undefined
    const amount =
      pct === undefined
        ? t(value === null ? 'center.unknown' : 'center.unlimited')
        : pct > 0 && pct < 1
          ? '<1%'
          : pct > floor && pct < floor + 0.1
            ? '>' + floor + '%'
            : new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(pct) + '%'
    return (
      <div className="sa-axis">
        <div className="sa-flex">
          <span>
            {t(`center.${key}`)}
            {reset ? ' · ' + t('center.reset', { at: formatDateTime(reset) }) : ''}
          </span>
          <b>{amount}</b>
        </div>
        <div className="sa-track" aria-hidden="true">
          <span style={{ width: (pct ?? (value === 'unlimited' ? 100 : 0)) + '%' }} />
          {floor > 0 && <i style={{ left: floor + '%' }} />}
        </div>
      </div>
    )
  }
  const least = Math.min(...[pool.daily, pool.weekly].map((n) => (typeof n === 'number' ? n : Infinity)))
  const unknown = pool.daily === null || pool.weekly === null
  return (
    <section className="sa-pool" data-pool={source}>
      <div className="sa-flex">
        <strong>{t(`center.${source}`)}</strong>
        <small>{t(source === 'background' ? 'center.shared' : 'center.chatShared')}</small>
        <small className="sa-end">
          {t('center.count', { n: count })}
          {source === 'background' && ' · ' + t(q.autoMain ? 'center.spill' : 'center.noSpill')}
        </small>
      </div>
      <div className="sa-bars">
        {axis('daily', pool.daily, q.at + msToDailyReset(q.at))}
        {axis('weekly', pool.weekly, weekly?.getTime())}
      </div>
      <div className="sa-flex sa-note">
        <ShieldCheck size={16} />
        {floor ? t('center.threshold', { n: floor }) : t('center.unprotected')}
        {floor > 0 && (
          <span className={'sa-end' + (least <= floor || unknown ? ' sa-warn' : '')}>
            {unknown
              ? t('center.wait')
              : least <= floor
                ? t('center.reached')
                : Number.isFinite(least)
                  ? t('center.margin', {
                      n:
                        least - floor < 0.1
                          ? '<0.1'
                          : new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(least - floor),
                    })
                  : t('center.unlimited')}
          </span>
        )}
      </div>
    </section>
  )
}

function LimitForm({
  name,
  current,
  busy,
  change,
}: {
  name: SuperPool | 'total'
  current: number
  busy: boolean
  change: Change
}) {
  const { t } = useI18n()
  const token = name === 'total'
  const [draft, setDraft] = useState(String(current || (token ? 0 : 20)))
  const [on, setOn] = useState(!!current)
  const next = on || token ? Number(draft) : 0
  return (
    <form
      className="sa-flex sa-form"
      onSubmit={(e) => {
        e.preventDefault()
        change({ key: name, value: next })
      }}
    >
      <label>
        {!token && <input type="checkbox" disabled={busy} checked={on} onChange={(e) => setOn(e.target.checked)} />}
        {t(token ? 'super.total' : `center.${name}`)}
      </label>
      <label className="sa-end">
        {!token && t('center.floor')}
        <input
          name={name}
          type="number"
          required
          min={token ? 0 : 1}
          max={token ? 100000000 : 99}
          disabled={busy || (!on && !token)}
          value={draft}
          aria-label={t(token ? 'super.total' : `center.${name}`)}
          onChange={(e) => setDraft(e.target.value)}
        />
        {token ? 'Token' : '%'}
      </label>
      <button type="submit" className="btn ghost sm" disabled={busy || next === current}>
        {t('agentProfile.save')}
      </button>
    </form>
  )
}

function UsageRecords({ target, slug }: { target: EngineTarget; slug: string }) {
  const { t, locale } = useI18n()
  const [rows, set] = useState<SuperSettings['ledger']>()
  const [error, fail] = useState(false)
  useEffect(() => {
    let current = true
    void superSettings(target, slug)
      .then((v) => {
        if (current) set(v.ledger ?? [])
      })
      .catch(() => {
        if (current) fail(true)
      })
    return () => {
      current = false
    }
  }, [target, slug])
  if (error) return <p role="alert">{t('center.error')}</p>
  if (!rows?.length) return <p>{t(rows ? 'center.noRecords' : 'center.loading')}</p>
  return (
    <div className="sa-ledger">
      {rows.map((r) => (
        <div key={r.id}>
          {formatDateTime(r.at)} · {t(`super.lane.${r.lane}`)} · {r.model} ·{' '}
          {r.pending
            ? t(`super.reservation.${r.reservation || 'unknown'}`, {
                tokens: new Intl.NumberFormat(locale).format(r.tokens),
              })
            : new Intl.NumberFormat(locale).format(r.tokens) + ' Token'}
          {r.failure && ' · ' + t(`super.failure.${r.failure}`)}
          {r.expiresAt && ' · ' + t('center.release', { at: formatDateTime(r.expiresAt) })}
        </div>
      ))}
    </div>
  )
}

export function SuperOverview({ target, agents }: { target: EngineTarget; agents: NormalAgentDef[] }) {
  const { t, locale } = useI18n()
  const avatars = useApp((s) => s.agentAvatars)
  const cfg = useApp((s) => s.cfg)
  const [settings, showSettings] = useState(false)
  const [records, showRecords] = useState<string>()
  const [busy, lock] = useState(false)
  const [error, fail] = useState(false)
  const [response, set] = useState<{ cfg: typeof cfg; data: SuperCenter }>()
  const data = response?.cfg === cfg ? response?.data : undefined
  const serial = useRef(0)
  const loading = useRef(0)
  const panel = useRef<HTMLDivElement>(null)
  const saving = useRef(false)
  const lastRead = useRef<number | undefined>(undefined)
  const load = useCallback(async () => {
    if (saving.current) return
    const id = ++serial.current
    loading.current = id
    try {
      const result = await getSuperCenter(target)
      if (id !== serial.current) return
      if (!result?.scope || !result.protection || !Array.isArray(result.agents)) throw Error('Unsupported center')
      if (result.balance) lastRead.current = result.balance.at
      set({ cfg, data: result })
      fail(false)
    } catch {
      if (id === serial.current) {
        set(undefined)
        fail(true)
      }
    } finally {
      if (loading.current === id) loading.current = 0
    }
  }, [target, cfg])
  useEffect(() => {
    saving.current = false
    lastRead.current = undefined
    showRecords(undefined)
    void load()
    const off = onSuperChange(load)
    window.addEventListener('focus', load)
    return () => {
      serial.current++
      off()
      window.removeEventListener('focus', load)
    }
  }, [load])
  useEffect(() => {
    if (busy) return
    const now = Date.now()
    const deadlines =
      data?.agents.flatMap((a) => [a.wake, a.due, a.release]).filter((n): n is number => !!n && n > now) ?? []
    if (data?.balance) deadlines.push(now + msToDailyReset(now))
    const delay = Math.max(1000, Math.min(45000, ...deadlines.map((n) => n - now + 100)))
    const timer = window.setInterval(() => {
      if (!loading.current && !document.hidden && panel.current?.getClientRects().length) void load()
    }, delay)
    return () => window.clearInterval(timer)
  }, [data, load, busy])
  const change: Change = async (edit) => {
    if (!data || busy) return
    saving.current = true
    lock(true)
    const id = ++serial.current
    try {
      await editSuperCenter(target, data.scope, edit)
      if (id === serial.current) {
        saving.current = false
        await load()
      }
    } catch {
      if (id === serial.current) fail(true)
    } finally {
      saving.current = false
      lock(false)
    }
  }
  if (!data)
    return (
      <div ref={panel} className="sa-main" role="status">
        {t(error ? 'center.error' : 'center.loading')}
        {error && (
          <button type="button" className="btn" onClick={load}>
            {t('super.refresh')}
          </button>
        )}
      </div>
    )
  const number = new Intl.NumberFormat(locale).format
  const people = new Map(agents.map((a) => [a.slug, a]))
  const name = (slug: string) => {
    const a = people.get(slug)
    return a ? agentName(a) : slug
  }
  const all = data.protection.paused
  const waiting = data.agents.filter((r) => r.unconfirmed > 0)
  const count = (source: Member['source']) => data.agents.filter((r) => r.source === source).length
  const direct = count('direct')
  const money = (n: number | null) => (!data.measured ? t('center.unknown') : n === null ? '∞' : number(n))
  const limits = (
    <details className="sa-tokens">
      <summary>
        {direct ? t('center.directCount', { n: direct }) : t('center.advanced')} ·{' '}
        {t('super.budget', { hours: data.hours })}
      </summary>
      <p>{t('center.global')}</p>
      <p>{t('super.tally', { used: money(data.used), pending: money(data.pending), left: money(data.remaining) })}</p>
      {data.agents.map((a) => (
        <p key={a.slug}>
          {name(a.slug)} · {t('super.tally', { used: money(a.used), pending: money(a.pending), left: money(a.left) })}
        </p>
      ))}
      <LimitForm key={data.total} name="total" current={data.total} change={change} busy={busy} />
    </details>
  )
  const status = (r: Member) =>
    all || r.paused ? t('center.paused') : r.blocked ? t(`center.block.${r.blocked}`) : t(`super.status.${r.status}`)
  const next = (r: Member) =>
    all || r.paused
      ? t('center.manual')
      : r.blocked
        ? t('center.wait')
        : r.status === 'request'
          ? t('center.receipt')
          : r.status === 'limit'
            ? t('center.replenish')
            : ['missing', 'route', 'blocked', 'paused'].includes(r.status)
              ? t('center.review')
              : r.wake || r.due
                ? formatDateTime(r.wake || r.due!)
                : t('center.newWork')
  const toggle = (isPaused: boolean, slug?: string) => (
    <button
      className="btn ghost sm"
      type="button"
      disabled={busy || (!!slug && all)}
      onClick={() => change({ key: 'paused', slug, value: !isPaused })}
    >
      {isPaused ? <Play size={14} /> : <Pause size={14} />}
      {t(slug ? (isPaused ? 'super.resume' : 'super.pause') : isPaused ? 'center.resumeAll' : 'center.pauseAll')}
    </button>
  )
  return (
    <div ref={panel} className="sa-main" data-super-center>
      <header className="sa-flex">
        <h2>Super Agent</h2>
        <small>{t('center.local', { n: data.agents.length })}</small>
        <button
          className="btn ghost sm sa-end"
          type="button"
          aria-expanded={settings}
          onClick={() => showSettings(!settings)}
        >
          <Settings2 size={15} />
          {t('center.settings')}
        </button>
        {toggle(all)}
      </header>
      {all && (
        <p className="sa-warn" role="status">
          {t('center.stopped')}
        </p>
      )}
      {error && <p role="alert">{t('center.error')}</p>}
      {settings && (
        <section className="sa-settings">
          <strong>{t('center.protect')}</strong>
          <p>{t('center.rule')}</p>
          {(['background', 'main'] as const).map((k) => (
            <LimitForm key={k + data.protection[k]} name={k} current={data.protection[k]} change={change} busy={busy} />
          ))}
          <small>{t('center.ruleHint')}</small>
          {!direct && limits}
        </section>
      )}
      {count('unknown') > 0 && (
        <p className="sa-warn">
          {t('center.uncertain')}
          {lastRead.current && ' · ' + t('center.last', { at: formatDateTime(lastRead.current) })}
        </p>
      )}
      {(['background', 'main'] as const).map(
        (k) =>
          (count(k) > 0 || (k === 'main' && data.balance?.autoMain && count('background') > 0)) && (
            <PoolCard key={k} source={k} data={data} count={count(k)} />
          ),
      )}
      {direct > 0 && limits}
      {!data.agents.length ? (
        <p>{t('center.empty')}</p>
      ) : (
        <div className="sa-list">
          <div className="sa-row sa-labels">
            {['member', 'task', 'state', 'source', 'next', 'action'].map((key) => (
              <span key={key}>{t(`center.${key}`)}</span>
            ))}
          </div>
          {data.agents.map((r) => (
            <div className="sa-row" key={r.slug} data-member={r.slug}>
              <button type="button" className="sa-member" onClick={() => openAgentProfile(r.slug)}>
                <span className="agent-portrait small">
                  <AgentAvatar name={name(r.slug)} url={avatars[r.slug]} fill />
                </span>
                <strong>{name(r.slug)}</strong>
              </button>
              <span className="sa-task" title={r.task}>
                {r.task ||
                  (r.lane ? t(`super.lane.${r.lane}`) : t(r.slug === 'muse' ? 'center.assist' : 'center.explore'))}
              </span>
              <span
                className={'sa-state' + (r.blocked || r.status === 'hold' ? ' sa-warn' : '')}
                data-running={!all && !r.paused && r.status === 'request'}
              >
                {status(r)}
              </span>
              <span className="sa-source">{t(`center.${r.source}`)}</span>
              <span className="sa-next">{next(r)}</span>
              {toggle(r.paused, r.slug)}
            </div>
          ))}
        </div>
      )}
      {waiting.map((r) => (
        <div className="sa-flex sa-warn sa-pending" key={r.slug}>
          <Clock3 size={15} />
          <span>
            {t('center.pending', { name: name(r.slug) })}
            {r.release && ' · ' + t('center.release', { at: formatDateTime(r.release) })}
          </span>
          <button
            type="button"
            className="sa-end sa-link"
            aria-expanded={records === r.slug}
            onClick={() => showRecords(records === r.slug ? undefined : r.slug)}
          >
            {t('center.records')}
            <ChevronRight size={14} />
          </button>
          {records === r.slug && <UsageRecords target={target} slug={r.slug} />}
        </div>
      ))}
      <footer className="sa-flex">
        <small>{t('center.scope')}</small>
        <button type="button" className="sa-link sa-end" disabled={busy} onClick={load}>
          <RefreshCw size={14} />
          {t('super.refresh')}
        </button>
      </footer>
    </div>
  )
}
