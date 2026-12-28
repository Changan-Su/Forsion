import { useEffect, useState } from 'react'
import { registerMessages, useI18n } from '../i18n'
import { getCompactionSettings, setCompactionSettings } from '../services/backendService'
import type { TanguDesktopConfig } from '../types'
import { homeTarget, connectionKey } from '../services/engine/targets'
import { SettingsSwitch } from './SettingsPrimitives'

registerMessages({
  'autocompact.label': { zh: '自动压缩阈值', en: 'Auto-compact threshold' },
  'autocompact.hint': {
    zh: '上下文占到模型窗口的这个百分比时，自动把较早的对话总结成摘要、腾出空间（与输入框旁的上下文进度环同一口径）。默认 95% 相当于快满才压；1M 窗口的模型每一轮都要重读全部上下文，建议调到 20–35%（1M × 30% = 到 300k 时压缩）。对之后的新消息生效。',
    en: 'When the context reaches this share of the model’s window, earlier conversation is summarized to free up space (same scale as the context ring next to the input). The default 95% compacts only when nearly full; models with a 1M window re-read the whole context every turn, so 20–35% suits them better (1M × 30% = compacts at 300k). Applies to new messages.',
  },
  'autocompact.floor': {
    zh: '窗口较小的模型不会低于约 64k：再低就会每一轮都压。',
    en: 'For models with a smaller window the line never drops below about 64k — any lower and it would compact every turn.',
  },
  'autocompact.aria': { zh: '自动压缩阈值（占上下文窗口的百分比）', en: 'Auto-compact threshold (percent of the context window)' },
  'autocompact.reset': { zh: '恢复默认', en: 'Reset to default' },
  'autocompact.topics': { zh: '私聊按话题整理旧消息', en: 'Organize older direct chat messages by topic' },
  'autocompact.topicsHint': {
    zh: '和 Agent 私聊久了，较早的消息按话题各自整理成一份记忆；回复时只带上当前话题的那份，不把所有话题揉在一起。关掉后只用一份按时间整理的摘要。对之后的新消息生效。',
    en: 'In a long direct chat with an agent, earlier messages are organized into one memory per topic, and only the memory of the current topic is sent with each reply instead of one summary of everything. When off, a single chronological summary is used. Applies to new messages.',
  },
})

/**
 * 设置 → 模型 → 分组与显示:全局「上下文到窗口的 X% 就自动压缩」。写引擎 config.json 的 compaction.thresholdPercent
 * (GET/PUT /agent/compaction);云端 worker 的 config.json 是所有用户共用的 → writable=false,整块不露。
 * 拖动只改本地显示,松手 / 键盘抬起 / 失焦才落盘(别每个像素打一次后端)。
 */
export function AutoCompactSetting({ cfg }: { cfg: TanguDesktopConfig }) {
  const { t } = useI18n()
  const [state, setState] = useState<{ saved: number | null; def: number; topics: boolean | null } | null>(null)
  const [draft, setDraft] = useState<number | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    getCompactionSettings(homeTarget())
      .then((r) => {
        if (!alive || !r.writable) return
        // topics:老引擎的 defaults 里没有 topicMemory → null,开关不露(那个引擎没有这个功能)
        const topics = typeof r.defaults.topicMemory === 'boolean' ? (r.settings.topicMemory ?? r.defaults.topicMemory) : null
        setState({ saved: r.settings.thresholdPercent ?? null, def: r.defaults.thresholdPercent, topics })
      })
      .catch(() => { /* 老引擎没有这个路由:整块不露 */ })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在换引擎连接时重取;cfg 对象每次渲染可能是新引用
  }, [connectionKey(cfg)])

  if (!state) return null
  const value = draft ?? state.saved ?? state.def
  const commit = async (next: number | null) => {
    setDraft(null)
    if (next === state.saved) return
    try {
      const r = await setCompactionSettings(homeTarget(), { thresholdPercent: next })
      setState((cur) => cur && { ...cur, saved: r.settings.thresholdPercent ?? null }) // 只合并这一项:和话题开关的请求交错时不互相盖
      setError('')
    } catch (e: any) { setError(e?.message || String(e)) }
  }
  const release = () => { if (draft !== null) void commit(draft) }
  const toggleTopics = async (on: boolean) => {
    try {
      const r = await setCompactionSettings(homeTarget(), { topicMemory: on })
      setState((cur) => cur && { ...cur, topics: r.settings.topicMemory ?? on })
      setError('')
    } catch (e: any) { setError(e?.message || String(e)) }
  }

  return <section className="field auto-compact-setting">
    <div className="theme-opt-row">
      <div className="theme-opt-label">
        <div>{t('autocompact.label')}</div>
      </div>
      <input
        type="range" min={10} max={95} step={5} value={value} aria-label={t('autocompact.aria')}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={release} onKeyUp={release} onBlur={release}
      />
      <output className="theme-opt-val">{value}%</output>
      <button className="btn ghost sm" disabled={state.saved === null} onClick={() => void commit(null)}>{t('autocompact.reset')}</button>
    </div>
    <div className="hint">{t('autocompact.hint')}</div>
    <div className="hint">{t('autocompact.floor')}</div>
    {state.topics !== null && <>
      <div className="switch-row" style={{ minHeight: 30 }}>
        <SettingsSwitch checked={state.topics} label={t('autocompact.topics')} onChange={(on) => void toggleTopics(on)} />
        <span>{t('autocompact.topics')}</span>
      </div>
      <div className="hint">{t('autocompact.topicsHint')}</div>
    </>}
    {error && <div className="hint model-catalog-error" role="alert">{error}</div>}
  </section>
}
