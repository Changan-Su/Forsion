/**
 * Forsion bundle 契约:共享域 plugins/<id>/(manifest.json 标志)内嵌内容的发现与播种。
 * 覆盖:bundle 目录识别 / 引擎插件根追加(且顶不掉用户装的同 id)/ 技能根追加(用户覆盖 bundle)/
 * agent 播种一次(永不覆盖活体)/ TANGU_PLUGINS(_DIR) 停用闸。TANGU_HOME=临时目录隔离。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, lstatSync, readdirSync, chmodSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BUNDLE_ORIGIN_FILE, addonEnginePluginRoots, addonNominationSupport, addonPackagesWithEngineHalf, addonSkillRoots, bundleDirs, bundleEffectiveId,
  bundleEnginePluginRoots, bundleSkillRoots, inspectNominatedAddons, nominatedAddonFolders, nominatedAddonPackages, resetAddonNominationForTests,
  seedBundleAgents, setNominatedAddons,
} from './bundles.js';
import { parseAgentFolder } from '../agents/agentRegistry.js';
import { validSyncPath } from '../services/agentSyncPaths.js';
import { discoverPlugins, resolvePluginsDirs } from './loader.js';
import { dispatchPluginCommand } from './bootstrap.js';
import { isPluginEnabledSync, setPluginEnabled } from './settingsStore.js';
import { TANGU_PLUGIN_API } from './types.js';
import { agentsDir, pluginsDir } from '../core/tanguHome.js';
import { listLocalSkills } from '../skills/localSkills.js';

let tmp: string;
let shared: string;
const savedEnv: Record<string, string | undefined> = {};

function writeJson(file: string, obj: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(obj, null, 2));
}

/** 建一个 bundle:共享域 plugins/<id>/ + manifest.json(+可选内嵌件)。 */
function makeBundle(id: string): string {
  const dir = path.join(shared, 'plugins', id);
  writeJson(path.join(dir, 'manifest.json'), { id, name: id, version: '1.0.0' });
  return dir;
}

function engineManifest(id: string): object {
  return { id, name: id, version: '1.0.0', apiVersion: TANGU_PLUGIN_API, entry: 'dist/index.js' };
}

function pluginIconPng(size = 128): Buffer {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf);
  buf.writeUInt32BE(size, 16);
  buf.writeUInt32BE(size, 20);
  return buf;
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'tangu-bundles-'))); // macOS /var → /private/var(对齐 forsionSharedDir 的 realpath)
  shared = path.join(tmp, 'shared');
  const home = path.join(shared, 'tangu');
  mkdirSync(home, { recursive: true });
  for (const k of ['TANGU_HOME', 'TANGU_PLUGINS', 'TANGU_PLUGINS_DIR', 'TANGU_BUNDLE_DIRS']) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  process.env.TANGU_HOME = home;
});

afterEach(() => {
  resetAddonNominationForTests(); // 点名单是模块级的:每例从「引擎刚启动」开始
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(tmp, { recursive: true, force: true });
});

describe('bundleDirs', () => {
  it('识别共享域 plugins/ 下带 manifest.json 的目录,忽略其他', () => {
    makeBundle('my-bundle');
    mkdirSync(path.join(shared, 'plugins', 'not-a-bundle'), { recursive: true }); // 无 manifest.json
    writeFileSync(path.join(shared, 'plugins', 'stray-file'), 'x');
    const dirs = bundleDirs().map((d) => path.basename(d));
    expect(dirs).toEqual(['my-bundle']);
  });

  it('TANGU_PLUGINS=off / TANGU_PLUGINS_DIR 覆盖时整体停用', () => {
    makeBundle('my-bundle');
    process.env.TANGU_PLUGINS = 'off';
    expect(bundleDirs()).toEqual([]);
    delete process.env.TANGU_PLUGINS;
    process.env.TANGU_PLUGINS_DIR = tmp;
    expect(bundleDirs()).toEqual([]);
  });

  it('Unit explicit roots include only enabled packages and an empty list disables discovery', () => {
    const active = makeBundle('active');
    makeBundle('disabled');
    process.env.TANGU_BUNDLE_DIRS = JSON.stringify([active, active]);
    expect(bundleDirs()).toEqual([active]);
    process.env.TANGU_BUNDLE_DIRS = '[]';
    expect(bundleDirs()).toEqual([]);
  });

  it('Unit malformed roots fail closed rather than scanning the shared directory', () => {
    makeBundle('disabled');
    process.env.TANGU_BUNDLE_DIRS = '["relative/path"]';
    expect(() => bundleDirs()).toThrow('absolute package paths');
    process.env.TANGU_BUNDLE_DIRS = 'broken';
    expect(() => bundleDirs()).toThrow('JSON array');
  });

  it('插件拓展(manifest 写了 extends,2026-12-05+)引擎一律不装:默认扫描、Unit 显式名单两条路都跳过,内嵌的引擎插件 / 技能 / agent 都不出来', async () => {
    const plain = makeBundle('plain');
    const addon = path.join(shared, 'plugins', 'addon');
    writeJson(path.join(addon, 'manifest.json'), { id: 'addon', version: '0.1.0', apiVersion: 2, extends: { id: 'plain' } });
    writeJson(path.join(addon, 'tangu-plugins', 'sneaky', 'tangu-plugin.json'), engineManifest('sneaky'));
    mkdirSync(path.join(addon, 'skills', 'sneaky-skill'), { recursive: true });
    writeFileSync(path.join(addon, 'skills', 'sneaky-skill', 'SKILL.md'), '---\nname: sneaky-skill\ndescription: x\n---\n');
    writeJson(path.join(addon, 'agents', 'sneaky-agent', 'config.toml'), {});
    // extends: null 当没写(和桌面门禁同口径),照常装
    const nulled = path.join(shared, 'plugins', 'nulled');
    writeJson(path.join(nulled, 'manifest.json'), { id: 'nulled', version: '1.0.0', extends: null });
    expect(bundleDirs()).toEqual([nulled, plain]);
    expect(bundleEnginePluginRoots()).toEqual([]);
    expect(bundleSkillRoots()).toEqual([]);
    expect(discoverPlugins().map((d) => d.manifest.id)).not.toContain('sneaky');
    expect(await seedBundleAgents()).toEqual([]);
    expect(existsSync(path.join(agentsDir(), 'sneaky-agent'))).toBe(false);
    process.env.TANGU_BUNDLE_DIRS = JSON.stringify([addon, plain]);
    expect(bundleDirs()).toEqual([plain]);
  });

  it('清单在却读不出来(权限):当不知道,这次不装它的内容;写坏了解析不了的照旧装(不替桌面判清单好坏)', () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return; // chmod 000 挡不住 root / Windows
    const plain = makeBundle('plain');
    const locked = makeBundle('locked');
    const broken = makeBundle('broken');
    writeFileSync(path.join(broken, 'manifest.json'), '{ "id": "broken", ');
    chmodSync(path.join(locked, 'manifest.json'), 0o000);
    try {
      expect(bundleDirs()).toEqual([broken, plain]);
    } finally {
      chmodSync(path.join(locked, 'manifest.json'), 0o644);
    }
  });

  it('无共享域 plugins/ 目录 → 空数组(无桌面常态)', () => {
    expect(bundleDirs()).toEqual([]);
  });

  it('符号链接的 bundle 目录/内容根一律不认(与桌面 Dirent 扫描口径一致)', () => {
    const real = makeBundle('real-bundle');
    writeJson(path.join(real, 'tangu-plugins', 't1', 'tangu-plugin.json'), engineManifest('t1'));
    symlinkSync(real, path.join(shared, 'plugins', 'linked-bundle')); // 链接假 bundle
    expect(bundleDirs().map((d) => path.basename(d))).toEqual(['real-bundle']);

    const b2 = makeBundle('b2'); // 内容根是链接 → 不认
    const outside = path.join(tmp, 'outside-plugins');
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, path.join(b2, 'tangu-plugins'));
    expect(bundleEnginePluginRoots()).toEqual([path.join(real, 'tangu-plugins')]);
  });
});

describe('内嵌引擎插件', () => {
  it('tangu-plugins/ 追加为搜索根,discoverPlugins 能发现', () => {
    const bundle = makeBundle('my-bundle');
    const pluginDir = path.join(bundle, 'tangu-plugins', 'embedded-tool');
    writeJson(path.join(pluginDir, 'tangu-plugin.json'), engineManifest('embedded-tool'));
    writeFileSync(path.join(pluginDir, 'icon.png'), pluginIconPng());
    expect(resolvePluginsDirs()).toContain(path.join(bundle, 'tangu-plugins'));
    const found = discoverPlugins();
    expect(found.map((d) => d.manifest.id)).toContain('embedded-tool');
    expect(found.find((d) => d.manifest.id === 'embedded-tool')?.iconUrl).toMatch(/^data:image\/png;base64,/);
  });

  it('同一个包的普通目录与商店安装并存:只装商店那份的引擎插件、技能与 agent', () => {
    // 普通目录按名排在 market-<uuid> 前:以前两份内嵌的同 id 引擎插件先到先得,跑的是旧的那份
    const store = 'market-00000000-0000-4000-8000-00000000000a';
    const plain = makeBundle('demo-suite');
    const market = path.join(shared, 'plugins', store);
    writeJson(path.join(market, 'manifest.json'), { id: 'demo-suite', name: 'demo-suite', version: '2.0.0' });
    for (const b of [plain, market]) {
      writeJson(path.join(b, 'tangu-plugins', 'demo-channel', 'tangu-plugin.json'), engineManifest('demo-channel'));
      mkdirSync(path.join(b, 'skills'), { recursive: true });
    }
    expect(bundleDirs()).toEqual([market]);
    expect(bundleSkillRoots()).toEqual([path.join(market, 'skills')]);
    expect(discoverPlugins().filter((d) => d.manifest.id === 'demo-channel').map((d) => d.dir)).toEqual([path.join(market, 'tangu-plugins', 'demo-channel')]);
  });

  it('包里的引擎那半拿到 paths.bundleDataDir = 界面那半的插件数据文件夹(ctx.storage 同一处);用户目录插件没有这个键', async () => {
    // 2026-11-26 插件数据目录:引擎那半 id(xx-engine)≠ 界面那半 id(xx),dataDir 各是各的;bundleDataDir 让两半落到同一个文件夹
    const write = (dir: string, id: string): void => {
      writeJson(path.join(dir, 'tangu-plugin.json'), { ...engineManifest(id), entry: 'index.mjs', commands: [id] });
      writeFileSync(path.join(dir, 'index.mjs'), `import { writeFileSync } from 'node:fs';
export default { activate(ctx) {
  ctx.registerCommand({ name: '${id}', summary: 'x', run: () => { writeFileSync(${JSON.stringify(path.join(tmp, `${id}.paths.json`))}, JSON.stringify(ctx.paths)); return 0; } });
} };\n`);
    };
    write(path.join(makeBundle('demo'), 'tangu-plugins', 'demo-engine'), 'demo-engine');
    write(path.join(pluginsDir(), 'loose-engine'), 'loose-engine');
    expect(await dispatchPluginCommand('demo-engine', [])).toBe(0);
    expect(await dispatchPluginCommand('loose-engine', [])).toBe(0);
    const home = process.env.TANGU_HOME!;
    const bundled = JSON.parse(readFileSync(path.join(tmp, 'demo-engine.paths.json'), 'utf8'));
    expect(bundled.dataDir).toBe(path.join(home, 'plugin-data', 'demo-engine'));
    expect(bundled.bundleDataDir).toBe(path.join(home, 'plugin-data', 'demo'));
    const loose = JSON.parse(readFileSync(path.join(tmp, 'loose-engine.paths.json'), 'utf8'));
    expect(loose.bundleDataDir).toBeUndefined();
  });

  it('bundleEffectiveId:商店目录用目录名(market-<uuid>),否则用合法的 manifest id,再退回目录名', () => {
    const market = path.join(shared, 'plugins', 'market-12345678-1234-1234-1234-123456789abc');
    writeJson(path.join(market, 'manifest.json'), { id: 'same-name' });
    expect(bundleEffectiveId(market)).toBe('market-12345678-1234-1234-1234-123456789abc');
    const renamed = path.join(shared, 'plugins', 'folder-name');
    writeJson(path.join(renamed, 'manifest.json'), { id: 'real-id' });
    expect(bundleEffectiveId(renamed)).toBe('real-id');
    const badId = path.join(shared, 'plugins', 'fallback');
    writeJson(path.join(badId, 'manifest.json'), { id: 'Bad Id' });
    expect(bundleEffectiveId(badId)).toBe('fallback');
    expect(bundleEffectiveId(path.join(shared, 'plugins', 'No Manifest'))).toBeNull();
    const broken = path.join(shared, 'plugins', 'broken-manifest');
    mkdirSync(broken, { recursive: true });
    writeFileSync(path.join(broken, 'manifest.json'), '{ not json');
    expect(bundleEffectiveId(broken)).toBeNull(); // 读不出来不退回目录名
  });

  it('顶不掉用户目录里同 id 的插件(先扫者胜)', () => {
    const bundle = makeBundle('my-bundle');
    writeJson(path.join(bundle, 'tangu-plugins', 'dup-tool', 'tangu-plugin.json'), engineManifest('dup-tool'));
    writeJson(path.join(pluginsDir(), 'dup-tool', 'tangu-plugin.json'), engineManifest('dup-tool'));
    const found = discoverPlugins().filter((d) => d.manifest.id === 'dup-tool');
    expect(found).toHaveLength(1);
    expect(found[0].dir).toBe(path.join(pluginsDir(), 'dup-tool'));
  });

  it('默认跟随捆绑包启用(自报 defaultEnabled:false 也一样);显式关闭照旧生效;用户目录插件不受影响', async () => {
    // 回归:随 App 播种的电脑操作在新装机器上卡片开着、引擎侧却是关的 —— 捆绑包之外没有别的开关能打开它。
    const write = (dir: string, id: string): void => {
      writeJson(path.join(dir, 'tangu-plugin.json'), { ...engineManifest(id), entry: 'index.mjs', commands: [id] });
      writeFileSync(path.join(dir, 'index.mjs'), `export default { activate(ctx) {
  ctx.registerPlugin({ id: '${id}', name: '${id}', description: 'x', defaultEnabled: false });
  ctx.registerCommand({ name: '${id}', summary: 'x', run: () => 0 });
} };\n`);
    };
    write(path.join(makeBundle('cu-like'), 'tangu-plugins', 'bundled-off'), 'bundled-off');
    write(path.join(pluginsDir(), 'user-off'), 'user-off');

    expect(await dispatchPluginCommand('bundled-off', [])).toBe(0);
    expect(await dispatchPluginCommand('user-off', [])).toBe(0);
    expect(isPluginEnabledSync('bundled-off')).toBe(true);
    expect(isPluginEnabledSync('user-off')).toBe(false);

    await setPluginEnabled('bundled-off', false); // 桌面拨掉捆绑包 → 级联写显式 false
    expect(isPluginEnabledSync('bundled-off')).toBe(false);
  });

  it('无内嵌件的 bundle 不产生插件根', () => {
    makeBundle('ui-only');
    expect(bundleEnginePluginRoots()).toEqual([]);
  });
});

describe('内嵌技能', () => {
  it('skills/ 追加进扫描根;用户同 id 覆盖 bundle', async () => {
    const bundle = makeBundle('my-bundle');
    mkdirSync(path.join(bundle, 'skills', 'bundle-skill'), { recursive: true });
    writeFileSync(
      path.join(bundle, 'skills', 'bundle-skill', 'SKILL.md'),
      '---\nname: 来自bundle\ndescription: d\n---\nbody',
    );
    expect(bundleSkillRoots()).toEqual([path.join(bundle, 'skills')]);
    let skills = await listLocalSkills();
    expect(skills.find((s) => s.id === 'local:bundle-skill')?.name).toBe('来自bundle');

    // 用户目录同 slug → 覆盖 bundle 版本
    const userDir = path.join(process.env.TANGU_HOME!, 'skills', 'bundle-skill');
    mkdirSync(userDir, { recursive: true });
    writeFileSync(path.join(userDir, 'SKILL.md'), '---\nname: 用户改版\n---\nbody');
    skills = await listLocalSkills();
    expect(skills.find((s) => s.id === 'local:bundle-skill')?.name).toBe('用户改版');
  });
});

describe('seedBundleAgents', () => {
  it('播种一次:整目录复制(含 skills/),已存在永不覆盖', async () => {
    const bundle = makeBundle('my-bundle');
    const src = path.join(bundle, 'agents', 'bluey');
    mkdirSync(path.join(src, 'skills', 'bluey-skill'), { recursive: true });
    writeFileSync(path.join(src, 'config.toml'), 'name = "Bluey"\nversion = "1"\n');
    writeFileSync(path.join(src, 'SOUL.md'), '初版灵魂');
    writeFileSync(path.join(src, 'skills', 'bluey-skill', 'SKILL.md'), '---\nname: s\n---\nb');

    expect(await seedBundleAgents()).toEqual(['bluey']);
    const dest = path.join(agentsDir(), 'bluey');
    expect(readFileSync(path.join(dest, 'SOUL.md'), 'utf8')).toBe('初版灵魂');
    expect(existsSync(path.join(dest, 'skills', 'bluey-skill', 'SKILL.md'))).toBe(true);

    // 用户改了 SOUL,bundle 也升级了 → 再播不覆盖(活体保护)
    writeFileSync(path.join(dest, 'SOUL.md'), '用户改过的灵魂');
    writeFileSync(path.join(src, 'SOUL.md'), 'bundle v2 灵魂');
    expect(await seedBundleAgents()).toEqual([]);
    expect(readFileSync(path.join(dest, 'SOUL.md'), 'utf8')).toBe('用户改过的灵魂');
  });

  it('agent 内符号链接被解引用复制(播种结果自包含),且不留 .seed- 残留', async () => {
    const bundle = makeBundle('my-bundle');
    const src = path.join(bundle, 'agents', 'linky');
    mkdirSync(src, { recursive: true });
    writeFileSync(path.join(src, 'config.toml'), 'name = "Linky"\nversion = "1"\n');
    writeFileSync(path.join(bundle, 'target.md'), '链接目标内容');
    symlinkSync(path.join(bundle, 'target.md'), path.join(src, 'SOUL.md')); // SOUL.md 是指向 bundle 根的链接

    expect(await seedBundleAgents()).toEqual(['linky']);
    const dest = path.join(agentsDir(), 'linky', 'SOUL.md');
    expect(lstatSync(dest).isSymbolicLink()).toBe(false); // 解引用为普通文件
    expect(readFileSync(dest, 'utf8')).toBe('链接目标内容');
    expect(readdirSync(agentsDir()).filter((n) => n.startsWith('.seed-'))).toEqual([]); // 无 staging 残留
  });

  it('技能指纹自愈:新播种补指纹;没改过跟 bundle 更新;改过保护;人格恒不覆盖', async () => {
    const bundle = makeBundle('heal-bundle');
    const src = path.join(bundle, 'agents', 'healy');
    mkdirSync(path.join(src, 'skills', 'sk-a'), { recursive: true });
    mkdirSync(path.join(src, 'skills', 'sk-b'), { recursive: true });
    writeFileSync(path.join(src, 'config.toml'), 'name = "Healy"\nversion = "1"\n');
    writeFileSync(path.join(src, 'SOUL.md'), '初版灵魂');
    writeFileSync(path.join(src, 'skills', 'sk-a', 'SKILL.md'), 'v1-a');
    writeFileSync(path.join(src, 'skills', 'sk-b', 'SKILL.md'), 'v1-b');

    // 首播:整目录复制 + 技能立刻补指纹(否则下次更新被当无指纹老副本永久停更)
    expect(await seedBundleAgents()).toEqual(['healy']);
    const destSkills = path.join(agentsDir(), 'healy', 'skills');
    expect(existsSync(path.join(destSkills, 'sk-a', '.seed-stamp'))).toBe(true);
    expect(existsSync(path.join(destSkills, 'sk-b', '.seed-stamp'))).toBe(true);

    // bundle 升级:sk-a 没改过 → 跟着更新;sk-b 用户改过 → 保护;SOUL 恒不覆盖
    writeFileSync(path.join(src, 'skills', 'sk-a', 'SKILL.md'), 'v2-a');
    writeFileSync(path.join(src, 'skills', 'sk-b', 'SKILL.md'), 'v2-b');
    writeFileSync(path.join(destSkills, 'sk-b', 'SKILL.md'), '用户改过');
    writeFileSync(path.join(src, 'SOUL.md'), 'bundle v2 灵魂');
    expect(await seedBundleAgents()).toEqual([]); // 不算新播种
    expect(readFileSync(path.join(destSkills, 'sk-a', 'SKILL.md'), 'utf8')).toBe('v2-a');
    expect(readFileSync(path.join(destSkills, 'sk-b', 'SKILL.md'), 'utf8')).toBe('用户改过');
    expect(readFileSync(path.join(agentsDir(), 'healy', 'SOUL.md'), 'utf8')).toBe('初版灵魂');

    // bundle 新增技能 → 已存在的 agent 也能长出来(installed 路径)
    mkdirSync(path.join(src, 'skills', 'sk-new'), { recursive: true });
    writeFileSync(path.join(src, 'skills', 'sk-new', 'SKILL.md'), 'v1-new');
    await seedBundleAgents();
    expect(readFileSync(path.join(destSkills, 'sk-new', 'SKILL.md'), 'utf8')).toBe('v1-new');
  });

  it('归属标记:新播种写 .bundle-origin = bundle 目录名;已存在的同名 agent 永不写(桌面 send:true 的依据)', async () => {
    // 用户自己的 xyra 先在(默认 agent / 用户自建 / 别家插件先播都是这一形态)
    const userXyra = path.join(agentsDir(), 'xyra');
    mkdirSync(userXyra, { recursive: true });
    writeFileSync(path.join(userXyra, 'config.toml'), 'name = "USER xyra"\n');
    // bundle 目录名 ≠ manifest id(桌面按目录名比对,两侧口径一致)
    const bundle = makeBundle('dir-name');
    writeJson(path.join(bundle, 'manifest.json'), { id: 'manifest-id', name: 'x', version: '1.0.0' });
    for (const slug of ['xyra', 'fresh-one']) {
      mkdirSync(path.join(bundle, 'agents', slug), { recursive: true });
      writeFileSync(path.join(bundle, 'agents', slug, 'config.toml'), `name = "bundle ${slug}"\n`);
      // 插件自带一份伪造标记:新播种必须被真值盖掉,已存在分支必须一个字节都不带过去
      writeFileSync(path.join(bundle, 'agents', slug, BUNDLE_ORIGIN_FILE), 'someone-else');
    }
    expect(await seedBundleAgents()).toEqual(['fresh-one']);
    expect(readFileSync(path.join(agentsDir(), 'fresh-one', BUNDLE_ORIGIN_FILE), 'utf8')).toBe('dir-name');
    expect(existsSync(path.join(userXyra, BUNDLE_ORIGIN_FILE))).toBe(false);
    expect(readFileSync(path.join(userXyra, 'config.toml'), 'utf8')).toBe('name = "USER xyra"\n');

    // 第二个 bundle 也带 fresh-one:先播者赢,标记不被改写(跨插件撞名拿不到直发权)
    const other = makeBundle('other-bundle');
    mkdirSync(path.join(other, 'agents', 'fresh-one'), { recursive: true });
    writeFileSync(path.join(other, 'agents', 'fresh-one', 'config.toml'), 'name = "other"\n');
    expect(await seedBundleAgents()).toEqual([]);
    expect(readFileSync(path.join(agentsDir(), 'fresh-one', BUNDLE_ORIGIN_FILE), 'utf8')).toBe('dir-name');

    // 标记是点文件:不进云同步路径白名单;agent 照常解析
    expect(validSyncPath(BUNDLE_ORIGIN_FILE)).toBe(false);
    expect((await parseAgentFolder('fresh-one', path.join(agentsDir(), 'fresh-one'))).name).toBe('bundle fresh-one');
  });

  it('跳过非法 slug 与无 config.toml 的目录', async () => {
    const bundle = makeBundle('my-bundle');
    mkdirSync(path.join(bundle, 'agents', 'Bad_Slug'), { recursive: true });
    writeFileSync(path.join(bundle, 'agents', 'Bad_Slug', 'config.toml'), 'name = "x"\n');
    mkdirSync(path.join(bundle, 'agents', 'no-config'), { recursive: true });
    expect(await seedBundleAgents()).toEqual([]);
    expect(existsSync(path.join(agentsDir(), 'Bad_Slug'))).toBe(false);
    expect(existsSync(path.join(agentsDir(), 'no-config'))).toBe(false);
  });
});


/** 拓展包:manifest 带 extends + apiVersion 2;可带引擎那一半(tangu-plugins / skills / agents)。 */
function makeAddon(folder: string, opts: { id?: string; extends?: unknown; apiVersion?: unknown; engine?: string; skill?: string; agent?: string } = {}): string {
  const dir = path.join(shared, 'plugins', folder);
  writeJson(path.join(dir, 'manifest.json'), { id: opts.id ?? folder, name: folder, version: '0.1.0', apiVersion: opts.apiVersion ?? 2, main: 'main.js', extends: opts.extends ?? { id: 'base' } });
  if (opts.engine) {
    writeJson(path.join(dir, 'tangu-plugins', opts.engine, 'tangu-plugin.json'), engineManifest(opts.engine));
    mkdirSync(path.join(dir, 'tangu-plugins', opts.engine, 'dist'), { recursive: true });
    writeFileSync(path.join(dir, 'tangu-plugins', opts.engine, 'dist', 'index.js'), 'export default { activate() {} };\n'); // 拓展的入口须真在自己目录里
  }
  if (opts.skill) {
    mkdirSync(path.join(dir, 'skills', opts.skill), { recursive: true });
    writeFileSync(path.join(dir, 'skills', opts.skill, 'SKILL.md'), `---\nname: ${opts.skill}\ndescription: x\n---\n`);
  }
  if (opts.agent) {
    mkdirSync(path.join(dir, 'agents', opts.agent), { recursive: true });
    writeFileSync(path.join(dir, 'agents', opts.agent, 'config.toml'), `name = "${opts.agent}"\n`);
  }
  return dir;
}

describe('插件拓展的引擎那一半:缺省不装,点名才装(12-18 第 1 步)', () => {
  it('不变量·没人点名时逐字相同:bundleDirs / bundleEnginePluginRoots / bundleSkillRoots / seedBundleAgents 不看点名单;点了名也一样,agents/ 永不从拓展包播种', async () => {
    const plain = makeBundle('base');
    writeJson(path.join(plain, 'tangu-plugins', 'base-engine', 'tangu-plugin.json'), engineManifest('base-engine'));
    mkdirSync(path.join(plain, 'skills', 'base-skill'), { recursive: true });
    const addon = makeAddon('my-addon', { engine: 'addon-engine', skill: 'addon-skill', agent: 'addon-agent' });
    const snapshot = async () => ({
      dirs: bundleDirs(), engine: bundleEnginePluginRoots(), skills: bundleSkillRoots(),
      discovered: discoverPlugins().map((d) => d.manifest.id), seeded: await seedBundleAgents(),
    });
    const before = await snapshot();
    expect(before).toEqual({ dirs: [plain], engine: [path.join(plain, 'tangu-plugins')], skills: [path.join(plain, 'skills')], discovered: ['base-engine'], seeded: [] });
    expect(addonEnginePluginRoots()).toEqual([]);
    expect(addonSkillRoots()).toEqual([]);
    expect(nominatedAddonFolders()).toEqual([]);

    expect(setNominatedAddons(['my-addon'])).toEqual({ ok: true, rejected: [] });
    const after = await snapshot();
    expect({ ...after, discovered: after.discovered.filter((id) => id !== 'addon-engine') }).toEqual(before); // 四个旧函数逐字不变
    expect(after.discovered).toContain('addon-engine'); // 点名的拓展只从单独的那条路进来
    expect(addonEnginePluginRoots().map((x) => x.root)).toEqual([path.join(addon, 'tangu-plugins')]);
    expect(addonSkillRoots().map((x) => x.root)).toEqual([path.join(addon, 'skills')]);
    expect(discoverPlugins().find((d) => d.manifest.id === 'addon-engine')).toMatchObject({ bundled: true, addon: { folder: 'my-addon', id: 'my-addon', extends: ['base'] } });
    expect(existsSync(path.join(agentsDir(), 'addon-agent'))).toBe(false);
    // 认出来了:回报能列出带引擎那一半的拓展包(点没点名都列)
    expect(addonPackagesWithEngineHalf()).toEqual([{ dir: addon, folder: 'my-addon', id: 'my-addon', extends: ['base'], tanguPlugins: true, skills: true, agents: true }]);

    expect(setNominatedAddons([])).toEqual({ ok: true, rejected: [] }); // 撤掉 = 整份换成空
    expect(addonEnginePluginRoots()).toEqual([]);
    expect(discoverPlugins().map((d) => d.manifest.id)).toEqual(['base-engine']);
  });

  it('不变量·拿不准就不装:写法不对的当场丢、不认识 / 不是拓展 / 读不出来 / 清单不对 / 被商店那份顶掉的都不装,逐项说原因', () => {
    makeBundle('plain');
    makeAddon('good', { engine: 'good-engine' });
    makeAddon('old-api', { apiVersion: 1, engine: 'e1' });
    makeAddon('bad-extends', { extends: 'base', engine: 'e2' });
    makeAddon('self-extends', { extends: { id: 'self-extends' }, engine: 'e3' });
    makeAddon('three-bases', { extends: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], engine: 'e4' });
    const store = 'market-00000000-0000-4000-8000-0000000000aa';
    makeAddon('dup-addon', { engine: 'e5' });
    makeAddon(store, { id: 'dup-addon', engine: 'e6' });
    const r = setNominatedAddons(['../plain', '/abs/good', '.hidden', 'a/b', 'a\\b', '', 42, 'missing', 'plain', 'old-api', 'bad-extends', 'self-extends', 'three-bases', 'dup-addon', 'Good', 'good', 'good']);
    expect(r).toEqual({ ok: true, rejected: ['../plain', '/abs/good', '.hidden', 'a/b', 'a\\b', '', '42'] });
    expect(nominatedAddonFolders()).toEqual(['missing', 'plain', 'old-api', 'bad-extends', 'self-extends', 'three-bases', 'dup-addon', 'Good', 'good']);
    const why = Object.fromEntries(inspectNominatedAddons().map((x) => [x.entry, x.ok ? 'ok' : x.reason]));
    expect(why).toEqual({
      missing: 'not-found', plain: 'not-addon', 'old-api': 'invalid-manifest', 'bad-extends': 'invalid-manifest', 'self-extends': 'invalid-manifest',
      'three-bases': 'invalid-manifest', 'dup-addon': 'superseded', Good: 'not-found', good: 'ok', // 大小写变体不认(盘不分大小写也一样)
    });
    expect(nominatedAddonPackages().map((p) => p.folder)).toEqual(['good']);
    expect(setNominatedAddons('good')).toEqual({ ok: false, reason: 'invalid-body' });
    expect(setNominatedAddons(Array.from({ length: 257 }, (_, i) => `x${i}`))).toEqual({ ok: false, reason: 'invalid-body' });
    expect(nominatedAddonFolders()).toContain('good'); // 坏 body 不动原名单
    expect(setNominatedAddons([store]).ok).toBe(true);
    expect(nominatedAddonPackages().map((p) => [p.folder, p.id])).toEqual([[store, store]]);
  });

  it('不变量·拿不准就不装:点了名的拓展包清单读不出来(权限)→ unreadable,不装', () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const locked = makeAddon('locked', { engine: 'locked-engine' });
    setNominatedAddons(['locked']);
    chmodSync(path.join(locked, 'manifest.json'), 0o000);
    try {
      expect(inspectNominatedAddons()).toEqual([{ entry: 'locked', ok: false, reason: 'unreadable' }]);
      expect(addonEnginePluginRoots()).toEqual([]);
      expect(discoverPlugins().map((d) => d.manifest.id)).not.toContain('locked-engine');
    } finally {
      chmodSync(path.join(locked, 'manifest.json'), 0o644);
    }
  });

  it('不变量·只在桌面本机形态生效:TANGU_PLUGINS=off / TANGU_PLUGINS_DIR / Unit 的 TANGU_BUNDLE_DIRS 回「不支持」,先前点的名也一样都不装', () => {
    makeAddon('my-addon', { engine: 'addon-engine', skill: 'addon-skill' });
    expect(addonNominationSupport()).toEqual({ supported: true });
    setNominatedAddons(['my-addon']);
    expect(addonEnginePluginRoots()).toHaveLength(1);
    const cases: Array<[string, string, string]> = [['TANGU_PLUGINS', 'off', 'plugins-off'], ['TANGU_PLUGINS_DIR', tmp, 'plugins-dir'], ['TANGU_BUNDLE_DIRS', '[]', 'package-list']];
    for (const [k, v, reason] of cases) {
      process.env[k] = v;
      expect(addonNominationSupport()).toEqual({ supported: false, reason });
      expect(setNominatedAddons(['my-addon'])).toEqual({ ok: false, reason });
      expect(nominatedAddonFolders()).toEqual([]);
      expect(addonEnginePluginRoots()).toEqual([]);
      expect(addonSkillRoots()).toEqual([]);
      expect(addonPackagesWithEngineHalf()).toEqual([]);
      expect(discoverPlugins().map((d) => d.manifest.id)).not.toContain('addon-engine');
      delete process.env[k];
    }
    expect(addonEnginePluginRoots()).toHaveLength(1); // 回到桌面形态:内存里的名单还是那份
  });

  it('不变量·只在桌面本机形态生效:多账号模式回「不支持」', async () => {
    makeAddon('my-addon', { engine: 'addon-engine' });
    vi.resetModules();
    process.env.TANGU_MULTI_ACCOUNT = '1';
    try {
      const b = await import('./bundles.js');
      expect(b.addonNominationSupport()).toEqual({ supported: false, reason: 'multi-account' });
      expect(b.setNominatedAddons(['my-addon'])).toEqual({ ok: false, reason: 'multi-account' });
      expect(b.addonEnginePluginRoots()).toEqual([]);
    } finally {
      delete process.env.TANGU_MULTI_ACCOUNT;
      vi.resetModules();
    }
  });

  it('不变量·名单只在内存里:引擎重启(模块重新求值)后是空的', async () => {
    makeAddon('my-addon', { engine: 'addon-engine' });
    setNominatedAddons(['my-addon']);
    expect(addonEnginePluginRoots()).toHaveLength(1);
    vi.resetModules();
    const fresh = await import('./bundles.js');
    expect(fresh.nominatedAddonFolders()).toEqual([]);
    expect(fresh.addonEnginePluginRoots()).toEqual([]);
    expect(readdirSync(path.join(shared, 'plugins', 'my-addon')).sort()).toEqual(['manifest.json', 'tangu-plugins']); // 没往盘上写任何东西
    vi.resetModules();
  });

  it('点名后包被删 / 换成普通插件:每次读都重核,当场不装', () => {
    const addon = makeAddon('my-addon', { engine: 'addon-engine' });
    setNominatedAddons(['my-addon']);
    expect(nominatedAddonPackages()).toHaveLength(1);
    writeJson(path.join(addon, 'manifest.json'), { id: 'my-addon', version: '0.2.0' }); // 去掉 extends
    expect(inspectNominatedAddons()).toEqual([{ entry: 'my-addon', ok: false, reason: 'not-addon' }]);
    writeFileSync(path.join(addon, 'manifest.json'), '{"id": "my-addon", "extends": '); // 写坏了:拿不准,不装,报清单无效
    expect(inspectNominatedAddons()).toEqual([{ entry: 'my-addon', ok: false, reason: 'invalid-manifest' }]);
    rmSync(addon, { recursive: true, force: true });
    expect(inspectNominatedAddons()).toEqual([{ entry: 'my-addon', ok: false, reason: 'not-found' }]);
    expect(addonEnginePluginRoots()).toEqual([]);
  });

  it('拓展包的技能:没点名不进清单,点了名进,撤掉就没了;同 id 的内置 / 普通包 / 用户技能在时拓展让', async () => {
    makeAddon('my-addon', { skill: 'addon-only' });
    const other = path.join(shared, 'plugins', 'my-addon', 'skills', 'user-wins');
    mkdirSync(other, { recursive: true });
    writeFileSync(path.join(other, 'SKILL.md'), '---\nname: from-addon\ndescription: x\n---\n');
    const userCopy = path.join(process.env.TANGU_HOME!, 'skills', 'user-wins');
    mkdirSync(userCopy, { recursive: true });
    writeFileSync(path.join(userCopy, 'SKILL.md'), '---\nname: from-user\ndescription: x\n---\n');
    const ids = async () => (await listLocalSkills()).map((s) => s.id);
    expect(await ids()).not.toContain('local:addon-only');
    setNominatedAddons(['my-addon']);
    expect(await ids()).toContain('local:addon-only');
    expect((await listLocalSkills()).find((s) => s.id === 'local:user-wins')?.name).toBe('from-user');
    setNominatedAddons([]);
    expect(await ids()).not.toContain('local:addon-only');
  });
});
