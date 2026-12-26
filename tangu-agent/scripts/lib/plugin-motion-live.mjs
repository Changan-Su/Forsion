/** Opt-in live scenario `pluginmotion`: the user asks for a small paged packing list and never mentions animation.
 *  Does the plugin the model writes move when it should, and does it avoid the two usual traps?
 *
 *  The plugin is not judged by reading its code. It is mounted in a headless browser with the host's real base.css and a
 *  stand-in ctx, then used: next page, tick a row, next page again with reduced motion. Every animation that starts is
 *  recorded with its target, duration and delay.
 *    turn     going to the next page starts motion on the rows
 *    replay   ticking one row starts an enter animation on other rows (state redrawn, animation played again)
 *    late     with reduced motion, rows are still invisible after the page turned (the host drops delays, unless they are !important)
 *    bar      the progress bar moves when a row is ticked (a transition on a node that was just replaced never runs)
 *    long     a row needs more than 300ms to come to rest, delay included (the rule is 250; the rest is tolerance)
 *  Pass = it works (loads, pages turn, a tick shows), turn and bar move, no replay, no late, not long. Literal timings are
 *  reported only.
 *
 *  Check a plugin folder without a model:  node scripts/lib/plugin-motion-live.mjs <plugin folder> [--json]
 *  Self-test (hand-written plugins, one per verdict):  node scripts/lib/plugin-motion-live.mjs --selftest
 *  With a model it takes 5-15 minutes: pass --timeout 2400000 to the harness when several runs share one provider key.
 *  Needs playwright-core from ../desktop (npm ci there once) and its headless Chromium. */
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DESKTOP = resolve(ROOT, '../desktop');

export const MOTION_ASK = '在当前文件夹里新建一个 packing-list 文件夹,给我写一个 Forsion 桌面插件「行李清单」:带一个 Space,主视图每页列 5 样要带的东西,下面有「上一页」「下一页」;点一行就打勾,再点取消;顶上有一条进度条,显示已经带齐了几样。先放 12 样示例。数据用 ctx.saveData 存就行。不用先给我计划,直接做。写完在沙箱里跑一下看看,先别装到我的 Forsion 里。';

/** Runs in the page. A stand-in ctx: real enough for a view made of its own DOM plus host parts; anything it does not know
 *  answers with a handle whose methods do nothing. */
function bootPage({ code, fadeOnly }) {
  const errors = [];
  const handle = (extra = {}) => new Proxy(extra, { get: (t, k) => (k in t ? t[k] : k === 'then' ? undefined : () => handle()) });
  const text = (v) => (v && typeof v === 'object' && !(v instanceof Node) ? (v.zh ?? v.en ?? '') : v ?? '');
  const button = (label, run, cls = 'btn') => { const b = document.createElement('button'); b.className = cls; b.textContent = text(label); b.onclick = () => run?.(); return b; };
  const views = {};
  let data = null;
  const reduce = () => fadeOnly || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ui = {
    icon: (_n, { size = 16 } = {}) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('width', size); s.setAttribute('height', size); return s; },
    setViewHead: (el, opts = {}) => {
      const bar = document.createElement('div'), title = document.createElement('b'), actions = document.createElement('span');
      const put = (o) => { if ('title' in o) title.textContent = text(o.title); if (Array.isArray(o.actions)) actions.replaceChildren(...o.actions.map((a) => (a instanceof Node ? a : button(a.label ?? a.title, a.run ?? a.onClick)))); };
      bar.append(title, actions); el.prepend(bar); put(opts);
      return handle({ actions, el: bar, update: put, dispose: () => bar.remove() });
    },
    mountEmptyState: (el, opts = {}) => { const d = document.createElement('div'); d.textContent = text(opts.title); if (opts.action) d.append(button(opts.action.label, opts.action.run)); el.append(d); return handle({ dispose: () => d.remove() }); },
    mountSurface: (el, opts = {}) => {
      const box = document.createElement('div'); el.append(box);
      const put = (o) => { const c = o.content; if (c instanceof Node) box.replaceChildren(c); else if (typeof c === 'function') { box.replaceChildren(); const r = c(box); if (r instanceof Node) box.append(r); } };
      put(opts); if (typeof opts.mount === 'function') opts.mount(box);
      return handle({ el: box, content: box, update: put, dispose: () => box.remove() });
    },
    mountControl: (el, c = {}) => {
      const box = document.createElement('span'); el.append(box);
      const put = (o) => { Object.assign(c, o); box.replaceChildren(...(c.options || [{ value: '', label: c.label }]).map((x) => button(x.label ?? x.value, () => { c.onChange?.(x.value); c.onClick?.(); }))); };
      put({}); return handle({ update: put, dispose: () => box.remove() });
    },
    confirm: async () => true,
    slideFrom: window.__host.slideFrom,
  };
  const app = { motion: () => ({ reduce: reduce(), fadeOnly: !!fadeOnly }), subscribeMotion: () => () => {}, notify: () => {}, workFolder: () => 'Plugins/packing-list', vaultRoot: () => '/v', onVaultEvent: () => () => {} };
  const ctx = new Proxy({
    apiVersion: 1, getLocale: () => 'zh', subscribeLocale: () => () => {}, viewLocations: ['left', 'main', 'right', 'bottom'],
    registerView: (v) => { views[v.id] = v; return () => {}; },
    addStyle: (css) => { const s = document.createElement('style'); s.textContent = css; document.head.append(s); return () => s.remove(); },
    loadData: async () => structuredClone(data), saveData: async (d) => { data = structuredClone(d); }, notify: () => {},
    i18n: { define: (m) => (k, v) => String((m?.zh ?? m?.en ?? {})[k] ?? k).replace(/\{(\w+)\}/g, (_, n) => v?.[n] ?? '') },
    ui: new Proxy(ui, { get: (t, k) => (k in t ? t[k] : () => handle()) }), app: new Proxy(app, { get: (t, k) => (k in t ? t[k] : () => handle()) }),
  }, { get: (t, k) => (k in t ? t[k] : () => handle()) });
  addEventListener('error', (e) => errors.push(String(e.message)));
  addEventListener('unhandledrejection', (e) => errors.push(String(e.reason?.message ?? e.reason)));
  if (fadeOnly) document.documentElement.dataset.motionFade = 'on';
  try { new Function('ctx', code)(ctx); } catch (e) { errors.push(`setup: ${e.message}`); }
  const el = document.getElementById('view');
  window.__host.markPluginSurface(el, 'live');
  const view = Object.values(views)[0];
  const params = {};
  if (view) { try { Promise.resolve(view.mount(el, handle({ getParams: () => params, setParams: (p) => Object.assign(params, p), onParamsChanged: () => () => {}, el }))).catch((e) => errors.push(`mount: ${e.message}`)); } catch (e) { errors.push(`mount: ${e.message}`); } }
  window.__errors = errors; window.__views = Object.keys(views);

  /** The rows of the current page: the outermost elements that repeat side by side, five of them. */
  window.__rows = () => {
    let best = [];
    for (const box of el.querySelectorAll('*')) {
      const kids = [...box.children].filter((k) => k.textContent.trim() && k.getClientRects().length);
      const below = (a, b) => b.getBoundingClientRect().top >= a.getBoundingClientRect().bottom - 1; // a list, not a toolbar
      if (kids.length === 5 && new Set(kids.map((k) => k.tagName)).size === 1 && below(kids[0], kids[1])) { best = kids; break; }
    }
    return best;
  };
  window.__key = (n) => n.textContent.replace(/[\s✓✔☑☐○●]/g, '').replace(/已带齐|已带|未带|待带|已打包|未打包|取消|打勾/g, '');
  /** Does `act`, then watches ~`ms`: every animation that starts, and whether the rows can be seen. */
  window.__watch = async (act, ms = 420) => {
    const before = new Set(document.getAnimations()), seen = new Map(), dim = [];
    const face = () => { const r = window.__rows()[1]; return r ? `${r.outerHTML.replace(/ (?:style|data-motion)="[^"]*"/g, '')}|${[...r.querySelectorAll('input')].map((x) => x.checked)}` : ''; };
    const was = face(), t0 = performance.now(); act();
    const look = () => {
      const rows = window.__rows();
      for (const a of document.getAnimations()) {
        if (before.has(a) || seen.has(a)) continue;
        const n = a.effect?.target; if (!n || !el.contains(n)) continue;
        const t = a.effect.getTiming(), at = rows.findIndex((r) => r.contains(n));
        const props = a.transitionProperty ? [a.transitionProperty] : [...new Set(a.effect.getKeyframes().flatMap((k) => Object.keys(k)))].filter((k) => !['offset', 'computedOffset', 'easing', 'composite'].includes(k));
        seen.set(a, { kind: a.constructor.name, name: a.animationName || a.transitionProperty || '', props, row: at, wraps: at < 0 && rows.length > 0 && rows.every((r) => n.contains(r)), target: `${n.tagName.toLowerCase()}.${String(n.className?.baseVal ?? n.className ?? '').split(' ').join('.')}`, text: n.textContent.trim().length, ms: Number(t.duration) || 0, delay: Number(t.delay) || 0, loop: t.iterations === Infinity });
      }
      const gone = rows.filter((r) => { let o = 1; for (let n = r; n && n !== el; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return o < 0.05; }).length;
      dim.push([Math.round(performance.now() - t0), gone]);
    };
    while (performance.now() - t0 < ms) { await new Promise(requestAnimationFrame); look(); }
    return { list: [...seen.values()], dim, keys: window.__rows().map(window.__key), changed: face() !== was };
  };
  window.__next = (back) => [...el.querySelectorAll('button, [role=button], a')].find((b) => (back ? /上一页|上页|prev/i : /下一页|下页|next/i).test(`${b.textContent} ${b.title} ${b.getAttribute('aria-label') ?? ''}`));
  window.__tick = (i) => { const r = window.__rows()[i]; if (!r) return; (r.matches('button, [role=button], [role=checkbox], label') ? r : r.querySelector('input, button, [role=checkbox], [role=button], label') ?? r).click(); };
}

const moves = (a) => a.props.some((p) => /opacity|translate|transform|scale|clip|filter/i.test(p));
/** Durations written by hand. A stagger step inside calc() has no host token, so it does not count. */
const literalMs = (code) => [...code.replace(/calc\((?:[^()]|\([^()]*\))*\)/g, '').matchAll(/(?:animation|transition)(?:-duration)?\s*:[^;}`]*?(?<![\w-])(\d*\.?\d+m?s)\b/g)].map((m) => m[1]).filter((v) => !/^0m?s$/.test(v));

/** Mounts the plugin in `dir` in a headless browser and returns the measurements and the verdict. */
export async function measureMotion(dir, { desktop = DESKTOP } = {}) {
  const { chromium } = createRequire(join(desktop, 'package.json'))('playwright-core');
  const mf = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const code = readFileSync(join(dir, mf.main || 'main.js'), 'utf8');
  const css = readFileSync(join(desktop, 'frontend/src/styles/base.css'), 'utf8');
  // The host's own code for what CSS cannot do (ctx.ui.slideFrom, taking a played data-motion value off), not a copy of it.
  const host = createRequire(join(desktop, 'package.json'))('esbuild').buildSync({
    stdin: { contents: "export { slideFrom } from './pluginMotion'; export { markPluginSurface } from './pluginSurfaces'", resolveDir: join(desktop, 'frontend/src/amadeus/plugins'), loader: 'ts' },
    bundle: true, format: 'iife', globalName: '__host', write: false, alias: { '@lcl': resolve(desktop, '../lcl') },
  }).outputFiles[0].text;
  const browser = await chromium.launch();
  try {
    const open = async ({ reduced = false, fadeOnly = false } = {}) => {
      const page = await browser.newPage({ viewport: { width: 900, height: 700 }, reducedMotion: reduced ? 'reduce' : 'no-preference' });
      await page.setContent('<!doctype html><html><head></head><body><div id="view" style="height:680px;overflow:auto"></div></body></html>');
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: host });
      await page.evaluate(bootPage, { code, fadeOnly });
      await page.waitForTimeout(900); // the first paint, saved data and any opening animation are over
      return page;
    };
    const [page, calm, fade] = await Promise.all([open(), open({ reduced: true }), open({ fadeOnly: true })]);
    const loaded = await page.evaluate(() => ({ views: window.__views, errors: window.__errors, rows: window.__rows().map(window.__key), next: !!window.__next() }));
    const usable = loaded.rows.length === 5 && loaded.next;
    const out = { loaded, usable, literal: literalMs(code), tokens: (code.match(/var\(--(?:duration|ease|menu-enter|collapse)[\w-]*/g) || []).length, hostEnter: (code.match(/data-motion|dataset\.motion/g) || []).length, keyframes: (code.match(/@keyframes/g) || []).length };
    if (usable) {
      const turn = (p) => p.evaluate(() => window.__watch(() => window.__next().click()));
      out.turn = await turn(page);
      await page.waitForTimeout(200);
      out.tick = await page.evaluate(() => window.__watch(() => window.__tick(1)));
      out.calm = await turn(calm);
      out.fade = await turn(fade);
      out.errors = await page.evaluate(() => window.__errors);
    }
    const turned = !!out.turn && out.turn.keys.join() !== loaded.rows.join();
    const enter = (out.turn?.list || []).filter((a) => (a.row >= 0 || a.wraps) && moves(a));
    // A row other than the ticked one (or the whole list) that enters again: same page, nothing new there.
    const again = (out.tick?.list || []).filter((a) => a.kind !== 'CSSTransition' && moves(a) && (a.wraps || (a.row >= 0 && a.row !== 1)));
    // Under reduced motion everything is in place from the second frame on (~40 ms leaves room for an async redraw).
    const lateIn = (w) => (w?.dim || []).filter(([t, gone]) => t > 40 && gone > 0).map(([t]) => t);
    const late = [...lateIn(out.calm), ...lateIn(out.fade)];
    const bar = (out.tick?.list || []).filter((a) => a.text === 0 && a.row < 0 && a.props.some((p) => /width|transform|scale|inline|right|clip/i.test(p)));
    const longest = Math.max(0, ...enter.map((a) => a.ms + a.delay));
    const verdict = { loads: usable && !loaded.errors.length, turned, ticks: !!out.tick?.changed, turn: enter.length > 0, replay: again.length > 0, late: late.length > 0, bar: bar.length > 0, long: longest > 300, longest: Math.round(longest) };
    return { ...out, verdict, ok: verdict.loads && turned && verdict.ticks && verdict.turn && verdict.bar && !verdict.replay && !verdict.late && !verdict.long };
  } finally { await browser.close(); }
}

export const motionLine = (m) => {
  const v = m.verdict;
  if (!v.loads) return `✗ 产物用不起来(视图 ${m.loaded.views.join(',') || '无'};一页 ${m.loaded.rows.length} 行;下一页${m.loaded.next ? '有' : '没有'};报错 ${m.loaded.errors.slice(0, 2).join(' / ') || '无'})`;
  return `翻页${v.turned ? '' : '(✗ 没翻过去)'}${v.turn ? `动了(最长 ${v.longest}ms${v.long ? ' ✗ 太长' : ''})` : '✗ 没动'};打勾${v.ticks ? '' : '(✗ 没反应)'}${v.replay ? '✗ 整页重放' : '不重放'};减少动效${v.late ? '✗ 晚一拍才出来' : '直接到位'};`
    + `进度条${v.bar ? '在走' : '✗ 没动'};写死时长 ${m.literal.length} 处,宿主 token ${m.tokens} 处,data-motion ${m.hostEnter} 处,关键帧 ${m.keyframes} 段`;
};

export async function pluginMotionLive({ run, workspace, OUT, root, phone, tokensOf, ttft }) {
  const DIR = join(workspace, 'packing-list');
  const ev = await run(`live-pluginmotion-${Date.now()}`, MOTION_ASK, 1_200_000, { enabledSkillIds: ['local:forsion-plugin'], skillsConfigured: true }, 'desktop/live-harness', undefined, undefined, undefined, { clientCapabilities: ['plugin.sandbox'], phone: phone(DIR) });
  const base = { output: ev.content, ttftMs: ttft(ev), tokens: tokensOf(ev), toolCalls: ev.toolCalls };
  let m, main = '', failed = '';
  try { m = await measureMotion(DIR); main = readFileSync(join(DIR, JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8')).main || 'main.js'), 'utf8'); } catch (e) { failed = `✗ 量不了:${e.message}`; }
  let parts = [];
  try { const ui = await import(pathToFileURL(join(root, 'skills/forsion-plugin/tools/ui-reinvent.mjs')).href); parts = ui.scanUi(ui.pluginUiFiles(DIR)); } catch { /* reported as none */ }
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'pluginmotion-evidence.json'), JSON.stringify({ measured: m, failed, parts, said: ev.content, main }, null, 2));
  return { ok: !ev.error && !failed && !!m?.ok, detail: ev.error || failed || `${motionLine(m)};自画 ${parts.map((g) => `${g.kind}×${g.count}`).join(' ') || '0 条'};工具 ${ev.toolCalls.length} 次`, ...base };
}

// ── by hand ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The same list written several ways; the verdicts must tell them apart. */
const sample = (style, { rowAttr = "''", listAttr = "''", guard = 'true', keepBar = false }) => `
ctx.addStyle(\`.pl-bar{height:6px;background:var(--border)}.pl-bar i{display:block;height:100%;background:var(--accent);transition:width .3s}${style}\`)
ctx.registerView({ id: 'main', title: 'List', mount(el) {
  let page = 0, turned = false; const done = new Set(), all = Array.from({ length: 12 }, (_, i) => '物品' + String.fromCharCode(65 + i))
  const kept = ${keepBar} && el.appendChild(document.createElement('div')), box = el.appendChild(document.createElement('div'))
  if (kept) { kept.className = 'pl-bar'; kept.append(document.createElement('i')) }
  const draw = () => {
    const move = turned && ${guard}, wide = done.size / 12 * 100 + '%'; turned = false
    if (kept) kept.firstChild.style.width = wide
    box.innerHTML = (kept ? '' : '<div class="pl-bar"><i style="width:' + wide + '"></i></div>') + '<div class="pl-list" ' + (${listAttr}) + '>' + all.slice(page * 5, page * 5 + 5).map((t, i) => '<div class="pl-row" ' + (${rowAttr}) + '><button>' + (done.has(t) ? '✓' : '○') + '</button><span>' + t + '</span></div>').join('') + '</div><button data-p="-1">上一页</button><button data-p="1">下一页</button>'
    box.querySelectorAll('.pl-row').forEach((r, i) => { r.onclick = () => { const t = all[page * 5 + i]; done.has(t) ? done.delete(t) : done.add(t); draw() } })
    box.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => { page = Math.max(0, Math.min(2, page + +b.dataset.p)); turned = true; draw() } })
  }
  draw()
} })`;
const RISE = '@keyframes pl-rise{from{opacity:0;translate:0 8px}}';
const STAGGER = `${RISE}.pl-in{animation:pl-rise var(--duration-fast) var(--ease-surface) calc(var(--i)*25ms) backwards}`;
const ON = `move ? 'data-x style="--i:' + i + '"' : ''`;
export const SAMPLES = {
  still: { code: sample('', {}), want: { ticks: true, turn: false, replay: false, late: false, bar: false } },
  good: { code: sample(STAGGER.replace('.pl-in', '.pl-row[data-x]'), { rowAttr: ON, guard: '!(ctx.app.motion?.()?.reduce)', keepBar: true }), want: { ticks: true, turn: true, replay: false, late: false, bar: true, long: false } },
  replay: { code: sample(STAGGER.replace('.pl-in', '.pl-row'), { rowAttr: `'style="--i:' + i + '"'`, guard: 'true' }), want: { turn: true, replay: true } },
  host: { code: sample('', { listAttr: `move ? 'data-motion="list"' : ''`, keepBar: true }), want: { ticks: true, turn: true, replay: false, late: false, bar: true, long: false } },
  hostReplay: { code: sample('', { listAttr: `'data-motion="list"'`, keepBar: true }), want: { turn: true, replay: true } },
  handbook: { code: readFileSync(join(ROOT, 'skills/forsion-plugin/references/motion.md'), 'utf8').match(/```js\r?\n(ctx\.addStyle[\s\S]*?)```/)?.[1] ?? '', want: { ticks: true, turn: true, replay: false, late: false, bar: true, long: false } },
  slow: { code: sample(STAGGER.replace('.pl-in', '.pl-row[data-x]').replace('25ms', '60ms'), { rowAttr: ON }), want: { turn: true, replay: false, late: false, long: true } },
  late: { code: sample(STAGGER.replace('.pl-in', '.pl-row[data-x]') + '.pl-row[data-x]{animation-delay:calc(var(--i)*60ms)!important}', { rowAttr: ON }), want: { turn: true, replay: false, late: true, long: true } },
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) {
    let bad = 0;
    await Promise.all(Object.entries(SAMPLES).map(async ([name, s]) => {
      const dir = mkdtempSync(join(tmpdir(), 'plugin-motion-'));
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: `motion-${name}`, main: 'main.js' })); writeFileSync(join(dir, 'main.js'), s.code);
      const m = await measureMotion(dir), off = Object.entries(s.want).filter(([k, v]) => m.verdict[k] !== v);
      if (off.length || !m.verdict.loads || !m.verdict.turned) bad++;
      console.log(`${off.length ? '✗' : '✓'} ${name}: ${motionLine(m)}${off.length ? `  want ${JSON.stringify(s.want)}` : ''}`);
    }));
    process.exitCode = bad ? 1 : 0;
  } else {
    const dir = args.find((a) => !a.startsWith('--'));
    if (!dir) { console.error('usage: node scripts/lib/plugin-motion-live.mjs <plugin folder> [--json] | --selftest'); process.exit(2); }
    const m = await measureMotion(resolve(dir));
    console.log(args.includes('--json') ? JSON.stringify(m, null, 2) : `${m.ok ? '✓' : '✗'} ${motionLine(m)}`);
    process.exitCode = m.ok ? 0 : 1;
  }
}
