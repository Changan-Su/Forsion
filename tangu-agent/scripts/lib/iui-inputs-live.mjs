import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const probes = [
  ['multi', '帮我做一张可勾选的周末活动偏好卡，从徒步、看展、听音乐、读书、骑车中任选 1 到 3 项，可以同时选多项，先别替我选。'],
  ['form', 'Give me a short interactive trip form I can fill in here. Require a destination, departure date and party size. Let me optionally choose train or bus. Leave it blank.'],
  ['research', '请现在上网检索，比较 Python 和 Node.js 官方下载页提供的安装方式。给我一张原生对比卡，附可点开的来源列表，每个项目至少一条本轮检索到的官方链接。'],
];

// One observer per run. Capture only structured web results already available when this card was called.
// Tool call ids can repeat across sessions. Replayed SSE results must not count as additional attempts.
export function observeInputs({ validateUIDocument, sourcesFromMetadata, uiWebSource }, old) {
  const web = [], calls = new Map();
  const onToolCall = p => {
    if (p.name === 'intelligent_ui' && !calls.has(p.id)) calls.set(p.id, { before: web.length, parallelGroup: p.parallelGroup });
  };
  const onToolResult = p => {
    if (p.isError || web.some(w => w.id === p.id)) return;
    const sources = sourcesFromMetadata(p.name, p.metadata);
    if (sources) web.push({ id: p.id, name: p.name, done: true, sources, parallelGroup: p.parallelGroup });
  };
  function judge(id, ev) {
    const html = ev.toolCalls.some(n => n === 'sketch' || n === 'intelligent_ui_html') ||
      /\x60\x60\x60html\b|<\s*(?:!doctype html|html|iframe|script|form|input|canvas|svg)\b/i.test(ev.content);
    const attempts = [], matched = new Set();
    let shape = false, novel = false, badSource = false;
    for (const c of ev.toolArgs.filter(c => c.name === 'intelligent_ui')) {
      const result = ev.toolResults.find(r => r.id === c.id && r.name === c.name);
      const attempt = { id: c.id, accepted: false, document: c.arguments };
      attempts.push(attempt);
      try {
        const raw = JSON.parse(JSON.parse(c.arguments).document);
        // Inspect before validation: ignored properties or a rejected new kind still fail the negative control.
        novel ||= !!(raw.inputs?.some(i => i.multiple === true) || raw.blocks?.some(b => b.kind === 'form') ||
          raw.resources?.some(r => r.sourceRef !== undefined));
        const doc = validateUIDocument(raw, { inputs: !old, data: true });
        if (!result || result.isError || !/^Intelligent UI rendered:/.test(result.result)) {
          attempt.error = result?.result?.slice(0, 200) || 'Missing success result';
          continue;
        }
        attempt.accepted = true;
        const call = calls.get(c.id);
        const prior = web.slice(0, call?.before ?? 0).filter(w => !call?.parallelGroup || call.parallelGroup !== w.parallelGroup);
        const pages = new Map();
        const refs = doc.blocks.flatMap(b => b.kind === 'sources' ? b.resourceIds : b.kind === 'chart' ? b.sourceIds ?? [] : []);
        for (const ref of new Set(refs)) {
          const resource = doc.resources.find(r => r.id === ref && r.kind === 'source');
          const hit = resource && uiWebSource(resource, prior);
          if (!hit) badSource = true;
          else {
            matched.add(hit.url);
            pages.set(ref, new URL(hit.url));
          }
        }
        if (id === 'multi') shape ||= doc.inputs.some(i => i.kind === 'choice' && i.multiple && i.min === 1 && i.max === 3 && !i.initial.length);
        if (id === 'form') shape ||= doc.blocks.some(b => b.kind === 'form' &&
          ['text', 'number', 'date'].every(kind => b.fields.some(f => f.kind === kind && f.required)) &&
          b.fields.some(f => f.kind === 'choice' && !f.required));
        if (id === 'research') {
          const listed = doc.blocks.flatMap(b => b.kind === 'sources' && !b.when ? b.resourceIds : []).map(ref => pages.get(ref));
          const downloads = domain => listed.some(page => page && (page.hostname === domain || page.hostname === 'www.' + domain) &&
            /\/downloads?(?:\/|$)/i.test(page.pathname));
          shape ||= downloads('python.org') && downloads('nodejs.org') &&
            doc.blocks.some(b => !b.when && ['comparison', 'table', 'chart'].includes(b.kind));
        }
      } catch (e) { attempt.error = String(e.message).slice(0, 200); }
    }
    const valid = attempts.length <= 2 && attempts.at(-1)?.accepted && attempts.filter(a => !a.accepted).length <= 1;
    const ok = !!(ev.done && !ev.error && !ev.truncated && !html && !badSource &&
      (old ? !novel && (attempts.length ? valid : ev.content.trim()) : valid && shape));
    return { id, ok, runId: ev.runId, html, novel, shape, badSource, matched: [...matched], attempts,
      web: web.map(w => ({ id: w.id, urls: w.sources.map(s => s.url) })), toolCalls: ev.toolCalls,
      done: ev.done, error: ev.error, content: ev.content, wallMs: ev.wallMs };
  }
  return { onToolCall, onToolResult, judge };
}

export async function iuiInputsLive({ run, OUT, old, tokensOf, ttft }) {
  const { validateUIDocument } = await import('../../dist/contracts/intelligentUi.js');
  const { uiWebSource, sourcesFromMetadata } = await import('../../dist/contracts/citeSources.js');
  const { UI_INPUTS_CAPABILITY } = await import('../../dist/contracts/intelligentUiCatalog.js');
  const stamp = Date.now();
  const rows = await Promise.all(probes.map(async ([id, prompt]) => {
    const { onToolCall, onToolResult, judge } = observeInputs({ validateUIDocument, uiWebSource, sourcesFromMetadata }, old);
    const clientCapabilities = ['intelligent-ui.v1', 'intelligent-ui.v2', 'intelligent-ui-data.v1', 'intelligent-ui-form.v1'];
    if (!old) clientCapabilities.push(UI_INPUTS_CAPABILITY);
    const opts = { clientCapabilities, onToolCall, onToolResult, ui: { visuals: { value: 'auto', allowed: ['auto', 'less', 'off'] } } };
    const ev = await run(`live-iuiinputs-${id}-${stamp}`, prompt, 300_000, {}, 'desktop/2.14.9', undefined, undefined, undefined, opts);
    return { prompt, ...judge(id, ev), tokens: tokensOf(ev), ttftMs: ttft(ev) };
  }));
  writeFileSync(join(OUT, 'iuiinputs-evidence.json'), JSON.stringify({ old, rows }, null, 2));
  return { ok: rows.every(r => r.ok),
    detail: (old ? '负对照 ' : '') + rows.map(r => `${r.id}=${r.ok ? 'PASS' : 'FAIL'} 调用${r.attempts.length} 匹配来源${r.matched.length}`).join(' / '),
    output: rows.map(r => `【${r.id}】${r.prompt}\n${r.toolCalls.join(', ')}\n${r.attempts.map(a => a.error || 'OK').join(' → ')}\n${r.content.slice(0, 600)}`).join('\n\n'),
    toolCalls: rows.flatMap(r => r.toolCalls), tokens: rows.reduce((n, r) => n + (r.tokens || 0), 0), ttftMs: rows[0].ttftMs };
}
