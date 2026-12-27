export function speakableText(md: string): string {
  return md
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/\|/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 4000)
}

export const FIRST_MIN_CHARS = 8
export const FIRST_WAIT_MS = 600
export const MAX_SENTENCE_CHARS = 60
export const MAX_SPOKEN_LIST_ITEMS = 6

const SENTENCE_END = /[。！？；!?;]|\.(?=\s|$)/g

const COMMA = /[，,、：:]/g

const URL_SPAN = /(?:https?:\/\/|www\.)\S*/gi
const URL_PREFIX_TAIL = /(?:^|[\s(（：:，,])(h(?:t(?:t(?:ps?)?)?)?(?::\/{0,2})?|w{1,3})$/i

const AMBIGUOUS_OPEN = /^\s*(?:`{1,3}|\||[-*+](?:\s|$)|\d+(?:[.)](?:\s|$)|[.)]?$)|#|>|\/|~|\.{1,2}\/|[A-Za-z]:\\|https?:|h(?:t(?:t(?:ps?)?)?)?$|[\w.@-]+\/\S*$)/
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/
const TABLE = /^\s*\|/
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const URL_INLINE = /\b(?:https?:\/\/|www\.)\S+/gi

export function isUnspeakableLine(line: string): boolean {
  const s = line.replace(/`/g, '').replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim()
  if (!s) return false
  if (/^(?:https?:\/\/|www\.)\S+$/i.test(s)) return true
  if (/^(?:~|\.{1,2})?\/\S*$/.test(s) || /^[A-Za-z]:\\\S*$/.test(s)) return true
  if (/^[\w.@-]+(?:\/[\w.@-]+){2,}\/?$/.test(s)) return true
  if (UUID.test(s)) return true
  if (/^[A-Za-z0-9_-]{24,}$/.test(s) && /\d/.test(s)) return true
  if (/^[0-9a-f]{7,40}$/i.test(s) && /\d/.test(s) && /[a-f]/i.test(s)) return true
  return false
}

export function cleanSentence(s: string): string {
  const out = s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^\s*>\s?/, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(URL_INLINE, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([，。！？；：、,.!?;:])/g, '$1')
    .trim()
  return /[\p{L}\p{N}]/u.test(out) ? out : ''
}

const visibleLength = (s: string): number => s.replace(/\s+/g, '').length

export interface SpeechChunker {

  push(delta: string, now: number): string[]

  tick(now: number): string[]

  flush(): string[]

  readonly started: boolean
}

// Hold ambiguous Markdown and URL prefixes until their boundaries are clear.
export function createSpeechChunker(): SpeechChunker {
  let line = ''
  let para = ''
  let fence = ''
  let list: string[] | null = null
  let emitted = 0
  let firstTokenAt: number | null = null

  const out: string[] = []
  const say = (raw: string): void => {
    const s = cleanSentence(raw)
    if (s) { out.push(s); emitted++ }
  }
  const drain = (): string[] => out.splice(0, out.length)

  const cutPara = (final: boolean): void => {
    for (;;) {
      if (!para) return
      const spans = [...para.matchAll(URL_SPAN)].map((m) => [m.index!, m.index! + m[0].length] as const)
      const inUrl = (i: number): boolean => spans.some(([a, b]) => i >= a && i < b)

      const open = !final ? spans.find(([, b]) => b === para.length) : undefined

      const prefix = !final && !open ? URL_PREFIX_TAIL.exec(para) : null
      const limit = open ? open[0] : prefix ? prefix.index + prefix[0].length - prefix[1].length : para.length
      let cut = -1
      for (const m of para.matchAll(SENTENCE_END)) {
        if (m.index! >= limit) break
        if (inUrl(m.index!)) continue
        const end = m.index! + m[0].length

        if (!final && m[0] === '.' && end === para.length) return
        cut = end
        break
      }

      if (emitted === 0) {
        for (const c of para.matchAll(COMMA)) {
          if (cut > 0 && c.index! >= cut) break
          if (c.index! >= limit) break
          if (inUrl(c.index!) || visibleLength(para.slice(0, c.index!)) < FIRST_MIN_CHARS) continue
          cut = c.index! + 1
          break
        }
      }
      if (cut > 0) {
        if (cut > MAX_SENTENCE_CHARS + 1) { cutLong(); continue }
        say(para.slice(0, cut))
        para = para.slice(cut).replace(/^\s+/, '')
        continue
      }
      if (limit > MAX_SENTENCE_CHARS) { cutLong(); continue }
      if (final) { say(para); para = '' }
      return
    }
  }

  const cutLong = (): void => {
    const head = para.slice(0, MAX_SENTENCE_CHARS)
    let at = -1
    for (let i = head.length - 1; i > 10; i--) { if (/[，,、：:\s]/.test(head[i])) { at = i + 1; break } }
    if (at < 0) at = MAX_SENTENCE_CHARS
    say(para.slice(0, at))
    para = para.slice(at).replace(/^\s+/, '')
  }

  const endList = (): void => {
    if (!list) return
    if (list.length <= MAX_SPOKEN_LIST_ITEMS) {
      for (const item of list) {
        para = item.trim()
        cutPara(true)
      }
    }
    list = null
  }

  const takeLine = (raw: string, mid: boolean): void => {
    if (mid) { para = raw.trim(); cutPara(true); return }
    const f = FENCE.exec(raw)
    if (f) {
      endList()
      if (!fence) fence = f[1]

      else if (f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = ''
      return
    }
    if (fence) return
    if (!raw.trim()) { endList(); return }
    if (TABLE.test(raw)) { endList(); return }
    const item = LIST_ITEM.exec(raw)
    if (item) {
      if (!list) list = []
      list.push(isUnspeakableLine(raw) ? '' : item[1])
      return
    }
    if (list && /^\s{2,}\S/.test(raw)) {
      if (list.length) list[list.length - 1] += ' ' + raw.trim()
      return
    }
    endList()
    if (isUnspeakableLine(raw)) return
    para = raw.trim()
    cutPara(true)
  }

  let lineMid = false
  const takeOpenLine = (): void => {
    if (fence || list || !line.trim() || (!lineMid && AMBIGUOUS_OPEN.test(line))) return
    para = line.replace(/^\s+/, '')
    const before = para.length
    cutPara(false)
    if (para.length !== before) { lineMid = true; line = para }
    para = ''
  }

  return {
    get started() { return emitted > 0 },
    push(delta, now) {
      if (!delta) return []
      if (firstTokenAt == null) firstTokenAt = now
      line += delta
      let nl: number
      while ((nl = line.indexOf('\n')) >= 0) {
        const whole = line.slice(0, nl)
        line = line.slice(nl + 1)
        takeLine(whole, lineMid)
        lineMid = false
      }
      takeOpenLine()
      return drain()
    },
    tick(now) {
      if (emitted > 0 || firstTokenAt == null || now - firstTokenAt < FIRST_WAIT_MS) return []
      if (fence || list) return []

      if (!line.trim() || (!lineMid && AMBIGUOUS_OPEN.test(line))) return []
      para = line.trim()
      line = ''
      lineMid = true
      cutPara(true)
      return drain()
    },
    flush() {
      if (line) { const l = line; line = ''; takeLine(l, lineMid); lineMid = false }
      endList()
      fence = ''
      return drain()
    },
  }
}
