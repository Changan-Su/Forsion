/** Chat 模式地基:引擎在一处算模式(core/modeTable.ts),mode 键只在建会话时写、写了就锁,run 带的 mode 不认,插件模式没接上之前不起跑。 */
import { describe, it, expect } from 'vitest';
import { computeSessionMode, parsePluginMode, validModeKey } from '../src/core/modeTable.js';
import { applySessionFactLock, validSessionFacts, rowToSession, pluginModeCreateError, stampModeFingerprint } from '../src/routes/sessions.js';
import { pickSessionFacts, bindSessionFacts } from '../src/services/agentLoop.js';
import { pluginModeRunnable } from '../src/services/pluginModes.js';

const PM = 'plugin:forsion-study/study';

describe('computeSessionMode', () => {
  it('从现有的键算内置模式;Chat / 编码预设算任务', () => {
    expect(computeSessionMode(null).id).toBe('task');
    expect(computeSessionMode({ preset: 'chat' }).id).toBe('task');
    expect(computeSessionMode({ preset: 'coding' }).id).toBe('task');
    expect(computeSessionMode({ soloAgentSlug: 'muse' }).id).toBe('direct');
    expect(computeSessionMode({ soloEngineId: 'codex' }).id).toBe('direct');
    expect(computeSessionMode({ teamSlug: 'crew' }).id).toBe('team');
    expect(computeSessionMode({ teamSlug: 'crew', groupChat: false }).id).toBe('task');
    expect(computeSessionMode({ groupChat: true }).id).toBe('team');
  });
  it('临时拉人中途开关,任务 ⇄ 团队跟着实时算;存值写着内置名不改结论', () => {
    expect(computeSessionMode({ mode: 'task', groupChat: true }).id).toBe('team');
    expect(computeSessionMode({ mode: 'team', groupChat: false }).id).toBe('task');
  });
  it('插件模式只认存值里的合法全名', () => {
    expect(computeSessionMode({ mode: PM })).toEqual({ id: PM, kind: 'plugin' });
    expect(computeSessionMode({ mode: 'plugin:Bad/x' }).id).toBe('task');
    expect(parsePluginMode(PM)).toEqual({ plugin: 'forsion-study', mode: 'study' });
    expect(validModeKey('bogus')).toBe(false);
    expect(validModeKey(undefined)).toBe(true);
  });
  it('列表接口随会话带算出来的 mode', () => {
    expect(rowToSession({ id: 's', agent_config: JSON.stringify({ soloAgentSlug: 'muse' }) }).mode).toBe('direct');
    expect(rowToSession({ id: 's', agent_config: null }).mode).toBe('task');
  });
});

describe('写接口:校验与锁', () => {
  it('非法 mode 400;插件模式不能和私聊 / 团队 / 外部引擎 / 临时拉人叠', () => {
    expect(validSessionFacts({ mode: 'weird' })).toBe('invalid mode');
    expect(validSessionFacts({ mode: PM })).toBeNull();
    for (const extra of [{ soloAgentSlug: 'muse' }, { teamSlug: 'crew' }, { groupChat: true }, { engineId: 'codex' }, { soloEngineId: 'codex' }]) {
      expect(validSessionFacts({ mode: PM, ...extra })).toMatch(/plugin modes/);
    }
  });
  it('mode 只在建会话时写:之后改不了、删不掉、加不上,不看消息数', () => {
    expect(applySessionFactLock({ mode: PM }, { mode: 'task' }, 3)).toEqual({ mode: PM });
    expect(applySessionFactLock({ mode: PM }, {}, 3)).toEqual({ mode: PM });
    expect(applySessionFactLock({ mode: PM }, { mode: null }, 0)).toEqual({ mode: PM }); // 删光消息也不解锁
    expect(applySessionFactLock({ groupChat: true }, { mode: PM, groupChat: true }, 3)).toEqual({ groupChat: true });
    expect(applySessionFactLock({ preset: 'chat' }, { preset: 'chat', mode: PM }, 3)).toEqual({ preset: 'chat' });
    expect(applySessionFactLock({}, { mode: PM }, 0)).toEqual({}); // 空白会话也不能后补
    expect(applySessionFactLock(null, { mode: PM }, 5)).toEqual({}); // 存值是 NULL 的老会话
  });
  it('建会话:远程不能带插件模式;本机只收装着、能跑的', () => {
    expect(pluginModeCreateError({ mode: PM }, true)).toMatch(/this computer/);
    expect(pluginModeCreateError({ mode: PM }, false)).toMatch(/not available/);
    expect(pluginModeCreateError({ mode: 'task' }, true)).toBeNull();
    expect(pluginModeCreateError(null, false)).toBeNull();
  });
  it('modeFingerprint 和 mode 一样只在建会话时写', () => {
    expect(applySessionFactLock({ mode: PM, modeFingerprint: 'a' }, { mode: PM, modeFingerprint: 'b' }, 0)).toEqual({ mode: PM, modeFingerprint: 'a' });
    expect(applySessionFactLock({ mode: PM, modeFingerprint: 'a' }, {}, 3)).toEqual({ mode: PM, modeFingerprint: 'a' });
    expect(applySessionFactLock({}, { modeFingerprint: 'b' }, 0)).toEqual({});
    expect(stampModeFingerprint({ mode: 'task', modeFingerprint: 'forged' })).toEqual({ mode: 'task' });
    expect(stampModeFingerprint(null)).toBeNull();
  });
});

describe('引擎:模式只从存值读', () => {
  it('run 带的 mode 不认;存值的插件模式绑进来并去掉多人 / 外部引擎', () => {
    const cfg: any = { mode: PM, groupChat: true, engineId: 'codex' };
    bindSessionFacts(cfg, pickSessionFacts({}));
    expect(cfg.mode).toBeUndefined();
    const cfg2: any = { groupChat: true, engineId: 'codex' };
    bindSessionFacts(cfg2, pickSessionFacts({ mode: PM }));
    expect(cfg2).toMatchObject({ mode: PM, groupChat: undefined, engineId: undefined });
    expect(pickSessionFacts({ mode: 'task' }).mode).toBeUndefined();
  });
  it('插件模式登记处还没接上:一律不能跑', () => {
    expect(pluginModeRunnable(PM)).toBe(false);
  });
});
