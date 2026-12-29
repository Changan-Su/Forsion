/**
 * 分身的权限域(11-09,方案「记忆分层与 Agent 分身」第三步;身份解析见 agents/standIn.ts)。
 *
 * 换个 slug 能隔开的(Agent 记忆召回、跨会话片段、search_sessions / read_session、remember / log、Historian 候选)天然按分身自己的 slug 走;
 * 这里管的是**不按 slug 走**、必须按身份显式挡的那几样,判定全集中在这一个模块:
 *   - 工具面:内置工具只给白名单里的(shell、amadeus_* 读写用户日历 / 笔记、manage_human、电脑历史、活动日志、委派外部引擎、
 *     会话 / 讨论 / 子会话、界面与账号……都不在里面;明天新加的内置工具缺省也不给),插件工具只给注册这个通道的插件的,
 *     MCP、自定义工具一律不给。resolveTools 最前面一道闸,defs / 目录 / load_tools / 执行四处同时生效。
 *   - 文件读写根:只认分身自己的文件夹、这次会话的工作目录(通道配置的工作区)、本体勾给它的那几份 Library 文件(只读);
 *     本体和别的 Agent 的文件夹、human/、引擎 home / Forsion 家目录、笔记库一律拒,哪怕它们恰好在工作目录里面。
 *     本体的记忆详情 Library/memory/**(11-09 记忆分层,含归档)是本体的记忆,勾过也不给;勾给它的文件真身得还在本体的 Library 里。
 *   - 委派:只能派不点名的子代理(或点名自己);点名别的 Agent 会切到它的记忆域,一律拒;外部引擎不给。
 *   - 画像 / 项目记忆 / human/ 注入 / Dream 进画像:按分身身份判(持久),不按会话此刻连没连通道判。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentsDir, humanDir, skillsDir, tanguHome } from '../core/tanguHome.js';
import { canonicalFuturePath, pathWithin, withinForsionDomains } from '../sandbox/hostSandboxProtection.js';
import { currentRunAmadeusVault, currentStandIn, type StandInDomain } from '../seams/runContext.js';
import { readAmadeusVault, type RunAmadeusVault } from '../core/amadeusVault.js';
import { isLibraryMemoryRel, MEMORY_DETAIL_DIR } from '../contracts/memoryLayers.js';
import type { NormalAgentDef } from '../agents/agentRegistry.js';
import { isGitName, workspaceToolAllowed, WORKSPACE_TOOLS } from '../workspace/runs.js';
import { workspaceCopiesDir } from '../sandbox/workspaceSandbox.js';
import { accountHome, isMultiAccount, requireAccountId } from '../core/accountScope.js';
import { sandboxPlace } from '../accountSandbox/paths.js';

export type { StandInDomain };

/** 这次的分身权限域:ctx 上的优先(排队重放的调用不一定在 run 的异步子树里),其次 run 的 ALS。不是分身 → undefined。 */
export function standInOf(ctx?: { standIn?: StandInDomain } | null): StandInDomain | undefined {
  return ctx?.standIn ?? currentStandIn();
}

const libraryOf = (slug: string): string => path.join(agentsDir(), slug, 'Library'); // = agentRegistry.libDirOf(本模块只引纯路径,不挂注册表那张图)
/** 本体的记忆详情目录 agents/<本体>/Library/memory(11-09 记忆分层;详情和归档都在这里)。 */
const memoryDetailsOf = (slug: string): string => path.join(agentsDir(), slug, ...MEMORY_DETAIL_DIR.split('/'));

/** 本体勾给分身的 Library 文件 → 绝对路径。只认真身还在本体 Library 里的文件:越界的名字、软链指出去的、
 *  落在记忆详情目录 memory/ 底下的(字面或真实路径,大小写不分)一律丢掉 —— 那是本体的记忆,勾过也不给。 */
export function grantedLibraryFiles(body: Pick<NormalAgentDef, 'slug' | 'standInLibrary'>): string[] {
  const root = libraryOf(body.slug);
  const details = memoryDetailsOf(body.slug);
  if (!plainRoot(root)) return []; // Library 自己是软链(指向 human/ 之类):一份都不认
  return (body.standInLibrary ?? []).filter((rel) => !isLibraryMemoryRel(rel)).map((rel) => path.resolve(root, rel))
    .filter((abs) => pathWithin(abs, root) && abs !== root && inside(abs, root) && !within(abs, details));
}

/** 组一个权限域(agentLoop 在读任何上下文之前调;cwd = 这次会话的工作目录)。 */
export function buildStandInDomain(own: Pick<NormalAgentDef, 'slug' | 'standInOf' | 'standInChannel'>, body: NormalAgentDef | null, opts: { cwd?: string; channel?: string; channelOwner?: string | null }): StandInDomain {
  const roots = [path.join(agentsDir(), own.slug)];
  if (opts.cwd) roots.push(path.resolve(opts.cwd));
  return {
    slug: own.slug,
    bodySlug: String(own.standInOf || ''),
    ...(opts.channel || own.standInChannel ? { channel: opts.channel || own.standInChannel } : {}),
    channelOwner: opts.channelOwner ?? null,
    agentMd: !!body?.standInAgentMd,
    library: body ? grantedLibraryFiles(body) : [],
    roots,
  };
}

// ── 工具面 ────────────────────────────────────────────────────────────────

/** 分身能用的内置工具(白名单,缺省拒):文件工具另受下面的读写根约束;记忆 / 日志 / 会话 / 日程 / 工作笔记都是分身自己的。 */
export const STANDIN_BUILTIN_TOOLS: ReadonlySet<string> = new Set([
  // 文件(读写根见 standInReadDenied / standInWriteDenied)
  'read_file', 'list_dir', 'glob_files', 'search_files', 'write_file', 'edit_file', 'multi_edit', 'apply_patch',
  'view_image', 'read_document', 'move_path', 'copy_path', 'delete_path',
  // 网页、生成与小工具(view_video / transcribe_audio 不过读根闸,第一期不给:Codex 评审 #3)
  'web_search', 'web_fetch', 'generate_image', 'edit_image', 'calculator', 'get_datetime',
  // 自己的记忆 / 日志 / 会话 / 日程 / 工作笔记 / 技能
  'remember', 'log_event', 'read_log', 'search_sessions', 'read_session', 'manage_harness', 'manage_schedule', 'use_skill', 'load_tools',
  // 对话本身
  'ask_user', 'todo_read', 'todo_write', 'exit_plan_mode', 'session_status', 'delegate',
  // 往通道里发文件 / 图(发的文件同样过读根)
  'channel_send_file', 'channel_send_image',
]);

/** 这件工具分身能不能看见 / 调用。isBuiltin = 引擎全局 provider(含插件的);fromPlugin + ownerPlugin = 插件 provider 与它的插件 id。 */
export function standInToolDenied(dom: StandInDomain | undefined, name: string, src: { isBuiltin: boolean; fromPlugin: boolean; ownerPlugin?: string }): boolean {
  if (!dom) return false;
  if (src.fromPlugin) return dom.workspace?.role === 'work' || !(dom.channelOwner && src.ownerPlugin === dom.channelOwner);
  if (!src.isBuiltin) return true; // app / 自定义工具
  if (dom.workspace && (dom.workspace.role === 'work' || WORKSPACE_TOOLS.has(name))) return !workspaceToolAllowed(dom.workspace, name);
  return !STANDIN_BUILTIN_TOOLS.has(name);
}

/** 委派闸:分身只能派不点名的子代理(或点名自己);点名别的 Agent 会切到它的记忆域 —— 一律拒。外部引擎(本机 CLI 全权)也不给。 */
export function standInDelegateDenied(dom: StandInDomain | undefined, args: { agentSlug?: unknown; engine?: unknown }): string | null {
  if (!dom) return null;
  const target = typeof args.agentSlug === 'string' ? args.agentSlug.trim() : '';
  if (target && target !== dom.slug) {
    return `Error: you are a stand-in answering in a conversation other people can read, so you cannot delegate to "${target}" (another agent's memory and files are outside what you may use here). Delegate without agentSlug, or do the work yourself.`;
  }
  if (typeof args.engine === 'string' && args.engine.trim()) return 'Error: external engines are not available to a stand-in. Delegate without engine, or do the work yourself.';
  return null;
}

/** 管自己东西的工具也有点名别人的参数(Codex 评审 #1):日程只管自己的;工作笔记的 propose 是往别的 Agent 的候选箱里写,不给。 */
export function standInManageDenied(dom: StandInDomain | undefined, tool: 'manage_schedule' | 'manage_harness', args: { agent?: unknown; action?: unknown }): string | null {
  if (!dom) return null;
  if (tool === 'manage_schedule') {
    const target = typeof args.agent === 'string' ? args.agent.trim() : '';
    return target && target !== dom.slug ? 'Error: a stand-in can only manage its own schedule (omit the agent parameter).' : null;
  }
  return String(args.action || '') === 'propose' ? 'Error: a stand-in cannot propose notes to other agents.' : null;
}

// ── 文件读写根 ──────────────────────────────────────────────────────────────

const real = (p: string): string => { try { return canonicalFuturePath(path.resolve(p)); } catch { return path.resolve(p); } };
/** 字面与真实路径两种形态(软链进来同样认得)。 */
const forms = (abs: string): string[] => [...new Set([path.resolve(abs), real(abs)])];
/** 拒绝用:字面或真实路径任一落在根里(字面 / 真实两种根)就算 —— 宁可多拒。 */
const within = (abs: string, root: string): boolean => { const r = [path.resolve(root), real(root)]; return forms(abs).some((f) => r.some((x) => pathWithin(f, x))); };
/** 放行用:只认真实目标落在真实根里(Codex 评审 #2:自己文件夹里一条指向本体的软链,字面在里面、真实在外面,不能凭字面放行)。 */
const inside = (abs: string, root: string): boolean => pathWithin(real(abs), real(root));
/** 放行用的根自己不能是软链(Library → human/、skills → 本体的 LOG 之类):否则「真身在根里」会把根指向的地方整个放行
 *  (Codex 评审 11-09)。上面几层是软链不要紧(家目录挪过盘之类),只看最后这一段。 */
const plainRoot = (root: string): boolean => {
  const want = path.join(real(path.dirname(root)), path.basename(root));
  const got = real(root);
  return pathWithin(got, want) && pathWithin(want, got);
};
/** 真身在一个不是软链的根里。 */
const insidePlain = (abs: string, root: string): boolean => plainRoot(root) && inside(abs, root);

const lastProtectedVaultRoots = new WeakMap<RunAmadeusVault, readonly string[]>();

/** Keep the pinned and current deny roots, including the last known current roots during a read failure. */
function vaultRoots(): readonly string[] {
  const current = readAmadeusVault();
  const pinned = currentRunAmadeusVault();
  if (!pinned) return current.protectedRoots;
  if (current.kind !== 'none') lastProtectedVaultRoots.set(pinned, current.protectedRoots);
  const remembered = current.kind === 'none' ? lastProtectedVaultRoots.get(pinned) ?? [] : [];
  return [...new Set([...pinned.protectedRoots, ...current.protectedRoots, ...remembered])];
}
/** 包内置技能(dist/services/../../skills = 包根 skills/,同 skills/localSkills.builtinSkillsDir)。 */
const packageSkills = (): string => path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills');
const packageAgentSkills = (slug: string): string => path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'agent-skills', slug);

/** 技能是人设的一部分(跟着本体):全局技能、包内置技能、本体自己的技能目录可读(只读,写还要过 standInWriteDenied)。 */
function skillRoot(abs: string, dom: StandInDomain): boolean {
  return [skillsDir(), packageSkills(), packageAgentSkills(dom.bodySlug), path.join(agentsDir(), dom.bodySlug, 'skills')].some((r) => insidePlain(abs, r));
}

const guardedRoots = (): string[] => [agentsDir(), humanDir(), tanguHome(), ...vaultRoots()];
/**
 * The background run of a workspace task has one root: the folder of the task. Not the stand-in's own folder, the files shared with it or any
 * skill folder: whoever asked for the work could otherwise read them, or leave instructions there for every later conversation.
 * undefined = not such a run, the rules of the stand-in apply.
 */
function workDenied(dom: StandInDomain, abs: string, write: boolean): string | null | undefined {
  const w = dom.workspace;
  if (w?.role !== 'work') return undefined;
  if (w.closed) return 'Access denied: this workspace task has ended.';
  if (w.remote) return 'Access denied: this task works on another computer and opens no files of this one. Use the workspace_ tools.';
  const denied = `Access denied: ${abs} is outside the folder of this task. Only ${w.root} is available here.`;
  if (!w.root || !insidePlain(abs, w.root)) return denied;
  if (write && forms(abs).some((f) => path.relative(f === path.resolve(abs) ? path.resolve(w.root) : real(w.root), f).split(/[\\/]/).some(isGitName))) return 'Access denied: the .git folder cannot be changed here.';
  // The copy lies inside the engine home, which is closed as a whole; this opens exactly that folder. The owner's own folder may contain closed ones.
  if (w.git) return path.dirname(path.dirname(real(w.root))) === real(workspaceCopiesDir()) ? null : denied;
  return guardedRoots().some((root) => within(abs, root)) || withinForsionDomains(abs) ? denied : null;
}

/** 分身读这个路径:null = 可以;否则是给模型的拒绝原因(英文)。 */
export function standInReadDenied(dom: StandInDomain | undefined, abs: string): string | null {
  const acct = accountReadDenied(abs); // 多账号模式的账号域先于分身域:分身也出不了自己账号的文件夹
  if (acct) return acct;
  if (!dom) return null;
  const work = workDenied(dom, abs, false);
  if (work !== undefined) return work;
  const own = path.join(agentsDir(), dom.slug);
  if (insidePlain(abs, own)) return null;
  const denied = `Access denied: ${abs} is outside what this stand-in can read. You are answering in a conversation other people can read, so you only have your own folder (${own}), the working directory and the files the user shared with you.`;
  // 本体的记忆详情(Library/memory/**,含归档;11-09 分层):和本体的 MEMORY.md 一样,勾过也不给(字面或真实路径落进去都算)
  if (dom.bodySlug && within(abs, memoryDetailsOf(dom.bodySlug))) return denied;
  // 勾给它的文件:真身还得在本体的 Library 里(软链指向 human/、别的 Agent 的不认,落到下面的总闸)
  if (dom.library.some((f) => real(f) === real(abs)) && dom.bodySlug && insidePlain(abs, libraryOf(dom.bodySlug))) return null;
  if (skillRoot(abs, dom)) return null;
  // 本体 / 别的 Agent、human/、引擎 home、Forsion 家目录、笔记库:哪怕在工作目录里面也不给
  if (within(abs, agentsDir()) || within(abs, humanDir()) || within(abs, tanguHome()) || withinForsionDomains(abs) || vaultRoots().some((root) => within(abs, root))) return denied;
  if (dom.roots.some((r) => inside(abs, r))) return null;
  return denied;
}

/** 分身写这个路径:null = 可以(之后照常过 fsPolicy 的其余判定);否则是硬拒原因。只认自己的文件夹和工作目录,勾给它的 Library 文件只读。 */
export function standInWriteDenied(dom: StandInDomain | undefined, abs: string): string | null {
  const acct = accountWriteDenied(abs);
  if (acct) return acct;
  if (!dom) return null;
  const work = workDenied(dom, abs, true);
  if (work !== undefined) return work;
  const own = path.join(agentsDir(), dom.slug);
  if (insidePlain(abs, own)) return null;
  const denied = `Access denied: a stand-in can only write inside its own folder (${own}) and the working directory; ${abs} is outside them.`;
  if (within(abs, agentsDir()) || within(abs, humanDir()) || within(abs, tanguHome()) || withinForsionDomains(abs) || vaultRoots().some((root) => within(abs, root))) return denied;
  if (dom.roots.some((r) => inside(abs, r))) return null;
  return denied;
}

/** 搜索 / 列举的起点:起点本身读不了,或者起点底下包着读不了的那几片(本体与别的 Agent、human/、引擎 home、Forsion 家目录、笔记库),整次拒 ——
 *  搜索结果不逐条过读根,只能在起点上把住。 */
export function standInSearchDenied(dom: StandInDomain | undefined, baseDir: string): string | null {
  const acct = accountReadDenied(baseDir); // 搜索 / 列目录的起点也得在账号域里(结果不逐条过读根)
  if (acct) return acct;
  if (!dom) return null;
  const direct = standInReadDenied(dom, baseDir);
  if (direct) return direct;
  if (dom.workspace?.role === 'work' && dom.workspace.git) return null; // the copy holds nothing closed
  const own = path.join(agentsDir(), dom.slug);
  if (dom.workspace?.role !== 'work' && insidePlain(baseDir, own)) return null; // 自己的文件夹(含底下)随便搜;方向别写反:起点是自己文件夹的祖先时不算(Codex 评审 #5)
  if (guardedRoots().some((g) => within(g, baseDir))) return `Access denied: searching ${baseDir} would reach folders this stand-in cannot read (other agents, the user's own files or notes). Search a narrower folder inside the working directory.`;
  return null;
}

// ── 多账号模式的账号域(core/accountScope.ts)─────────────────────────────────────────────
// 每个 run / 请求隐含一个域:读写根 = 这个账号的文件夹(<engineRoot>/accounts/<id>),只读根 = 插件包目录、包内置技能。
// 判定与分身同一套(真实路径落在不是软链的根里才放行;软链指出去的、根本身是软链的一律拒)。单人模式什么都不做。
// ⚠️ 残余:判定与打开之间换链的竞态没有关上(与分身域同一条残余)。

let readOnlyRootsOf: () => string[] = () => [];
/** 只读根的来源(插件包目录;createMultiAccountApp 装配时登记)。 */
export function setAccountReadOnlyRoots(fn: () => string[]): void { readOnlyRootsOf = fn; }

/** 当前账号的文件夹;不在账号上下文里就抛(缺省拒绝)。 */
export function currentAccountRoot(): string {
  return accountHome(requireAccountId('file access'));
}

const packageAgentSkillsRoot = (): string => path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'agent-skills');

/** The account's files are in its own sandbox, or it is not known whether they are: the folders they came from are out of date
 *  and must not be used. Judged before anything looks at the disk; the second form catches links and other spellings. */
function movedToSandbox(abs: string): string | null {
  const place = sandboxPlace(abs);
  if (!place) return null;
  const moved = 'Access denied: the files of this account are not on this machine.';
  if ('box' in place) return moved;
  return segmentsUnder(abs, currentAccountRoot()).some((s) => s[0] === 'workspace' || s[0] === 'uploads') ? moved : null;
}

/** 账号读这个路径:null = 可以;否则是给模型的拒绝原因(英文)。 */
export function accountReadDenied(abs: string): string | null {
  if (!isMultiAccount()) return null;
  const elsewhere = movedToSandbox(abs);
  if (elsewhere) return elsewhere;
  const root = currentAccountRoot();
  if (accountClockFile(abs, root)) return 'Access denied: use the automation editor to access account rules.';
  if (insidePlain(abs, root)) return null;
  let ro: string[] = [];
  try { ro = readOnlyRootsOf(); } catch { ro = []; } // 读不到只读根 = 不放行它们
  if ([packageSkills(), packageAgentSkillsRoot(), ...ro].some((r) => typeof r === 'string' && path.isAbsolute(r) && insidePlain(abs, r))) return null;
  return `Access denied: ${abs} is outside your account folder (${root}).`;
}

/** 账号写这个路径:null = 可以(之后照常过 fsPolicy 的其余判定);否则是硬拒原因。只认账号自己的文件夹。 */
const ACCOUNT_DB_FILES = new Set(['state.db', 'state.db-wal', 'state.db-shm', 'state.db-journal']);
/** 名字按 Unicode 兼容形 + 大小写折叠:大小写不敏感的卷上 `ſtate.db-journal`、`STATE.DB` 之类的写法落到同一个文件。 */
const foldName = (n: string): string => n.normalize('NFKC').toLowerCase().normalize('NFKC');
/** abs 在账号根下的各段(字面 / 真实路径各算一份,名字已折叠;不在根下的那种形态不算)。拒绝用,宁可多拒:
 *  叫这个名字的软链(字面命中)和指向它的软链(真实命中)都算。 */
function segmentsUnder(abs: string, root: string): string[][] {
  const out: string[][] = [];
  for (const f of forms(abs)) for (const r of [path.resolve(root), real(root)]) {
    if (!pathWithin(f, r)) continue;
    out.push(path.relative(r.toLowerCase(), f.toLowerCase()).split(path.sep).filter(Boolean).map(foldName));
  }
  return out;
}
// An agent must not read clock authority stamps or change its own unattended instructions.
function accountClockFile(abs: string, root: string): boolean {
  return segmentsUnder(abs, root).some(s => s[0] === 'agents' && s[1] === 'muse' &&
    (s[2] === 'triggers.json' || s[2]?.startsWith('.triggers.json.tmp-')));
}
export function accountWriteDenied(abs: string): string | null {
  return isMultiAccount() ? movedToSandbox(abs) ?? outsideAccount(abs) : null;
}
function outsideAccount(abs: string): string | null {
  const root = currentAccountRoot();
  const segs = segmentsUnder(abs, root);
  if (accountClockFile(abs, root)) return 'Access denied: account rules require user approval.';
  // 插件脚本的临时目录(services/pluginScripts.ts)归引擎管:不算磁盘上限、开户时整个清掉,账号自己不能往里写
  if (segs.some((s) => s[0] === '.scratch')) return 'Access denied: that folder holds temporary files of plugin scripts and cannot be written.';
  // 账号自己的库文件(services/accountStorage.ts 不把 -wal / -shm / -journal 算进磁盘上限):文件工具不许碰
  if (segs.some((s) => s.length === 1 && ACCOUNT_DB_FILES.has(s[0]))) return 'Access denied: that is the account database and cannot be written with file tools.';
  if (segs.some((s) => s.length === 1 && s[0].startsWith('account-sandbox.json'))) return 'Access denied: the engine keeps its record of the cloud computer there.';
  if (insidePlain(abs, root)) return null;
  return `Access denied: you can only write inside your account folder (${root}); ${abs} is outside it.`;
}

/** 会话 / run 的工作目录(project_path、agent_config.cwd、额外工作文件夹):必须在账号文件夹里。null = 可以。 */
export function accountCwdDenied(dir: unknown): string | null {
  if (!isMultiAccount() || dir == null || dir === '') return null;
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return 'Working directories must be absolute paths inside your account folder.';
  return outsideAccount(dir);
}
