/**
 * 过程分段的证据(11-28 方案 B):看图段的缩略图、改文件段的芯片点开。ToolGroup 只认 ProcessEvidence 这个接口,
 * 读字节走附件同一条路(InlineFiles 的 useMediaSrc / targetFor:本机读盘、沙箱读工作区),读不到就不出这一格。
 */
import React, { useEffect, useRef, useState } from 'react'
import type { DisplayFile, TanguDesktopConfig } from '../../types'
import { targetFor, useMediaSrc, useCreationEntry, type ExecMode } from '../../components/InlineFiles'
import type { PreviewTarget } from '../../components/WorkspaceFilePreview'
import { viewableProps } from '../../components/ImageViewer'
import type { ProcessEvidence } from '../../components/ToolGroup'

/** 引擎按会话工作目录解析相对路径(view_image:「relative to cwd or absolute」),这里照做。导出给单测。 */
export function resolveIn(cwd: string | undefined, p: string): string {
  if (!cwd || /^([/~]|[A-Za-z]:[\\/]|\\\\)/.test(p)) return p
  const sep = cwd.includes('\\') && !cwd.includes('/') ? '\\' : '/'
  return cwd.replace(/[\\/]+$/, '') + sep + p.replace(/^\.[\\/]/, '')
}

interface Ctx { cfg: TanguDesktopConfig; sessionId: string; execMode: ExecMode; cwd?: string; onOpenPreview?: (t: PreviewTarget) => void }

const fileOf = (ctx: Ctx, path: string, name: string): DisplayFile => ({ name, path: ctx.execMode === 'host' ? resolveIn(ctx.cwd, path) : path })

/** 进视口才读字节:一条长回答里几十张图,翻到了才读。 */
const LazyThumb: React.FC<{ ctx: Ctx; path: string; name: string }> = ({ ctx, path, name }) => {
  const ref = useRef<HTMLSpanElement>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    if (seen || !ref.current) return
    if (typeof IntersectionObserver === 'undefined') { setSeen(true); return }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); io.disconnect() } }, { rootMargin: '200px' })
    io.observe(ref.current)
    return () => io.disconnect()
  }, [seen])
  return seen ? <LoadedThumb ctx={ctx} path={path} name={name} /> : <span ref={ref} className="tool-thumb" aria-hidden="true" />
}

const LoadedThumb: React.FC<{ ctx: Ctx; path: string; name: string }> = ({ ctx, path, name }) => {
  const entry = useCreationEntry(ctx.sessionId)
  const f = fileOf(ctx, path, name)
  const { src, failed, setFailed } = useMediaSrc(f, ctx.cfg, ctx.sessionId, ctx.execMode, 'image', true)
  if (failed) return null
  return (
    <span className="tool-thumb" title={name}>
      {src && <img src={src} alt={name} draggable={false} onError={() => setFailed(true)} {...viewableProps({ name, edit: { sessionId: ctx.sessionId, canvas: entry?.images } })} />}
    </span>
  )
}

/** 证据接口:对话层按会话 memo 一份(组件身份随它稳定)。 */
export function processEvidence(ctx: Ctx): ProcessEvidence {
  const Thumb: React.FC<{ path: string; name: string }> = ({ path, name }) => <LazyThumb ctx={ctx} path={path} name={name} />
  return {
    Thumb,
    openFile: ctx.onOpenPreview ? (path, name) => ctx.onOpenPreview!(targetFor(fileOf(ctx, path, name), ctx.cfg, ctx.sessionId, ctx.execMode)) : undefined,
  }
}
