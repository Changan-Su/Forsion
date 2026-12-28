/**
 * 聊天的几样零件:消息行(左右两侧)、时间行、联系人条、空状态头、会话行。
 * 本机私聊 / 团队 / 侧栏和插件的 `ctx.ui.mount*`(pluginChatParts.tsx)画的是同一份结构和类名,样式也只有一份
 * (chat2.css / orbits.css,随对话视图和侧栏一起进包);这里只有结构,数据和动作都由调用方给。
 */
import React from 'react'
import { MoreHorizontal, Pin } from 'lucide-react'
import { formatDateName, formatMessageTime, formatRowTime, formatTime } from '../../../format/time'
import { registerMessages, useI18n } from '../../../i18n'

registerMessages({
  'dm.day.today': { zh: '今天', en: 'Today' },
  'dm.day.yesterday': { zh: '昨天', en: 'Yesterday' },
  'dm.openProfile': { zh: '{name} 的资料', en: '{name}’s profile' },
})

type T = ReturnType<typeof useI18n>['t']
type DataAttrs = { [data: `data-${string}`]: string | number | undefined }
/** 原样落到元素上的属性(id、data-*、事件)。 */
export type PartAttrs = React.HTMLAttributes<HTMLElement> & DataAttrs

/** 头像回退:无图时取昵称首字(支持 CJK / emoji)。 */
export function firstChar(s?: string): string {
  const t = (s || '').trim()
  return t ? Array.from(t)[0].toUpperCase() : '?'
}

/** 把头像 / 名字变成「点了开资料卡」的入口:鼠标点、Enter / 空格都行,锚点就是它自己。 */
export function pressable(run: (anchor: HTMLElement) => void, label: string, open?: boolean): React.HTMLAttributes<HTMLElement> {
  return {
    role: 'button', tabIndex: 0, 'aria-label': label, 'aria-expanded': !!open,
    onClick: (e) => run(e.currentTarget),
    onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); run(e.currentTarget) } },
  }
}

// ── 消息行 ───────────────────────────────────────────────────────────────

/** 一条消息的外框:左侧(别人)= 头像 + 右边一列;右侧(自己)= 左边一列 + 头像。名字条的 DOM 总在,画不画由样式定。
 *  行必须是 `.t2-stream-inner` 的直接子元素(长会话跳过屏外消息按这个认)。 */
export function MessageRow({ side, rowRef, className, attrs, avatarUrl, avatar, avatarStyle, avatarAttrs, name, nameStyle, nameAttrs, colAttrs, extra, children }: {
  side: 'left' | 'right'
  rowRef?: React.Ref<HTMLDivElement>
  /** 附加类(基类由本组件给)。 */
  className?: string
  attrs?: PartAttrs
  avatarUrl?: string | null
  /** 没有图时画的东西(首字 / 图标)。 */
  avatar: React.ReactNode
  avatarStyle?: React.CSSProperties
  avatarAttrs?: PartAttrs
  name: React.ReactNode
  nameStyle?: React.CSSProperties
  nameAttrs?: PartAttrs
  colAttrs?: PartAttrs
  /** 贴着头像画的东西(角标)。 */
  extra?: React.ReactNode
  children?: React.ReactNode
}): React.ReactElement {
  const right = side === 'right'
  const face = (
    <div key="face" className={`t2-avatar${right ? ' t2-user-avatar' : ''}`} style={avatarStyle} {...avatarAttrs}>
      {avatarUrl ? <img src={avatarUrl} alt="" /> : avatar}
    </div>
  )
  const col = (
    <div key="col" className={right ? 't2-user-col' : 't2-asst-col'} {...colAttrs}>
      <div className={right ? 't2-username' : 't2-name'} style={nameStyle} {...nameAttrs}>{name}</div>
      {children}
    </div>
  )
  return (
    <div ref={rowRef} className={`${right ? 't2-userwrap' : 't2-asst'}${className ? ` ${className}` : ''}`} {...attrs}>
      {right ? [col, face] : [face, col]}
      {extra}
    </div>
  )
}

/** 头像连着角标的那一层。corner 给 null = 现在没有角标、以后可能有:那一层先包上,角标来去时头像还是同一个元素
 *  (资料卡锚在它上面)。不给 = 从来没有,结构里不多一层。 */
export const withCorner = (face: React.ReactElement, corner: React.ReactNode): React.ReactElement => (corner === undefined ? face : <span className="cp-face">{face}{corner}</span>)

/** 连着几条的合并:左侧、和上一条是同一个人、中间没隔时间行 → 不再画头像。
 *  who 缺省 = 左侧只有一个人(私聊);插在中间的整行写成 `{ id, left: false }`,后面那条重新画头像。 */
export function continuations(rows: ReadonlyArray<{ id: string; left: boolean; who?: string }>, times: { has(id: string): boolean }): Set<string> {
  const out = new Set<string>()
  rows.forEach((m, i) => {
    const prev = rows[i - 1]
    if (prev && m.left && prev.left && prev.who === m.who && !times.has(m.id)) out.add(m.id)
  })
  return out
}

// ── 时间行 ───────────────────────────────────────────────────────────────

const DAY = 86_400_000
const dayStart = (at: number): number => { const d = new Date(at); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }

/** 时间行的字:一天里第一行带日子(今天 14:02 / 昨天 21:14 / 周三 09:10 / 日期),其余只写时刻。 */
export function dmTimeLabel(at: number, withDay: boolean, t: T, now = Date.now()): string {
  if (!withDay) return formatTime(at)
  const days = Math.round((dayStart(now) - dayStart(at)) / DAY)
  if (days <= 0) return `${t('dm.day.today')} ${formatTime(at)}`
  if (days === 1) return `${t('dm.day.yesterday')} ${formatTime(at)}`
  if (days < 7) return `${formatDateName(new Date(at), 'weekdayShort')} ${formatTime(at)}`
  return formatMessageTime(at, { now })
}

export function TimeRow({ at, withDay, attrs, children }: { at: number; withDay: boolean; attrs?: PartAttrs; children?: React.ReactNode }): React.ReactElement {
  const { t } = useI18n()
  return <div className="t2-dm-time" data-dm-time="" {...attrs}>{dmTimeLabel(at, withDay, t)}{children}</div>
}

// ── 联系人条、空状态头 ─────────────────────────────────────────────────────

/** 对话顶上那一条:头像、名字、状态小字,右边一个安静的按钮(BarButton)。 */
export function ContactBarFrame({ attrs, lead, avatar, avatarAttrs, corner, name, nameAttrs, status, children }: {
  attrs?: PartAttrs
  lead?: React.ReactNode
  avatar: React.ReactNode
  avatarAttrs?: PartAttrs
  corner?: React.ReactNode
  name: string
  nameAttrs?: PartAttrs
  status?: React.ReactNode
  children?: React.ReactNode
}): React.ReactElement {
  const face = <span className="t2-dm-bar-avatar" {...avatarAttrs}>{avatar}</span>
  return (
    <div className="t2-dm-bar" {...attrs}>
      {lead}
      {withCorner(face, corner)}
      <span className="t2-dm-bar-id">
        <span className="t2-dm-bar-name" {...nameAttrs}>{name}</span>
        {status}
      </span>
      <span className="grow" />
      {children}
    </div>
  )
}

/** 联系人条右边的按钮;dot = 有事等人的小圆点。 */
export function BarButton({ dot, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & DataAttrs & { dot?: boolean }): React.ReactElement {
  return <button type="button" className="t2-dm-bar-topics" {...rest}>{children}{dot && <i className="t2-dm-wait-dot" aria-hidden="true" />}</button>
}

export function ContactHeroFrame({ attrs, avatar, corner, name, about }: { attrs?: PartAttrs; avatar: React.ReactNode; corner?: React.ReactNode; name: string; about?: string }): React.ReactElement {
  const face = <span className="t2-dm-empty-avatar">{avatar}</span>
  return (
    <div className="t2-dm-empty-hero" {...attrs}>
      {withCorner(face, corner)}
      <div className="t2-dm-empty-name">{name}</div>
      {about && <div className="t2-dm-empty-about">{about}</div>}
    </div>
  )
}

// ── 会话行 ───────────────────────────────────────────────────────────────

/** 侧栏里一位联系人 / 一个群。有 preview = 两行(名字 + 最后一句),右边时间和未读数;没有 = 单行。
 *  「⋯」悬停时盖在时间那一格上;不给 onMenu 就没有。 */
export function ConversationRow({ rowRef, twoLine, active, gone, attrs, lead, leadClass, name, preview, at, mark, tags, pinned, onOpen, menuLabel, onMenu }: {
  rowRef?: React.Ref<HTMLButtonElement>
  /** 缺省 = 有 preview 才两行。 */
  twoLine?: boolean
  active: boolean
  gone?: boolean
  attrs?: PartAttrs
  lead: React.ReactNode
  leadClass?: string
  name: string
  preview?: string
  at?: number
  /** 行尾的状态记号 / 未读数(StatusMark)。 */
  mark?: React.ReactNode
  /** 名字和时间之间的小标。 */
  tags?: React.ReactNode
  pinned?: boolean
  onOpen: () => void
  menuLabel?: string
  onMenu?: (e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>) => void
}): React.ReactElement {
  const two = twoLine ?? !!preview
  return (
    <button
      ref={rowRef}
      type="button"
      className={`t2o-row${gone ? ' t2o-row-gone' : ''}${active ? ' active' : ''}${two ? ' t2o-row--dm' : ''}`}
      data-pinned={pinned ? 'true' : undefined}
      {...attrs}
      onClick={onOpen}
    >
      <span className={`t2o-lead${leadClass ? ` ${leadClass}` : ''}`}>{lead}</span>
      {two
        ? <span className="t2o-text"><span className="t2o-name">{name}</span>{preview && <span className="t2o-preview">{preview}</span>}</span>
        : <span className="t2o-name">{name}</span>}
      {tags}
      {pinned && <Pin className="t2o-pin-mark" aria-hidden="true" />}
      {two ? <span className="t2o-meta">{at ? <span className="t2o-time">{formatRowTime(at)}</span> : null}{mark}</span> : mark}
      {onMenu && (
        <span
          className="t2o-tail"
          role="button"
          tabIndex={0}
          aria-label={menuLabel}
          title={menuLabel}
          onClick={onMenu}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onMenu(e) }}
        ><MoreHorizontal size={14} /></span>
      )}
    </button>
  )
}
