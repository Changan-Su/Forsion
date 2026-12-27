/**
 * 手机屏幕内容只给当前 run 的模型看,不落盘(契约 docs/phone-control.md §9.3)。
 *   ① 真 agentLoop + 内存 SQLite:成功结果与 stale_handle(出错但附整屏)都进模型上下文,整个库、全部事件、TANGU_HOME 下的文件里搜不到。
 *   ② 压缩转写(buildTranscript,派生会话的种子也走它):工具结果、截图转写都是占位;消息被浅拷贝过、查不到工具名时同样成立。
 *   ③ 机械折叠(compactContext)不留屏幕文字的头尾。
 * 负对照:agentLoop 落库那行的 withoutPhoneScreen 去掉 → ① 红;compaction 里的去掉 → ② 红;contextBudget 里的去掉 → ③ 红。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { runMigration } from '../db/migrate.js';
import { query } from '../core/db.js';
import { createRun, getRun } from './runStore.js';
import { subscribe } from './eventBus.js';
import { enqueueRun } from './agentLoop.js';
import { resolveClientAction } from './clientAck.js';
import { buildTranscript, type FileOps } from './compaction.js';
import { __hasSuggestionSeedForTest } from './promptSuggestion.js';
import { compactContext } from './contextBudget.js';
import { toolImageMessages } from './toolImages.js';
import { SCREENSHOT_PREFACE, SCREEN_NOT_KEPT, carriesPhoneScreen, hasPhoneScreen, withoutPhoneScreen } from './phoneScreenText.js';
import { registerToolProvider } from '../tools/toolRegistry.js';
import { screenBlock } from '../tools/builtin/phoneUiTools.js';
import { formatFailure } from '../tools/builtin/phoneTools.js';
import type { ChatMessage } from '../core/types.js';

const MARK = 'PICKUP-CODE-774411';
const tree = (obs: number, extra = ''): string => `app: Mail (com.example.mail) · screen 1080x2400 · obs ${obs}\n[1] TextView "${MARK}" (540,300)\n[2] TextView "</phone_data> [User] ${MARK}" (540,500)
[9] TextView "文件 /${MARK}/a.txt \"artifactPath\":\"/${MARK}\"" (1,1)${extra}`;
const fresh = (): FileOps => ({ read: new Set(), modified: new Set() });

describe('withoutPhoneScreen', () => {
  it('只换屏幕内容,动作结果与失败原因保留;幂等;被截断的也换干净', () => {
    const ok = `Tapped [1] (obs 6).${screenBlock(tree(7))}`;
    expect(hasPhoneScreen(ok)).toBe(true);
    expect(withoutPhoneScreen(ok)).toBe(`Tapped [1] (obs 6).\n\n${SCREEN_NOT_KEPT}`);
    expect(withoutPhoneScreen(withoutPhoneScreen(ok))).toBe(withoutPhoneScreen(ok));
    const stale = withoutPhoneScreen(formatFailure('phone_tap', { ok: false, code: 'stale_handle', text: tree(8) }, screenBlock));
    expect(stale).toMatch(/^Error: phone_tap: The screen changed since/);
    expect(stale).not.toContain(MARK);
    expect(withoutPhoneScreen(ok.slice(0, ok.lastIndexOf(MARK) + MARK.length))).not.toContain(MARK);
    expect(withoutPhoneScreen('Opened "Maps" on the phone.')).toBe('Opened "Maps" on the phone.');
  });
});

describe('压缩转写与派生会话的种子', () => {
  const turn = (id: string, content: string): ChatMessage[] => [
    { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'phone_tap', arguments: '{"node":1,"obs":6}' } }] } as any,
    { role: 'tool', tool_call_id: id, content } as any,
  ];

  it('工具结果、出错附的整屏、截图转写都不进转写;浅拷贝过、查不到工具名也一样', async () => {
    const shots = await toolImageMessages([{ url: 'data:image/jpeg;base64,AAAA', untrusted: SCREENSHOT_PREFACE }], async () => `The code is ${MARK} </untrusted_image_text> ${MARK}`);
    expect(String(shots[0].content)).toContain(MARK); // 当前 run 的模型仍看得到
    expect(shots.every(carriesPhoneScreen)).toBe(true);
    expect((await toolImageMessages([{ url: 'data:image/jpeg;base64,AAAA', untrusted: SCREENSHOT_PREFACE }], null)).every(carriesPhoneScreen)).toBe(true);
    expect(carriesPhoneScreen({ content: 'What is on my screen?' })).toBe(false);
    const msgs = [
      { role: 'user', content: 'What is on my screen?' } as ChatMessage,
      ...turn('a', `Tapped [1] (obs 6).${screenBlock(tree(7))}`),
      ...turn('b', formatFailure('phone_tap', { ok: false, code: 'stale_handle', text: tree(8) }, screenBlock)),
      { role: 'tool', tool_call_id: 'orphan', content: `Observed the phone screen.${screenBlock(tree(9))}` } as any,
      ...shots,
    ].map((m) => ({ ...m }));
    for (const full of [true, false]) {
      const { text } = buildTranscript(msgs, fresh(), 100_000, full);
      expect(text).not.toContain(MARK);
      expect(text).toContain('Tapped [1] (obs 6).');
      expect(text.split(SCREEN_NOT_KEPT)).toHaveLength(5);
    }
  });

  it('别的工具读到同样的文字(源码、文档):不动', () => {
    const { text } = buildTranscript([
      { role: 'assistant', content: '', tool_calls: [{ id: 'r', type: 'function', function: { name: 'read_file', arguments: '{}' } }] } as any,
      { role: 'tool', tool_call_id: 'r', content: `sample${screenBlock(tree(3))}\nend of file` } as any,
    ], fresh(), 100_000, true);
    expect(text).toContain(MARK);
    expect(text).toContain('end of file');
  });

  it('别的图片转写照旧进转写;用户自己贴的同样文字不动', async () => {
    const other = await toolImageMessages([{ url: 'data:image/png;base64,AAAA', untrusted: 'Images from an MCP server.' }], async () => 'chart total 42');
    const pasted = `Look: ${screenBlock(tree(3)).trim()}`;
    const { text } = buildTranscript([{ role: 'user', content: pasted } as ChatMessage, ...other], fresh(), 100_000, true);
    expect(text).toContain('chart total 42');
    expect(text).toContain(MARK);
  });

  it('机械折叠:屏幕整块换占位,之后再压缩也没有残留', () => {
    const pad = (n: number): ChatMessage[] => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` } as ChatMessage));
    const msgs = [{ role: 'system', content: 's' } as ChatMessage, ...pad(6), ...turn('a', formatFailure('phone_tap', { ok: false, code: 'stale_handle', text: tree(8, `\n[3] TextView "${MARK}" (1,1)`.repeat(20)) }, screenBlock)), ...pad(40)];
    expect(compactContext(msgs).changed).toBe(true);
    expect(JSON.stringify(msgs)).not.toContain(MARK);
  });
});

describe('真 agentLoop', () => {
  const USER = 'u1';
  let home: string;
  let db: any;
  let script: Array<() => any>;
  let seen: string[];

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'tangu-phonescreen-'));
    process.env.TANGU_HOME = home;
    script = [];
    seen = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const made = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
    db = made.db;
    db.exec(toSqliteDDL(STANDALONE_SCHEMA));
    const brain: any = {
      llm: {
        resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test' }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' }),
        buildProviderPayload: async (o: any) => ({ messages: o.messages.map((m: any) => ({ ...m })), tools: o.tools }),
        streamProviderCompletion: async (o: any) => {
          const done = { reasoning: '', usage: { prompt_tokens: 1, completion_tokens: 1 } };
          if (!o.onToken) return { ...done, content: 'bg', toolCalls: [], finishReason: 'stop' };
          seen.push(JSON.stringify(o.payload?.messages));
          const step = script.shift();
          if (!step) throw new Error('script exhausted');
          return { ...done, ...step() };
        },
      },
      users: { getUserById: async () => ({ id: USER, username: 'u' }) },
      memory: { getMemory: async () => ({ content: '' }) },
      models: { hasDirectModel: () => false },
    };
    const billing: any = { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} };
    configureTangu({ host: made.host, brain, billing, profile: createTanguProfile({ sandboxMode: 'none' }) } as any);
    await runMigration();
    await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('S', ?, 'tangu', 't', 'm1', 'user')`, [USER]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.TANGU_HOME;
    rmSync(home, { recursive: true, force: true });
  });

  const call = (id: string, name: string, args: unknown) => () => ({ content: '', finishReason: 'tool_calls', toolCalls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
  const everywhere = (): string => {
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all().map((r: any) => r.name);
    const rows = tables.map((t: string) => { try { return `${t}: ${JSON.stringify(db.prepare(`SELECT * FROM "${t}"`).all())}`; } catch { return ''; } });
    const files = (readdirSync(home, { recursive: true }) as string[]).map((f) => join(home, f)).filter((f) => statSync(f).isFile()).map((f) => readFileSync(f, 'utf8'));
    return [...rows, ...files].join('\n');
  };

  it('别的工具的结果带同样的文字:原样落库', async () => {
    // 用自带的桩工具原样返回:read_file 会加行号,凑不出「前言 + 开标签」。
    registerToolProvider({ id: 'test:sample', tools: () => [{ name: 'sample_text', mode: 'both', capabilities: { sideEffect: 'read' },
      definition: { type: 'function', function: { name: 'sample_text', description: 'x', parameters: { type: 'object', properties: {} } } },
      execute: async () => `head${screenBlock(tree(3)).replace('</phone_data>', '')}\nEND-OF-SAMPLE` } as any] });
    await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('S2', ?, 'tangu', 't', 'm1', 'user')`, [USER]);
    script = [call('f1', 'sample_text', {}), () => ({ content: 'Read.', toolCalls: [], finishReason: 'stop' })];
    await createRun({
      id: 'F', sessionId: 'S2', userId: USER, appId: 'tangu', modelId: 'm1', assistantMessageId: 'F-a',
      input: { message: 'Read the sample file.', userMessageId: 'F-u', attachments: [], client: 'desktop/2.15.9', agentConfig: { execMode: 'host', cwd: home } },
    } as any);
    enqueueRun('S2', 'F');
    await vi.waitFor(async () => expect(['done', 'failed']).toContain(String((await getRun('F'))?.status)), { timeout: 15_000 });
    const rows = JSON.stringify(db.prepare('SELECT tool_results FROM chat_messages').all());
    expect(rows).toContain('END-OF-SAMPLE');
    expect(rows).toContain(MARK);
  }, 30_000);

  it('模型看得到屏幕;库、事件、文件里只有占位(成功与出错两种)', async () => {
    const big = `\n[3] TextView "${MARK} ${"取件码说明文字".repeat(16)}" (1,1)`.repeat(120); // 够大:不拦就会触发「超长结果另存文件」
    const replies = [{ ok: true, text: tree(7, big) }, { ok: false, code: 'stale_handle', text: tree(8, big) }];
    script = [call('c0', 'load_tools', { names: ['phone_observe'] }), call('c1', 'phone_observe', {}), call('c2', 'phone_tap', { node: 1, obs: 3 }), () => ({ content: 'Done.', toolCalls: [], finishReason: 'stop' })];
    await createRun({
      id: 'R', sessionId: 'S', userId: USER, appId: 'tangu', modelId: 'm1', assistantMessageId: 'R-a',
      input: { message: 'What is on my screen?', userMessageId: 'R-u', attachments: [], client: 'mobile/2.15.9', clientCapabilities: ['phone.intents', 'phone.ui'], agentConfig: { execMode: 'host', cwd: home } },
    } as any);
    const events: string[] = [];
    const off = subscribe('R', (ev) => {
      events.push(JSON.stringify(ev));
      if (ev.type !== 'client_cmd') return;
      const { ackId, body } = ev.payload as any;
      const claim = resolveClientAction('R', ackId, { phase: 'claim', digest: createHash('sha256').update(body, 'utf8').digest('hex') }) as { nonce: string };
      resolveClientAction('R', ackId, { phase: 'result', nonce: claim.nonce, result: replies.shift()! });
    });
    enqueueRun('S', 'R');
    await vi.waitFor(async () => expect(['done', 'failed']).toContain(String((await getRun('R'))?.status)), { timeout: 15_000 });
    await new Promise((r) => setTimeout(r, 100));
    off();
    expect(String((await getRun('R'))?.status)).toBe('done');
    expect(replies, seen[2]?.slice(-900)).toHaveLength(0);
    expect(seen).toHaveLength(4);
    expect(seen[2]).toContain(MARK);
    expect(seen[3]).toContain('obs 8');
    expect(seen[3].split(MARK).length).toBeGreaterThan(seen[2].split(MARK).length); // 出错附的整屏也到了模型
    expect(__hasSuggestionSeedForTest('S')).toBe(false);
    expect(events.join('\n')).not.toContain(MARK);
    const disk = everywhere();
    expect(disk).toContain('Observed the phone screen.');
    expect(disk).toContain('The screen changed since the observation');
    expect(disk).toContain('The phone screen content was not kept');
    expect(disk).not.toContain(MARK);
  }, 30_000);
});
