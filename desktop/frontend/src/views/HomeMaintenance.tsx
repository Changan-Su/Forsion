import { formatDateTime } from '../format/time'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, RefreshCw, X } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import { homeMaintenance } from '../services/backendService'
import { homeTarget } from '../services/engine/targets'
import { useApp } from '../stores/appStore'
import { useHomeAgentAvatars } from '../stores/homeCatalog'
import { museAvailable } from '../features/runtime'
import '@amadeus/blocks/database/combined.css'
import './homeWorkspace.css'

registerMessages({
  'homeBoard.SourceCardUnavailable': { zh: '原卡暂不可用', en: 'Source card unavailable' },
  'homeBoard.WaitingForAnAgentUpdate': { zh: '等待 Agent 更新简报', en: 'Waiting for an agent update' },
  'homeBoard.ReviewChanges': { zh: '待我确认', en: 'Review changes' },
  'homeBoard.OwnPagesOnly': { zh: '仅自己的主页', en: 'Own pages only' },
  'homeBoard.SuggestChanges': { zh: '提出建议', en: 'Suggest changes' },
  'homeBoard.SelectedCards': { zh: '指定卡片', en: 'Selected cards' },
  'homeBoard.EntirePage': { zh: '指定整页', en: 'Entire page' },
  'homeBoard.Pending': { zh: '待我确认', en: 'Pending' },
  'homeBoard.Applied': { zh: '已应用', en: 'Applied' },
  'homeBoard.Undone': { zh: '已撤销', en: 'Undone' },
  'homeBoard.Rejected': { zh: '已拒绝', en: 'Rejected' },
  'homeBoard.Add': { zh: '添加', en: 'Add' },
  'homeBoard.Edit': { zh: '编辑', en: 'Edit' },
  'homeBoard.Move': { zh: '调整布局', en: 'Move' },
  'homeBoard.Remove': { zh: '移除', en: 'Remove' },
  'homeBoard.Brief': { zh: '简报', en: 'Brief' },
  'homeBoard.TakenOver': { zh: ' · 已接管', en: ' · Taken over' },
  'homeBoard.Linked': { zh: ' · 实时引用', en: ' · Linked' },
  'homeBoard.Save': { zh: '保存', en: 'Save' },
  'homeBoard.Cancel': { zh: '取消', en: 'Cancel' },
  'homeBoard.Unpin': { zh: '取消固定', en: 'Unpin' },
  'homeBoard.PinLayout': { zh: '固定布局', en: 'Pin layout' },
  'homeBoard.TakeOver': { zh: '接管', en: 'Take over' },
  'homeBoard.LinkToHome': { zh: '引用到主页', en: 'Link to home' },
  'homeBoard.Copy': { zh: '复制', en: 'Copy' },
  'homeBoard.Snapshot': { zh: '存为快照', en: 'Snapshot' },
  'homeBoard.Activity': { zh: '修改记录', en: 'Activity' },
  'homeBoard.Apply': { zh: '应用', en: 'Apply' },
  'homeBoard.Reject': { zh: '拒绝', en: 'Reject' },
  'homeBoard.UndoChange': { zh: '撤销这次修改', en: 'Undo change' },
  'homeBoard.AgentDashboardsAccess': { zh: 'Agent 主页与授权', en: 'Agent dashboards & access' },
  'homeBoard.Refresh': { zh: '刷新', en: 'Refresh' },
  'homeBoard.Close': { zh: '关闭', en: 'Close' },
  'homeBoard.RefreshAndCheckPermissionsNames': {
    zh: '操作未完成。请刷新后检查权限、重名、固定状态和后续修改。',
    en: 'Refresh and check permissions, names, pins and later edits.',
  },
  'homeBoard.PersonalDashboard': { zh: '个人主页', en: 'Personal dashboard' },
  'homeBoard.SuggestionsAndPageAccessCan': {
    zh: '建议和整页授权可读取本页可维护的简报。固定只锁布局，接管将保存当前文字并停止跟随。',
    en: 'Suggestions and page access can read eligible briefs. Pin locks layout. Take over keeps the current text and stops updates.',
  },
  'homeBoard.SaveAccess': { zh: '保存授权', en: 'Save access' },
  'homeBoard.CopyABriefingCardBelow': {
    zh: '从下方复制简报卡后，即可单独授权。',
    en: 'Copy a briefing card below to grant access to it.',
  },
  'homeBoard.CreateAPersonalDashboardTo': {
    zh: '先在左栏创建个人主页，再引用或授权。',
    en: 'Create a personal dashboard to link or delegate cards.',
  },
  'homeBoard.AgentDashboards': { zh: 'Agent 的主页', en: 'Agent dashboards' },
  'homeBoard.AgentDashboard': { zh: 'Agent 的主页', en: 'Agent dashboard' },
  'homeBoard.OpenDashboard': { zh: '打开主页', en: 'Open dashboard' },
  'homeBoard.NewAgentDashboard': { zh: '新建 Agent 主页', en: 'New agent dashboard' },
  'homeBoard.Create': { zh: '创建', en: 'Create' },
})

type Agent = { slug: string; name: string }
type Card = { id: string; title: string; text: string; ref?: string; place: number[] }
type Level = 'own' | 'suggest' | 'selected' | 'page'
type Entry = {
  key: string
  when: number
  state: 'pending' | 'done' | 'undone' | 'rejected'
  op: Partial<Card> & { kind: 'add' | 'edit' | 'remove' | 'move'; id: string }
}
type Board = {
  name: string
  pageId: string
  baseVersion: string
  cards: Card[]
  pins: string[]
  taken: string[]
  ids: string[]
  level: Level
  log: Entry[]
  source?: string
}
const send = <T,>(args: Record<string, unknown>) => homeMaintenance<T>(homeTarget(), args)
export const boardSource = (slug: string, name: string) =>
  send<Board>({ action: 'read', owner: 'agent', slug, name }).then((r) =>
    r.source ? { text: r.source, version: r.baseVersion } : null,
  )
export const boardEvent = 'forsion-home-changed'
export function caption(raw?: string) {
  try {
    return decodeURIComponent(raw || '')
  } catch {
    return ''
  }
}
export function BriefText({ opts, local }: { opts: Record<string, string>; local: boolean }) {
  const { t } = useI18n()
  const [current, set] = useState<{ token: string; message?: string }>()
  const token = local ? opts.link : ''
  useEffect(() => {
    if (!token) return
    let live = true
    const read = () => {
      if (!document.hidden)
        void send<{ message: string }>({ action: 'resolve', token })
          .then((r) => {
            if (live) set({ token, message: r.message })
          })
          .catch(() => {
            if (live) set({ token })
          })
    }
    read()
    const timer = setInterval(read, 30000)
    window.addEventListener(boardEvent, read)
    return () => {
      live = false
      clearInterval(timer)
      window.removeEventListener(boardEvent, read)
    }
  }, [token])
  const value = opts.link
    ? !local
      ? undefined
      : current?.token === token
        ? current.message
        : '…'
    : caption(opts.message)
  return (
    <div className="home-note">
      {value === undefined
        ? t('homeBoard.SourceCardUnavailable')
        : value.trim() || t('homeBoard.WaitingForAnAgentUpdate')}
    </div>
  )
}

export function MuseReview() {
  const { t } = useI18n()
  const [page, show] = useState('')
  const [visible, review] = useState(false)
  useEffect(() => {
    let live = true
    const read = () => {
      if (!document.hidden)
        void send<{ pending: string[] }>({ action: 'inbox', slug: 'muse' })
          .then((result) => {
            if (live) show(result.pending[0] || '')
          })
          .catch(() => {
            if (live) show('')
          })
    }
    read()
    const timer = setInterval(read, 60000)
    window.addEventListener(boardEvent, read)
    return () => {
      live = false
      clearInterval(timer)
      window.removeEventListener(boardEvent, read)
    }
  }, [])
  return (
    <>
      {page && (
        <button className="hc-ready" onClick={() => review(true)}>
          {t('homeBoard.ReviewChanges')} · {page.slice(0, -13)}
          <ChevronRight size={15} />
        </button>
      )}
      {visible && <HomeMaintenance initial={page} close={() => review(false)} />}
    </>
  )
}
export default function HomeMaintenance({
  close,
  initial,
  open,
}: {
  close: () => void
  initial?: string
  open?: (slug: string, name: string) => void
}) {
  const { t } = useI18n()
  const dialog = useRef<HTMLDialogElement>(null)
  const account = useApp((s) => s.authInfo?.accountId)
  const avatars = useHomeAgentAvatars()
  const [agents, roster] = useState<Agent[]>([])
  const [slug, select] = useState('')
  const [home, choose] = useState(initial || '')
  const [source, pick] = useState('')
  const [label, rename] = useState('')
  const [rev, bump] = useState(0)
  const [loading, wait] = useState(true)
  const [busy, lock] = useState(false)
  const [error, fail] = useState(false)
  const [pages, list] = useState<{ human: string[]; agent: string[] }>({ human: [], agent: [] })
  const [personal, show] = useState<Board>()
  const [agent, display] = useState<Board>()
  const [level, change] = useState<Level>('own')
  const [ids, check] = useState<string[]>([])
  const [editing, edit] = useState<{ card: Card; own: boolean }>()
  const levels = {
    own: t('homeBoard.OwnPagesOnly'),
    suggest: t('homeBoard.SuggestChanges'),
    selected: t('homeBoard.SelectedCards'),
    page: t('homeBoard.EntirePage'),
  }
  const states = {
    pending: t('homeBoard.Pending'),
    done: t('homeBoard.Applied'),
    undone: t('homeBoard.Undone'),
    rejected: t('homeBoard.Rejected'),
  }
  const actions = {
    add: t('homeBoard.Add'),
    edit: t('homeBoard.Edit'),
    move: t('homeBoard.Move'),
    remove: t('homeBoard.Remove'),
  }
  const name = (a: Agent) => (a.slug === 'muse' ? t('space.muse') : a.name)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    let alive = true
    wait(true)
    fail(false)
    show(undefined)
    display(undefined)
    edit(undefined)
    void (async () => {
      const all = (await send<{ agents: Agent[] }>({ action: 'agents' })).agents.filter(
        (a) => a.slug !== 'muse' || museAvailable(),
      )
      const who = all.find((a) => a.slug === slug) || all.find((a) => a.slug === 'muse') || all[0]
      if (!who) throw Error()
      const p = await send<typeof pages>({ action: 'list', slug: who.slug })
      const mine = p.human.includes(home) ? home : p.human[0] || ''
      const theirs = p.agent.includes(source) ? source : p.agent[0] || ''
      const read = (owner: string, name: string) =>
        name ? send<Board>({ action: 'read', owner, name, slug: who.slug }) : undefined
      const [h, a] = await Promise.all([read('human', mine), read('agent', theirs)])
      if (!alive) return
      roster(all)
      select(who.slug)
      list(p)
      choose(mine)
      pick(theirs)
      show(h)
      display(a)
      change(h?.level || 'own')
      check(h?.ids || [])
    })()
      .catch(() => {
        if (alive) fail(true)
      })
      .finally(() => {
        if (alive) wait(false)
      })
    return () => {
      alive = false
    }
  }, [account, slug, source, home, rev])
  const run = async (action: string, own: boolean, opts: Record<string, unknown> = {}) => {
    if (loading || busy || account !== useApp.getState().authInfo?.accountId) return
    const board = own ? agent : personal
    lock(true)
    fail(false)
    try {
      await send({
        action,
        owner: own ? 'agent' : 'human',
        slug,
        name: board?.name,
        pageId: board?.pageId,
        baseVersion: board?.baseVersion,
        ...opts,
      })
      if (action === 'create') {
        pick(String(opts.name))
        rename('')
      }
      window.dispatchEvent(
        new CustomEvent(boardEvent, { detail: { name: board?.name, slug: own ? slug : undefined } }),
      )
      bump((n) => n + 1)
    } catch {
      fail(true)
    } finally {
      lock(false)
    }
  }
  const row = (board: Board, c: Card, own: boolean) => {
    const taken = board.taken.includes(c.id)
    const pinned = board.pins.includes(c.id)
    const draft = editing?.own === own && editing.card.id === c.id ? editing.card : undefined
    return (
      <section key={c.id}>
        <div>
          <b>{c.title === 'Brief' && !c.text.trim() ? t('homeBoard.Brief') : c.title}</b>
          <small>
            {c.place[1]} × {c.place[2]} {taken ? t('homeBoard.TakenOver') : ''}
            {c.ref ? t('homeBoard.Linked') : ''}
          </small>
        </div>
        {draft ? (
          <>
            <input
              value={draft.title}
              maxLength={70}
              onChange={(e) => edit({ own, card: { ...draft, title: e.target.value } })}
            />
            {!c.ref && (
              <textarea
                value={draft.text}
                maxLength={2600}
                onChange={(e) => edit({ own, card: { ...draft, text: e.target.value } })}
              />
            )}
            <button onClick={() => void run('local', own, { id: c.id, title: draft.title, text: draft.text })}>
              {t('homeBoard.Save')}
            </button>
            <button onClick={() => edit(undefined)}>{t('homeBoard.Cancel')}</button>
          </>
        ) : (
          <>
            {c.text.trim() && <pre>{c.text}</pre>}
            <button onClick={() => edit({ own, card: c })}>{t('homeBoard.Edit')}</button>
            <button aria-pressed={pinned} onClick={() => void run('pin', own, { id: c.id })}>
              {pinned ? t('homeBoard.Unpin') : t('homeBoard.PinLayout')}
            </button>
            {!taken && <button onClick={() => void run('take', own, { id: c.id })}>{t('homeBoard.TakeOver')}</button>}
            {own && personal && (
              <div className="home-maint-actions">
                {(['link', 'copy', 'snapshot'] as const).map((k) => (
                  <button
                    key={k}
                    data-operation={k}
                    onClick={() =>
                      void run(k, false, { from: board.name, sourceVersion: board.baseVersion, sourceId: c.id })
                    }
                  >
                    {k === 'link'
                      ? t('homeBoard.LinkToHome')
                      : k === 'copy'
                        ? t('homeBoard.Copy')
                        : t('homeBoard.Snapshot')}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </section>
    )
  }
  const history = (board: Board, own: boolean) =>
    board.log.length > 0 && (
      <details open={board.log.some((e) => e.state === 'pending')}>
        <summary>
          {t('homeBoard.Activity')} · {board.log.length}
        </summary>
        {board.log.map((e) => (
          <section key={e.key}>
            <small>
              {formatDateTime(e.when)} · {states[e.state]}
            </small>
            <p>
              {actions[e.op.kind]} · {e.op.title || board.cards.find((c) => c.id === e.op.id)?.title || e.op.id}{' '}
              {e.op.place?.join(' / ')}
            </p>
            {e.op.text && <pre>{e.op.text}</pre>}
            {e.state === 'pending' && (
              <>
                <button onClick={() => void run('accept', own, { key: e.key })}>{t('homeBoard.Apply')}</button>
                <button onClick={() => void run('reject', own, { key: e.key })}>{t('homeBoard.Reject')}</button>
              </>
            )}
            {e.state === 'done' && (
              <button onClick={() => void run('undo', own, { key: e.key })}>{t('homeBoard.UndoChange')}</button>
            )}
          </section>
        ))}
      </details>
    )
  return createPortal(
    <dialog
      className="cv-directory home-maint"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <header>
        <strong>{t('homeBoard.AgentDashboardsAccess')}</strong>
        <button disabled={busy} aria-label={t('homeBoard.Refresh')} onClick={() => bump((n) => n + 1)}>
          <RefreshCw size={15} />
        </button>
        <button disabled={busy} aria-label={t('homeBoard.Close')} onClick={close}>
          <X size={17} />
        </button>
      </header>
      {error && <small role="alert">{t('homeBoard.RefreshAndCheckPermissionsNames')}</small>}
      <div>
        <fieldset disabled={busy || loading}>
          <label>
            {avatars[slug] && <img alt="" src={avatars[slug]} />}
            <select
              aria-label="Agent"
              value={slug}
              onChange={(e) => {
                select(e.target.value)
                pick('')
              }}
            >
              {agents.map((a) => (
                <option key={a.slug} value={a.slug}>
                  {name(a)}
                </option>
              ))}
            </select>
            <ChevronRight size={15} />
            <select
              aria-label={t('homeBoard.PersonalDashboard')}
              value={home}
              onChange={(e) => choose(e.target.value)}
            >
              {pages.human.map((n) => (
                <option key={n} value={n}>
                  {n.slice(0, -13)}
                </option>
              ))}
            </select>
          </label>
          {personal ? (
            <>
              <article>
                {(Object.keys(levels) as Level[]).map((k) => (
                  <button key={k} aria-pressed={level === k} onClick={() => change(k)}>
                    {levels[k]}
                  </button>
                ))}
              </article>
              <small>{t('homeBoard.SuggestionsAndPageAccessCan')}</small>
              {level === 'selected' &&
                personal.cards
                  .filter((c) => !c.ref && !personal.taken.includes(c.id))
                  .map((c) => (
                    <label key={c.id}>
                      <input
                        type="checkbox"
                        checked={ids.includes(c.id)}
                        onChange={(e) => check(e.target.checked ? [...ids, c.id] : ids.filter((i) => i !== c.id))}
                      />
                      {c.title}
                    </label>
                  ))}
              <button
                className="cv-apply"
                disabled={
                  (level === 'selected' && !ids.length) ||
                  (level === personal.level && (level !== 'selected' || ids.join() === personal.ids.join()))
                }
                onClick={() => void run('grant', false, { level, ids: level === 'selected' ? ids : [] })}
              >
                {t('homeBoard.SaveAccess')}
              </button>
              {history(personal, false)}
              {personal.cards.map((c) => row(personal, c, false))}
              {!personal.cards.length && <p>{t('homeBoard.CopyABriefingCardBelow')}</p>}
            </>
          ) : (
            <p>{t('homeBoard.CreateAPersonalDashboardTo')}</p>
          )}
          <h3>{t('homeBoard.AgentDashboards')}</h3>
          {agent && (
            <>
              <label>
                <select
                  aria-label={t('homeBoard.AgentDashboard')}
                  value={source}
                  onChange={(e) => pick(e.target.value)}
                >
                  {pages.agent.map((n) => (
                    <option key={n} value={n}>
                      {n.slice(6, -13)}
                    </option>
                  ))}
                </select>
                {open && agent.source && (
                  <button
                    onClick={() => {
                      open(slug, source)
                      close()
                    }}
                  >
                    {t('homeBoard.OpenDashboard')}
                  </button>
                )}
              </label>
              {agent.cards.map((c) => row(agent, c, true))}
              {history(agent, true)}
            </>
          )}
          <label>
            <input
              maxLength={56}
              value={label}
              placeholder={t('homeBoard.NewAgentDashboard')}
              onChange={(e) => rename(e.target.value)}
            />
            <button
              className="cv-apply"
              disabled={!label.trim()}
              onClick={() => void run('create', true, { name: 'Board-' + label.trim() + '.dashboard.md' })}
            >
              {t('homeBoard.Create')}
            </button>
          </label>
        </fieldset>
      </div>
    </dialog>,
    document.body,
  )
}
