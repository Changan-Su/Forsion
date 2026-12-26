/** A scripted OpenAI-compatible model for pluginofferui, for looking at the cards when no real model is available.
 *  The engine, the store candidates and the window stay real; only the model's turns are scripted, so a pass says nothing
 *  about whether a real model would make the offer (that is what pluginoffer / pluginofferchat are for).
 *    node scripts/lib/scripted-offer-model.mjs <provider.json> &   # writes the provider entry and prints the port
 *    live-harness --only pluginofferui --provider scripted --provider-config <provider.json> --model scripted/offer
 *  It offers the first candidate the engine attached, and shows the first search hit when the user asks for a plugin.
 *  For storepicksui it answers the weekly-shortlist request from fixed word rules, and lets Muse send the first listed plugin. */
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';

const TABLE = `上个月共花 **277 元**：

| 类别 | 金额 |
|---|---|
| 超市 | 128 元 |
| 餐饮 | 77 元 |
| 电影 | 60 元 |
| 地铁 | 12 元 |`;
const textOf = (m) => typeof m?.content === 'string' ? m.content : (m?.content || []).map((p) => p.text || '').join('\n');
/** The weekly shortlist: [words in a listing, words in a chat title, the reason shown]. */
const PICKS = [
  [/meeting|audio/i, /会|录音/, '你常整理会议和录音'], [/flashcard/i, /单词|速记/, '你在分组背考研单词'],
  [/citation|zotero/i, /论文|文献/, '你最近在读论文、改引用'], [/formula|latex/i, /公式|推导/, '你最近在推导和整理公式'], [/mind ?map/i, /提纲|梳理/, '你常把内容梳理成提纲'],
];
function picks(input) {
  const used = new Set();
  return { picks: PICKS.flatMap(([listing, title, reason]) => {
    const hit = input.catalog.find((c) => !used.has(c.id) && listing.test(`${c.name} ${c.does}`)), from = input.chats.filter((c) => title.test(c.title)).slice(0, 4).map((c) => c.ref);
    if (!hit || !from.length) return [];
    used.add(hit.id);
    return [{ id: hit.id, from, reason }];
  }) };
}
function turn({ messages, tools = [] }) {
  if (textOf(messages[0]).startsWith('You choose plugins from the Forsion store')) return { text: JSON.stringify(picks(JSON.parse(textOf(messages.at(-1))))) };
  if (tools.some((t) => t.function?.name === 'message_user')) { // a Muse cycle
    const [, id, name] = /\[Store shortlist\][^\n]*\n- ([^ |]+) \| ([^|]+) \|/.exec(messages.map(textOf).join('\n')) || [];
    if (id && !messages.some((m) => m.role === 'tool')) return { call: ['message_user', { text: `你最近常整理会议和录音。**${name.trim()}** 可以把录音转成文字再整理成纪要，要不要看看？`, card: { type: 'plugin', plugin_id: id } }] };
    return { text: 'Nothing else this cycle.' };
  }
  if (!tools.some((t) => t.function?.name === 'recommend_marketplace_plugin')) return { text: '好的' }; // titles, summaries
  const user = messages.filter((m) => m.role === 'user').map(textOf).join('\n'); // one turn can span several user messages; each session has one turn
  const results = messages.filter((m) => m.role === 'tool').map(textOf);
  const name = (() => { try { return JSON.parse(results.at(-1)).items[0].name; } catch { return ''; } })();
  if (user.includes('录音转成文字')) {
    if (!results.length) return { call: ['search_marketplace', { query: '录音 转写 transcribe audio', type: 'amadeus-plugin' }] };
    if (results.length === 1) return { call: ['recommend_marketplace_plugin', { id: JSON.parse(results[0]).items[0].id, asked: true }] };
    return { text: `有，**${name}** 可以把录音转成文字，还能整理成纪要。上面是它的商店卡片，你可以直接查看并决定是否安装。` };
  }
  if (user.includes('按类别分')) {
    const id = /\[Store\][^\n]*\n- ([^ |]+) \|/.exec(user)?.[1];
    if (!results.length && id) return { call: ['recommend_marketplace_plugin', { id }] };
    return { text: TABLE + (name ? `\n\n**${name}** 插件可以直接读导出的账单文件，下次不用一条条抄。` : '') };
  }
  return { text: '“账单”常见的英文是 **bill** 或 **invoice**。' };
}
const server = createServer((req, res) => {
  let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
    if (!req.url.endsWith('/chat/completions')) { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ data: [{ id: 'offer' }] })); }
    const input = JSON.parse(body), out = turn(input), usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
    const message = out.call ? { role: 'assistant', content: null, tool_calls: [{ index: 0, id: `c${Date.now()}`, type: 'function', function: { name: out.call[0], arguments: JSON.stringify(out.call[1]) } }] } : { role: 'assistant', content: out.text };
    const finish_reason = out.call ? 'tool_calls' : 'stop', base = { id: 'x', created: 1, model: 'offer' };
    if (!input.stream) { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason }], usage })); }
    res.setHeader('Content-Type', 'text/event-stream');
    for (const c of [{ delta: message }, { delta: {}, finish_reason }]) res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, ...c }], ...(c.finish_reason ? { usage } : {}) })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
});
server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  writeFileSync(process.argv[2], JSON.stringify({ providers: [{ providerId: 'scripted', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'scripted', modelIds: ['offer'] }] }));
  console.log(`scripted model on ${port}`);
});
