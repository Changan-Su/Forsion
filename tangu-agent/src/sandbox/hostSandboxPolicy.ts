/** Trusted instance policy. Request bodies/tool arguments cannot select or weaken it. */
import { configExists, loadRawConfig } from '../core/config.js';
import { isMultiAccount } from '../core/accountScope.js';
import { normalizeHostSandbox, type HostSandboxConfig } from './hostSandbox.js';
import type { ToolContext } from '../tools/toolTypes.js';

export function resolveHostSandboxPolicy(): HostSandboxConfig {
  // 多账号模式:不起任何子进程(core/hostSpawn.ts),宿主沙箱的 helper 也起不了 —— 文件工具一律在进程内做,
  // 隔离靠账号文件夹的读写根(services/accessDomain.ts)。账号自己的 config.json 选不了这一项。
  if (isMultiAccount()) return normalizeHostSandbox(undefined);
  const config = loadRawConfig();
  if ((config === null && configExists()) || Array.isArray(config)) throw new Error('Invalid config.json: cannot determine local sandbox policy');
  return normalizeHostSandbox(config?.hostSandbox);
}

export function isHostSandboxRestricted(ctx?: Pick<ToolContext, 'hostSandbox' | 'execMode'>): boolean {
  if (ctx?.execMode && ctx.execMode !== 'host') return false;
  return (ctx?.hostSandbox ?? resolveHostSandboxPolicy()).mode !== 'off';
}

// Default deny: newly registered tools need an explicit review of their execution path.
// Only core providers may supply these names (enforced in toolRegistry.resolveTools).
const COVERED_TOOLS = new Set([
  'run_bash', 'read_file', 'write_file', 'edit_file', 'multi_edit', 'list_dir',
  'view_image', 'read_document', 'run_background', 'list_processes',
  'read_process_output', 'write_process_input', 'kill_process',
  // Trusted, Agent-scoped application-state brokers; no arbitrary filesystem arguments.
  'remember', 'manage_human', 'manage_harness', 'log_event', 'read_log', 'search_sessions', 'read_session',
  // 只读固定路径 <共享域>/computer-history/(不收模型给的路径);Muse 周期跑 execMode:host,开了宿主沙箱不列就整个没了。
  'read_computer_history',
  // 只读本 run 的循环状态(上下文占用 / 已花 token / 步数)与一条固定的会话汇总查询;不收路径、不执行任何东西。
  'session_status',
  // 只经 brain 请求 Forsion 云端的几条固定接口(账号额度 / 积分 / 反馈);不收路径、不碰本机文件。
  'forsion_account', 'forsion_account_action',
  // 只返回编进引擎的一段固定文字(Forsion 自家产品速查);不收路径、不碰本机文件。
  // 唯一联网的一支 topic whats_new(只 GET forsion.net 固定的更新动态接口)在宿主沙箱里不发请求,只回链接(forsionGuide.ts 判 isHostSandboxRestricted)。
  'forsion_guide',
  // Confined by their own, narrower sandbox (sandbox/workspaceSandbox.ts); they appear only in runs of a workspace task.
  'start_workspace_task', 'workspace_run', 'workspace_run_online', 'workspace_changes', 'workspace_push', 'workspace_delete',
  // Work in a remote workspace: they act on another computer through the channel driver and open no file here (workspace/remote.ts).
  'workspace_network_run', 'workspace_read', 'workspace_write', 'workspace_edit', 'workspace_list', 'workspace_search',
  'workspace_chat_files', 'workspace_take_file', 'workspace_hand_over',
  'load_tools', 'ask_user', 'exit_plan_mode', 'todo_read', 'todo_write', 'get_datetime',
]);

export function isHostSandboxToolAllowed(name: string, ctx?: Pick<ToolContext, 'hostSandbox' | 'execMode'>): boolean {
  return !isHostSandboxRestricted(ctx) || COVERED_TOOLS.has(name);
}
