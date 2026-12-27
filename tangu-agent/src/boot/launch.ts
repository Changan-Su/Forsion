/**
 * 引擎启动器(2026-10-12):`node dist/boot/launch.js <standalone|tui> [参数…]`。
 *
 * 桌面拉起后端、终端里的 `tangu` 命令都先到这里。它住在安装包里,自己不热更新 —— 「跑哪一份引擎」的决定权
 * 必须在安装包手里。有合格的新版(overlay.ts)就跑新版的 dist,否则跑身边这份。
 *
 * 新版只有 dist,没有 node_modules:它在用户目录里,往上找不到安装包的依赖(ESM 不认 NODE_PATH)。所以挑中新版时
 * 挂一个解析钩子,把新版文件里的裸包名一律改到安装包这份包根去解析 —— 是「一律」而不是「找不到才退回」:
 * 用户目录往上若有野的 node_modules(~/node_modules 很常见),退回式会先命中它,原生模块的 ABI 就对不上了。
 *
 * 环境变量 TANGU_ENGINE_OVERLAY:off = 只跑安装包自带的;verbose = 终端里的 tangu 也把挑选过程打出来。
 * 多账号模式(真实环境 TANGU_MULTI_ACCOUNT=1)一律跑安装包自带的(overlay.ts 的 overlaySkipReason)。
 *
 * standalone: the chosen engine runs from its single-file bundle when it has one (overlay.ts ENGINE_BUNDLE), with V8's
 * compile cache on. Loading about 700 separate files is the slowest step of an engine start.
 * TANGU_ENGINE_BUNDLE=off runs the separate files instead, to tell a bundling fault from an engine fault.
 */
import { existsSync, readFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { forsionSharedDir } from '../core/tanguHome.js';
import { COMPILE_CACHE_DIR, ENGINE_BUNDLE, ENGINE_ENTRIES, engineOverlayRoot, markBad, overlaySkipReason, selectOverlay, type SelectedOverlay } from './overlay.js';

type ResolveResult = { url: string; shortCircuit?: boolean; format?: string | null };
type ResolveContext = { parentURL?: string; conditions?: string[] };
type ResolveHooks = { resolve(specifier: string, context: ResolveContext, next: (s: string, c: ResolveContext) => ResolveResult): ResolveResult };

const which = process.argv[2] as keyof typeof ENGINE_ENTRIES;
if (!Object.hasOwn(ENGINE_ENTRIES, which ?? '')) {
  console.error(`usage: launch.js <${Object.keys(ENGINE_ENTRIES).join('|')}> [args…]`);
  process.exit(2);
}
const bundledRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// 终端里的 tangu 是全屏界面:常态的「没有可用新版」不往上打字,只有验签不过这种该让人知道的才说。
const log = (m: string, always = false): void => {
  if (always || which === 'standalone' || process.env.TANGU_ENGINE_OVERLAY === 'verbose') console.error(`[engine-overlay] ${m}`);
};

/** 把 overlayUrl(新版包根的 URL,以 / 结尾)之下的文件发出的裸包名改到安装包这份包根去解析。
 *  运行时没有同步钩子(Node < 22.15)就返回 false。 */
function redirectBareImports(overlayUrl: string): boolean {
  const registerHooks = (nodeModule as unknown as { registerHooks?: (hooks: ResolveHooks) => unknown }).registerHooks;
  if (typeof registerHooks !== 'function') return false;
  const anchor = pathToFileURL(path.join(bundledRoot, 'package.json')).href;
  const anchorRequire = nodeModule.createRequire(anchor);
  const bare = (s: string): boolean =>
    !s.startsWith('.') && !s.startsWith('/') && !s.startsWith('#') && !nodeModule.isBuiltin(s) && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s);
  registerHooks({
    resolve(specifier, context, next) {
      if (!context.parentURL?.startsWith(overlayUrl) || !bare(specifier)) return next(specifier, context);
      // require() 走的是 CJS 解析,不认改过的 parentURL:直接从安装包那份包根解析出文件。
      if (!context.conditions?.includes('import')) return { url: pathToFileURL(anchorRequire.resolve(specifier)).href, shortCircuit: true };
      return next(specifier, { ...context, parentURL: anchor });
    },
  });
  return true;
}

let overlay: SelectedOverlay | null = null;
// 多账号模式不挑新版:覆盖层可能不认识这个开关,会按单人模式跑、用共用库。也不算覆盖层目录(forsionSharedDir 在那里没有账号上下文会抛)。
const skip = overlaySkipReason();
const engineRoot = skip === 'multi-account' ? '' : engineOverlayRoot(forsionSharedDir());
if (skip === 'multi-account') {
  log('multi-account mode: running the bundled engine (engine updates are not used)');
} else if (skip !== 'off') {
  try {
    overlay = selectOverlay(engineRoot, bundledRoot, {
      onReject: (version, code, reason) => log(`${version} skipped (${code}): ${reason}`, code === 'signature'),
    });
  } catch (e) {
    log(`cannot look for engine updates: ${(e as Error)?.message || e}`);
  }
}

/** The module cannot be loaded at all (missing file, syntax error), as opposed to an error the engine throws while running. */
const isLoadFailure = (e: unknown): boolean => e instanceof SyntaxError
  || /^(ERR_)?MODULE_NOT_FOUND$|^ERR_(PACKAGE_|UNSUPPORTED_DIR_IMPORT|INVALID_MODULE_SPECIFIER|UNKNOWN_FILE_EXTENSION)/.test((e as NodeJS.ErrnoException)?.code ?? '');

let entryUrl = pathToFileURL(path.join(bundledRoot, ENGINE_ENTRIES[which])).href;
let usingOverlay = false;
if (overlay) {
  // 钩子靠「发起方的 URL 在新版包根之下」认新版的文件,而模块的 URL 是 Node 按它自己的规则(真实路径)算出来的。
  // 所以前缀不自己拼:让 Node 把入口解析一遍,从结果里截 —— 家目录经符号链接到达、Windows 的短文件名都不会对不上。
  let resolved = '';
  try { resolved = import.meta.resolve(pathToFileURL(path.join(overlay.dir, ENGINE_ENTRIES[which])).href); } catch { /* 落到下面的 else */ }
  if (!resolved.endsWith(`/${ENGINE_ENTRIES[which]}`)) {
    log(`cannot resolve the entry of ${overlay.version}; running the bundled engine`, true);
  } else if (redirectBareImports(resolved.slice(0, -ENGINE_ENTRIES[which].length))) {
    entryUrl = resolved;
    usingOverlay = true;
    // 新版里凡是要找「安装包那份」的地方(随包的 Chrome 扩展、要保护的依赖目录)读这个。
    process.env.TANGU_BUNDLED_ROOT = bundledRoot;
    log(`running ${overlay.version} from ${overlay.dir}`);
  } else {
    log(`this runtime (Node ${process.versions.node}) cannot load engine updates; running the bundled engine`);
  }
}

let separateUrl = ''; // set while the bundle runs: the same engine as separate files
if (which === 'standalone' && process.env.TANGU_ENGINE_BUNDLE !== 'off') {
  const bundleUrl = entryUrl.slice(0, -ENGINE_ENTRIES[which].length) + ENGINE_BUNDLE;
  if (existsSync(fileURLToPath(bundleUrl))) {
    separateUrl = entryUrl;
    entryUrl = bundleUrl;
    log(`running the single-file build; compile cache ${enableCompileCache()}`);
  }
}

/** Bytecode of this engine version, reused by its next start (standalone/main.ts writes it out once the engine is up).
 *  Any failure only costs speed. Multi-account mode has no shared directory to keep it in. */
function enableCompileCache(): string {
  if (skip === 'multi-account') return 'off (multi-account mode)';
  const enable = (nodeModule as { enableCompileCache?: (dir: string) => { status: number; message?: string } }).enableCompileCache;
  if (typeof enable !== 'function') return `off (Node ${process.versions.node})`;
  try {
    const version = usingOverlay ? overlay!.version : String(JSON.parse(readFileSync(path.join(bundledRoot, 'package.json'), 'utf8')).version);
    const { status, message } = enable(path.join(engineRoot, COMPILE_CACHE_DIR, version));
    const { ENABLED, ALREADY_ENABLED } = nodeModule.constants.compileCacheStatus;
    return status === ENABLED || status === ALREADY_ENABLED ? 'on' : `off (${message || `status ${status}`})`;
  } catch (e) {
    return `off (${(e as Error)?.message || e})`;
  }
}

process.argv.splice(1, 2, fileURLToPath(entryUrl)); // 入口按 argv[2] 起解析参数,argv[1] 该是它自己
try {
  await import(entryUrl);
} catch (e) {
  // 只把「装不起来」记成坏版本(缺文件、语法错);入口自己运行时抛的错与新版无关,原样往上抛。
  if (overlay && usingOverlay && isLoadFailure(e)) {
    markBad(engineRoot, overlay.version, `failed to load: ${(e as Error)?.message || e}`);
    log(`${overlay.version} failed to load and will not be used again: ${(e as Error)?.message || e}`, true);
    process.exit(70);
  }
  // The installed engine has nothing older to fall back to, except its own separate files.
  if (separateUrl && isLoadFailure(e)) {
    log(`the single-file build failed to load, running the separate files: ${(e as Error)?.message || e}`, true);
    process.argv[1] = fileURLToPath(separateUrl);
    await import(separateUrl);
  } else throw e;
}
