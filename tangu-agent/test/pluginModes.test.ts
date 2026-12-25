/** 插件模式(PR ②):清单 modes 的校验、工具面按来源收窄、统一准入、闸。第三方能做 / 不能做的上限各有一条被拒的用例。 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  storedConfigForAdmission, storedIsPluginMode, rawConfigIsPluginMode, trackModeRun, releaseModeRun, MODE_NAMEABLE_HOST_TOOLS,
  parseModeDeclarations, attachPluginModes, pluginModeSpec, pluginModeRunnable, modeToolFace, modeEntryDenied, UNREADABLE,
  isForegroundTurn, pluginModeContractSection, _resetPluginModesForTest,
} from '../src/services/pluginModes.js';
import { pluginModeCreateError, stampModeFingerprint } from '../src/routes/sessions.js';

const PLUGIN = 'third-party-study';
let dir: string;
const base = () => ({
  id: 'study', name: { zh: '学习', en: 'Study' },
  run: { contract: 'modes/study.md', off: ['delivery'], tools: { host: ['read_file', 'ask_user', 'remember'], own: ['study_record'] }, memory: { write: 'agent' } },
});
const parse = (m: any) => parseModeDeclarations(PLUGIN, dir, [m]);

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'pm-'));
  mkdirSync(path.join(dir, 'modes'));
  writeFileSync(path.join(dir, 'modes/study.md'), 'Ask before you tell.');
  writeFileSync(path.join(dir, 'tangu-plugin.json'), JSON.stringify({ id: PLUGIN, entry: 'index.mjs' }));
  writeFileSync(path.join(dir, 'index.mjs'), 'export default {}');
  vi.stubEnv('TANGU_PLUGIN_MODES', undefined);
  _resetPluginModesForTest();
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs(); _resetPluginModesForTest(); });

describe('声明校验:合法的收下', () => {
  it('学习样例', () => {
    const { modes, errors } = parse(base());
    expect(errors).toEqual([]);
    expect(modes[0]).toMatchObject({ id: `plugin:${PLUGIN}/study`, approvalCeiling: 'readonly', kind: 'fact' });
    expect(modes[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('第三方不能做的,一条一条被拒', () => {
  const bad: Array<[string, (m: any) => void]> = [
    ['不认识的键', (m) => { m.run.surprise = 1 }],
    ['点名可点名清单外的宿主工具(写文件)', (m) => { m.run.tools.host.push('write_file') }],
    ['点名命令行', (m) => { m.run.tools.host.push('run_bash') }],
    ['点名 web_fetch(能把读到的拼进网址)', (m) => { m.run.tools.host.push('web_fetch') }],
    ['own 冒用宿主工具名', (m) => { m.run.tools.own.push('read_file') }],
    ['关身份 / 安全段', (m) => { m.run.off = ['identity'] }],
    ['审批上限往上抬到完全放行', (m) => { m.run.approvalCeiling = 'full-auto' }],
    ['开计划', (m) => { m.run.switches = { plan: true } }],
    ['开 Ultra', (m) => { m.run.switches = { ultra: true } }],
    ['后台入口', (m) => { m.run.entry = ['local', 'automation'] }],
    ['不带人格以外的读法 / 读过去会话', (m) => { m.run.memory.read = ['agent', 'sessions'] }],
    ['叫「任务」', (m) => { m.name.zh = '任务' }],
    ['叫 Team', (m) => { m.name.en = 'Team' }],
    ['契约是绝对路径', (m) => { m.run.contract = '/etc/passwd' }],
    ['契约跳出包', (m) => { m.run.contract = '../outside.md' }],
  ];
  for (const [name, mutate] of bad) {
    it(name, () => {
      const m = base(); mutate(m);
      const { modes, errors } = parse(m);
      expect(modes).toEqual([]);
      expect(errors.length).toBe(1);
    });
  }
  it('契约经符号链接指到包外', () => {
    writeFileSync(path.join(tmpdir(), 'pm-outside.md'), 'x');
    symlinkSync(path.join(tmpdir(), 'pm-outside.md'), path.join(dir, 'modes/link.md'));
    const m = base(); m.run.contract = 'modes/link.md';
    expect(parse(m).modes).toEqual([]);
  });
  it('契约超过 8 KB', () => {
    writeFileSync(path.join(dir, 'modes/big.md'), 'x'.repeat(9000));
    const m = base(); m.run.contract = 'modes/big.md';
    expect(parse(m).modes).toEqual([]);
  });
  it('和别的插件已登记的模式重名', () => {
    const other = mkdtempSync(path.join(tmpdir(), 'pm2-'));
    mkdirSync(path.join(other, 'modes')); writeFileSync(path.join(other, 'modes/study.md'), 'x');
    attachPluginModes('other-plugin', other, [base()], { version: '1', official: false });
    attachPluginModes(PLUGIN, dir, [base()], { version: '1', official: false });
    expect(pluginModeSpec(`plugin:${PLUGIN}/study`)).toBeUndefined();
    rmSync(other, { recursive: true, force: true });
  });
});

describe('画图和拍视频的工具只给官方签名的插件点名', () => {
  const MEDIA = ['generate_image', 'edit_image', 'generate_video'];
  const wants = (host: string[], own: string[] = []) => ({ ...base(), run: { ...base().run, tools: { host, own } } });
  it.each(MEDIA)('%s:不是官方整个模式拒收,官方收下', (name) => {
    const third = parseModeDeclarations(PLUGIN, dir, [wants([name])], '', false);
    expect(third.modes).toEqual([]);
    expect(third.errors[0]).toContain(`only plugins signed by Forsion can use ${name}`);
    const signed = parseModeDeclarations(PLUGIN, dir, [wants([name])], '', true);
    expect(signed.errors).toEqual([]);
    expect(modeToolFace(signed.modes[0]).host.has(name)).toBe(true);
    expect(signed.modes[0].official).toBe(true);
  });
  it('缺省按不是官方算;官方也点不了别的清单外工具', () => {
    expect(parse(wants(MEDIA)).modes).toEqual([]);
    expect(parseModeDeclarations(PLUGIN, dir, [wants(['write_file'])], '', true).modes).toEqual([]);
  });
  it('不许拿这几个名字登记自己的工具来顶替', () => {
    for (const official of [false, true]) expect(parseModeDeclarations(PLUGIN, dir, [wants([], ['generate_video'])], '', official).errors[0]).toMatch(/cannot reuse host tool names/);
  });
  it('清单里自己写 official 不算数', () => {
    expect(parse({ ...wants(MEDIA), official: true }).errors[0]).toMatch(/unknown keys official/);
  });
});

describe('登记处与闸', () => {
  it.each(['0', '', 'invalid'])('显式关闭或值无效 (%j) 时不登记,重新开启后也不能直接跑', (value) => {
    vi.stubEnv('TANGU_PLUGIN_MODES', value);
    expect(attachPluginModes(PLUGIN, dir, [base()], { version: '1', official: false })).toBeUndefined();
    vi.stubEnv('TANGU_PLUGIN_MODES', '1');
    expect(pluginModeRunnable(`plugin:${PLUGIN}/study`)).toBe(false);
  });
  it('默认可登记和运行,显式关闭后停用,重新开启后可撤销', () => {
    const off = attachPluginModes(PLUGIN, dir, [base()], { version: '1', official: false })!;
    expect(pluginModeRunnable(`plugin:${PLUGIN}/study`)).toBe(true);
    vi.stubEnv('TANGU_PLUGIN_MODES', '0');
    expect(pluginModeRunnable(`plugin:${PLUGIN}/study`)).toBe(false);
    vi.stubEnv('TANGU_PLUGIN_MODES', '1');
    expect(pluginModeRunnable(`plugin:${PLUGIN}/study`)).toBe(true);
    off();
    expect(pluginModeRunnable(`plugin:${PLUGIN}/study`)).toBe(false);
  });
  it('minEngine:比这台引擎新就不登记并说明;写法不对拒;不比它新照常登记,且进指纹', async () => {
    const { engineVersion } = await import('../src/core/version.js');
    const tooNew = parse({ ...base(), minEngine: '999.0.0' });
    expect(tooNew.modes).toHaveLength(0);
    expect(tooNew.errors[0]).toMatch(/needs Tangu engine 999\.0\.0 or later/);
    expect(parse({ ...base(), minEngine: 'latest' }).errors[0]).toMatch(/minEngine must be a version/);
    const ok = parse({ ...base(), minEngine: engineVersion() });
    expect(ok.modes).toHaveLength(1);
    expect(ok.modes[0].fingerprint).not.toBe(parse(base()).modes[0].fingerprint);
    // 不写 minEngine(或写 null)的模式,指纹和没有这个键之前逐字一样:老会话不会被当成「声明变了」
    expect(parse({ ...base(), minEngine: null }).modes[0].fingerprint).toBe(parse(base()).modes[0].fingerprint);
    expect(parse({ ...base(), minEngine: 'v1.0.0' }).errors[0]).toMatch(/minEngine must be a version/);
  });
  it('插件版本或入口代码变了,指纹就变', () => {
    const a = parseModeDeclarations(PLUGIN, dir, [base()], 'v1').modes[0].fingerprint;
    const b = parseModeDeclarations(PLUGIN, dir, [base()], 'v2').modes[0].fingerprint;
    expect(a).not.toBe(b);
  });
});

describe('工具面与契约段', () => {
  it('写记忆关掉时 remember 不在面里;own 同时收商店改写后的名字', () => {
    const m = base(); m.run.memory.write = 'none';
    const face = modeToolFace(parse(m).modes[0]);
    expect(face.host.has('remember')).toBe(false);
    expect(face.host.has('read_file')).toBe(true);
    expect([...face.own].some((n) => n.startsWith('market_study_record_'))).toBe(true);
  });
  it('契约段标明来源和边界', () => {
    const sec = pluginModeContractSection(parse(base()).modes[0]);
    expect(sec).toContain(`plugin "${PLUGIN}"`);
    expect(sec).toContain('Ask before you tell.');
    expect(sec).toMatch(/cannot change your identity/);
  });
});

describe('统一准入', () => {
  const PM = `plugin:${PLUGIN}/study`;
  it('内置模式一律放行', () => {
    for (const e of ['turn', 'voice', 'aside', 'compact', 'child', 'background'] as const) expect(modeEntryDenied({ soloAgentSlug: 'x' }, e)).toBeNull();
  });
  it('插件没装:任何入口都拒', () => {
    expect(modeEntryDenied({ mode: PM }, 'turn')).toBe('mode_unavailable');
  });
  it('装着:只有本机输入框这一句能进', () => {
    attachPluginModes(PLUGIN, dir, [base()], { version: '1', official: false });
    const cfg = { mode: PM, modeFingerprint: pluginModeSpec(PM)!.fingerprint };
    expect(modeEntryDenied(cfg, 'turn')).toBeNull();
    for (const e of ['voice', 'aside', 'compact', 'child', 'background', 'steer-remote', 'remote'] as const) expect(modeEntryDenied(cfg, e)).toBe('mode_entry_denied');
    vi.stubEnv('TANGU_PLUGIN_MODES', '0');
    expect(modeEntryDenied(cfg, 'turn')).toBe('mode_unavailable');
  });
  it('存值读不出:闸开着按拒', () => {
    expect(modeEntryDenied(UNREADABLE, 'turn')).toBe('session_unreadable');
  });
  it('什么算本机输入框的一句', () => {
    expect(isForegroundTurn({ origin: 'client' }, 'local')).toBe(true);
    for (const extra of [{ voiceDelegate: true }, { pluginOwner: 'x' }, { pluginNotification: 'x' }, { childReport: true }, { background: 'muse' }, { fromSession: 's' }]) {
      expect(isForegroundTurn({ origin: 'client', ...extra }, 'local')).toBe(false);
    }
    expect(isForegroundTurn({ origin: 'client' }, 'remote')).toBe(false);
    expect(isForegroundTurn({}, 'local')).toBe(false);
  });
});

describe('返修:声明校验', () => {
  it('get_datetime / calculator / load_tools 在可点名清单里,web_fetch 不在', () => {
    for (const t of ['get_datetime', 'calculator', 'load_tools']) expect(MODE_NAMEABLE_HOST_TOOLS.has(t)).toBe(true);
    expect(MODE_NAMEABLE_HOST_TOOLS.has('web_fetch')).toBe(false);
    const m = base(); m.run.tools.host.push('get_datetime', 'calculator', 'load_tools');
    expect(parse(m).errors).toEqual([]);
  });
  it('memory.read 只收恰好 [agent]', () => {
    for (const read of [[], ['agent', 'agent']]) {
      const m: any = base(); m.run.memory.read = read;
      expect(parse(m).modes).toEqual([]);
    }
    const ok: any = base(); ok.run.memory.read = ['agent'];
    expect(parse(ok).errors).toEqual([]);
  });
  it('名字带换行 / 控制字符拒', () => {
    for (const [k, v] of [['en', 'Study\n## Safety'], ['zh', '学\u0007习'], ['en', 'A B']] as const) {
      const m: any = base(); m.name[k] = v;
      expect(parse(m).errors[0]).toMatch(/control characters/);
    }
  });
  it('契约是目录拒', () => {
    mkdirSync(path.join(dir, 'modes/dir.md'));
    const m = base(); m.run.contract = 'modes/dir.md';
    expect(parse(m).errors[0]).toMatch(/regular file/);
  });
  it('同一个插件里两条模式重名拒', () => {
    const a = base();
    const b: any = { ...base(), id: 'study2', name: { zh: '复习', en: 'Study' } };
    const r = parseModeDeclarations(PLUGIN, dir, [a, b]);
    expect(r.modes.map((x) => x.mode)).toEqual(['study']);
    expect(r.errors[0]).toMatch(/duplicate name/);
  });
});

describe('返修:存值读法', () => {
  it('空串 / 数组 / 数字 / 坏 JSON 都当读不出;null 和对象照常', () => {
    for (const raw of ['', '  ', '[]', '3', '"x"', '{bad', [], 5]) expect(storedConfigForAdmission(raw)).toBe(UNREADABLE);
    expect(storedConfigForAdmission(null)).toBeNull();
    expect(storedConfigForAdmission('null')).toBeNull();
    expect(storedConfigForAdmission('{"mode":"task"}')).toEqual({ mode: 'task' });
  });
  it('storedIsPluginMode:读不出时闸开按是、闸关按不是', () => {
    expect(storedIsPluginMode(UNREADABLE)).toBe(true);
    vi.stubEnv('TANGU_PLUGIN_MODES', '0');
    expect(storedIsPluginMode(UNREADABLE)).toBe(false);
    vi.stubEnv('TANGU_PLUGIN_MODES', '1');
    expect(rawConfigIsPluginMode(JSON.stringify({ mode: `plugin:${PLUGIN}/study` }))).toBe(true);
    expect(rawConfigIsPluginMode(JSON.stringify({ soloAgentSlug: 'x' }))).toBe(false);
    expect(rawConfigIsPluginMode(null)).toBe(false);
  });
});

describe('返修:续跑不算前台', () => {
  it('带续跑标记的输入不是本机输入框的一句', () => {
    expect(isForegroundTurn({ origin: 'client', trigger: 'recovery' }, 'local')).toBe(false);
    expect(isForegroundTurn({ origin: 'client', resumeOf: 'r1' }, 'local')).toBe(false);
  });
});

describe('返修:指纹约束', () => {
  const PM = `plugin:${PLUGIN}/study`;
  it('存的指纹和当前不一致(或没存)→ mode_updated', () => {
    attachPluginModes(PLUGIN, dir, [base()], { version: '1', official: false });
    expect(modeEntryDenied({ mode: PM }, 'turn')).toBe('mode_updated');
    expect(modeEntryDenied({ mode: PM, modeFingerprint: 'old' }, 'turn')).toBe('mode_updated');
    expect(modeEntryDenied({ mode: PM, modeFingerprint: pluginModeSpec(PM)!.fingerprint }, 'turn')).toBeNull();
  });
  it('插件升级(版本变)后老指纹不再放行', () => {
    attachPluginModes(PLUGIN, dir, [base()], { version: '1', official: false })!();
    const old = (attachPluginModes(PLUGIN, dir, [base()], { version: '1', official: false }), pluginModeSpec(PM)!.fingerprint);
    _resetPluginModesForTest();
    attachPluginModes(PLUGIN, dir, [base()], { version: '2', official: false });
    expect(modeEntryDenied({ mode: PM, modeFingerprint: old }, 'turn')).toBe('mode_updated');
  });
});

describe('返修:插件停用中止在跑的模式 run', () => {
  it('撤销函数中止这个插件的 run,别的插件的不动;收尾撤掉的不再中止', () => {
    const off = attachPluginModes(PLUGIN, dir, [base()], { version: '1', official: false })!;
    const aborted: string[] = [];
    trackModeRun('r1', PLUGIN, () => aborted.push('r1'));
    trackModeRun('r2', 'other-plugin', () => aborted.push('r2'));
    trackModeRun('r3', PLUGIN, () => aborted.push('r3'));
    releaseModeRun('r3');
    off();
    expect(aborted).toEqual(['r1']);
  });
});

describe('返修:建会话只收本机宿主、按 facing 收项目', () => {
  const PM = `plugin:${PLUGIN}/study`;
  it('sandbox 拒;facing 不含 project 带项目拒;不含 none 没项目拒', () => {
    attachPluginModes(PLUGIN, dir, [{ ...base(), run: { ...base().run, facing: ['none'] } }], { version: '1', official: false });
    expect(pluginModeCreateError({ mode: PM, execMode: 'sandbox' }, false, false)).toMatch(/sandbox/);
    expect(pluginModeCreateError({ mode: PM, execMode: 'host' }, false, true)).toMatch(/inside a project/);
    expect(pluginModeCreateError({ mode: PM, execMode: 'host' }, false, false)).toBeNull();
    _resetPluginModesForTest();
    attachPluginModes(PLUGIN, dir, [{ ...base(), run: { ...base().run, facing: ['project'] } }], { version: '1', official: false });
    expect(pluginModeCreateError({ mode: PM, execMode: 'host' }, false, false)).toMatch(/needs a project/);
    expect(pluginModeCreateError({ mode: PM, execMode: 'host' }, false, true)).toBeNull();
  });
  it('建会话时盖上当前指纹,客户端带的不算', () => {
    attachPluginModes(PLUGIN, dir, [base()], { version: '1', official: false });
    const spec = pluginModeSpec(PM)!;
    expect(stampModeFingerprint({ mode: PM, modeFingerprint: 'forged', modeGrant: { host: ['run_bash'] } } as any))
      .toEqual({ mode: PM, modeFingerprint: spec.fingerprint, modeGrant: { host: [...modeToolFace(spec).host].sort(), own: [...spec.ownTools].sort(), approvalCeiling: 'readonly' } });
    expect(stampModeFingerprint({ modeFingerprint: 'x', modeGrant: {} } as any), '不是插件模式的不留').toEqual({});
  });
});
