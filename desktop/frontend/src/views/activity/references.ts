// References contain lookup keys only. A chat message can include a decision
// card, but neither the URI nor the database snapshot carries an action.
export type ActivityTarget =
  | { letter:string; mailbox?:string }
  | { recipient:string; event:string }
  | { session:string; message?:string }

export function activityLink(target: ActivityTarget) {
  const params = new URLSearchParams({view:'activity'})
  for (const [key, value] of Object.entries(target)) if (value) params.set(key,value)
  return 'forsion://open?' + params
}

const id = (value: string) => typeof value === 'string' && value !== '.' && value !== '..' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value)
export function parseActivityTarget(p: Record<string,string>): ActivityTarget | null {
  const only = (...keys: string[]) => Object.keys(p).every(k => keys.includes(k))
  if (id(p.letter) && only('letter','mailbox')) {
    if (!('mailbox' in p)) return { letter:p.letter }
    if (/^[a-f0-9]{64}$/.test(p.mailbox) && /^[a-f0-9]{32}$/.test(p.letter)) return { letter:p.letter, mailbox:p.mailbox }
  }
  if (id(p.recipient) && id(p.event) && only('recipient','event')) return { recipient:p.recipient, event:p.event }
  if (id(p.session) && only('session','message')) {
    if (!('message' in p)) return { session:p.session }
    if (id(p.message)) return { session:p.session, message:p.message }
  }
  return null
}
