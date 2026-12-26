import { registerMessages } from '../../i18n'
import type { RunErrorKind } from '../../../../../tangu-agent/src/contracts/runErrorKind'

registerMessages({
  'childs.why.rate_limit': { zh: '被限流', en: 'rate limited' },
  'childs.why.quota': { zh: '额度或余额用完了', en: 'out of quota or credits' },
  'childs.why.auth': { zh: '登录失效了', en: 'sign-in expired' },
  'childs.why.network': { zh: '网络不通', en: 'network error' },
  'childs.why.context': { zh: '对话太长', en: 'conversation too long' },
  'childs.why.other': { zh: '出错了', en: 'something went wrong' },
})

export const whyKey = (kind: RunErrorKind | undefined): string => `childs.why.${kind || 'other'}`
