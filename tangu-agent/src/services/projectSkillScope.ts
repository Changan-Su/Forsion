/**
 * GET /agent/skills 要列「这个项目的技能」时,项目目录从哪来(11-28,输入框 `/` 技能选择器)。
 *
 * 项目技能(<cwd>/.claude/skills、.agents/skills、.tangu/skills…)只在 run 里按 run 的 cwd 扫(localSkills.listFilesystemSkills
 * → currentRunCwd)。HTTP 列清单时没有 run,于是 `/` 选择器从来看不到它们。这里给路由一个目录,路由拿它 runWithRunCwd 再走原路,
 * 同名覆盖 / 停用 / 插件技能和 run 里看到的一模一样。
 *
 * **目录不从客户端收**(同 routes/projectContext 的 projectDirOf):
 *   - sessionId:只认本人会话行。取行上的 agent_config.cwd(run 就按它扫,列出来的才在 run 里取得到),没有再退 project_path。
 *   - projectPath(新对话页,还没有会话):只在它与本人某条会话行的 project_path 是同一个目录(都按 realpath)时才认 ——
 *     从没在里面开过会话的新文件夹不认,首条消息建出会话后就按 sessionId 走。
 * 解析不出来一律回 null(路由照旧回全局清单),不报错:清单是辅助信息,不该因为会话没了让 `/` 整个空掉。
 *
 * 闸:云端形态(无 hostExec)不扫用户磁盘;远端设备来的请求过契约 C8(根 / 家目录 / 受保护目录不认);多账号过账号文件夹。
 */
import { deps } from '../seams/runtime.js';
import { query } from '../core/db.js';
import { canonicalProjectPath } from './projectContext.js';
import { remoteCwdViolation } from './remoteOrigin.js';
import { accountCwdDenied } from './accessDomain.js';

export interface ProjectSkillScopeInput {
  userId: string;
  sessionId?: unknown;
  projectPath?: unknown;
  remote: boolean;
}

const canon = (p: unknown): Promise<string | null> => canonicalProjectPath(p).catch(() => null);

function decodeConfig(raw: unknown): Record<string, unknown> | null {
  let cfg = raw;
  if (typeof cfg === 'string') { try { cfg = JSON.parse(cfg); } catch { return null; } }
  return cfg && typeof cfg === 'object' ? cfg as Record<string, unknown> : null;
}

async function sessionDir(userId: string, sessionId: string): Promise<string | null> {
  const rows = await query<any[]>('SELECT user_id, project_path, agent_config FROM chat_sessions WHERE id = ? LIMIT 1', [sessionId]).catch(() => []);
  const s = rows[0];
  if (!s || s.user_id !== userId) return null;
  const cwd = decodeConfig(s.agent_config)?.cwd;
  return (typeof cwd === 'string' && cwd ? await canon(cwd) : null) ?? (s.project_path ? await canon(String(s.project_path)) : null);
}

async function knownProjectDir(userId: string, projectPath: string): Promise<string | null> {
  const want = await canon(projectPath);
  if (!want) return null;
  const rows = await query<any[]>(
    'SELECT DISTINCT project_path FROM chat_sessions WHERE user_id = ? AND project_path IS NOT NULL AND project_path <> \'\'', [userId],
  ).catch(() => []);
  if (rows.some((r) => r.project_path === want || r.project_path === projectPath)) return want;
  const real = await Promise.all(rows.map((r) => canon(String(r.project_path))));
  return real.includes(want) ? want : null;
}

/** 这次清单要带上哪个项目目录的技能;null = 不带(只回全局清单)。 */
export async function projectSkillScopeDir(input: ProjectSkillScopeInput): Promise<string | null> {
  if (!deps().profile.capabilities.hostExec) return null;
  const { userId, sessionId, projectPath } = input;
  let dir: string | null = null;
  if (typeof sessionId === 'string' && sessionId) dir = await sessionDir(userId, sessionId);
  else if (typeof projectPath === 'string' && projectPath) dir = await knownProjectDir(userId, projectPath);
  if (!dir) return null;
  if (input.remote && remoteCwdViolation(dir)) return null;
  if (accountCwdDenied(dir)) return null;
  return dir;
}
