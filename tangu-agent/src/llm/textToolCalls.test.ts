import { describe, it, expect } from 'vitest';
import { parseTextToolCalls, looksLikeToolCallText, textToolCallIssue, isTextFallbackCall, TEXT_FALLBACK_CALL_ID_PREFIX, proseWithoutToolCalls } from './textToolCalls.js';

describe('parseTextToolCalls — Anthropic <invoke>/<parameter>', () => {
  it('extracts a tool call and cleans surrounding prose', () => {
    const content = 'before <invoke name="read_file"><parameter name="path">/tmp/a.txt</parameter></invoke> after';
    const r = parseTextToolCalls(content);
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls[0].function.name).toBe('read_file');
    expect(JSON.parse(r.toolCalls[0].function.arguments)).toEqual({ path: '/tmp/a.txt' });
    expect(r.cleaned).toContain('before');
    expect(r.cleaned).toContain('after');
    expect(r.cleaned).not.toContain('<invoke');
  });

  it('parses string="false" params as JSON', () => {
    const content = '<invoke name="f"><parameter name="count" string="false">5</parameter></invoke>';
    const r = parseTextToolCalls(content);
    expect(JSON.parse(r.toolCalls[0].function.arguments)).toEqual({ count: 5 });
  });

  it('tolerates a missing </invoke> close tag (truncation)', () => {
    const content = '<invoke name="read_file"><parameter name="path">/tmp/a.txt';
    const r = parseTextToolCalls(content);
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls[0].function.name).toBe('read_file');
    expect(JSON.parse(r.toolCalls[0].function.arguments)).toEqual({ path: '/tmp/a.txt' });
  });
});

describe('parseTextToolCalls — Kimi K2', () => {
  it('parses functions.NAME:IDX + argument json', () => {
    const content = '<|tool_call_begin|>functions.search:0<|tool_call_argument_begin|>{"q":"hi"}<|tool_call_end|>';
    const r = parseTextToolCalls(content);
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls[0].function.name).toBe('search');
    expect(JSON.parse(r.toolCalls[0].function.arguments)).toEqual({ q: 'hi' });
  });
});

describe('parseTextToolCalls — DeepSeek native', () => {
  it('parses sep NAME + json fence', () => {
    const BAR = '｜'; // ｜
    const LOW = '▁'; // ▁
    const begin = `<${BAR}tool${LOW}call${LOW}begin${BAR}>`;
    const sep = `<${BAR}tool${LOW}sep${BAR}>`;
    const end = `<${BAR}tool${LOW}call${LOW}end${BAR}>`;
    const content = `${begin}function${sep}list_dir \`\`\`json {"path":"."} \`\`\`${end}`;
    const r = parseTextToolCalls(content);
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls[0].function.name).toBe('list_dir');
    expect(JSON.parse(r.toolCalls[0].function.arguments)).toEqual({ path: '.' });
  });
});

describe('parseTextToolCalls — safety', () => {
  it('returns empty for plain prose', () => {
    const r = parseTextToolCalls('just a normal sentence with no tool calls');
    expect(r.toolCalls).toHaveLength(0);
    expect(r.cleaned).toBe('just a normal sentence with no tool calls');
  });
  it('bails on >200KB input without parsing (ReDoS guard)', () => {
    const huge = '<'.repeat(200_001);
    const r = parseTextToolCalls(huge);
    expect(r.toolCalls).toHaveLength(0);
    expect(r.cleaned).toBe(huge);
  });
  // 合法 invoke 之后跟一个不收口的 `<` 和成千上万个关键词:游离标记清理的正则不能每个关键词都把后缀重扫一遍(O(n²))
  it.each(['function_calls', 'tool_calls', 'invoke', 'parameter'])(
    'cleans an unterminated `<` followed by thousands of `%s` tokens in linear time',
    (token) => {
      const head = '<invoke name="f"><parameter name="a">1</parameter></invoke><';
      const unit = ` ${token}`;
      const input = head + unit.repeat(Math.floor((200_000 - head.length) / unit.length));
      expect(input.length).toBeLessThanOrEqual(200_000);
      expect(input.length).toBeGreaterThan(199_000);
      parseTextToolCalls(head + unit.repeat(100)); // 预热
      const t0 = performance.now();
      const r = parseTextToolCalls(input);
      const ms = performance.now() - t0;
      expect(r.toolCalls).toHaveLength(1);
      expect(ms).toBeLessThan(50);
    },
  );
});

describe('looksLikeToolCallText', () => {
  it('is true for marker-bearing text', () => {
    expect(looksLikeToolCallText('<invoke name="x">')).toBe(true);
    expect(looksLikeToolCallText('<|tool_call_begin|>')).toBe(true);
  });
  it('is false for prose merely mentioning the words', () => {
    expect(looksLikeToolCallText('we should invoke the function later')).toBe(false);
    expect(looksLikeToolCallText('hello world')).toBe(false);
  });
});

// 09-13 用户导出:末轮不带 tools 时模型把调用写成 ` to=list_dir code:\n{"path":…}` / `{"command":…}` 原样上屏。
describe('looksLikeToolCallText · Harmony/网关裸渲染 to=NAME', () => {
  it('识别 ` to=NAME code:` 与 `commentary to=functions.NAME json{`', () => {
    expect(looksLikeToolCallText('我现在读取两个目录。 to=list_dir code:\n{"path":"D:\\\\desktop"} to=run_bash code:\n{"command":"dir"}')).toBe(true);
    expect(looksLikeToolCallText('commentary to=functions.read_file json{"path":"a.md"}')).toBe(true);
  });
  it('散文里的 to= 与不带 JSON 的写法不误判', () => {
    expect(looksLikeToolCallText('send the file to=bob before noon')).toBe(false);
    expect(looksLikeToolCallText('set to=list_dir mode and wait')).toBe(false);
  });
});

// 12-13 实证:网关把 antml: 换成 ｜DSML｜ 占位,invoke 剥掉后外壳留在正文里上屏。
const DSML_ACT_UI =
  'Checking the window.\n' +
  '<｜DSML｜function_calls>\n' +
  '<｜DSML｜invoke name="act_ui">\n' +
  '<｜DSML｜parameter name="actions" string="false">[{"type":"observe"}]</｜DSML｜parameter>\n' +
  '</｜DSML｜invoke>\n' +
  '</｜DSML｜function_calls>';

describe('parseTextToolCalls — DSML wrappers', () => {
  it('parses the DeepSeek DSML call and strips the function_calls wrapper', () => {
    const r = parseTextToolCalls(DSML_ACT_UI);
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls[0].function.name).toBe('act_ui');
    expect(JSON.parse(r.toolCalls[0].function.arguments)).toEqual({ actions: [{ type: 'observe' }] });
    expect(r.cleaned).toBe('Checking the window.');
    expect(looksLikeToolCallText(r.cleaned)).toBe(false);
  });

  it('strips the double-bar, spaced `calls` wrapper variant', () => {
    const content = 'Done.\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜invoke name="read_file"><｜｜DSML｜｜parameter name="path">a.txt</｜｜DSML｜｜parameter></｜｜DSML｜｜invoke>\n</｜｜DSML｜｜ calls>';
    const r = parseTextToolCalls(content);
    expect(r.toolCalls.map((c) => c.function.name)).toEqual(['read_file']);
    expect(r.cleaned).toBe('Done.');
  });

  it('keeps a bare `calls` tag without DSML', () => {
    const r = parseTextToolCalls('<invoke name="f"></invoke> see <calls> here');
    expect(r.cleaned).toContain('<calls>');
  });

  it('flags a leftover DSML wrapper on its own as tool-call text', () => {
    expect(looksLikeToolCallText('Summary.\n<｜DSML｜function_calls>\n</｜DSML｜function_calls>')).toBe(true);
    expect(looksLikeToolCallText('<｜｜DSML｜｜ calls>')).toBe(true);
    // 连续两次 test 不因 lastIndex 串位
    expect(looksLikeToolCallText('<｜｜DSML｜｜ calls>')).toBe(true);
    expect(looksLikeToolCallText('DSML is a markup language; it calls things.')).toBe(false);
  });

  it('treats only the fullwidth-bar DSML tag as a wrapper, not prose that mentions DSML calls', () => {
    for (const prose of ['<note about DSML calls>', 'Example: <DSML function_calls>', '</ DSML tool_calls>', '<|DSML|function_calls>']) {
      expect(looksLikeToolCallText(prose), prose).toBe(false);
    }
    // 旁边有真调用时也原样留下(带 function_calls / tool_calls 字样的另归游离标记清理管,不在这里断言)
    for (const prose of ['<note about DSML calls>', '<|DSML| calls>']) {
      const r = parseTextToolCalls(`Intro ${prose}\n<invoke name="f"><parameter name="a">1</parameter></invoke>`);
      expect(r.toolCalls).toHaveLength(1);
      expect(r.cleaned, prose).toContain(prose);
    }
    for (const tag of ['<｜DSML｜function_calls>', '</｜DSML｜function_calls>', '<｜｜DSML｜｜ calls>', '<｜DSML｜tool_calls >']) {
      expect(looksLikeToolCallText(`Summary. ${tag}`), tag).toBe(true);
    }
  });

  it('stays fast on a long DSML-ish string near the size limit', () => {
    const big = '<' + 'DSML'.repeat(49_000) + ' calls';
    const many = '<DSML calls '.repeat(16_000);
    const t0 = Date.now();
    parseTextToolCalls(big);
    looksLikeToolCallText(big);
    parseTextToolCalls(many);
    looksLikeToolCallText(many);
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

describe('proseWithoutToolCalls', () => {
  it('keeps the prose around a parsed or leftover call and drops what still looks like a call', () => {
    expect(proseWithoutToolCalls(DSML_ACT_UI)).toBe('Checking the window.');
    expect(proseWithoutToolCalls('Summary.\n<｜DSML｜function_calls>\n</｜DSML｜function_calls>')).toBe('Summary.');
    expect(proseWithoutToolCalls('Plain answer.')).toBe('Plain answer.');
    expect(proseWithoutToolCalls('Summary. to=act_ui code:\n{"actions":[]}')).toBe('');
    expect(proseWithoutToolCalls('')).toBe('');
  });
});

describe('text fallback call ids', () => {
  it('marks parsed calls with the fallback prefix', () => {
    const r = parseTextToolCalls(DSML_ACT_UI);
    expect(r.toolCalls[0].id.startsWith(TEXT_FALLBACK_CALL_ID_PREFIX)).toBe(true);
    expect(isTextFallbackCall(r.toolCalls[0])).toBe(true);
    expect(isTextFallbackCall({ id: 'call_abc' })).toBe(false);
    expect(isTextFallbackCall({ id: 'call_fb_x' })).toBe(false);
    expect(isTextFallbackCall(null)).toBe(false);
  });
});

describe('textToolCallIssue', () => {
  const defs = [
    { function: { name: 'act_ui', parameters: { type: 'object', properties: { actions: { type: 'array' } }, required: ['actions'] } } },
    { function: { name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' }, limit: { type: 'integer' }, raw: { type: 'boolean' } }, required: ['path'], additionalProperties: false } } },
    { function: { name: 'create_sketch', parameters: { type: 'object', properties: { spec: { type: 'object' } } } } },
  ];
  const callOf = (name: string, args: unknown) => ({ function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } });

  it('passes the three parsed formats when the tools are offered', () => {
    const anthropic = parseTextToolCalls(DSML_ACT_UI).toolCalls;
    const kimi = parseTextToolCalls('<|tool_call_begin|>functions.read_file:0<|tool_call_argument_begin|>{"path":"a.txt"}<|tool_call_end|>').toolCalls;
    const deepseek = parseTextToolCalls('<｜tool▁call▁begin｜>function<｜tool▁sep｜>read_file\n```json\n{"path":"a.txt","limit":5}\n```<｜tool▁call▁end｜>').toolCalls;
    for (const calls of [anthropic, kimi, deepseek]) {
      expect(calls.length).toBe(1);
      expect(textToolCallIssue(calls, defs)).toBeNull();
    }
  });

  it('tolerates string-encoded numbers, booleans and JSON from <parameter> text', () => {
    expect(textToolCallIssue([callOf('read_file', { path: 'a', limit: '20', raw: 'true' })], defs)).toBeNull();
    expect(textToolCallIssue([callOf('act_ui', { actions: '[{"type":"observe"}]' })], defs)).toBeNull();
    expect(textToolCallIssue([callOf('create_sketch', { spec: '{"a":1}' })], defs)).toBeNull();
  });

  it('rejects a tool that is not offered this turn', () => {
    expect(textToolCallIssue([callOf('run_bash', { command: 'ls' })], defs)).toMatch(/run_bash.*not available/);
    expect(textToolCallIssue([callOf('read_file', { path: 'a' }), callOf('nope', {})], defs)).toMatch(/nope/);
    expect(textToolCallIssue([callOf('read_file', { path: 'a' })], [])).toMatch(/not available/);
  });

  it('accepts a legacy name through the canonical mapper', () => {
    const canon = (n: string) => (n === 'old_read' ? 'read_file' : n);
    expect(textToolCallIssue([callOf('old_read', { path: 'a' })], defs, canon)).toBeNull();
  });

  it('rejects malformed arguments', () => {
    expect(textToolCallIssue([callOf('read_file', '{bad')], defs)).toMatch(/not valid JSON/);
    expect(textToolCallIssue([callOf('read_file', '[1]')], defs)).toMatch(/JSON object/);
    expect(textToolCallIssue([callOf('read_file', {})], defs)).toMatch(/required argument "path"/);
    expect(textToolCallIssue([callOf('read_file', { path: 'a', extra: 1 })], defs)).toMatch(/unexpected argument "extra"/);
    expect(textToolCallIssue([callOf('read_file', { path: 'a', limit: 'ten' })], defs)).toMatch(/"limit"/);
    expect(textToolCallIssue([callOf('read_file', { path: { x: 1 } })], defs)).toMatch(/"path"/);
    expect(textToolCallIssue([callOf('act_ui', { actions: 'observe' })], defs)).toMatch(/"actions"/);
    // additionalProperties 没写 false 的不拦多余键
    expect(textToolCallIssue([callOf('act_ui', { actions: [], note: 'x' })], defs)).toBeNull();
  });

  it('honours patternProperties when additionalProperties is false', () => {
    const mcp = [{ function: { name: 'mcp_tool', parameters: {
      type: 'object', properties: { id: { type: 'string' } }, additionalProperties: false,
      patternProperties: { '^arg_': { type: 'string' }, '^n_\\d+$': { type: 'integer' } },
    } } }];
    expect(textToolCallIssue([callOf('mcp_tool', { arg_name: 'x' })], mcp)).toBeNull();
    expect(textToolCallIssue([callOf('mcp_tool', { id: 'a', n_1: '3' })], mcp)).toBeNull();
    expect(textToolCallIssue([callOf('mcp_tool', { other: 'x' })], mcp)).toMatch(/unexpected argument "other"/);
    expect(textToolCallIssue([callOf('mcp_tool', { n_1: 'three' })], mcp)).toMatch(/"n_1"/);
    expect(textToolCallIssue([callOf('mcp_tool', { arg_obj: { a: 1 } })], mcp)).toMatch(/"arg_obj"/);
    // 编译不过的 pattern 不拦;键名过长不拿第三方 pattern 去试
    const broken = [{ function: { name: 'b', parameters: { type: 'object', additionalProperties: false, patternProperties: { '([': {} } } } }];
    expect(textToolCallIssue([callOf('b', { anything: 1 })], broken)).toBeNull();
    expect(textToolCallIssue([callOf('mcp_tool', { ['z'.repeat(300)]: 'x' })], mcp)).toBeNull();
  });
});
