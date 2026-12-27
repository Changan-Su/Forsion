/**
 * 多通道(微信/Telegram/QQ + 插件通道)状态 store:15s 轮询 GET /agent/channels + 设置/连接动作。
 * 与 appStore 单向解耦(经 getState() 读 cfg/tr);每次刷新把「已启用通道 → 工作区文件夹」
 * 快照写进 appStore.channelWorkspaces,供侧栏会话列表按文件夹分组(替代旧的 wechat 硬编码组)。
 * 失败纪律:云端/老后端无 /agent/channels 时静默(通道仅内置本地后端可用)。
 */
import { create } from 'zustand'
import { useApp } from './appStore'
import {
  listChannels, saveChannelConfig, connectChannel, disconnectChannel,
  type ChannelStatus, type ChannelConfigPatch, type ChannelPairing,
} from '../services/backendService'
import type { ChannelKind, WorkspaceDescriptor } from '../types'
import { homeTarget } from '../services/engine/targets'
import { currentLocale } from '../i18n'

export type { ChannelStatus }

let pollTimer: number | null = null
let unsubConn: (() => void) | null = null


/** 通道显示名(设置卡与侧栏文件夹同源)。插件通道用它自报的双语名。 */
export function channelLabel(kind: ChannelKind, plugin?: ChannelStatus['plugin']): string {
  if (plugin) return plugin.name[currentLocale()] || plugin.name.en
  const tr = useApp.getState().tr
  return tr(`channel.name.${kind}`)
}

function pushWorkspaces(channels: ChannelStatus[]): void {
  const folders: WorkspaceDescriptor[] = channels
    .filter((c) => c.enabled && c.workspace)
    .map((c) => ({ key: c.workspace, name: channelLabel(c.kind, c.plugin), kind: 'channel', channel: c.kind, path: c.workspace, system: true }))
  const prev = useApp.getState().channelWorkspaces
  // 浅比较避免每 15s 触发一次全侧栏重渲。
  const same = prev.length === folders.length && prev.every((p, i) => p.key === folders[i].key && p.name === folders[i].name && p.channel === folders[i].channel)
  if (!same) useApp.setState({ channelWorkspaces: folders })
}

interface ChannelsState {
  channels: ChannelStatus[]
  ownerNoticeEnabled?: boolean
  agentMessagesEnabled?: boolean
  available: boolean
  loaded: boolean
  refresh(): Promise<void>
  save(kind: ChannelKind, patch: ChannelConfigPatch): Promise<void>
  connect(kind: ChannelKind): Promise<{ label: string; sessionId: string; pairing?: ChannelPairing }>
  disconnect(kind: ChannelKind, accountId?: string): Promise<void>
  startPolling(): void
  stopPolling(): void
}

export const useChannels = create<ChannelsState>((set, get) => ({
  channels: [],
  available: false,
  loaded: false,

  refresh: async () => {
    if (!window.tangu?.backendStatus) return // 通道仅内置本地后端形态可用
    try {
      const r = await listChannels(homeTarget())
      // 形状防御:老后端/桩若 200 返回但缺 channels,undefined 会毒化 store,侧栏迭代直接崩(ErrorBoundary 整片吃掉会话列表)
      const channels = Array.isArray(r.channels) ? r.channels : []
      set({ channels, available: !!r.available, loaded: true, ownerNoticeEnabled: r.ownerNoticeEnabled, agentMessagesEnabled: r.agentMessagesEnabled })
      pushWorkspaces(channels)
    } catch { /* 静默:断连/云端/老后端 */ }
  },

  save: async (kind, patch) => {
    await saveChannelConfig(homeTarget(), kind, patch)
    await get().refresh()
  },

  connect: async (kind) => {
    const r = await connectChannel(homeTarget(), kind)
    await get().refresh()
    void useApp.getState().refreshSessions(useApp.getState().cfg) // 连接即新会话 → 列表立即可见
    return r
  },

  disconnect: async (kind, accountId) => {
    await disconnectChannel(homeTarget(), kind, accountId)
    await get().refresh()
  },

  startPolling: () => {
    if (pollTimer != null) return
    const tickBody = () => {
      if (useApp.getState().connState !== 'ok') return
      void get().refresh()
    }
    pollTimer = window.setInterval(tickBody, 15_000)
    // bootstrap 与轮询 effect 同时挂载时后端通常仍是 idle。监听首次连通边沿，
    // 让 Channel 工作区立即进入侧栏，而不是漏掉首拉后再等完整 15s。
    let prev = useApp.getState().connState
    unsubConn = useApp.subscribe((s) => {
      if (s.connState === 'ok' && prev !== 'ok') void get().refresh()
      prev = s.connState
    })
    tickBody()
  },

  stopPolling: () => {
    if (pollTimer != null) { window.clearInterval(pollTimer); pollTimer = null }
    unsubConn?.()
    unsubConn = null
  },
}))
