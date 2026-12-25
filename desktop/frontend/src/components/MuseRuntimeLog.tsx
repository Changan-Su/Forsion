import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { formatDateTime } from '../format/time'
import { registerMessages, useI18n } from '../i18n'
import { getMuseRuntime } from '../services/backendService'
import { useApp } from '../stores/appStore'
import { connectionKey, homeTarget } from '../services/engine/targets'
import type { MuseRuntimeRound, MuseUsageStats } from '../types'
import './museRuntimeLog.css'

registerMessages({
  'museLog.title': { zh: 'Muse 运行日志', en: 'Muse run log' },
  'museLog.activity': { zh: '应用活动', en: 'App activity' },
  'museLog.refresh': { zh: '刷新', en: 'Refresh' },
  'museLog.loading': { zh: '正在读取运行日志…', en: 'Loading run log…' },
  'museLog.unavailable': { zh: '无法读取日志。请检查本机引擎是否已连接并更新。', en: 'Could not load the log. Check that the local engine is connected and up to date.' },
  'museLog.empty': { zh: '本机还没有 Muse 主动运行记录。', en: 'No proactive Muse runs on this device yet.' },
  'museLog.recent': { zh: '本机最近 {n} 轮', en: 'Latest local runs ({n})' },
  'museLog.note': { zh: '只统计有用量的调用。命中率按已报缓存数据的输入 Token 计算，缺报时显示「—」。展开可查看启动时的设置。', en: 'Calls include requests with usage data. Hit rate uses only input tokens with cache data. A dash means no data. Expand a run for its initial settings.' },
  'museLog.run': { zh: '常规任务', en: 'Run' },
  'museLog.keepalive': { zh: '续缓存', en: 'Refreshes' },
  'museLog.calls': { zh: '调用', en: 'Calls' },
  'museLog.input': { zh: '输入', en: 'Input' },
  'museLog.output': { zh: '输出', en: 'Output' },
  'museLog.cached': { zh: '命中', en: 'Cached' },
  'museLog.known': { zh: '已报输入', en: 'Known input' },
  'museLog.heartbeatOff': { zh: '心跳关闭', en: 'Heartbeat off' },
  'museLog.hitRate': { zh: '命中率', en: 'Hit rate' },
  'museLog.settings': { zh: '心跳 {n} 分钟', en: 'Heartbeat every {n} min' },
  'museLog.interval': { zh: '每 {n} 分钟续缓存', en: 'Refresh every {n} min' },
  'museLog.off': { zh: '续缓存关闭', en: 'Refresh off' },
  'museLog.last': { zh: '上次续缓存 {time}', en: 'Last refresh {time}' },
  'museLog.done': { zh: '完成', en: 'Done' },
  'museLog.failed': { zh: '出错', en: 'Error' },
  'museLog.aborted': { zh: '已中止', en: 'Aborted' },
  'museLog.running': { zh: '运行中', en: 'Running' },
  'museLog.queued': { zh: '排队中', en: 'Queued' },
  'museLog.heartbeat': { zh: '心跳', en: 'Heartbeat' },
  'museLog.manual': { zh: '手动唤醒', en: 'Manual' },
  'museLog.rule': { zh: '规则', en: 'Rule' },
  'museLog.schedule': { zh: '日程', en: 'Schedule' },
  'museLog.unknown': { zh: '未知', en: 'Unknown' },
  'museLog.ask': { zh: '审批', en: 'Ask' },
  'museLog.agent': { zh: '代批', en: 'Agent approval' },
  'museLog.auto': { zh: '全开', en: 'Full auto' },
  'museLog.duration': { zh: '{n} 秒', en: '{n} s' },
})

const sum = (rows: MuseRuntimeRound[], kind: 'run' | 'keepalive'): MuseUsageStats =>
  rows.reduce((total, row) => {
    const u = row[kind]
    return { calls: total.calls + u.calls, input: total.input + u.input, output: total.output + u.output,
      cached: total.cached + u.cached, reportedInput: total.reportedInput + u.reportedInput }
  }, { calls: 0, input: 0, output: 0, cached: 0, reportedInput: 0 })

const num = new Intl.NumberFormat().format
const rate = (u: MuseUsageStats) => u.reportedInput ? (100 * u.cached / u.reportedInput).toFixed(1) + '%' : '—'

function UsageTable({ run, keepalive }: { run: MuseUsageStats; keepalive: MuseUsageStats }) {
  const { t } = useI18n()
  const line = (name: string, u: MuseUsageStats) => <tr>
    <th scope="row">{name}</th>
    <td data-label={t('museLog.calls')}>{num(u.calls)}</td>
    <td data-label={t('museLog.input')}>{num(u.input)}</td>
    <td data-label={t('museLog.output')}>{num(u.output)}</td>
    <td data-label={t('museLog.known')}>{u.reportedInput ? num(u.reportedInput) : '—'}</td>
    <td data-label={t('museLog.cached')}>{u.reportedInput ? num(u.cached) : '—'}</td>
    <td data-label={t('museLog.hitRate')}>{rate(u)}</td>
  </tr>
  return <div className="muse-log-scroll"><table>
    <thead><tr><th>Tokens</th><th>{t('museLog.calls')}</th><th>{t('museLog.input')}</th>
      <th>{t('museLog.output')}</th><th>{t('museLog.known')}</th><th>{t('museLog.cached')}</th><th>{t('museLog.hitRate')}</th></tr></thead>
    <tbody>{line(t('museLog.run'), run)}{line(t('museLog.keepalive'), keepalive)}</tbody>
  </table></div>
}

export function MuseRuntimeLog() {
  const cfg = useApp(s => s.cfg)
  const account = useApp(s => s.authInfo?.accountId ?? s.authInfo?.username ?? '')
  return <RuntimeRows key={JSON.stringify([connectionKey(cfg, () => ''), account])} />
}

function RuntimeRows() {
  const { t } = useI18n()
  const [rows, setRows] = useState<MuseRuntimeRound[]>([])
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let active = true
    setState('loading')
    getMuseRuntime(homeTarget()).then((data) => {
      if (!active) return
      setRows(data)
      setState('ready')
    }).catch(() => { if (active) setState('failed') })
    return () => { active = false }
  }, [reload])
  const run = sum(rows, 'run'), keepalive = sum(rows, 'keepalive')
  return <section className="muse-log" aria-label={t('museLog.title')}>
    <header>
      <strong>{state === 'ready' && rows.length ? t('museLog.recent', { n: rows.length }) : t('museLog.title')}</strong>
      <button type="button" className="btn ghost sm" disabled={state === 'loading'} onClick={() => setReload(v => v + 1)}>
        <RefreshCw size={13} /> {t('museLog.refresh')}
      </button>
    </header>
    {state !== 'ready' || !rows.length
      ? <p role="status">{t(state === 'failed' ? 'museLog.unavailable' : state === 'loading' ? 'museLog.loading' : 'museLog.empty')}</p>
      : <>
        <UsageTable run={run} keepalive={keepalive} />
        <p>{t('museLog.note')}</p>
        {rows.map((r, i) => {
          const s = r.settings
          const total = r.run.input + r.run.output + r.keepalive.input + r.keepalive.output
          return <details key={r.startedAt + '-' + i}>
            <summary>
              <span>{formatDateTime(r.startedAt)} · {t(`museLog.${r.trigger}`)} · {t(`museLog.${r.status}`)}</span>
              <strong>{total ? num(total) + ' tokens' : '—'}</strong>
            </summary>
            <p>{[r.model, r.endedAt && t('museLog.duration', { n: Math.max(0, Math.round((r.endedAt - r.startedAt) / 1000)) }),
              s && t(`museLog.${s.mode}`), s && (s.heartbeatMinutes ? t('museLog.settings', { n: s.heartbeatMinutes }) : t('museLog.heartbeatOff')),
              s && (s.cacheKeepalive ? t('museLog.interval', { n: s.cacheKeepaliveMinutes }) : t('museLog.off'))].filter(Boolean).join(' · ')}</p>
            <UsageTable run={r.run} keepalive={r.keepalive} />
            {r.lastRefreshAt && <p>{t('museLog.last', { time: formatDateTime(r.lastRefreshAt) })}</p>}
          </details>
        })}
      </>}
  </section>
}
