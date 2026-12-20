/**
 * 「主模型语音」通话的切句器:把 run 的 token 流切成一句句可以送去合成的话。
 *
 * - 首句早切:这一轮还没念过东西时,已写出 ≥ 8 个字且碰到逗号就先切;或者从第一个 token 起等了 600 ms 还没句号,
 *   手里有多少先送多少(调用方定时调 tick)。之后按句号 / 问号 / 叹号 / 分号 / 换行切,单句最长 60 字。
 * - 念不了的块不念:代码块、表格、整行是路径 / 网址 / ID 的行、超过 6 项的列表(列表前那句引子照念)。
 *   回到普通段落后接着念。
 * - 每句再过一遍 speakableText 同款的 markdown 清洗,行内网址去掉。
 *
 * 叶子模块,不 import 任何东西:tangu-agent/scripts/lib/cascade-voice-live.mjs 用 Node 的类型剥离直接加载本文件,
 * 真模型台架测的就是产品里这一份。ttsService 的 speakableText 也从这里转出。
 */

/** markdown → 可朗读纯文本:代码块整块跳过,链接/图片留文字,剥常见记号;上限 4000 字。 */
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

/** 句末:中文句号问号叹号分号、英文的 . ! ? ; 后面跟空白或到头(「3.5」「a.b」不算)。 */
const SENTENCE_END = /[。！？；!?;]|\.(?=\s|$)/g
/** 首句早切认的逗号。 */
const COMMA = /[，,、：:]/g
/** 行内网址:里面的「?」「.」不当句末,也不从中间切开(网址本身清洗时去掉)。 */
const URL_SPAN = /(?:https?:\/\/|www\.)\S*/gi
const URL_PREFIX_TAIL = /(?:^|[\s(（：:，,])(h(?:t(?:t(?:ps?)?)?)?(?::\/{0,2})?|w{1,3})$/i
/** 一行开头还看不出是不是块(列表 / 表格 / 代码 / 路径 / 网址)时先压着,等整行到齐再定。 */
const AMBIGUOUS_OPEN = /^\s*(?:`{1,3}|\||[-*+](?:\s|$)|\d+(?:[.)](?:\s|$)|[.)]?$)|#|>|\/|~|\.{1,2}\/|[A-Za-z]:\\|https?:|h(?:t(?:t(?:ps?)?)?)?$|[\w.@-]+\/\S*$)/
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/
const TABLE = /^\s*\|/
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const URL_INLINE = /\b(?:https?:\/\/|www\.)\S+/gi

/** 整行(去掉反引号、列表记号和首尾空白后)就是一个路径 / 网址 / ID。 */
export function isUnspeakableLine(line: string): boolean {
  const s = line.replace(/`/g, '').replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim()
  if (!s) return false
  if (/^(?:https?:\/\/|www\.)\S+$/i.test(s)) return true
  if (/^(?:~|\.{1,2})?\/\S*$/.test(s) || /^[A-Za-z]:\\\S*$/.test(s)) return true
  if (/^[\w.@-]+(?:\/[\w.@-]+){2,}\/?$/.test(s)) return true // a/b/c 相对路径
  if (UUID.test(s)) return true
  if (/^[A-Za-z0-9_-]{24,}$/.test(s) && /\d/.test(s)) return true // 长串 token / 哈希
  if (/^[0-9a-f]{7,40}$/i.test(s) && /\d/.test(s) && /[a-f]/i.test(s)) return true // git 提交号
  return false
}

/** 一句送合成前的清洗:行内 markdown 记号、网址去掉;只剩标点 / 空白的不念。 */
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
  /** 收一段 token 正文,返回现在就能念的句子(已清洗)。 */
  push(delta: string, now: number): string[]
  /** 定时调(~100 ms):首句等满 600 ms 还没句号时,把手里的先交出去。 */
  tick(now: number): string[]
  /** 这一段说完了(run 收尾 / 换段):剩下的全交出来。 */
  flush(): string[]
  /** 已经交出过至少一句(交出第一句之前,首句早切的规则生效)。 */
  readonly started: boolean
}

export function createSpeechChunker(): SpeechChunker {
  let line = '' // 当前还没换行的那一行
  let para = '' // 正在切的这段普通文字(只在一次处理里用,处理完总是清空)
  let fence = '' // 正在里面的代码块开头那串(``` 或 ~~~ 及其长度);空 = 不在代码块里
  let list: string[] | null = null // 正在收的列表项(清洗前)
  let emitted = 0
  let firstTokenAt: number | null = null

  const out: string[] = []
  const say = (raw: string): void => {
    const s = cleanSentence(raw)
    if (s) { out.push(s); emitted++ }
  }
  const drain = (): string[] => out.splice(0, out.length)

  /** 从 para 里切出完整的句子;final = 这段到头了,余下的也交出。 */
  const cutPara = (final: boolean): void => {
    for (;;) {
      if (!para) return
      const spans = [...para.matchAll(URL_SPAN)].map((m) => [m.index!, m.index! + m[0].length] as const)
      const inUrl = (i: number): boolean => spans.some(([a, b]) => i >= a && i < b)
      // 还在流的行里,伸到末尾的网址可能还没写完:它之后的都不看
      const open = !final ? spans.find(([, b]) => b === para.length) : undefined
      // 末尾一段可能是网址的开头(h / http / https: / ww…),还看不出来:也先不看
      const prefix = !final && !open ? URL_PREFIX_TAIL.exec(para) : null
      const limit = open ? open[0] : prefix ? prefix.index + prefix[0].length - prefix[1].length : para.length
      let cut = -1
      for (const m of para.matchAll(SENTENCE_END)) {
        if (m.index! >= limit) break
        if (inUrl(m.index!)) continue
        const end = m.index! + m[0].length
        // 末尾的「.」可能是「3.5」的前半:等下一个字
        if (!final && m[0] === '.' && end === para.length) return
        cut = end
        break
      }
      // 首句早切:≥ 8 字后的第一个逗号,比句末早就在逗号切(和 token 怎么分批无关)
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
  /** 超过 60 字还没句末:在 60 字内最后一个逗号 / 空白处切,没有就硬切。 */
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

  /** 一整行到齐了:按块类型处理。mid = 这一行前半已经当普通段落念过了,不再按块认。 */
  const takeLine = (raw: string, mid: boolean): void => {
    if (mid) { para = raw.trim(); cutPara(true); return }
    const f = FENCE.exec(raw)
    if (f) {
      endList()
      if (!fence) fence = f[1]
      // 收尾要同一种记号、不短于开头那串,后面不带别的字
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = ''
      return
    }
    if (fence) return
    if (!raw.trim()) { endList(); return }
    if (TABLE.test(raw)) { endList(); return }
    const item = LIST_ITEM.exec(raw)
    if (item) {
      if (!list) list = []
      list.push(isUnspeakableLine(raw) ? '' : item[1]) // 念不了的项也算进项数,念的时候清洗成空跳过
      return
    }
    if (list && /^\s{2,}\S/.test(raw)) { // 列表项的续行
      if (list.length) list[list.length - 1] += ' ' + raw.trim()
      return
    }
    endList()
    if (isUnspeakableLine(raw)) return
    para = raw.trim()
    cutPara(true) // 换行本身就是一处句末
  }

  /** 还没换行的这一行若明确是普通段落,先把里面已经完整的句子交出去,余下的留在 line。 */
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
      // 首句等满了:已完整的行 + 还没换行的这一行(看得出是普通段落时)一起交出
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
