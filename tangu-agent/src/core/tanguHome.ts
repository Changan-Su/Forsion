/**
 * Tangu 本地 home 目录统一布局(单一事实来源,各处不再散落拼路径)。
 *
 * 两层布局(2026-07-12 起):引擎私有数据全在 home 内;desktop 与引擎**共用**的文件在
 * 「共享域」= home 的父目录(见 forsionSharedDir)。桌面托管形态:
 *
 *   ~/.forsion/                     ← 共享域(auth.json / provider-auth.json / config.json / activity/)
 *   └── tangu/                      ← 引擎 home(desktop spawn 传 TANGU_HOME 指此;~/.tangu 软链亦指此)
 *       ├── agents/  memory/  skills/  plugins/  state.db  wechat/ ...
 *       ├── providers.json  mcp.json  engines.json  engine-prefs.json
 *       └── pgdata/
 *
 * 纯 standalone(无 desktop,~/.tangu 为真目录)/云 worker/测试重定向:共享域=home 自身,旧行为零变化。
 * 仅 standalone/TUI/desktop 形态使用;microserver/worker 不读本目录。
 * 测试/多实例可用 env TANGU_HOME 整体重定向。
 */
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { accountHome, engineRoot, isMultiAccount, requireAccountId } from './accountScope.js';
import { phoneMode } from './phoneMode.js';

export function tanguHome(): string {
  // 多账号模式:每个账号一个 home(<engineRoot>/accounts/<id>);不在账号上下文里就抛,绝不落进共用目录(core/accountScope.ts)。
  if (isMultiAccount()) return accountHome(requireAccountId('tanguHome'));
  return process.env.TANGU_HOME || join(homedir(), '.tangu');
}

/**
 * Forsion 共享域:desktop 与引擎共用文件(auth.json/provider-auth.json/config.json/activity/)的所在地。
 * home 目录名为 `tangu`(桌面托管 ~/.forsion/tangu;CLI 经 ~/.tangu 软链指入)→ 父目录(如 ~/.forsion);
 * 否则(纯 standalone ~/.tangu 真目录、云 worker、测试)→ home 自身=旧行为。经 realpath 判断:
 * ~/.tangu 是软链时按真身归位,CLI 与桌面不分脑。
 * desktop/electron/forsionHome.ts 的 forsionHomeDir 逐行照抄本函数,改一边必须改另一边:同一个 TANGU_HOME
 * 两边解析出不同的 config.json,跨进程写锁 `<config.json>.lock` 就各锁各的(两边 test 同形态对照)。
 */
export function forsionSharedDir(): string {
  // 多账号模式:共享域 = 账号 home 自身(不走「目录名叫 tangu 就跳父目录」:账号 id 叫 tangu 也不能跳到 accounts/)。
  // config.json / auth.json / provider-auth.json / connector-auth.json 因此都是每人一份。
  if (isMultiAccount()) return tanguHome();
  const h = tanguHome();
  let real = h;
  try { real = realpathSync(h); } catch { /* home 尚不存在:按字面路径判断 */ }
  return basename(real) === 'tangu' ? dirname(real) : h;
}

/** `.env` 是引擎级的(多账号模式下在引擎根,不在任何账号的 home 里)。 */
export const envFile = (): string => join(isMultiAccount() ? engineRoot() : tanguHome(), '.env');

/**
 * 加载 ~/.tangu/.env(KEY=VALUE 行;# 注释;引号可选)进 process.env——**已存在的环境变量不覆盖**
 * (真实 shell 环境 > .env 文件)。须在 parseConfig 之前调用;模板见包根 example.env。
 * 注:TANGU_HOME 本身只能来自真实环境(鸡生蛋:定位 .env 要先有 home)。
 * 多账号模式下 `.env` 里的 TANGU_HOME / TANGU_MULTI_ACCOUNT 一律跳过(打一行 warn):引擎根和开关只认真实环境 ——
 * 否则真实环境没给 TANGU_HOME 时,.env 会在启动途中把引擎根(账号库、登记表的位置)挪走。
 */
const ENGINE_ONLY_ENV_KEYS = new Set(['TANGU_HOME', 'TANGU_MULTI_ACCOUNT']);

export function loadTanguEnv(): void {
  let raw: string;
  try {
    raw = readFileSync(envFile(), 'utf8');
  } catch {
    return; // 无 .env 是常态
  }
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i <= 0) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (isMultiAccount() && ENGINE_ONLY_ENV_KEYS.has(k)) {
      console.warn(`[tangu] multi-account mode: ignoring ${k} in ${envFile()} (only the real environment can set it)`);
      continue;
    }
    if (k && process.env[k] === undefined) process.env[k] = v;
  }
}

// 共享域文件(desktop 也直接读写,见 forsionSharedDir 注释)
export const authFile = (): string => join(forsionSharedDir(), 'auth.json');
export const providerAuthFile = (): string => join(forsionSharedDir(), 'provider-auth.json');
/** 远端 MCP 的 OAuth 令牌(mcp/oauth.ts):只存本机、不上云,C4 读拒绝。 */
export const connectorAuthFile = (): string => join(forsionSharedDir(), 'connector-auth.json');
export const providersFile = (): string => join(tanguHome(), 'providers.json');
/** 连接器目录的本机缓存:桌面主进程拉 /api/connectors 后写,引擎只读(alwaysAsk);受保护配置,模型写要问。 */
export const connectorCatalogFile = (): string => join(tanguHome(), 'connector-catalog.json');
export const mcpConfigFile = (): string => join(tanguHome(), 'mcp.json');
/** 外部 agent 引擎清单(覆盖/新增内置引擎):{ engines: EngineDef[] }。 */
export const enginesFile = (): string => join(tanguHome(), 'engines.json');
/** 外部 agent 引擎偏好(每引擎默认模型等):{ [engineId]: { defaultModel } }。 */
export const enginePrefsFile = (): string => join(tanguHome(), 'engine-prefs.json');
/**
 * 统一实例配置(唯一真源):cloud/database/server/sandbox/workspace/providers/mcp/engines/
 * enginePrefs/specialAgents/plugins/browser/wechat 全段。存在即权威(见 core/config.ts);
 * 不存在则各 loader 回落各自 legacy 文件(过渡/测试)。CLI/桌面/standalone 三端共读写 → 共享域。
 */
export const configFile = (): string => join(forsionSharedDir(), 'config.json');
export const skillsDir = (): string => join(tanguHome(), 'skills');
/** 用户安装的全局插件目录(~/.tangu/plugins;可写、跨升级保留)。首方插件随包发在 <pkg>/plugins。 */
export const pluginsDir = (): string => join(tanguHome(), 'plugins');
/** 本地 Normal Agent 目录:每个 agent 一个子文件夹 <slug>/(config.toml + SOUL.md + MEMORY.md + LOG/ + Library/)。 */
export const agentsDir = (): string => join(tanguHome(), 'agents');
/** 外部引擎(Codex / PI 等 CLI,视作特殊的独立 Agent)的私聊工作区:~/.tangu/engines/<id>/Library(引擎没有 Tangu 记忆,只有这个目录)。 */
export const engineLibDir = (id: string): string => join(tanguHome(), 'engines', id, 'Library');
/** 独立团队(Agent 轨道的持久团队实体)目录:~/.tangu/teams/<slug>/(config.toml + TEAM.md + Library/)。绝不在调用点拼 join(homedir(),'.tangu','teams')。 */
export const teamsDir = (): string => join(tanguHome(), 'teams');
/** 默认 Agent 的 slug(承载迁移自旧全局记忆/日志;无 agentSlug 时记忆落此)。 */
export const DEFAULT_AGENT_SLUG = 'xyra';
/** 人的文件夹(2026-10-20,和 agents/<slug>/ 对称):HUMAN.md 和这个人协作的共识 / AGENT.md 人写给所有 Agent 的要求 /
 *  SOUL.md Agent 们对人的认识 / MEMORY.md 人自己记的(原 USER.md)。方案页 docs/ToBeImproved/用户资料文件夹对称方案_2026-10-19。 */
export const humanDir = (): string => join(tanguHome(), 'human');
/** 全局用户画像文件(旧位置;内容已迁进 human/MEMORY.md,旧版设备仍读它,agents/humanFolder 的镜像管两边一致)。 */
export const userMdFile = (): string => join(tanguHome(), 'USER.md');
/** 人自己写的那份:human/MEMORY.md;还没迁过来时退回旧位置 USER.md。不存在 / 读失败返回空串。 */
export function readUserMd(): string {
  try { return readFileSync(join(humanDir(), 'MEMORY.md'), 'utf8'); } catch { /* 还没迁 */ }
  try { return readFileSync(userMdFile(), 'utf8'); } catch { return ''; }
}
/** 新装机播种的 USER.md 模板(全局用户画像,供用户发现并填写)。第一次见面的合并认得它:一边是这份空模板就用另一边,别把模板行混进真画像。
 *  10-29 去掉了「Agents may also add to it」:这份是人自己的本子,Agent 认识到的写进 human/SOUL.md(画像)。旧装机留下的旧模板见 LEGACY_USER_MD_TEMPLATES。 */
export { USER_MD_TEMPLATE, LEGACY_USER_MD_TEMPLATES } from '../contracts/agentSyncRules.js';
import { USER_MD_TEMPLATE, LEGACY_USER_MD_TEMPLATES } from '../contracts/agentSyncRules.js';
/** 是不是没人动过的空模板(新旧都算;忽略换行风格与首尾空白)。 */
export function isUserMdTemplate(s: string): boolean {
  const t = s.replace(/\r\n/g, '\n').trim();
  return [USER_MD_TEMPLATE, ...LEGACY_USER_MD_TEMPLATES].some((tpl) => tpl.trim() === t);
}
/** 给提示词读的那份:还是空模板就当空(别把一页空标题每轮注入)。镜像 / 首次见面照旧用 readUserMd 读原文。 */
export function readUserMdForPrompt(): string {
  const s = readUserMd();
  return isUserMdTemplate(s) ? '' : s;
}
/** 默认日历的旧位置:老版本种在默认笔记库根上的 Calendar.db(新用户没有),还在就和 human/CALENDAR.db 双向镜像。
 *  桌面经 FORSION_DEFAULT_CALENDAR 告诉引擎;没给(台架、云端、命令行)就不碰任何笔记库。 */
export const defaultCalendarFile = (): string | null => process.env.FORSION_DEFAULT_CALENDAR?.trim() || null;
/** human/ 里一份的原文;缺文件 / 读失败给空串。给提示词读:不建目录、不碰修改记录。 */
export function readHumanFile(file: string): string {
  try { return readFileSync(join(humanDir(), file), 'utf8'); } catch { return ''; }
}
/** human/ 首次就位:只复制不删、幂等。human/MEMORY.md 已经在了就不动(USER.md 后来变了是 agents/humanFolder 镜像的事)。 */
export function ensureHumanFolder(): void {
  mkdirSync(humanDir(), { recursive: true });
  if (lstatSync(humanDir()).isSymbolicLink()) return; // 和 store 一样不认软链:别把画像复制到链过去的别处
  if (existsSync(join(humanDir(), 'MEMORY.md')) || !existsSync(userMdFile())) return;
  if (phoneMode()) {
    // A synced note must stay missing until recovery. USER.md may be a stale mirror.
    try { if (readdirSync(humanDir()).some((name) => /^\.cloudsync-[a-f0-9]{64}\.json$/.test(name))) return; }
    catch { return; }
  }
  try { copyFileSync(userMdFile(), join(humanDir(), 'MEMORY.md'), constants.COPYFILE_EXCL); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
}

/** Special Agent(Historian/Muse)配置文件(默认关;桌面/TUI 经端点读写)。 */
export const specialAgentsConfigFile = (): string => join(tanguHome(), 'special-agents.json');
/** 后台下发的卜算子设置,每个账号一份(services/museControl.ts)。 */
export const museControlDir = (): string => join(tanguHome(), 'muse-control');
/** 代码检查点(写工具落盘前的 pre-image;每会话一个子目录,见 services/checkpoints.ts)。 */
export const checkpointsDir = (): string => join(tanguHome(), 'checkpoints');
export const pgdataDir = (): string => join(tanguHome(), 'pgdata');
/** 嵌入式 SQLite 本地库文件(TUI / standalone / desktop 三端共用,故本地会话跨前端共享)。 */
export const stateDbPath = (): string => join(tanguHome(), 'state.db');
/** 本地记忆/日志目录(MEMORY.md / log/<date>.md / .sync.json);Hermes 风格、可人工查看。 */
export const memoryDir = (): string => join(tanguHome(), 'memory');
/** per-install 设备标识文件(日志条目按 deviceId 打标,供多端合并去重)。 */
export const deviceIdFile = (): string => join(tanguHome(), 'device.json');

/** 工作区(用户项目目录)里 Tangu 自己那个点目录的名字 —— `<cwd>/.tangu/{skills,plans}`。
 *  ⚠️与家目录同名是**刻意**的,三家上游都这样(Claude Code `.claude`、Codex `.codex`、pi `.pi`
 *  各自家目录与工作区同名)。同名无害的前提是:**它绝不能进 `PROJECT_ROOT_MARKERS`**
 *  (见 services/projectDoc.ts —— 曾经进过,后果是 $HOME 恒被判成项目根)。
 *  单一常量而非各处字面量:2026-07-05 家目录做 `.tangu → .forsion` 品牌迁移时,工作区那几处
 *  字面量没跟上,双名并存漂移了 6 周才被发现。 */
export const WORKSPACE_DIR_NAME = '.tangu';
/** 只读兼容:`<cwd>/.forsion/skills` 是 v2.3.3(2026-07-07)发出去的项目级技能位置,继续认,
 *  但同 id 让 `.tangu/skills` 赢。新写入一律用 WORKSPACE_DIR_NAME。 */
export const LEGACY_WORKSPACE_DIR_NAME = '.forsion';
