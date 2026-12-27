/** 笔记里嵌的多维表(`![[x.db]]`):表本身,和它自己的「共享 / 发布」入口。 */
import { createContext } from 'react'
import { useTableShare } from '../../../components/useTableShare'
import { fileReferenceKey } from '../../store/fileIdentity'
import { useDbStore } from '../../store/dbStore'
import { DatabaseEmbed } from './DatabaseEmbed'

/** 这篇内容里的表给不给分享入口。缺省不给:仪表盘和插件的笔记面也用同一套块,只有自家的笔记编辑器开。 */
export const ShareTables = createContext(false)

export function EmbeddedDatabase({ target, pagePath, placement, initialView, readOnly, share, onViewChange }: {
  /** 笔记里写的引用,可能只是文件名。 */
  target: string
  pagePath: string
  placement: string
  initialView?: string | null
  readOnly?: boolean
  /** 给「共享 / 发布」入口。仪表盘直接摆的表、插件画布不给。 */
  share?: boolean
  onViewChange: (viewName: string | null) => void
}) {
  // 分享的是引用解析到的那个文件:同名的表可能在别的文件夹,改名和移动后条目里的路径也会跟着变
  const key = fileReferenceKey(pagePath, target)
  const path = useDbStore((s) => (s.entries[key]?.status === 'ok' ? s.entries[key].path : null)) ?? ''
  const identity = useDbStore((s) => s.entries[key]?.identity)
  const { viewActions, onPublishView, card } = useTableShare(share && !readOnly ? path : '', { identity, embedded: true })
  return (
    <>
      <DatabaseEmbed target={target} pagePath={pagePath} placement={placement} initialView={initialView} readOnly={readOnly}
        onViewChange={onViewChange} viewActions={viewActions} onPublishView={onPublishView} />
      {card}
    </>
  )
}
