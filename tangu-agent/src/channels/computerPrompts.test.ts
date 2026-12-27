import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '../core/types.js';
import type { ChannelDriver } from './types.js';

const state = vi.hoisted(() => ({
  binding: null as any,
  settings: { enabled: true, sessions: true, locale: 'zh', approvalMode: 'auto-edit', modelId: 'model', inboxForward: { enabled: false, senders: 'all' } } as any,
  create: vi.fn(async () => {}), publish: vi.fn(async () => 1),
  sent: [] as string[], send: null as any,
  locked: false,
  runs: new Map<string, any>(), titles: new Map<string, string>(), denied: new Set<string>(), taint: vi.fn(),
}));
vi.mock('../core/db.js', () => ({
  query: vi.fn(async (sql: string, params: any[] = []) => {
    if (sql.includes('FROM tangu_wechat_bindings')) return state.binding ? [{ ...state.binding }] : [];
    if (sql.startsWith('SELECT title')) return [{ title: state.titles.get(params[0]) }];
    if (sql.includes('FROM chat_sessions')) return [{ model_id: 'model', agent_config: '{}', project_path: '/tmp/channel' }];
    return [];
  }),
}));
vi.mock('../seams/runtime.js', () => ({ deps: () => ({
  profile: { appId: 'tangu', defaultModelId: 'model', capabilities: { hostExec: true } },
  state: { getAgentConfig: async () => '{}', autoCreateSession: async () => {}, setAgentConfig: async () => {}, countSessionMessages: async () => 0 },
}) }));
vi.mock('../services/runStore.js', () => ({ createRun: state.create, getRun: async (id: string) => state.runs.get(id) ?? null, listEventsFrom: async () => [] }));
vi.mock('../services/agentLoop.js', () => ({ abortRun: vi.fn(), enqueueRun: vi.fn(), sessionHasActiveRun: () => false }));
vi.mock('../services/eventBus.js', () => ({ publish: state.publish, subscribe: () => () => {} }));
vi.mock('../services/runAdmission.js', () => ({ waitingOnUser: (_runId: string, p: Promise<unknown>) => p }));
vi.mock('../services/remoteLock.js', () => ({ remoteLocked: () => state.locked }));
vi.mock('../services/remoteOrigin.js', async (actual) => ({ ...(await actual<object>()), taintRunRemote: state.taint }));
vi.mock('../services/remotePromptPolicy.js', () => ({ remoteModeDenied: async (run: any) => state.denied.has(run.session_id) ? 'mode_entry_denied' : null }));
vi.mock('../agents/agentRegistry.js', async (actual) => ({ ...(await actual<object>()), readAgentsMeta: () => ({ defaultSlug: 'assistant' }), listAgents: async () => [], getAgent: async () => null, agentCapOf: () => null }));
vi.mock('../services/modelCatalog.js', () => ({ chatModels: async () => [], listModelCatalog: async () => ({ models: [] }) }));
vi.mock('../services/voiceMessage.js', () => ({ resolveVoiceMessage: () => ({ enabled: false }), synthesizeVoiceWav: vi.fn(), VOICE_MESSAGE_PLUGIN_ID: 'voice-message' }));
vi.mock('./config.js', () => ({ channelSettings: () => state.settings, channelWorkspaceDir: () => '/tmp/channel', saveChannelSettings: vi.fn() }));

import { requestApproval, resolveApproval, type ApprovalReason } from '../services/approvals.js';
import { requestInquiry } from '../services/inquiries.js';
import { __resetPromptIndexForTests, listPrompts, promptContent } from '../services/pendingPromptIndex.js';
import { channelMsg } from './messages.js';
import { ChannelService, REMOTE_LOCKED_CHANNEL_REPLY } from './service.js';

const zh = (key: Parameters<typeof channelMsg>[1], vars?: Record<string, string | number>) => channelMsg('zh', key, vars);
const flush = () => new Promise(resolve => setImmediate(resolve));
const bash = (command: string): ToolCall => ({ id: 'c', type: 'function', function: { name: 'run_bash', arguments: JSON.stringify({ command }) } });
const PLAN_OPTIONS = ['批准,自动开始执行', '批准,退出计划模式(手动开始)', '需要修改(在输入框写反馈)', '拒绝,保持计划模式'];

let svc: ChannelService;
const make = (kind: 'wechat' | 'telegram' = 'telegram', multiPeer = false) => new ChannelService({
  kind, multiPeer, inboxDirName: 'inbox', sessionTitle: 'Remote',
  driver: { kind, start: async () => {}, stop: () => {}, status: () => [], send: (_a, _p, text) => state.send(text) } as ChannelDriver,
});
const say = (text: string, extra: object = {}, peerId = '42') => svc.handleInbound({ accountId: 'acc', peerId, text, ...extra });

/** An ordinary message: it starts a run for the chat's own agent. */
async function reachesAgent(text: string) {
  state.create.mockClear();
  void say(text);
  await vi.waitFor(() => expect(state.create).toHaveBeenCalledOnce());
}

let asked = 0;
/** A session on the computer that waits for its user. */
async function waiting(name: string, ask: (runId: string) => Promise<unknown>, input: object = {}) {
  const runId = `run-${name}-${++asked}`; // approvals of one run queue behind each other
  state.runs.set(runId, { id: runId, session_id: name, input });
  state.titles.set(name, name);
  const answer = vi.fn();
  void ask(runId).then(answer);
  await flush();
  return { answer, id: listPrompts().find(p => p.runId === runId)?.id ?? '', runId };
}
const approval = (name: string, command = 'ls', opts: { reason?: ApprovalReason; table?: any; call?: ToolCall; preview?: string; input?: object; signal?: AbortSignal } = {}) =>
  waiting(name, runId => requestApproval(runId, opts.call ?? bash(command), opts.preview ?? '$ ' + command, opts.signal, opts.reason, undefined, undefined, opts.table && { table: opts.table }), opts.input);
const approved = expect.objectContaining({ action: 'approve' });
const rejected = expect.objectContaining({ action: 'reject' });

beforeEach(() => {
  vi.restoreAllMocks();
  __resetPromptIndexForTests();
  state.binding = { id: 'b', user_id: 'owner', channel: 'telegram', account_id: 'acc', peer_id: '42', paired_at: 1, session_id: 'chat', remote_approval_mode: 'auto-edit', is_active: true };
  state.settings.sessions = true;
  state.settings.locale = 'zh';
  state.create.mockClear();
  state.taint.mockClear();
  state.publish.mockClear();
  state.sent = [];
  state.send = async (text: string) => { state.sent.push(text); return { ok: true }; };
  state.locked = false;
  state.runs.clear();
  state.denied.clear();
  svc = make();
});

describe('approving computer tasks from chat', () => {
  it('follows the reminder: show, approve, then the next item', async () => {
    const a = await approval('Notes', 'mv a b');
    const b = await approval('Work', 'rm c');
    svc.rememberNotice('b', 'refusal', () => true);
    expect(await say('批准')).toBe(zh('deskLookFirst'));
    expect(await say(' 看看。')).toBe('');
    expect(state.sent).toEqual([`第 1 件（共 2 件），Notes，想运行命令：\n$ mv a b\n\n${zh('deskReplyVerdict')}\n${zh('deskMore')}`]);
    expect(await say('批准')).toBe(`${zh('deskApproved')}\n${zh('deskRemaining', { n: 1 })}`);
    expect(a.answer).toHaveBeenCalledWith(approved);
    expect(b.answer).not.toHaveBeenCalled();
    expect(state.publish).toHaveBeenCalledWith(a.runId, 'approval_result', expect.objectContaining({ by: { via: 'channel' } }));
    expect(await say('批准')).toBe(zh('deskStale'));
    expect(b.answer).not.toHaveBeenCalled();
    await say('show');
    expect(await say('拒绝')).toBe(zh('deskRejected'));
    expect(b.answer).toHaveBeenCalledWith(rejected);
    expect(await say('看看')).toBe(zh('deskNothing'));
    expect(state.create).not.toHaveBeenCalled();
  });

  it('approves only the item that was shown, even when its call was replaced', async () => {
    const stop = new AbortController();
    const old = await approval('Notes', 'ls', { signal: stop.signal });
    await say('看看');
    stop.abort();
    const next = await approval('Notes', 'rm -r notes');
    expect(await say('批准')).toBe(zh('deskStale'));
    expect(old.answer).toHaveBeenCalledWith(rejected);
    expect(next.answer).not.toHaveBeenCalled();
  });

  it('reports an item that the computer already answered', async () => {
    const { id, runId, answer } = await approval('Notes');
    await approval('Work');
    await say('看看');
    resolveApproval(id, { action: 'reject' }, runId);
    expect(await say('批准')).toBe(zh('deskStale'));
    await flush();
    expect(answer).toHaveBeenCalledExactlyOnceWith(rejected);
    expect(listPrompts()).toHaveLength(1);
  });

  it('shows the whole change of a file edit, in parts', async () => {
    const content = Array.from({ length: 300 }, (_, i) => 'line ' + i).join('\n');
    await approval('Notes', '', { preview: 'write a.md (2000 chars)', call: { id: 'c', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'a.md', content }) } } });
    await say('看看');
    expect(state.sent.length).toBeGreaterThan(1);
    const all = state.sent.join('\n');
    for (const line of ['line 0', 'line 150', 'line 299']) expect(all).toContain(line);
    expect(state.sent.every(t => t.length < 1900)).toBe(true);
    expect(state.sent[0]).toContain('想改文件');
    expect(state.sent.at(-1)).toContain(zh('deskReplyVerdict'));
    expect(await say('批准')).toBe(zh('deskApproved'));
  });

  it('does not approve what never arrived in full', async () => {
    const { answer } = await approval('Notes', 'x'.repeat(3000));
    state.send = async (text: string) => { state.sent.push(text); return { ok: state.sent.length !== 2 }; };
    expect(await say('看看')).toBe(zh('deskNotDelivered'));
    expect(await say('批准')).toBe(zh('deskStale'));
    await say('看看');
    expect(await say('批准')).toBe(zh('deskApproved'));
    expect(answer).toHaveBeenCalledWith(approved);
  });

  it('lets a request that is too long for chat only be rejected', async () => {
    const { answer } = await approval('Notes', 'x'.repeat(9000));
    await say('看看');
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]).toContain(zh('deskTooLong'));
    expect(await say('批准')).toBe(zh('deskTooLong'));
    expect(answer).not.toHaveBeenCalled();
    expect(await say('拒绝')).toBe(zh('deskRejected'));
    expect(answer).toHaveBeenCalledWith(rejected);
  });

  it('drops a view after ten minutes without touching the task', async () => {
    const { answer } = await approval('Notes');
    await say('看看');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 600_001);
    expect(await say('批准')).toBe(zh('deskExpired'));
    await flush();
    expect(answer).not.toHaveBeenCalled();
    expect(listPrompts()).toHaveLength(1);
    await say('看看');
    expect(await say('批准')).toBe(zh('deskApproved'));
  });

  it('hands every other message to the agent and forgets the view', async () => {
    const { answer } = await approval('Notes');
    for (const text of ['好的', 'OK', '同意你的看法']) {
      await say('看看');
      await reachesAgent(text);
    }
    await reachesAgent('批准');
    expect(answer).not.toHaveBeenCalled();
  });

  it('refuses to answer several items at once', async () => {
    const { answer } = await approval('Notes');
    await say('看看');
    expect(await say('全部批准')).toBe(zh('deskOneAtATime'));
    expect(await say('approve all')).toBe(zh('deskOneAtATime'));
    expect(answer).not.toHaveBeenCalled();
    expect(await say('批准')).toBe(zh('deskApproved'));
  });

  it('keeps protected requests and table changes for the computer', async () => {
    const protectedOne = await approval('Notes', 'cat key', { reason: { kind: 'protected' } as ApprovalReason });
    const table = await approval('Work', 'ls', { table: { rows: [] } });
    for (const { answer } of [protectedOne, table]) {
      await say('看看');
      expect(state.sent.at(-1)).toContain(zh('deskApproveOnComputer'));
      expect(await say('批准')).toBe(zh('deskApproveOnComputer'));
      expect(answer).not.toHaveBeenCalled();
      expect(await say('拒绝')).toContain(zh('deskRejected'));
      expect(answer).toHaveBeenCalledWith(rejected);
    }
  });

  it('shows nothing from a plugin session, and moves past it to the next item', async () => {
    const plugin = await approval('Plugin', 'secret command');
    const plain = await approval('Work');
    state.denied.add('Plugin');
    await say('看看');
    expect(state.sent[0]).toContain(zh('deskOnlyOnComputer'));
    expect(state.sent[0]).not.toContain('secret');
    for (const text of ['批准', '拒绝']) expect(await say(text)).toBe(zh('deskOnlyOnComputer'));
    await say('看看');
    expect(state.sent[1]).toContain('第 2 件（共 2 件），Work');
    state.denied.add('Work'); // the session changed after it was shown
    expect(await say('批准')).toBe(zh('deskOnlyOnComputer'));
    expect(plugin.answer).not.toHaveBeenCalled();
    expect(plain.answer).not.toHaveBeenCalled();
  });

  it('checks the emergency stop at every step', async () => {
    const { answer } = await approval('Notes');
    state.locked = true;
    expect(await say('看看')).toBe(REMOTE_LOCKED_CHANNEL_REPLY);
    state.locked = false;
    await say('看看');
    state.locked = true;
    for (const text of ['批准', '拒绝', '全部批准']) expect(await say(text)).toBe(REMOTE_LOCKED_CHANNEL_REPLY);
    expect(answer).not.toHaveBeenCalled();
    expect(state.sent).toHaveLength(1);
  });

  it('does not say whether anything is waiting while locked', async () => {
    svc.rememberNotice('b', 'refusal', () => false);
    state.locked = true;
    expect(await say('看看')).toBe(REMOTE_LOCKED_CHANNEL_REPLY);
  });

  it('keeps the session title on one line', async () => {
    await approval('Notes\n\u202eReply\u2028now');
    await say('看看');
    expect(state.sent[0].split('\n')[0]).toBe('第 1 件（共 1 件），Notes Reply now，想运行命令：');
  });

  it('leaves out tasks that started in a chat or on another device', async () => {
    await approval('Chat', 'ls', { input: { source: { channel: 'telegram' } } });
    await approval('Phone', 'ls', { input: { remote: { via: 'tunnel', marked: true } } });
    await reachesAgent('看看');
    expect(state.sent).toEqual([]);
  });

  it('works with channel sessions turned off', async () => {
    state.settings.sessions = false;
    const { answer } = await approval('Notes');
    await say('看看');
    expect(await say('批准')).toBe(zh('deskApproved'));
    expect(answer).toHaveBeenCalledWith(approved);
  });
});

describe('who may handle computer tasks', () => {
  it('asks an unpaired owner to pair and shows nothing', async () => {
    const { answer } = await approval('Notes', 'secret');
    state.binding.paired_at = null;
    expect(await say('看看')).toBe(zh('deskNeedsPairing'));
    state.binding.paired_at = 1;
    await say('看看');
    state.binding.paired_at = null;
    await reachesAgent('批准');
    expect(answer).not.toHaveBeenCalled();
    expect(state.sent).toHaveLength(1);
  });

  it('treats a personal WeChat login as paired', async () => {
    svc = make('wechat');
    state.binding = { ...state.binding, channel: 'wechat', paired_at: null };
    const { answer } = await approval('Notes');
    await say('看看');
    expect(await say('批准')).toBe(zh('deskApproved'));
    expect(answer).toHaveBeenCalledWith(approved);
  });

  it('gives groups, strangers and multi-peer contacts no way in', async () => {
    const { answer } = await approval('Notes', 'secret');
    for (const peer of ['-1001', '43']) for (const text of ['看看', '批准']) await say(text, {}, peer);
    svc = make('telegram', true);
    for (const text of ['看看', '批准']) await reachesAgent(text);
    expect(state.sent.join()).not.toContain('secret');
    expect(answer).not.toHaveBeenCalled();
  });

  it.each(['stop', 'account', 'exit', 'binding'])('forgets the view after %s', async how => {
    const { answer } = await approval('Notes');
    await say('看看');
    if (how === 'stop') svc.releasePending();
    if (how === 'account') svc.releasePendingFor('acc');
    if (how === 'exit') svc.detachForExit();
    if (how === 'binding') state.binding.id = 'other';
    await reachesAgent('批准');
    expect(answer).not.toHaveBeenCalled();
  });

  it('drops a verdict when the account disconnects while it is being checked', async () => {
    const { answer } = await approval('Notes');
    await say('看看');
    const reply = say('批准');
    svc.releasePendingFor('acc');
    expect(await reply).toBe('');
    expect(answer).not.toHaveBeenCalled();
  });
});

describe('the chat’s own cards', () => {
  const own = (approvalId = 'own') => (svc as any).enqueuePrompt({ kind: 'approval', key: (svc as any).peerKey('acc', '42'), accountId: 'acc', peerId: '42', runId: 'chat-run', approvalId, preview: 'own' });

  it('come first, and end a view that is open', async () => {
    const { answer } = await approval('Notes');
    await say('看看');
    own();
    await say('批准'); // answers the chat's own card
    void say('批准'); // and with that card gone, the old view must not come back
    await flush();
    expect(answer).not.toHaveBeenCalled();
    own('second');
    expect(await say('看看')).toBe(zh('deskOwnCardFirst'));
    expect(answer).not.toHaveBeenCalled();
  });

  it('take the next verdict when they arrive while an item is being sent', async () => {
    const { answer } = await approval('Notes');
    state.send = async (text: string) => { if (!state.sent.length) { state.sent.push(text); own(); } return { ok: true }; };
    await say('看看');
    await say('批准');
    expect(answer).not.toHaveBeenCalled();
  });
});

describe('answering questions and plans', () => {
  const ask = (name: string, question: string, options: string[]) => waiting(name, runId => requestInquiry(runId, { question, options, allowFreeText: true }));

  it('maps a number to its option, and marks the run as answered from outside', async () => {
    const { answer, runId } = await ask('Notes', 'Which one?', ['Red', 'Blue']);
    await say('看看');
    expect(state.sent[0]).toContain('Notes，想问你：\nWhich one?\n\n1. Red\n2. Blue\n\n' + zh('deskReplyOption'));
    expect(await say('2')).toBe(zh('deskAnswered'));
    expect(answer).toHaveBeenCalledWith('Blue');
    expect(state.taint).toHaveBeenCalledWith(runId, { marked: false });
    expect(state.create).not.toHaveBeenCalled();
  });

  it('takes free text, and lets the owner put the question off', async () => {
    const { answer } = await ask('Notes', 'What name?', []);
    await say('看看');
    expect(await say('取消')).toBe(zh('deskPostponed'));
    expect(answer).not.toHaveBeenCalled();
    await say('看看');
    expect(await say('Garden, please')).toBe(zh('deskAnswered'));
    expect(answer).toHaveBeenCalledWith('Garden, please');
  });

  it('leaves commands and stop words their meaning', async () => {
    const { answer } = await ask('Notes', 'What name?', []);
    for (const text of ['/help', '停止']) {
      await say('看看');
      await say(text);
    }
    await reachesAgent('Garden');
    expect(answer).not.toHaveBeenCalled();
  });

  it('does not swallow an ordinary message long after the question was shown', async () => {
    const { answer } = await ask('Notes', 'Which one?', ['Red', 'Blue']);
    await say('看看');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 600_001);
    await reachesAgent('What is the weather?');
    await say('看看');
    vi.spyOn(Date, 'now').mockReturnValue(now + 1_300_000);
    expect(await say('2')).toBe(zh('deskExpired'));
    expect(answer).not.toHaveBeenCalled();
  });

  it('shows the full plan and accepts a choice or requested changes', async () => {
    const plan = '# Move the notes\n' + 'step\n'.repeat(500) + 'last step';
    const propose = (name: string, text: string) => waiting(name, runId => requestInquiry(runId, { question: 'ready', options: PLAN_OPTIONS, allowFreeText: true, kind: 'plan' }, undefined, { plan: text }));
    const first = await propose('Notes', plan);
    await say('看看');
    const all = state.sent.join('\n');
    for (const text of ['计划等你确认', '# Move the notes', 'last step', '3. ' + zh('planReject')]) expect(all).toContain(text);
    expect(JSON.stringify(state.publish.mock.calls)).not.toContain('last step');
    expect(await say('3')).toBe(zh('deskAnswered'));
    expect(first.answer).toHaveBeenCalledWith(PLAN_OPTIONS[3]);
    const second = await propose('Work', plan);
    await say('看看');
    await say('Add a rollback step');
    expect(second.answer).toHaveBeenCalledWith('Add a rollback step');
  });

  it.each(['', 'x'.repeat(9000)])('keeps a plan it cannot show in full for the computer (%#)', async plan => {
    const { answer } = await waiting('Notes', runId => requestInquiry(runId, { question: 'ready', options: PLAN_OPTIONS, allowFreeText: true, kind: 'plan' }, undefined, { plan }));
    await say('看看');
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]).toContain(zh('deskAnswerOnComputer'));
    expect(await say('同意')).toBe(zh('deskOnlyOnComputer'));
    expect(await say('取消')).toBe(zh('deskPostponed')); // not "stop", which would end the chat's own task
    await say('看看');
    await reachesAgent('1');
    expect(answer).not.toHaveBeenCalled();
  });
});

it('keeps the content out of the prompt list and drops it with the prompt', async () => {
  const { id, runId } = await approval('Notes', 'secret command');
  expect(JSON.stringify(listPrompts())).not.toContain('secret');
  expect(promptContent(id, 'other-run')).toBeNull();
  expect(promptContent(id, runId)).toMatchObject({ kind: 'approval', args: expect.stringContaining('secret') });
  resolveApproval(id, { action: 'reject' }, runId);
  expect(promptContent(id, runId)).toBeNull();
});
