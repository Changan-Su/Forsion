import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applySpecialAgentEnableMigration, legacyMusePrompt, normalizeConfig, isWithinActiveHours, buildTodoDedupHint, saveSpecialAgentsConfig, SPECIAL_AGENTS_DEFAULTS, memoryUse, type MuseConfig,
} from './specialAgentsConfig.js';
import { configureTangu } from '../seams/runtime.js';
import { createAiStudioProfile, createTanguProfile } from '../profiles/index.js';
import { isRoundDue } from './localHistorian.js';

describe('normalizeConfig', () => {
  it('session icons default on; explicit opt-out is preserved', () => {
    expect(normalizeConfig({ historian: {} }).historian.autoEmoji).toBe(true);
    expect(normalizeConfig({ historian: { autoEmoji: false } }).historian.autoEmoji).toBe(false);
  });
  it('returns defaults for empty/garbage input', () => {
    expect(normalizeConfig(undefined)).toEqual(SPECIAL_AGENTS_DEFAULTS);
    expect(normalizeConfig({})).toEqual(SPECIAL_AGENTS_DEFAULTS);
    expect(normalizeConfig('nope' as any)).toEqual(SPECIAL_AGENTS_DEFAULTS);
  });
  it('defaults: both disabled, z=20(Muse 现在真干活,10 轮不够), t=5, 权限档 ask, 心跳 2h', () => {
    const d = SPECIAL_AGENTS_DEFAULTS;
    expect(d.historian.enabled).toBe(false);
    expect(d.muse.enabled).toBe(false);
    expect(d.muse.maxIterationsPerCycle).toBe(20);
    expect(d.muse.maxTodosPerWindow).toBe(5);
    expect(d.historian.everyRounds).toBe(3); // 周期合一:标题+LOG/memory 同一节奏
    expect(d.muse.mode).toBe('ask');
    expect(d.muse.heartbeatMinutes).toBe(120);
    expect(d.muse.notify).toBe('immediate');
    expect(d.muse.escalateTo).toBe('');
  });
  it('muse 权限档/心跳/通知归一:未知值回落最保守档,心跳 0..10080 分钟(旧 heartbeatHours ×60 兼容),escalateTo 裁剪', () => {
    expect(normalizeConfig({ muse: { mode: 'auto' } }).muse.mode).toBe('auto');
    expect(normalizeConfig({ muse: { mode: 'agent' } }).muse.mode).toBe('agent');
    expect(normalizeConfig({ muse: { mode: 'full-auto' } }).muse.mode).toBe('ask'); // 旧枚举名/错字 → ask
    expect(normalizeConfig({ muse: { mode: 7 } }).muse.mode).toBe('ask');
    expect(normalizeConfig({ muse: { heartbeatMinutes: 0 } }).muse.heartbeatMinutes).toBe(0);
    expect(normalizeConfig({ muse: { heartbeatMinutes: 3 } }).muse.heartbeatMinutes).toBe(3);
    expect(normalizeConfig({ muse: { heartbeatMinutes: 99999 } }).muse.heartbeatMinutes).toBe(10080);
    expect(normalizeConfig({ muse: { heartbeatMinutes: 'x' } }).muse.heartbeatMinutes).toBe(120);
    expect(normalizeConfig({ muse: { heartbeatHours: 2 } }).muse.heartbeatMinutes).toBe(120); // 旧字段 ×60
    expect(normalizeConfig({ muse: { heartbeatHours: 0.5 } }).muse.heartbeatMinutes).toBe(30);
    expect(normalizeConfig({ muse: { heartbeatHours: 'x' } }).muse.heartbeatMinutes).toBe(120);
    expect(normalizeConfig({ muse: { heartbeatHours: 1, heartbeatMinutes: 7 } }).muse.heartbeatMinutes).toBe(7); // 新字段优先
    expect(normalizeConfig({ muse: { notify: 'digest' } }).muse.notify).toBe('digest');
    expect(normalizeConfig({ muse: { notify: 'loud' } }).muse.notify).toBe('immediate');
    expect(normalizeConfig({ muse: { escalateTo: '  coder  ' } }).muse.escalateTo).toBe('coder');
  });

  it('clamps out-of-range numbers', () => {
    const c = normalizeConfig({
      historian: { everyRounds: 0 },
      muse: { maxIterationsPerCycle: 100000, restartWindowHours: 99, compactAtRatio: 5, supervisorPollMinutes: 0 },
    });
    expect(c.historian.everyRounds).toBe(1); // min 1
    expect(normalizeConfig({ historian: { everyRounds: 9999 } }).historian.everyRounds).toBe(100); // max 100
    expect(c.muse.maxIterationsPerCycle).toBe(500); // max 500
    expect(c.muse.restartWindowHours).toBe(24); // max 24
    expect(c.muse.supervisorPollMinutes).toBe(1); // min 1
  });
  it('旧双周期兼容:无 everyRounds 时沿用 everyTitleRounds;两者都有则 everyRounds 优先', () => {
    expect(normalizeConfig({ historian: { everyTitleRounds: 5, everyMemoryRounds: 9 } }).historian.everyRounds).toBe(5);
    expect(normalizeConfig({ historian: { everyRounds: 4, everyTitleRounds: 5 } }).historian.everyRounds).toBe(4);
    expect((normalizeConfig({ historian: { everyTitleRounds: 5 } }).historian as any).everyTitleRounds).toBeUndefined();
  });
  it('旧字段(muse.prompt / compactAtRatio)被静默丢弃(人格已迁入 agents/muse/ 文件夹)', () => {
    const c = normalizeConfig({ muse: { prompt: 'custom', compactAtRatio: 0.5, enabled: true, modelId: 'm' } });
    expect((c.muse as any).prompt).toBeUndefined();
    expect((c.muse as any).compactAtRatio).toBeUndefined();
    expect(c.muse.enabled).toBe(true); // 其余字段照常
  });
  it('historian.mode:缺省/非法 → independent,assist 保留', () => {
    expect(normalizeConfig(undefined).historian.mode).toBe('independent');
    expect(normalizeConfig({ historian: { mode: 'assist' } }).historian.mode).toBe('assist');
    expect(normalizeConfig({ historian: { mode: 'weird' } }).historian.mode).toBe('independent');
    expect(normalizeConfig({ historian: { mode: 42 } }).historian.mode).toBe('independent');
  });
  it('preserves valid values + allowedFolders filter', () => {
    const c = normalizeConfig({
      muse: { enabled: true, modelId: 'm', allowedFolders: ['/a', '', 123, '/b'] },
    });
    expect(c.muse.enabled).toBe(true);
    expect(c.muse.modelId).toBe('m');
    expect(c.muse.allowedFolders).toEqual(['/a', '/b']);
  });
});

describe('special-agent enable migration', () => {
  const isolated = (run: (home: string) => void): void => {
    const previous = process.env.TANGU_HOME;
    const home = mkdtempSync(join(tmpdir(), 'tangu-special-defaults-'));
    process.env.TANGU_HOME = home;
    try { run(home); } finally {
      if (previous === undefined) delete process.env.TANGU_HOME;
      else process.env.TANGU_HOME = previous;
      rmSync(home, { recursive: true, force: true });
    }
  };

  it('首次启动时把 Historian 与 Muse 一次性开启并写入迁移标记', () => isolated((home) => {
    const enabled = applySpecialAgentEnableMigration();
    expect(enabled.historian.enabled).toBe(true);
    expect(enabled.muse.enabled).toBe(true);
    const raw = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    expect(raw.specialAgentMigrations.enableByDefaultVersion).toBe(1);
  }));

  it('升级时覆盖旧的关闭值，但迁移后手动关闭不会被重启改回', () => isolated((home) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ specialAgents: { historian: { enabled: false }, muse: { enabled: false, prompt: 'legacy persona' } } }));
    const enabled = applySpecialAgentEnableMigration();
    expect(enabled.historian.enabled).toBe(true);
    expect(enabled.muse.enabled).toBe(true);
    expect(legacyMusePrompt()).toBe('legacy persona'); // 迁移只翻开关，旧键留给 ensureMuseAgent 一次性播种
    saveSpecialAgentsConfig({ historian: { enabled: false }, muse: { enabled: false } });
    const again = applySpecialAgentEnableMigration();
    expect(again.historian.enabled).toBe(false);
    expect(again.muse.enabled).toBe(false);
  }));

  it('自进化自动档:已过第一步的老配置只翻 harnessCandidates,不重开用户关掉的 Muse;之后手动关闭保留', () => isolated((home) => {
    // 09-18 之前的真实形态:第一步标记已在、Muse 被用户手动关了、harnessCandidates 是当时归一化写回的 false。
    writeFileSync(join(home, 'config.json'), JSON.stringify({
      specialAgents: { historian: { enabled: true, harnessCandidates: false }, muse: { enabled: false } },
      specialAgentMigrations: { enableByDefaultVersion: 1 },
    }));
    const migrated = applySpecialAgentEnableMigration();
    expect(migrated.historian.harnessCandidates).toBe(true);
    expect(migrated.muse.enabled).toBe(false); // 两个标记互不牵连:第一步没有重跑
    const raw = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    expect(raw.specialAgentMigrations).toEqual({ enableByDefaultVersion: 1, harnessCandidatesVersion: 1, museBudgetVersion: 1, memoryUpkeepVersion: 1 });
    saveSpecialAgentsConfig({ historian: { harnessCandidates: false } });
    expect(applySpecialAgentEnableMigration().historian.harnessCandidates).toBe(false); // 迁移后手动关 = 永久
  }));

  it('全新安装:两步一次写完,自动档默认开', () => isolated((home) => {
    expect(SPECIAL_AGENTS_DEFAULTS.historian.harnessCandidates).toBe(true);
    expect(applySpecialAgentEnableMigration().historian.harnessCandidates).toBe(true);
    const raw = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    expect(raw.specialAgentMigrations).toEqual({ enableByDefaultVersion: 1, harnessCandidatesVersion: 1, museBudgetVersion: 1, memoryUpkeepVersion: 1 });
  }));

  it('Muse token 预算:落盘的旧默认 100k 翻成 1M 一次;用户填过的别的数字、迁移后的手动改动都保留', () => isolated((home) => {
    expect(SPECIAL_AGENTS_DEFAULTS.muse.maxTokensPerWindow).toBe(1_000_000);
    const prior = { enableByDefaultVersion: 1, harnessCandidatesVersion: 1 };
    // 老配置的真实形态:桌面保存设置时整段归一化写回,100000 就这么落了盘;Muse 被用户手动关着。
    writeFileSync(join(home, 'config.json'), JSON.stringify({ specialAgents: { historian: { enabled: true }, muse: { enabled: false, maxTokensPerWindow: 100_000, maxIterationsPerCycle: 60 } }, specialAgentMigrations: prior }));
    const migrated = applySpecialAgentEnableMigration();
    expect(migrated.muse.maxTokensPerWindow).toBe(1_000_000);
    expect(migrated.muse.enabled).toBe(false);              // 别的标记没被牵动
    expect(migrated.muse.maxIterationsPerCycle).toBe(60);   // 段内其余字段原样
    expect(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).specialAgentMigrations).toEqual({ ...prior, museBudgetVersion: 1, memoryUpkeepVersion: 1 });
    // 迁移之后用户特意调回 100k:不再翻。
    saveSpecialAgentsConfig({ muse: { maxTokensPerWindow: 100_000 } });
    expect(applySpecialAgentEnableMigration().muse.maxTokensPerWindow).toBe(100_000);
  }));

  it('Muse token 预算:用户自己填过的数字不是旧默认,迁移不碰', () => isolated((home) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ specialAgents: { muse: { maxTokensPerWindow: 250_000 } }, specialAgentMigrations: { enableByDefaultVersion: 1, harnessCandidatesVersion: 1 } }));
    expect(applySpecialAgentEnableMigration().muse.maxTokensPerWindow).toBe(250_000);
  }));

  // ── ④ 记忆补记(12-04 史官退场)─────────────────────────────────────────────
  const migrated4 = { enableByDefaultVersion: 1, harnessCandidatesVersion: 1, museBudgetVersion: 1 };
  it('④ 史官开着:补记 / 摘要 / 第一轮标题都开,轮数搬过来,随对话更新标题关;不看卜算子开没开', () => isolated((home) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({
      specialAgents: { historian: { enabled: true, everyRounds: 5, autoEmoji: false, harnessCandidates: false, mode: 'fork', prompt: 'my judge' }, muse: { enabled: false } },
      specialAgentMigrations: migrated4,
    }));
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});
    const c = applySpecialAgentEnableMigration();
    expect(said.mock.calls.map((a) => String(a[0])).filter((l) => l.includes('historian retired'))).toEqual([
      '[specialAgents] historian retired (12-04): mode=fork, prompt(8 chars) kept in config.json but no longer used',
    ]);
    said.mockRestore();
    expect(c.memory).toEqual({ fillIn: true, everyRounds: 5, summary: true, autoTitle: true, titleFollows: false, autoEmoji: false, harnessCandidates: false, remember: true, pastSessions: true, dailyTidy: true, chatModelFallback: true });
    expect(c.muse.enabled).toBe(false);
    const raw = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    expect(raw.specialAgentMigrations.memoryUpkeepVersion).toBe(1);
    expect(raw.specialAgents.memory.fillIn).toBe(true);
    // 撤掉的模式 / 自定义提示词留在文件里不用(第 2 步之前保存设置也不抹掉)
    saveSpecialAgentsConfig({ muse: { enabled: true } });
    const after = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    expect(after.specialAgents.historian.mode).toBe('fork');
    expect(after.specialAgents.historian.prompt).toBe('my judge');
  }));
  it('④ 史官关着:三样都关;史官轮数超过 20 的按 20', () => isolated((home) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ specialAgents: { historian: { enabled: false, everyRounds: 50 }, muse: { enabled: true } }, specialAgentMigrations: migrated4 }));
    const c = applySpecialAgentEnableMigration();
    expect(c.memory).toMatchObject({ fillIn: false, summary: false, autoTitle: false, titleFollows: false, everyRounds: 20 });
  }));
  it('④ 全新安装:同一次启动里 ① 先把史官打开,④ 按「开着」算', () => isolated(() => {
    const c = applySpecialAgentEnableMigration();
    expect(c.memory).toMatchObject({ fillIn: true, summary: true, autoTitle: true, titleFollows: false, everyRounds: 3, autoEmoji: true, harnessCandidates: true });
  }));
  it('④ 只跑一次:迁移后手动关掉补记不会被重启改回;已落盘的 memory 键原样保留', () => isolated((home) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ specialAgents: { historian: { enabled: true }, memory: { titleFollows: true } }, specialAgentMigrations: migrated4 }));
    expect(applySpecialAgentEnableMigration().memory).toMatchObject({ fillIn: true, titleFollows: true });
    saveSpecialAgentsConfig({ memory: { fillIn: false } });
    expect(applySpecialAgentEnableMigration().memory.fillIn).toBe(false);
  }));
  it('旧设置页的史官开关 / 轮数 / 图标 / 自进化改了就照样落到 memory 段;同一次显式给 memory 的以它为准', () => isolated((home) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ specialAgents: { historian: { enabled: true } }, specialAgentMigrations: { ...migrated4, memoryUpkeepVersion: 1 } }));
    expect(saveSpecialAgentsConfig({ historian: { enabled: false } }).memory).toMatchObject({ fillIn: false, summary: false, autoTitle: false });
    expect(saveSpecialAgentsConfig({ historian: { enabled: true, everyRounds: 4, autoEmoji: false } }).memory).toMatchObject({ fillIn: true, summary: true, autoTitle: true, everyRounds: 4, autoEmoji: false });
    expect(saveSpecialAgentsConfig({ historian: { enabled: false }, memory: { fillIn: true } }).memory).toMatchObject({ fillIn: true, summary: false });
    // 不带史官键的保存(改卜算子)不动 memory
    expect(saveSpecialAgentsConfig({ muse: { heartbeatMinutes: 30 } }).memory).toMatchObject({ fillIn: true, summary: false });
  }));
  it('第 2 步三项(记住你 / 过去的对话 / 每天整理)缺省一律开、不跟史官走;显式 false 保留;旧设置页的史官开关不碰它们', () => isolated((home) => {
    expect(SPECIAL_AGENTS_DEFAULTS.memory).toMatchObject({ remember: true, pastSessions: true, dailyTidy: true });
    expect(normalizeConfig({ historian: { enabled: false } }).memory).toMatchObject({ fillIn: false, remember: true, pastSessions: true, dailyTidy: true });
    expect(normalizeConfig({ memory: { remember: false, pastSessions: false, dailyTidy: false } }).memory).toMatchObject({ remember: false, pastSessions: false, dailyTidy: false });
    expect(normalizeConfig({ memory: { remember: 'no', pastSessions: 0 } }).memory).toMatchObject({ remember: true, pastSessions: true });
    writeFileSync(join(home, 'config.json'), JSON.stringify({ specialAgents: { historian: { enabled: true } }, specialAgentMigrations: { ...migrated4, memoryUpkeepVersion: 1 } }));
    expect(saveSpecialAgentsConfig({ memory: { remember: false } }).memory).toMatchObject({ remember: false, pastSessions: true, dailyTidy: true, fillIn: true });
    expect(saveSpecialAgentsConfig({ historian: { enabled: false } }).memory).toMatchObject({ remember: false, fillIn: false }); // 史官开关只镜像补记那几样
    expect(saveSpecialAgentsConfig({ memory: { pastSessions: false, dailyTidy: false } }).memory).toMatchObject({ remember: false, pastSessions: false, dailyTidy: false });
    // 重启跑迁移不改回
    expect(applySpecialAgentEnableMigration().memory).toMatchObject({ remember: false, pastSessions: false, dailyTidy: false });
  }));
  it('memoryUse:本机引擎读 memory 段;非本机形态(云端)恒全开', () => isolated((home) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ specialAgents: { memory: { remember: false, pastSessions: true, dailyTidy: false } } }));
    configureTangu({ host: {} as any, brain: {} as any, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
    expect(memoryUse()).toEqual({ remember: false, pastSessions: true, dailyTidy: false });
    // 没有 config.json(新装机)= 缺省全开
    rmSync(join(home, 'config.json'));
    expect(memoryUse()).toEqual({ remember: true, pastSessions: true, dailyTidy: true });
    // config.json 在却读不出来(坏了、没有备份可恢复)= 不知道用户关没关 → 按关(读失败 ≠ 缺省)
    writeFileSync(join(home, 'config.json'), '{"specialAgents": {"memory": {"remember": fal');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(memoryUse()).toEqual({ remember: false, pastSessions: false, dailyTidy: false });
    warn.mockRestore();
    configureTangu({ host: {} as any, brain: {} as any, billing: {} as any, profile: createAiStudioProfile({ sandboxMode: 'none' }) });
    expect(memoryUse()).toEqual({ remember: true, pastSessions: true, dailyTidy: true });
  }));
  it('memory 段缺失(还没迁移)时跟随史官;静态缺省 = 关', () => {
    expect(normalizeConfig(undefined).memory).toEqual(SPECIAL_AGENTS_DEFAULTS.memory);
    expect(normalizeConfig({ historian: { enabled: true, everyRounds: 7 } }).memory).toMatchObject({ fillIn: true, summary: true, autoTitle: true, titleFollows: false, everyRounds: 7 });
    expect(normalizeConfig({ memory: { everyRounds: 0 } }).memory.everyRounds).toBe(1);
    expect(normalizeConfig({ memory: { everyRounds: 99 } }).memory.everyRounds).toBe(20);
  });

  it('config.json 坏了不抛、不改写，引擎照常起（下次启动重试）', () => isolated((home) => {
    writeFileSync(join(home, 'config.json'), '{ broken');
    expect(applySpecialAgentEnableMigration().muse.enabled).toBe(false);
    expect(readFileSync(join(home, 'config.json'), 'utf8')).toBe('{ broken');
  }));
});

describe('isWithinActiveHours', () => {
  const base = SPECIAL_AGENTS_DEFAULTS.muse;
  const withHours = (start: number, end: number): MuseConfig => ({ ...base, activeHours: { start, end } });
  it('null → always active', () => {
    expect(isWithinActiveHours(base, 3)).toBe(true);
  });
  it('normal range', () => {
    const c = withHours(9, 18);
    expect(isWithinActiveHours(c, 8)).toBe(false);
    expect(isWithinActiveHours(c, 9)).toBe(true);
    expect(isWithinActiveHours(c, 17)).toBe(true);
    expect(isWithinActiveHours(c, 18)).toBe(false);
  });
  it('overnight range (22→6)', () => {
    const c = withHours(22, 6);
    expect(isWithinActiveHours(c, 23)).toBe(true);
    expect(isWithinActiveHours(c, 2)).toBe(true);
    expect(isWithinActiveHours(c, 6)).toBe(false);
    expect(isWithinActiveHours(c, 12)).toBe(false);
  });
  it('start===end → all day', () => {
    expect(isWithinActiveHours(withHours(5, 5), 5)).toBe(true);
    expect(isWithinActiveHours(withHours(5, 5), 20)).toBe(true);
  });
});

describe('buildTodoDedupHint (Muse 去重提示)', () => {
  it('空清单 / 全空白标题 → 空串(不注入噪声)', () => {
    expect(buildTodoDedupHint([])).toBe('');
    expect(buildTodoDedupHint([{ title: '  ', status: 'pending' }])).toBe('');
  });
  it('pending 列入「请勿重复」, done/dismissed 列入「不要再提」', () => {
    const h = buildTodoDedupHint([
      { title: '给 muse 加单测', status: 'pending' },
      { title: '重构 X', status: 'dismissed' },
      { title: '写发布说明', status: 'done' },
    ]);
    expect(h).toContain('给 muse 加单测');
    expect(h).toMatch(/do not resubmit/);
    expect(h).toContain('重构 X');
    expect(h).toContain('写发布说明');
    expect(h).toMatch(/dismissed/);
  });
  it('忽略空白标题，单项不产生分隔符', () => {
    const h = buildTodoDedupHint([
      { title: '真待办', status: 'pending' },
      { title: '   ', status: 'pending' },
    ]);
    expect(h).toContain('真待办');
    expect(h.match(/; /g) || []).toHaveLength(0);
  });
});

describe('isRoundDue (Historian)', () => {
  it('first round honors firstRoundTrigger', () => {
    expect(isRoundDue(1, 3, true)).toBe(true);
    expect(isRoundDue(1, 3, false)).toBe(false);
  });
  it('every-N triggering', () => {
    expect(isRoundDue(3, 3, false)).toBe(true);
    expect(isRoundDue(6, 3, false)).toBe(true);
    expect(isRoundDue(4, 3, false)).toBe(false);
  });
  it('roundN < 1 never triggers', () => {
    expect(isRoundDue(0, 3, true)).toBe(false);
  });
});
