import { useEffect, useRef, useState } from 'react'
import { registerMessages, useI18n } from '../../i18n'
import { agentDrafts, mailRequest, postAgentLetter, useMailboxes, type Envelope } from '../../stores/agentMail'
import { useApp } from '../../stores/appStore'
import { letterLink } from './letterReference'
import { formatListTime } from '../../format/time'

registerMessages({
  'activity.write': { zh:'写给 Agent', en:'Write to agent' },
  'activity.fromMe': { zh:'我发出的信', en:'From me' },
  'activity.send': { zh:'发送', en:'Send' },
  'activity.subject': { zh:'主题', en:'Subject' },
  'activity.content': { zh:'正文', en:'Message' },
  'activity.delivery': { zh:'以我的身份投递到本机，不自动唤醒 Agent。', en:'Sent locally as you. Does not wake the agent.' },
  'activity.mailFailed': { zh:'未能确认信件状态，请重试', en:'Could not confirm mail status. Retry' },
  'activity.moreMail': { zh:'更多信件', en:'More mail' },
  'activity.pluginSender': { zh:'插件', en:'Plugin' },
})

export function useAgentLetters(key: string | undefined, archive: boolean) {
  const revision = useMailboxes(s => s.revision)
  const [limit, setLimit] = useState(50)
  const scope = key + '/' + archive
  const [page, setPage] = useState({ scope:'', rows:[] as Envelope[], failed:false })
  useEffect(() => { setLimit(50) }, [scope])
  useEffect(() => {
    if (!key) return
    let valid = true
    void (async () => {
      const rows: Envelope[] = []
      while (valid && rows.length < limit) {
        const batch = await mailRequest<Envelope[]>({ op:'list', recipient:key, archived:archive, offset:rows.length })
        if (!Array.isArray(batch)) throw Error()
        rows.push(...batch)
        if (batch.length < 50) break
      }
      if (valid) setPage({ scope, rows:[...new Map(rows.map(m => [m.id,m])).values()], failed:false })
    })().catch(() => { if (valid) setPage({ scope, rows:[], failed:true }) })
    return () => { valid = false }
  }, [key, scope, archive, limit, revision])
  return { rows: key && page.scope === scope ? page.rows : [], failed: !!key && page.scope === scope && page.failed,
    more: page.scope === scope && page.rows.length >= limit ? () => setLimit(n => n + 50) : null }
}

type Letter = Envelope & { body:string }
export function AgentLetter({ recipient, id, label, sender, sent }: {
  recipient:string; id:string; label:string; sender:(s:string)=>string; sent:(id:string)=>void
}) {
  const { t } = useI18n()
  const [letter, setLetter] = useState<Letter>()
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState(() => agentDrafts.get(recipient) ?? { title:'', body:'', nonce:crypto.randomUUID() })
  const { title, body, nonce } = draft
  const edit = (value: Partial<Pick<typeof draft,'title'|'body'>>) => {
    const next = { ...draft, ...value, nonce:crypto.randomUUID() }
    agentDrafts.set(recipient, next)
    setDraft(next)
    setError(false)
  }
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    setError(false)
    if (id !== 'new') void mailRequest<Letter>({ op:'read', recipient, id }).then(m => {
      if (m.id !== id) throw Error()
      if (alive.current) setLetter(m)
    }).catch(() => { if (alive.current) setError(true) })
    return () => { alive.current = false }
  }, [recipient, id, retry])
  const send = async () => {
    if (busy || !title.trim()) return
    setBusy(true)
    try {
      const message = await postAgentLetter(recipient, title, body, nonce)
      if (agentDrafts.get(recipient)?.nonce === nonce) agentDrafts.delete(recipient)
      if (alive.current) sent(message)
    } catch { if (alive.current) setError(true) }
    finally { if (alive.current) setBusy(false) }
  }
  return <section className="act-discussion act-letter">
    <small>{t('activity.recipient')} · {label}</small>
    {id === 'new' ? <>
      <h2>{t('activity.write')}</h2>
      <input aria-label={t('activity.subject')} placeholder={t('activity.subject')} maxLength={200} disabled={busy}
        value={title} onChange={e => edit({ title:e.target.value })}/>
      <textarea aria-label={t('activity.content')} placeholder={t('activity.content')} maxLength={4000} disabled={busy}
        value={body} onChange={e => edit({ body:e.target.value })}/>
      <small>{t('activity.delivery')}</small>
      <button className="btn primary" disabled={busy || !title.trim()} onClick={() => void send()}>{t('activity.send')}</button>
    </> : letter ? <>
      <h2>{letter.title}</h2>
      <small>{sender(letter.sender)} · {formatListTime(Date.parse(letter.sent_at))}</small>
      <p>{letter.body}</p>
      <button className="btn ghost sm" data-agent-reference="" onClick={() => {
        void navigator.clipboard.writeText(letterLink(id) + '&mailbox=' + recipient).then(
          () => useApp.getState().toast(t('activity.linked')),
          () => useApp.getState().toast(t('activity.saveError'),true))
      }}>{t('activity.link')}</button>
    </> : !error && t('activity.loading')}
    {error && <button className="btn ghost" disabled={busy} onClick={() => id === 'new' ? void send() : setRetry(n=>n+1)}>{t('activity.mailFailed')}</button>}
  </section>
}
