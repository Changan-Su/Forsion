/**
 * 渲染崩溃兜底:没有它时任意一处 render 抛错 = 整窗白屏,且「导出会话」只带后端日志、
 * 抓不到前端异常 → 无从诊断。包住外壳与聊天区(聊天区按 sessionId 重挂可逃离坏会话)。
 * 故意全程内联样式 + 读 document.lang:崩溃时主题 CSS/i18n 可能也已坏,兜底界面不能再依赖它们。
 */
import React from 'react'
import { noteRenderCrash } from '../coreTangu/load'
import { reloadWindow } from '../reloadWindow'

type Props = {
  children: React.ReactNode
  /** 自定义兜底(例:引导某一步坏了只换掉那一步的内容区);reset = 清掉错误、重新挂载 children */
  fallback?: (error: Error, reset: () => void) => React.ReactNode
}
type State = { error: Error | null }

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null }
  static getDerivedStateFromError(error: Error): State { return { error } }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    if (!this.props.fallback) window.tangu?.contentReady?.() // Keep Retry / Reload reachable on a failed first mount.
    console.error('[tangu] render crash:', error, info?.componentStack)
    noteRenderCrash(error) // 热更新版的 Tangu 界面开头一分钟里崩两次 → 整版退回自带的(coreTangu/load.ts)
  }
  render() {
    const { error } = this.state
    if (!error) return this.props.children
    if (this.props.fallback) return this.props.fallback(error, () => this.setState({ error: null }))
    const zh = (document.documentElement.lang || '').startsWith('zh')
    const detail = `${error.message}\n\n${error.stack || ''}`.trim()
    return (
      // data-error-boundary = 台架的唯一判据。别改成按标题文案找:「What's New」会把整份
      // CHANGELOG 渲进 DOM,里面就有历史版本引用过的「界面渲染出错」字样(2026-09-06 假红)。
      <div data-error-boundary style={{ padding: 24, maxWidth: 720, margin: '0 auto', overflow: 'auto', height: '100%', boxSizing: 'border-box' }}>
        <h3 style={{ margin: '8px 0' }}>{zh ? '界面渲染出错' : 'Something broke while rendering'}</h3>
        <p style={{ opacity: 0.8, fontSize: 'var(--ui-font-body, 13px)', margin: '4px 0 12px' }}>
          {zh ? '这一部分崩溃了。可重试、或切换/新建会话避开它;请把下面的错误发给开发者。'
              : 'This view crashed. Retry, or switch/start a new chat to avoid it; send the error below to the developer.'}
        </p>
        <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, background: 'var(--danger-light)', color: 'var(--danger)', padding: 12, borderRadius: 'var(--radius-sm)', maxHeight: 280, overflow: 'auto' }}>{detail}</pre>
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <button style={{ padding: '6px 12px' }} onClick={() => this.setState({ error: null })}>{zh ? '重试' : 'Retry'}</button>
          <button style={{ padding: '6px 12px' }} onClick={() => { try { void navigator.clipboard.writeText(detail) } catch { /* ignore */ } }}>{zh ? '复制错误' : 'Copy error'}</button>
          <button style={{ padding: '6px 12px' }} onClick={() => reloadWindow()}>{zh ? '重新加载' : 'Reload'}</button>
        </div>
      </div>
    )
  }
}
