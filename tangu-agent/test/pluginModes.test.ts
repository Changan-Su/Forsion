/** 插件模式(PR ②):清单 modes 的校验、工具面按来源收窄、统一准入、闸。第三方能做 / 不能做的上限各有一条被拒的用例。 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  parseModeDeclarations, attachPluginModes, pluginModeSpec, pluginModeRunnable, modeToolFace, modeEntryDenied, UNREADABLE,
  isForegroundTurn, pluginModeContractSection, _resetPluginModesForTest,
} from '../src/services/pluginModes.js';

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
  process.env.TANGU_PLUGIN_MODES = '1';
  _resetPluginModesForTest();
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); delete process.env.TANGU_PLUGIN_MODES; _resetPluginModesForTest(); });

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
    attachPluginModes('other-plugin', other, [base()], { version: '1' });
    attachPluginModes(PLUGIN, dir, [base()], { version: '1' });
    expect(pluginModeSpec(`plugin:${PLUGIN}/study`)).toBeUndefined();
    rmSync(other, { recursive: true, force: true });
  });
});

describe('登记处与闸', () => {
  it('闸关着什么都不登记,也不能跑', () => {
    delete process.env.TANGU_PLUGIN_MODES;
    expect(attachPluginModes(PLUGIN, dir, [base()], { version: '1' })).toBeUndefined();
    process.env.TANGU_PLUGIN_MODES = '1';
    expect(pluginModeRunnable(`plugin:${PLUGIN}/study`)).toBe(false);
  });
  it('登记后能跑;撤销后不能跑;闸再关也不能跑', () => {
    const off = attachPluginModes(PLUGIN, dir, [base()], { version: '1' })!;
    expect(pluginModeRunnable(`plugin:${PLUGIN}/study`)).toBe(true);
    process.env.TANGU_PLUGIN_MODES = '0';
    expect(pluginModeRunnable(`plugin:${PLUGIN}/study`)).toBe(false);
    process.env.TANGU_PLUGIN_MODES = '1';
    off();
    expect(pluginModeRunnable(`plugin:${PLUGIN}/study`)).toBe(false);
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
    attachPluginModes(PLUGIN, dir, [base()], { version: '1' });
    expect(modeEntryDenied({ mode: PM }, 'turn')).toBeNull();
    for (const e of ['voice', 'aside', 'compact', 'child', 'background', 'steer-remote', 'remote'] as const) expect(modeEntryDenied({ mode: PM }, e)).toBe('mode_entry_denied');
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
