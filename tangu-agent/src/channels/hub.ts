/**
 * ChannelHub:通道(内置微信/Telegram/QQ + 插件经 registerChannel 贡献的)的注册表与生命周期编排 + 收件箱转发。
 * host/standalone-only(闸门 = profile.capabilities.hostExec,与 WeChat Remote 历史一致)。
 */
import { query } from '../core/db.js';
import { isMultiAccount } from '../core/accountScope.js';
import { withKeyLock } from '../core/keyLock.js';
import { remoteLocked } from '../services/remoteLock.js';
import { noticeReply, noticeText, selectNoticeTargets, waitingOnComputer, type NoticeRequest } from './ownerNotice.js';
import { deps } from '../seams/runtime.js';
import { isPairedOwner } from './pairing.js';
import { ChannelService } from './service.js';
import { WechatChannel } from './wechat.js';
import { TelegramChannel } from './telegram.js';
import { QQChannel } from './qq.js';
import { agentMessagesChannelEnabled, CHANNEL_DIR_NAME, channelHasCredentials, channelSettings, readAgentMessagesConfig, readNoticeConfig, saveChannelSettings } from './config.js';
import type { ChannelKind, ChannelOwner, ChannelSettings, PluginChannelSpec, SendResult } from './types.js';
import { CHANNEL_KINDS } from './types.js';
import { CHANNEL_NAME } from './messages.js';
import { isProcessExiting } from '../services/runProgress.js';
import { getAgent } from '../agents/agentRegistry.js';
import { requestPresence } from '../services/presenceQuery.js';
import { appendProactiveMessage } from '../services/proactiveMessage.js';
import { agentMessageText, setAgentMessageHub, type AgentMessage, type AgentMessageHub, type AgentMessageOutcome, type DeliveryStatus } from './agentMessages.js';

/** Inbox messages sent to a channel by agents, all agents together. */
const AGENT_MESSAGES_PER_HOUR = 3;

class ChannelHub implements AgentMessageHub {
  readonly wechatDriver = new WechatChannel();
  readonly telegramDriver = new TelegramChannel();
  readonly qqDriver = new QQChannel();
  private readonly services = new Map<ChannelKind, ChannelService>();
  private readonly plugins = new Map<string, PluginChannelSpec>();
  private readonly owners = new Map<string, ChannelOwner>();
  private started = false;
  /** 停过、还没再起来的通道。 */
  private readonly stopped = new Set<ChannelKind>();

  constructor() {
    // 未绑定提示按通道语言从 messages.ts 取(service 内部),这里不再写死中文 / 英文。
    this.services.set('wechat', new ChannelService({
      kind: 'wechat',
      driver: this.wechatDriver,
      inboxDirName: 'wechat-inbox', // 历史目录名,勿改
      sessionTitle: 'WeChat Remote',
    }));
    this.services.set('telegram', new ChannelService({
      kind: 'telegram',
      driver: this.telegramDriver,
      inboxDirName: 'telegram-inbox',
      sessionTitle: 'Telegram',
    }));
    this.services.set('qq', new ChannelService({
      kind: 'qq',
      driver: this.qqDriver,
      inboxDirName: 'qq-inbox',
      sessionTitle: 'QQ',
    }));
  }

  available(): boolean { return !!deps().profile.capabilities.hostExec; }

  ensureAvailable(): void {
    if (!this.available()) throw new Error('Channels are disabled or unavailable in this profile');
  }

  /** 全部通道:内置在前,插件按注册序。 */
  kinds(): ChannelKind[] { return [...CHANNEL_KINDS, ...this.plugins.keys()]; }

  has(kind: string): boolean { return this.services.has(kind); }

  /** 插件通道的声明(内置通道 → undefined)。 */
  pluginChannel(kind: string): PluginChannelSpec | undefined { return this.plugins.get(kind); }
  /** 注册这个通道的插件(内置通道 / 没登记 → undefined)。分身只给这个插件的工具(services/accessDomain)。 */
  channelOwner(kind: string): ChannelOwner | undefined { return this.owners.get(kind); }
  /** 通道的显示名(zh/en):内置按 messages.CHANNEL_NAME,插件按它声明的 name。分身的名字「本体名 · 通道名」用它。 */
  channelName(kind: string): { zh: string; en: string } {
    const p = this.plugins.get(kind);
    if (p) return { zh: p.name.zh, en: p.name.en };
    const b = (CHANNEL_NAME as Record<string, { zh: string; en: string }>)[kind];
    return b ? { zh: b.zh.trim(), en: b.en.trim() } : { zh: kind, en: kind };
  }

  /** 插件把这个凭据键声明成 secret:状态与保存回执都不回显它(appId 内置是明文回显的)。 */
  isSecretField(kind: string, key: 'appId' | 'appSecret' | 'botToken'): boolean {
    return !!this.plugins.get(kind)?.fields.some((f) => f.key === key && f.secret);
  }

  /** 凭据是否齐全:插件通道 = 声明的字段全有值;内置走 config.channelHasCredentials。 */
  private hasCredentials(kind: ChannelKind, st: ChannelSettings): boolean {
    const p = this.plugins.get(kind);
    return p ? p.fields.every((f) => !!st[f.key]) : channelHasCredentials(kind, st);
  }

  /**
   * 插件贡献一个通道(ctx.registerChannel)。返回撤销函数:停用插件时完全停止该通道(兑现挂起)并移除。
   * 绑定表里的行原样保留 —— 插件再启用、点「连接」或第一条消息到达时照旧接上原会话。
   * owner 由 bootstrap 按发现目录给,不来自 spec。
   */
  registerChannel(spec: PluginChannelSpec, owner?: ChannelOwner): () => void {
    const kind = String(spec?.driver?.kind || '');
    if (!/^[a-z][a-z0-9-]{1,15}$/.test(kind)) throw new Error(`invalid channel kind "${kind}": lowercase [a-z0-9-], 2-16 chars, starting with a letter`);
    if (this.services.has(kind)) throw new Error(`channel "${kind}" is already registered`);
    // `<kind>bot` 是工作区目录:不许落到内置通道的目录上(we → webot、tg → tgbot 会共用微信 / Telegram 的会话);
    // config 段按 kind 当对象键读写,原型上的名字(constructor)不收。
    if (Object.values(CHANNEL_DIR_NAME).includes(`${kind}bot`) || kind in Object.prototype || kind === 'auto') throw new Error(`channel kind "${kind}" is reserved`);
    if (typeof spec.driver.verify !== 'function') throw new Error(`channel "${kind}": driver.verify() is required`);
    this.plugins.set(kind, spec);
    if (owner) this.owners.set(kind, owner);
    this.services.set(kind, new ChannelService({ kind, driver: spec.driver, inboxDirName: `${kind}-inbox`, sessionTitle: spec.name.en, name: spec.name, ...(spec.multiPeer === true ? { multiPeer: true, selfConnect: spec.selfConnect === true } : {}) }));
    // 引擎已起(运行期启用 / 重扫)→ 现在就按设置启动;还没起 → startAll 会带上它。
    if (this.started) void this.bootChannel(kind);
    return () => {
      if (this.plugins.get(kind) !== spec) return;
      this.stopChannel(kind);
      this.services.delete(kind);
      this.stopped.delete(kind);
      this.plugins.delete(kind);
      this.owners.delete(kind);
    };
  }

  service(kind: string): ChannelService {
    const s = this.services.get(kind as ChannelKind);
    if (!s) throw new Error(`unknown channel: ${kind}`);
    return s;
  }

  /** 启动所有已启用通道(引擎启动时调用;云端 profile no-op)。 */
  async startAll(): Promise<void> {
    if (this.started || !this.available()) return;
    this.started = true;
    for (const kind of this.kinds()) await this.bootChannel(kind);
  }

  private async bootChannel(kind: ChannelKind): Promise<void> {
    if (!this.available() || !this.services.has(kind)) return;
    const svc = this.service(kind);
    await svc.releaseGroupBindings().catch(() => console.warn(`[channels] ${kind} 检查群聊绑定失败`));
    if (this.services.get(kind) !== svc) return;
    // 修复前改过审批档的老绑定还停在旧档(只在建绑定时写过一次):启动时按设置对齐一次 —— 只收紧不放宽。
    // 启动不是用户动作,设置值还可能来自兜底链(微信 legacy env / 旧段 / 缺省 auto-edit),不能借它把老绑定放宽。
    await svc.syncApprovalMode(channelSettings(kind).approvalMode, { narrowOnly: true })
      .catch((e: any) => console.warn(`[channels] ${kind} 审批档同步失败:`, e?.message || e));
    if (channelSettings(kind).enabled && this.services.get(kind) === svc) {
      await this.startChannel(kind).catch((e: any) => console.warn(`[channels] ${kind} 启动失败:`, e?.message || e));
    }
  }

  stopAll(): void {
    for (const kind of this.kinds()) this.stopChannel(kind);
    this.started = false;
  }

  async startChannel(kind: ChannelKind): Promise<void> {
    this.ensureAvailable();
    const svc = this.service(kind);
    // receive 立即返回 '':入站按 peer 串行分派后放手,run 回复经 driver.send 推送 —— 不占住驱动的轮询循环
    // (微信 / Telegram 的轮询都 await 这个回调;旧版 await 到 run 出第一条回复,期间的「停止」/status 读不到)。
    await svc.driver.start((msg) => svc.receive(msg));
    this.stopped.delete(kind);
    svc.startSettling();
  }

  /** 启动恢复处理完上次留下的 run 之后调:各通道照欠账表接回 / 补发(还没起来的通道由 startChannel 自己开始)。 */
  settleOwed(): void {
    for (const svc of this.services.values()) svc.kickSettling();
  }

  /**
   * 通道**完全停止**(禁用 / 断开):停传输层 + 中止并释放全部挂起(待批审批按拒绝、询问答「通道已停止」)。
   * 引擎退出时只放手(detachForExit):在飞 run 由 drainRunsForExit 按停因收尾、排队的留在库里,下次启动续上后把结果发回来。
   * 退出时也中止的话,run 会记上取消请求,重启后按「有人要它停」收尾,任务既不续、联系人也等不到回话。
   */
  stopChannel(kind: ChannelKind): void {
    const svc = this.services.get(kind);
    if (!svc) return;
    svc.driver.stop();
    this.stopped.add(kind);
    if (isProcessExiting()) svc.detachForExit();
    else svc.releasePending();
  }

  /** 连接之后调:断开只停驱动、不改「启用」,再连接时 applySettings 看不到变化,不会重启它。 */
  async resumeStopped(kind: ChannelKind): Promise<void> {
    if (this.stopped.has(kind) && channelSettings(kind).enabled) await this.startChannel(kind);
  }

  /**
   * 只重启传输层(换凭据 / 启用):**不** releasePending。service 实例常驻、驱动是同一个对象,run 订阅、待答卡片、
   * 回复出口都留着,答复与结果照样经重启后的驱动走。旧版这里走 stopChannel,退订全部 run:在等 ask_user / 计划审阅的
   * run 永远等下去,用户随后的答复被当成新任务,在跑任务的结果也丢了。启动失败只记日志(卡片仍可在桌面端作答,审批照常超时)。
   */
  async restartChannel(kind: ChannelKind): Promise<void> {
    this.ensureAvailable();
    this.service(kind).driver.stop();
    await this.startChannel(kind);
  }

  /**
   * 应用设置变更:保存 + 热生效(enabled 关 / 凭据清空 → 完全停止;开启 / 凭据变更 → 重启传输层;
   * 审批档 → 同步到该通道全部绑定,已连接的会话下一条消息起就按新档)。
   */
  async applySettings(kind: ChannelKind, patch: Partial<ChannelSettings>): Promise<ChannelSettings> {
    const before = channelSettings(kind);
    const after = saveChannelSettings(kind, patch);
    if (!this.available()) return after;
    // 同步失败不挡后面的启停:通道 run 按「设置与绑定取更严」定档(service.channelRunApprovalMode),收紧已经生效;
    // 放宽要等下次同步成功。失败必须留痕 —— 否则用户放宽了档却一直按旧档问,无从查起。
    if (patch.approvalMode !== undefined) {
      await this.service(kind).syncApprovalMode(after.approvalMode)
        .catch((e: any) => console.warn(`[channels] ${kind} 审批档同步到绑定失败(通道 run 仍按设置与绑定中更严的一档跑;放宽要等下次同步成功):`, e?.message || e));
    }
    const credsChanged = (patch.botToken !== undefined && patch.botToken !== before.botToken)
      || (patch.appId !== undefined && patch.appId !== before.appId)
      || (patch.appSecret !== undefined && patch.appSecret !== before.appSecret);
    // 凭据被清空 = 完全停止,不是重启:驱动 start 见不到凭据直接早退(传输层就此停着),不 releasePending 的话
    // 挂着的询问永远等、审批要干等 10 分钟才超时拒绝、run 的结果无处可发。
    if (!after.enabled || (credsChanged && !this.hasCredentials(kind, after))) {
      this.stopChannel(kind);
    } else if (!before.enabled || credsChanged) {
      await this.restartChannel(kind).catch((e: any) => console.warn(`[channels] ${kind} 启动失败:`, e?.message || e));
    }
    return after;
  }

  private readonly reminded = new Set<string>();
  private firstNoticePendingWrite = false;

  /** `only` limits the search to some channels and ignores the channel picked for reminders. */
  private async noticeTargets(userId: string, only?: (kind: ChannelKind) => boolean) {
    const config = readNoticeConfig();
    const bindings = await Promise.all([...this.services].map(async ([kind, svc]) => {
      if (svc.multiPeer || !config.enabled(kind) || only?.(kind) === false) return null;
      const binding = await svc.activeBinding(userId).catch(() => null); // 一个通道读不出来,别的照样能用
      return binding?.peer_id ? { kind, svc, binding, peer: binding.peer_id } : null;
    }));
    const current = readNoticeConfig();
    const targets = bindings.flatMap(row => {
      if (!row || this.services.get(row.kind) !== row.svc) return [];
      const { kind, svc, binding, peer } = row;
      const at = Number(binding.owner_last_inbound_at);
      return [{
        ...row, enabled: current.enabled(kind) && svc.driver.status().some(s => s.running), multiPeer: svc.multiPeer, busy: svc.hasPendingCard(binding.account_id, peer),
        lastInbound: binding.owner_last_inbound_at != null && Number.isSafeInteger(at) && at >= 0 ? at : null,
        hours: svc.driver.proactiveWindowHours,
      }];
    });
    return { settings: current.settings, ...selectNoticeTargets(targets, only ? 'auto' : current.settings.channel, Date.now()) };
  }

  async ownerNoticeStatus(userId: string) {
    const { settings, ready, reason } = await this.noticeTargets(userId);
    const locked = remoteLocked();
    return { ...settings, available: !locked && ready.length > 0, reason: locked ? 'locked' : reason };
  }

  private async markFirstNotice(): Promise<void> {
    this.firstNoticePendingWrite = true;
    await query(`INSERT INTO global_settings ("key", value) VALUES ('owner_notice_sent', '1') ON CONFLICT ("key") DO NOTHING`);
    this.firstNoticePendingWrite = false;
  }

  /** A lost HTTP response must not turn a retry into a second delivery. */
  async noticeOwner(userId: string, input: NoticeRequest): Promise<boolean> {
    if (isMultiAccount() || !this.available() || remoteLocked()) return false;
    return withKeyLock('owner-notice', async () => {
      if (this.firstNoticePendingWrite) await this.markFirstNotice();
      const first = !(await query<unknown[]>(`SELECT 1 FROM global_settings WHERE "key" = 'owner_notice_sent'`)).length;
      const tried = new Set<string>();
      for (;;) {
        const { settings, ready } = await this.noticeTargets(userId);
        if (!settings.enabled || remoteLocked() || (tried.size && settings.channel !== 'auto')) return false;
        const target = ready.find(t => !tried.has(t.kind) && !t.svc.hasPendingCard(t.binding.account_id, t.peer));
        if (!target) return false;
        const pending = waitingOnComputer();
        const ids = new Set(pending.map(p => p.id));
        for (const id of this.reminded) if (!ids.has(id)) this.reminded.delete(id);
        if (new Set(pending.map(p => p.sessionId)).size !== input.count) return false;
        // Already delivered, but the desktop never got the answer.
        if (pending.every(p => this.reminded.has(p.id))) return true;
        if (!pending.some(p => !this.reminded.has(p.id) && Date.now() - p.createdAt >= 60_000)) return false;

        // The owner may have changed while the other channels were being read.
        const owner = await target.svc.activeBinding(userId);
        if (owner?.id !== target.binding.id || owner.peer_id !== target.peer || remoteLocked()
          || target.svc.hasPendingCard(target.binding.account_id, target.peer)) { tried.add(target.kind); continue; }
        const text = noticeText(input, first, isPairedOwner(target.kind, owner, target.svc.multiPeer));
        const result = await target.svc.driver.send(target.binding.account_id, target.peer, text);
        if (result.ok === true) {
          for (const id of ids) this.reminded.add(id);
          target.svc.rememberNotice(target.binding.id, noticeReply(input), () => waitingOnComputer().some(p => ids.has(p.id)));
          if (first) await this.markFirstNotice().catch(() => console.warn('[channels] Could not record first reminder'));
          return true;
        }
        if (result.ok !== false || settings.channel !== 'auto') return false;
        tried.add(target.kind);
      }
    });
  }

  /** Goes by settings alone: a dropped connection must not change the tool definition agents see. */
  agentMessageSettings() {
    const config = readNoticeConfig();
    const settings = readAgentMessagesConfig();
    return {
      enabled: settings.enabled,
      channels: this.kinds().filter(kind => !this.service(kind).multiPeer && config.enabled(kind)).map(kind => ({
        kind, name: this.channelName(kind), hours: this.service(kind).driver.proactiveWindowHours,
        selected: agentMessagesChannelEnabled(settings, kind),
      })),
    };
  }

  agentMessageKinds() {
    if (isMultiAccount() || !this.available()) return [];
    try {
      const { enabled, channels } = this.agentMessageSettings();
      return enabled ? channels.filter(c => c.selected) : [];
    } catch { return []; } // unreadable settings count as off
  }

  async deliverAgentMessage(m: AgentMessage): Promise<AgentMessageOutcome> {
    const may = (kind: ChannelKind) => !remoteLocked() && this.agentMessageKinds().some(c => c.kind === kind);
    const note = (channel?: string, status?: DeliveryStatus) => query(`UPDATE inbox_messages SET delivery = ? WHERE id = ?`,
      [channel && status ? JSON.stringify({ channel, status }) : null, m.inboxId]);
    // One at a time, so messages sent together cannot all see a free place under the limit.
    return withKeyLock('agent-messages', async () => {
      const tried = new Set<ChannelKind>();
      let failed: ChannelKind | undefined;
      for (let checked = false; ;) {
        if (remoteLocked() || !this.agentMessageKinds().length) return { result: 'off' };
        const ready = (await this.noticeTargets(m.userId, may)).ready.filter(t => !tried.has(t.kind));
        const target = ready.find(t => t.kind === m.channel) ?? ready[0];
        if (target && m.forwarded && this.forwardsInbox(target.kind, m.senderId)) {
          if (failed) await note();
          return { result: 'forwarded', channel: target.kind };
        }
        if (!checked) {
          if (await this.agentMessagesThisHour(m.userId) >= AGENT_MESSAGES_PER_HOUR) return { result: 'limit' };
          if (!m.userAsked && await requestPresence() !== true) return { result: 'computer' };
          checked = true;
          continue; // asking the desktop takes a while, so look at the channels again
        }
        if (!target) {
          // Forwarding also tries channels that look out of reach here, so the letter must not say that nothing was sent.
          const relay = m.forwarded ? await this.forwardingChannel(m.userId, m.senderId) : undefined;
          if (relay) {
            if (failed) await note();
            return { result: 'forwarded', channel: relay };
          }
          if (failed) return { result: 'failed', channel: failed };
          if (m.channel) await note(m.channel, 'failed');
          return { result: 'unreachable', channel: m.channel };
        }
        tried.add(target.kind);
        const text = await this.renderAgentMessage(m);
        // Written before sending. If the engine stops halfway, the message still counts and is shown as uncertain.
        await note(target.kind, 'unconfirmed');
        const owner = await target.svc.activeBinding(m.userId);
        if (owner?.id !== target.binding.id || owner.peer_id !== target.peer || !may(target.kind)
          || target.svc.hasPendingCard(target.binding.account_id, target.peer)) { await note(failed, failed && 'failed'); continue; }
        // The message may itself ask for a reply such as “approve”. That reply must not decide the computer task last shown in this chat.
        target.svc.dropComputerView();
        let sent: SendResult | undefined;
        try { sent = await target.svc.driver.send(target.binding.account_id, target.peer, text); } catch { /* may have arrived */ }
        if (sent?.ok === false) { failed ??= target.kind; await note(failed, 'failed'); continue; }
        if (sent?.ok !== true) return { result: 'unconfirmed', channel: target.kind };
        await note(target.kind, 'sent').catch(() => {});
        // The reply goes to the channel session, which has to know what it answers.
        if (owner.session_id && owner.session_id !== m.sessionId) {
          await appendProactiveMessage({ sessionId: owner.session_id, agentSlug: m.senderId, content: text, origin: 'proactive:channel', ask: false })
            .catch(() => console.warn('[channels] Could not add the agent message to the channel session'));
        }
        return { result: 'sent', channel: target.kind };
      }
    });
  }

  private async forwardingChannel(userId: string, senderKey: string): Promise<ChannelKind | undefined> {
    for (const kind of this.kinds()) {
      const svc = this.service(kind);
      if (!svc.multiPeer && this.forwardsInbox(kind, senderKey) && (await svc.activeBinding(userId))?.peer_id) return kind;
    }
    return undefined;
  }

  private async agentMessagesThisHour(userId: string): Promise<number> {
    const since = new Date(Date.now() - 3600_000).toISOString().slice(0, 19).replace('T', ' ');
    const rows = await query<any[]>(`SELECT delivery FROM inbox_messages WHERE user_id = ? AND created_at >= ? AND delivery IS NOT NULL`, [userId, since]);
    return rows.filter(r => JSON.parse(String(r.delivery)).status !== 'failed').length;
  }

  private async renderAgentMessage(m: AgentMessage): Promise<string> {
    const [agent, rows] = await Promise.all([
      getAgent(m.senderId).catch(() => null),
      query<any[]>(`SELECT title FROM chat_sessions WHERE id = ? AND user_id = ?`, [m.sessionId, m.userId]).catch(() => []),
    ]);
    return agentMessageText(m.title, m.body, agent?.name || m.senderId, String(rows[0]?.title ?? ''));
  }

  /** 各通道状态汇总(供设置 UI;secrets 不回显,只给布尔)。 */
  async statusAll(userId: string): Promise<any[]> {
    const out: any[] = [];
    for (const kind of this.kinds()) {
      if (!this.services.has(kind)) continue; // 插件通道在上一轮 await 期间被停用
      const svc = this.service(kind);
      const plugin = this.plugins.get(kind);
      const st = channelSettings(kind);
      const { binding, groupReleased } = await svc.bindingStatus(userId).catch(() => ({ binding: null, groupReleased: false }));
      out.push({
        kind,
        enabled: st.enabled,
        sessions: st.sessions,
        agentSlug: st.agentSlug,
        modelId: st.modelId,
        imageModelId: st.imageModelId,
        ttsModelId: st.ttsModelId,
        ttsVoice: st.ttsVoice,
        approvalMode: st.approvalMode,
        locale: st.locale ?? null,
        inboxForward: st.inboxForward,
        credentials: {
          botTokenSet: !!st.botToken,
          appIdSet: !!st.appId,
          appSecretSet: !!st.appSecret,
          appId: this.isSecretField(kind, 'appId') ? '' : st.appId || '',
        },
        runtime: svc.driver.status(),
        connectedSessionId: binding?.session_id || null,
        // 活跃绑定的账号 id:断开连接必须用它(iLink 可存多账号,runtime[0] 未必是活跃绑定那个)。
        accountId: binding?.account_id || null,
        peerBound: !!binding?.peer_id,
        paired: isPairedOwner(kind, binding, svc.multiPeer),
        pairingSupported: svc.pairingSupported,
        pairingExpiresAt: svc.pairingExpiry(binding?.id),
        groupReleased,
        workspace: svc.workspaceDir(),
        // 插件通道:设置卡按它画(名称 / 提示 / 凭据字段);内置通道没有这项。
        ...(plugin ? { plugin: { name: plugin.name, hint: plugin.hint ?? null, fields: plugin.fields.map((f) => ({ key: f.key, label: f.label, secret: !!f.secret })), multiPeer: plugin.multiPeer === true, owner: this.owners.get(kind) ?? null } } : {}),
      });
    }
    return out;
  }

  /**
   * 把媒体发到某会话所连接的通道 peer(builtin 工具/插件 SDK 用)。
   * 按 session 反查活跃绑定的 channel,再委派对应通道。
   */
  async sendMediaForSession(userId: string, sessionId: string, buffer: Buffer, opts: { kind: 'image' | 'file'; fileName: string }, signal?: AbortSignal): Promise<SendResult> {
    const rows = await query<any[]>(
      `SELECT channel FROM tangu_wechat_bindings WHERE session_id = ? AND user_id = ? AND is_active = TRUE ORDER BY updated_at DESC LIMIT 1`,
      [sessionId, userId],
    );
    const kind = (rows[0]?.channel || '') as ChannelKind;
    if (!kind || !this.services.has(kind)) {
      return { ok: false, error: 'This session is not connected to any channel (no active binding). The user must connect a channel in Tangu Desktop settings and make this the connected session.' };
    }
    return this.service(kind).sendMediaForSession(userId, sessionId, buffer, opts, signal);
  }

  /** 本会话是否连接着某个通道(有活跃绑定)——工具门禁用(channel_send_* 只在通道会话暴露)。失败 → false。 */
  async isChannelSession(userId: string, sessionId: string): Promise<boolean> {
    return (await this.channelBinding(userId, sessionId)) === true;
  }

  /** 同上,但查不出来 → null。隐私边界(画像、human/MEMORY.md 不进通道)用这个:读失败不等于没绑定,按连着算。 */
  async channelBinding(userId: string, sessionId: string): Promise<boolean | null> {
    if (!this.available()) return false;
    try {
      const rows = await query<any[]>(
        `SELECT 1 AS one FROM tangu_wechat_bindings WHERE session_id = ? AND user_id = ? AND is_active = TRUE LIMIT 1`,
        [sessionId, userId],
      );
      return rows.length > 0;
    } catch {
      return null;
    }
  }

  private forwardsInbox(kind: ChannelKind, senderKey: string): boolean {
    const { enabled, inboxForward } = channelSettings(kind);
    return enabled && inboxForward.enabled && (inboxForward.senders === 'all' || inboxForward.senders.includes(senderKey));
  }

  /**
   * 收件箱转发:把一条收件箱消息推送到所有「已启用 + 开了转发 + 发件人在允许名单」的通道。
   * 与 Channel Session 完全独立(sessions 关闭也照转)。fire-and-forget,失败只记日志。
   */
  forwardInbox(input: { userId: string; title: string; body?: string; senderKind: 'agent' | 'system' | 'server'; senderId?: string }): void {
    if (!this.available()) return;
    const senderKey = input.senderKind === 'agent' ? (input.senderId || '') : input.senderKind;
    const text = [`📥 ${input.title}`, (input.body || '').trim()].filter(Boolean).join('\n\n').slice(0, 3500);
    for (const kind of this.kinds()) {
      if (!this.forwardsInbox(kind, senderKey)) continue;
      const svc = this.service(kind);
      svc.dropComputerView(); // same reason as in deliverAgentMessage
      void svc.sendToOwner(input.userId, text).then((r) => {
        if (!r.ok) console.warn(`[channels] inbox 转发到 ${kind} 失败:`, r.error);
      }).catch((e: any) => console.warn(`[channels] inbox 转发到 ${kind} 失败:`, e?.message || e));
    }
  }
}

export const channelHub = new ChannelHub();
setAgentMessageHub(channelHub);

export async function startChannels(): Promise<void> {
  await channelHub.startAll();
}

export function settleOwedChannelReplies(): void {
  channelHub.settleOwed();
}

export function stopChannels(): void {
  channelHub.stopAll();
}
