/**
 * scripts/lib/home-guard.mjs 的 `homeGuardSelftest()` 在哪台机器上跑都该全过(`live-harness.mjs --selftest` 里那一段)。
 *
 * 12-06 合进 main 后 Windows 探针(probe-windows-contracts)红了 15 条:posix 形态的用例(`/Users/devx` 这一组)没钉平台,
 * 在 Windows 上按 win32 的规则判 —— 受保护根 `/Users/devx` 解析到当前盘(`D:\Users\devx`),用例里没盘符的路径按工作目录补
 * `C:`,两边不在一个盘上,该拒的一条都拒不了(5 条「负对照」也一样:它们都是「该拒」)。
 * 这里在 macOS / Linux 上打桩 `process.platform` 和 `process.cwd()`(和 Windows runner 一样落在 D: 盘)把那条路走一遍,
 * 再按本机平台、linux 各走一遍。真 Windows 上守卫判得对不对(真钩子、真路径)仍归 Windows 接手的 issue。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');

/** 换平台后重新加载模块:home-guard.mjs 在模块顶层按 process.platform 建本机的路径工具。 */
async function selftestOn(platform, cwd) {
  Object.defineProperty(process, 'platform', { ...realPlatform, value: platform });
  if (cwd) vi.spyOn(process, 'cwd').mockReturnValue(cwd);
  vi.resetModules();
  const mod = await import('../scripts/lib/home-guard.mjs');
  return mod.homeGuardSelftest();
}

const failures = (rows) => rows.filter(([, got, want]) => got !== want).map(([name, got, want]) => `${name}: 得到 ${got},应为 ${want}`);

afterEach(() => {
  Object.defineProperty(process, 'platform', realPlatform);
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('真家目录守卫的 --selftest 不看本机平台', () => {
  it('Windows runner(process.platform = win32,工作目录在 D: 盘):全过', async () => {
    const rows = await selftestOn('win32', 'D:\\a\\Forsion\\Forsion\\tangu-agent');
    expect(failures(rows)).toEqual([]);
  });

  it('Windows runner,工作目录在 C: 盘:全过', async () => {
    const rows = await selftestOn('win32', 'C:\\actions-runner\\_work\\Forsion\\tangu-agent');
    expect(failures(rows)).toEqual([]);
  });

  it('linux:全过', async () => {
    const rows = await selftestOn('linux', '/home/runner/work/Forsion/tangu-agent');
    expect(failures(rows)).toEqual([]);
  });

  it('本机平台:全过,条数和别的平台一样(win32 那一支没有跳过任何一条)', async () => {
    const here = await selftestOn(realPlatform.value);
    expect(failures(here)).toEqual([]);
    const win = await selftestOn('win32', 'D:\\a\\Forsion\\Forsion\\tangu-agent');
    expect(win.map(([n]) => n)).toEqual(here.map(([n]) => n));
  });

  it('posix 那一组在 win32 上判的是 posix 规则:真家目录里的清单照样拒,/Users 本身照样放', async () => {
    const rows = await selftestOn('win32', 'D:\\a\\Forsion\\Forsion\\tangu-agent');
    const got = Object.fromEntries(rows.map(([n, g]) => [n, g]));
    expect(got['guard read_file 真家目录插件清单']).toBe(true);
    expect(got['guard 写引擎 agent-skills(负对照)']).toBe(true);
    expect(got['guard list_dir /Users 本身(只看用户名)']).toBe(false);
    // Windows 形态的那一组仍按 win32 判(同一份数据,换成 posix 规则就判不出盘符路径)
    expect(got['guard win read_file 真家目录']).toBe(true);
  });
});
