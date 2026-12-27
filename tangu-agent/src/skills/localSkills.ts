/**
 * 本地技能加载:扫描 [包内 skills/, ~/.tangu/skills/] 的 <目录>/SKILL.md。
 * 解析 YAML frontmatter(轻量内置解析;复杂 YAML 回退文件名/首段),产出 SkillRecord 形状
 * (id 一律 `local:` 前缀,与云端 id 永不冲突)。mtime 缓存:目录树变更自动失效,无需重启。
 * 仅 standalone/TUI 经 localAssetsBrain overlay 消费;microserver/worker 不触本模块。
 *
 * 注:外部引擎(Claude Code / Codex)的技能**不再**在此自动识别——那会让外来技能冒充自有技能,
 * 混进目录与 system prompt 被 use_skill 直接调用。改由「设置 → Agent CLIs」逐个显式导入
 * (整夹复制进 ~/.tangu/skills/),导入后才以 `local:` 出现。见 engines/assets.ts。
 */
import { firstLink, isMultiAccount, perAccount } from '../core/accountScope.js';
import { promises as fs, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { skillsDir as userSkillsDir, agentsDir, WORKSPACE_DIR_NAME, LEGACY_WORKSPACE_DIR_NAME } from '../core/tanguHome.js';
import { addonSkillRoots, bundleSkillRoots, skipLinks } from '../plugins/bundles.js';
import { currentDisplayAgentSlug, currentRunCwd, currentStandIn } from '../seams/runContext.js';
import type { SkillRecord } from '../core/types.js';
import { pathWithin } from '../sandbox/hostSandboxProtection.js';
import { listAgents } from '../agents/agentRegistry.js';
import { disabledSkillNames, disabledSkillNamesKnown } from './availability.js';
import { getPluginSkill, isPluginSkillActive, listPluginSkills, PLUGIN_SKILL_PREFIX } from './pluginSkills.js';

export const LOCAL_SKILL_PREFIX = 'local:';

// bundle = 共享域 plugins/<id>/skills(市场装的第三方包):装载优先级与 user 同档,但**不是** manage_skill 会写的根,origin 不认它。
export type SkillSource = 'builtin' | 'user' | 'bundle' | 'agent' | 'project';

const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Catalog publishes imports here before an atomic rename. A populated stage is never a runnable skill. */
export const isSkillStageDirName = (name: string): boolean => name.startsWith('.skill-stage-');

/** 包内置技能目录(打包进 npm files;dist/skills/../../skills → 包根 skills/)。 */
export function builtinSkillsDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url)); // dist/skills
  return path.resolve(here, '..', '..', 'skills');
}

/** 某内置 agent 的默认技能目录(包根 agent-skills/<slug>/;供该 agent 激活时按 agent 级加载 + 播种)。 */
export function builtinAgentSkillsDir(slug: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', 'agent-skills', slug);
}
/** agent 私有技能目录 ~/.forsion/agents/<slug>/skills(用户为该 agent 增改的)。 */
function agentSkillsDir(slug: string): string {
  return path.join(agentsDir(), slug, 'skills');
}
/** 项目级技能目录 <cwd>/.tangu/skills(对标 Claude Code 的 .claude/skills)。
 *  按优先级从低到高:别家 agent 的项目技能 `.claude/skills` / `.agents/skills`(11-03 原地读,不复制)、
 *  legacy `.forsion/skills`(v2.3.3 发出去的旧位置,只读兼容)、新位置 —— 同 id 后者赢。
 *  ⚠️这些名字都**不许**进 projectDoc 的 PROJECT_ROOT_MARKERS。 */
function projectSkillsDirs(cwd: string): string[] {
  return [
    path.join(cwd, '.claude', 'skills'),
    path.join(cwd, '.agents', 'skills'),
    path.join(cwd, LEGACY_WORKSPACE_DIR_NAME, 'skills'),
    path.join(cwd, WORKSPACE_DIR_NAME, 'skills'),
  ];
}

/** 项目级技能清单(桌面「PROJECT 详情」用,不经 run 上下文):两个项目目录都扫,同 id 让新位置(.tangu)赢;
 *  legacy = 来自旧位置 .forsion/skills(只读兼容,面板据此提示用户搬家)。dir = 该技能的文件夹绝对路径。 */
export async function listProjectSkills(cwd: string): Promise<Array<{ skill: SkillRecord; dir: string; legacy: boolean }>> {
  const dirs = projectSkillsDirs(cwd);
  const scanned = await Promise.all(dirs.map((d) => scanDir(d, 'project')));
  const byId = new Map<string, { skill: SkillRecord; dir: string; legacy: boolean }>();
  scanned.forEach((skills, i) => {
    for (const s of skills) byId.set(s.id, { skill: s, dir: path.join(dirs[i], s.id.slice(LOCAL_SKILL_PREFIX.length)), legacy: i === dirs.length - 2 });
  });
  return [...byId.values()];
}

/** 极简 frontmatter 解析:--- 包围块内的顶层 `key: value` 单行标量(带引号可)。 */
export function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: raw };
  const meta: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    if (/^\s/.test(line)) continue; // 嵌套结构(metadata: 等)跳过
    const kv = line.match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v.startsWith('"') && v.endsWith('"')) {
      try { v = JSON.parse(v); } catch { v = v.slice(1, -1); }
    } else if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
    meta[kv[1].toLowerCase()] = v;
  }
  return { meta, body: raw.slice(m[0].length) };
}

interface CacheEntry {
  stamp: string;
  skills: SkillRecord[];
}
const cache = new Map<string, CacheEntry>();

/** 目录树指纹:各技能 SKILL.md 的 mtime 拼接(目录浅扫,够用且快)。 */
async function dirStamp(dir: string): Promise<string> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 'missing';
  }
  const parts: string[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || isSkillStageDirName(e.name)) continue;
    try {
      const st = await fs.stat(path.join(dir, e.name, 'SKILL.md'));
      parts.push(`${e.name}:${st.mtimeMs}`);
    } catch {
      /* 无 SKILL.md 的目录忽略 */
    }
  }
  return parts.sort().join('|');
}

function toRecord(id: string, fallbackName: string, raw: string, source: SkillSource, dir: string): SkillRecord {
  const { meta, body } = parseFrontmatter(raw);
  const firstLine = body.split('\n').find((l) => l.trim() && !l.trim().startsWith('#'))?.trim() || '';
  return {
    id,
    app_id: 'tangu',
    name: meta.name || fallbackName,
    description: meta.description || firstLine.slice(0, 200) || null,
    icon: meta.icon || null,
    category: meta.category || (source === 'builtin' ? 'built-in' : source === 'agent' ? 'agent' : source === 'project' ? 'project' : 'local'),
    version: meta.version || null,
    author: meta.author || null,
    tools: null,
    content: body.trim(),
    visibility: 'private',
    is_builtin: source === 'builtin',
    // 非标准列:localAssetsBrain/路由透传给客户端打来源徽标
    source: 'local',
    // origin: 'agent' = manage_skill 写的(自建);包内置 / bundle / 用户手写的没有这一键。徽标只认它,别认 category(agent 桶里还混着包内置的专属技能)。
    // 只在 manage_skill 会写的两个根(用户级 / agent 级)认这一键:项目里的 .tangu/skills 是随仓库来的第三方文件,写个 origin 就能冒充「自建」。
    origin: (source === 'user' || source === 'agent') && meta.origin === 'agent' ? 'agent' : null,
    // shared: SKILL.md frontmatter `shared: true` —— 该 agent 愿意把这个技能借给别的 agent(listSharedAgentSkills 只认这一位)。
    // 只对 agent 级技能有意义;用户级 / 项目级写了也不生效(它们本来就人人可见)。
    shared: source === 'agent' && /^(true|yes|1)$/i.test(meta.shared || ''),
    // disable-model-invocation(Claude Code 的 frontmatter):只许用户点名用 —— 不进模型看到的技能目录,use_skill 只在用户这一轮点了它时才放行。
    // 技能清单、设置页、/skill 选择器照常列它(用户得找得到它才能点名)。
    disableModelInvocation: /^(true|yes|1)(\s+#.*)?$/i.test(meta['disable-model-invocation'] || ''), // 允许行尾 YAML 注释
    // adaptNote: 文件夹里的 .forsion-adapt.md 算不算数(见 skills/invocation.ts acceptsAdaptNote)。只认商店来源装的(src-<来源 id>-…)且在用户 / Agent 目录里的。
    adaptNote: (source === 'user' || source === 'agent') && /^src-[0-9a-f]{8}-/.test(path.basename(dir)),
    // projectScoped: 从项目目录(.claude/.agents/.tangu/skills)扫出来的 —— 随仓库来的文件,skillLoadout 不把它物化进账号云盘(11-28 Codex 评审)。
    projectScoped: source === 'project',
    // dir: 这个技能的文件夹(绝对路径)。use_skill 把它告诉模型 —— 正文里写的 scripts/ references/ 这类相对路径才有处可找。
    // 引擎内部用:对外接口(routes/assets.skillSummary、上云)都是逐字段挑,不带它。
    dir,
  } as SkillRecord & { source: string; origin: 'agent' | null; shared: boolean; disableModelInvocation: boolean; adaptNote: boolean; projectScoped: boolean; dir: string };
}

async function scanDir(dir: string, source: SkillSource): Promise<SkillRecord[]> {
  const stamp = await dirStamp(dir);
  const cached = cache.get(dir);
  if (cached && cached.stamp === stamp) return cached.skills;

  const skills: SkillRecord[] = [];
  let entries;
  try {
    // 多账号模式:技能目录本身是软链就当空(不跟链读到账号文件夹之外)
    if (isMultiAccount() && firstLink(dir)) throw new Error('linked skills folder');
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    cache.set(dir, { stamp, skills });
    return skills;
  }
  for (const e of entries) {
    if (!e.isDirectory() || isSkillStageDirName(e.name)) continue; // 软链条目的 Dirent 不是目录,本来就跳过
    const file = path.join(dir, e.name, 'SKILL.md');
    if (isMultiAccount() && firstLink(file)) continue; // 多账号模式:SKILL.md 是软链 → 跳过
    let raw: string;
    try {
      raw = await fs.readFile(file, 'utf-8');
    } catch {
      continue;
    }
    skills.push(toRecord(`${LOCAL_SKILL_PREFIX}${e.name}`, e.name, raw, source, path.join(dir, e.name)));
  }
  cache.set(dir, { stamp, skills });
  return skills;
}

// 多账号模式每个账号各播一次(core/accountScope.ts);单人模式一个槽,行为不变。
const seedingSlot = perAccount((): { p: Promise<SeedReport> | null } => ({ p: null }));

/**
 * 播种指纹:**与被描述的东西同住**——写在技能目录里的 `.seed-stamp`,内容 = 我们写下去时**整棵目录树**的哈希。
 *
 * 为什么不是集中式账本(第一版就是,codex 一次打穿):账本与目录是两次独立写入,复制成功而账本写失败
 * (只读/磁盘满)就永久错位——目标已是 v2、账本还记 v1,下一版把它误判成「用户改过」而永久停更;
 * 反过来复制中途失败、账本却已推进,缺的文件永远补不回来。同住 + 整目录原子替换就没有这个断层。
 *
 * 为什么哈希整棵树而不只 SKILL.md:用户可能只改了 `scripts/` 或模板而没碰 SKILL.md,只看 SKILL.md
 * 会把他的改动当「没动过」覆盖掉。
 */
const SEED_STAMP = '.seed-stamp';

/** 操作系统垃圾:不是技能内容,却会进哈希 —— 2026-08-19 实翻:`skill-creator` 因为源与家目录各有
 *  一个内容不同的 `.DS_Store`(Finder 一开文件夹就写),被永久判成「用户改过」保护住,内置更新
 *  再也传不下去,还朝用户喊「删掉你的技能目录」。判据必须只看技能内容。 */
const OS_JUNK = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
/** 指纹算法的三代。判「用户没动过」时三种都认(见 treeHash 注释),写下去的一律是 current。
 *    legacy  —— 什么都算(连 OS 垃圾);
 *    v2      —— 不算 OS 垃圾(08-19);
 *    current —— 再不算跑脚本留下的缓存(10-05):模型照技能说明在技能文件夹里跑 `python -m scripts.x`,解释器就往里写
 *               `__pycache__/*.pyc`。算进去的话,跑过一次脚本的内置镜像就被永久判成「用户改过」,内置更新再也传不下去
 *               (与 `.DS_Store` 同一种病;带脚本的内置技能正是 skill-creator)。
 *  只放过名叫 `__pycache__` 的**目录**和以 `.pyc` 结尾的**普通文件**:名字碰巧以 .pyc 结尾的目录照常往里走 ——
 *  整个跳过的话,用户放在里面的真文件不进指纹,镜像显得「没动过」,下一次内置更新就把它们替换掉了(Codex 评审 10-05)。 */
type HashVariant = 'current' | 'v2' | 'legacy';

/** 目录树指纹:相对路径 + 内容,排序后一起哈希;`.seed-stamp` 与 OS 垃圾不参与(都不是内容)。
 *
 *  ⚠️ **收窄参与集不是自动向后兼容的**(Codex 2026-08-19 P1):老版本按「含 OS 垃圾」算出的指纹
 *  已经写在用户机器上了。若只改算法不认旧值,那些**目录里恰好有 `.DS_Store` 的、原本一直正常跟更新的**
 *  镜像会在下一次内置更新时算出不同的 curHash → 被误判成「用户改过」→ 永久停更。也就是把本次要修的
 *  病换个人群复发。所以判定处必须**两种算法都认**(`legacy=true` 复现旧值),更新/自愈时再把指纹
 *  改写成新算法值,逐台迁移过去。 */
export async function treeHash(dir: string, variant: HashVariant = 'current'): Promise<string | null> {
  const files: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    const entries = await fs.readdir(path.join(dir, rel), { withFileTypes: true });
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (variant === 'current' && e.name === '__pycache__') continue;
        await walk(r);
      } else if (
        e.isFile() && r !== SEED_STAMP &&
        (variant === 'legacy' || !OS_JUNK.has(e.name)) &&
        !(variant === 'current' && e.name.endsWith('.pyc'))
      ) files.push(r);
    }
  };
  try {
    await walk('');
  } catch {
    return null; // 目录不存在
  }
  files.sort();
  const h = createHash('sha256');
  for (const f of files) {
    h.update(f);
    h.update('\0');
    h.update(await fs.readFile(path.join(dir, f)));
    h.update('\0');
  }
  return h.digest('hex').slice(0, 16);
}

const readStamp = async (dir: string): Promise<string | null> =>
  fs
    .readFile(path.join(dir, SEED_STAMP), 'utf8')
    .then((s) => s.trim() || null)
    .catch(() => null);

/**
 * 整目录**替换**(不是 merge):先复制到同盘暂存目录,再原子换上去。
 * merge 的毛病是源里删掉的文件会残留在用户那边 —— 上一版留下的脚本还在,还可能被枚举执行(codex)。
 * 指纹写在暂存目录里一起换上去,所以「目录内容」与「它的指纹」永远是同一次提交,不会各自成功一半。
 */
async function replaceDir(srcDir: string, destDir: string, stamp: string): Promise<boolean> {
  const staging = `${destDir}.seed-tmp-${process.pid}`;
  const trash = `${destDir}.seed-old-${process.pid}`;
  try {
    await fs.rm(staging, { recursive: true, force: true });
    // 多账号模式:播种进账号文件夹时不复制软链条目
    await fs.cp(srcDir, staging, isMultiAccount() ? { recursive: true, filter: skipLinks } : { recursive: true });
    await fs.writeFile(path.join(staging, SEED_STAMP), stamp, 'utf8');
    let hadOld = false;
    try {
      await fs.rename(destDir, trash);
      hadOld = true;
    } catch {
      /* 目标本来就不存在 */
    }
    try {
      await fs.rename(staging, destDir);
    } catch (e) {
      if (hadOld) await fs.rename(trash, destDir).catch(() => {}); // 换不上去 → 把旧的放回来
      throw e;
    }
    if (hadOld) await fs.rm(trash, { recursive: true, force: true }).catch(() => {});
    return true;
  } catch {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    return false;
  }
}

export interface SeedReport {
  installed: string[];
  updated: string[];
  /** 有新版但被保护住没更新的(用户改过 / 老装机无指纹)。上层据此提示,而不是静默停更。 */
  protectedStale: string[];
}

/**
 * 把 srcDir 下的技能子目录复制进 destRoot。按目录工作,便于测试。
 *
 * 语义(2026-07-26 改):**用户没改过的副本跟着内置更新,改过的原样保护**。
 * 旧写法是「目标已存在就永远跳过」,本意护用户改动,实际后果是内置技能的修订**永远传不下去** ——
 * 而查表时用户目录优先,于是陈年副本一直遮住仓库里已修好的版本(实测:forsion-plugin 仓库 1.3.0、
 * 家目录 1.0.0,新增的一整节 agent 根本看不到)。
 *
 * 判据是**目录树哈希**而非版本号:版本号靠作者自觉 bump,哈希不会说谎。
 *
 * ⚠️**没有指纹的既有副本一律保护,不自动迁移**。诱惑是「假定它没被改过,覆盖了事」——但那会吃掉用户
 * 在旧机制下做过的所有编辑,而旧机制恰恰鼓励编辑(播种的初衷就是「可见可改」)。代价是老装机上的陈年
 * 副本仍挡着新版,所以这里**必须把话说出来**(见 protectedStale),让上层提示用户,而不是静默停更。
 */
export async function seedSkillsInto(srcDir: string, destRoot: string): Promise<SeedReport> {
  const out: SeedReport = { installed: [], updated: [], protectedStale: [] };
  let names: string[];
  try {
    names = (await fs.readdir(srcDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name);
  } catch {
    return out; // 源不存在 → 跳过
  }
  await fs.mkdir(destRoot, { recursive: true }).catch(() => {});
  for (const name of names) {
    const srcSkill = path.join(srcDir, name);
    const dest = path.join(destRoot, name);
    const hasSkillMd = await fs
      .access(path.join(srcSkill, 'SKILL.md'))
      .then(() => true)
      .catch(() => false);
    if (!hasSkillMd) continue; // 不是技能目录
    const srcHash = await treeHash(srcSkill);
    if (!srcHash) continue;
    const curHash = await treeHash(dest);
    if (curHash === null) {
      if (await replaceDir(srcSkill, dest, srcHash)) out.installed.push(name);
      continue;
    }
    if (curHash === srcHash) {
      // 已经是这一版。老装机可能没有指纹、或指纹是旧算法(含 OS 垃圾)算的 → 写一个新算法值:
      // 内容既然与内置逐字节相同,改它吃不掉任何改动,于是下一次内置更新就能正常跟上
      // (这是老装机唯一安全的自愈口子;旧算法指纹的迁移也走这里)。
      if ((await readStamp(dest)) !== curHash) {
        await fs.writeFile(path.join(dest, SEED_STAMP), srcHash, 'utf8').catch(() => {});
      }
      continue;
    }
    const stamp = await readStamp(dest);
    // 指纹与「现在的目录内容」对得上 = 用户没动过。新旧两种算法都认:旧值是上一版代码写下的,
    // 不认它就等于把一批本来正常的镜像判成「用户改过」(见 treeHash 注释)。更新后写的是新算法值。
    const untouched = !!stamp && (stamp === curHash || stamp === (await treeHash(dest, 'v2')) || stamp === (await treeHash(dest, 'legacy')));
    if (untouched) {
      if (await replaceDir(srcSkill, dest, srcHash)) out.updated.push(name); // 用户没动过 → 跟着更新
    } else {
      out.protectedStale.push(name); // 用户改过 / 老装机无指纹 → 保护并报告
    }
  }
  return out;
}

/**
 * 首启把包内置技能复制进 ~/.tangu/skills,让内置技能像 Claude/Codex 那样落用户家目录、可见可改。
 * 已存在则跳过(护用户编辑/导入);包内副本仍作运行时来源 + 兜底(复制失败/首跑竞态时不至于看不到技能)。
 * 幂等,进程内只跑一次。
 */
export async function seedBuiltinSkills(): Promise<SeedReport> {
  // ⚠️共享 Promise,不是布尔闩:布尔闩的语义其实是「后来的调用**不等**第一次跑完」——并发首调会去扫
  // 一个正在被写的目录,读到半个技能;而且第一次抛错后闩仍为 true,本进程永不重试(codex)。
  const slot = seedingSlot();
  if (!slot.p) {
    slot.p = seedSkillsInto(builtinSkillsDir(), userSkillsDir()).catch((e) => {
      slot.p = null; // 失败允许下次重试
      throw e;
    });
  }
  const r = await slot.p;
  // 有新版却被保护住的,说出来 —— 静默停更就是这次事故的成因(用户看不到内置技能已经修好了)。
  if (r.protectedStale.length) {
    console.warn(
      `[skills] 内置技能有更新但你的副本不同,已保护未覆盖: ${r.protectedStale.join(', ')}。` +
        `想用新版就删掉 ${userSkillsDir()}/<名字> 后重启。`,
    );
  }
  return r;
}

/** 列出当前 run 可见的本地技能。作用域从泛到专,越具体越优先(同 id 覆盖):
 *  内置(全局) < bundle(Forsion 插件内嵌) < 用户 ~/.forsion/skills < **当前 agent** agents/<slug>/skills(+包内置默认) < **项目** <cwd>/.tangu/skills(旧位置 <cwd>/.forsion/skills 仍认,同 id 让新的赢)。
 *  agent/项目级仅在有激活 agent / host cwd 时加入,故云端/无上下文时行为与原来一致。 */
/** 用户目录里指纹仍匹配的技能 —— 即「原样的内置镜像,用户没动过」:id → 它现在的指纹。 */
async function untouchedMirrors(destRoot: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let names: string[];
  try {
    names = (await fs.readdir(destRoot, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return out;
  }
  await Promise.all(
    names.map(async (n) => {
      const dir = path.join(destRoot, n);
      const stamp = await readStamp(dir);
      if (stamp && stamp === (await treeHash(dir))) out.set(`${LOCAL_SKILL_PREFIX}${n}`, stamp);
    }),
  );
  return out;
}

/** 供管理目录识别随包播种、尚未被用户改动的镜像；只读原件不能被编辑接口误认作用户作品。 */
export async function isUntouchedSeedMirror(dir: string): Promise<boolean> {
  const stamp = await readStamp(dir);
  return !!stamp && stamp === (await treeHash(dir));
}

// 包内置技能的指纹,按 SKILL.md 的 mtime 缓存(引擎运行期间包目录不变;每次列技能都重算要多读一遍全部文件)。
const builtinHashCache = new Map<string, { at: number; hash: string | null }>();
async function builtinTreeHash(name: string): Promise<string | null> {
  const dir = path.join(builtinSkillsDir(), name);
  const at = await fs.stat(path.join(dir, 'SKILL.md')).then((s) => s.mtimeMs, () => -1);
  const hit = builtinHashCache.get(name);
  if (hit && hit.at === at) return hit.hash;
  const hash = at < 0 ? null : await treeHash(dir);
  builtinHashCache.set(name, { at, hash });
  return hash;
}

/** 测试用:某个技能文件夹现在的指纹(current 算法)。 */
export const skillTreeHash = (dir: string): Promise<string | null> => treeHash(dir);

/** 分身(11-09,Codex 评审):技能正文会进技能目录描述、再经 use_skill 整份返回,不过文件读根 —— SKILL.md(或技能文件夹)
 *  软链指出它所在的技能根(指向 human/SOUL.md、本体的记忆详情……)就不装。只在分身的 run 里查;读不到真身按「指出去」算。 */
function skillStaysInRoot(s: SkillRecord, root: string): boolean {
  try {
    const dir = String((s as { dir?: string }).dir || '');
    return !!dir && pathWithin(realpathSync.native(path.join(dir, 'SKILL.md')), realpathSync.native(root));
  } catch { return false; }
}

/** 项目技能的 SKILL.md(解开软链后)还在项目目录里吗?远端设备列项目技能时只给这些(routes/assets,11-28 Codex 评审)。非项目技能恒 true。 */
export function projectSkillStaysIn(s: SkillRecord, projectDir: string): boolean {
  return (s as { projectScoped?: boolean }).projectScoped !== true || skillStaysInRoot(s, projectDir);
}

/** 拓展包里的技能为什么没进清单:同 id 已有别的技能(哪一档的根)、被排在前面的拓展占了,或用户把这个名字停用了。 */
export type AddonSkillConflict = { kind: 'skill'; source: SkillSource } | { kind: 'addon'; package: string } | { kind: 'disabled' } | { kind: 'unknown' };
/** 回报用:一个被点名的拓展包的技能,进了清单的与没进的。 */
export interface AddonSkillOutcome { package: string; installed: string[]; skipped: Array<{ id: string; conflictsWith: AddonSkillConflict }> }

async function listFilesystemSkills(addonSink?: AddonSkillOutcome[]): Promise<SkillRecord[]> {
  await seedBuiltinSkills(); // 首启把内置复制进 ~/.forsion/skills(幂等;覆盖 TUI 等不走 standalone 启动的入口)
  const roots: Array<[string, SkillSource]> = [
    [builtinSkillsDir(), 'builtin'],
    // Forsion bundle 内嵌技能(共享域 plugins/<id>/skills/):内置 < bundle < 用户(同 id 用户改动胜);
    // 单独一档 source:装载与 user 同待遇,但 origin(自建徽标)只认 user / agent 两个根——第三方包写个 origin 就能冒充(评审实证)。
    ...bundleSkillRoots().map((d): [string, SkillSource] => [d, 'bundle']),
    [userSkillsDir(), 'user'],
  ];
  // 分身(11-09):技能是人设的一部分、跟着本体走 —— 按本体的技能目录装(读根那边对这几个目录只读放行,见 services/accessDomain)
  const slug = currentStandIn()?.bodySlug || currentDisplayAgentSlug();
  if (slug && SAFE_SLUG.test(slug)) {
    roots.push([builtinAgentSkillsDir(slug), 'agent']); // 该 agent 的包内置默认技能
    roots.push([agentSkillsDir(slug), 'agent']);        // 用户为该 agent 增改的(覆盖同 id 默认)
  }
  const cwd = currentRunCwd();
  if (cwd) for (const d of projectSkillsDirs(cwd)) roots.push([d, 'project']);

  const standIn = currentStandIn();
  const rawScanned = await Promise.all(roots.map(([dir, src]) => scanDir(dir, src)));
  const scanned = rawScanned.map((list, i) => (standIn ? list.filter((s) => skillStaysInRoot(s, roots[i][0])) : list));
  // 停用状态按作用域过滤候选版本，而不是删除目录。Agent 排除继承只影响全局候选；
  // 同名 Agent 专属版仍可生效。项目级候选完全不参与本次管理，沿用既有顺序。
  const [disabledUser, disabledAgent, disabledInherited] = await Promise.all([
    disabledSkillNames('user'),
    slug && SAFE_SLUG.test(slug) ? disabledSkillNames('agent', slug) : Promise.resolve(new Set<string>()),
    slug && SAFE_SLUG.test(slug) ? disabledSkillNames('inherited', slug) : Promise.resolve(new Set<string>()),
  ]);
  // ⚠️用户目录里那些**未被改动的内置镜像**不算「用户技能」:它们只是为了可见可改而复制过去的副本,
  // 却因为排在最后而把同名的 bundle 技能盖掉,声明的 builtin < bundle < user 优先级形同虚设(codex)。
  // 判据:目录指纹仍等于我们写下去时的那一份 = 用户没动过 → 降格,让 bundle 能盖住它;
  // 用户真改过才升格为 user 层。
  const mirrors = await untouchedMirrors(userSkillsDir());
  const bundleRoots = new Set(bundleSkillRoots());
  const fromBundle = new Set<string>();
  const byId = new Map<string, SkillRecord>();
  for (let i = 0; i < scanned.length; i++) {
    const isUserRoot = roots[i][0] === userSkillsDir();
    const isBundleRoot = bundleRoots.has(roots[i][0]);
    for (const s of scanned[i]) {
      const name = s.id.slice(LOCAL_SKILL_PREFIX.length);
      const source = roots[i][1];
      if ((source === 'builtin' || source === 'bundle' || source === 'user') &&
          (disabledUser.has(name) || disabledInherited.has(name))) continue;
      if (source === 'agent' && disabledAgent.has(name)) continue;
      if (isUserRoot && mirrors.has(s.id) && byId.has(s.id)) {
        // 未改镜像不覆盖已有(内置 / bundle)条目。留下的若是包内置那条,文件夹改指家目录里的镜像:
        // 包目录在应用包里(只读、带签名),模型照说明去那里跑脚本会往里写缓存。
        // 只在镜像与包里这一版**内容相同**时才改指:镜像「没动过」但还是上一版(更新时替换失败,比如没有写权限)的话,
        // 正文是新版、文件夹是旧版,正文点名的新脚本在那里找不到(Codex 评审 10-05)。bundle 盖过内置时内容不同,同样不改。
        // 展开成新对象:byId 里的是 scanDir 缓存着的那一条,不能原地改。
        if (!fromBundle.has(s.id) && mirrors.get(s.id) === (await builtinTreeHash(name))) {
          byId.set(s.id, { ...byId.get(s.id)!, dir: (s as { dir?: string }).dir } as SkillRecord);
        }
        continue;
      }
      // ⚠️无指纹的用户副本挡住 bundle 技能 —— 说出来,别静默。
      // 怎么会有这种副本:某个技能原本是**内置**、被播种进用户目录,后来它随能力搬进了 Forsion 插件
      // 捆绑包。播种早于指纹机制的老装机留下的那份没有指纹,于是既判不出「用户没改过」(不能降格),
      // 内置源也没了(seedSkillsInto 再也扫不到它,连 protectedStale 都报不出来)→ 用户永远用着
      // 陈年版本还不知道。分不清「老副本」与「用户自己写的同名技能」是设计使然(所以不自动删),
      // 但把话说出来的成本是零。
      if (isUserRoot && fromBundle.has(s.id) && !mirrors.has(s.id)) {
        console.warn(
          `[skills] ${userSkillsDir()}/${s.id.slice(LOCAL_SKILL_PREFIX.length)} 挡住了插件随包提供的同名技能。` +
            `没改过它就删掉该目录,以后随插件更新。`,
        );
      }
      if (isBundleRoot) fromBundle.add(s.id);
      byId.set(s.id, s);
    }
  }
  // 被宿主点名的拓展包的技能(12-18):最后合并,只收没人占的 id。上面任何一档根里有同 id 的(哪怕停用了、哪怕是分身滤掉的)
  // 都算已占 —— 永远是拓展让,不看谁先装;拓展之间按包目录名先到先得。不经 bundleSkillRoots:那条路会让包技能盖过内置,
  // 还会进 fromBundle 的镜像判定。没人点名时 addonSkillRoots() 恒空,这里什么都不做。
  const addonRoots = addonSkillRoots();
  if (addonRoots.length) {
    const taken = new Map<string, AddonSkillConflict>();
    rawScanned.forEach((list, i) => { for (const s of list) taken.set(s.id, { kind: 'skill', source: roots[i][1] }); });
    // 读失败 ≠ 名字空闲:普通根里同名的目录(SKILL.md 一时读不到也一样)照样算占着;根本身读不出、停用状态读不出 → 拿不准,一个都不上。
    let unsure = false;
    for (const [dir, src] of roots) {
      let names: string[];
      try {
        names = await fs.readdir(dir);
      } catch (e: any) {
        if (e?.code !== 'ENOENT') unsure = true;
        continue;
      }
      for (const n of names) if (!taken.has(`${LOCAL_SKILL_PREFIX}${n}`)) taken.set(`${LOCAL_SKILL_PREFIX}${n}`, { kind: 'skill', source: src });
    }
    const [knownUser, knownInherited] = await Promise.all([
      disabledSkillNamesKnown('user'),
      slug && SAFE_SLUG.test(slug) ? disabledSkillNamesKnown('inherited', slug) : Promise.resolve(new Set<string>()),
    ]);
    if (!knownUser || !knownInherited) unsure = true;
    for (const { root, pkg } of addonRoots) {
      const outcome: AddonSkillOutcome = { package: pkg.folder, installed: [], skipped: [] };
      addonSink?.push(outcome);
      const list = (await scanDir(root, 'bundle')).filter((s) => !standIn || skillStaysInRoot(s, root));
      for (const s of list) {
        const name = s.id.slice(LOCAL_SKILL_PREFIX.length);
        const held = unsure ? { kind: 'unknown' as const } : taken.get(s.id);
        if (held) { outcome.skipped.push({ id: s.id, conflictsWith: held }); continue; }
        taken.set(s.id, { kind: 'addon', package: pkg.folder });
        if (disabledUser.has(name) || disabledInherited.has(name)) { outcome.skipped.push({ id: s.id, conflictsWith: { kind: 'disabled' } }); continue; }
        outcome.installed.push(s.id);
        // addonScoped:跟着点名单走的技能 —— skillLoadout 不把它物化进账号云盘(撤掉点名就该什么都不剩)。拷一份再打标,别改 scanDir 的缓存。
        byId.set(s.id, { ...s, addonScoped: true } as SkillRecord);
      }
    }
  }
  return [...byId.values()];
}

/** 回报用:被点名的拓展包的技能各进没进清单。在 run 之外调用 → 只和内置、普通包、用户这三档比(Agent / 项目技能是按 run 的,
 *  run 里撞上的照样让,只是回报里看不到)。没人点名 → []。 */
export async function addonSkillOutcomes(): Promise<AddonSkillOutcome[]> {
  if (!addonSkillRoots().length) return [];
  const sink: AddonSkillOutcome[] = [];
  await listFilesystemSkills(sink);
  return sink;
}

/** Filesystem skills plus live plugin-owned sources; namespaces never override each other. */
export async function listLocalSkills(): Promise<SkillRecord[]> {
  const [local, external] = await Promise.all([listFilesystemSkills(), listPluginSkills(currentRunCwd())]);
  return [...local, ...external.filter(isPluginSkillActive)];
}

export async function getLocalSkill(id: string): Promise<SkillRecord | null> {
  if (!id.startsWith(LOCAL_SKILL_PREFIX)) return null;
  if (id.startsWith(PLUGIN_SKILL_PREFIX)) return getPluginSkill(id, currentRunCwd());
  if (SHARED_SKILL_ID_RE.test(id)) {
    const shared = (await listSharedAgentSkills(null)).find((s) => s.id === id);
    if (shared) return shared;
    const legacy = /^local:@coding\/(forsion-webapp|frontend-code-review|react-webapp-patterns|responsive-accessible-ui|web-debugging)$/.exec(id);
    if (!legacy) return null;
    const current = await getLocalSkill(LOCAL_SKILL_PREFIX + legacy[1]);
    return current?.is_builtin ? { ...current, id } : null;
  }
  const all = await listFilesystemSkills();
  return all.find((s) => s.id === id) || null;
}

/** 当前 run 适用的停用名单(listFilesystemSkills 过滤时读的同三份),拼成可比较的字符串。 */
async function disabledState(): Promise<string> {
  const slug = currentStandIn()?.bodySlug || currentDisplayAgentSlug();
  const sets = await Promise.all([
    disabledSkillNames('user'),
    ...(slug && SAFE_SLUG.test(slug) ? [disabledSkillNames('agent', slug), disabledSkillNames('inherited', slug)] : []),
  ]);
  return JSON.stringify(sets.map((names) => [...names].sort()));
}

/** 一次技能装载用的按 id 读取:文件系统技能的目录只在第一次用到时列举一次,各 id 从那份结果里取。
 *  插件技能和共享技能不在这份结果里,照 getLocalSkill 逐个读。
 *  停用名单仍每次取时读:和列举时不一样了就照 getLocalSkill 重新列举,刚停用的技能不会从旧结果里取出来。 */
export function createLoadoutSkillReader(): (id: string) => Promise<SkillRecord | null> {
  let listing: Promise<{ disabled: string; skills: SkillRecord[] }> | undefined;
  return async (id) => {
    if (!id.startsWith(LOCAL_SKILL_PREFIX) || id.startsWith(PLUGIN_SKILL_PREFIX) || SHARED_SKILL_ID_RE.test(id)) return getLocalSkill(id);
    listing ??= (async () => ({ disabled: await disabledState(), skills: await listFilesystemSkills() }))();
    const { disabled, skills } = await listing;
    if ((await disabledState()) !== disabled) return getLocalSkill(id);
    return skills.find((s) => s.id === id) || null;
  };
}

// ── 跨 Agent 共享技能(09-22):Agent 级技能在 SKILL.md 里写 `shared: true`,别的 agent 就能在目录里看到并 use_skill 借用。──
// id 形状 `local:@<owner>/<name>`:主人写在 id 里,取正文时不依赖当前 ALS 作用域,也不会和借用方自己的同名技能撞车。
export const SHARED_SKILL_ID_RE = /^local:@([a-z0-9][a-z0-9-]{0,63})\/([^/]+)$/;
export const sharedSkillId = (owner: string, name: string): string => `${LOCAL_SKILL_PREFIX}@${owner}/${name}`;

export type SharedSkill = SkillRecord & { ownerSlug: string; ownerName: string };

/** 其他 agent 开了共享的技能(excludeSlug = 借用方自己,不列自己的)。主人 = 名册里的 agent(系统 agent 如 Muse 不借出)。
 *  同 id 用户目录覆盖包内置(与 listLocalSkills 的 agent 级同规)。ponytail: 每次 run 扫 N 个 agent 的两个目录,scanDir 按 mtime 缓存,够快;agent 上百再考虑总缓存。 */
export async function listSharedAgentSkills(excludeSlug: string | null): Promise<SharedSkill[]> {
  const owners = (await listAgents()).filter((a) => a.slug !== excludeSlug && a.createdBy !== 'system' && SAFE_SLUG.test(a.slug));
  const out: SharedSkill[] = [];
  for (const owner of owners) {
    const byId = new Map<string, SkillRecord>();
    const disabled = await disabledSkillNames('agent', owner.slug);
    for (const dir of [builtinAgentSkillsDir(owner.slug), agentSkillsDir(owner.slug)]) {
      for (const s of await scanDir(dir, 'agent')) if ((s as { shared?: boolean }).shared && !disabled.has(s.id.slice(LOCAL_SKILL_PREFIX.length))) byId.set(s.id, s);
    }
    for (const s of byId.values()) out.push({ ...s, id: sharedSkillId(owner.slug, s.id.slice(LOCAL_SKILL_PREFIX.length)), ownerSlug: owner.slug, ownerName: owner.name });
  }
  return out;
}

/** 该 slug 是否为包内置技能(受保护:manage_skill 不得 create 覆盖 / update / delete)。 */
export async function isBuiltinSkillName(slug: string): Promise<boolean> {
  try {
    await fs.access(path.join(builtinSkillsDir(), slug, 'SKILL.md'));
    return true;
  } catch {
    return false;
  }
}
