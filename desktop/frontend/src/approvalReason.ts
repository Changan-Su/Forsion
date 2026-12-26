/**
 * 审批卡「这次为什么问你」:引擎 approval_request.reason 的清洗 + 文案 + 「总允许」按钮是否有效。
 * 审批事件会持久化重放,畸形 payload 不清洗 = 每次渲染都炸(同 context_info 纪律);kind 白名单外的一律丢掉。
 * 契约 C6:protected = 写凭据 / Forsion 本机配置(C4),引擎每次都问、「总允许」不落 —— 与 escalate 分开标注。
 */
import type { AnswerBy, ApprovalAddon, ApprovalBrowser, ApprovalPreviewI18n, ApprovalReason, ApprovalRemote, ApprovalRequest } from './types'

const KINDS: ReadonlySet<string> = new Set<ApprovalReason['kind']>(['custom-ask', 'escalate', 'mode', 'protected', 'control', 'always'])
const MODES: ReadonlySet<string> = new Set(['readonly', 'auto-edit', 'full-auto'])

export function sanitizeApprovalReason(raw: unknown): ApprovalReason | undefined {
  const r = raw as { kind?: unknown; rule?: unknown; mode?: unknown } | null | undefined
  const kind = r?.kind
  if (typeof kind !== 'string' || !KINDS.has(kind)) return undefined
  return {
    kind: kind as ApprovalReason['kind'],
    ...(typeof r!.rule === 'string' && r!.rule ? { rule: r!.rule.slice(0, 200) } : {}),
    ...(typeof r!.mode === 'string' && MODES.has(r!.mode) ? { mode: r!.mode as ApprovalReason['mode'] } : {}),
  }
}

/** 引擎在这些情形下**不会**把工具记进「总允许」(approvals.ts:越界写 / 受保护路径每次都确认,custom 的 ask 是
 *  用户写死的「永远问我」)。按钮却照常显示 = 又一处「界面说一套引擎做一套」。 */
export const alwaysAllowWorks = (r: ApprovalReason | undefined): boolean =>
  r?.kind !== 'escalate' && r?.kind !== 'custom-ask' && r?.kind !== 'protected' && r?.kind !== 'control' && r?.kind !== 'always'

/** 档位 id 是连字符(引擎口径),i18n 键是驼峰(既有) —— 映射写一处,别两边各拼各的。
 *  这就是输入框模式菜单的那套名字(询问我批准 / 替我批准 / 完全放行 / 自定义);Agent 档案、团队临时成员、项目设置的
 *  审批下拉也从这里取(10-25 第四轮 4.3 删掉了 Agent 页自己那套「只读 / 自动编辑 / 完全自动」,不留两份)。 */
export const MODE_KEY: Record<string, string> = {
  readonly: 'input.approval.readonly',
  'auto-edit': 'input.approval.autoEdit',
  'full-auto': 'input.approval.fullAuto',
  custom: 'input.approval.custom',
}
/** 审批下拉的选项顺序(与输入框模式菜单同序)。值是落盘的档位 id,永不改名。 */
export const APPROVAL_MODE_ORDER = ['readonly', 'auto-edit', 'full-auto', 'custom'] as const

export function approvalReasonText(r: ApprovalReason | undefined, t: (k: string, v?: Record<string, unknown>) => string): string {
  if (!r) return ''
  if (r.kind === 'custom-ask') return t('approval.why.customAsk', { rule: r.rule || '' })
  if (r.kind === 'escalate') return t('approval.why.escalate')
  if (r.kind === 'control') return t('approval.why.control')
  if (r.kind === 'protected') return t('approval.why.protected')
  if (r.kind === 'always') return t('approval.why.always')
  const m = r.mode && MODE_KEY[r.mode] ? t(MODE_KEY[r.mode]) : ''
  return m ? t('approval.why.mode', { mode: m }) : ''
}

// P1-K1
const VIAS: ReadonlySet<string> = new Set(['tunnel', 'p2p', 'lan'])
const CALLER_KINDS: ReadonlySet<string> = new Set(['phone', 'desktop'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** 名字是登记者自选的不可信串:剥控制符、零宽与双向覆写(防在审批卡上伪装成别的名字)。 */
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g

/**
 * approval_request.remote 的白名单清洗(P1 · K1;事件会持久化重放,同 sanitizeApprovalReason 纪律)。
 * 调用方三字段只在 via==='tunnel' 时收(与引擎「只在 marked && tunnel 时认调用方」同一个不变式);
 * callerUnit 过 uuid、callerKind 过枚举,二者缺一则调用方整组丢;callerName 截 120。不是对象 → undefined(卡上不写来源)。
 */
export function sanitizeApprovalRemote(raw: unknown): ApprovalRemote | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const via = typeof r.via === 'string' && VIAS.has(r.via) ? (r.via as ApprovalRemote['via']) : undefined
  const out: ApprovalRemote = via ? { via } : {}
  if (via === 'tunnel' && typeof r.callerUnit === 'string' && UUID_RE.test(r.callerUnit) && typeof r.callerKind === 'string' && CALLER_KINDS.has(r.callerKind)) {
    out.callerUnit = r.callerUnit.toLowerCase()
    out.callerKind = r.callerKind as ApprovalRemote['callerKind']
    const name = typeof r.callerName === 'string' ? r.callerName.replace(UNSAFE_CHARS, '').trim().slice(0, 120) : ''
    if (name) out.callerName = name
  }
  return out
}

/** approval_request.browser 的清洗(12-07 按网站放行;事件持久化重放,同上纪律):site 只认 http(s) 的 origin
 *  (网址的 origin 必须就是它本身),siteGrant 只认 true 且要有 site —— 卡上按钮写的就是这个网站。 */
export function sanitizeApprovalBrowser(raw: unknown): ApprovalBrowser | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  let site: string | undefined
  if (typeof r.site === 'string') {
    try { const u = new URL(r.site); if ((u.protocol === 'http:' || u.protocol === 'https:') && u.origin === r.site) site = r.site } catch { /* 不认 */ }
  }
  return { ...(site ? { site } : {}), siteGrant: r.siteGrant === true && !!site }
}

/** 网站栏与按钮上显示的名字:主机名(非默认端口带上)。 */
export function approvalSiteHost(site: string): string {
  try { return new URL(site).host } catch { return site }
}

/** 审批卡的来源行:hub 验过的调用方(callerUnit 在)→ 「来自远程会话 · 名字」,名字清洗后为空 → 「已登记设备」;
 *  否则按来路(隧道无调用方 = 账号下未识别的客户端)。remote 缺席(本机 run)→ ''(不显示)。
 *  判「是不是已验证设备」看 callerUnit 不看 callerName:登记名是自选串,可以只由零宽 / 双向符号组成 —— 服务端 trim()
 *  留着它们,桌面 / 引擎 / 渲染层的清洗把它剥成空串,名字一路被丢掉;按名字判就把验过的设备说成了「未识别」。
 *  名字是不可信串:调用方只许放进 React 文本节点,不进 dangerouslySetInnerHTML。 */
/** approval_request.addon 的清洗(插件二次拓展:工具来自哪个拓展;事件持久化重放,同上纪律):目录名、id、原插件 id 都只认非空字符串,
 *  去掉控制 / 隐形字符、截长;原插件最多认 8 个。package 缺了就整个不认(卡上不写来路,和今天一样)。 */
/** 多维表里的字(列名、格子)上卡前:换行变空格,去掉控制 / 隐形 / 改方向字符;不截长(引擎已截)。 */
export const cleanTableText = (v: string): string => v.replace(/[\r\n\t]+/g, ' ').replace(UNSAFE_CHARS, '')

/** 上卡的名字去掉控制 / 隐形 / 改方向字符(插件清单里的显示名同样不可信)、截长。 */
export const cleanApprovalText = (v: string): string => v.replace(UNSAFE_CHARS, '').trim().slice(0, 120)

export function sanitizeApprovalAddon(raw: unknown): ApprovalAddon | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const clean = (v: unknown): string => typeof v === 'string' ? v.replace(UNSAFE_CHARS, '').trim().slice(0, 200) : ''
  const pkg = clean(r.package)
  if (!pkg) return undefined
  const id = clean(r.id)
  const bases = Array.isArray(r.extends) ? r.extends.map(clean).filter(Boolean).slice(0, 8) : []
  return { package: pkg, ...(id ? { id } : {}), extends: bases }
}

/** 审批卡上「来自拓展 · …」那一行。names = 宿主换好的显示名(换不出来就是包名 / 原插件 id,由调用方给)。 */
export function approvalAddonText(a: ApprovalAddon | undefined, names: { addon: string; bases: string[] } | undefined, locale: 'zh' | 'en',
  t: (k: string, v?: Record<string, unknown>) => string): string {
  if (!a || !names) return ''
  if (!names.bases.length) return t('approval.addon.fromOnly', { addon: names.addon })
  const bases = locale === 'zh' ? names.bases.map((b) => `「${b}」`).join('')
    : names.bases.length > 1 ? `${names.bases.slice(0, -1).join(', ')} and ${names.bases[names.bases.length - 1]}` : names.bases[0]
  return t('approval.addon.from', { addon: names.addon, bases })
}

export function approvalRemoteText(r: ApprovalRemote | undefined, t: (k: string, v?: Record<string, unknown>) => string): string {
  if (!r) return ''
  if (r.callerUnit) return r.callerName ? t('approval.remote.caller', { name: r.callerName }) : t('approval.remote.device')
  if (r.via === 'tunnel') return t('approval.remote.account')
  if (r.via === 'lan') return t('approval.remote.lan')
  if (r.via === 'p2p') return t('approval.remote.p2p')
  return t('approval.remote.unknown')
}

// P1-K3
const ANSWER_VIAS: ReadonlySet<string> = new Set<AnswerBy['via']>(['local', 'tunnel', 'p2p', 'lan', 'remote', 'channel'])

/**
 * approval_result.by / inquiry_result.by 的白名单清洗(事件持久化重放,同 sanitizeApprovalReason 纪律)。via 过枚举(不认 → undefined,
 * 卡上不写「在哪答的」);callerUnit 过 uuid,**与 callerName 独立**:名字可能清洗后为空,已验证设备仍按 callerUnit 认(K1 评审同一条)。
 */
export function sanitizeAnswerBy(raw: unknown): AnswerBy | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  if (typeof r.via !== 'string' || !ANSWER_VIAS.has(r.via)) return undefined
  const out: AnswerBy = { via: r.via as AnswerBy['via'] }
  if (typeof r.callerUnit === 'string' && UUID_RE.test(r.callerUnit)) {
    out.callerUnit = r.callerUnit.toLowerCase()
    const name = typeof r.callerName === 'string' ? r.callerName.replace(UNSAFE_CHARS, '').trim().slice(0, 120) : ''
    if (name) out.callerName = name
  }
  return out
}

/**
 * 已收起的卡「在哪答的」后缀(先答先得的另一端据此看明白)。answeredHere = 本页就是答复方 → 不加(自己点的不用告诉自己);
 * remotePage = 本页以远端身份驱动别的电脑(设备页 / 手机)。
 *   已验证设备(callerUnit)→ 名字 ?「在 {device} 上」:「在已登记设备上」—— 先看 callerUnit 再看名字;
 *   本机答 + 本页是远端 →「在执行的电脑上(电脑名)」(M1B:名字取焦点展示名,缺席只写「在执行的电脑上」);通道 →「经消息通道」;其余远端来路 →「在另一台设备上」;本机答 + 本页就是本机 → 不加。
 */
export function answeredByText(
  by: AnswerBy | undefined, o: { remotePage: boolean; answeredHere: boolean; hostName?: string | null },
  t: (k: string, v?: Record<string, unknown>) => string,
): string {
  if (!by || o.answeredHere) return ''
  if (by.callerUnit) return by.callerName ? t('approval.byDevice', { device: by.callerName }) : t('approval.byRegisteredDevice')
  // hostName = 本页驱动的那台电脑在名册里的名字(焦点展示名;没有就不带括号,不拿「你的电脑」兜底凑数)
  if (by.via === 'local') return o.remotePage ? (o.hostName ? t('approval.byHostNamed', { device: o.hostName }) : t('approval.byHost')) : ''
  if (by.via === 'channel') return t('approval.byChannel')
  return t('approval.byOther')
}

/**
 * approval_request.previewI18n 的清洗(事件持久化重放,同上纪律):键只认 approval.preview.*(引擎点不到别的词条),
 * vars 只收串与有限数;有一个不对就整份丢掉 —— 卡上退回英文 preview,不渲染缺了值的句子。
 */
export function sanitizeApprovalPreviewI18n(raw: unknown): ApprovalPreviewI18n | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  if (typeof r.key !== 'string' || !/^approval\.preview\.\w+$/.test(r.key)) return undefined
  if (r.vars === undefined) return { key: r.key }
  if (!r.vars || typeof r.vars !== 'object' || Array.isArray(r.vars)) return undefined
  const vars: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(r.vars)) {
    if (typeof v === 'string') vars[k] = v.slice(0, 20_000)
    else if (typeof v === 'number' && Number.isFinite(v)) vars[k] = v
    else return undefined
  }
  return { key: r.key, vars }
}

/** 卡上那句:有结构化版且本端有这个词条 → 按界面语言;否则(旧事件 / 新引擎配旧桌面)原样的英文 preview。 */
export function approvalPreviewText(req: Pick<ApprovalRequest, 'preview' | 'previewI18n'>, t: (k: string, v?: Record<string, unknown>) => string): string {
  const p = req.previewI18n
  if (!p) return req.preview
  const tpl = t(p.key)
  // 词条里的占位符缺一个值都不用(Codex):`下线「{slug}」` 会把要删的是哪个藏起来,英文 preview 却是全的
  if (tpl === p.key || [...tpl.matchAll(/\{(\w+)\}/g)].some((m) => !p.vars || !(m[1] in p.vars))) return req.preview
  return t(p.key, p.vars)
}
