/**
 * 项目上下文(桌面「PROJECT 详情」的数据面):一个本地项目会话的 cwd 上,引擎**实际会读**的项目级内容 ——
 * 指令文件(照 projectDoc 的发现规则)、项目技能(`<cwd>/.tangu/skills`)、已批准的计划、git 现场,
 * 以及**用户侧**的项目默认项。只有引擎能回答「Tangu 到底看没看见我的 AGENTS.md」:桌面自己 stat 一遍等于
 * 再实现一份发现规则,迟早漂移(2026-07 `.forsion`/`.tangu` 双名并存漂了 6 周就是这么来的)。
 *
 * 目录基准是**会话 cwd(= 桌面的 project_path)而不是 git 根**:技能加载器只扫 `currentRunCwd()/.tangu/skills`,
 * 指令文件也是 cwd 层最具体;写到 git 根去,cwd 在子目录时引擎根本读不到(codex 评审指出)。
 *
 * 写路径只有三条,全部落在 `<cwd>/.tangu` 之内(指令文件例外:cwd 层已有别家文件名时就地改那一份):
 *   init(建目录 + 模板)/ 写指令文件 / 建技能。项目目录不可信 —— clone 来的仓可以自带 `.tangu -> ~/.ssh`,
 *   所以每一段路径都 lstat 拒软链,新建用 O_EXCL 独占,改写校验 mtime,打开一律 O_NOFOLLOW。
 *
 * 项目默认项(默认 Agent / Team、模型、思考档、审批档)住**用户家目录** `tanguHome()/project-settings.json`,
 * 按 realpath 索引,不进仓库:模型 id 与审批偏好依赖本机安装与本人意愿,不该由仓库的提交者替别人决定。
 */
import { promises as fs, constants as fsConstants } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { tanguHome, WORKSPACE_DIR_NAME } from '../core/tanguHome.js';
import { PROJECT_DOC_FILENAMES, isPlainFileUnder, loadProjectDocSafe } from './projectDoc.js';
import { listProjectSkills } from '../skills/localSkills.js';
import { moveToTrash } from './trash.js';
import { runGit } from './runtimeContext.js';
import { isRepoTrusted, repoConfigRisks } from './gitTrust.js';
import { REMOTES_LISTED, describeRemote, pushRemoteOf, type GitRemoteInfo } from './gitRemotes.js';
import { forsionGit } from './forsionGit.js';
import { REPOS_LISTED, listProjectRepos, repoCwd, type ProjectRepo } from './gitRepos.js';
import { cUnquote } from './gitChanges.js';
import { AVATAR_EXT_MIME, AVATAR_MAX_BYTES } from '../agents/agentRegistry.js';
import { normalizeApprovalMode } from './approvals.js';

export interface ProjectSettings {
  /** 新会话预填的 Agent;与 defaultTeam 二选一。 */
  defaultAgent?: string;
  /** 新会话预填的团队(展开成 groupChat + groupAgents + teamRoles + teamDoc,由客户端 / 派遣方完成)。 */
  defaultTeam?: string;
  model?: string;
  thinkingLevel?: string;
  approvalMode?: string;
  /** 项目图标:emoji(任意短文本)或 `icon.<ext>` = 用户导入、存在 `<cwd>/.tangu/` 里的图片(同团队头像的单字段约定)。 */
  icon?: string;
}
export interface ProjectDocInfo {
  /** 「这个项目的指令文件」:cwd 层首个命中的候选名;一个都没有时 = 待创建的 `<cwd>/.tangu/AGENTS.md`。 */
  path: string;
  exists: boolean;
  /** 文件正文;不存在 / 超过 DOC_READ_LIMIT 时 null。 */
  content: string | null;
  mtimeMs: number | null;
  bytes: number;
  tooLarge: boolean;
  /** 引擎本轮实际会拼进系统提示的全部文件(根→cwd),含上面那份。 */
  sources: string[];
  truncated: boolean;
  candidates: string[];
}
export interface ProjectSkillInfo { id: string; name: string; description: string; path: string; legacy: boolean }
export interface ProjectPlanInfo { name: string; path: string; mtimeMs: number; size: number; title: string }
export interface GitCommitInfo { sha: string; short: string; at: number; subject: string }
export interface GitChangeInfo { code: string; path: string }
export interface GitSummary {
  /** 本机找得到 git。false 时其余字段无意义。 */
  available: boolean;
  /** cwd 在某个 git 工作树里。 */
  repo: boolean;
  /** cwd 不是仓库顶层(项目落在更大的仓里)。 */
  nested?: boolean;
  branch?: string;
  detached?: boolean;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  staged?: number;
  unstaged?: number;
  untracked?: number;
  /** 前 GIT_CHANGES_SHOWN 条改动;changesTotal 是全量。 */
  changes?: GitChangeInfo[];
  changesTotal?: number;
  commits?: GitCommitInfo[];
  /** origin 的地址,凭据已遮盖;没有 origin 时 null。 */
  remote?: string | null;
  /** 远端个数(没有 origin 但只有一个远端时也能推)。 */
  remotes?: number;
  /** 全部远端(前 REMOTES_LISTED 个):站点、仓库、推拉带谁的凭据(services/gitRemotes.ts)。老引擎没有这一项。 */
  remoteList?: GitRemoteInfo[];
  /** 不点名远端时「推送」推去哪个(当前分支的上游配置 → origin → 唯一那个);定不下来 → null。 */
  pushRemote?: string | null;
  /** 仓库级「会执行程序」的配置项与钩子(gitTrust 的 write 级);空 = 没有。 */
  configRisks?: string[];
  /** 用户在面板上信任过这个仓的配置。 */
  trusted?: boolean;
  /** 读工作区会跑仓库自带的过滤器且未信任 → 这次没读改动(changes 为空不代表干净)。 */
  changesUnread?: boolean;
  /** 子目录模式:cwd 在仓里的相对路径(posix)。改动只算这里;nested 照旧给(老界面据此只读)。 */
  scope?: string;
  /** 仓根(realpath)。 */
  root?: string;
  /** 没登记的内嵌仓(未跟踪、里面有 .git 的文件夹,相对仓根、以 / 结尾)。 */
  embedded?: string[];
  /** 还没有任何提交。 */
  noCommits?: boolean;
}
/** 清单里的一个仓 + 它的一行状态(与 contracts/clientTypes.ts 的 ProjectRepoInfo 同形)。 */
export interface ProjectRepoInfo extends ProjectRepo {
  branch?: string;
  detached?: boolean;
  noCommits?: boolean;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  changes?: number;
  changesUnread?: boolean;
  remoteHost?: 'forsion' | 'github' | 'other' | null;
}
export interface ProjectContext {
  cwd: string;
  workspaceDir: string;
  workspaceDirName: string;
  doc: ProjectDocInfo;
  skills: ProjectSkillInfo[];
  plans: ProjectPlanInfo[];
  settings: ProjectSettings | null;
  git: GitSummary;
  /** 这个项目碰得到的全部仓(services/gitRepos.ts;排序见 projectRepoInfos)。 */
  repos?: ProjectRepoInfo[];
  /** 超过 REPOS_LISTED 没列出来的个数。 */
  reposMore?: number;
}

/** 面板里能编辑的指令文件上限:引擎每轮只拼 32KB,再大也只是被截掉;256KB 之外连编辑器都不该装。 */
export const DOC_READ_LIMIT = 256 * 1024;
export const SKILL_CONTENT_LIMIT = 64 * 1024;
const GIT_UI_TIMEOUT_MS = 3000;
const GIT_CHANGES_SHOWN = 20;
/** 有 Forsion Git 远端时等商业版组织名单(冷缓存)最多多久;之后都读缓存。 */
const ORGS_WAIT_MS = 1_000;
const GIT_COMMITS_SHOWN = 8;
const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const THINKING = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

/** 新项目的指令文件骨架(模型读的,英文)。占位小节留空,让用户 / 「让 Tangu 生成」来填,而不是写一堆通用废话进系统提示。 */
export const PROJECT_DOC_TEMPLATE = `# Project instructions

<!-- Tangu reads this file at the start of every run in this project (together with any AGENTS.md / CLAUDE.md
     between the repository root and the working directory). Keep it short and factual: what the project is,
     how to build, run and test it, where things live, the conventions to follow, and what an agent must never do.
     Delete the sections you do not need. -->

## What this project is

## Build, run and test

## Layout

## Conventions

## Do not
`;

/** 根目录 / 家目录及其祖先绝不能当项目(同 tools/builtin/startProjectSession.ts 的 isForbiddenProjectRoot;那边挂着 agentLoop 的
 *  动态导入链,这里只要三行判断,不值得为它拖进整棵工具树)。 */
export function isForbiddenProjectDir(p: string): boolean {
  const norm = path.resolve(p);
  const home = path.resolve(homedir());
  return norm === path.parse(norm).root || norm === home || home.startsWith(norm + path.sep);
}

/** 信任边界:只接受绝对路径,realpath 后必须是真实存在的目录且不是禁区。返回 canonical 路径(后续一切读写与设置索引都用它)。 */
export async function canonicalProjectPath(cwd: unknown): Promise<string> {
  if (typeof cwd !== 'string' || !cwd || !path.isAbsolute(cwd)) throw new Error('project path must be absolute');
  const real = await fs.realpath(cwd).catch(() => { throw new Error('project directory does not exist'); });
  if (!(await fs.stat(real)).isDirectory()) throw new Error('project path is not a directory');
  if (isForbiddenProjectDir(real)) throw new Error('this directory cannot be used as a project');
  return real;
}

/** 项目目录不可信:写之前逐段 lstat —— 已存在的中间段必须是真目录,末段(若存在)必须是 wantFile ? 真文件 : 真目录,
 *  任何一段是软链就拒;缺失的段允许(随后由调用方 mkdir / O_EXCL 创建)。 */
export async function assertSafeChain(base: string, rel: string, wantFile: boolean): Promise<void> {
  const segs = rel.split('/').filter(Boolean);
  let cur = base;
  for (let i = 0; i < segs.length; i++) {
    cur = path.join(cur, segs[i]);
    const st = await fs.lstat(cur).catch((e: NodeJS.ErrnoException) => { if (e?.code === 'ENOENT') return null; throw e; });
    if (!st) return; // 从这一段起都不存在,后面的由调用方创建
    const last = i === segs.length - 1;
    const shown = path.relative(base, cur) || cur;
    if (st.isSymbolicLink()) throw new Error(`${shown} is a symbolic link; refusing to write through it`);
    if (last ? !(wantFile ? st.isFile() : st.isDirectory()) : !st.isDirectory()) {
      throw new Error(`${shown} is not a ${last && wantFile ? 'regular file' : 'directory'}`);
    }
  }
}

/** 新建文件:O_EXCL 独占(已存在 → EEXIST,绝不覆盖)+ O_NOFOLLOW(lstat 与 open 之间的窗口交给内核把关;Windows 无此常量退化)。 */
async function writeNew(file: string, text: string | Buffer): Promise<void> {
  const fd = await fs.open(file, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0), 0o644);
  try { await fd.writeFile(text, 'utf8'); } finally { await fd.close(); }
}

/** cwd 层的指令文件(面板里可编辑的那一份):候选名里首个命中的,都没有 → 待创建的 `.tangu/AGENTS.md`。
 *  同层其余家族的文件引擎照样读(projectDocPaths),面板列在 sources 里,只是不在这里编辑。 */
export function resolveDocTarget(cwd: string): { path: string; exists: boolean } {
  for (const name of PROJECT_DOC_FILENAMES) {
    if (isPlainFileUnder(cwd, name)) return { path: path.join(cwd, name), exists: true };
  }
  return { path: path.join(cwd, WORKSPACE_DIR_NAME, 'AGENTS.md'), exists: false };
}

async function docInfo(cwd: string): Promise<ProjectDocInfo> {
  const target = resolveDocTarget(cwd);
  const loaded = loadProjectDocSafe(cwd);
  let content: string | null = null;
  let mtimeMs: number | null = null;
  let bytes = 0;
  let tooLarge = false;
  if (target.exists) {
    const st = await fs.stat(target.path);
    mtimeMs = st.mtimeMs;
    bytes = st.size;
    if (st.size > DOC_READ_LIMIT) tooLarge = true;
    else content = await fs.readFile(target.path, 'utf8');
  }
  return {
    path: target.path, exists: target.exists, content, mtimeMs, bytes, tooLarge,
    sources: loaded?.sources ?? [], truncated: loaded?.truncated ?? false, candidates: [...PROJECT_DOC_FILENAMES],
  };
}

/** 计划文件的首个一级标题(只读前 4KB);没有 → 空串,面板退回文件名。 */
async function firstHeading(file: string): Promise<string> {
  let fd: fs.FileHandle | null = null;
  try {
    fd = await fs.open(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
    const m = /^#\s+(.+)$/m.exec(buf.subarray(0, bytesRead).toString('utf8'));
    return m ? m[1].trim().slice(0, 120) : '';
  } catch {
    return '';
  } finally {
    await fd?.close().catch(() => {});
  }
}

/** `<cwd>/.tangu/plans/*.md`(批准计划时引擎写的),新的在前。 */
export async function listProjectPlans(cwd: string, limit = 30): Promise<ProjectPlanInfo[]> {
  const dir = path.join(cwd, WORKSPACE_DIR_NAME, 'plans');
  let names: string[];
  try { names = await fs.readdir(dir); } catch { return []; }
  const files: Array<Omit<ProjectPlanInfo, 'title'>> = [];
  for (const name of names) {
    if (!name.endsWith('.md')) continue;
    const p = path.join(dir, name);
    const st = await fs.lstat(p).catch(() => null);
    if (!st?.isFile()) continue;
    files.push({ name, path: p, mtimeMs: st.mtimeMs, size: st.size });
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return Promise.all(files.slice(0, limit).map(async (f) => ({ ...f, title: await firstHeading(f.path) })));
}

// ── 项目默认项(用户侧)──────────────────────────────────────────────────────

export const projectSettingsFile = (): string => path.join(tanguHome(), 'project-settings.json');
/** remotes = 项目最近一次看到的 origin 地址(遮过凭据),按 realpath。只给「文件夹搬走后重新指向」比对同名文件夹用:旧文件夹没了就读不到它的远端了。 */
interface SettingsFile { version: 1; projects: Record<string, ProjectSettings>; remotes?: Record<string, string> }

/** 白名单收窄:Agent / Team 二选一(Agent 优先)、模型 id 长度封顶、思考档只认已知枚举、审批档未知非空按 readonly。没有一个有效键 → null(= 删除)。 */
export function sanitizeProjectSettings(input: unknown): ProjectSettings | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const src = input as Record<string, unknown>;
  const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : undefined);
  const out: ProjectSettings = {};
  const agent = str(src.defaultAgent, 64);
  const team = str(src.defaultTeam, 64);
  if (agent && SAFE_SLUG.test(agent)) out.defaultAgent = agent;
  else if (team && SAFE_SLUG.test(team)) out.defaultTeam = team;
  const model = str(src.model, 200);
  if (model) out.model = model;
  const thinking = str(src.thinkingLevel, 16);
  if (thinking && THINKING.has(thinking)) out.thinkingLevel = thinking;
  // 审批档走 normalizeApprovalMode(H5 fail-closed):空 / 缺席 = 不设(跟随缺省);四个 id 原样;其它非空值(拼错、
  // 新客户端才认识的档、非字符串、超长)→ readonly 并告警。旧口径静默丢弃 = 回落到可能更宽的缺省档。
  const approval = normalizeApprovalMode(typeof src.approvalMode === 'string' ? src.approvalMode.trim() : src.approvalMode, 'project settings approvalMode');
  if (approval) out.approvalMode = approval;
  const icon = str(src.icon, 32);
  if (icon && !/[\u0000-\u001f]/.test(icon)) out.icon = icon;
  return Object.keys(out).length ? out : null;
}

async function readSettingsFile(strict = false): Promise<SettingsFile> {
  try {
    const parsed = JSON.parse(await fs.readFile(projectSettingsFile(), 'utf8')) as Partial<SettingsFile>;
    if (parsed && typeof parsed === 'object' && parsed.projects && typeof parsed.projects === 'object' && (!strict || !Array.isArray(parsed.projects))) {
      const remotes = parsed.remotes && typeof parsed.remotes === 'object' && !Array.isArray(parsed.remotes) ? parsed.remotes as Record<string, string> : undefined;
      return { version: 1, projects: parsed.projects as Record<string, ProjectSettings>, ...(remotes ? { remotes } : {}) };
    }
    if (strict) throw new Error('Invalid project settings');
  } catch (error) {
    if (strict && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return { version: 1, projects: {} };
}

/** 严格读取时，只有未配置才返回 null。路径或记录不可读时由调用方取消待发。 */
export async function readProjectSettings(cwd: string, strict = false): Promise<ProjectSettings | null> {
  const key = strict ? await fs.realpath(cwd) : await fs.realpath(cwd).catch(() => path.resolve(cwd));
  const file = await readSettingsFile(strict);
  const raw = file.projects[key];
  const settings = sanitizeProjectSettings(raw);
  if (strict && raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || (raw.defaultTeam && !raw.defaultAgent && !settings?.defaultTeam)
    || (raw.defaultAgent && !settings?.defaultAgent) || (raw.model && !settings?.model))) {
    throw new Error('Invalid project defaults');
  }
  return settings;
}

/** 同一把键上的写操作串行化(settings 文件 / 某份指令文件):两个窗口同时保存时,读-改-写不能交错 —— 后写的会把先写的整份盖掉,
 *  指令文件的 mtime 校验也只有在「检查 + 写入」不被别人插队时才守得住 409 的承诺。跨进程(两个引擎)不在此列:一个 home 只有一个引擎。 */
const writeQueues = new Map<string, Promise<unknown>>();
function serialized<T>(key: string, task: () => Promise<T>): Promise<T> {
  const result = (writeQueues.get(key) ?? Promise.resolve()).then(task, task);
  const guard: Promise<unknown> = result.catch(() => {}).then(() => { if (writeQueues.get(key) === guard) writeQueues.delete(key); });
  writeQueues.set(key, guard);
  return result;
}

/** 写默认项(整份读改写 + 临时文件 rename 原子落盘,整个 RMW 串行);settings 为 null / 无有效键 = 删除该项目的记录。返回落盘后的值。
 *  icon 不经这里改,一律保留落盘现值(图标只走下面的图标函数):否则另一个窗口拿着旧草稿的整份 PUT 会把刚换 / 刚删的图标写回去(Codex 评审)。 */
export function writeProjectSettings(cwd: string, settings: unknown): Promise<ProjectSettings | null> {
  return updateProjectSettings(cwd, (cur) => ({ ...(settings && typeof settings === 'object' ? settings : {}), icon: cur?.icon }));
}

/** 按当前记录改一处(图标上传 / 移除只动 icon 一个键):读当前值与写回在同一个串行段里,不和并发的整份 PUT 交错。 */
export function updateProjectSettings(cwd: string, next: (current: ProjectSettings | null) => unknown): Promise<ProjectSettings | null> {
  return serialized(projectSettingsFile(), async () => {
    const key = await fs.realpath(cwd).catch(() => path.resolve(cwd));
    const file = await readSettingsFile();
    const clean = sanitizeProjectSettings(next(sanitizeProjectSettings(file.projects[key])));
    if (clean) file.projects[key] = clean;
    else delete file.projects[key];
    await writeSettingsFile(file);
    return clean;
  });
}

async function writeSettingsFile(file: SettingsFile): Promise<void> {
  const target = projectSettingsFile();
  await fs.mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.tmp`; // 每笔各写各的临时文件,rename 才是原子点
  await fs.writeFile(tmp, JSON.stringify(file, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, target);
}

/** 记下项目的 origin(PROJECT 详情读 git 时顺手;没变不写)。 */
export function rememberProjectRemote(real: string, remote: string): Promise<void> {
  return serialized(projectSettingsFile(), async () => {
    const file = await readSettingsFile();
    if (file.remotes?.[real] === remote) return;
    file.remotes = { ...file.remotes, [real]: remote };
    await writeSettingsFile(file);
  });
}

/** 旧项目在设置文件里的那一项与远端记录(keys 是旧路径的几种写法,取第一个有的)。 */
export async function projectSettingsAt(keys: readonly string[]): Promise<{ settings: ProjectSettings | null; remote: string | null }> {
  const file = await readSettingsFile();
  const key = keys.find((k) => file.projects[k]);
  return { settings: key ? sanitizeProjectSettings(file.projects[key]) : null, remote: keys.map((k) => file.remotes?.[k]).find(Boolean) ?? null };
}

/** 重新指向:把旧路径名下的默认项与远端记录挪到 to。keepTarget = 合并进已有项目,那边已有的默认项保留;否则旧的盖过去。
 *  返回 undo(把这两把键写回改之前的样子)。旧路径名下什么都没有 → 不写文件。 */
export function rekeyProjectSettings(fromKeys: readonly string[], to: string, keepTarget: boolean): Promise<() => Promise<void>> {
  return serialized(projectSettingsFile(), async () => {
    const file = await readSettingsFile();
    const touched = [...new Set([...fromKeys, to])].filter((k) => k === to || file.projects[k] || file.remotes?.[k]);
    if (!touched.some((k) => k !== to)) return async () => {};
    const before = Object.fromEntries(touched.map((k) => [k, { project: file.projects[k], remote: file.remotes?.[k] }]));
    const moved = fromKeys.map((k) => file.projects[k]).find(Boolean);
    const remote = fromKeys.map((k) => file.remotes?.[k]).find(Boolean);
    const remotes = { ...file.remotes };
    for (const k of fromKeys) { if (k === to) continue; delete file.projects[k]; delete remotes[k]; }
    if (moved && !(keepTarget && file.projects[to])) file.projects[to] = moved;
    if (remote && !(keepTarget && remotes[to])) remotes[to] = remote;
    file.remotes = remotes;
    await writeSettingsFile(file);
    const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const after = Object.fromEntries(touched.map((k) => [k, { project: file.projects[k], remote: remotes[k] }]));
    // 撤销只把「还是我写的那个值」的键改回去:这之间别处又改过的(另一个窗口存了默认项、记了远端)留着它的(Codex 评审)
    return () => serialized(projectSettingsFile(), async () => {
      const now = await readSettingsFile();
      const back = { ...now.remotes };
      for (const [k, v] of Object.entries(before)) {
        if (same(now.projects[k], after[k].project)) { if (v.project) now.projects[k] = v.project; else delete now.projects[k]; }
        if (same(back[k], after[k].remote)) { if (v.remote) back[k] = v.remote; else delete back[k]; }
      }
      now.remotes = back;
      await writeSettingsFile(now);
    });
  });
}

// ── 写路径 ─────────────────────────────────────────────────────────────────

/** 初始化项目的 Tangu 目录:`.tangu/` + `.tangu/skills/`,cwd 层没有任何指令文件时再放一份 AGENTS.md 骨架。幂等,绝不覆盖已有内容。 */
export async function initProjectWorkspace(cwd: string): Promise<{ createdDir: boolean; createdDoc: boolean }> {
  await assertSafeChain(cwd, `${WORKSPACE_DIR_NAME}/skills`, false);
  const wsDir = path.join(cwd, WORKSPACE_DIR_NAME);
  const existed = await fs.lstat(wsDir).then(() => true).catch(() => false);
  await fs.mkdir(path.join(wsDir, 'skills'), { recursive: true });
  const target = resolveDocTarget(cwd);
  let createdDoc = false;
  if (!target.exists) {
    await assertSafeChain(cwd, path.relative(cwd, target.path).split(path.sep).join('/'), true);
    await writeNew(target.path, PROJECT_DOC_TEMPLATE);
    createdDoc = true;
  }
  return { createdDir: !existed, createdDoc };
}

/** 写「这个项目的指令文件」(路径由服务端算,客户端不传):已有的那份校验 mtime 后改写,没有就在 `.tangu/` 下新建。
 *  conflict:true = 文件在读出之后被别处改过,没有写入 —— 调用方拿最新 mtime 重新决定。 */
export async function writeProjectDoc(cwd: string, content: string, expectedMtimeMs?: number | null): Promise<{ path: string; mtimeMs: number; conflict?: true }> {
  if (typeof content !== 'string') throw new Error('content must be a string');
  if (Buffer.byteLength(content, 'utf8') > DOC_READ_LIMIT) throw new Error(`instruction file must stay under ${DOC_READ_LIMIT} bytes`);
  // 同一份文件的「校验 mtime + 写入」串行:两个窗口几乎同时保存时,后到的那笔看到的是前一笔写完后的 mtime → 老实拿 409,而不是两笔都过、后写盖前写。
  return serialized(`doc:${path.resolve(cwd)}`, async () => {
    const target = resolveDocTarget(cwd);
    const rel = path.relative(cwd, target.path).split(path.sep).join('/');
    await assertSafeChain(cwd, rel, true);
    if (target.exists) {
      const before = await fs.lstat(target.path);
      if (expectedMtimeMs != null && Math.abs(before.mtimeMs - expectedMtimeMs) > 1) return { path: target.path, mtimeMs: before.mtimeMs, conflict: true as const };
      const fd = await fs.open(target.path, fsConstants.O_WRONLY | fsConstants.O_TRUNC | (fsConstants.O_NOFOLLOW ?? 0));
      try { await fd.writeFile(content, 'utf8'); } finally { await fd.close(); }
    } else {
      await fs.mkdir(path.dirname(target.path), { recursive: true });
      await writeNew(target.path, content);
    }
    const after = await fs.stat(target.path);
    return { path: target.path, mtimeMs: after.mtimeMs };
  });
}

const oneLine = (v: unknown, max: number): string => String(v ?? '').replace(/[\r\n\t\0]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** 在 `.tangu/skills/<slug>/SKILL.md` 建一个项目技能(frontmatter 只写 name / description;已有同名文件夹里的 SKILL.md → 拒,不覆盖)。 */
export async function createProjectSkill(cwd: string, input: { slug?: unknown; name?: unknown; description?: unknown; content?: unknown }): Promise<ProjectSkillInfo> {
  const slug = String(input.slug ?? '').trim();
  if (!SAFE_SLUG.test(slug)) throw new Error('skill folder name must be lowercase letters, digits and hyphens');
  const name = oneLine(input.name, 120) || slug;
  const description = oneLine(input.description, 300);
  const body = String(input.content ?? '').trim();
  if (!body) throw new Error('skill instructions are required');
  if (Buffer.byteLength(body, 'utf8') > SKILL_CONTENT_LIMIT) throw new Error(`skill instructions must stay under ${SKILL_CONTENT_LIMIT} bytes`);
  await assertSafeChain(cwd, `${WORKSPACE_DIR_NAME}/skills/${slug}/SKILL.md`, true);
  const dir = path.join(cwd, WORKSPACE_DIR_NAME, 'skills', slug);
  await fs.mkdir(dir, { recursive: true });
  // 值一律 JSON 双引号串(合法 YAML 标量),parseFrontmatter 会剥掉引号;冒号 / 井号在裸值里会被别的解析器读歪。
  await writeNew(path.join(dir, 'SKILL.md'), `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}\n`);
  return { id: `local:${slug}`, name, description, path: dir, legacy: false };
}

/** 删一个项目技能(项目详情里那一行;10-28 手动卸载规范):整个文件夹进回收站,30 天内可在设置里恢复。
 *  只认这个项目自己列出来的技能文件夹(含旧位置 .forsion/skills),路径一律由服务端从清单里取。 */
export async function deleteProjectSkill(cwd: string, skillPath: unknown): Promise<{ trashId: string }> {
  const skill = (await projectSkills(cwd)).find((s) => s.path === skillPath);
  if (!skill) throw new Error('skill not found in this project');
  const rel = path.relative(cwd, skill.path).split(path.sep).join('/');
  await assertSafeChain(cwd, rel, false);
  const entry = await moveToTrash({ kind: 'skill', ref: `project:${path.basename(skill.path)}`, name: skill.name, paths: [{ path: skill.path, role: 'dir' }], extra: { project: cwd } });
  if (!entry) throw new Error('skill not found in this project');
  return { trashId: entry.id };
}

// ── 项目图标 ───────────────────────────────────────────────────────────────
// 指针(settings.icon)住用户侧,图片住项目的 `.tangu/`(用户拍板:导入的图标文件放项目自己的目录里)。

export const PROJECT_ICON_FILE = /^icon\.(png|jpe?g|gif|webp)$/i;

/** 按文件头认图片类型,不信客户端报的 mime(标错的导入会存成一张打不开的图标)。 */
function sniffImage(buf: Buffer): string | null {
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

/** 删 `.tangu/<name>`,只认 icon.<ext> 名。`.tangu` 是软链 → 拒;rm 碰到软链只删链本身。 */
async function removeIconFile(cwd: string, name: string | undefined): Promise<void> {
  if (!name || !PROJECT_ICON_FILE.test(name)) return;
  await assertSafeChain(cwd, WORKSPACE_DIR_NAME, false);
  await fs.rm(path.join(cwd, WORKSPACE_DIR_NAME, name), { force: true });
}

const iconQueue = (cwd: string): string => `icon:${path.resolve(cwd)}`;

/** 导入图片:`<cwd>/.tangu/icon.<ext>`(按文件头认 png/jpeg/gif/webp,≤1MB),settings.icon 指过去,再删**上一张**。
 *  只删自己指向过的那张:`.tangu/` 里别的 icon.*(比如队友提交进仓的)不碰;同名那张就是图标槽位,覆盖。返回落盘后的默认项。 */
export function saveProjectIcon(cwd: string, base64: string): Promise<ProjectSettings | null> {
  const raw = base64.trimStart().startsWith('data:') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const buf = Buffer.from(raw, 'base64');
  if (!buf.length) return Promise.reject(new Error('empty image'));
  if (buf.length > AVATAR_MAX_BYTES) return Promise.reject(new Error('image too large (max 1MB)'));
  const ext = sniffImage(buf);
  if (!ext) return Promise.reject(new Error('unsupported image type (png/jpeg/gif/webp only)'));
  const filename = `icon.${ext}`;
  // 同一项目的图标写串行:删同名 + O_EXCL 新建之间不能被另一笔插队(否则后者 EEXIST),「上一张」也要读到前一笔落盘后的值
  return serialized(iconQueue(cwd), async () => {
    const prev = (await readProjectSettings(cwd))?.icon;
    await assertSafeChain(cwd, `${WORKSPACE_DIR_NAME}/${filename}`, true);
    await fs.mkdir(path.join(cwd, WORKSPACE_DIR_NAME), { recursive: true });
    await fs.rm(path.join(cwd, WORKSPACE_DIR_NAME, filename), { force: true });
    await writeNew(path.join(cwd, WORKSPACE_DIR_NAME, filename), buf);
    const saved = await updateProjectSettings(cwd, (cur) => ({ ...cur, icon: filename }));
    if (prev !== filename) await removeIconFile(cwd, prev);
    return saved;
  });
}

/** 设 emoji 图标;原来指向的图片随之删掉(图片住在项目目录里,不留孤儿文件)。 */
export function setProjectIconEmoji(cwd: string, emoji: unknown): Promise<ProjectSettings | null> {
  const text = typeof emoji === 'string' ? emoji.trim() : '';
  if (!text || text.length > 32 || /[\u0000-\u001f]/.test(text) || PROJECT_ICON_FILE.test(text)) return Promise.reject(new Error('invalid emoji icon'));
  return serialized(iconQueue(cwd), async () => {
    const prev = (await readProjectSettings(cwd))?.icon;
    const saved = await updateProjectSettings(cwd, (cur) => ({ ...cur, icon: text }));
    await removeIconFile(cwd, prev);
    return saved;
  });
}

/** 移除图标(emoji 或图片):清 settings.icon,指向过的图片一并删掉。 */
export function deleteProjectIcon(cwd: string): Promise<ProjectSettings | null> {
  return serialized(iconQueue(cwd), async () => {
    const prev = (await readProjectSettings(cwd))?.icon;
    const saved = await updateProjectSettings(cwd, (cur) => ({ ...cur, icon: undefined }));
    await removeIconFile(cwd, prev);
    return saved;
  });
}

/** 读图标图片:只在用户自己的 settings.icon 指向 `icon.<ext>` 时才出这一个固定名文件;逐段拒软链 + O_NOFOLLOW + 大小封顶。 */
export async function readProjectIcon(cwd: string): Promise<{ data: Buffer; mimeType: string } | null> {
  const icon = (await readProjectSettings(cwd))?.icon;
  if (!icon || !PROJECT_ICON_FILE.test(icon)) return null;
  const rel = `${WORKSPACE_DIR_NAME}/${icon}`;
  try { await assertSafeChain(cwd, rel, true); } catch { return null; }
  const fd = await fs.open(path.join(cwd, rel), fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)).catch(() => null);
  if (!fd) return null;
  try {
    const st = await fd.stat();
    if (!st.isFile() || st.size > AVATAR_MAX_BYTES) return null;
    return { data: await fd.readFile(), mimeType: AVATAR_EXT_MIME[icon.split('.').pop()!.toLowerCase()] || 'application/octet-stream' };
  } finally { await fd.close(); }
}

// ── git ────────────────────────────────────────────────────────────────────

/** 遮盖远端地址里的凭据:`https://user:token@host/...` → `https://host/...`(面板要显示、日志会记,token 不能露)。 */
export function maskRemoteUrl(url: string): string {
  return url.trim().replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, '$1');
}

/** `git status --porcelain` 一行 → 改动项;XY 两位状态码原样给面板(它自己决定怎么标)。 */
export function parseStatusLine(line: string): GitChangeInfo | null {
  if (line.length < 4) return null;
  return { code: line.slice(0, 2), path: line.slice(3) };
}

/** 只读 git 现场(全部命令经 runGit 的固定安全前缀;非零退出按「没有」处理,不抛):
 *  分支 / 上游领先落后 / 改动计数与前 20 项 / 最近提交 / 远端。无 git → available:false;非仓库 → repo:false。 */
export async function gitSummary(cwd: string): Promise<GitSummary> {
  const g = (args: string[]) => runGit(cwd, args, undefined, GIT_UI_TIMEOUT_MS);
  const inside = await g(['rev-parse', '--is-inside-work-tree']);
  if (inside.reason === 'spawn-error') return { available: false, repo: false };
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') return { available: true, repo: false };
  // 打开面板就会跑的 status 会执行仓库自带的过滤器 —— 零点击路径:未经用户信任就不读改动(gitTrust)
  const risk = await repoConfigRisks(cwd).catch(() => null);
  const trusted = risk ? await isRepoTrusted(risk.commonDir) : false;
  const unread = !risk || (!!risk.read.length && !trusted);
  const topR = await g(['rev-parse', '--show-toplevel']);
  const top = topR.code === 0 ? await fs.realpath(topR.stdout.trim()).catch(() => topR.stdout.trim()) : '';
  const real = await fs.realpath(cwd).catch(() => cwd);
  // 子目录模式:项目在大仓里时改动只算项目这块(`-- .` 是相对 cwd 的 pathspec;porcelain 的路径照旧相对仓根)
  const scope = top && top !== real ? path.relative(top, real).split(path.sep).join('/') : '';
  const [branchR, upstreamR, statusR, logR, remoteR, remotesR] = await Promise.all([
    g(['rev-parse', '--abbrev-ref', 'HEAD']),
    g(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']),
    unread ? Promise.resolve({ code: 1, stdout: '', stderr: '' }) : g(['status', '--porcelain', '--untracked-files=normal', ...(scope ? ['--', '.'] : [])]),
    g(['log', `-${GIT_COMMITS_SHOWN}`, '--format=%h%x1f%H%x1f%ct%x1f%s']),
    g(['remote', 'get-url', 'origin']),
    g(['remote']),
  ]);
  const commits: GitCommitInfo[] = logR.code === 0
    ? logR.stdout.split('\n').filter(Boolean).map((line) => {
        const [short, sha, ct, ...rest] = line.split('\x1f');
        return { short, sha, at: Number(ct) * 1000, subject: rest.join('\x1f').trim() };
      }).filter((c) => c.sha && Number.isFinite(c.at))
    : [];
  // 还没有提交的新仓:rev-parse --abbrev-ref HEAD 会失败,分支名从 symbolic-ref 读
  const unborn = branchR.code !== 0 ? await g(['symbolic-ref', '--short', '-q', 'HEAD']) : null;
  const rawBranch = branchR.code === 0 ? branchR.stdout.trim() : unborn?.code === 0 ? unborn.stdout.trim() : '';
  const detached = rawBranch === 'HEAD';
  const branch = detached ? (commits[0]?.short || 'HEAD') : rawBranch;
  const upstream = upstreamR.code === 0 ? upstreamR.stdout.trim() : null;
  let ahead = 0;
  let behind = 0;
  if (upstream) {
    const counts = await g(['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
    const m = counts.code === 0 ? /^(\d+)\s+(\d+)/.exec(counts.stdout.trim()) : null;
    if (m) { ahead = Number(m[1]); behind = Number(m[2]); }
  }
  // 远端一览:名字来自仓库配置,以 - 开头的不拿去问(会被当成选项);Forsion Git 的站点读缓存(读不到 = 认不出那个站,照 other 显示)
  const names = remotesR.code === 0 ? remotesR.stdout.split('\n').map((line) => line.trim()).filter(Boolean) : [];
  const [urls, upstreamRemote, site] = await Promise.all([
    Promise.all(names.filter((n) => !n.startsWith('-')).slice(0, REMOTES_LISTED).map(async (name) => ({ name, r: await g(['remote', 'get-url', name]) }))),
    // 与 gitPush 同一个判法:.remote 和 .merge(refs/heads/…)都在才算配了上游,缺一样 gitPush 不跟它走
    rawBranch && !detached ? Promise.all([g(['config', '--get', `branch.${rawBranch}.remote`]), g(['config', '--get', `branch.${rawBranch}.merge`])])
      .then(([r, m]) => (r.code === 0 && m.code === 0 && m.stdout.trim().startsWith('refs/heads/') ? r.stdout.trim() : '')) : Promise.resolve(''),
    Promise.resolve(forsionGit()?.hosting()).catch(() => null),
  ]);
  const raws = urls.filter((u) => u.r.code === 0).map((u) => ({ name: u.name, raw: u.r.stdout.split('\n')[0].trim() }));
  // 有 Forsion Git 远端才去认组织仓库(商业版组织名单,缓存的;读不到照个人仓库显示)。冷缓存最多等 ORGS_WAIT_MS:
  // 审批说明(approvals 给 gitApprovalPreview 3 秒)也走这里,不能让名单把推到哪、⚠ 推送地址那几行挤掉;没等到的下次就有了
  const onForsion = !!site && raws.some((u) => describeRemote(u.name, u.raw, '', site.origin).host === 'forsion');
  const orgs = onForsion ? await Promise.race([
    Promise.resolve(forsionGit()?.orgs()).catch(() => null),
    new Promise<null>((resolve) => { setTimeout(() => resolve(null), ORGS_WAIT_MS).unref(); }),
  ]) : null;
  const remoteList = raws.map((u) => describeRemote(u.name, u.raw, maskRemoteUrl(u.raw), site?.origin ?? null, orgs));
  const lines = statusR.code === 0 ? statusR.stdout.split('\n').filter(Boolean) : [];
  const changes = lines.map(parseStatusLine).filter((c): c is GitChangeInfo => !!c);
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;
  for (const c of changes) {
    if (c.code === '??') { untracked++; continue; }
    if (c.code === '!!') continue;
    if (c.code[0] !== ' ') staged++;
    if (c.code[1] !== ' ') unstaged++;
  }
  // 没登记的内嵌仓:未跟踪的文件夹里有 .git(直接提交会被 embedded_repo 拒,界面给三个出路)
  const embedded: string[] = [];
  for (const c of changes) {
    if (c.code !== '??' || embedded.length >= 10) continue;
    // 带空格 / 引号的名字 git 会加 C 风格引号(`?? "My Repo/"`):先解开(Codex 评审)
    const p = c.path.startsWith('"') ? cUnquote(c.path, 0)?.value ?? '' : c.path;
    if (!p.endsWith('/')) continue;
    if (await fs.lstat(path.join(top || real, p, '.git')).then(() => true, () => false)) embedded.push(p);
  }
  return {
    available: true, repo: true, nested: !!scope, branch, detached, upstream, ahead, behind,
    ...(scope ? { scope } : {}), ...(top ? { root: top } : {}), ...(embedded.length ? { embedded } : {}), ...(!commits.length && unborn ? { noCommits: true } : {}),
    staged, unstaged, untracked, changes: changes.slice(0, GIT_CHANGES_SHOWN), changesTotal: changes.length, commits,
    remote: remoteR.code === 0 ? maskRemoteUrl(remoteR.stdout) : null,
    remotes: names.length, remoteList, pushRemote: pushRemoteOf(names, upstreamRemote),
    configRisks: risk?.write ?? [], trusted, ...(unread ? { changesUnread: true } : {}),
  };
}

// ── 汇总 ───────────────────────────────────────────────────────────────────

async function projectSkills(cwd: string): Promise<ProjectSkillInfo[]> {
  const found = await listProjectSkills(cwd).catch(() => []);
  return found.map(({ skill, dir, legacy }) => ({ id: skill.id, name: skill.name, description: skill.description || '', path: dir, legacy }));
}

/** 一个仓的一行状态(清单用)。读不到的项留空,不让一个坏仓拖垮整张清单。 */
export async function repoInfo(r: ProjectRepo): Promise<ProjectRepoInfo> {
  const s = await gitSummary(repoCwd(r)).catch((): GitSummary => ({ available: true, repo: false }));
  if (!s.repo) return { ...r };
  const push = s.pushRemote ? s.remoteList?.find((x) => x.name === s.pushRemote) : undefined;
  return {
    ...r, branch: s.branch, ...(s.detached ? { detached: true } : {}), ...(s.noCommits ? { noCommits: true } : {}),
    upstream: s.upstream ?? null, ahead: s.ahead ?? 0, behind: s.behind ?? 0,
    changes: s.changesTotal ?? s.changes?.length ?? 0, ...(s.changesUnread ? { changesUnread: true } : {}),
    remoteHost: push ? push.host : s.remoteList?.length ? 'other' : null,
  };
}

/** 清单排序:项目自己的第一;然后有改动 / 领先落后的;然后干净的;额外文件夹的一组排最后。组内按名字。 */
export function sortRepoInfos(list: ProjectRepoInfo[]): ProjectRepoInfo[] {
  const rank = (r: ProjectRepoInfo): number => (r.group === 'project' ? 0 : r.group === 'inside' ? 1 : 2);
  const busy = (r: ProjectRepoInfo): number => ((r.changes ?? 0) > 0 || (r.ahead ?? 0) > 0 || (r.behind ?? 0) > 0 || r.changesUnread ? 0 : 1);
  return [...list].sort((a, b) => rank(a) - rank(b) || busy(a) - busy(b) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** 带状态的清单(并发 4 个仓读)。超过 REPOS_LISTED 的只回个数。 */
export async function projectRepoInfos(projectDir: string, extraRoots: readonly string[] = []): Promise<{ repos: ProjectRepoInfo[]; more: number }> {
  const all = await listProjectRepos(projectDir, extraRoots);
  // 先粗排(project → inside → extra),只给前 REPOS_LISTED 个读状态;额外文件夹的仓数不多,一般都在
  const pool = [...all.filter((r) => r.group !== 'extra').slice(0, REPOS_LISTED), ...all.filter((r) => r.group === 'extra')].slice(0, REPOS_LISTED);
  const infos: ProjectRepoInfo[] = new Array(pool.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, pool.length) }, async () => {
    while (next < pool.length) { const i = next++; infos[i] = await repoInfo(pool[i]); }
  }));
  return { repos: sortRepoInfos(infos), more: Math.max(0, all.length - pool.length) };
}

/** 面板一次拉全:各段并行,任何一段失败都不拖垮其余(git 缺席就是 available:false,技能读不了就是空表)。
 *  opts.extraRoots = 会话的额外文件夹(只用来找仓;不给 = 只看项目自己和它里面的)。repos:false = 不扫仓库清单(工具 / 审批说明用)。 */
export async function projectContext(cwd: string, opts: { extraRoots?: readonly string[]; repos?: boolean } = {}): Promise<ProjectContext> {
  const canonical = await canonicalProjectPath(cwd);
  const [doc, skills, plans, settings, git, repos] = await Promise.all([
    docInfo(canonical),
    projectSkills(canonical),
    listProjectPlans(canonical).catch(() => []),
    readProjectSettings(canonical).catch(() => null),
    gitSummary(canonical).catch((): GitSummary => ({ available: false, repo: false })),
    opts.repos === false ? Promise.resolve(null) : projectRepoInfos(canonical, opts.extraRoots ?? []).catch(() => null),
  ]);
  if (git.repo && git.remote) void rememberProjectRemote(canonical, git.remote).catch(() => {});
  return {
    cwd: canonical, workspaceDir: path.join(canonical, WORKSPACE_DIR_NAME), workspaceDirName: WORKSPACE_DIR_NAME, doc, skills, plans, settings, git,
    ...(repos ? { repos: repos.repos, ...(repos.more ? { reposMore: repos.more } : {}) } : {}),
  };
}
