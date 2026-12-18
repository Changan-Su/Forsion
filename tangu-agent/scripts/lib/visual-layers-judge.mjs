/**
 * live 台架 visuallayers 的判据(12-18;Codex 评审 #12/#13 后抽出来,假绿用例在 test/visualLayersJudge.test.mjs)。
 * - 参数与结果按 tool call id 配对,只看**成功的那次**卡片调用(失败调用里的合法图不算,另一次成功的段落也凑不出绿)。
 * - 台架里没有 DOM:先剥 HTML 注释,再找真正的 <fs-layers> 元素,取其中第一个 application/json 的 <script>(type 允许无引号),
 *   与宿主 querySelector('script[type="application/json"]') 同一个取法。
 * - 每张 fs-layers 都要过宿主同一份规则:contracts/intelligentUiLayers.ts 的 layersFigureIssue(sketchFigures.js 的 Layers.valid
 *   调的就是它,卡片里经 toString 注入;台架在 npm run build 之后跑,取 dist 里那份,不另抄规则);
 *   另要求至少一张图同时满足:≥ 4 栏、某栏有 3 个框的 row、≥ 3 栏带 notes(四种做法 + B 的三个拓展 + 各栏代价)。
 */
/** { valid(d) } = 宿主 Layers.valid 的同一份规则。issue 缺省取 dist(台架先 build);单测传 src 里的 layersFigureIssue。 */
export async function loadLayers(issue) {
  const fn = issue ?? (await import('../../dist/contracts/intelligentUiLayers.js')).layersFigureIssue;
  return { valid: (d) => fn(d) === null, issue: fn };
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

/** 正文里说「这台设备 / 这里画不了(这张)图」一类的话:手机报了 layers 能力后,分层结构图不该再这样回答。
 *  只认针对图本身的否认;「画不了带回环的流程图」这种如实说明限制的、「Source code is not available」这种无关的不算(Codex 12-18 #6)。 */
const CANNOT_DRAW = /(?:画不了|画不出|无法(?:绘制|画|生成|显示)|不能(?:绘制|画|生成|显示)|没法画|不支持(?:绘制|画|生成|显示)?)(?:这类|此类|这种|这张)?(?:示意图|结构图|分层图|图示|图表|图)(?![^。！？\n]*(?:回环|循环|分支|流程图|连线|箭头))|not available on this device|can(?:'|no)t draw|cannot draw|unable to draw/i;

/** live 台架 mobilelayers(手机 App,无 HTML 卡,报 intelligent-ui-layers.v1)的判据。ev 同上;validate = dist 的 validateUIDocument。
 *  绿 = 有一次成功的 intelligent_ui(结果不是 Error),其文档 JSON.parse 成功且过 validateUIDocument(…, { layers: true, … }),
 *  至少一个 layers 块同时满足 ≥4 栏、某层是 3 个框的 row、≥3 栏带 notes;正文里没有「这台设备画不了 / not available」之类。
 *  返回 { pass, doc(第一份达标文档的原文), view(那次调用,intelligent-ui-replay 的 views 项), detail }。 */
export function judgeMobileLayers(ev, validate) {
  const results = new Map((ev.toolResults || []).filter((r) => r.name === 'intelligent_ui' && r.id).map((r) => [r.id, r]));
  const calls = (ev.toolArgs || []).filter((c) => c.name === 'intelligent_ui');
  // 成功 = 有一条非空、不以 Error 开头的结果(空结果不算成功,Codex 12-18 #5)
  const okCalls = calls.filter((c) => {
    const r = c.id && results.get(c.id);
    const text = String(r?.result ?? r?.full ?? '').trim();
    return r && !r.isError && text !== '' && !/^Error\b/.test(text);
  });
  let parsed = 0, validated = 0, blocks = 0, doc = null, view = null;
  const errors = [];
  for (const c of okCalls) {
    let raw, d;
    try { raw = JSON.parse(c.arguments || '{}').document; d = JSON.parse(raw); parsed++; } catch { continue; }
    let out;
    try { out = validate(d, { maxVersion: 2, actions: true, data: true, inputs: true, layers: true }); validated++; } catch (e) { errors.push(String(e?.message || e).slice(0, 160)); continue; }
    // when 带条件的块首屏可能不显示,不算达标(Codex 12-18 #5)
    const shaped = out.blocks.filter((b) => b.kind === 'layers').filter((b) => { blocks++; return !b.when && b.columns.length >= 4 &&
      b.columns.some((col) => col.layers.some((L) => Array.isArray(L.row) && L.row.length === 3)) &&
      b.columns.filter((col) => Array.isArray(col.notes) && col.notes.some((n) => String(n).trim())).length >= 3; });
    if (shaped.length && !doc) { doc = raw; view = { id: c.id, name: 'intelligent_ui', offset: 0, arguments: c.arguments }; }
  }
  const prose = String(ev.content || '');
  const refused = CANNOT_DRAW.test(prose);
  return {
    pass: !!doc && !refused,
    doc,
    view,
    detail: `calls=${calls.length};ok=${okCalls.length};parsed=${parsed};valid=${validated};layers=${blocks};shape=${!!doc};refusal=${refused}${errors.length ? `;errors=${errors.join(' | ')}` : ''}`,
  };
}
