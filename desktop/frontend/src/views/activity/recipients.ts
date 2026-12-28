/** 动态头部标题切换器的选项:「我」+ 每个 Agent(未读 = 小洛书互动未读 + Agent 信箱未读),重名带 slug。 */
export type RecipientPerson = { key: string; uid: string; unread: number }

export type RecipientOption =
  | { kind: 'me'; value: null; label: string; count: 0; current: boolean }
  | { kind: 'error'; value: string; label: string; count: 0; current: true }
  | { kind: 'agent'; value: string; slug: string; label: string; count: number; current: boolean }

export function recipientOptions(input: {
  uid: string | null
  /** 当前 uid 对应的人;找不到时补一行不可选的错误项 */
  personUid: string | null | undefined
  agents: readonly RecipientPerson[]
  name: (uid: string) => string
  me: string
  error: string
}): RecipientOption[] {
  const { uid, personUid, agents, name } = input
  const current = uid ? personUid ?? uid : null
  const out: RecipientOption[] = [{ kind: 'me', value: null, label: input.me, count: 0, current: current === null }]
  if (uid && !personUid) out.push({ kind: 'error', value: uid, label: input.error, count: 0, current: true })
  for (const p of agents) {
    const label = name(p.uid)
    const duplicate = agents.some(other => other.uid !== p.uid && name(other.uid) === label)
    const slug = p.key.slice(6)
    out.push({ kind: 'agent', value: p.uid, slug, label: duplicate ? label + ' · ' + slug : label, count: p.unread, current: current === p.uid })
  }
  return out
}
