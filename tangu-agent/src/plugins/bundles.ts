/**
 * Forsion 插件捆绑包(bundle):一个 Forsion 桌面插件目录(共享域 plugins/<id>/,以 manifest.json 为标志)
 * 可内嵌引擎侧内容,引擎**原地读取**,不做拷贝(避免双份漂移):
 *
 *   plugins/<id>/tangu-plugins/<pid>/tangu-plugin.json → 追加进插件搜索根(loader.resolvePluginsDirs ③)
 *   plugins/<id>/skills/<slug>/SKILL.md                → 追加进技能扫描根(localSkills,内置<bundle<用户)
 *   plugins/<id>/agents/<slug>/config.toml             → 人格**播种一次**进 agentsDir()(已存在永不覆盖:
 *                                                        agent 落地后是带 MEMORY/LOG 的活体,bundle 升级
 *                                                        不得清洗用户改动;卸载 bundle 也保留 agent)。
 *                                                        **例外 = agents/<slug>/skills/**(08-24):技能副本走
 *                                                        seedSkillsInto 指纹自愈——用户没改过的跟着 bundle 更新,
 *                                                        改过的(含无指纹老副本)保护并报告。否则 agent 技能的
 *                                                        SKILL.md 修订永远到不了已装机器(bluebird 案实翻过)。
 *
 * 识别全靠标志文件,manifest.json 无新增字段;单独安装的引擎插件/技能/agent 不受影响。
 * `TANGU_PLUGINS=off` / `TANGU_PLUGINS_DIR` 覆盖时整体停用(云 worker/docker 均设了后者,bundle 天然不进云端)。
 * 纯 standalone(共享域=home)下扫的就是 ~/.tangu/plugins,放个 bundle 进去同样奏效。
 *
 * 符号链接纪律:bundle 目录与其内容根(tangu-plugins/skills/agents)一律拒绝符号链接——desktop 侧的
 * Dirent 扫描本就不认它们,引擎若跟随会产生「桌面看不见、级联管不着」的隐身子插件(codex P2-1)。
 * (用户插件目录 ~/.tangu/plugins 里的符号链接是 --link 开发流,归 loader 管,不受此限。)
 */
import { engineRoot, isMultiAccount } from '../core/accountScope.js';
import { promises as fs } from 'node:fs';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { agentsDir, forsionSharedDir } from '../core/tanguHome.js';
import { supersededPlainInstalls } from '../contracts/pluginAliases.js';

const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** 播种归属标记:agentsDir()/<slug>/.bundle-origin = 播种它的 bundle 目录名。桌面 electron/amadeus/ipc.ts
 *  的 bundleAgentOwned 读同一个文件名,改一边必须改另一边。 */
export const BUNDLE_ORIGIN_FILE = '.bundle-origin';

/** 真目录(存在、是目录、且不是符号链接)。 */
function isRealDir(p: string, requireComplete = false): boolean {
  try {
    return lstatSync(p).isDirectory();
  } catch (e: any) {
    if (requireComplete && e?.code !== 'ENOENT') throw e;
    return false;
  }
}

/** 共享域 plugins/ 下的 bundle 目录(有 manifest.json 的真目录;符号链接不认)。搜索停用时返回 []。 */
/** 多账号模式的插件包目录(只读;createMultiAccountApp 装配时给,缺省读 TANGU_BUNDLE_DIRS)。不扫任何账号自己的 plugins/。 */
let multiAccountBundles: string[] | null = null;
export function setMultiAccountBundleDirs(dirs: string[] | null): void {
  if (dirs && dirs.some((d) => typeof d !== 'string' || !path.isAbsolute(d))) throw new Error('bundle dirs must be absolute package paths');
  multiAccountBundles = dirs ? [...new Set(dirs)] : null;
}

/** 真实路径;拿不到(不存在 / 读不了)就按字面。 */
function realOr(p: string): string {
  try { return realpathSync.native(p); } catch { return path.resolve(p); }
}
const overlaps = (a: string, b: string): boolean => {
  const r1 = path.relative(a, b);
  const r2 = path.relative(b, a);
  return r1 === '' || (!r1.startsWith('..') && !path.isAbsolute(r1)) || (!r2.startsWith('..') && !path.isAbsolute(r2));
};

/** 多账号模式:插件包目录(真实路径)与 `<engineRoot>/accounts` 互不包含。包目录是所有账号的只读根,
 *  和账号文件夹重叠就等于把别人的文件夹当成只读根放出去。 */
function bundleOverlapsAccounts(root: string): boolean {
  return overlaps(realOr(root), path.join(realOr(engineRoot()), 'accounts'));
}

/** createMultiAccountApp 装配时调:有包目录与账号文件夹重叠就抛。 */
export function assertBundleDirsOutsideAccounts(): void {
  const bad = bundleDirs({ keepOverlapping: true }).filter(bundleOverlapsAccounts);
  if (bad.length) throw new Error(`multi-account mode: plugin package folders must not overlap ${path.join(engineRoot(), 'accounts')}: ${bad.join(', ')}`);
}

/** 多账号模式播种时复制用的过滤:软链条目跳过,不解引用(复制出来的东西里不会有指向账号文件夹之外的链接)。 */
export async function skipLinks(src: string): Promise<boolean> {
  try { return !(await fs.lstat(src)).isSymbolicLink(); } catch { return false; }
}

/**
 * 插件拓展包(manifest 写了 `extends`,2026-12-05+,桌面插件二次拓展):引擎一律不装它的任何东西(引擎插件、技能、agent)。
 * 拓展第 1 期不带引擎那一半;桌面装载器和商店安装会拒收带了的包,但手放进插件目录的、以及别的途径落盘的照样会被扫到,
 * 所以引擎这边自己再跳一道。
 * 返回 true = 是拓展;false = 不是(清单不存在、或写坏了解析不了 —— 写坏的桌面列成 invalid,引擎照旧,不替桌面判清单好坏);
 * null = 不知道:清单在、却读不出来(权限、I/O 错)。读失败 ≠ 空,不知道的这次不装(12-05 评审)。
 */
export function isAddonPackage(dir: string): boolean | null {
  let raw: string;
  try {
    raw = readFileSync(path.join(dir, 'manifest.json'), 'utf8');
  } catch (e) {
    return (e as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? false : null;
  }
  try {
    const m = JSON.parse(raw) as { extends?: unknown } | null;
    return !!m && typeof m === 'object' && m.extends !== undefined && m.extends !== null;
  } catch {
    return false;
  }
}

const warnedAddon = new Set<string>();
function notAddon(dir: string): boolean {
  const addon = isAddonPackage(dir);
  if (addon === false) return true;
  if (!warnedAddon.has(dir)) {
    warnedAddon.add(dir);
    console.warn(addon
      ? `[tangu] bundle ${path.basename(dir)} is a plugin add-on (manifest "extends"); the engine does not load its contents`
      : `[tangu] bundle ${path.basename(dir)}: manifest.json exists but could not be read; skipping its contents this time`);
  }
  return false;
}

export function bundleDirs(opts?: { keepOverlapping?: boolean; requireComplete?: boolean }): string[] {
  if (process.env.TANGU_PLUGINS === 'off') return [];
  if (isMultiAccount()) {
    let roots: string[] = multiAccountBundles ?? [];
    if (!multiAccountBundles && process.env.TANGU_BUNDLE_DIRS !== undefined) {
      let parsed: unknown;
      try { parsed = JSON.parse(process.env.TANGU_BUNDLE_DIRS); } catch { throw new Error('TANGU_BUNDLE_DIRS must be a JSON array of absolute package paths'); }
      if (!Array.isArray(parsed) || parsed.some((root) => typeof root !== 'string' || !path.isAbsolute(root))) throw new Error('TANGU_BUNDLE_DIRS must be a JSON array of absolute package paths');
      roots = parsed as string[];
    }
    return [...new Set(roots)]
      .filter((root) => isRealDir(root) && existsSync(path.join(root, 'manifest.json')))
      .filter((root) => opts?.keepOverlapping || !bundleOverlapsAccounts(root)) // 运行期也不把重叠的当只读根
      .filter(notAddon)
      .sort();
  }
  if (process.env.TANGU_PLUGINS_DIR) return []; // 显式覆盖 = 只认那一个目录(云端/docker 形态)
  const hasManifest = (dir: string) => {
    if (!isRealDir(dir, opts?.requireComplete)) return false;
    const file = path.join(dir, 'manifest.json');
    if (!opts?.requireComplete) return existsSync(file);
    try { JSON.parse(readFileSync(file, 'utf8')); return true; }
    catch (e: any) {
      if (e?.code === 'ENOENT') return false;
      throw e;
    }
  };
  // Unit passes only active, validated package roots. An explicit empty list must
  // stay empty rather than discovering disabled installations in the shared directory.
  if (process.env.TANGU_BUNDLE_DIRS !== undefined) {
    let roots: unknown;
    try { roots = JSON.parse(process.env.TANGU_BUNDLE_DIRS); } catch {
      throw new Error('TANGU_BUNDLE_DIRS must be a JSON array of absolute package paths');
    }
    if (!Array.isArray(roots) || roots.some((root) => typeof root !== 'string' || !path.isAbsolute(root))) {
      throw new Error('TANGU_BUNDLE_DIRS must be a JSON array of absolute package paths');
    }
    return [...new Set(roots as string[])].filter(hasManifest).filter(notAddon).sort();
  }
  const root = path.join(forsionSharedDir(), 'plugins');
  let names: string[];
  try {
    names = readdirSync(root);
  } catch (e: any) {
    if (opts?.requireComplete && e?.code !== 'ENOENT') throw e;
    return []; // 目录不存在是常态(无桌面/未装任何 Forsion 插件)
  }
  const dirs: string[] = [];
  for (const name of names) {
    if (name.startsWith('.')) continue;
    const dir = path.join(root, name);
    if (hasManifest(dir)) dirs.push(dir);
  }
  // 同一个包既有普通目录、又有商店装的 market-<uuid>:只认商店那份(桌面装载器同一条规则,见 supersededPlainInstalls)。
  // 不剔的话两份内嵌的引擎插件同 id、按目录名排序先到先得 —— 普通目录排在前,跑的一直是旧的那份。
  const replaced = supersededPlainInstalls(dirs.map((dir) => ({ dir: path.basename(dir), manifestId: manifestIdOf(dir) })));
  for (const [plain, store] of replaced) {
    if (warnedSuperseded.has(`${plain}>${store}`)) continue; // 插件根 / 技能根 / agent 播种各扫一遍,同一对只说一次
    warnedSuperseded.add(`${plain}>${store}`);
    console.warn(`[tangu] bundle ${plain} 与商店安装的 ${store} 是同一个包,只装载商店那份`);
  }
  return dirs.filter((dir) => !replaced.has(path.basename(dir))).filter(notAddon).sort(); // 确定性顺序(与 loader 的排序纪律一致)
}

const warnedSuperseded = new Set<string>();

const SAFE_BUNDLE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MARKET_BUNDLE_DIR = /^market-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * 插件包在桌面上的生效插件 id(= 桌面 shared/products.ts effectivePluginId 同一条规则):商店安装按 `market-<uuid>` 目录名,
 * 其余按包 manifest id,manifest id 不合法再退回目录名。给引擎那半的 paths.bundleDataDir 用 —— 必须和桌面 ctx.storage
 * 的落点逐字一致,否则两半看到的是两个文件夹。算不出 → null。
 */
export function bundleEffectiveId(bundleDir: string): string | null {
  const dir = path.basename(bundleDir);
  if (MARKET_BUNDLE_DIR.test(dir)) return dir;
  const m = readManifestId(bundleDir);
  if (!m.ok) return null; // manifest 读不出来:不猜(猜成目录名会和界面那半认的 id 分家,两半写进两个文件夹)
  if (typeof m.id === 'string' && SAFE_BUNDLE_ID.test(m.id)) return m.id;
  return SAFE_BUNDLE_ID.test(dir) ? dir : null;
}

/** 同 manifestIdOf,但分得清「读不出来」和「读出来了、没有 id」。 */
function readManifestId(dir: string): { ok: true; id: unknown } | { ok: false } {
  try { return { ok: true, id: (JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { id?: unknown } | null)?.id }; } catch { return { ok: false }; }
}

function manifestIdOf(dir: string): unknown {
  try { return (JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { id?: unknown })?.id; } catch { return undefined; }
}

// ───────────── 插件拓展的引擎那一半(12-18):缺省不装,宿主点名才装 ─────────────
//
// 拓展包(manifest 写了 extends)里的 tangu-plugins/ 和 skills/ 引擎认得出来,但不装;宿主(桌面主窗口)发来
// 「这几个拓展在跑」的完整名单后才装,名单里没有了就卸。上面的 bundleDirs / bundleEnginePluginRoots /
// bundleSkillRoots / seedBundleAgents 一行不动 —— 拓展从这几条路照旧一样都进不来(agents/ 永远不从拓展包播种);
// 拓展走下面这几个单独的函数,名单空着时它们一律返回空,所以没人点名时和以前逐字相同。
// 名单只在内存里:引擎启动、重启后是空的,等宿主重新点名。只在桌面本机形态(扫共享域 plugins/)生效。

/** 点名不可用的形态:TANGU_PLUGINS=off、多账号、TANGU_PLUGINS_DIR(云端 / docker)、TANGU_BUNDLE_DIRS(Unit 自己定包名单,改了就重启引擎)。 */
export type AddonUnsupportedReason = 'plugins-off' | 'multi-account' | 'plugins-dir' | 'package-list';

export function addonNominationSupport(): { supported: true } | { supported: false; reason: AddonUnsupportedReason } {
  if (process.env.TANGU_PLUGINS === 'off') return { supported: false, reason: 'plugins-off' };
  if (isMultiAccount()) return { supported: false, reason: 'multi-account' };
  if (process.env.TANGU_PLUGINS_DIR) return { supported: false, reason: 'plugins-dir' };
  if (process.env.TANGU_BUNDLE_DIRS !== undefined) return { supported: false, reason: 'package-list' };
  return { supported: true };
}

/** 点名里这一项为什么没装。invalid-entry = 不是共享域 plugins/ 下的一个目录名(带路径分隔符、点开头、绝对路径等);
 *  not-found = 没有这个目录 / 没有 manifest.json;not-addon = 不是拓展包;unreadable = 清单在却读不出来;
 *  invalid-manifest = 是拓展包,但 apiVersion 不是 2 或 extends 写得不对(桌面门禁同口径);superseded = 同一个包另有商店装的那份。 */
export type AddonIgnoredReason = 'invalid-entry' | 'not-found' | 'not-addon' | 'unreadable' | 'invalid-manifest' | 'superseded';

/** 一个可装的拓展包。folder = 共享域 plugins/ 下的目录名(点名、排序、归属都按它);id = 生效插件 id(bundleEffectiveId);
 *  extends = 它叠在哪几个原插件上(manifest extends 里的 id)。 */
export interface AddonPackage { dir: string; folder: string; id: string | null; extends: string[] }

const ADDON_MAX_NOMINATED = 256;
const ADDON_API_VERSION = 2;
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** 点名单(目录名,去重、保持宿主给的顺序)。只在内存里。 */
let nominatedFolders: string[] = [];

/** manifest extends → 原插件 id(和桌面 sanitizeExtends 同口径:一个对象或至多两个对象的数组,id 合法、不重复、不是自己)。写得不对 → null。 */
function addonBasesOf(m: { id?: unknown; extends?: unknown }): string[] | null {
  const raw = m.extends;
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : null;
  if (!list || !list.length || list.length > 2) return null;
  const out: string[] = [];
  for (const o of list) {
    const id = o && typeof o === 'object' && !Array.isArray(o) && typeof (o as { id?: unknown }).id === 'string' ? (o as { id: string }).id.trim() : '';
    if (!PLUGIN_ID.test(id) || id === m.id || out.includes(id)) return null;
    out.push(id);
  }
  return out;
}

/** 共享域 plugins/ 此刻的目录名,外加「被商店那份顶掉的普通目录」(用到才算,算一次)。读不了目录 → null。 */
interface SharedScan { names: string[]; superseded(): Set<string> }
function scanSharedPlugins(): SharedScan | null {
  const root = path.join(forsionSharedDir(), 'plugins');
  let names: string[];
  try { names = readdirSync(root); } catch { return null; }
  let replaced: Set<string> | undefined;
  return {
    names,
    superseded: () => {
      if (!replaced) {
        const dirs = names.filter((n) => !n.startsWith('.')).map((n) => path.join(root, n)).filter((d) => isRealDir(d) && existsSync(path.join(d, 'manifest.json')));
        replaced = new Set(supersededPlainInstalls(dirs.map((d) => ({ dir: path.basename(d), manifestId: manifestIdOf(d) }))).keys());
      }
      return replaced;
    },
  };
}

/** 点名里的一项现在能不能装:每次读都重核(包可能被删、被换、清单变了)。`shared` = 共享域 plugins/ 此刻的样子。 */
function inspectAddonEntry(entry: string, shared: SharedScan): { ok: true; pkg: AddonPackage } | { ok: false; reason: AddonIgnoredReason } {
  if (!shared.names.includes(entry)) return { ok: false, reason: 'not-found' }; // 只认目录里逐字存在的名字(大小写不敏感的盘上也不认变体)
  const root = path.join(forsionSharedDir(), 'plugins');
  const dir = path.join(root, entry);
  if (!isRealDir(dir) || !existsSync(path.join(dir, 'manifest.json'))) return { ok: false, reason: 'not-found' };
  // manifest 只读一次:身份、是不是拓展、叠在谁上面都出自这一份(读两次可能混进替换前后两个包)。不跟软链。
  let raw: string;
  try {
    if (!lstatSync(path.join(dir, 'manifest.json')).isFile()) return { ok: false, reason: 'unreadable' };
    raw = readFileSync(path.join(dir, 'manifest.json'), 'utf8');
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  let m: { id?: unknown; apiVersion?: unknown; extends?: unknown } | null;
  try { m = JSON.parse(raw); } catch { return { ok: false, reason: 'invalid-manifest' }; }
  if (!m || typeof m !== 'object' || m.extends === undefined || m.extends === null) return { ok: false, reason: 'not-addon' };
  const bases = m.apiVersion === ADDON_API_VERSION ? addonBasesOf(m) : null;
  if (!bases) return { ok: false, reason: 'invalid-manifest' };
  // 同一个包既有普通目录、又有商店装的 market-<uuid>:只认商店那份(和 bundleDirs、桌面装载器同一条规则)
  if (shared.superseded().has(entry)) return { ok: false, reason: 'superseded' };
  // 生效 id 与 bundleEffectiveId 同口径,只是用上面这一份 manifest
  const id = MARKET_BUNDLE_DIR.test(entry) ? entry : typeof m.id === 'string' && SAFE_BUNDLE_ID.test(m.id) ? m.id : SAFE_BUNDLE_ID.test(entry) ? entry : null;
  return { ok: true, pkg: { dir, folder: entry, id, extends: bases } };
}

/** 点名里一项的写法对不对:共享域 plugins/ 下的一个目录名,不带路径。 */
const validAddonEntry = (x: unknown): x is string =>
  typeof x === 'string' && x.length > 0 && x.length <= 255 && !x.startsWith('.') && !/[/\\\0]/.test(x) && !path.isAbsolute(x);

/**
 * 宿主点名(整份替换):`folders` 是此刻在跑的拓展的完整名单(共享域 plugins/ 下的目录名)。不支持的形态什么都不记。
 * 写法不对的(带路径、点开头、不是字符串)当场丢掉并回报;写法对的都记下,每次读时重核能不能装(见 nominatedAddonPackages)。
 */
export function setNominatedAddons(folders: unknown): { ok: true; rejected: string[] } | { ok: false; reason: AddonUnsupportedReason | 'invalid-body' } {
  const support = addonNominationSupport();
  if (!support.supported) return { ok: false, reason: support.reason };
  if (!Array.isArray(folders) || folders.length > ADDON_MAX_NOMINATED) return { ok: false, reason: 'invalid-body' };
  const rejected: string[] = [];
  const next: string[] = [];
  for (const x of folders) {
    if (!validAddonEntry(x)) { rejected.push(typeof x === 'string' ? x.slice(0, 255) : String(x).slice(0, 64)); continue; }
    if (!next.includes(x)) next.push(x);
  }
  nominatedFolders = next;
  return { ok: true, rejected };
}

/** 此刻的点名单(原样,含现在装不了的)。 */
export function nominatedAddonFolders(): string[] {
  return addonNominationSupport().supported ? [...nominatedFolders] : [];
}

/**
 * 点名单里每一项此刻的状况:能装的给包信息,装不了的给原因。按目录名排序 —— 两个拓展撞名时排前的那个留下,
 * 只看目录名、不看点名先后,引擎重启后重新点名结果一样。不支持的形态 / 没人点名 → []。
 */
export function inspectNominatedAddons(): Array<{ entry: string } & ({ ok: true; pkg: AddonPackage } | { ok: false; reason: AddonIgnoredReason })> {
  if (!nominatedFolders.length || !addonNominationSupport().supported) return [];
  const shared = scanSharedPlugins();
  return [...nominatedFolders].sort().map((entry) => ({ entry, ...(shared ? inspectAddonEntry(entry, shared) : { ok: false as const, reason: 'not-found' as const }) }));
}

/** 被点名、此刻能装的拓展包(按目录名排序)。没人点名 / 不支持的形态 → []。 */
export function nominatedAddonPackages(): AddonPackage[] {
  return inspectNominatedAddons().flatMap((x) => (x.ok ? [x.pkg] : []));
}

/** 被点名的拓展包里的引擎插件根(<addon>/tangu-plugins),排在所有普通插件根之后(同 id 永远是拓展让)。 */
export function addonEnginePluginRoots(requireComplete = false): Array<{ root: string; pkg: AddonPackage }> {
  return nominatedAddonPackages().map((pkg) => ({ root: path.join(pkg.dir, 'tangu-plugins'), pkg })).filter((x) => isRealDir(x.root, requireComplete));
}

/** 被点名的拓展包里的技能根(<addon>/skills)。技能清单最后才合并它们,同 id 只在没人占的时候才进(见 localSkills)。 */
export function addonSkillRoots(): Array<{ root: string; pkg: AddonPackage }> {
  return nominatedAddonPackages().map((pkg) => ({ root: path.join(pkg.dir, 'skills'), pkg })).filter((x) => isRealDir(x.root));
}

/**
 * 共享域里所有带引擎那一半(tangu-plugins/ 或 skills/)的拓展包,点没点名都列(回报用:「认出来了、没装」)。
 * agents = 包里有 agents/(拓展包的 agents/ 永远不播种,回报里如实说)。不支持的形态 → []。
 */
export function addonPackagesWithEngineHalf(): Array<AddonPackage & { tanguPlugins: boolean; skills: boolean; agents: boolean }> {
  if (!addonNominationSupport().supported) return [];
  const shared = scanSharedPlugins();
  if (!shared) return [];
  const out: Array<AddonPackage & { tanguPlugins: boolean; skills: boolean; agents: boolean }> = [];
  for (const name of [...shared.names].sort()) {
    if (name.startsWith('.')) continue;
    const dir = path.join(forsionSharedDir(), 'plugins', name);
    const has = { tanguPlugins: isRealDir(path.join(dir, 'tangu-plugins')), skills: isRealDir(path.join(dir, 'skills')), agents: isRealDir(path.join(dir, 'agents')) };
    if (!has.tanguPlugins && !has.skills) continue;
    const r = inspectAddonEntry(name, shared);
    if (r.ok) out.push({ ...r.pkg, ...has });
  }
  return out;
}

/** 测试用:清空点名单(模拟引擎重启)。 */
export function resetAddonNominationForTests(): void {
  nominatedFolders = [];
}

/** 各 bundle 的内嵌引擎插件根(<bundle>/tangu-plugins),供 resolvePluginsDirs 追加。 */
export function bundleEnginePluginRoots(requireComplete = false): string[] {
  if (isMultiAccount()) return []; // 多账号模式不加载插件包里的引擎代码,只要它带的人设和技能
  return bundleDirs({ requireComplete })
    .map((d) => path.join(d, 'tangu-plugins'))
    .filter(d => isRealDir(d, requireComplete));
}

/** 各 bundle 的内嵌技能根(<bundle>/skills),供 listLocalSkills 追加。 */
export function bundleSkillRoots(): string[] {
  return bundleDirs()
    .map((d) => path.join(d, 'skills'))
    .filter(d => isRealDir(d));
}

/**
 * 把各 bundle 内嵌的 agent(<bundle>/agents/<slug>/,以 config.toml 为标志)播种进 agentsDir()。
 * 人格面(config/SOUL/Library/MEMORY)仅目标 slug 尚不存在时复制;幂等、永不覆盖。
 * 原子纪律(codex P1-2/P1-3):先整目录拷到同盘 staging(符号链接一律解引用,播种结果自包含——
 * 否则卸载 bundle 后链接断裂,「保留的 agent」名存实亡),校验后 rename 落位;任何失败清理 staging,
 * 绝不把半成品留在 agentsDir(半成品会被「已存在→跳过」永久卡死,agent 无法自愈)。
 *
 * **技能面例外(08-24)**:agents/<slug>/skills/ 每次都过 seedSkillsInto 指纹自愈(与内置技能同一套
 * 判据:没改过的副本跟 bundle 更新,改过的/无指纹的保护并报告)——新播种的副本也立刻补指纹,
 * 否则它下一次更新就会被当成「无指纹老副本」永久停更。技能路径复用 seedSkillsInto 原样
 * (含其 cp 不解引用的既有语义;技能目录里放符号链接本就不受支持)。
 * 新播种的 agent 带 BUNDLE_ORIGIN_FILE(= bundle 目录名);已存在而跳过的 slug 永远不写 —— 那是桌面判
 * 「这个 Agent 是不是本插件播种的」的唯一依据(bundle 里有同名目录 ≠ 播种的是它)。
 * 返回本次新播种的 slug 列表(供日志/调用方感知)。
 */
export async function seedBundleAgents(): Promise<string[]> {
  const seeded: string[] = [];
  const bundles = bundleDirs();
  if (!bundles.length) return seeded; // 云 worker/无桌面:不触 localSkills(该模块此前也从不进 worker 装配)
  // 动态 import 破模块环:localSkills →(静态)bundles 已有一条边,反向只能运行时取
  // (同 channels/forward.ts 的模块环纪律)。import 失败退化为仅人格播种——技能自愈绝不把播种整体带崩,
  // 「静默停摆」正是这套机制要治的病,不能自己引入一个。
  let seedSkillsInto:
    | ((src: string, dest: string) => Promise<{ installed: string[]; updated: string[]; protectedStale: string[] }>)
    | null = null;
  try {
    ({ seedSkillsInto } = await import('../skills/localSkills.js'));
  } catch (e: any) {
    console.warn(`[tangu] 技能自愈模块加载失败(退化为仅人格播种):${e?.message || e}`);
  }
  const healSkills = async (bundle: string, slug: string, srcSkills: string): Promise<void> => {
    if (!seedSkillsInto || !isRealDir(srcSkills)) return;
    const destSkills = path.join(agentsDir(), slug, 'skills');
    try {
      const r = await seedSkillsInto(srcSkills, destSkills);
      const moved = [...r.installed, ...r.updated];
      if (moved.length) console.log(`[tangu] bundle ${path.basename(bundle)} agent "${slug}" 技能已随包更新: ${moved.join(', ')}`);
      // 保护住的说出来——静默停更正是这套机制要治的病(与 seedBuiltinSkills 同口径)。
      if (r.protectedStale.length) {
        console.warn(
          `[tangu] agent "${slug}" 技能有新版但你的副本不同,已保护未覆盖: ${r.protectedStale.join(', ')}。` +
            `想用新版就删掉 ${destSkills}/<名字>`,
        );
      }
    } catch (e: any) {
      console.warn(`[tangu] agent "${slug}" 技能自愈失败(忽略):${e?.message || e}`);
    }
  };
  for (const bundle of bundles) {
    const agentsRoot = path.join(bundle, 'agents');
    if (!isRealDir(agentsRoot)) continue;
    let names: string[];
    try {
      names = (await fs.readdir(agentsRoot, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      continue;
    }
    for (const slug of names) {
      if (!SAFE_SLUG.test(slug)) {
        console.warn(`[tangu] bundle ${path.basename(bundle)} 内嵌 agent "${slug}" slug 非法(须 kebab-case),跳过`);
        continue;
      }
      const src = path.join(agentsRoot, slug);
      if (!existsSync(path.join(src, 'config.toml'))) continue; // 非 agent 目录
      const dest = path.join(agentsDir(), slug);
      if (existsSync(dest)) {
        await healSkills(bundle, slug, path.join(src, 'skills')); // 人格不动,技能指纹自愈
        continue;
      }
      const staging = path.join(agentsDir(), `.seed-${slug}-${process.pid}-${seeded.length}`);
      try {
        await fs.mkdir(agentsDir(), { recursive: true });
        // 多账号模式:不跟软链(跳过软链条目、不解引用),别把包外的东西复制进账号文件夹
        await fs.cp(src, staging, isMultiAccount() ? { recursive: true, dereference: false, filter: skipLinks } : { recursive: true, dereference: true });
        // 归属标记:只在**新播种**时写(在 cp 之后 → 插件自带的同名文件被真值盖掉;在 rename 之前 → 与人格一起原子落位)。
        // 桌面 ctx.tangu.startChat 的 send:true 只认它 —— 同 slug 已存在(用户自建 / 默认 agent / 别家插件先播)时
        // 上面的已存在分支永不写,那个插件就拿不到直发权。点开头的文件不进同步(validSyncPath)/名册/技能指纹。
        await fs.writeFile(path.join(staging, BUNDLE_ORIGIN_FILE), path.basename(bundle), 'utf8');
        await fs.rename(staging, dest); // 目标同时被别的进程占下 → rename 抛错走 catch,保持不覆盖语义
        seeded.push(slug);
        console.log(`[tangu] 已从 bundle ${path.basename(bundle)} 播种 agent "${slug}"`);
        await healSkills(bundle, slug, path.join(src, 'skills')); // 刚复制的技能立刻补指纹(内容同版→只写 stamp)
      } catch (e: any) {
        await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
        console.warn(`[tangu] bundle agent "${slug}" 播种失败(已清理,忽略):${e?.message || e}`);
      }
    }
  }
  return seeded;
}
