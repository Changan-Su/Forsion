/**
 * 私聊主对话的工具面(DIRECT_CHAT_FACE + toolRegistry.directChatDelegates):派得了任务时只留聊天、派活和一步能做完的工具。
 * 两头都钉:收松了,主对话又会自己写文件、画图,期间用户收不到回话;收错了地方(派不了任务的轮次、后台任务自己),活就没人做。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { DIRECT_CHAT_FACE } from '../core/presetTable.js';
import { directChatTasksSection, directChatWorksInline } from '../profiles/promptSections.js';
import { DM_STEER_NOTE_TASKS, NEW_TOPIC_NOTE_TASKS } from '../services/agentLoop.js';
import { captureToolStep, executeTool, getToolDefinitions, listDeferredTools, type ToolContext } from './registry.js';
import { COMPUTER_USE_CONCURRENCY_KEY, directChatDelegates, listToolProviders, registerToolProvider, resolveTools, unregisterToolProvider } from './toolRegistry.js';

const stub: any = new Proxy({}, { get: () => () => { throw new Error('stub'); } });
const profile = createTanguProfile({ sandboxMode: 'none' });

/** 不进私聊主对话的内置工具。新加一件内置工具,要么写进 DIRECT_CHAT_FACE,要么写在这里。 */
const WITHHELD = [
  // 跑命令、跑代码
  'run_bash', 'run_background', 'write_process_input', 'run_python', 'pip_install', 'run_plugin_script', 'read_only_code',
  // 写文件与版本
  'write_file', 'edit_file', 'multi_edit', 'apply_patch', 'copy_path', 'move_path', 'delete_path',
  'preview_document_revision', 'save_document_revision', 'git_commit', 'git_push', 'git_pull', 'git_publish',
  // 产出内容
  'intelligent_ui', 'list_intelligent_cards', 'intelligent_ui_html', 'generate_image', 'edit_image', 'recover_image', 'generate_video', 'edit_storyboard', 'publish_web_page', 'board_create', 'board_edit',
  'amadeus_write_note', 'manage_widget', 'home_dashboard', 'muse_space', 'plugin_sandbox', 'plugin_sandbox_inspect',
  // 操作浏览器
  'browser_search', 'browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type', 'browser_scroll', 'browser_back',
  'browser_press', 'browser_console', 'browser_screenshot', 'browser_task', 'browser_tabs', 'computer_use_browser',
  // 占住这一轮的协作,和只在自己连着干活时才用得上的
  'delegate', 'start_discussion', 'wait_discussion', 'self_brainstorm', 'hand_off_task', 'todo_write', 'todo_read',
  // 只有主人放行的活才有(workspace/runs.ts),私聊里没有
  'start_workspace_task', 'workspace_run', 'workspace_run_online', 'workspace_changes', 'workspace_push', 'workspace_delete',
  'workspace_network_run', 'workspace_read', 'workspace_write', 'workspace_edit', 'workspace_list', 'workspace_search',
  'workspace_chat_files', 'workspace_take_file', 'workspace_hand_over',
];

const host = (extra: Partial<ToolContext> = {}): ToolContext => ({
  userId: 'u1', sessionId: 's1', appId: profile.appId, profile, execMode: 'host', cwd: '/tmp', approvalMode: 'auto-edit',
  client: 'desktop/1.0.0', uiCommands: [], unlockTools: (n: string[]) => n, ...extra,
} as any);
const names = (ctx: ToolContext) => [...resolveTools(profile, ctx).keys()];
const call = (name: string, args: unknown = {}) => ({ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }) as any;

const plug = (name: string, capabilities?: any): any => ({
  name, mode: 'both', ...(capabilities ? { capabilities } : {}),
  definition: { type: 'function', function: { name, description: `test ${name}`, parameters: { type: 'object', properties: {} } } },
  execute: async () => 'ok',
});

beforeAll(() => {
  configureTangu({ host: stub, brain: stub, billing: stub, profile });
  registerToolProvider({
    id: 'test:dm-face', origin: 'plugin', tools: () => [
      plug('crm_lookup'), plug('crm_shell', { approval: 'command' }), plug('act_ui', { concurrencyKey: COMPUTER_USE_CONCURRENCY_KEY }),
      plug('clip_page', { sideEffect: 'browser' }), plug('run_bash'),
    ],
  } as any);
});
afterAll(() => { unregisterToolProvider('test:dm-face'); });

describe('私聊主对话的工具面', () => {
  it('每件内置工具都归了类,名单里没有写错的名字', () => {
    const core = new Set(listToolProviders().filter((p) => p.origin !== 'plugin').flatMap((p) => p.tools().map((t) => t.name)));
    core.add('run_plugin_script'); // 只有装了带脚本的插件时才登记
    const placed = [...DIRECT_CHAT_FACE, ...WITHHELD];
    expect(placed.filter((n, i) => placed.indexOf(n) !== i)).toEqual([]);
    expect([...core].filter((n) => !placed.includes(n))).toEqual([]);
    expect(placed.filter((n) => !core.has(n))).toEqual([]);
  });

  it('派得了任务:只剩聊天、派活和一步能做完的', () => {
    const got = names(host({ directChat: true }));
    for (const n of ['start_session', 'send_to_session', 'display_file', 'web_search', 'read_file', 'manage_schedule', 'load_tools', 'use_skill', 'crm_lookup']) expect(got, n).toContain(n);
    for (const n of [...WITHHELD, 'act_ui', 'crm_shell', 'clip_page']) expect(got, n).not.toContain(n);
    expect(directChatDelegates(host({ directChat: true }), resolveTools(profile, host({ directChat: true })))).toBe(true);
  });

  it('后台任务自己(没有私聊标记)工具齐全', () => {
    const got = names(host());
    for (const n of ['run_bash', 'write_file', 'edit_file', 'intelligent_ui_html', 'delegate', 'act_ui', 'crm_shell', 'browser_navigate']) expect(got, n).toContain(n);
  });

  it.each([
    ['会话设了不开子会话', { noChildSessions: true }],
    ['计划模式', { planMode: true }],
    ['消息通道来的轮', { runOrigin: 'channel' }],
    ['无人值守的轮', { runOrigin: 'unattended' }],
    ['这一轮要当场做完', { directChatInline: true }],
  ] as Array<[string, any]>)('%s:工具面和没有私聊标记时逐项相同', (_label, extra) => {
    const off = host(extra), on = host({ ...extra, directChat: true });
    expect(names(on)).toEqual(names(off));
    const defs = (c: ToolContext) => getToolDefinitions(c).filter((d) => d.function.name !== 'start_session');
    expect(defs(on)).toEqual(defs(off));
    expect(listDeferredTools(on)).toEqual(listDeferredTools(off));
  });

  it('语音通话委派的活、远程起的轮、Muse 手聊当场做完;本机普通私聊不是', () => {
    expect(directChatWorksInline({ voiceDelegate: true })).toBe(true);
    expect(directChatWorksInline({ remote: { deviceId: 'd' } })).toBe(true);
    expect(directChatWorksInline({ museChat: true })).toBe(true);
    expect(directChatWorksInline({ noNewTask: true })).toBe(true);
    expect(directChatWorksInline({ museChat: false, noNewTask: false })).toBe(false);
    // start_session 自己不看远程:远程起的轮要靠上面这条判定留住工具面
    expect(names(host({ remote: { deviceId: 'd' } as any }))).toContain('start_session');
  });

  it('按需目录里没有被拿掉的,load_tools 也装不回来,回话指到派任务', async () => {
    const unlocked: string[] = [];
    const ctx = host({ directChat: true, unlockTools: ((n: string[]) => { unlocked.push(...n); return n; }) as any });
    const catalog = listDeferredTools(ctx).map((t) => t.name);
    expect(catalog).toContain('send_to_session');
    for (const n of ['browser_snapshot', 'generate_image', 'publish_web_page', 'git_commit']) expect(catalog, n).not.toContain(n);
    const r = await executeTool(call('load_tools', { names: ['generate_image', 'send_to_session'] }), ctx);
    expect(unlocked).toContain('send_to_session');
    expect(unlocked).not.toContain('generate_image');
    expect(r.result).toMatch(/Not loadable in this direct chat: generate_image\..*start_session/s);
  });

  // 真实循环每一步都带工具绑定,走的是「没声明过」那条;不带绑定的内部调用走末尾那句。两条都要指路。
  it.each(['write_file', 'run_bash', 'sketch', 'act_ui'])('硬调 %s:不执行,指到 start_session / send_to_session', async (name) => {
    const ctx = host({ directChat: true });
    for (const step of [undefined, captureToolStep(ctx)]) {
      const r = await executeTool(call(name, { path: 'x.txt', content: 'x', command: 'true' }), ctx, step);
      expect(r.isError).toBe(true);
      expect(r.result).toContain('start_session');
      expect(r.result).toContain('send_to_session');
    }
  });

  it('本来就没有的名字不说成「后台任务有」', async () => {
    const r = await executeTool(call('no_such_tool'), host({ directChat: true }));
    expect(r.result).not.toContain('A background task has this tool');
  });

  it('常驻的提示和工具说明不点名拿掉的工具', () => {
    const ctx = host({ directChat: true, clientCapabilities: ['intelligent-ui.v1', 'intelligent-ui.v2'] });
    const defs = getToolDefinitions(ctx);
    const text = (n: string) => String(defs.find((d) => d.function.name === n)?.function.description);
    expect(text('start_session')).not.toContain('delegate');
    expect(text('start_session')).toContain('report its absolute path');
    expect(defs.map((d) => d.function.name)).not.toContain('intelligent_ui');
    const inline = getToolDefinitions({ ...ctx, directChatInline: true });
    expect(inline.find((d) => d.function.name === 'start_session')).toEqual(getToolDefinitions({ ...ctx, directChat: undefined }).find((d) => d.function.name === 'start_session'));
    for (const prompt of [directChatTasksSection(), directChatTasksSection({ phone: true }), DM_STEER_NOTE_TASKS, NEW_TOPIC_NOTE_TASKS]) {
      for (const n of WITHHELD) expect(prompt, n).not.toMatch(new RegExp(`\\b${n}\\b`));
    }
  });

  it('数据卡:派得了任务的私聊没有,派不了的和当场做完的照旧有', () => {
    const cards = { clientCapabilities: ['intelligent-ui.v1', 'intelligent-ui.v2'], uiCards: [{ id: 'c', title: 'c' }] } as any;
    const got = (extra: any) => names(host({ ...cards, ...extra })).filter((n) => /^(?:intelligent_ui|list_intelligent_cards)$/.test(n)).sort();
    expect(got({ directChat: true })).toEqual([]);
    for (const extra of [{}, { directChat: true, noChildSessions: true }, { directChat: true, directChatInline: true }]) expect(got(extra)).toContain('intelligent_ui');
    const ctx = host({ ...cards, directChat: true });
    expect(listDeferredTools(ctx).map((t) => t.name).filter((n) => /intelligent/.test(n))).toEqual([]);
    expect(JSON.stringify(getToolDefinitions(ctx))).not.toMatch(/intelligent_ui|list_intelligent_cards/);
  });

  it('手机上的操作当场做:只在有手机工具时写进契约', () => {
    expect(directChatTasksSection({ phone: true })).toContain('`phone_*`');
    expect(directChatTasksSection()).not.toContain('phone');
    expect(directChatTasksSection()).toContain('never that it is changed');
  });

  it('start_session 没派出去:回给模型的话写明没有任务在做', async () => {
    const start = (ctx: ToolContext) => executeTool({ id: 'c', type: 'function', function: { name: 'start_session', arguments: JSON.stringify({ title: 't', message: 'm', model: 'no/such-model' }) } }, ctx);
    const dm = await start(host({ directChat: true }));
    expect(dm.result).toMatch(/^Error: /);
    expect(dm.result).toContain('No task was started');
    expect((await start(host({}))).result).not.toContain('No task was started');
  });
});
