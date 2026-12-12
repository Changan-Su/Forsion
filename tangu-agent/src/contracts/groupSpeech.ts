/** 群聊发言落库为 `**🗣 名字**\n\n正文`(DB 无结构化发言人列)。重载时据此还原发言人身份并剥前缀。 */
const GROUP_SPEAKER_RE = /^\*\*🗣\s*([^*\n]+?)\s*\*\*\n+([\s\S]*)$/

export function readGroupSpeech(content: string): { name: string; text: string; done: boolean } | undefined {
  const match = GROUP_SPEAKER_RE.exec(content)
  if (match) return { name: match[1].trim(), ...splitDoneMark(match[2]) }
}

/** 团队成员发言末尾的 DONE(独占一行或缀在末句;与引擎 isDoneSpeech 同口径):剥掉,气泡上改用「已完成」标记。 */
export function splitDoneMark(text: string): { text: string; done: boolean } {
  const lines = text.trimEnd().split('\n')
  const last = (lines[lines.length - 1] || '').trim()
  if (last === 'DONE') return { text: lines.slice(0, -1).join('\n').trimEnd(), done: true }
  const m = /^(.*?)(?:^|\s)DONE[.。!！]?$/.exec(last)
  if (m && !/\bNOT\s+DONE[.。!！]?$/.test(last)) return { text: [...lines.slice(0, -1), m[1].trimEnd()].join('\n').trimEnd(), done: true }
  return { text, done: false }
}
