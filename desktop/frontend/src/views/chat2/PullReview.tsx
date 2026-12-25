import { formatTime } from '../../format/time'
import { createContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ExternalLink, GitPullRequest, RefreshCw, X } from 'lucide-react'
import { registerMessages, useI18n } from '../../i18n'
import { request } from '../../services/backendService'
import { targetForSession, accountStorageId, onAccountStorageChanged } from '../../services/engine/targets'
import type { PullResult, PullCheck } from '../../../../../tangu-agent/src/contracts/pullReview'
import { parsePullLink, patchLine, reviewReference, type ReviewTarget } from './pullReviewModel'
import { appendReviewDraft } from './composerDrafts'
import './pullReview.css'

registerMessages({
  'pr.readOnly': { zh: '切换到此项目的会话后，可在该会话中起草。', en: 'Switch to a chat in this project to prepare a draft.' },
  'pr.testMerge': { zh: '测试合并', en: 'Test merge' },
  'pr.entry': { zh: '审阅 PR', en: 'Review PR' },
  'pr.changes': { zh: '改动', en: 'Changes' },
  'pr.checks': { zh: '检查', en: 'Checks' },
  'pr.comments': { zh: '讨论', en: 'Discussion' },
  'pr.close': { zh: '关闭审阅', en: 'Close review' },
  'pr.refresh': { zh: '刷新检查', en: 'Refresh checks' },
  'pr.auto': { zh: '每分钟刷新', en: 'Refresh every minute' },
  'pr.open': { zh: '在站点打开', en: 'Open on site' },
  'pr.failed': { zh: '失败', en: 'Failed' },
  'pr.passed': { zh: '通过', en: 'Passed' },
  'pr.running': { zh: '运行中', en: 'Running' },
  'pr.other': { zh: '其他', en: 'Other' },
  'pr.loading': { zh: '读取中…', en: 'Loading…' },
  'pr.unavailable': {
    zh: '无法读取最新状态。请检查账号绑定、权限和引擎版本。',
    en: 'Latest status unavailable. Check your linked account, permissions and engine version.',
  },
  'pr.partial': {
    zh: '部分内容未显示，请在站点查看完整记录。',
    en: 'Some content is unavailable. Open the full record on the site.',
  },
  'pr.empty': { zh: '当前分支没有匹配的 PR。', en: 'No matching PR for this branch.' },
  'pr.create': { zh: '去站点创建 PR', en: 'Create PR on site' },
  'pr.none': { zh: '暂无记录', en: 'No entries yet' },
  'pr.patch': { zh: '无可用差异，请在站点查看', en: 'No patch available. View on site.' },
  'pr.logs': { zh: '查看日志', en: 'View logs' },
  'pr.draft': { zh: '起草修复请求', en: 'Draft fix request' },
  'pr.prompt': {
    zh: '请核对下列 PR 的提交和检查，调查失败原因并给出本地补丁与验证结果。不要推送或发布评论。',
    en: 'Verify the PR revision and checks below, investigate the failure and propose a local patch with test results. Do not push or post comments.',
  },
  'pr.changed': {
    zh: '提交已更新。请重新审阅，旧草稿仍指向原提交。',
    en: 'New revision. Review again. Existing drafts refer to the previous revision.',
  },
  'pr.last': { zh: '上次更新', en: 'Last updated' },
  'pr.link': { zh: '粘贴此仓库的 PR 链接', en: 'Paste a PR link for this repository' },
  'pr.invalid': { zh: '链接与当前仓库不匹配', en: 'Link does not match this repository' },
  'pr.openState': { zh: '待合并', en: 'Open' },
  'pr.closed': { zh: '已关闭', en: 'Closed' },
  'pr.merged': { zh: '已合并', en: 'Merged' },
  'pr.draftState': { zh: '草稿', en: 'Draft' },
  'pr.previous': { zh: '上个版本的私有意见', en: 'Private note on previous revision' },
  'pr.note': { zh: '添加私有意见', en: 'Add private note' },
  'pr.add': { zh: '加入会话草稿', en: 'Add to chat draft' },
  'pr.added': { zh: '已加入会话草稿，尚未发送', en: 'Added to chat draft. Not sent.' },
})
export const ReviewContext = createContext<((target: ReviewTarget) => void) | null>(null)
const openSite = (url: string) => void import('../../builtins').then((m) => m.routeExternalUrl(url))
const tabs = ['checks', 'changes', 'comments'] as const
const rank = { failed: 0, running: 1, other: 2, passed: 3 }
const prefKey = (web: string) => 'forsion_pr_refresh:' + web
const saved = new Map<string, { file?: string; line?: number; note?: string; anchor?: string }>()

export function ProjectReview({
  sessionId,
  repo,
  sites,
  readOnly,
}: {
  readOnly: boolean
  sessionId: string
  repo?: string
  sites: string[]
}) {
  const { t } = useI18n()
  const [link, setLink] = useState('')
  const [selected, setSelected] = useState<ReviewTarget>()
  const [error, setError] = useState(false)
  if (!sites.length) return null
  if (selected && selected.sessionId === sessionId && selected.repo === repo && sites.includes(selected.web))
    return (
      <PullReview
        key={JSON.stringify(selected)}
        target={selected}
        close={() => setSelected(undefined)}
        inline
        readOnly={readOnly}
      />
    )
  return (
    <section className="project-card">
      <div className="project-card-head">
        <h3>{t('pr.entry')}</h3>
      </div>
      <div className="project-card-actions">
        {sites.map((web) => (
          <button key={web} className="btn sm" onClick={() => setSelected({ web, sessionId, repo })}>
            <GitPullRequest size={14} />
            {web.slice(8)}
          </button>
        ))}
      </div>
      <div className="pr-link">
        <input
          value={link}
          placeholder={t('pr.link')}
          aria-label={t('pr.link')}
          onChange={(e) => {
            setLink(e.target.value)
            setError(false)
          }}
        />
        <button
          className="btn sm"
          onClick={() => {
            const match = parsePullLink(link, sites)
            if (match) setSelected({ ...match, sessionId, repo })
            else setError(true)
          }}
        >
          {t('pr.entry')}
        </button>
      </div>
      {error && <small>{t('pr.invalid')}</small>}
    </section>
  )
}

export function PullReview({
  target,
  close,
  inline = false,
  readOnly = false,
}: {
  target: ReviewTarget
  close: () => void
  inline?: boolean
  readOnly?: boolean
}) {
  const { t } = useI18n()
  const { sessionId, web, repo } = target
  const [number, pick] = useState(target.number)
  const pinned = useRef(target.number)
  const [data, setData] = useState<PullResult>()
  const [auto, setAuto] = useState(() => localStorage.getItem(prefKey(web)) !== 'off')
  const [reload, refresh] = useState(0)
  const [failed, fail] = useState(false)
  const [loading, load] = useState(true)
  const [last, stamp] = useState('')
  const [changed, mark] = useState(false)
  const [added, confirm] = useState(false)
  const [tab, select] = useState<(typeof tabs)[number]>('checks')
  const [location, locate] = useState<{ file?: string; line?: number }>({})
  const [previous, preserve] = useState<{ text: string; sha: string }>()
  const [anchor, bindNote] = useState<string>()
  const [note, write] = useState('')
  const panel = useRef<HTMLElement>(null)
  const previousSha = useRef('')
  const revision = useRef('')
  const pr = data?.detail
  const account = useSyncExternalStore(onAccountStorageChanged, accountStorageId)
  const initialAccount = useRef(account)
  const keyOf = (sha: string, n: number, base: string) => JSON.stringify([account, sessionId, web, n, sha, base])
  useEffect(() => {
    if (account !== initialAccount.current) close()
  }, [account, close])
  useEffect(() => {
    let live = true,
      busy = false
    const run = async () => {
      if (!live || busy || account !== accountStorageId()) return
      busy = true
      load(true)
      try {
        const params = new URLSearchParams({
          sessionId,
          web,
          ...(repo ? { repo } : {}),
          ...(pinned.current ? { number: String(pinned.current) } : {}),
        })
        const value = await request<PullResult>(
          targetForSession(sessionId),
          '/agent/project-context/git/pull-review?' + params,
          undefined,
          { timeoutMs: 20000 },
        )
        if (!live || account !== accountStorageId()) return
        if (value.web !== web || !Array.isArray(value.items) || (number && value.detail?.number !== number)) throw Error()
        const next = value.detail
        if (next) {
          pinned.current = next.number
          const id = keyOf(next.sha, next.number, next.baseSha)
          if (revision.current !== id) {
            const old = saved.get(revision.current)
            preserve(old?.note ? { text: old.note, sha: previousSha.current } : undefined)
            previousSha.current = next.sha
            mark(!!revision.current)
            confirm(false)
            revision.current = id
            const mem = saved.get(id)
            locate(mem ?? {})
            write(mem?.note ?? '')
            bindNote(mem?.anchor)
            select(mem?.file ? 'changes' : 'checks')
          }
        }
        setData(value)
        stamp(formatTime(Date.now()))
        fail(false)
      } catch {
        if (live) fail(true)
      } finally {
        busy = false
        if (live) load(false)
      }
    }
    void run()
    const foreground = () => {
      if (!document.hidden && panel.current?.getClientRects().length) void run()
    }
    const id = auto ? window.setInterval(foreground, 60000) : undefined
    if (auto) document.addEventListener('visibilitychange', foreground)
    return () => {
      live = false
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', foreground)
    }
  }, [number, sessionId, web, repo, reload, auto, account])
  useEffect(() => {
    if (!inline) panel.current?.focus({ preventScroll: true })
  }, [inline])
  useEffect(() => {
    panel.current?.querySelector('mark')?.scrollIntoView({ block: 'nearest' })
  }, [tab, location])
  const checks = [...(pr?.checks ?? [])].sort((a, b) => rank[a.state] - rank[b.state])
  const go = (file: string, line?: number) => {
    const at = { file, line }
    locate(at)
    saved.set(revision.current, { ...at, note, anchor })
    select('changes')
  }
  const add = (check?: PullCheck) => {
    if (!pr || failed || loading || readOnly || account !== accountStorageId()) return
    const text = [check ? t('pr.prompt') : note.trim(), reviewReference(pr, check, check ? undefined : anchor)].join('\n')
    appendReviewDraft(sessionId, text)
    confirm(true)
    if (!check) {
      write('')
      bindNote(undefined)
      saved.set(revision.current, { ...location, note: '' })
    }
    if (!inline && panel.current && panel.current.parentElement!.clientWidth < 800) close()
  }
  if (account !== initialAccount.current) return null
  const site = pr?.url ?? (number ? web + (web.startsWith('https://github.com/') ? '/pull/' : '/pulls/') + number : web)
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      className={'pr-review ' + (inline ? 'project-card' : 'pr-side')}
      aria-label={t('pr.entry')}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.stopPropagation()
          if (tab !== 'checks') select('checks')
          else close()
        }
      }}
    >
      <div className="pr-row">
        <strong>
          {web.split('/').slice(-2).join('/')}
          {pr ? ' #' + pr.number : ''}
        </strong>
        <button
          className="btn sm ghost"
          title={t('pr.refresh')}
          aria-label={t('pr.refresh')}
          disabled={loading}
          onClick={() => refresh((i) => i + 1)}
        >
          <RefreshCw size={14} />
        </button>
        <button className="btn sm ghost" aria-label={t('pr.close')} onClick={close}>
          <X size={16} />
        </button>
      </div>
      {inline && readOnly && <small>{t('pr.readOnly')}</small>}
      {failed && <p role="alert">{t('pr.unavailable')}</p>}
      {loading && !data && <p>{t('pr.loading')}</p>}
      {changed && <p role="status">{t('pr.changed')}</p>}
      {previous && (
        <details>
          <summary>
            {t('pr.previous')} · {previous.sha.slice(0, 7)}
          </summary>
          <pre>{previous.text}</pre>
        </details>
      )}
      {data &&
        !pr &&
        (!data.items.length
          ? !data.partial && (
              <>
                <p>
                  {t('pr.empty')} {data.branch}
                </p>
                <button className="btn sm" onClick={() => openSite(web + '/compare')}>
                  {t('pr.create')}
                </button>
              </>
            )
          : data.items.map((i) => (
              <button
                className="btn sm"
                key={i.number}
                onClick={() => {
                  setData(undefined)
                  pinned.current = i.number
                  pick(i.number)
                }}
              >
                #{i.number} {i.title}
              </button>
            )))}
      {pr && (
        <>
          <h3>{pr.title}</h3>
          <small>
            {pr.head} → {pr.base} · {pr.sha.slice(0, 7)} ·{' '}
            {t(
              pr.state === 'open'
                ? 'pr.openState'
                : pr.state === 'draft'
                  ? 'pr.draftState'
                  : pr.state === 'merged'
                    ? 'pr.merged'
                    : 'pr.closed',
            )}
          </small>
          <div className="pr-tabs">
            {tabs.map((k, i) => (
              <button key={k} aria-pressed={tab === k} onClick={() => select(k)}>
                {t(`pr.${k}`)} {[checks, pr.files, pr.comments][i]?.length ?? '–'}
              </button>
            ))}
          </div>
          {tab === 'checks' && (
            <>
              {pr.checksPartial && <small>{t('pr.partial')}</small>}
              {!checks.length && !pr.checksPartial && <small>{t('pr.none')}</small>}
              {checks.map((c, i) => (
                <details className="pr-check" key={pr.sha + i + c.name} open={i === 0 && c.state === 'failed'}>
                  <summary>
                    <span data-state={c.state}>{t(`pr.${c.state}`)}</span>　{c.name}
                    {c.mergeSha && (
                      <small>
                        {' '}
                        · {t('pr.testMerge')} {c.mergeSha.slice(0, 7)}
                      </small>
                    )}
                  </summary>
                  {c.summary && <pre>{c.summary}</pre>}
                  {c.path && (
                    <button className="btn sm ghost" onClick={() => go(c.path!, c.line)}>
                      {c.path}:{c.line}
                    </button>
                  )}
                  <div className="pr-row">
                    {!readOnly && c.state === 'failed' && (
                      <button className="btn sm primary" disabled={failed || loading} onClick={() => add(c)}>
                        {t('pr.draft')}
                      </button>
                    )}
                    {c.url && (
                      <button className="btn sm" onClick={() => openSite(c.url!)}>
                        {t('pr.logs')}
                      </button>
                    )}
                  </div>
                </details>
              ))}
            </>
          )}
          {tab === 'changes' && (
            <>
              {pr.files?.length === 0 && <small>{t('pr.none')}</small>}
              {location.file && !pr.files?.some((f) => f.path === location.file) && (
                <p>
                  {location.file} · {t('pr.patch')}
                </p>
              )}
              {pr.files?.map((f) => {
                const active = location.file === f.path
                const at = active && location.line ? patchLine(f.patch, location.line) : -1
                return (
                  <div key={f.path}>
                    <button className="pr-file" aria-expanded={active} onClick={() => go(active ? '' : f.path)}>
                      {active ? '⌄' : '›'}　{f.path}
                    </button>
                    {active &&
                      (f.patch ? (
                        <>
                          {location.line && at < 0 && <small>{t('pr.patch')}</small>}
                          <pre>
                            {f.patch.split('\n').map((l, i) =>
                              i === at ? (
                                <mark key={i}>{l + '\n'}</mark>
                              ) : (
                                <span key={i} data-op={l[0]}>
                                  {l + '\n'}
                                </span>
                              ),
                            )}
                          </pre>
                        </>
                      ) : (
                        <small>{t('pr.patch')}</small>
                      ))}
                  </div>
                )
              })}
            </>
          )}
          {tab === 'comments' && (
            <>
              {pr.comments?.length === 0 && <small>{t('pr.none')}</small>}
              {pr.comments?.map((c, i) => (
                <div key={i}>
                  <b>{c.author}</b>
                  <pre>{c.text}</pre>
                </div>
              ))}
            </>
          )}
          {!readOnly && tab !== 'checks' && (
            <>
              {anchor && <small>{anchor}</small>}
              <textarea
                aria-label={t('pr.note')}
                placeholder={t('pr.note')}
                value={note}
                onChange={(e) => {
                  const at = !e.target.value
                    ? undefined
                    : note
                      ? anchor
                      : tab === 'changes' && location.file
                        ? location.file + (location.line ? ':' + location.line : '')
                        : undefined
                  bindNote(at)
                  write(e.target.value)
                  saved.set(revision.current, { ...location, note: e.target.value, anchor: at })
                }}
              />
              <button className="btn sm" disabled={failed || loading || !note.trim()} onClick={() => add()}>
                {t('pr.add')}
              </button>
            </>
          )}
          {added && <p role="status">{t('pr.added')}</p>}
        </>
      )}
      {data?.partial && <p>{t('pr.partial')}</p>}
      <div className="pr-row">
        <button className="btn sm ghost" onClick={() => openSite(site)}>
          {t('pr.open')} <ExternalLink size={13} />
        </button>
        <label>
          <input
            type="checkbox"
            checked={auto}
            onChange={(e) => {
              setAuto(e.target.checked)
              localStorage.setItem(prefKey(web), e.target.checked ? 'on' : 'off')
            }}
          />
          {t('pr.auto')}
        </label>
      </div>
      {last && (
        <small>
          {t('pr.last')} {last}
        </small>
      )}
    </aside>
  )
}
