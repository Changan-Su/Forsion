/**
 * 插件规则的「用户改过的不盖」(edited)与插件 ensure 的回归(随包自动化模板第 1 步)。
 * 落盘走真 TANGU_HOME:upsertTrigger 是整文件读-改-写,mock 掉就等于不测。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { constants, promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import type { MuseTrigger, ValidatedTrigger, TriggerInput } from './museTriggers.js';

let home = '';
beforeAll(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'tangu-edited-'));
  process.env.TANGU_HOME = home;
  await import('./museTriggers.js'); // 冷加载在慢机器上会吃掉第一个用例的 5s
}, 60_000);
afterAll(async () => {
  await fs.rm(home, { recursive: true, force: true });
  delete process.env.TANGU_HOME;
});
beforeEach(async () => { await fs.rm(path.join(home, 'agents'), { recursive: true, force: true }); });

const mod = () => import('./museTriggers.js');
async function seedRaw(text: string | Buffer): Promise<void> {
  const { triggersFile } = await mod();
  await fs.mkdir(path.dirname(triggersFile()), { recursive: true });
  await fs.writeFile(triggersFile(), text, 'utf8');
}
const seed = (list: MuseTrigger[]) => seedRaw(JSON.stringify(list, null, 2));
async function rawFile(): Promise<string> {
  const { triggersFile } = await mod();
  return fs.readFile(triggersFile(), 'utf8');
}
async function read(id: string): Promise<MuseTrigger | undefined> {
  return JSON.parse(await rawFile()).find((t: MuseTrigger) => t.id === id);
}

const ID = 'plugin:demo-shop:restock';
const base = (over: Partial<MuseTrigger> = {}): MuseTrigger => ({
  id: ID, desc: 'Restock reminder', cond: { type: 'every', interval: '1h' },
  cooldownHours: 0, lastFiredAt: null, enabled: true, createdAt: '2026-08-01T00:00:00.000Z',
  actions: [{ type: 'notify', title: 'Low stock' }], ...over,
});
const payload = (over: Partial<ValidatedTrigger> = {}): ValidatedTrigger => ({
  desc: 'Restock reminder', cond: { type: 'every', interval: '1h' }, prompt: undefined,
  cooldownHours: 0, agentSlug: undefined, enabled: true, actions: [{ type: 'notify', title: 'Low stock' }], ...over,
});

/** 一个月后的本地 "YYYY-MM-DD HH:mm"(at 只收一年内)。 */
function inAMonth(): string {
  const d = new Date(Date.now() + 30 * 86_400_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} 09:00`;
}

/** 桌面面板拨开关 / 插件停用逐条关的真实形状:triggerToUpsert(列表那份)→ validateTriggerInput。 */
function toggleInput(t: MuseTrigger, enabled: boolean): TriggerInput {
  const c = t.cond as any;
  return {
    id: t.id, desc: t.desc, cond_type: c.type, params: 'params' in c ? c.params : undefined, only: t.only, max_per_day: t.maxPerDay,
    path: c.type === 'file_chars_gte' || c.type === 'db_changed' ? c.path : undefined,
    n: c.type === 'file_chars_gte' ? c.n : undefined, match: c.type === 'event_seen' ? c.match : undefined,
    ...(c.timeZone ? { time_zone: c.timeZone } : {}),
    time: c.type === 'daily_at' ? c.time : undefined, datetime: c.type === 'at' ? c.datetime : undefined,
    interval: c.type === 'every' ? c.interval : undefined, event: c.type === 'db_changed' ? c.event : undefined,
    vault: c.type === 'db_changed' ? c.vault : undefined, column_id: c.type === 'db_changed' ? c.columnId : undefined,
    column_ids: c.type === 'db_changed' && c.columnIds?.length ? c.columnIds : undefined,
    equals: c.type === 'db_changed' ? c.equals : undefined, where: c.type === 'db_changed' && c.where?.length ? c.where : undefined,
    prompt: t.prompt, cooldown_hours: t.cooldownHours ?? undefined, agent_slug: t.agentSlug, enabled,
    actions: t.actions?.length ? t.actions : null,
  };
}

describe('edited:用户改过插件规则的内容才记', () => {
  it('actor=user 改内容 → edited;再改回来也不撤(改过就是改过)', async () => {
    const { upsertTrigger } = await mod();
    await seed([base()]);
    await upsertTrigger(payload({ desc: 'My own wording' }), ID, { actor: 'user' });
    expect((await read(ID))!.edited).toBe(true);
  });

  it('缺 actor(老客户端)改内容同样算用户改', async () => {
    const { upsertTrigger } = await mod();
    await seed([base()]);
    await upsertTrigger(payload({ cooldownHours: 2 }), ID, {});
    expect((await read(ID))!.edited).toBe(true);
  });

  it('★ 只翻开关(面板 / 插件停用逐条关的整量往返)不算改:db_changed + where + column_ids、plugin: cond + params、tool_call 链', async () => {
    const { upsertTrigger, validateTriggerInput } = await mod();
    // 落盘形状用真校验 + 真 upsert 造出来(手写的「存量形状」和真实归一不一样,测不出往返漂移)。
    const inputs: TriggerInput[] = [
      { desc: 'Stock watch', cond_type: 'db_changed', path: 'Shop/Stock.db', event: 'cell_changed', vault: '/vault', column_ids: ['c2', 'c1'], where: [{ column: 'qty', op: 'notempty' }], actions: [{ type: 'notify', title: 'x {{row.name}}' }] },
      { desc: 'Sold', cond_type: 'plugin:demo-shop:sold', params: { room: 'a' }, actions: [{ type: 'remind', title: 'hi' }] },
      { desc: 'Restock', cond_type: 'every', interval: '1h', actions: [{ type: 'tool_call', tool: 'demo_restock', args: { qty: 3 } }] },
      { desc: 'Daily', cond_type: 'daily_at', time: '09:00', prompt: 'look', only: { weekdays: [5, 1] }, max_per_day: 2, actions: [{ type: 'notify', title: 'n', body: 'b' }] },
      // 缺省冷却 / 时区 / 单列 + equals / 指定 agent / 事件 / 字数 / 定时:往返时这些归一值也要和落盘一致
      { desc: 'Morning', cond_type: 'daily_at', time: '08:30', time_zone: 'Asia/Shanghai', prompt: 'brief' },
      { desc: 'Paid', cond_type: 'db_changed', path: 'Shop/Orders.db', event: 'cell_changed', vault: '/vault', column_id: 'c3', equals: 'paid', actions: [{ type: 'notify', title: 'paid' }] },
      { desc: 'Helper', cond_type: 'every', interval: '1d', agent_slug: 'helper', prompt: 'check in' },
      { desc: 'Run', cond_type: 'every', interval: '1d', actions: [{ type: 'agent_run', agentSlug: 'helper', prompt: 'sum up' }] },
      { desc: 'Seen', cond_type: 'event_seen', match: 'build ok', prompt: 'react' },
      { desc: 'Long', cond_type: 'file_chars_gte', path: 'Notes/a.md', n: 500, prompt: 'review' },
      { desc: 'Once', cond_type: 'at', datetime: inAMonth(), actions: [{ type: 'notify', title: 'once' }] },
    ];
    for (const input of inputs) {
      await seed([]);
      const created = validateTriggerInput({ ...input, enabled: true }, { allowToolCall: true, vaultPath: '/vault' });
      expect(created.ok, JSON.stringify(created)).toBe(true);
      if (!created.ok) continue;
      expect((await upsertTrigger(created.value, ID, { allowPluginCreate: true, actor: 'plugin-ensure' })).ok).toBe(true);
      for (const on of [false, true]) {
        const cur = (await read(ID))!;
        const v = validateTriggerInput(toggleInput(cur, on), { allowToolCall: true, vaultPath: '/vault' });
        expect(v.ok, JSON.stringify(v)).toBe(true);
        if (!v.ok) continue;
        const r = await upsertTrigger(v.value, ID, { actor: on ? 'user' : undefined });
        expect(r.ok).toBe(true);
      }
      const after = (await read(ID))!;
      expect(after.edited, String(input.cond_type)).toBeUndefined();
      expect(after.enabled).toBe(true);
    }
  });

  it('非插件规则改内容不记 edited', async () => {
    const { upsertTrigger } = await mod();
    await seed([base({ id: 'w-abc123' })]);
    await upsertTrigger(payload({ desc: 'changed' }), 'w-abc123', { actor: 'user' });
    expect((await read('w-abc123'))!.edited).toBeUndefined();
  });

  it('引擎插件 SDK 自己存(pluginSave)不算用户改', async () => {
    const { upsertTrigger } = await mod();
    await seed([base()]);
    await upsertTrigger(payload({ desc: 'plugin wording v2' }), ID, { actor: 'user', pluginSave: true, allowPluginCreate: true });
    const cur = (await read(ID))!;
    expect([cur.desc, cur.edited]).toEqual(['plugin wording v2', undefined]);
  });
});

describe('插件 ensure 遇到 edited / 模板实例:内容一项不写回', () => {
  it('★ edited:内容、触发状态、游标基准都不动;停用簿记照旧(没人认领的停用照样开回来)', async () => {
    const { upsertTrigger } = await mod();
    const mine = base({ desc: 'My wording', cond: { type: 'every', interval: '2h' }, edited: true, enabled: false, lastFiredAt: '2026-08-02T00:00:00.000Z' });
    await seed([mine]);
    await upsertTrigger(payload({ desc: 'Plugin wording' }), ID, { allowPluginCreate: true, actor: 'plugin-ensure' });
    const cur = (await read(ID))!;
    expect([cur.desc, (cur.cond as any).interval, cur.createdAt, cur.lastFiredAt, cur.edited]).toEqual(['My wording', '2h', mine.createdAt, mine.lastFiredAt, true]);
    expect(cur.enabled).toBe(true);
  });

  it('edited + disabledBy=user:enabled 也不动(blockedEnable 原样)', async () => {
    const { upsertTrigger } = await mod();
    await seed([base({ edited: true, enabled: false, disabledBy: 'user' })]);
    await upsertTrigger(payload(), ID, { allowPluginCreate: true, actor: 'plugin-ensure' });
    expect([(await read(ID))!.enabled, (await read(ID))!.disabledBy]).toEqual([false, 'user']);
  });

  it('★ 评审 11:模板实例(有 origin,plugin: 或 w- id)插件代码的 ensure / SDK save / SDK remove 一律明确报错,文件不动', async () => {
    const { upsertTrigger, removeTrigger, TEMPLATE_RULE_LOCKED } = await mod();
    const origin = { kind: 'plugin-template' as const, plugin: 'demo-shop', key: 'restock', rev: 'aaaaaaaaaaaa' };
    await seed([base({ desc: 'From template', origin }), base({ id: 'w-tpl001', desc: 'Reviewed', origin: { ...origin, key: 'ask' } })]);
    const before = await rawFile();
    for (const id of [ID, 'w-tpl001']) {
      const ensured = await upsertTrigger(payload({ desc: 'Plugin code wording' }), id, { allowPluginCreate: true, actor: 'plugin-ensure' });
      expect(!ensured.ok && ensured.error, id).toBe(TEMPLATE_RULE_LOCKED);
      const saved = await upsertTrigger(payload({ desc: 'Plugin code wording' }), id, { allowPluginCreate: true, actor: 'user', pluginSave: true });
      expect(!saved.ok && saved.error, id).toBe(TEMPLATE_RULE_LOCKED);
    }
    // ctx.automation.remove 就是 removeTrigger(id, { refuseTemplate: true })
    await expect(removeTrigger(ID, { refuseTemplate: true })).rejects.toThrow(TEMPLATE_RULE_LOCKED);
    expect(await rawFile()).toBe(before);
    // 用户自己删照样能删
    expect(await removeTrigger(ID)).toBe(true);
  });

  it('★ 不变量 4:没 edited 的插件规则,ensure 行为与改动前一致(内容跟着插件升级,cond 变了重置触发状态)', async () => {
    const { upsertTrigger } = await mod();
    await seed([base({ lastFiredAt: '2026-08-02T00:00:00.000Z' })]);
    await upsertTrigger(payload({ desc: 'v2', cond: { type: 'every', interval: '3h' } }), ID, { allowPluginCreate: true, actor: 'plugin-ensure' });
    const cur = (await read(ID))!;
    expect([cur.desc, (cur.cond as any).interval, cur.lastFiredAt, cur.edited]).toEqual(['v2', '3h', null, undefined]);
    expect(cur.createdAt).not.toBe('2026-08-01T00:00:00.000Z');
  });
});

describe('不变量 3:老规则读写后字节上不多出字段', () => {
  it('启停、ensure 重放、触发写回都不往老规则上加 origin / edited', async () => {
    const { upsertTrigger, markTriggersFired } = await mod();
    await seed([base(), base({ id: 'w-plain1' })]);
    await upsertTrigger(payload({ enabled: false }), ID, { actor: 'user' });
    await upsertTrigger(payload(), ID, { allowPluginCreate: true, actor: 'plugin-ensure' });
    await upsertTrigger(payload({ enabled: false }), 'w-plain1', { actor: 'user' });
    await markTriggersFired([ID, 'w-plain1']);
    const text = await rawFile();
    expect(text).not.toMatch(/"origin"|"edited"/);
  });
});

describe('Muse 规则文件读取与保存', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });
  const copies = async (file: string) => (await fs.readdir(path.dirname(file)))
    .filter((name) => name.startsWith(path.basename(file) + '.bad-'));
  const brokenDescription = () => {
    const raw = Buffer.from(JSON.stringify([base(), base({ id: 'w-other', desc: 'Notes', agentSlug: 'work', actions: undefined })]));
    raw[raw.indexOf('Notes') + 1] = 0xff;
    return raw;
  };

  it('缺文件时读到空列表，有效的空数组允许新建规则', async () => {
    const { loadTriggers, upsertTrigger } = await mod();
    expect(await loadTriggers()).toEqual([]);
    expect(await upsertTrigger(payload())).toMatchObject({ ok: true, created: true });
    await seed([]);
    expect(await loadTriggers()).toEqual([]);
    expect(await upsertTrigger(payload(), undefined, { actor: 'user' })).toMatchObject({ ok: true, created: true });
    expect(await loadTriggers()).toHaveLength(1);
    expect(console.warn).not.toHaveBeenCalled();
  });

  for (const [label, text] of [['截断', '[{"id":"work"'], ['零字节', ''], ['不是数组', '{}']] as const) {
    it(`${label}时报告读取失败，重复读取仍拒绝写回且只留一份副本`, async () => {
      const { loadTriggers, peekTriggers, triggersFile, upsertTrigger } = await mod();
      await seedRaw(text);
      const file = triggersFile();
      expect(await peekTriggers()).toBeUndefined();
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('unknown'));
      expect(await copies(file)).toEqual([]);
      await expect(loadTriggers()).rejects.toThrow('Automation rules file is unreadable');
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('triggers.json'));
      await expect(upsertTrigger(payload(), ID, { actor: 'plugin-ensure', allowPluginCreate: true })).rejects.toThrow();
      await expect(loadTriggers()).rejects.toThrow();
      expect(await rawFile()).toBe(text);
      const backups = await copies(file);
      expect(backups).toHaveLength(1);
      expect(await fs.readFile(path.join(path.dirname(file), backups[0]), 'utf8')).toBe(text);
    });
  }

  it('描述中的非法 UTF-8 阻止编辑另一条规则和标记触发，留底与原件逐字节相同', async () => {
    const { loadTriggers, peekTriggers, markTriggersFired, upsertTrigger, triggersFile } = await mod();
    const raw = brokenDescription();
    expect(JSON.parse(raw.toString('utf8'))[1].desc).toBe('N\uFFFDtes');
    const file = triggersFile();
    await seedRaw(raw);
    expect(await peekTriggers()).toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('unknown'));
    expect(await copies(file)).toEqual([]);
    await expect(upsertTrigger(payload({ desc: 'Updated' }), ID, { actor: 'user' })).rejects.toThrow();
    await expect(markTriggersFired([ID])).rejects.toThrow();
    await expect(loadTriggers()).rejects.toThrow(/^Automation rules file is unreadable$/);
    expect(await fs.readFile(file)).toEqual(raw);
    const [backup] = await copies(file);
    expect(await fs.readFile(path.join(path.dirname(file), backup))).toEqual(raw);
  });

  it('解析错误不向只读查询、普通读取和日志暴露规则内容', async () => {
    const { loadTriggers, loadTriggersStrict, triggersFile } = await mod();
    await seedRaw('["Notes",x]');
    await expect(loadTriggersStrict()).rejects.toThrow(/^Automation rules file is unreadable$/);
    expect(await copies(triggersFile())).toEqual([]);
    await expect(loadTriggers()).rejects.toThrow(/^Automation rules file is unreadable$/);
    expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).not.toContain('Notes');
  });

  for (const [label, invalid] of [
    ['标识符为空', { id: '' }],
    ['描述为对象', { desc: {} }],
    ['冷却时间为字符串', { cooldownHours: '0' }],
    ['创建时间缺失', { createdAt: undefined }],
    ['上次触发时间为布尔值', { lastFiredAt: false }],
    ['启停为字符串', { enabled: 'false' }],
    ['观察状态为数字', { observe: 0 }],
    ['条件类型为数组', { cond: { type: ['every'] } }],
    ['动作链为对象', { actions: {} }],
    ['动作链为空', { actions: [] }],
    ['动作缺少类型', { actions: [{}] }],
    ['动作类型为数字', { actions: [{ type: 1 }] }],
  ] as const) {
    it(`${label}时整份拒读，不能修改其他规则`, async () => {
      const { loadTriggersStrict, markTriggersFired } = await mod();
      const text = JSON.stringify([base(), { ...base({ id: 'w-other' }), ...invalid }]);
      await seedRaw(text);
      await expect(loadTriggersStrict()).rejects.toThrow('Automation rules file is unreadable');
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('unknown'));
      await expect(markTriggersFired([ID])).rejects.toThrow('Automation rules file is unreadable');
      expect(await rawFile()).toBe(text);
      expect(await copies((await mod()).triggersFile())).toHaveLength(1);
    });
  }

  it('老规则可省略观察和动作，未加载的插件触发源保留原样', async () => {
    const { loadTriggersStrict, markTriggersFired } = await mod();
    const old = base({ id: 'w-old', actions: undefined, cond: { type: 'daily_at', time: '08:30' } });
    const plugin = base({ cond: { type: 'plugin:demo:changed', params: {} } });
    await seed([old, plugin]);
    await markTriggersFired([ID]);
    const [stored, changed] = await loadTriggersStrict();
    expect(stored).toStrictEqual(JSON.parse(JSON.stringify(old)));
    expect(changed.cond).toEqual(plugin.cond);
  });

  it('夹有坏条目时拒绝保存，原件修好后按版本重试并保留其他规则', async () => {
    const { upsertTrigger, markTriggersFired, loadTriggers, triggerRev } = await mod();
    const opened = base({ id: 'w-open' });
    const edit = () => upsertTrigger(payload({ desc: 'Updated' }), opened.id, { actor: 'user', expectedRev: triggerRev(opened) });
    const text = JSON.stringify([opened, { id: 'w-other' }]);
    await seedRaw(text);
    await expect(edit()).rejects.toThrow();
    await expect(markTriggersFired([opened.id])).rejects.toThrow();
    expect(await rawFile()).toBe(text);
    const other = base({ id: 'w-other', enabled: false });
    await seed([opened, other]);
    expect(await edit()).toMatchObject({ ok: true, created: false });
    expect(await edit()).toMatchObject({ ok: false, error: 'trigger:conflict' });
    expect(await loadTriggers()).toEqual([expect.objectContaining({ desc: 'Updated' }), other]);
  });

  it('按指定范围改 Agent 引用时也不能把非法字节替换后写回', async () => {
    const { prepareReferenceMove } = await import('../agents/agentRename.js');
    const { triggersFile } = await mod();
    const raw = brokenDescription();
    await seedRaw(raw);
    const apply = await prepareReferenceMove('work', 'notes', {
      sessions: [], chat_messages: [], pending_approvals: [], inbox_messages: [], teams: [], channels: [],
      triggers: ['w-other'], defaultAgent: false, ordered: false,
    });
    expect(await apply()).toEqual([expect.stringContaining('automation')]);
    expect(await fs.readFile(triggersFile())).toEqual(raw);
    expect(await copies(triggersFile())).toEqual([]);
  });

  it('卸载时重新读取规则，读不出就不移走本机文件', async () => {
    const { uninstallAgent } = await import('./agentUninstall.js');
    const trash = vi.spyOn(await import('../agents/agentRegistry.js'), 'trashAgent').mockResolvedValue({ ok: false });
    const text = JSON.stringify([base(), { id: 'w-other' }]);
    await seedRaw(text);
    await expect(uninstallAgent('local', 'test', 'work')).rejects.toThrow('Automation rules file is unreadable');
    expect(trash).not.toHaveBeenCalled();
    expect(await rawFile()).toBe(text);
  });

  it('读取出错保留原错误，不把可读性未知的文件当成坏数据备份', async () => {
    const { loadTriggers, triggersFile, triggerRev, upsertTrigger } = await mod();
    const opened = base({ id: 'w-open' });
    await seed([opened, base()]);
    const edit = () => upsertTrigger(payload({ desc: 'Updated' }), opened.id, { actor: 'user', expectedRev: triggerRev(opened) });
    const error = Object.assign(new Error('Read failed'), { code: 'EIO' });
    vi.spyOn(fs, 'readFile').mockRejectedValueOnce(error);
    await expect(edit()).rejects.toBe(error);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('triggers.json'));
    expect(await copies(triggersFile())).toEqual([]);
    expect(await loadTriggers()).toEqual([opened, base()]);
    expect(await edit()).toMatchObject({ ok: true, created: false });
    expect(await loadTriggers()).toEqual([{ ...opened, desc: 'Updated' }, base()]);
  });

  it('副本写到一半失败也不会发布，重试能留存完整内容', async () => {
    const { upsertTrigger, triggersFile } = await mod();
    const text = '["Notes"';
    const file = triggersFile();
    await seedRaw(text);
    const write = fs.writeFile;
    vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (dest) => {
      await write(dest, text.slice(0, 2));
      throw Object.assign(new Error('Write failed'), { code: 'ENOSPC' });
    });
    await expect(upsertTrigger(payload())).rejects.toThrow('Automation rules file is unreadable');
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('back up'));
    expect(await fs.readdir(path.dirname(file))).toEqual([path.basename(file)]);
    await expect(upsertTrigger(payload())).rejects.toThrow('Automation rules file is unreadable');
    const [copy] = await copies(file);
    expect(await fs.readFile(path.join(path.dirname(file), copy), 'utf8')).toBe(text);
    expect(await rawFile()).toBe(text);
  });

  it('同名副本只有前半截时另存完整内容，并发重试只增加一份', async () => {
    const { loadTriggers, triggersFile } = await mod();
    const text = '["Notes"';
    const file = triggersFile();
    await seedRaw(text);
    await expect(loadTriggers()).rejects.toThrow();
    const [copy] = await copies(file);
    await fs.writeFile(path.join(path.dirname(file), copy), text.slice(0, 2));
    await Promise.all([loadTriggers(), loadTriggers()].map((read) => expect(read).rejects.toThrow()));
    await expect(loadTriggers()).rejects.toThrow();
    const saved = await Promise.all((await copies(file)).map((name) => fs.readFile(path.join(path.dirname(file), name), 'utf8')));
    expect(saved.sort()).toEqual([text.slice(0, 2), text]);
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining('back up'));
    expect(await rawFile()).toBe(text);
  });

  it('发布副本时遇到同名同长度的不同内容，不覆盖也不误认留底成功', async () => {
    const { loadTriggers, triggersFile } = await mod();
    const text = '["Notes"';
    const file = triggersFile();
    await seedRaw(text);
    const link = fs.link;
    vi.spyOn(fs, 'link').mockImplementationOnce(async (tmp, dest) => {
      await fs.writeFile(dest, '["Other"', { flag: 'wx' });
      await link(tmp, dest);
    });
    await expect(loadTriggers()).rejects.toThrow('Automation rules file is unreadable');
    await Promise.all([loadTriggers(), loadTriggers()].map((read) => expect(read).rejects.toThrow()));
    const saved = await Promise.all((await copies(file)).map((name) => fs.readFile(path.join(path.dirname(file), name), 'utf8')));
    expect(saved.sort()).toEqual([text, '["Other"']);
    expect(await rawFile()).toBe(text);
  });

  for (const stage of ['检查后', '发布时']) for (const kind of ['fifo', 'symlink']) {
    it.skipIf(process.platform === 'win32')(`${stage}出现同名 ${kind}，跳过该目标并释放排队的保存`, async () => {
      const { triggersFile, upsertTrigger, loadTriggers } = await mod();
      const file = triggersFile();
      const damaged = '["Notes"';
      await seedRaw(damaged);
      const other = path.join(home, 'Work');
      if (stage === '检查后') await expect(loadTriggers()).rejects.toThrow('Automation rules file is unreadable');
      else await fs.writeFile(other, damaged);
      let collision = '';
      const { link, lstat, open, readFile } = fs;
      const unsafe = vi.fn();
      // 即使实现退回阻塞读取，测试进程也不能留下等写端的线程。
      vi.spyOn(fs, 'readFile').mockImplementation(async (src, options) => {
        if (collision && src === collision) { unsafe(); throw new Error('unsafe path read'); }
        return readFile(src, options);
      });
      vi.spyOn(fs, 'open').mockImplementation(async (src, flags, mode) => {
        const required = constants.O_NONBLOCK | constants.O_NOFOLLOW;
        if (collision && src === collision && (typeof flags !== 'number' || (flags & required) !== required)) {
          unsafe();
          throw new Error('unsafe open');
        }
        return open(src, flags, mode);
      });
      const collide = async (dest: string) => {
        collision = dest;
        if (kind === 'fifo') execFileSync('mkfifo', [collision]);
        else await fs.symlink(other, collision);
        await seed([]);
      };
      if (stage === '检查后') {
        vi.spyOn(fs, 'lstat').mockImplementationOnce(async (src) => {
          const info = await lstat(src);
          await fs.rename(src, other);
          await collide(String(src));
          return info;
        });
      } else {
        vi.spyOn(fs, 'link').mockImplementationOnce(async (tmp, dest) => {
          await collide(String(dest));
          return link(tmp, dest);
        });
      }
      const first = upsertTrigger(payload());
      const next = upsertTrigger(payload({ desc: 'Saved' }));
      await expect(first).rejects.toThrow('Automation rules file is unreadable');
      await expect(next).resolves.toMatchObject({ ok: true, created: true });
      expect(unsafe).not.toHaveBeenCalled();
      expect((await fs.lstat(collision))[kind === 'fifo' ? 'isFIFO' : 'isSymbolicLink']()).toBe(true);
      expect(await fs.readFile(other, 'utf8')).toBe(damaged);
      expect(await fs.readFile(collision + '.complete', 'utf8')).toBe(damaged);
      expect(await loadTriggers()).toMatchObject([{ desc: 'Saved' }]);
      expect(await copies(file)).toHaveLength(2);
    });
  }

  it('多账号读取仍拒绝坏文件，既不改名也不另存副本', async () => {
    vi.stubEnv('TANGU_MULTI_ACCOUNT', '1');
    vi.resetModules();
    try {
      const { runWithAccount } = await import('../core/accountScope.js');
      const { loadTriggers, triggersFile, upsertTrigger } = await mod();
      await runWithAccount('work', async () => {
        for (const text of ['["Notes",x]', '[null]', '', '[', '{}', brokenDescription(), JSON.stringify([base(), { ...base({ id: 'w-other' }), enabled: 'false' }])]) {
          await seedRaw(text);
          await expect(loadTriggers()).rejects.toThrow(/^Invalid rule storage$/);
          await expect(upsertTrigger(payload())).rejects.toThrow(/^Invalid rule storage$/);
          expect(await fs.readFile(triggersFile())).toEqual(Buffer.from(text));
          expect(await copies(triggersFile())).toEqual([]);
        }
        expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).not.toContain('Notes');
      });
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe('不变量 1:规则文件读不出来,带 origin 的路径都不写', () => {
  const origin = { kind: 'plugin-template' as const, plugin: 'demo-shop', key: 'restock', rev: 'aaaaaaaaaaaa' };
  for (const [label, text] of [['坏 JSON', '{"oops'], ['不是数组', '{"a":1}'], ['零字节', ''], ['条目坏了', '[{"id":1}]']] as const) {
    it(`${label}:upsert(origin) 与 rewriteTemplateInstances 都抛错,文件原样、不改名`, async () => {
      const { upsertTrigger, rewriteTemplateInstances, triggersFile } = await mod();
      await seedRaw(text);
      await expect(upsertTrigger(payload(), ID, { allowPluginCreate: true, actor: 'user', origin, createOnly: true })).rejects.toThrow();
      await expect(rewriteTemplateInstances(() => { throw new Error('must not be called'); })).rejects.toThrow();
      expect(await fs.readFile(triggersFile(), 'utf8')).toBe(text);
      expect((await fs.readdir(path.dirname(triggersFile()))).filter((n) => n.includes('.bad-'))).toEqual([]);
    });
  }
});

describe('带 origin 新建', () => {
  const origin = { kind: 'plugin-template' as const, plugin: 'demo-shop', key: 'restock', rev: 'aaaaaaaaaaaa', params: { min: 20 } };
  it('id 被插件代码 ensure 的规则(没有 origin)占着 → 拒绝,不写', async () => {
    const { upsertTrigger } = await mod();
    await seed([base()]);
    const before = await rawFile();
    const r = await upsertTrigger(payload(), ID, { allowPluginCreate: true, actor: 'user', origin, createOnly: true });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/already used by a rule the plugin's code creates/);
    expect(await rawFile()).toBe(before);
  });

  it('已有实例 + createOnly → instance-exists;没有 → 建出来带 origin,createEdited 记 edited', async () => {
    const { upsertTrigger } = await mod();
    await seed([]);
    const r1 = await upsertTrigger(payload(), ID, { allowPluginCreate: true, actor: 'user', origin, createOnly: true, createEdited: true });
    expect(r1.ok && r1.created).toBe(true);
    expect((await read(ID))!.origin).toEqual(origin);
    expect((await read(ID))!.edited).toBe(true);
    const r2 = await upsertTrigger(payload(), ID, { allowPluginCreate: true, actor: 'user', origin, createOnly: true });
    expect(!r2.ok && r2.error).toBe('instance-exists');
  });

  it('不变量 6:50 条上限照样挡模板实例', async () => {
    const { upsertTrigger, MAX_TRIGGERS } = await mod();
    await seed(Array.from({ length: MAX_TRIGGERS }, (_, i) => base({ id: `w-${String(i).padStart(6, '0')}` })));
    const r = await upsertTrigger(payload(), ID, { allowPluginCreate: true, actor: 'user', origin, createOnly: true });
    expect(!r.ok && r.error).toMatch(/上限/);
  });

  it('★ 一份模板只一条实例:要人看过那条路新建的 w- 规则,同模板再建 → instance-exists', async () => {
    const { upsertTrigger } = await mod();
    await seed([]);
    const r1 = await upsertTrigger(payload(), undefined, { actor: 'user', origin });
    expect(r1.ok && r1.trigger.id).toMatch(/^w-/);
    expect(r1.ok && r1.trigger.origin).toEqual(origin);
    const r2 = await upsertTrigger(payload(), undefined, { actor: 'user', origin });
    expect(!r2.ok && r2.error).toBe('instance-exists');
    expect(JSON.parse(await rawFile())).toHaveLength(1);
  });
});

describe('带 origin 更新(评审第一节:换成新版的提交)', () => {
  const origin = { kind: 'plugin-template' as const, plugin: 'demo-shop', key: 'ask', rev: 'aaaaaaaaaaaa', params: { min: 1 }, vault: '/vault-a' };
  it('同一份模板:rev / params 跟上、库沿用原来的、edited 清掉;另一份模板 / 没 origin 的规则 → 拒绝不写', async () => {
    const { upsertTrigger, triggerRev } = await mod();
    await seed([base({ id: 'w-tpl001', origin, edited: true }), base({ id: 'w-plain1' })]);
    const cur = (await read('w-tpl001'))!;
    const next = { ...origin, rev: 'bbbbbbbbbbbb', params: { min: 2 }, vault: '/vault-b' };
    const r = await upsertTrigger(payload({ desc: 'v2' }), 'w-tpl001', { actor: 'user', origin: next, expectedRev: triggerRev(cur) });
    expect(r.ok).toBe(true);
    const after = (await read('w-tpl001'))!;
    expect([after.desc, after.origin, after.edited]).toEqual(['v2', { ...next, vault: '/vault-a' }, undefined]);
    const before = await rawFile();
    const other = await upsertTrigger(payload({ desc: 'x' }), 'w-tpl001', { actor: 'user', origin: { ...next, key: 'other' } });
    expect(!other.ok && other.error).toMatch(/different template/);
    const plain = await upsertTrigger(payload({ desc: 'x' }), 'w-plain1', { actor: 'user', origin: next });
    expect(!plain.ok && plain.error).toMatch(/did not come from a plugin template/);
    expect(await rawFile()).toBe(before);
  });

  it('★ 带 expectedRev 的提交遇到规则已被删 → gone,不按 id 重建(插件 id 也一样)', async () => {
    const { upsertTrigger } = await mod();
    await seed([]);
    const r = await upsertTrigger(payload(), ID, { actor: 'user', allowPluginCreate: true, origin, expectedRev: 'cccccccccccc' });
    expect(!r.ok && [r.error, r.gone]).toEqual(['trigger:gone', true]);
    const w = await upsertTrigger(payload(), 'w-tpl001', { actor: 'user', allowPluginCreate: true, origin, expectedRev: 'cccccccccccc' });
    expect(w.ok).toBe(false); // w- id 本来就不会按 id 新建
    expect(await rawFile()).toBe('[]');
  });
});

describe('★ 评审 10:插件停用 / 启用只翻模板实例的开关', () => {
  const origin = (key: string) => ({ kind: 'plugin-template' as const, plugin: 'demo-shop', key, rev: 'aaaaaaaaaaaa' });
  it('pause 关掉开着的(含 w- id)、不记 disabledBy;resume 只开回没人认领的;别的插件和非模板规则不动;只翻开关', async () => {
    const { setTemplateInstancesEnabled } = await mod();
    await seed([
      base({ origin: origin('restock') }),
      base({ id: 'w-tpl001', desc: 'Reviewed', origin: origin('ask') }),
      base({ id: 'w-tpl002', desc: 'User off', enabled: false, disabledBy: 'user', origin: origin('daily') }),
      base({ id: 'w-tpl003', desc: 'Engine off', enabled: false, disabledReason: 'Loop guard', origin: origin('loop') }),
      base({ id: 'w-other', origin: { ...origin('x'), plugin: 'someone-else' } }),
      base({ id: 'plugin:demo-shop:code', desc: 'From code' }),
    ]);
    const snapshot = JSON.parse(await rawFile()) as MuseTrigger[];
    expect((await setTemplateInstancesEnabled('demo-shop', false)).sort()).toEqual([ID, 'w-tpl001']);
    let list = JSON.parse(await rawFile()) as MuseTrigger[];
    expect(list.map((t) => [t.id, t.enabled, t.disabledBy ?? null])).toEqual([
      [ID, false, null], ['w-tpl001', false, null], ['w-tpl002', false, 'user'], ['w-tpl003', false, null], ['w-other', true, null], ['plugin:demo-shop:code', true, null],
    ]);
    expect(await setTemplateInstancesEnabled('demo-shop', false)).toEqual([]);
    expect((await setTemplateInstancesEnabled('demo-shop', true)).sort()).toEqual([ID, 'w-tpl001']);
    list = JSON.parse(await rawFile()) as MuseTrigger[];
    // 除了开关,每条都和停用前逐字节一致(不整量重存)
    expect(list).toEqual(snapshot);
  });

  it('★ 返修 A:四种实例(插件停的 / 用户先关的 / 停用期间存成暂停的 / 引擎停的),resume 只开回第一种', async () => {
    const { setTemplateInstancesEnabled, upsertTrigger, pluginPausesFile } = await mod();
    await seed([
      base({ origin: origin('restock') }),
      base({ id: 'w-tpl002', desc: 'User off', enabled: false, disabledBy: 'user', origin: origin('daily') }),
      base({ id: 'w-tpl003', desc: 'Saved paused', origin: origin('ask') }),
      base({ id: 'w-tpl004', desc: 'Engine off', enabled: false, disabledBy: 'engine', disabledReason: 'Loop guard', origin: origin('loop') }),
    ]);
    expect((await setTemplateInstancesEnabled('demo-shop', false, 100)).sort()).toEqual([ID, 'w-tpl003']);
    expect(JSON.parse(await fs.readFile(pluginPausesFile(), 'utf8'))).toEqual([{ plugin: 'demo-shop', seq: 100, paused: true }]);
    // 停用期间用户在构建器里把 w-tpl003 存成暂停:不是插件停用 → 清 pausedByPlugin(用户接管)
    const saved = await upsertTrigger({ ...payload({ desc: 'Saved paused' }), enabled: false }, 'w-tpl003', { actor: 'user' });
    expect(saved.ok && saved.trigger.pausedByPlugin).toBeUndefined();
    expect(await setTemplateInstancesEnabled('demo-shop', true, 200)).toEqual([ID]);
    const list = JSON.parse(await rawFile()) as MuseTrigger[];
    expect(list.map((t) => [t.id, t.enabled, t.pausedByPlugin ?? null, t.disabledBy ?? null])).toEqual([
      [ID, true, null, null], ['w-tpl002', false, null, 'user'], ['w-tpl003', false, null, null], ['w-tpl004', false, null, 'engine'],
    ]);
  });

  it('★ 返修 A:旧 seq 抛 StalePluginSeq、两份文件都不写;同一 seq 重放照做;没有实例的插件规则文件字节不变', async () => {
    const { setTemplateInstancesEnabled, StalePluginSeq, pluginPausesFile } = await mod();
    await seed([base({ origin: origin('restock') }), base({ id: 'w-plain', desc: 'Mine' })]);
    const before = await rawFile();
    expect(await setTemplateInstancesEnabled('someone-else', false, 50)).toEqual([]);
    expect(await rawFile()).toBe(before);
    await setTemplateInstancesEnabled('demo-shop', false, 100);
    const [rules, ledgerText] = [await rawFile(), await fs.readFile(pluginPausesFile(), 'utf8')];
    await expect(setTemplateInstancesEnabled('demo-shop', true, 99)).rejects.toBeInstanceOf(StalePluginSeq);
    expect([await rawFile(), await fs.readFile(pluginPausesFile(), 'utf8')]).toEqual([rules, ledgerText]);
    expect(await setTemplateInstancesEnabled('demo-shop', false, 100)).toEqual([]);
    expect(await setTemplateInstancesEnabled('demo-shop', true, 100)).toEqual([ID]);
    expect(JSON.parse(await rawFile())).toEqual(JSON.parse(before));
  });

  it('★ 返修 A:暂停账读不出来 = 不知道 → 停用 / 启用 / 带 origin 的打开都抛错,两份文件原样', async () => {
    const { setTemplateInstancesEnabled, upsertTrigger, pluginPausesFile } = await mod();
    await seed([base({ origin: origin('restock'), enabled: false })]);
    await fs.writeFile(pluginPausesFile(), '[{"plugin":', 'utf8');
    const before = await rawFile();
    await expect(setTemplateInstancesEnabled('demo-shop', true, 5)).rejects.toThrow();
    await expect(upsertTrigger(payload(), ID, { actor: 'user' })).rejects.toThrow();
    expect([await rawFile(), await fs.readFile(pluginPausesFile(), 'utf8')]).toEqual([before, '[{"plugin":']);
  });

  it('规则文件读不出来 → 抛错,不写不改名', async () => {
    const { setTemplateInstancesEnabled, triggersFile } = await mod();
    await seedRaw('{"oops');
    await expect(setTemplateInstancesEnabled('demo-shop', false)).rejects.toThrow();
    expect(await rawFile()).toBe('{"oops');
    expect((await fs.readdir(path.dirname(triggersFile()))).filter((n) => n.includes('.bad-'))).toEqual([]);
  });
});
