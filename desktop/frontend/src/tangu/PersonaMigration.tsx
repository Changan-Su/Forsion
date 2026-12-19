import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Bot } from 'lucide-react'
import { useListFirst } from '@lcl/engine'
import { useI18n, registerMessages } from '../i18n'
import { useApp } from '../stores/appStore'
import { confirmPersonaPlan, readPersonaPlan } from '../services/backendService'
import { connectionKey, accountStorageId, homeVia, homeTarget } from '../services/engine/targets'
import { openAgentProfile } from '../views/agentProfileNav'
import { validPersonalId, type PersonaPlan, type PersonalChoice } from '../../../../tangu-agent/src/contracts/personaMigration'
import type { AgentConfig } from '../../../../tangu-agent/src/contracts/clientTypes'
import './PersonaMigration.css'

registerMessages({
  'personaMove.bulk': { zh: '统一设置可更新的 {count} 个 Agent', en: 'Apply to all {count} available agents' },
  'personaMove.allCopies': { zh: '全部保留为个人副本', en: 'Keep personal copies of all' },
  'personaMove.allDirect': { zh: '全部直接更新', en: 'Update all without copies' },
  'personaMove.expand': { zh: '展开详情', en: 'Show details' },
  'personaMove.collapse': { zh: '收起详情', en: 'Hide details' },
  'personaMove.samePortrait': { zh: '与新版内置头像相同', en: 'Same portrait as the new built-in agent' },
  'personaMove.differentPortrait': { zh: '与新版内置头像不同', en: 'Different portrait from the new built-in agent' },
  'personaMove.noPortrait': { zh: '未设置头像', en: 'No portrait set' },
  'personaMove.unavailable': { zh: '无法预览头像', en: 'Portrait preview unavailable' },
  'personaMove.currentAgent': { zh: '你现在用的', en: 'Your current agent' },
  'personaMove.newAgent': { zh: '新版内置', en: 'New built-in agent' },
  'personaMove.beforeUpdate': { zh: '将被替换', en: 'Will be replaced' },
  'personaMove.afterUpdate': { zh: '更新后使用', en: 'After the update' },
  'personaMove.previousAgent': { zh: '更新前', en: 'Before the update' },
  'personaMove.personalAgent': { zh: '你的个人副本', en: 'Your personal copy' },
  'personaMove.changed': { zh: '你改过：{fields}', en: 'You customized: {fields}' },
  'personaMove.name': { zh: '名称', en: 'name' },
  'personaMove.avatar': { zh: '头像', en: 'portrait' },
  'personaMove.description': { zh: '介绍', en: 'description' },
  'personaMove.systemPrompt': { zh: '提示词', en: 'instructions' },
  'personaMove.soul': { zh: '人格', en: 'personality' },
  'personaMove.copySummary': { zh: '迁移到个人副本 · {id}', en: 'Personal copy · {id}' },
  'personaMove.linked': { zh: '有直接更新的 Agent 共享这份记忆，需保留。', en: 'Another agent staying on its original ID shares these memories.' },
  'personaMove.updated': { zh: '已恢复内置设定，未创建副本。', en: 'Built-in defaults restored. No copy created.' },
  'personaMove.apply': { zh: '确认覆盖并更新', en: 'Replace and update' },
  'personaMove.warn': { zh: '确认覆盖这些定制？', en: 'Replace these customizations?' },
  'personaMove.back': { zh: '返回修改', en: 'Go back' },
  'personaMove.review': { zh: '核对更新', en: 'Review changes' },
  'personaMove.noCopy': { zh: '不创建个人副本。', en: 'No personal copy will be created.' },
  'personaMove.fields': { zh: '自定义名称、头像、介绍、提示词和人格', en: 'Custom name, portrait, description, instructions and personality' },
  'personaMove.replaced': { zh: '将被覆盖', en: 'Replaced by defaults' },
  'personaMove.peers': { zh: '{count} 个分身及各自的对话和记忆保持不变。', en: 'All {count} stand-ins keep their own chats and memories.' },
  'personaMove.refs': { zh: '默认选择、团队和自动化仍用原 ID。', en: 'Defaults, teams and automations keep using this ID.' },
  'personaMove.data': { zh: '对话、记忆、资料、技能及插件设置', en: 'Chats, memories, files, skills and plugin settings' },
  'personaMove.kept': { zh: '留在原 ID', en: 'Kept on the original ID' },
  'personaMove.direct': { zh: '直接更新', en: 'Update without a copy' },
  'personaMove.make': { zh: '保留为个人副本', en: 'Keep a personal copy' },
  'personaMove.reason': {
    zh: '今后，内置 Agent 的名称、人格和提示词等设定会随 Forsion 更新。你改过其中一些设定，我们会先请你确认，以免覆盖你的修改。也可以稍后在 Agent 资料页处理。',
    en: 'Built-in agents now get their names, personalities and instructions from Forsion updates. We’ll ask before replacing your changes. You can also decide later from the agent’s profile.',
  },
  'personaMove.options': { zh: '查看两种更新方式', en: 'Compare update options' },
  'personaMove.choose': {
    zh: '内置 Agent 会随版本更新。你可以分别决定是否保留自己的修改。',
    en: 'Built-in agents change with app updates. Choose whether to keep your customizations for each agent.',
  },
  'personaMove.copyEffect': {
    zh: '副本保留你的定制、对话和记忆，可以继续编辑。',
    en: 'Your editable copy keeps your changes, chats and memories.',
  },
  'personaMove.directEffect': {
    zh: '新版设定会覆盖你的定制，对话和记忆留在原 Agent 中。',
    en: 'The new defaults replace your changes. Chats and memories stay with the original agent.',
  },
  'personaMove.title': { zh: '更新内置 Agent', en: 'Update built-in agents' },
  'personaMove.standard': { zh: '以下内置 Agent 保留原 ID 和已有资料，身份随版本更新。', en: 'These built-ins keep their IDs and existing data and receive identity updates.' },
  'personaMove.continue': { zh: '继续更新', en: 'Resume update' },
  'personaMove.intro': { zh: '你改过以下 Agent。请逐位选择如何更新。', en: 'Choose what to do with each agent you customized.' },
  'personaMove.copy': { zh: '个人副本 · 可编辑', en: 'Personal · Editable' },
  'personaMove.old': { zh: '保留原设定、对话、记忆、资料、技能和插件设置。团队和自动化跟随副本，默认 Agent 不会换成副本。', en: 'Keeps your customizations, chats, memories, files, skills and plugin settings. Teams and automations follow the copy; your default agent will not switch to it.' },
  'personaMove.id': { zh: '副本 ID', en: 'Copy ID' },
  'personaMove.hint': { zh: '旧对话：{from} → {to}。确认前可改副本 ID。', en: 'Chats: {from} → {to}. Edit the copy ID before confirming.' },
  'personaMove.invalid': { zh: '请用 1 到 64 位小写字母、数字或连字符，首位不能是连字符。', en: 'Use 1–64 lowercase letters, digits or hyphens. Start with a letter or digit.' },
  'personaMove.used': { zh: '这个 ID 已占用或保留，请换一个。', en: 'This ID is taken or reserved. Choose another.' },
  'personaMove.stock': { zh: '内置 · 随版本更新', en: 'Built-in · App updates' },
  'personaMove.keep': { zh: '使用新版内置设定，同时保留以下内容', en: 'Use the new defaults and also keep' },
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
  'personaMove.blocked': { zh: '暂时无法核对数据，或有任务正在运行。原配置和数据保持不变，稍后可在 Agent 资料页重试。', en: 'Some data could not be verified or a task is still running. Nothing has changed. Retry later from the agent profile.' },
  'personaMove.pending': { zh: '暂缓更新', en: 'On hold' },
  'personaMove.partial': { zh: '更新其余 Agent', en: 'Update available agents' },
  'personaMove.partialDone': { zh: '部分 Agent 已更新', en: 'Some agents updated' },
  'personaMove.local': { zh: '原同步记录仅在本机保留。副本不会沿用卜算子未生效的共享授权。', en: 'Previous sync records stay on this device. The copy will not activate dormant sharing permissions from Muse.' },
  'personaMove.history': { zh: '云同步历史留在本机待核对。原同步选择由副本沿用，云端数据不变。', en: 'Sync history is saved locally for review. The copy keeps your sync preferences. Cloud data stays unchanged.' },
  'personaMove.preference': { zh: '副本沿用原同步设置。Agent 同步仍暂停，暂不上传。', en: 'The copy keeps your sync settings. Agent sync remains paused. Nothing will be uploaded.' },
  'personaMove.standIns': { zh: '{count} 个分身跟随{name}。各自保留联系人、对话和记忆，不复制给内置 Agent。', en: '{count} stand-in(s) stay with {name}. Their contacts, chats and memories stay separate from the built-in agent.' },
  'personaMove.retry': { zh: '重新核对', en: 'Review again' },
  'personaMove.resume': { zh: '上次更新未完成。已保留你的选择，请继续完成迁移。', en: 'Your previous choices are saved. Resume the interrupted update.' },
})

function Portrait({ src, name, alt, noPortrait }: { src?: string; name: string; alt?: string; noPortrait?: boolean }) {
  const { t } = useI18n()
  const [failed, setFailed] = useState<string>()
  // Only inline snapshots from the local plan. Both identities share a slug.
  if (src && src !== failed && /^data:image\/(png|jpeg|gif|webp);base64,/.test(src)) {
    return <img className="persona-portrait" src={src} alt={alt ?? ''} onError={() => setFailed(src)} />
  }
  const label = alt && t(noPortrait ? 'personaMove.noPortrait' : 'personaMove.unavailable')
  return <span className="persona-portrait" role={label ? 'img' : undefined} aria-hidden={!label} aria-label={label}>
    {Array.from(name.trim())[0]}
  </span>
}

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
  // The default agent stays on the refreshed built-in; so does a new-chat draft that points at it.
  const draft = (cfg: AgentConfig | null | undefined, def: string) =>
    cfg?.agentSlug && cfg.agentSlug === def ? { ...fix(cfg), agentSlug: def } : fix(cfg)
  useApp.setState(s => ({
    agentAvatars: {},
    newChatCfg: draft(s.newChatCfg, s.defaultAgentSlug),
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

export function PersonaMigration({ manual = false, onboarding = false }: { manual?: boolean; onboarding?: boolean }) {
  const { t, locale } = useI18n()
  const phone = useListFirst()
  const connection = useApp(s => s.cfg ? connectionKey(s.cfg) : '')
  const account = accountStorageId()
  const ready = useApp(s => s.connState === 'ok' && (onboarding || !s.onboarding))
  const [plan, setPlan] = useState<PersonaPlan | null>(null)
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [choices, setChoices] = useState<PersonalChoice[]>([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState(false)
  const [reload, retry] = useState(0)
  const owner = useRef(Symbol())
  const dialog = useRef<HTMLDivElement>(null)
  const modeKey = choices.map(c => !!c.inPlace).join()
  const list = useRef<HTMLDivElement>(null)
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
    setOpen(false); setReview(false); setDone(false); setPlan(null); setError(false); setBusy(false)
    if (!ready || homeVia() !== 'local') return
    void readPersonaPlan(homeTarget()).then(p => {
      if (!live || !p?.items.length) return
      const verified = p.items.some(item => !item.unverified && (!item.blocked || !!item.changed?.length))
      if (onboarding && !verified) return
      setCollapsed([])
      setPlan(p)
      setChoices(p.items.map(({ slug, id, memory, skills, inPlace }) => ({ slug, id, memory, skills, inPlace })))
      // Older engines cannot distinguish a busy profile from an unreadable one.
      if (onboarding) deferred.add(p.token)
      if (!showing && (reload || (!manual && verified && !deferred.has(p.token)))) { showing = key; setOpen(true) }
    }).catch(() => { if (live && manual) setError(true) })
    return () => { live = false; if (showing === key) showing = undefined }
  }, [ready, connection, account, manual, reload, onboarding])
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    return () => previous?.focus()
  }, [open])
  useEffect(() => {
    const overlay = dialog.current?.parentElement
    const viewport = window.visualViewport
    if (!open || !overlay || !viewport) return
    // Mobile browsers may resize only the visual viewport when the keyboard opens.
    const fit = () => {
      overlay.style.setProperty('--move-top', viewport.offsetTop + 'px')
      overlay.style.setProperty('--move-height', viewport.height + 'px')
    }
    fit()
    viewport.addEventListener('resize', fit)
    viewport.addEventListener('scroll', fit)
    return () => {
      viewport.removeEventListener('resize', fit)
      viewport.removeEventListener('scroll', fit)
    }
  }, [open])
  useEffect(() => {
    const body = list.current
    const panel = dialog.current
    if (!open || !body || !panel) return
    // Keep the input and its explanation together as the keyboard or a validation
    // message changes the space available. A very short viewport scrolls the panel.
    const reveal = () => {
      const field = document.activeElement
      if (!(field instanceof HTMLInputElement) || !body.contains(field)) return
      const group = field.closest<HTMLElement>('.persona-move-id')
      if (!group) return
      const space = Math.min(panel.clientHeight, body.clientHeight)
      const target = group.offsetHeight <= space ? group : field
      target.scrollIntoView({ block: 'nearest' })
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(panel)
    observer.observe(body)
    body.querySelectorAll('.persona-move-id').forEach(group => observer.observe(group))
    body.addEventListener('focusin', reveal)
    return () => {
      observer.disconnect()
      body.removeEventListener('focusin', reveal)
    }
  }, [open, review, done, modeKey, collapsed])
  useEffect(() => {
    if (open && dialog.current && list.current) {
      dialog.current.scrollTop = 0
      list.current.scrollTop = 0
      list.current.focus({ preventScroll: true })
    }
  }, [done, error, review, open])
  const canChoose = plan?.supportsInPlace && !plan.resume && plan.items.some(item => !item.blocked)
  if (!open || !plan) {
    if (!manual || (!plan && !(error && (!onboarding || reload > 0)))) return null
    const launch = <button type="button" className={onboarding ? 'ob3-link ob-migration' : 'agent-profile-link'} onClick={() => retry(n => n+1)}>
      {t(error ? 'personaMove.retry' : onboarding && canChoose ? 'personaMove.options' : 'personaMove.title')}
    </button>
    if (!onboarding || !plan || plan.resume) return launch
    return <div className="ob-news"><Bot size={19} aria-hidden="true" /><div>
      <strong>{t('personaMove.title')}</strong>
      <p>{t('personaMove.reason')}</p>
      {launch}
    </div></div>
  }
  const updated = done && plan.stock?.map(a => (locale === 'en' ? a.nameEn : a.name)+' ('+a.slug+')').join(locale === 'en' ? ', ' : '、')
  const blocked = plan.items.some(x => x.blocked)
  const shared = plan.items.some((item,i) => item.linked && choices[i].inPlace)
  const available = choices.filter((_,i) => !plan.items[i].blocked).map(c =>
    c.inPlace ? { slug:c.slug, id:c.slug, memory:true, skills:true, inPlace:true } :
    shared && c.slug === 'xyra' ? { ...c, memory:true } : c)
  const showBulk = canChoose && !done && !review && available.length > 1
  const chooseAll = (direct: boolean) => {
    // Only change the mode. Keep edited copy IDs and preferences for switching back.
    setChoices(old => old.map((c, i) => plan.items[i].blocked ? c : { ...c, inPlace: direct || undefined }))
    const editable = choices.filter((_, i) => !plan.items[i].blocked)
    setCollapsed(editable.filter(c => direct || validPersonalId(c.id, plan, editable)).map(c => c.slug))
  }
  const needsReview = !plan.resume && available.some(c => c.inPlace)
  const waiting = blocked && !available.length
  const valid = available.every(c => c.inPlace || validPersonalId(c.id, plan, available))
  const primary = done ? 'personaMove.close'
    : error || waiting ? 'personaMove.retry'
    : review ? 'personaMove.apply'
    : plan.resume ? 'personaMove.continue'
    : needsReview ? 'personaMove.review'
    : blocked ? 'personaMove.partial' : 'personaMove.confirm'
  const confirm = async () => {
    if (busy || !valid || waiting) return
    if (needsReview && !review) { setReview(true); return }
    setBusy(true)
    try {
      const { moved } = await confirmPersonaPlan(homeTarget(), plan.token, available)
      const current = useApp.getState().cfg
      if (!current || connectionKey(current) !== connection || accountStorageId() !== account) return
      setReview(false)
      setDone(true)
      refresh(available.filter(c => !c.inPlace),moved,!!plan.resume)
    } catch { setError(true) }
    finally { setBusy(false) }
  }
  const row = (name: ReactNode, tag: string, content: ReactNode) => <div className="un-row" style={{ paddingBlock: 12 }}>
    <div className="un-tx"><div className="persona-move-heading">
      <strong>{name}</strong><span className="un-pill">{tag}</span></div>{content}</div></div>
  return createPortal(<div className="am-app tangu-lovable" style={{ display: 'contents' }}>
    <div className={phone ? 'dialog-overlay persona-move un-sheet' : 'dialog-overlay persona-move'}>
      <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="persona-title" className="dialog un-dlg"
        onKeyDown={e => {
          if (e.key === 'Escape') { e.stopPropagation(); if (review && !busy && !error) setReview(false); else close(); return }
          if (e.key !== 'Tab') return
          const controls = e.currentTarget.querySelectorAll<HTMLElement>('[tabindex="0"],input:enabled,button:enabled')
          const first = controls[0], last = controls[controls.length-1]
          if (e.shiftKey && (e.target === first || e.target === dialog.current)) { e.preventDefault(); last?.focus() }
          if (!e.shiftKey && e.target === last) { e.preventDefault(); first?.focus() }
        }}>
        <div className="dialog-title" id="persona-title">{t(review ? 'personaMove.warn' : done ? (blocked ? 'personaMove.partialDone' : 'personaMove.done') : 'personaMove.title')}</div>
        <div className="un-tx" ref={list} tabIndex={0} role="region" aria-labelledby="persona-title">
          {error && <div className="agent-profile-error" role="alert">{t('personaMove.failed')}</div>}
          {!done && !review && <div className="dialog-msg">
            {plan.resume ? t('personaMove.resume') : canChoose ? <>
              <div>{t('personaMove.choose')}</div>
              <div><strong>{t('personaMove.make')}</strong> · {t('personaMove.copyEffect')}</div>
              <div><strong>{t('personaMove.direct')}</strong> · {t('personaMove.directEffect')}</div>
            </> : t('personaMove.intro')}
          </div>}
          {showBulk && <div className="persona-bulk" role="group" aria-labelledby="persona-bulk-label">
            <strong id="persona-bulk-label">{t('personaMove.bulk', { count:available.length })}</strong>
            <div>{[false, true].map(direct => <button type="button" key={String(direct)}
              disabled={busy || error} aria-pressed={available.every(c => !!c.inPlace === direct)}
              onClick={() => chooseAll(direct)}>
              {t(direct ? 'personaMove.allDirect' : 'personaMove.allCopies')}
            </button>)}</div>
          </div>}
          {plan.items.map((item,i) => {
            const name = locale === 'en' ? item.nameEn : item.name
            const original = locale === 'en' ? item.originalEn : item.original
            if (item.blocked) return <Fragment key={item.slug}>{row(original+' · '+item.slug,t('personaMove.pending'),
              <div className="dialog-msg">{t('personaMove.blocked')}</div>)}</Fragment>
            const c = choices[i]
            const portraits = plan.portraits?.[item.slug]
            // Old plans only include the proposed copy name. Don't show its
            // generated suffix on the original when no rename was recorded.
            const generated = original + (locale === 'en' ? ' (personal)' : '（个人）')
            const fallback = !item.changed?.includes('name') && name === generated ? original : name
            const current = (locale === 'en' ? portraits?.currentNameEn : portraits?.currentName) || fallback
            const comparison = portraits?.current && portraits.builtin
              ? t(portraits.current === portraits.builtin ? 'personaMove.samePortrait' : 'personaMove.differentPortrait')
              : t('personaMove.avatar')
            const personal = (label: string) => <><Portrait src={portraits?.current} name={name} />{label}</>
            const builtin = (label: string) => <><Portrait src={portraits?.builtin} name={original} />{label}</>
            const lockMemory = shared && c.slug === 'xyra'
            const title = original+' · '+item.slug
            if (review && !c.inPlace) return <Fragment key={item.slug}>{row(personal(name),t('personaMove.copy'),<div>{t('personaMove.copySummary',{id:c.id})}</div>)}</Fragment>
            const update = (patch: Partial<PersonalChoice>) => setChoices(old => old.map((x,j) => j === i ? { ...x, ...patch } : x))
            const ok = validPersonalId(c.id, plan, available)
            const canFold = showBulk && (c.inPlace || ok)
            const folded = canFold && collapsed.includes(c.slug)
            const toggle = () => setCollapsed(old => folded ? old.filter(slug => slug !== c.slug) : [...old, c.slug])
            return <Fragment key={item.slug}>
              <div className="persona-pair">
                <div>
                  <Portrait src={portraits?.current} name={current} alt={comparison} noPortrait={portraits?.noPortrait} />
                  <div>
                    <small>{done ? t(c.inPlace ? 'personaMove.previousAgent' : 'personaMove.personalAgent')
                      : t(review ? 'personaMove.beforeUpdate' : 'personaMove.currentAgent')}</small>
                    <strong>{done && !c.inPlace ? name : current}</strong>
                  </div>
                </div>
                <div>
                  <Portrait src={portraits?.builtin} name={original} alt={t('personaMove.avatar')} />
                  <div>
                    <small>{t(review ? 'personaMove.afterUpdate' : 'personaMove.newAgent')}</small>
                    <strong>{original}</strong>
                  </div>
                </div>
              </div>
              {!done && !review && !plan.resume && plan.supportsInPlace && <fieldset className="persona-mode" disabled={busy}>
                <legend>{current} · {item.slug}</legend>
                {!!item.changed?.length && <small>{t('personaMove.changed',{fields:item.changed.map(k=>t(`personaMove.${k}`)).join(locale==='en' ? ', ' : '、')})}</small>}
                <div>{[false,true].map(direct => <label key={String(direct)}>
                  <input type="radio" name={'persona-'+item.slug} checked={!!c.inPlace === direct}
                    onChange={() => {
                      update({inPlace:direct || undefined})
                      setCollapsed(old => old.filter(slug => slug !== c.slug))
                    }} />
                  {t(direct ? 'personaMove.direct' : 'personaMove.make')}
                </label>)}</div>
              </fieldset>}
              {canFold && <button type="button" className="agent-profile-link persona-fold" disabled={busy}
                aria-expanded={!folded} aria-label={current + ' · ' + t(folded ? 'personaMove.expand' : 'personaMove.collapse')}
                onClick={toggle}>{t(folded ? 'personaMove.expand' : 'personaMove.collapse')}</button>}
              {folded ? null : c.inPlace ? row(builtin((review ? current+' → ' : '')+title),t('personaMove.kept'),<>
                <div>{t('personaMove.data')}</div>
                <div className="dialog-msg">{t('personaMove.refs')}</div>
                {!!item.standIns && <div className="dialog-msg">{t('personaMove.peers',{count:item.standIns})}</div>}
                {done ? <div className="dialog-msg">{t('personaMove.updated')}</div> : <div className="persona-replace">
                  <strong>{t('personaMove.replaced')}</strong>
                  <div>{t('personaMove.fields')}</div>
                  <div>{t('personaMove.noCopy')}</div>
                </div>}
              </>) : <>
              {row(personal(done ? name+' · '+c.id : name), t('personaMove.copy'), <>
                <div className="dialog-msg">{t('personaMove.old')}</div>
                {item.cloud && <div className="dialog-msg" style={{marginTop:6}}>{t(item.slug === 'muse' ? 'personaMove.local' : item.cloud === 'history' ? 'personaMove.history' : 'personaMove.preference')}</div>}
                {!!item.standIns && <div className="dialog-msg" style={{marginTop:6}}>{t('personaMove.standIns',{count:item.standIns,name})}</div>}
                {done ? <button className="agent-profile-link" onClick={() => { close(); openAgentProfile(c.id) }}>{t('personaMove.view',{name})}</button> : <div className="persona-move-id">
                  <label style={{ display:'flex', gap:12, alignItems:'center', marginTop:11 }}>{t('personaMove.id')}
                    <input className="dialog-input" style={{ flex:1, minWidth:0, fontFamily:'var(--font-mono)' }} spellCheck={false}
                      aria-describedby={`persona-id-hint-${item.slug}`} aria-invalid={!ok} value={c.id} disabled={busy || plan.resume} maxLength={64} onChange={e => {
                        update({id:e.target.value})
                        if (collapsed.includes(c.slug)) setCollapsed(old => old.filter(slug => slug !== c.slug))
                      }} /></label>
                  <small id={`persona-id-hint-${item.slug}`} style={{ marginTop:6, color: ok ? undefined : 'var(--danger)' }}>{ok ? t('personaMove.hint',{from:item.slug,to:c.id}) :
                    t(/^[a-z0-9][a-z0-9-]{0,63}$/.test(c.id) ? 'personaMove.used' : 'personaMove.invalid')}</small></div>}
              </>)}
              {row(builtin(title),t('personaMove.stock'),<>
                {!done && <div className="dialog-msg">{t('personaMove.keep')}</div>}
                {(['memory','skills'] as const).map(k => done ? <div key={k}>{t((k === 'memory' && lockMemory || c[k]) ? (k === 'memory' ? 'personaMove.memory' : 'personaMove.skills') : k === 'memory' ? 'personaMove.clean' : 'personaMove.reset')}</div> :
                  <label key={k} className="dialog-check" style={{ display:'flex', gap:8, alignItems:'center', marginTop:9, fontSize:'var(--ui-font-body)' }}>
                    <input type="checkbox" disabled={busy || plan.resume || (k === 'memory' && lockMemory)} checked={k === 'memory' && lockMemory || c[k]} onChange={e => update({ [k]:e.target.checked })} />{t((k === 'memory' ? 'personaMove.memory' : 'personaMove.skills'))}</label>)}
                {lockMemory && <small>{t('personaMove.linked')}</small>}
                {!done && <small style={{marginTop:8}}>{t('personaMove.independent')}</small>}
              </>)}
              </>}
            </Fragment>
          })}
          {done && <>
          {updated && <p className="dialog-msg">{t('personaMove.standard')} {updated}</p>}
          <div className="dialog-msg">{t(plan.coding ? 'personaMove.coding' : 'personaMove.skill')}</div>
          <small>{t('personaMove.once')}</small></>}
        </div>
        <div className="dialog-actions">
          {!done && <button className="dialog-btn" disabled={busy} onClick={() => review && !error ? setReview(false) : close()}>{t(review && !error ? 'personaMove.back' : 'personaMove.later')}</button>}
          <button className="dialog-btn" data-primary disabled={busy || (!done && !error && !valid)}
            onClick={done ? close : error || waiting ? () => retry(n=>n+1) : confirm}>{t(primary)}</button>
        </div>
      </div>
    </div>
  </div>,document.body)
}
