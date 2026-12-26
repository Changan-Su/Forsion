import { isMultiAccount } from '../core/accountScope.js';
import { pluginDependencyIndex } from '../shared/pluginAliases.js';
import { cmpVersion } from '../contracts/lenientVersion.js';
import { isHostSandboxRestricted } from '../sandbox/hostSandboxPolicy.js';
/**
 * 插件发现 + 加载。仅扫描仓库内 `./plugins/`（相对**安装根**解析:`dist/plugins/loader.js`
 * → `<pkg>/plugins`）。纪律对齐 MCP loader（src/mcp/manager.ts）:启动期发现、按 id **确定性排序**、
 * 单插件失败仅告警跳过、不阻断其余。
 *
 * 两段式:**discover**（廉价:扫目录读 manifest）与 **activate**（昂贵:动态 import + `activate()`）分离,
 * 使 `tangu <plugin-cmd>` 只动态 import 命中的那一个插件，`tangu`/`tangu login` 零额外开销。
 * 启停 / 依赖 / 热升级的生命周期编排在 ./bootstrap.ts;这里只出纯函数(消毒、拓扑序、指纹、版本比较、import)。
 *
 * 目录不存在（`ENOENT`）→ 干净 **no-op**:保证无插件时（OSS 核心、Desktop 打包）行为与今日逐字节一致,
 * tool-def 快照也因此不变。
 */
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pluginsDir } from '../core/tanguHome.js';
import { addonEnginePluginRoots, bundleEnginePluginRoots } from './bundles.js';
import {
  TANGU_PLUGIN_API,
  type TanguPlugin,
  type TanguPluginContext,
  type TanguPluginManifest,
} from './types.js';
import { pluginIconDataUrl } from './icon.js';

const MANIFEST = 'tangu-plugin.json';

/**
 * 插件搜索目录(按优先级,先扫的同 id 胜):
 *   ① <pkg>/plugins —— 随包发布的首方插件(如 forsion-worker;会进 worker 镜像)。受保护,不被用户插件顶掉。
 *   ② ~/.tangu/plugins —— 用户安装的全局插件(可写、跨升级保留)。
 *   ③ 共享域 plugins/<bundle>/tangu-plugins —— Forsion 插件捆绑包内嵌的引擎插件(原地读取,见 bundles.ts)。
 * `TANGU_PLUGINS=off` 全关;`TANGU_PLUGINS_DIR=<path>` 只扫该目录(覆盖以上全部,含 bundle)。
 */
export function resolvePluginsDirs(bundleRoots = bundleEnginePluginRoots()): string[] {
  if (process.env.TANGU_PLUGINS === 'off') return [];
  // 多账号模式不加载任何插件引擎代码(首方 / 用户装的 / 包内嵌的都不):插件只带人设和技能进来(plugins/bundles.ts)。
  if (isMultiAccount()) return [];
  const override = process.env.TANGU_PLUGINS_DIR;
  if (override) return [path.resolve(override)];
  const here = path.dirname(fileURLToPath(import.meta.url)); // <pkg>/dist/plugins
  return [
    path.resolve(here, '../../plugins'), // ① <pkg>/plugins(首方,随包/进 worker 镜像)
    pluginsDir(), // ② ~/.tangu/plugins(用户安装的全局插件)
    ...bundleRoots, // ③ Forsion bundle 内嵌(优先级最低:顶不掉首方/用户装的同 id)
  ];
}

/** 插件 id 字符集(kebab)。settings 存储(sanitizeId)与桌面卸载(isSafeSlug)都只认它;requiresPlugins 同口径。 */
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** minVersion 的写法(与桌面 sanitizeRequiresPlugins 同口径):点分数字,可带预发布号与 +build.N(2.13.8-beta.3、2.13.8+build.1)。 */
const MIN_VERSION_RE = /^v?\d+(\.\d+){0,3}(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
/** 单个插件最多声明的前置插件数(与桌面 UI 插件同上限)。 */
const MAX_REQUIRES = 8;

/** 消毒后的前置声明(manifest `requiresPlugins` 的一项)。 */
export interface PluginRequirement {
  id: string;
  minVersion?: string;
}

export interface DiscoveredPlugin {
  manifest: TanguPluginManifest;
  /** Original package identity for UUID-scoped marketplace registrations. */
  packageId?: string;
  dir: string;
  /** 包根 icon.png，经宿主校验后的 data URL；设置页身份图标用。 */
  iconUrl?: string;
  /** 已构建入口的 file:// URL（动态 import 用）。 */
  entryUrl: string;
  /** 来自 Forsion 捆绑包内嵌根(③)。启停归捆绑包管,见 bootstrap 的 defaultEnabled。拓展包里的也算(拓展本身是个插件包)。 */
  bundled: boolean;
  /** 来自被宿主点名的拓展包(bundles.ts addonEnginePluginRoots):哪个拓展包(目录名 / 生效 id)、叠在哪几个原插件上。
   *  没有这个键 = 普通插件。拓展的东西和别人撞名时永远是拓展让(见 bootstrap / toolRegistry / localSkills)。 */
  addon?: AddonOrigin;
  /** 消毒后的前置插件(kebab id、去重、≤8;字符串与对象两种写法归一,其余键忽略)。 */
  requiresPlugins: PluginRequirement[];
  /** Keep resolution separate: Node caches package scopes even across generation URLs. */
  resolutionDigest?: string;
  codeDigest?: string;
  fingerprint: string;
}

/** 拓展包归属(工具、回报都带它)。folder = 共享域 plugins/ 下的目录名;id = 拓展包的生效插件 id;extends = 原插件 id。 */
export interface AddonOrigin { folder: string; id: string | null; extends: string[] }

/** 拓展包里的引擎插件因为插件 id 已被别人占了而没装(discoverPlugins 的 sink 收集,回报用)。 */
export interface AddonPluginSkip { folder: string; pluginId: string }

/**
 * manifest `requiresPlugins` 消毒(与桌面 sanitizeRequiresPlugins 同口径):`"id"` 或 `{ id, minVersion? }`
 * (market / name 等桌面用的键引擎忽略)。非 kebab id、依赖自己的丢弃,同 id 留第一条,最多看前 32 项、留 8 条;
 * minVersion 须是点分数字(可带前导 v),否则只丢 minVersion、依赖照留。
 */
function sanitizeRequires(raw: unknown, selfId: string): PluginRequirement[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginRequirement[] = [];
  for (const r of raw.slice(0, 32)) {
    if (out.length >= MAX_REQUIRES) break;
    const o = typeof r === 'string' ? { id: r } : r && typeof r === 'object' ? (r as Record<string, unknown>) : null;
    const id = typeof o?.id === 'string' ? o.id.trim() : '';
    if (!PLUGIN_ID_RE.test(id) || id === selfId || out.some((x) => x.id === id)) continue;
    const mv = typeof o?.minVersion === 'string' ? o.minVersion.trim().slice(0, 32) : '';
    out.push(MIN_VERSION_RE.test(mv) ? { id, minVersion: mv } : { id });
  }
  return out;
}

/** 版本比较(与桌面同一份,contracts/lenientVersion.ts):前导 v 忽略、缺的段按 0、预发布排在正式版之前、+build.N 有序。
 *  以前只比数字段:装着 2.13.8-beta.3 的依赖被当成满足 minVersion 2.13.8。返回 -1 / 0 / 1。 */
export function compareVersions(a: string, b: string): number {
  return cmpVersion(String(a ?? ''), String(b ?? ''));
}

const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.node', '.wasm', '.json']);
// ponytail: 最多看这么多个代码文件;更大的包只按前这些算指纹,热升级判定直接按「需重启」处理。
const MAX_FINGERPRINT_FILES = 2000;

interface PackageScan {
  /** 包内代码文件(绝对路径,按路径排序;点目录也看,只跳过 .git 与 node_modules)。指纹与热升级判定同一口径。 */
  files: string[];
  manifests: string[];
  /** 任一层有 node_modules 目录。 */
  nodeModules: boolean;
  /** 有软链或文件数到顶:模块图看不全。 */
  opaque: boolean;
}

function scanPackage(dir: string): PackageScan {
  const scan: PackageScan = { files: [], manifests: [], nodeModules: false, opaque: false };
  const walk = (d: string): void => {
    let ents;
    try { ents = readdirSync(d, { withFileTypes: true }); } catch { scan.opaque = true; return; }
    for (const ent of ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (scan.files.length + scan.manifests.length >= MAX_FINGERPRINT_FILES) { scan.opaque = true; return; }
      if (ent.name === '.git') continue;
      if (ent.name === 'node_modules') { scan.nodeModules = true; continue; }
      if (ent.isSymbolicLink()) { scan.opaque = true; continue; }
      const abs = path.join(d, ent.name);
      if (ent.isDirectory()) walk(abs);
      else if (ent.isFile() && ent.name === 'package.json') scan.manifests.push(abs);
      // Imported JSON belongs to the module graph, including imports from helpers.
      // Keep plugin metadata and Node package resolution on their separate paths.
      else if (ent.isFile() && !(d === dir && ent.name === MANIFEST) && CODE_EXT.has(path.extname(ent.name))) scan.files.push(abs);
    }
  };
  walk(dir);
  return scan;
}

/** Hash only Node resolution fields. Conditional exports/imports retain their key order. */
function packageResolution(dir: string, scan: PackageScan): string | undefined {
  const hash = createHash('sha256');
  const add = (file: string) => {
    if (statSync(file).size > 1024 * 1024) throw new Error('Large package manifest');
    const { name, type, main, exports, imports } = JSON.parse(readFileSync(file, 'utf8'));
    hash.update(JSON.stringify([path.relative(dir, file), name, type, main, exports, imports]));
  };
  try {
    for (const file of scan.manifests) add(file);
    // A bundle can supply the nearest package scope for its embedded engine.
    if (!scan.manifests.includes(path.join(dir, 'package.json'))) {
      for (let d = path.dirname(dir); path.basename(d) !== 'node_modules'; d = path.dirname(d)) {
        try { add(path.join(d, 'package.json')); break; }
        catch (err: any) { if (err?.code !== 'ENOENT') throw err; }
        if (path.dirname(d) === d) break;
      }
    }
    return hash.digest('hex');
  } catch { return undefined; }
}

function fingerprintOf(version: string, entryPath: string, dir: string) {
  const scan = scanPackage(dir);
  const resolutionDigest = packageResolution(dir, scan);
  const hash = createHash('sha256').update(entryPath);
  // Bound synchronous discovery. Keep the stat fallback for large packages, but
  // never present partial evidence as a successful code comparison.
  let budget = 32 * 1024 * 1024;
  let complete = !scan.opaque && scan.files.includes(entryPath);
  for (const file of scan.files) {
    hash.update(JSON.stringify(path.relative(dir, file)));
    try {
      const st = statSync(file);
      // Preserve timestamp detection for opaque installs (e.g. updated dependencies).
      if (scan.opaque || scan.nodeModules) hash.update(String(st.mtimeMs));
      budget -= st.size;
      if (budget >= 0) hash.update(createHash('sha256').update(readFileSync(file)).digest());
      else { complete = false; hash.update(`${st.mtimeMs}:${st.size}`); }
    } catch { complete = false; hash.update('missing'); }
  }
  const digest = hash.digest('hex');
  return { fingerprint: JSON.stringify([version, digest, resolutionDigest]), resolutionDigest,
    codeDigest: complete && !scan.nodeModules ? digest : undefined };
}

/** Read only the host-discovered directory. No import, rescan, or plugin callbacks. */
export function inspectPluginDisk(d: DiscoveredPlugin) {
  try {
    const m = JSON.parse(readFileSync(path.join(d.dir, MANIFEST), 'utf8'));
    if (m.id !== (d.packageId ?? d.manifest.id) || m.apiVersion !== TANGU_PLUGIN_API || !m.entry) return;
    const version = String(m.version ?? '');
    return { version, ...fingerprintOf(version, path.resolve(d.dir, m.entry), d.dir) };
  } catch { return undefined; }
}

/**
 * 激活顺序:按 requiresPlugins 拓扑排序,同层按 id(每步取「已就绪」里 id 最小者)——无依赖时**逐字等于**
 * 今日的 id 字母序,工具/路由注册顺序因此不变。成环的(及其下游)排不出拓扑序,按 id 接在末尾(它们都会休眠)。
 * 指向未发现插件的边不参与排序(该插件以 'missing' 休眠)。
 */
export function orderByRequires(list: DiscoveredPlugin[]): DiscoveredPlugin[] {
  const byId = new Map(list.map((d) => [d.manifest.id, d]));
  const pending = new Map(list.map((d) => [d.manifest.id, new Set(d.requiresPlugins.map((r) => r.id).filter((id) => byId.has(id)))]));
  const out: DiscoveredPlugin[] = [];
  while (pending.size) {
    const ready = [...pending.keys()].filter((id) => pending.get(id)!.size === 0).sort();
    if (!ready.length) {
      for (const id of [...pending.keys()].sort()) out.push(byId.get(id)!);
      break;
    }
    const id = ready[0];
    out.push(byId.get(id)!);
    pending.delete(id);
    for (const deps of pending.values()) deps.delete(id);
  }
  return out;
}

/** 入口文件按真实路径落在插件目录之内(拓展用:不跟着软链或 ../ 走出自己的包)。读不到也算不在。 */
function insideRealDir(dir: string, file: string): boolean {
  try {
    const root = realpathSync(dir);
    const real = realpathSync(file);
    return real.startsWith(root + path.sep) && lstatSync(real).isFile();
  } catch {
    return false;
  }
}

/** 廉价:扫各目录、读 manifest、校验 apiVersion，按 id 去重(先扫目录胜)后排序(依赖拓扑,同层 id 序)。目录全缺失/为空 → `[]`。
 *  被点名的拓展包的引擎插件根排在**所有**普通根之后(按拓展包目录名):同 id 永远是拓展让;没让上的记进 `sink.addonSkipped`。 */
export function discoverPlugins(sink?: { addonSkipped?: AddonPluginSkip[]; requireComplete?: boolean }): DiscoveredPlugin[] {
  const found: DiscoveredPlugin[] = [];
  const seen = new Set<string>(); // 同 id 只取第一个(高优先级目录),防用户插件顶掉首方(forsion-worker)
  const bundleRoots = bundleEnginePluginRoots(sink?.requireComplete); // 只扫一次:搜索根与 bundled 标记必须出自同一份结果
  // 点名的拓展(没人点名 / 不支持的形态恒空 → 下面的循环和以前逐字相同)
  const addonRoots = new Map(addonEnginePluginRoots(sink?.requireComplete).map(({ root, pkg }) => [root, { folder: pkg.folder, id: pkg.id, extends: pkg.extends } as AddonOrigin]));
  const plainAliases = new Set<string>(); // 普通插件的旧包 id(商店装的以 market-… 运行,依赖方还能用旧 id 找到它):拓展也不许占
  for (const root of [...resolvePluginsDirs(bundleRoots), ...addonRoots.keys()]) {
    const addon = addonRoots.get(root);
    let names: string[];
    try {
      names = readdirSync(root);
    } catch (e: any) {
      if (sink?.requireComplete && e?.code !== 'ENOENT') throw e;
      if (e?.code !== 'ENOENT') console.warn(`[tangu] 插件目录读取失败（忽略）:${root}:${e?.message || e}`);
      continue; // 目录不存在 → 跳过（OSS/Desktop/无用户插件 常态)
    }
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const dir = path.join(root, name);
      try {
        if (!(addon ? lstatSync(dir) : statSync(dir)).isDirectory()) continue; // 拓展包里的子插件目录不跟软链(拿不准就不装)
        if (addon && !lstatSync(path.join(dir, MANIFEST)).isFile()) continue;
      } catch (e: any) {
        if (sink?.requireComplete && e?.code !== 'ENOENT') throw e;
        continue;
      }
      let manifest: TanguPluginManifest;
      try {
        manifest = JSON.parse(readFileSync(path.join(dir, MANIFEST), 'utf8'));
      } catch (e: any) {
        if (sink?.requireComplete && e?.code !== 'ENOENT') throw e;
        if (e?.code !== 'ENOENT') console.warn(`[tangu] 插件 ${name} manifest 解析失败，跳过:${e?.message || e}`);
        continue; // 无 manifest 的子目录直接忽略
      }
      if (!manifest?.id || !manifest?.entry) {
        console.warn(`[tangu] 插件 ${name} manifest 缺 id/entry，跳过`);
        continue;
      }
      // id 必须 kebab:settings 存储(sanitizeId)与桌面卸载(isSafeSlug)都只认这个字符集,
      // 放进来就是「能装不能卸、设置永远清不掉」的孤儿,入口处直接挡。
      if (!PLUGIN_ID_RE.test(manifest.id)) {
        console.warn(`[tangu] 插件 ${name} id "${manifest.id}" 非法(须 kebab-case),跳过`);
        continue;
      }
      if (manifest.apiVersion !== TANGU_PLUGIN_API) {
        console.warn(`[tangu] 插件 ${manifest.id} apiVersion=${manifest.apiVersion} 与宿主 ${TANGU_PLUGIN_API} 不兼容，跳过`);
        continue;
      }
      const packageId = manifest.id;
      if (/^market-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(name) && !bundleRoots.includes(root) && !addon) manifest.id = name;
      if (seen.has(manifest.id) || (addon && plainAliases.has(manifest.id))) {
        console.warn(`[tangu] 插件 ${manifest.id} 重复(${dir})，已被更高优先级目录加载，跳过`);
        if (addon) sink?.addonSkipped?.push({ folder: addon.folder, pluginId: manifest.id });
        continue;
      }
      const entryPath = path.resolve(dir, manifest.entry);
      if (addon && !insideRealDir(dir, entryPath)) {
        console.warn(`[tangu] 拓展 ${addon.folder} 的引擎插件 ${manifest.id} 入口不在自己目录里(或读不到),跳过`);
        continue;
      }
      seen.add(manifest.id);
      if (!addon && manifest.id !== packageId) plainAliases.add(packageId);
      found.push({
        manifest, dir, ...(manifest.id !== packageId ? { packageId } : {}), iconUrl: pluginIconDataUrl(dir), entryUrl: pathToFileURL(entryPath).href, bundled: bundleRoots.includes(root) || !!addon,
        ...(addon ? { addon } : {}),
        requiresPlugins: sanitizeRequires(manifest.requiresPlugins, manifest.id),
        ...fingerprintOf(String(manifest.version ?? ''), entryPath, dir),
      });
    }
  }
  const dependencies = pluginDependencyIndex(found.map(d => ({ id: d.manifest.id, packageId: d.packageId, value: d })));
  for (const d of found) d.requiresPlugins = d.requiresPlugins.filter(r => r.id !== d.packageId).map(r => ({ ...r, id: dependencies.get(r.id)?.id || r.id }));
  // 确定性:按 id 排序（与 MCP 的字母序纪律一致，保证工具/路由注册顺序稳定）,再按 requiresPlugins 拓扑(无依赖时不变)。
  found.sort((a, b) => (a.manifest.id < b.manifest.id ? -1 : a.manifest.id > b.manifest.id ? 1 : 0));
  return orderByRequires(found);
}

// 空白与注释(`from /* x */ './a'`、`import(/* x */ './a')` 都得认出来)
const GAP = String.raw`(?:\s|/\*[\s\S]*?\*/|//[^\n]*\n)*`;
const PATH_SPEC = String.raw`['"]((?:\.{1,2}/|/|file:)[^'"\n]*)['"]`;
/** 字面路径引入:import x from './x' / export * from '../x' / import './x' / import('./x'),也认绝对路径与 file: URL。
 *  只经 matchAll 用(全局正则别拿去 .test,lastIndex 有状态)。 */
const ESM_PATH = new RegExp(String.raw`\b(?:from|import)${GAP}${PATH_SPEC}|\bimport${GAP}\(${GAP}${PATH_SPEC}`, 'g');
/** import(变量 / 模板串):目标证明不了。`x.import(…)` 是方法调用,不算。 */
const ESM_DYNAMIC = new RegExp(String.raw`(?<![\w$.])import${GAP}\(${GAP}[^'"\s)]`);
/** 单行字符串与注释:判动态 import 前抹掉,工具描述里写的「…to import (relative…)」是文案,不是代码。 */
const STRINGS_AND_COMMENTS = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const dynamicImport = (src: string): boolean => ESM_DYNAMIC.test(src.replace(STRINGS_AND_COMMENTS, (m) => (m[0] === '/' ? ' ' : '""')));
const esc = (id: string): string => id.replace(/\$/g, '\\$');
/** 以相对路径或变量为参数的调用:`name('./x')` / `name(变量)`;只拿内置模块的(`require('node:fs')`)不算。 */
const LOAD_ARG = String.raw`${GAP}\(${GAP}(?:['"](?:\.{1,2}/|/|file:)|[^'"\s)])`;
const loadCall = (name: string): RegExp => new RegExp(String.raw`(?<![\w$.])${esc(name)}${LOAD_ARG}`);

/** 会不会经 CommonJS 载入文件(CommonJS 按文件名缓存,查询串破不了)。认 require / esbuild 的 __require,
 *  以及 createRequire 造出来、改了名的函数(`const req = createRequire(…)`,含 `createRequire as X` 改名导入)
 *  和当场调用(`createRequire(…)('./x')`)。 */
function loadsViaRequire(src: string): boolean {
  if (!/require/i.test(src)) return false;
  const makers = ['createRequire', ...Array.from(src.matchAll(/\bcreateRequire\s+as\s+([A-Za-z_$][\w$]*)/g), (m) => m[1])];
  const names = new Set(['require', '__require']);
  for (const maker of makers) {
    if (new RegExp(String.raw`(?<![\w$])${esc(maker)}${GAP}\([^()]*(?:\([^()]*\)[^()]*)*\)${LOAD_ARG}`).test(src)) return true;
    for (const m of src.matchAll(new RegExp(String.raw`\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:[\w$]+\.)?${esc(maker)}\b`, 'g'))) names.add(m[1]);
  }
  for (const n of names) if (loadCall(n).test(src)) return true;
  return false;
}

/** 这段源码会不会载入别的文件(相对 / 绝对路径、动态 import 变量、CommonJS)。都没有 = 单文件 bundle。 */
function loadsOtherFiles(src: string): boolean {
  return src.match(ESM_PATH) !== null || dynamicImport(src) || loadsViaRequire(src);
}

/** 运行时能不能整图换代:Node ≥ 22.15 的同步模块钩子(打包版 Electron 40 = Node 24)。
 *  `TANGU_PLUGIN_GRAPH_SWAP=0` 关掉,退回只破入口(多文件插件换代 = 需重启)。 */
export function canSwapWholeGraph(): boolean {
  return process.env.TANGU_PLUGIN_GRAPH_SWAP !== '0' && typeof (module as { registerHooks?: unknown }).registerHooks === 'function';
}

/** 文件所在的包作用域是不是 ESM:与 Node 同法,从所在目录往上找最近的 package.json(可以在插件目录之外,
 *  如捆绑包根),看它的 "type"。.mjs 也算。 */
function scopeIsModule(file: string): boolean {
  if (file.endsWith('.mjs')) return true;
  for (let d = path.dirname(file); path.basename(d) !== 'node_modules'; d = path.dirname(d)) {
    try {
      return JSON.parse(readFileSync(path.join(d, 'package.json'), 'utf8'))?.type === 'module';
    } catch { /* 没有或坏了:往上找 */ }
    if (path.dirname(d) === d) break;
  }
  return false;
}

/** 字面路径解析到插件根外(那份不在本代模块图里,钩子不给它换代)。 */
function escapesRoot(root: string, file: string, spec: string): boolean {
  let target: string;
  try { target = spec.startsWith('file:') ? fileURLToPath(spec) : path.resolve(path.dirname(file), spec.split(/[?#]/)[0]); } catch { return true; }
  const rel = path.relative(root, target);
  return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

/**
 * 能不能原地热升级。换代时入口带 `?tangu-gen=` 查询串重新 import;入口引入的同包 ESM 文件靠 resolve 钩子带上同一代号
 * (loadPlugin)。**证明不了整张模块图都会换代,就如实判「需重启」**(老实例继续跑;宁可误报不可漏报,注释、字符串里
 * 出现也算):任一层自带 node_modules;多文件包里有 CommonJS(.cjs / require 家族 / 非 type:module 作用域)、原生 .node、
 * 软链、import(变量)、路径引到插件根外,或运行时没有模块钩子。
 * 首方引擎插件是 esbuild 单文件 bundle(只拿 node 内置),只破入口就够。
 */
export function cannotHotSwap(d: DiscoveredPlugin): boolean {
  const scan = scanPackage(d.dir);
  if (scan.nodeModules) return true;
  let entryFile: string;
  let src: string;
  try {
    entryFile = fileURLToPath(d.entryUrl);
    src = readFileSync(entryFile, 'utf8');
  } catch {
    return false; // 读不到入口 → 升级时 import 会自己报错(lastError),不在这里拦
  }
  // A query string cannot evict even a single CommonJS entry from require.cache.
  if (entryFile.endsWith('.cjs') || !scopeIsModule(entryFile)) return true;
  if (!loadsOtherFiles(src)) return false;
  if (!canSwapWholeGraph() || scan.opaque) return true;
  for (const f of scan.files) {
    if (f.endsWith('.cjs') || f.endsWith('.node')) return true;
    if (!/\.m?js$/.test(f)) continue;
    if (!scopeIsModule(f)) return true; // 子目录自带非 module 的 package.json → 那里的 .js 是 CommonJS
    let code: string;
    try { code = readFileSync(f, 'utf8'); } catch { continue; } // 刚被删:不计
    if (loadsViaRequire(code) || dynamicImport(code)) return true;
    for (const m of code.matchAll(ESM_PATH)) if (escapesRoot(d.dir, f, m[1] ?? m[2])) return true;
  }
  return false;
}

/** 代号 → 那一代入口所在插件根(realpath)。只增不减:总量受热换代上限约束(bootstrap MAX_HOT_GENERATIONS)。 */
const genRoots = new Map<string, string>();
const GEN_PARAM = /[?&]tangu-gen=(\d+)/;
let graphHooksInstalled = false;

/** 第一次换代时装一个同步 resolve 钩子:父模块 URL 带 `?tangu-gen=N`、解析结果是同一插件根里的 file: 模块 → 也带上
 *  同一代号。于是入口相对引入的文件(及其再引入的)都是这一代的新模块,不沿用 ESM 缓存里的旧 helper。
 *  不带代号的父模块(引擎自己、首次 import 的插件)原样放行。 */
function ensureGraphHooks(): void {
  if (graphHooksInstalled || !canSwapWholeGraph()) return;
  graphHooksInstalled = true;
  type Resolved = { url: string };
  (module as unknown as { registerHooks(h: { resolve(s: string, c: { parentURL?: string }, next: (s: string, c: unknown) => Resolved): Resolved }): unknown }).registerHooks({
    resolve(specifier, context, nextResolve) {
      const r = nextResolve(specifier, context);
      const gen = context.parentURL ? GEN_PARAM.exec(context.parentURL)?.[1] : undefined;
      const root = gen ? genRoots.get(gen) : undefined;
      if (!root || !r.url.startsWith('file:') || GEN_PARAM.test(r.url)) return r;
      let file: string;
      try { file = fileURLToPath(r.url); } catch { return r; }
      if (!file.startsWith(root + path.sep)) return r;
      return { ...r, url: `${r.url}${r.url.includes('?') ? '&' : '?'}tangu-gen=${gen}` };
    },
  });
}

/** 本机沙箱开启时原生插件一律不可用。每次激活都判 —— 停用→启用复用已 import 的模块对象也要过这道闸。 */
export function assertNativePluginsAllowed(): void {
  if (isHostSandboxRestricted()) throw new Error('Native plugins are unavailable while the local sandbox is enabled');
}

/**
 * 昂贵:动态 import 入口、取 default-export `TanguPlugin`(不 activate)。失败抛。
 * `gen > 0` 时给入口 URL 带 `?tangu-gen=<n>` 破 ESM 缓存(原地升级用),同包 ESM 文件经 resolve 钩子带上同一代号(见 cannotHotSwap)。
 * 普通停用→启用**不**重 import(ESM 模块永不卸载,每拨一次 import 一份会泄漏),复用同一模块对象再 activate。
 */
export async function loadPlugin(d: DiscoveredPlugin, gen = 0, signedEntry?: Buffer): Promise<TanguPlugin> {
  assertNativePluginsAllowed();
  if (gen > 0) {
    try { genRoots.set(String(gen), realpathSync(d.dir)); } catch { /* 目录没了:下面的 import 自己报错 */ }
    ensureGraphHooks();
  }
  // The signed Health reader ships as a standalone ESM entry. Import the exact verified bytes.
  const mod = signedEntry ? await import(`data:text/javascript;base64,${signedEntry.toString('base64')}#${gen}`) : await import(gen > 0 ? `${d.entryUrl}?tangu-gen=${gen}` : d.entryUrl);
  const plugin: TanguPlugin = mod.default ?? mod.plugin;
  if (!plugin || typeof plugin.activate !== 'function') {
    throw new Error(`插件 ${d.manifest.id} 入口未 default-export 合法 TanguPlugin`);
  }
  return plugin;
}

/** 一次性:import + `activate(ctx)`(tui 的 `tangu <plugin-cmd>` 用,不进生命周期台账)。失败抛（调用方决定吞/抛）。 */
export async function activatePlugin(d: DiscoveredPlugin, ctx: TanguPluginContext): Promise<TanguPlugin> {
  const plugin = await loadPlugin(d);
  await plugin.activate(ctx);
  return plugin;
}
