/**
 * live 台架 visuallayers 的判据(12-18;Codex 评审 #12/#13 后抽出来,假绿用例在 test/visualLayersJudge.test.mjs)。
 * - 参数与结果按 tool call id 配对,只看**成功的那次**卡片调用(失败调用里的合法图不算,另一次成功的段落也凑不出绿)。
 * - 台架里没有 DOM:先剥 HTML 注释,再找真正的 <fs-layers> 元素,取其中第一个 application/json 的 <script>(type 允许无引号),
 *   与宿主 querySelector('script[type="application/json"]') 同一个取法。
 * - 每张 fs-layers 都要过宿主同一份 Layers.valid(vm 里加载 desktop 的 sketchFigures.js,不另抄规则);
 *   另要求至少一张图同时满足:≥ 4 栏、某栏有 3 个框的 row、≥ 3 栏带 notes(四种做法 + B 的三个拓展 + 各栏代价)。
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';

const FIGURES = fileURLToPath(new URL('../../../desktop/frontend/src/components/sketchFigures.js', import.meta.url));

/** 在 vm 里跑宿主的 sketchFigures.js,取出 fs-layers 的类(只用它的静态 valid)。 */
export function loadLayers(src = readFileSync(FIGURES, 'utf8')) {
  const defined = {};
  runInNewContext(src, {
    window: {}, HTMLElement: class {}, HTMLFormElement: class {},
    document: { readyState: 'complete', addEventListener() {} },
    customElements: { get: () => undefined, define: (name, cls) => { defined[name] = cls; } },
  });
  return defined['fs-layers'];
}

const isCard = (name) => name === 'sketch' || name === 'intelligent_ui_html';
const JSON_TYPE = /\btype\s*=\s*(?:"\s*application\/json\s*"|'\s*application\/json\s*'|application\/json(?=[\s/>]|$))/i;

/** 片段里每个 <fs-layers> 元素的 JSON 原文(没有数据脚本的给 null)。注释里的、没闭合的都不算。 */
export function fsLayersSources(html) {
  const text = String(html || '').replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  const out = [];
  for (const m of text.matchAll(/<fs-layers\b[^>]*>([\s\S]*?)<\/fs-layers\s*>/gi)) {
    let raw = null;
    for (const s of m[1].matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) if (JSON_TYPE.test(s[1])) { raw = s[2]; break; }
    out.push(raw);
  }
  return out;
}

/** ev = live-harness 的 run() 结果(toolArgs / toolResults 带 id)。返回 { pass, html, detail }。 */
export function judgeVisualLayers(ev, Layers) {
  const results = new Map((ev.toolResults || []).filter((r) => isCard(r.name) && r.id).map((r) => [r.id, r]));
  const calls = (ev.toolArgs || []).filter((c) => isCard(c.name));
  const okCalls = calls.filter((c) => c.id && results.has(c.id) && !results.get(c.id).isError);
  const htmls = okCalls.map((c) => { try { return String(JSON.parse(c.arguments || '{}').html || ''); } catch { return ''; } });
  const sources = htmls.flatMap(fsLayersSources);
  const figures = sources.map((raw) => { try { const d = JSON.parse(raw); return Layers?.valid(d) ? d : null; } catch { return null; } });
  const valid = figures.length > 0 && figures.every(Boolean);
  const shaped = figures.some((d) => d && d.columns.length >= 4 &&
    d.columns.some((c) => c.layers.some((L) => Array.isArray(L.row) && L.row.length === 3)) &&
    d.columns.filter((c) => Array.isArray(c.notes) && c.notes.length > 0).length >= 3);
  return {
    pass: okCalls.length > 0 && valid && shaped,
    html: htmls.join('\n'),
    detail: `cards=${calls.length};ok=${okCalls.length};fs-layers=${sources.length};valid=${figures.filter(Boolean).length};shape=${shaped}`,
  };
}
