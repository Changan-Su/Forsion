import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useListFirst } from '@lcl/engine'
import { useI18n, registerMessages } from '../i18n'
import { useApp } from '../stores/appStore'
import { confirmPersonaPlan, readPersonaPlan } from '../services/backendService'
import { connectionKey, accountStorageId, homeVia, homeTarget } from '../services/engine/targets'
import { openAgentProfile } from '../views/agentProfileNav'
import { validPersonalId, type PersonaPlan, type PersonalChoice } from '../../../../tangu-agent/src/contracts/personaMigration'
import type { AgentConfig } from '../../../../tangu-agent/src/contracts/clientTypes'

registerMessages({
  'personaMove.title': { zh: '更新内置 Agent', en: 'Update built-in agents' },
  'personaMove.standard': { zh: '以下内置 Agent 保留原 ID 和已有资料，身份随版本更新。', en: 'These built-ins keep their IDs and existing data and receive identity updates.' },
  'personaMove.intro': { zh: '内置 Agent 的名字、头像、介绍、工作指令和人格将随版本更新。你改过的内容会保存在可编辑的个人副本里。', en: 'Built-in names, portraits, descriptions, instructions and personalities now follow app updates. Personal copies keep your edits.' },
  'personaMove.copy': { zh: '个人副本 · 可编辑', en: 'Personal · Editable' },
  'personaMove.old': { zh: '保留原来的身份、对话、记忆、资料和插件设置。原有的默认选择、团队和自动化也跟随副本。', en: 'Keeps the original identity, chats, memories, files and plugin settings. Default selection, teams and automations follow the copy.' },
  'personaMove.id': { zh: '副本 ID', en: 'Copy ID' },
  'personaMove.hint': { zh: '确认前可改。旧会话将从 {from} 转到 {to}。', en: 'Editable until confirmation. Chats move from {from} to {to}.' },
  'personaMove.invalid': { zh: '请用 1 到 64 位小写字母、数字或连字符，首位不能是连字符。', en: 'Use 1–64 lowercase letters, digits or hyphens. Start with a letter or digit.' },
  'personaMove.used': { zh: '这个 ID 已占用或保留，请换一个。', en: 'This ID is taken or reserved. Choose another.' },
  'personaMove.stock': { zh: '内置 · 随版本更新', en: 'Built-in · App updates' },
  'personaMove.keep': { zh: '原 ID 不变，恢复内置身份。还要为这位内置 Agent 保留什么？', en: 'The original ID stays with the built-in agent. What else should it keep?' },
  'personaMove.memory': { zh: '保留一份记忆和资料', en: 'Keep a copy of memories and files' },
  'personaMove.skills': { zh: '保留技能和插件设置', en: 'Keep skill and plugin settings' },
  'personaMove.clean': { zh: '从空白记忆和资料库开始', en: 'Start with empty memories and files' },
  'personaMove.reset': { zh: '不沿用原技能和插件设置', en: 'Start without the previous skill and plugin settings' },
  'personaMove.independent': { zh: '两份独立保存。取消勾选的内容只留给个人副本。', en: 'Copies are independent. Unchecked items stay with your personal copy only.' },
  'personaMove.coding': { zh: '继续保留 Coding，原项目和对话都可以继续。', en: 'Coding stays available with existing projects and chats.' },
  'personaMove.skill': { zh: '编程能力已成为内置技能，在普通对话里也能用。', en: 'Coding is now a built-in skill available in regular chats.' },
  'personaMove.once': { zh: '日程和自动化只执行一次。停用设置保持不变。', en: 'Schedules and automations run only once. Disabled agents stay disabled.' },
  'personaMove.later': { zh: '稍后处理', en: 'Later' },
  'personaMove.confirm': { zh: '保留并更新', en: 'Keep and update' },
  'personaMove.done': { zh: '已更新内置 Agent', en: 'Built-in agents updated' },
  'personaMove.view': { zh: '查看{name}', en: 'View {name}' },
  'personaMove.close': { zh: '完成', en: 'Done' },
  'personaMove.failed': { zh: '未能完成更新。请检查 ID，等正在运行的任务结束后重新核对。', en: 'Update incomplete. Check the IDs and review again after active tasks finish.' },
  'personaMove.blocked': { zh: '此 Agent 有云同步记录或分身，暂时保留原配置。', en: 'This agent has sync history or stand-ins. Its current configuration is preserved.' },
  'personaMove.retry': { zh: '重新核对', en: 'Review again' },
  'personaMove.resume': { zh: '上次更新未完成。已保留你的选择，请继续完成迁移。', en: 'Your previous choices are saved. Resume the interrupted update.' },
})

const deferred = new Set<string>()
let showing: symbol | undefined
function refresh(choices: PersonalChoice[], moved: Record<string,string[]>, resume: boolean) {
  const affected = new Map(choices.map(c => [c.slug,new Set(moved?.[c.slug])]))
  const move = (id: string, session?: string) => {
    if (session ? !affected.get(id)?.has(session) : resume) return id
    return choices.find(c => c.slug === id)?.id ?? id
  }
  function fix<T extends AgentConfig | null | undefined>(cfg: T, session?: string): T {
    if (!cfg) return cfg
    const next = { ...cfg }
    if (cfg.agentSlug) next.agentSlug = move(cfg.agentSlug,session)
    if (cfg.soloAgentSlug) next.soloAgentSlug = move(cfg.soloAgentSlug,session)
    if (cfg.groupAgents) next.groupAgents = cfg.groupAgents.map(id => move(id,session))
    return next
  }
  useApp.setState(s => ({
    agentAvatars: {}, defaultAgentSlug: move(s.defaultAgentSlug),
    newChatCfg: fix(s.newChatCfg),
    configBySession: Object.fromEntries(Object.entries(s.configBySession).map(([k,v]) => [k,fix(v,k)])),
    sessions: s.sessions.map(x => ({ ...x, agent_config: fix(x.agent_config,x.id) })),
    archivedSessions: s.archivedSessions.map(x => ({ ...x, agent_config: fix(x.agent_config,x.id) })),
  }))
  const s = useApp.getState()
  void s.refreshAgents()
  void s.refreshTeams()
  void s.refreshSessions(s.cfg)
  window.dispatchEvent(new Event('forsion:agents-changed'))
  window.tangu?.requestMainAction?.('agents-changed')
}

export function PersonaMigration({ manual = false }: { manual?: boolean }) {
  const { t, locale } = useI18n()
  const phone = useListFirst()
  const connection = useApp(s => s.cfg ? connectionKey(s.cfg) : '')
  const account = accountStorageId()
  const ready = useApp(s => s.connState === 'ok')
  const [plan, setPlan] = useState<PersonaPlan | null>(null)
  const [choices, setChoices] = useState<PersonalChoice[]>([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState(false)
  const [reload, retry] = useState(0)
  const owner = useRef(Symbol())
  const dialog = useRef<HTMLDivElement>(null)
  const close = () => {
    if (busy) return
    if (plan) deferred.add(plan.token)
    if (showing === owner.current) showing = undefined
    setOpen(false)
    if (done) setPlan(null)
  }
  useEffect(() => {
    let live = true
    const key = owner.current
    setOpen(false); setDone(false); setPlan(null); setError(false); setBusy(false)
    if (!ready || homeVia() !== 'local') return
    void readPersonaPlan(homeTarget()).then(p => {
      if (!live || !p) return
      setPlan(p)
      setChoices(p.items.map(({ slug, id, memory, skills }) => ({ slug, id, memory, skills })))
      if (!showing && (reload || (!manual && !deferred.has(p.token)))) { showing = key; setOpen(true) }
    }).catch(() => { if (live && manual) setError(true) })
    return () => { live = false; if (showing === key) showing = undefined }
  }, [ready, connection, account, manual, reload])
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    return () => previous?.focus()
  }, [open])
  if (!open || !plan) return manual && (plan || error) ? <button type="button" className="agent-profile-link" onClick={() => retry(n => n+1)}>{t(error ? 'personaMove.retry' : 'personaMove.title')}</button> : null
  const updated = plan.stock?.map(a => (locale === 'en' ? a.nameEn : a.name)+' ('+a.slug+')').join(locale === 'en' ? ', ' : '、')
  const blocked = plan.items.some(x => x.blocked)
  const valid = choices.every(c => validPersonalId(c.id, plan, choices))
  const confirm = async () => {
    if (busy || !valid || blocked) return
    setBusy(true)
    try {
      const { moved } = await confirmPersonaPlan(homeTarget(), plan.token, choices)
      const current = useApp.getState().cfg
      if (!current || connectionKey(current) !== connection || accountStorageId() !== account) return
      setDone(true)
      refresh(choices,moved,!!plan.resume)
    } catch { setError(true) }
    finally { setBusy(false) }
  }
  const row = (name: string, tag: string, content: ReactNode) => <div className="un-row" style={{ paddingBlock: 12 }}>
    <div className="un-tx"><div style={{ display:'flex', justifyContent:'space-between', gap:8, marginBottom:5 }}>
      <strong style={{ overflowWrap:'anywhere' }}>{name}</strong><span className="un-pill">{tag}</span></div>{content}</div></div>
  return createPortal(<div className="am-app tangu-lovable" style={{ display: 'contents' }}>
    <div className={phone ? 'dialog-overlay un-sheet' : 'dialog-overlay'}>
      <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="persona-title" className="dialog un-dlg"
        style={{ maxHeight:phone ? '77dvh' : '92dvh', gap:14, paddingBottom:phone ? 98 : undefined }}
        onKeyDown={e => {
          if (e.key === 'Escape') { e.stopPropagation(); close() }
          if (e.key !== 'Tab') return
          const controls = e.currentTarget.querySelectorAll<HTMLElement>('input:enabled,button:enabled')
          const first = controls[0], last = controls[controls.length-1]
          if (e.shiftKey && (e.target === first || e.target === dialog.current)) { e.preventDefault(); last?.focus() }
          if (!e.shiftKey && e.target === last) { e.preventDefault(); first?.focus() }
        }}>
        <div className="dialog-title" id="persona-title">{t(done ? 'personaMove.done' : 'personaMove.title')}</div>
        <div className="un-tx" style={{ overflow:'auto', flex:'0 1 auto' }}>
          {!done && <div className="dialog-msg">{t(plan.resume ? 'personaMove.resume' : 'personaMove.intro')}</div>}
          {plan.items.map((item,i) => {
            const name = locale === 'en' ? item.nameEn : item.name
            const original = locale === 'en' ? item.originalEn : item.original
            const c = choices[i]
            const update = (patch: Partial<PersonalChoice>) => setChoices(old => old.map((x,j) => j === i ? { ...x, ...patch } : x))
            const ok = validPersonalId(c.id, plan, choices)
            return <Fragment key={item.slug}>
              {row(done ? name+' · '+c.id : name, t('personaMove.copy'), <>
                <div className="dialog-msg">{t('personaMove.old')}</div>
                {done ? <button className="agent-profile-link" onClick={() => { close(); openAgentProfile(c.id) }}>{t('personaMove.view',{name})}</button> : <>
                  <label style={{ display:'flex', gap:12, alignItems:'center', marginTop:11 }}>{t('personaMove.id')}
                    <input className="dialog-input" style={{ flex:1, minWidth:0, fontFamily:'var(--font-mono)' }} spellCheck={false}
                      aria-invalid={!ok} value={c.id} disabled={busy || plan.resume} maxLength={64} onChange={e => update({id:e.target.value})} /></label>
                  <small style={{ marginTop:6, color: ok ? undefined : 'var(--danger)' }}>{ok ? t('personaMove.hint',{from:item.slug,to:c.id}) :
                    t(/^[a-z0-9][a-z0-9-]{0,63}$/.test(c.id) ? 'personaMove.used' : 'personaMove.invalid')}</small></>}
              </>)}
              {row(original+' · '+item.slug,t('personaMove.stock'),<>
                {!done && <div className="dialog-msg">{t('personaMove.keep')}</div>}
                {(['memory','skills'] as const).map(k => done ? <div key={k}>{t(c[k] ? (k === 'memory' ? 'personaMove.memory' : 'personaMove.skills') : k === 'memory' ? 'personaMove.clean' : 'personaMove.reset')}</div> :
                  <label key={k} className="dialog-check" style={{ display:'flex', gap:8, alignItems:'center', marginTop:9, fontSize:'var(--ui-font-body)' }}>
                    <input type="checkbox" disabled={busy || plan.resume} checked={c[k]} onChange={e => update({ [k]:e.target.checked })} />{t((k === 'memory' ? 'personaMove.memory' : 'personaMove.skills'))}</label>)}
                {!done && <small style={{marginTop:8}}>{t(item.blocked ? 'personaMove.blocked' : 'personaMove.independent')}</small>}
              </>)}
            </Fragment>
          })}
          {updated && <p className="dialog-msg">{t('personaMove.standard')} {updated}</p>}
          <div className="dialog-msg">{t(plan.coding ? 'personaMove.coding' : 'personaMove.skill')}</div>
          <small>{t('personaMove.once')}</small>
        </div>
        {error && <div className="agent-profile-error" role="alert">{t('personaMove.failed')}</div>}
        <div className="dialog-actions">
          {!done && <button className="dialog-btn" disabled={busy} onClick={close}>{t('personaMove.later')}</button>}
          <button className="dialog-btn" data-primary disabled={busy || (!done && !error && (blocked || !valid))}
            onClick={done ? close : error ? () => retry(n=>n+1) : confirm}>{t(done ? 'personaMove.close' : error ? 'personaMove.retry' : 'personaMove.confirm')}</button>
        </div>
      </div>
    </div>
  </div>,document.body)
}
