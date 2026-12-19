import type { CallLive } from '../services/realtimeCall'

/** 做完一件之后,通话小窗安静多久再回来(浮条留着「完成」;这期间又交了新的就不回来)。 */
export const LIVE_RETURN_MS = 30_000

/** 实时操控那一行右边的小字:为什么开不了,或刚做完。引擎没报(null)当开不了。词条在 VoiceCallView 登记。 */
export function liveNote(live: CallLive, t: (key: string) => string): string {
  if (live.on) return live.justDone ? t('livecall.liveJustDone') : ''
  if (live.availability === 'ready') return ''
  return live.availability === 'companion-off' ? t('livecall.liveNeedsCompanion') : t('livecall.liveNeedsPlugin')
}
