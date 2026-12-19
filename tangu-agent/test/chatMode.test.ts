/** Chat 模式地基:引擎在一处算模式(core/modeTable.ts),mode 键只在建会话时写、写了就锁,run 带的 mode 不认,插件模式没接上之前不起跑。 */
import { describe, it, expect } from 'vitest';
import { computeSessionMode, parsePluginMode, validModeKey } from '../src/core/modeTable.js';
import { applySessionFactLock, validSessionFacts, rowToSession } from '../src/routes/sessions.js';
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
  it('有消息后 mode 锁住;老会话没有 mode 键也不能后补', () => {
    expect(applySessionFactLock({ mode: PM }, { mode: 'task' }, 3)).toEqual({ mode: PM });
    expect(applySessionFactLock({ mode: PM }, {}, 3)).toEqual({ mode: PM });
    expect(applySessionFactLock({ groupChat: true }, { mode: PM, groupChat: true }, 3)).toEqual({ groupChat: true });
    expect(applySessionFactLock({ preset: 'chat' }, { preset: 'chat', mode: PM }, 3)).toEqual({ preset: 'chat' });
    expect(applySessionFactLock({}, { mode: PM }, 0)).toEqual({ mode: PM }); // 空白会话照旧能定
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
