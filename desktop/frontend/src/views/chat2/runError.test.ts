/**
 * 订阅直连(codex / xai)凭证过期的识别。
 *
 * 钉住两条不变式:
 * 1. 上游那句英文必须被翻译(此前它未命中任何规则 → 原样甩给用户看英文);
 * 2. 「重新登录」按钮只在**确实是订阅直连**时出现 —— 导错登录入口比不给按钮更坏,
 *    所以 Forsion 云端 / BYO-key 的鉴权错误一律不给。
 */
import { describe, expect, it } from 'vitest'
import { humanizeRunError, subLoginProvider } from './EditorialMessage'

// 用户实测报的原句(codex 直连;xAI 同样句式)
const UPSTREAM = 'Provided authentication token is expired. Please try signing in again.'
const t = (k: string) => k // 只关心命中了哪个 key,不关心译文本身

it('explains HEIC conversion failures with a localized recovery action', () => {
  expect(humanizeRunError('image_attachment_conversion_failed', t)).toContain('chat.err.imageConversion')
})

describe('订阅登录过期', () => {
  it('上游原句命中 chat.err.subExpired,而不是笼统的 chat.err.auth', () => {
    expect(humanizeRunError(UPSTREAM, t)).toContain('chat.err.subExpired')
  })

  it('原文保留在括号里供排查', () => {
    expect(humanizeRunError(UPSTREAM, t)).toContain(UPSTREAM)
  })

  it('模型 id 前缀 = provider id', () => {
    expect(subLoginProvider(UPSTREAM, 'codex/gpt-5.6-sol')).toBe('codex')
    expect(subLoginProvider(UPSTREAM, 'xai/grok-3')).toBe('xai')
  })

  it('不是订阅直连的模型 → 不给按钮(免得把人导去重登直连账号)', () => {
    expect(subLoginProvider(UPSTREAM, 'forsion/claude-sonnet-5')).toBeNull()
    expect(subLoginProvider(UPSTREAM, 'gpt-4o')).toBeNull() // 无前缀
    expect(subLoginProvider(UPSTREAM, undefined)).toBeNull()
  })

  it('别的鉴权错误不算订阅过期 —— Forsion 自家 token 过期要走 /login,不是重登直连账号', () => {
    expect(subLoginProvider('401 Unauthorized', 'codex/gpt-5.6-sol')).toBeNull()
    expect(subLoginProvider('invalid api key', 'codex/gpt-5.6-sol')).toBeNull()
    expect(humanizeRunError('401 Unauthorized', t)).toContain('chat.err.auth')
  })
})

describe('远程设备驱动外部引擎(契约 C6)', () => {
  it('engine_unavailable_remote 命中专门文案,原码留在括号里', () => {
    const out = humanizeRunError('engine_unavailable_remote', t)
    expect(out).toContain('chat.err.engineRemote')
    expect(out).toContain('engine_unavailable_remote')
  })
  it('本机的 engine_unavailable:<id>(引擎被移除)不误判成远程', () => {
    expect(humanizeRunError('engine_unavailable:codex', t)).not.toContain('chat.err.engineRemote')
  })
})

describe('额度用完 ≠ 限流', () => {
  // 引擎 openaiResponses 把 Codex usage_limit_reached 拼成这样(真实报文没有「429」字样)
  const CODEX = 'The usage limit has been reached (resets in ~45 min, at 2099-10-28T11:40:00.000Z)'
  const tv = (k: string, v?: Record<string, unknown>) => (v?.time ? `${k}[${v.time}]` : k)
  it('Codex 订阅额度用完:说额度用完并带重置时刻,不说限流', () => {
    const out = humanizeRunError(CODEX, tv)
    expect(out).toMatch(/^chat\.err\.quotaUsedAt\[/)
    expect(out).not.toContain('chat.err.rate')
  })
  it('账单配额(insufficient_quota)也是额度用完;秒级 429 仍是限流', () => {
    expect(humanizeRunError('429 insufficient_quota: You exceeded your current quota', tv)).toMatch(/^chat\.err\.quotaUsed\(/)
    expect(humanizeRunError('429 Too Many Requests: rate limit', tv)).toMatch(/^chat\.err\.rate\(/)
  })
  it('一分钟窗口的「quota exceeded」是限流', () => {
    expect(humanizeRunError('429 Quota exceeded for aiplatform.googleapis.com/online_prediction_requests_per_minute_per_base_model', tv)).toMatch(/^chat\.err\.rate\(/)
    expect(humanizeRunError('Allocated quota exceeded, please increase your quota limit.', tv)).toMatch(/^chat\.err\.rate\(/)
  })
  it('「先问我」的尾巴不给人看', () => {
    expect(humanizeRunError('usage_limit_reached [quota_fallback_ask:forsion/auto]', tv)).not.toContain('quota_fallback_ask')
  })
})

describe('外部引擎的当前模型缺 API key(DSH 只用账号登录、不选模型时每一句都这样失败)', () => {
  // DSH 0.2.2-rc.3 的原话,和引擎换成的那一句 —— 与 tangu-agent/src/engines/acpEngine.credential.test.ts 里断言的是同一句,两边一起改。
  const DSH_RAW = 'Internal error: turn failed: llm-deepseek: no API key for provider route "deepseek-official"; store DEEPSEEK_API_KEY through the credentials service (the web Models page writes it), or export DEEPSEEK_API_KEY in the launching environment'
  const WITH_OTHERS = 'engine_model_no_api_key {"engine":"Fake Harness","model":"deepseek-v4-flash","others":["DeepSeek-V4.1-Flash","DeepSeek-V4-Pro"]}: Fake Harness needs an API key for its current model ("deepseek-v4-flash") and none is set up. '
    + 'Pick another model in the model menu and send again. Other models it offers include: "DeepSeek-V4.1-Flash", "DeepSeek-V4-Pro". '
    + `[${DSH_RAW}]`
  const NO_OTHERS = 'engine_model_no_api_key {"engine":"Fake Harness","model":"deepseek-v4-flash","others":[]}: Fake Harness needs an API key for its current model ("deepseek-v4-flash") and none is set up. '
    + 'It offers no other model: sign in or add an API key in Fake Harness itself, then send again. '
    + `[${DSH_RAW}]`
  // 把传进来的变量也印出来:看得到引擎名、当前模型、可以换的模型有没有进到译文里
  const tv = (k: string, v?: Record<string, unknown>) => (k === 'chat.err.listSep' ? ' | ' : v ? `${k}${JSON.stringify(v)}` : k)

  it('有别的模型可换:点名引擎、当前模型和能换成哪些;括号里只留引擎的原话', () => {
    expect(humanizeRunError(WITH_OTHERS, tv)).toBe(
      `chat.err.engineModelNoKeyPick${JSON.stringify({ engine: 'Fake Harness', model: 'deepseek-v4-flash', others: 'DeepSeek-V4.1-Flash | DeepSeek-V4-Pro' })}(${DSH_RAW})`,
    )
  })

  it('没有别的模型:说去引擎那边登录或填 key,不叫人换模型', () => {
    const out = humanizeRunError(NO_OTHERS, tv)
    expect(out.startsWith('chat.err.engineModelNoKeyOnly{')).toBe(true)
    expect(out).toContain('"engine":"Fake Harness"')
    expect(out.endsWith(`(${DSH_RAW})`)).toBe(true)
  })

  it('句式被截断拆不开:给不点名的说法,整句留在括号里;不落到别的规则上', () => {
    const cut = WITH_OTHERS.slice(0, 140)
    expect(humanizeRunError(cut, t)).toBe(`chat.err.engineModelNoKey(${cut})`)
  })

  it('DSH 的原话没经引擎换过(老引擎):原样透出,不冒认', () => {
    expect(humanizeRunError(DSH_RAW, t)).toBe(DSH_RAW)
  })
})

describe('缺 API key 的码只认整句开头', () => {
  it('别的报错里引到这几个字,照原来的规则走', () => {
    const raw = 'Internal error: failed to read configuration field "engine_model_no_api_key:"'
    expect(humanizeRunError(raw, t)).toBe(raw)
  })
})

describe('会员档位用不了这个模型(model_tier_locked)', () => {
  const tv = (k: string, v?: Record<string, unknown>) => (v?.model ? `${k}:${v.model}` : k)
  it('裸码 → 用会话模型名说人话,不再挂机器码;不会被通用 403 规则抢走', () => {
    expect(humanizeRunError('model_tier_locked', tv, 'GPT-6 Sol')).toBe('chat.err.tierLocked:GPT-6 Sol')
    expect(humanizeRunError('model_tier_locked', tv)).toBe('chat.err.tierLockedBare')
  })
  it('HTTP 403 的 JSON 回包里带 modelName 时优先用它', () => {
    const raw = JSON.stringify({ detail: 'model_tier_locked', code: 'model_tier_locked', modelId: 'x', modelName: 'Claude Z', multiplier: 5, cap: 2.5 })
    expect(humanizeRunError(raw, tv, 'Other')).toBe('chat.err.tierLocked:Claude Z')
  })
  it('真实中英文案', async () => {
    const { translateFor } = await import('../../i18n')
    expect(humanizeRunError('model_tier_locked', (k, v) => translateFor('zh', k, v), 'GPT-6 Sol')).toBe('当前会员档位不能使用 GPT-6 Sol。升级会员或换一个模型。')
    expect(humanizeRunError('model_tier_locked', (k, v) => translateFor('en', k, v), 'GPT-6 Sol')).toBe("Your current plan can't use GPT-6 Sol. Upgrade your membership or pick another model.")
  })
  it('限时开放刚结束:有模型名时说「限时体验已于 {date} 结束」;没名字回到普通的那句', async () => {
    const { translateFor } = await import('../../i18n')
    // 服务端 SSE 那句人话(旧版看的)原样进来,也按码认、换成自己的文案
    const raw = 'Claude Fable 5.2 的限时体验已结束，当前会员档位不能再用它。 / The free trial of Claude Fable 5.2 has ended. (model_tier_locked)'
    expect(humanizeRunError(raw, (k, v) => translateFor('zh', k, v), 'Claude Fable 5.2', '11月30日')).toBe('Claude Fable 5.2 的限时体验已于 11月30日 结束。升级会员或换一个模型。')
    expect(humanizeRunError(raw, (k, v) => translateFor('en', k, v), 'Claude Fable 5.2', 'Nov 30')).toBe('The free trial of Claude Fable 5.2 ended on Nov 30. Upgrade your membership or pick another model.')
    expect(humanizeRunError(raw, tv, '', 'Nov 30')).toBe('chat.err.tierLockedBare')
  })
  it('后台提前结束(本机记着的到期还在以后):SSE 那句认得出就说「已结束」不带日期;403 JSON 带 trialEndedAt 就用它的日期', async () => {
    const { translateFor } = await import('../../i18n')
    const { trialEndedAtOf } = await import('../../services/accountQuota')
    // 服务端 modelTierLockedMessage(trialEndedAt, updateHint)的原句(server src/services/modelTierGate.ts),两边一起改;引擎 httpBrain 把 SSE 的 message 原样抛成 run 错误
    const sse = 'Claude Fable 5.2 的限时体验已结束，当前会员档位不能再用它。请换一个模型或升级会员。旧版客户端不会提前标出这些模型，建议更新到最新版 Forsion。'
      + " / The free trial of Claude Fable 5.2 has ended and your plan can't use it anymore. Pick another model or upgrade your membership."
      + " Older app versions don't mark these models in advance, so please update to the latest version of Forsion. (model_tier_locked)"
    expect(humanizeRunError(sse, (k, v) => translateFor('zh', k, v), 'Claude Fable 5.2')).toBe('Claude Fable 5.2 的限时体验已结束。升级会员或换一个模型。')
    expect(humanizeRunError(sse, (k, v) => translateFor('en', k, v), 'Claude Fable 5.2')).toBe('The free trial of Claude Fable 5.2 has ended. Upgrade your membership or pick another model.')
    const json = JSON.stringify({ detail: 'model_tier_locked', code: 'model_tier_locked', modelId: 'fable', modelName: 'Claude Fable 5.2', multiplier: 5, cap: 2.5, trialEndedAt: '2026-11-20T03:00:00.000Z' })
    expect(trialEndedAtOf(json)).toBe(Date.parse('2026-11-20T03:00:00.000Z'))
    expect(trialEndedAtOf('model_tier_locked')).toBeNull()
    expect(trialEndedAtOf(undefined)).toBeNull()
    // 普通的档位锁(没开放过)照旧
    expect(humanizeRunError('model_tier_locked', (k, v) => translateFor('zh', k, v), 'GPT-6 Sol')).toBe('当前会员档位不能使用 GPT-6 Sol。升级会员或换一个模型。')
  })
})

describe('Forsion 额度用完(token_quota_exceeded):服务端补的积分提示不进括号,开着积分也用完了换一句', () => {
  // 原文照服务端 quotaExceededMessage 拼(server src/services/tokenQuotaService.ts)
  const enable = 'token_quota_exceeded · 可在账户中心 account.forsion.net 开启「用积分继续」，用积分接着用 / Turn on "Continue with points" at account.forsion.net to keep going with your points'
  const topup = 'token_quota_exceeded · 积分也用完了，可充值积分或升级会员 / Your points have run out as well; top up points or upgrade your plan'
  it('裸码(积分帮不上:后台任务 / 组织账号 / 已到预支硬顶,或老服务端)→ 不提积分的那句', () => {
    expect(humanizeRunError('token_quota_exceeded', t)).toBe('chat.err.quota(token_quota_exceeded)')
  })
  it('开关没开 → 提「用积分继续」那句,括号里只留机器码', () => {
    expect(humanizeRunError(enable, t)).toBe('chat.err.quotaPoints(token_quota_exceeded)')
  })
  it('开着积分也用完了 → 换成积分也用完那句', () => {
    expect(humanizeRunError(topup, t)).toBe('chat.err.quotaPointsOut(token_quota_exceeded)')
  })
  it('引擎包过一层(LlmError 带状态码)也一样', () => {
    expect(humanizeRunError(`402 ${topup}`, t)).toBe('chat.err.quotaPointsOut(token_quota_exceeded)')
  })
})

it('explains actionable stream codes after reopening the session', () => {
  expect(humanizeRunError('[model_not_found] unavailable', t)).toContain('chat.err.retryModel')
  expect(humanizeRunError('[content_policy_violation] filtered', t)).toContain('chat.err.retryPolicy')
})
