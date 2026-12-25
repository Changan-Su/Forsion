/**
 * 作品卡收尾检查的纯判断:触发三条件(装载过 forsion-creations / 终稿没卡 / 不在造物项目里)与每一条排除项。
 * 负对照:把 creationCardNudgeNeeded 里任一排除项删掉,对应那条「不催」就红。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CREATION_CARD_CHECK, creationCardNudgeNeeded, followUpOutcome, hasCreationCard, inCreationFolder, loadedCreationsSkill, type CreationCardGate,
} from './creationCardCheck.js';

const F = '```';
const useSkill = (id: string) => ({ function: { name: 'use_skill', arguments: JSON.stringify({ skill_id: id }) } });
const ASK = '我按拓展方案做。请点下面的按钮创建项目。';
let home: string;
let gate: (over?: Partial<CreationCardGate>) => CreationCardGate;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tangu-ccc-'));
  mkdirSync(join(home, 'chat'), { recursive: true });
  gate = (over = {}) => ({
    calls: [useSkill('local:forsion-creations')], finalContent: ASK, cwd: join(home, 'chat'),
    channel: false, planMode: false, background: false, muse: false, automation: false, delegated: false, roomForFollowUp: true, home, ...over,
  });
});
afterEach(() => { try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ } });

describe('hasCreationCard:与桌面、台架同一组夹具(test/fixtures/creation-cards.json)', () => {
  const { cases } = JSON.parse(readFileSync(fileURLToPath(new URL('../../test/fixtures/creation-cards.json', import.meta.url)), 'utf8')) as { cases: Array<{ what: string; text: string; name: string | null }> };
  it.each(cases.map((c) => [c.what, c] as const))('%s', (_what, c) => {
    expect(hasCreationCard(c.text)).toBe(c.name !== null);
  });
});

describe('loadedCreationsSkill', () => {
  it('认 local: 前缀、不带前缀、别的来源前缀', () => {
    expect(loadedCreationsSkill([useSkill('local:forsion-creations')])).toBe(true);
    expect(loadedCreationsSkill([useSkill('forsion-creations')])).toBe(true);
    expect(loadedCreationsSkill([useSkill('builtin:forsion-creations')])).toBe(true);
  });
  it('别的技能、别的工具、坏参数都不算', () => {
    expect(loadedCreationsSkill([useSkill('local:forsion-plugin')])).toBe(false);
    expect(loadedCreationsSkill([useSkill('local:forsion-creations-extra')])).toBe(false);
    expect(loadedCreationsSkill([{ function: { name: 'read_file', arguments: '{"path":"skills/forsion-creations/SKILL.md"}' } }])).toBe(false);
    expect(loadedCreationsSkill([{ function: { name: 'use_skill', arguments: '{' } }, null, undefined])).toBe(false);
  });
});

describe('inCreationFolder', () => {
  it('托管根 ~/Forsion/Project 下的产物里算,托管根本身不算', () => {
    mkdirSync(join(home, 'Forsion', 'Project', '番茄钟', 'src'), { recursive: true });
    expect(inCreationFolder(join(home, 'Forsion', 'Project', '番茄钟'), home)).toBe(true);
    expect(inCreationFolder(join(home, 'Forsion', 'Project', '番茄钟', 'src'), home)).toBe(true);
    expect(inCreationFolder(join(home, 'Forsion', 'Project'), home)).toBe(false);
  });
  it('原地加入的文件夹:它或上级带造物身份文件(三处位置)', () => {
    for (const rel of ['.forsion-product.json', '.tangu/.forsion-product.json', '.forsion/.forsion-product.json']) {
      const dir = mkdtempSync(join(home, 'ext-'));
      mkdirSync(join(dir, rel, '..'), { recursive: true });
      writeFileSync(join(dir, rel), '{}');
      mkdirSync(join(dir, 'sub'), { recursive: true });
      expect(inCreationFolder(dir, home), rel).toBe(true);
      expect(inCreationFolder(join(dir, 'sub'), home), `${rel} 的子目录`).toBe(true);
    }
  });
  it('普通对话目录、相对路径、空值不算', () => {
    expect(inCreationFolder(join(home, 'chat'), home)).toBe(false);
    expect(inCreationFolder('Forsion/Project/x', home)).toBe(false);
    expect(inCreationFolder(undefined, home)).toBe(false);
  });
});

describe('creationCardNudgeNeeded', () => {
  it('装载了 creations、请点按钮却没有卡、不在造物里 → 催', () => {
    expect(creationCardNudgeNeeded(gate())).toBe(true);
  });
  it('围栏写成乱码(桌面不认)也催', () => {
    expect(creationCardNudgeNeeded(gate({ finalContent: `${ASK}：\u{4E680}forsion-creation\nname: 计数提醒\n` }))).toBe(true);
  });
  it('没装载 creations 不催', () => {
    expect(creationCardNudgeNeeded(gate({ calls: [useSkill('local:forsion-plugin')] }))).toBe(false);
  });
  it('终稿里已有桌面认得的卡不催(写在中间一段也算)', () => {
    expect(creationCardNudgeNeeded(gate({ finalContent: `${ASK}\n\n${F}forsion-creation\nname: 计数提醒\n${F}` }))).toBe(false);
    expect(creationCardNudgeNeeded(gate({ finalContent: `${F}forsion-creation\nname: 计数提醒\n${F}\n\n还差一步:${ASK}` }))).toBe(false);
  });
  it('已在造物项目里不催', () => {
    mkdirSync(join(home, 'Forsion', 'Project', 'p'), { recursive: true });
    expect(creationCardNudgeNeeded(gate({ cwd: join(home, 'Forsion', 'Project', 'p') }))).toBe(false);
  });
  it.each([
    ['通道会话', { channel: true }],
    ['计划模式', { planMode: true }],
    ['后台 run(Muse 周期、自动化草稿)', { background: true }],
    ['Muse', { muse: true }],
    ['自动化来源', { automation: true }],
    ['子代理会话', { delegated: true }],
    ['最后一轮 / 倒数第二轮', { roomForFollowUp: false }],
  ] as const)('排除项:%s 不催', (_what, over) => {
    expect(creationCardNudgeNeeded(gate(over as Partial<CreationCardGate>))).toBe(false);
  });
});

describe('补催之后那一发(followUpOutcome)', () => {
  const BLOCK = `${F}forsion-creation\nname: 计数提醒\n${F}`;
  it('只有代码块:留下,没有多余的字', () => {
    expect(followUpOutcome(ASK, BLOCK)).toEqual({ keep: true, added: true, extraChars: 0, closedFence: false, text: BLOCK });
  });
  it('代码块加了别的话:留下,记下多余的字数', () => {
    const r = followUpOutcome(ASK, `这是按钮:\n\n${BLOCK}`);
    expect(r.keep).toBe(true);
    expect(r.extraChars).toBe('这是按钮:'.length);
  });
  it('出口:说「不是在提议」、空的、写坏的卡 → 丢掉', () => {
    const none = { keep: false, added: false, extraChars: 0, closedFence: false, text: '' };
    expect(followUpOutcome(ASK, 'I am not proposing a creation.')).toEqual(none);
    expect(followUpOutcome(ASK, '')).toEqual(none);
    expect(followUpOutcome(ASK, `${F}forsion-creation\ntitle: 计数提醒\n${F}`)).toEqual(none);
  });
  it('原回复停在没收口的围栏里:先补收口再接卡,拼起来桌面认得出', () => {
    const prior = `${ASK}${F}forsion-creation\nname: 计数提醒\n${F}`; // 开栏写在句尾,最后一行 ``` 开了个空围栏
    expect(hasCreationCard(`${prior}\n\n${BLOCK}`), '不补收口就被吞').toBe(false);
    const r = followUpOutcome(prior, BLOCK);
    expect(r).toMatchObject({ keep: true, added: true, closedFence: true, extraChars: 0 });
    expect(hasCreationCard(`${prior}\n\n${r.text}`)).toBe(true);
  });
  it('补收口会激活原回复里一张没写完的别的卡(一条只渲染一张):不修,丢掉', () => {
    const prior = `${ASK}\n\n${F}forsion-creation\nname: 草稿项目\npath: old`; // 没收口的另一张卡
    expect(followUpOutcome(prior, BLOCK)).toMatchObject({ keep: false, added: false });
  });
  it('补收口激活的就是同一张(同名同路径):照样留下', () => {
    const prior = `${ASK}\n\n${F}forsion-creation\nname: 计数提醒`;
    expect(followUpOutcome(prior, BLOCK)).toMatchObject({ keep: true, added: true, closedFence: true });
  });
  it('波浪线、四个反引号的没收口围栏按同种字符同长度收口', () => {
    expect(followUpOutcome('看这里:\n~~~~\n半截', BLOCK).text.startsWith('~~~~\n\n')).toBe(true);
    expect(followUpOutcome('看这里:\n````\n半截', BLOCK).text.startsWith('````\n\n')).toBe(true);
  });
});
