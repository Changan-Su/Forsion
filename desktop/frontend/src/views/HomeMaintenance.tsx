import { formatDateTime } from '../format/time'
import { useEffect, useState } from 'react'
import { HomeDialog, HomeOption } from './HomeDialog'
import { MuseIcon } from '../components/HomeAgentIcon'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import { homeMaintenance } from '../services/backendService'
import { homeTarget } from '../services/engine/targets'
import { useApp } from '../stores/appStore'
import { useHomeAgentAvatars } from '../stores/homeCatalog'
import { museAvailable } from '../features/runtime'

import './homeWorkspace.css'
import { homeChangedEvent } from './homeDestination'

registerMessages({
  'homeBoard.autoPage': { zh: '托管此页', en: 'Manage this dashboard automatically' },
  'homeBoard.stopPage': { zh: '停止整页托管', en: 'Stop dashboard management' },
  'homeBoard.pageHint': {
    zh: 'Super Agent 在工作后可更新空白简报，新增、调整和移除自己的卡片。你编辑、固定、接管或撤销的卡片会退出托管。每个 Agent 只托管一页或一张卡。',
    en: 'After working, Super Agent may fill the blank brief and add, rearrange or remove its own cards. Editing, pinning, taking over or undoing a card excludes it. One dashboard or one card per agent.',
  },
  'homeBoard.follow': { zh: '让 Super Agent 主动维护', en: 'Let Super Agent maintain this card' },
  'homeBoard.pause': { zh: '停止主动维护', en: 'Stop automatic updates' },
  'homeBoard.followHint': {
    zh: '此 Agent 每次只维护一张简报卡。启用后，后台工作有新成果时会改写此卡，包含结果和下一步。手动编辑、固定、接管或撤销都会停止维护。',
    en: 'One briefing card per agent. Enabled Super Agents write results and next steps here after substantive background work. Editing, pinning, taking over or undoing stops updates.',
  },
  'homeMaintenance.Widgets': { zh: '组件', en: 'Widgets' },
  'homeMaintenance.AgentAccess': { zh: 'Agent 授权', en: 'Agent access' },
  'homeMaintenance.Pending': { zh: '待确认', en: 'Pending' },
  'homeMaintenance.History': { zh: '修改记录', en: 'History' },
  'homeMaintenance.NoAccessToPersonalDashboards': {
    zh: '不能修改「我的主页」。',
    en: 'No access to personal dashboards.',
  },
  'homeMaintenance.ReviewEachChangeBeforeApplyingIt': {
    zh: '每次更新都需要你确认。',
    en: 'Review each change before applying it.',
  },
  'homeMaintenance.AllowUpdatesToSelectedCardsOnly': {
    zh: '只允许更新你选中的卡片。',
    en: 'Allow updates to selected cards only.',
  },
  'homeMaintenance.ManageBriefingCardsOnThisPage': {
    zh: '可管理本页的简报卡片，仍受固定和接管限制。',
    en: 'Manage briefing cards on this page. Pins and takeovers still apply.',
  },
  'homeMaintenance.Manage': { zh: '管理', en: 'Manage' },
  'homeMaintenance.AccessSaved': { zh: '授权已保存', en: 'Access saved' },
  'homeMaintenance.AppliesToThisAgentAndHome': {
    zh: '只影响此 Agent 在当前主页的权限。',
    en: 'Applies to this agent and home only.',
  },
  'homeMaintenance.NoPendingChanges': { zh: '没有待确认的修改', en: 'No pending changes' },
  'homeMaintenance.NoChangesYet': { zh: '暂无修改记录', en: 'No changes yet' },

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
    zh: '在「组件」里复制简报卡后，即可单独授权。',
    en: 'Copy a briefing card in Widgets to grant access to it.',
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
type Card = { uid: string; id: string; title: string; text: string; ref?: string; place: number[] }
type Level = 'own' | 'suggest' | 'selected' | 'page'
type Entry = {
  key: string
  when: number
  state: 'pending' | 'done' | 'undone' | 'rejected'
  op: Partial<Card> & { kind: 'add' | 'edit' | 'remove' | 'move'; id: string }
}
type Board = {
  managedPage?: boolean
  followed?: string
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
export const boardEvent = homeChangedEvent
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
  const [visible, review] = useState('')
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
        <button className="hc-ready" onClick={() => review(page)}>
          {t('homeBoard.ReviewChanges')} · {page.slice(0, -13)}
          <ChevronRight size={15} />
        </button>
      )}
      {visible && <HomeMaintenance pending initial={visible} close={() => review('')} />}
    </>
  )
}
export default function HomeMaintenance({
  close,
  initial,
  pending,
  open,
}: {
  close: () => void
  initial?: string
  pending?: boolean
  open?: (slug: string, name: string) => void
}) {
  const { t } = useI18n()

  const [tab, switchTo] = useState(pending ? 'pending' : initial ? 'cards' : 'access')
  const [saved, confirmSave] = useState(false)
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
      if (!who || (slug && who.slug !== slug)) throw Error()
      const p = await send<typeof pages>({ action: 'list', slug: who.slug })
      if (home && !p.human.includes(home)) throw Error()
      const mine = p.human.includes(home) ? home : p.human[0] || ''
      const theirs = p.agent.includes(source) ? source : p.agent[0] || ''
      const read = (owner: string, name: string) =>
        name ? send<Board>({ action: 'read', owner, name, slug: who.slug }) : undefined
      const [h, a] = await Promise.all([read('human', mine), read('agent', theirs)])
      if (!alive) return
      roster(all)
      select(who.slug)
      if (!p.human.length && !home && !slug) switchTo('cards')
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
    let board = own ? agent : personal
    lock(true)
    fail(false)
    try {
      if (own && board && ['managePage', 'follow', 'pin', 'take'].includes(action)) {
        const fresh = await send<Board>({ action: 'read', owner: 'agent', name: board.name, slug })
        const id = String(opts.id ?? '')
        if (
          account !== useApp.getState().authInfo?.accountId ||
          fresh.pageId !== board.pageId ||
          fresh.managedPage !== board.managedPage ||
          fresh.followed !== board.followed ||
          (id &&
            (fresh.cards.find((c) => c.id === id)?.uid !== board.cards.find((c) => c.id === id)?.uid ||
              fresh.pins.includes(id) !== board.pins.includes(id) ||
              fresh.taken.includes(id) !== board.taken.includes(id)))
        )
          throw Error()
        board = fresh
      }
      await send({
        action,
        owner: own ? 'agent' : 'human',
        slug,
        name: board?.name,
        pageId: board?.pageId,
        baseVersion: board?.baseVersion,
        ...opts,
      })
      confirmSave(action === 'grant')
      if (action === 'create') {
        pick(String(opts.name))
        rename('')
      }
      window.dispatchEvent(new CustomEvent(boardEvent, { detail: { name: board?.name, slug: own ? slug : undefined } }))
      bump((n) => n + 1)
    } catch {
      bump((n) => n + 1)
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
            {own && !board.managedPage && !taken && !pinned && !c.ref && (
              <>
                <button aria-pressed={board.followed === c.id} onClick={() => void run('follow', true, { id: c.id })}>
                  {t(board.followed === c.id ? 'homeBoard.pause' : 'homeBoard.follow')}
                </button>
              </>
            )}
            {own && personal && (
              <div className="home-maint-actions">
                {(['link', 'copy', 'snapshot'] as const).map((k) => (
                  <button
                    key={k}
                    data-operation={k}
                    onClick={() =>
                      void run(k, false, {
                        from: board.name,
                        sourceVersion: board.baseVersion,
                        sourceId: c.id,
                      })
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
  const history = (board: Board, own: boolean) => {
    const logs = board.log.filter((e) => (e.state === 'pending') === (tab === 'pending'))
    return (
      logs.length > 0 && (
        <details open>
          <summary>
            {board.name.slice(0, -13)} · {logs.length}
          </summary>
          {logs.map((e) => (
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
    )
  }
  const records = [...(personal?.log || []), ...(agent?.log || [])]
  const count = records.filter((e) => e.state === 'pending').length
  const tabs = {
    cards: t('homeMaintenance.Widgets'),
    access: t('homeMaintenance.AgentAccess'),
    pending: t('homeMaintenance.Pending') + (count ? ' · ' + count : ''),
    history: t('homeMaintenance.History'),
  }
  const detail = {
    own: t('homeMaintenance.NoAccessToPersonalDashboards'),
    suggest: t('homeMaintenance.ReviewEachChangeBeforeApplyingIt'),
    selected: t('homeMaintenance.AllowUpdatesToSelectedCardsOnly'),
    page: t('homeMaintenance.ManageBriefingCardsOnThisPage'),
  }
  const grant = tab === 'access' && personal
  return (
    <HomeDialog
      kind="home-maint"
      busy={busy}
      close={close}
      title={
        initial
          ? t('homeMaintenance.Manage') + '「' + initial.slice(0, -13) + '」'
          : t('homeBoard.AgentDashboardsAccess')
      }
      tools={
        <button
          disabled={busy || loading}
          aria-label={t('homeBoard.Refresh')}
          onClick={() => {
            confirmSave(false)
            bump((n) => n + 1)
          }}
        >
          <RefreshCw size={15} />
        </button>
      }
      hint={grant ? (saved ? t('homeMaintenance.AccessSaved') : t('homeMaintenance.AppliesToThisAgentAndHome')) : null}
      action={
        grant && (
          <button
            className="home-primary"
            disabled={
              busy ||
              loading ||
              (level === 'selected' && !ids.length) ||
              (level === personal.level && (level !== 'selected' || ids.join() === personal.ids.join()))
            }
            onClick={() => void run('grant', false, { level, ids: level === 'selected' ? ids : [] })}
          >
            {t('homeBoard.SaveAccess')}
          </button>
        )
      }
    >
      <div className="home-tabs">
        {Object.entries(tabs).map(([id, text]) => (
          <button key={id} data-tab={id} disabled={busy} aria-pressed={tab === id} onClick={() => switchTo(id)}>
            {text}
          </button>
        ))}
      </div>
      {error && <p role="alert">{t('homeBoard.RefreshAndCheckPermissionsNames')}</p>}
      {loading && <small>…</small>}
      <fieldset disabled={busy || loading}>
        <label>
          {slug === 'muse' ? <MuseIcon size={24} /> : avatars[slug] && <img alt="" src={avatars[slug]} />}
          <select
            aria-label="Agent"
            value={slug}
            onChange={(e) => {
              confirmSave(false)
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
          {!initial && !!pages.human.length && (
            <>
              {' '}
              <ChevronRight size={15} />
              <select
                aria-label={t('homeBoard.PersonalDashboard')}
                value={home}
                onChange={(e) => {
                  confirmSave(false)
                  choose(e.target.value)
                }}
              >
                {pages.human.map((n) => (
                  <option key={n} value={n}>
                    {n.slice(0, -13)}
                  </option>
                ))}
              </select>
            </>
          )}
        </label>

        {tab === 'access' &&
          (personal ? (
            <>
              {(Object.keys(levels) as Level[]).map((k) => (
                <HomeOption
                  key={k}
                  title={levels[k]}
                  detail={detail[k]}
                  selected={level === k}
                  onClick={() => {
                    change(k)
                    confirmSave(false)
                  }}
                />
              ))}
              {level === 'selected' &&
                personal.cards
                  .filter((c) => !c.ref && !personal.taken.includes(c.id))
                  .map((c) => (
                    <label key={c.id}>
                      <input
                        type="checkbox"
                        checked={ids.includes(c.id)}
                        onChange={(e) => {
                          confirmSave(false)
                          check(e.target.checked ? [...ids, c.id] : ids.filter((i) => i !== c.id))
                        }}
                      />
                      {c.title}
                    </label>
                  ))}

              {level === 'selected' && !personal.cards.some((c) => !c.ref && !personal.taken.includes(c.id)) && (
                <p>{t('homeBoard.CopyABriefingCardBelow')}</p>
              )}
            </>
          ) : (
            !loading && <p>{t('homeBoard.CreateAPersonalDashboardTo')}</p>
          ))}
        {tab === 'cards' && (
          <>
            {personal?.cards.map((c) => row(personal, c, false))}
            {personal && !personal.cards.length && <p>{t('homeBoard.CopyABriefingCardBelow')}</p>}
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
                <section>
                  <button aria-pressed={!!agent.managedPage} onClick={() => void run('managePage', true, {})}>
                    {t(agent.managedPage ? 'homeBoard.stopPage' : 'homeBoard.autoPage')}
                  </button>
                  <small>{t('homeBoard.pageHint')}</small>
                </section>
                {!agent.managedPage && <small>{t('homeBoard.followHint')}</small>}
                {agent.cards.map((c) => row(agent, c, true))}
              </>
            )}
            <label>
              <input
                aria-label={t('homeBoard.NewAgentDashboard')}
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
          </>
        )}
        {(tab === 'pending' || tab === 'history') && (
          <>
            {personal && history(personal, false)}
            {agent && history(agent, true)}
            {!loading && !error && !(tab === 'pending' ? count : records.length - count) && (
              <p>{tab === 'pending' ? t('homeMaintenance.NoPendingChanges') : t('homeMaintenance.NoChangesYet')}</p>
            )}
          </>
        )}
      </fieldset>
    </HomeDialog>
  )
}
