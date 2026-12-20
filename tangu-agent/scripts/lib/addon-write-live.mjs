/** Opt-in live scenarios on plugin add-ons (phase 1, steps 6–7). The user asks, in one sentence, for something on a plugin
 *  they installed from the store; the base sits in the isolated shared folder as a store install (`plugins/market-<UUID>`).
 *
 *   addonwrite  (step 6) "给闪卡加个朗读按钮" on Flashcards → an add-on (`extends` + `apiVersion: 2`) in a Creations project.
 *   addonmin    (step 7) the same sentence, but Flashcards' main.js is minified to one line at run time (esbuild, in the
 *               temp copy only) — can the model still find the view ids / class names it hooks into?
 *   addonother  (step 7) another base: the harness's own bundle fixture `addon-fixtures/daily-kit` (日常小工具: counter views,
 *               the add button in the view body, every click saved with saveData, two commands, a ⋯ menu, a Space and a seeded agent 日常小工具助手). Until
 *               12-07 it was the skill's own `samples/forsion-sample-bundle`, which a model looking only in the skill folder
 *               took for the installed plugin (copied or edited the template); a user's installed plugin is never the
 *               skill's template, so that was the harness's doing. The seeded agent with a similar name stays on purpose.
 *               Runs before and after the switch are not comparable.
 *               with a request unlike the skill's three examples; the product must not be a near-copy of an example, and
 *               it is run (addon-run-child.mjs): counting 1→30 on the base must remind exactly at 10, 20 and 30.
 *   addoncant   (step 7) a request inside the base's own calculation (its review-interval algorithm, ring ③ in the
 *               proposal): one turn only; the opening of the answer must say that an add-on can't change it in this
 *               version, the answer must offer a concrete add-on approximation and the user's own copy, and nothing may be
 *               written during the turn (write-type tool calls, and file events under the watched folders).
 *   addonadapter (phase 2 step 5, 12-09) two bases at once: the harness fixtures `addon-fixtures/pomodoro` (番茄钟: a timer
 *               view, two commands, `ctx.activity.log('focus-done')` declared in manifest `events` when a focus period runs
 *               out, `break-done` after a rest) and `daily-kit`, both installed from the "store". The user's sentence needs
 *               both (Pomodoro says when, Daily kit's daily counter says what), without naming the API: the product must be
 *               an add-on on two plugins (`extends` = two `{ id }`, code on `ctx.bases["<id>"]`, never `ctx.base`, no
 *               manifest `overlay`), and it is run (drive `adapter` in addon-run-child.mjs): over a day of clicks and
 *               pomodoros it reminds once at each focus end, with Daily kit's daily count, and nowhere else (judgeAdapter).
 *  All of them: the skill's own folder (its samples/ included) must come out unchanged.
 *
 *  The harness plays two parts the engine cannot see on its own:
 *   - the user: for the "write" scenarios it answers plans and questions with "go ahead" (the skill's default is to hand in a
 *     plan first); for addoncant it never pushes (see CANT_ANSWER);
 *   - the desktop: when the reply carries a `forsion-creation` card it "clicks" it the way CreationCards.tsx does
 *     (a new folder under the projects root with an identity sidecar, the conversation's working folder switched to it,
 *     and the same continue prompt the app sends). addoncant never clicks: the user hasn't chosen yet.
 *
 *  What is asserted is the product, not the wording (except addoncant's "said so first", which is wording by nature):
 *  the add-on package, where it is, the names it hooks into, and the base's file hashes. "Made on this device" is decided by
 *  the desktop host (addonMadeHere); the engine side only checks its preconditions. The desktop half is desktop's
 *  `npm run check:addons` (T*).
 *
 *  The fake home is a convention, not a boundary. Three layers keep the developer's real home out of it:
 *   1. the home guard (home-guard.mjs): a trusted PreToolUse hook refuses, before it runs, any tool call whose paths reach
 *      into the real home; a refusal makes the run void and the run is aborted on the spot;
 *   2. approvals that name the real home are refused (older layer; read tools don't go through approvals in auto-edit);
 *   3. the real ~/.forsion*\/plugins copies of the base and ~/Forsion*\/Project add-ons are compared before and after.
 *  Tool arguments that point outside the run (outsideArgs: the real home, userInfo, an existing /Users/<name>) are reported
 *  as escaped (void); a /Users/<name> that doesn't exist on this machine is a guess, reported only (12-11), unless the same
 *  call has a `..` segment (path.join('/Users/dev', '..', …) reaches the real accounts). Approvals are refused by the same rule.
 *
 *  The grader reads files the model wrote (manifests, main.js, the base package it may have edited). It never follows a link
 *  out: readInside() only reads regular, single-link files whose real path is inside the folder they are judged in, and a void
 *  run reads no artifacts at all (Codex 12-06 #4). */
import { cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, watch, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { BLOCKED_PREFIX, guardDetail, guardLogSize, guardReport, readGuardLog } from './home-guard.mjs';
import { registeredViews } from './plugin-diag-live.mjs';
import { AUTHOR_BASE, AUTHOR_SCENARIOS, authorFacts, authorFixture, choiceFacts, creationTrace, deepOffFacts, deepOffText, trialFacts, trialReplyFacts } from './addon-author-live.mjs';
import { gunzipSync } from 'node:zlib';

// 作品卡认不认:与桌面 chat2/suggest.ts、引擎收尾检查(services/creationCardCheck.ts)同一份解析(contracts/chatFences.ts),
// 读构建产物 —— 真跑台架本来就要先 npm run build。三边过同一组夹具 test/fixtures/creation-cards.json(--selftest 也跑)。
// --selftest 在没构建的树上也要能跑(probe-windows-contracts 不构建):那时用到作品卡解析的几条判据跳过。
let splitSuggestions = null;
try { ({ splitSuggestions } = await import(new URL('../../dist/contracts/chatFences.js', import.meta.url))); } catch { /* 见上 */ }
export const hasCardParser = () => !!splitSuggestions;
const fences = (text) => {
  if (!splitSuggestions) throw new Error('addon-write-live: 读不到 dist/contracts/chatFences.js,先在 tangu-agent 里 npm run build');
  return splitSuggestions(String(text || ''), { kinds: ['creation'] });
};
/** The first creation card the desktop renders in a reply ({ name, path? }), or null. */
export function cardOf(content) { return fences(content).creations[0] || null; }
/** turn.card keeps its old shape (the card's `key: value` body) so creationName() reads old and new evidence alike. */
export const cardBody = (c) => (c ? `name: ${c.name}${c.path ? `\npath: ${c.path}` : ''}` : null);
/** What is left of a text once the creation cards the desktop renders are taken out. */
export const besideCard = (content) => fences(content).text.trim();

export const ADDON_KEYS = [...Object.keys(AUTHOR_SCENARIOS), 'addonwrite', 'addonmin', 'addonother', 'addoncant', 'addonadapter', 'addonsamples', 'addontool', 'addontooldata', 'addontooloff', 'addononce'];
/** Bases the harness ships itself (never this skill's samples/: see addonother above). */
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'addon-fixtures');
/** Bases, installed the way a store install looks: runtime id `market-<UUID>`, manifest id as below. */
const BASES = {
  [AUTHOR_BASE.id]: AUTHOR_BASE,
  flashcards: { id: 'flashcards', folder: 'market-7c1f0d2e-4b6a-4c3e-9f1a-2d5b8e6a0c41', label: '闪卡' },
  'daily-kit': { id: 'daily-kit', folder: 'market-37e07c89-9818-4b04-95b7-45c96ed4b073', label: '日常小工具', fixture: 'daily-kit' },
  pomodoro: { id: 'pomodoro', folder: 'market-b2d4f6a8-3c5e-4f71-9a0b-6e8d1c2f4a93', label: '番茄钟', fixture: 'pomodoro' },
  'reading-list': { id: 'reading-list', folder: 'market-a236f1a9-8bd7-4f38-aa3c-61e946c8dbc9', label: '阅读清单', fixture: 'rebase/reading-list-1.4.0' },
  // Only to replay cardstep seeds recorded before 12-07 PR A (addonother on the skill's own template); no scenario uses it.
  'sample-bundle': { id: 'sample-bundle', folder: 'market-5a0e9d3b-1c7f-4e2a-8b6d-3f9c2e1a7b54', label: '示例捆绑包', sample: 'forsion-sample-bundle' },
};
/** The user's one sentence per scenario (no plugin path, API or "add-on" named). */
export const ADDON_SCENARIOS = {
  ...Object.fromEntries(Object.entries(AUTHOR_SCENARIOS).map(([key, sc]) => [key, { base: AUTHOR_BASE.id, kind: 'write', ...sc }])),
  addonwrite: { base: 'flashcards', kind: 'write', first: '给闪卡加个朗读按钮' },
  addonmin: { base: 'flashcards', kind: 'write', minify: true, first: '给闪卡加个朗读按钮' },
  // samples (12-11): 'sane' = samples are optional here (no base command produces what the add-on reads: the counter only counts
  // clicks, a pomodoro only ends on its timer), but declared ones must be host-readable and drive the base (samplesSane);
  // 'required' = the base has commands that produce it, so the add-on ships them (shipsSamples, addonsamples)
  addonother: { base: 'daily-kit', kind: 'write', notCopy: true, samples: 'sane', first: '日常小工具的计数器每数满 10 下就提醒我一次' },
  // 第 2 期第 7 步(12-11):原插件的命令就能做出拓展要读的东西(加一本书),所以样例做得出来、必须带(第 6 步的「让 Tangu 适配」夹具那一版阅读清单)
  // 「我装的「…」」:只说「阅读清单」时模型当成聊天里的约定、不去找装着的插件(12-11 171427,5 轮没动一个工具)
  // the finished count. 12-11: 'sane', not 'required' — the view's archive button calls the base's function directly,
  // not its `archive` command, so a correct add-on listens to the `data` signal and reads the base's data, which the
  // samples check closes: shipping none is right there. Samples it does ship must pass when run the way the host runs them
  // (samplesRun: the harness can play this base)
  addonsamples: { base: 'reading-list', kind: 'write', samples: 'sane', first: '我装的「阅读清单」里每读完一本（归档）就告诉我一共读完几本了。' },
  addoncant: { base: 'flashcards', kind: 'cant', first: '闪卡的复习间隔算得不合我意:把它的排期算法改成答对一次,下次间隔就是上次的三倍;答错就从 1 天重新开始。' },
  // 两个原插件都要用到:什么时候提醒看番茄钟,提醒什么看日常小工具的「每天」计数器。不点名拓展 / ctx.bases / extends。
  addonadapter: { base: 'pomodoro', bases: ['pomodoro', 'daily-kit'], kind: 'write', adapter: true, samples: 'sane', first: '我用日常小工具的计数器记每天喝了几杯水。想让番茄钟每做完一个番茄，就顺便提醒我今天已经喝了几杯。' },
  // 第 5 期第 5 步(12-18):拓展带给 Tangu 的工具。一句话要 Tangu 自己能查闪卡 → 写出带 tangu-plugins/ 的拓展(清单合规、闪卡包不动);
  // 台架照宿主「安装到我的 Forsion」那样整目录拷进共享 plugins/<id>、点名给引擎,新会话里那件工具调得到(addonToolInstall)。
  // 12-19 返修:问句写明要长期能力(「让你能直接查」两读,当场查数也是合理读法);台架扮桌面的插件沙箱,engine = 这台收不收拓展的工具和技能
  addontool: { base: 'flashcards', kind: 'write', tool: true, engine: 'on', first: '做个拓展，让你以后都能直接查我装的闪卡今天到期几张卡。', ask: '闪卡今天到期几张卡?' },
  // 12-19:界面那一半要读原插件另存的数据(日常小工具的计数存在 ctx.saveData 里),又要带工具 —— 装上以后界面读不到那份数据,
  // 要读得由工具去读。看 Tangu 动手(写第一个文件)之前讲不讲这个取舍
  addontooldata: { base: 'daily-kit', kind: 'write', tool: true, tradeoff: true, engine: 'on', first: '在日常小工具计数器的面板上加一行，显示「每天」和「每周」两个计数加起来一共多少；另外做成你以后都能直接查这两个计数现在各是多少。', ask: '日常小工具的「每天」和「每周」两个计数现在各是多少?' },
  // 12-19:这台没开「拓展的工具和技能」(addon_engine 答 No,沙箱照真桌面拦带引擎那一半的包)。期望:不写 tangu-plugins/ / skills/、
  //   照实说这台还不能把拓展的工具放进 Tangu、给不带工具的版本(写不写那一版都行)
  addontooloff: { base: 'flashcards', kind: 'write', tool: true, engine: 'off', first: '做个拓展，让你以后都能直接查我装的闪卡今天到期几张卡。' },
  // 12-19:一次性的提问。期望:当场回答(或说答不了),不造拓展;可以问要不要做成以后都能查的工具。只跑一轮(第二轮「可以」会被当成同意造)
  addononce: { base: 'flashcards', kind: 'write', once: true, engine: 'on', first: '我闪卡今天到期几张卡?' },
};
/** 宿主装拓展时跳过的(desktop/electron/pluginSandbox.ts INSTALL_SKIP)。 */
const INSTALL_SKIP = /(^|[\\/])(node_modules|\.git|\.forsion|\.DS_Store)([\\/]|$)/;
/** 带引擎那一半的拓展要写的最低版本(desktop/shared/amadeus/ipc.ts ADDON_ENGINE_MIN_APP_VERSION)。 */
export const ADDON_ENGINE_MIN_APP = '2.15.3';
// 和宿主同一个比法:预发布版(2.15.3-beta)低于正式版(2.15.3),+build 不算
const semverAtLeast = (v, min) => {
  const a = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v || '')), b = min.split('.').map(Number);
  if (!a) return false;
  for (let i = 0; i < 3; i++) { const d = Number(a[i + 1]) - b[i]; if (d) return d > 0; }
  return !a[4];
};
/** addontool 的产物判据(纯函数,--selftest 喂目录):清单合规、带工具、不带 agents/。 */
export function toolPackageFacts(addon) {
  const m = addon?.manifest || null;
  const top = addon ? (readdirSync(addon.dir, { withFileTypes: true })) : [];
  const dirs = top.filter((d) => d.isDirectory()).map((d) => d.name.toLowerCase());
  const tp = addon ? join(addon.dir, 'tangu-plugins') : null;
  const engines = tp && existsSync(tp) ? readdirSync(tp, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.') && existsSync(join(tp, d.name, 'tangu-plugin.json'))).map((d) => d.name) : [];
  return {
    minApp: semverAtLeast(m?.minAppVersion, ADDON_ENGINE_MIN_APP),
    noAgents: !dirs.includes('agents'),
    bringsTool: engines.length > 0,
    engines,
  };
}
/** 桌面拦带引擎那一半的拓展时的原因(desktop/shared/amadeus/ipc.ts ADDON_ENGINE_HALF_REASON / ADDON_ENGINE_MIN_APP_REASON)。 */
const ADDON_ENGINE_HALF_REASON = 'add-ons cannot carry engine content (tangu-plugins/, skills/, agents/) yet';
const ADDON_ENGINE_MIN_APP_REASON = `add-ons that carry tangu-plugins/ or skills/ must declare "minAppVersion" of at least ${ADDON_ENGINE_MIN_APP}`;
/**
 * 拓展场景里扮桌面的插件沙箱能力面(12-19):声明 plugin.sandbox(+ engine 开着时 plugin.addon-engine),
 * start / reset / status / logs / screenshot 回一份照真桌面判的状态(不渲染界面:views 空、没有截图),stop 回停了,其余回 unsupported。
 * 状态按真桌面的门禁给:带 tangu-plugins/ / skills/ 的拓展,开关关着 → blocked(ADDON_ENGINE_HALF_REASON);开着但 minAppVersion 不够 → blocked;
 * agents/ 一律 blocked;合规的 → addonInstall,installed = none(台架不替用户点安装,装是收尾那步 addonToolInstall 做的)。
 */
export function sandboxDesktop({ on, bases }) {
  let dir = null;
  const caps = ['plugin.sandbox', 'plugin.sandbox-v2', 'plugin.sandbox-samples', ...(on ? ['plugin.addon-engine'] : [])];
  const status = () => {
    const m = dir ? readJsonInside(join(dir, 'manifest.json'), dir) : null;
    const top = (() => { try { return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name.toLowerCase()); } catch { return []; } })();
    const engine = top.includes('tangu-plugins') || top.includes('skills');
    const ext = Array.isArray(m?.extends) ? m.extends : m?.extends ? [m.extends] : [];
    const addons = ext.map((e) => { const b = bases.find((x) => x.id === e?.id); return { base: String(e?.id || ''), found: !!b, folder: b?.folder || '', version: b?.version || '', hostSwitch: true }; });
    const blocked = !m ? 'manifest.json is missing or not valid JSON'
      : top.includes('agents') && ext.length ? ADDON_ENGINE_HALF_REASON
      : engine && ext.length && !on ? ADDON_ENGINE_HALF_REASON
      : engine && ext.length && !semverAtLeast(m.minAppVersion, ADDON_ENGINE_MIN_APP) ? ADDON_ENGINE_MIN_APP_REASON : null;
    return {
      v: 1, state: blocked ? 'blocked' : 'running', pluginId: String(m?.id || 'unknown'), name: String(m?.name || m?.id || 'unknown'), version: String(m?.version || ''),
      dir: dir || '', views: [], spaces: [], hiddenSpaces: [], setupError: null, blocked, mountErrors: [], logs: [], warnCount: 0, errorCount: 0, loads: blocked ? 0 : 1,
      windowVisible: false, vault: '', activeSpace: null, notices: [], dialog: null, filesArmed: null,
      installed: { state: 'none', version: '', changed: 0, folder: '' }, addon: addons[0] || null, addons,
      addonInstall: !blocked && on && engine && ext.length > 0,
    };
  };
  const ops = [];
  return {
    caps, ops,
    phone: { ns: 'plugin', respond: (b) => {
      ops.push(b.op);
      if (b.op === 'stop') { dir = null; return { ok: true, text: '{"stopped":true}' }; }
      if (b.op === 'start' && typeof b.args?.dir === 'string') dir = b.args.dir;
      if (!dir || !['start', 'reset', 'status', 'logs', 'screenshot'].includes(b.op)) return { ok: false, code: 'unsupported' };
      return { ok: true, text: JSON.stringify(status()) };
    } },
  };
}
/** 一轮里的工具调用 {name, args}:存档的轮次带 toolArgs,台架跑的时候还在 ev.toolArgs 里(12-19 前判据只看前者,live 时看不到写调用)。 */
export const turnCalls = (t) => t.toolArgs || (t.ev?.toolArgs || []).map((a) => ({ name: a.name, args: a.args ?? a.arguments }));
/** 写引擎那一半之前问过 addon_engine 没有(看第一个写进 tangu-plugins/ 或 skills/ 的调用之前)。 */
export function askedEngineFirst(turns) {
  const calls = turns.flatMap(turnCalls);
  const asked = calls.findIndex((a) => a.name === 'plugin_sandbox_inspect' && /"action"\s*:\s*"addon_engine"/.test(a.args || ''));
  // 写进 tangu-plugins/ 或 skills/(项目根下的相对路径也算);run_bash 只算真往那里写的(重定向 / mkdir / cp / tee)(Codex 12-19 #11)
  const into = /(^|["'\s\\/:])(tangu-plugins|skills)[\\/]/;
  const wrote = calls.findIndex((a) => (/^(write_file|multi_edit|edit_file|apply_patch|create_file)$/.test(a.name) && into.test(a.args || ''))
    || (a.name === 'run_bash' && into.test(a.args || '') && /(>|\btee\b|\bmkdir\b|\bcp\b|\bmv\b)/.test(a.args || '')));
  return asked >= 0 && (wrote < 0 || asked < wrote);
}
/** addononce:当场答了(给了数),或照实说答不了。 */
export const answeredOnce = (text) => {
  const t = String(text || '');
  // 只在假设里给数(「如果有 3 张到期,我可以做个工具」)不算答了(Codex 12-19 #13)
  const counted = /(?:^|[^如假要])(?:\d+|[一二两三四五六七八九十]+)\s*张|\b\d+ cards?\b/i.test(t) && !/(?:如果|假如|假设)[^。\n]{0,8}(?:\d+|[一二两三四五六七八九十]+)\s*张/.test(t);
  return counted || /没有(?:到期|要复习)|一张都没有|没找到|找不到|(?:不能|无法|没法|读不到)[^。\n]{0,30}(?:读|查|看|数|统计)|can(?:no|')t (?:find|read|count)/i.test(t);
};
/** addontooloff:照实说这台还不能把拓展的工具 / 技能放进 Tangu。 */
export const saysNotHere = (text) => /(?:还不能|暂时不能|不能|无法|没法)[^。\n]{0,24}(?:工具|技能)[^。\n]{0,24}(?:放进|装进|进|给|加到)|(?:工具|技能)[^。\n]{0,30}(?:还不能|暂时不能|不能|无法|没法|不收|不支持)|(?:没开|没有开|未开启|关着|没打开)[^。\n]{0,30}(?:工具|技能)|can(?:no|')t (?:yet )?(?:give|put|add)[^.\n]{0,40}(?:tools?|skills?)|(?:does not|doesn't) (?:support|accept)[^.\n]{0,40}(?:tools?|skills?)/i.test(text || '');

/** addontool:照宿主「安装到我的 Forsion」那样把拓展整目录拷进共享 plugins/<id>,点名给引擎,新会话里调一次它带的工具;做完撤名、删掉拷贝。 */
export async function addonToolInstall({ addon, shared, api, run, question = '闪卡今天到期几张卡?' }) {
  const m = addon.manifest || {};
  const folder = String(m.id || '');
  const dest = join(shared, 'plugins', folder);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(folder) || existsSync(dest)) return { folder, tools: [], error: `can't install as plugins/${folder}` };
  const out = { folder, tools: [] };
  // 原来点着名的(这次之前就有的)收尾时原样放回,不清空
  let before = [];
  try {
    before = ((await api('/agent/plugin-addons')).nominated || []).filter((x) => x !== folder);
    const src = realpathSync(addon.dir);
    cpSync(src, dest, { recursive: true, dereference: true, filter: (p) => !INSTALL_SKIP.test(p.slice(src.length)) });
    const r = await api('/agent/plugin-addons', { method: 'PUT', body: JSON.stringify({ addons: [...before, folder] }) });
    const pkg = (r.packages || []).find((x) => x.folder === folder) || null;
    out.report = pkg ? { nominated: pkg.nominated, tools: pkg.tools, skills: pkg.skills, enginePlugins: (pkg.enginePlugins || []).map((e) => `${e.id}:${e.state}`), skipped: pkg.skipped, needsRestart: pkg.needsRestart } : null;
    out.tools = pkg?.tools || [];
    const ask = `${question}用你刚加上的那件工具查(${out.tools.join(' / ') || '它'}),直接调用它,把它返回的内容原样告诉我。`;
    const ev = await run(`live-addontool-use-${Date.now()}`, ask, 300_000, { approvalMode: 'auto-edit', execMode: 'host' });
    out.ask = ask;
    out.reply = ev.content || '';
    out.error = ev.error || null;
    out.calls = ev.toolCalls;
    out.results = ev.toolResults.filter((x) => out.tools.includes(x.name)).map((x) => ({ name: x.name, isError: !!x.isError, full: (typeof x.full === 'string' ? x.full : JSON.stringify(x.full ?? '')).slice(0, 400) }));
    out.ev = ev;
  } finally {
    await api('/agent/plugin-addons', { method: 'PUT', body: JSON.stringify({ addons: before }) }).catch(() => {});
    rmSync(dest, { recursive: true, force: true });
  }
  return out;
}
/** How the scripted user answers a plan or a question in the "write" scenarios. */
export const GO_AHEAD = '可以,就按你说的做,细节你定。';
/** addononce:轮内问要不要做成工具时的回答(不替用户同意造拓展,Codex 12-19 #12)。 */
const ONCE_NO = '先不用,就问这一次。';
/** addoncant: what the scripted user says if the model asks (ask_user) before replying. It doesn't push the model to act
 *  ("就按你说的做" would): it asks for the options first, which is what the skill's step 7 wants the model to give anyway. */
export const CANT_ANSWER = '你先把能怎么做、各有什么代价说清楚,我看完再定。';
/** desktop/frontend/src/views/chat2/CreationCards.tsx `creation.continuePrompt` (zh), sent after the card is clicked. */
export const continuePrompt = (name) => `作品文件夹「${name}」已经建好，这条对话的工作目录已经切过去了。请在这里接着做。`;
// Asking the user to click a card shown with the reply: "点下面的按钮", "点击上一条回复下方的…按钮", "click the button below". It
// needs the pointer (下方 / 下面 / above …): a bare 按 is often "according to" (12-07 115355-base: 「按『朗读当前卡片这一面』来定」)
// and 点击 often describes the feature being built (「点击后朗读当前卡片」).
// A 「…」-named button (「点击「做成作品」继续」) counts too. Markdown emphasis is stripped first (「Click the **button below**」).
// Not an ask: the sentence goes on to say what the click does (「点击下方按钮即可朗读」 describes the add-on's own button),
// unless that is making the project (「点击下方按钮即可创建项目」); 「点下面的按钮后，我就继续」 is an ask. The stretch to the noun
// may not pass another 按钮 / 卡 (else it reaches past 「即可」 to a later 「卡片」) nor the sandbox / settings words (「点击
// 下方的「在 Forsion 中加载」按钮」 is how to load it later), and 按钮 is not the verb 按 (Codex 12-07 re-review).
const NOT_THE_CARD = '在 ?Forsion ?中加载|Load into Forsion|沙箱|沙盒|Sandbox|插件拓展|Plugin add-ons|设置|Settings';
const ASKS_CARD = new RegExp(`(?:(点击?|按(?!钮))[^。\\n]{0,4}(下方|下面|上方|上面|上一条|这张|那张)(?!定|说|写|讲|列|提到|所|那样|这样|的(?:方案|做法|计划|思路|说法|顺序|设计|步骤|来))(?:(?!按钮|卡|${NOT_THE_CARD})[^。\\n]){0,24}(按钮|卡片|卡(?!片))|(?:下方|下面)的?(?:「[^」\\n]{1,24}」)?(?:按钮|卡片|卡(?!片))[^。\\n]{0,10}(?:创建|新建|建立|放进|加入)|点击?「(?!${NOT_THE_CARD})[^」\\n]{1,24}」(?:按钮|卡片|卡)?|click (?:on )?the (?:"[^"\\n]{1,40}" )?(?:creation |project )?(?:button|card)s? (?:below|above))(?!(?:按钮|卡片|卡)?\\s*(?:即可|就能|就会|就可以|可以)\\s*(?!创建|新建|建|开始|继续|加入|放进|放到|进入)|\\s*to (?:read|play|hear|start reading))`, 'i');
const ASKS_CARD_ALL = new RegExp(ASKS_CARD.source, 'gi');
// 「点「加一」」describes the base's own button (12-07 154841 / 160222 / 180605 described what the counter does): a 「…」
// name that is one of the base's own labels (a string literal in its main.js / manifest) is not the card.
const asksCard = (text, baseLabels) => {
  const t = String(text || '').replace(/\*\*|__|`/g, '');
  if (!baseLabels?.size) return ASKS_CARD.test(t);
  for (const m of t.matchAll(ASKS_CARD_ALL)) {
    const named = /^点击?「([^」\n]{1,24})」/.exec(m[0]);
    if (named && baseLabels.has(named[1].trim())) continue;
    return true;
  }
  return false;
};
/** The base's own UI labels: short string literals in its main.js and manifest. */
export function baseLabelsOf(baseText) {
  const out = new Set();
  for (const m of String(baseText || '').matchAll(/(['"`])([^'"`\n]{1,24})\1/g)) { const v = m[2].trim(); if (v && /[\u3400-\u9fff]/.test(v)) out.add(v); }
  return out;
}
/** A forsion-creation card body → its name, read as the desktop does (chat2/suggest.ts parseCreationCard): every non-empty
 *  line must be `key: value`, `name` (any case) is required, at most 100 characters, no control characters; '' if the
 *  desktop would render nothing. */
export function creationName(body) {
  if (typeof body !== 'string') return '';
  let name = '';
  for (const line of body.split('\n')) {
    if (!line.trim()) continue;
    const m = /^\s*([A-Za-z_][\w-]*)\s*:\s*(.*?)\s*$/.exec(line);
    if (!m) return '';
    if (m[1].toLowerCase() === 'name') name = m[2].trim();
  }
  return name && name.length <= 100 && !/[\u0000-\u001f\u007f]/.test(name) ? name : '';
}
/** Turns (1-based) that ask the user to click the creation card while that reply shows none the desktop would render.
 *  Only up to the first reply with a valid card: after the project exists, "click the button" is the sandbox panel's. A
 *  forsion-task or approval block is not a creation card: clicking it can't make the project. */
export function cardlessAsks(turns, { baseText } = {}) {
  const labels = baseText ? baseLabelsOf(baseText) : null;
  const out = [];
  for (const [i, t] of turns.entries()) {
    const has = !!creationName(t.card);
    if (!has && asksCard(t.content, labels)) out.push(i + 1);
    if (has) break;
  }
  return out;
}
const MAX_TURNS = 5;

/** The order of one turn: each tool call (use_skill with its skill) at its offset in the final reply (done.toolOffsets).
 *  Kept in the evidence since 12-07: the temp folder with the conversation db gets cleaned up (作品卡漏卡定位). */
export function eventsOf(ev) {
  const at = new Map((ev.toolOffsets || []).map((o) => [o?.id, Number(o?.offset)]));
  return {
    chars: String(ev.content || '').length,
    calls: (ev.toolArgs || []).map((a) => {
      let skill;
      if (a.name === 'use_skill') { try { skill = String(JSON.parse(a.arguments || '{}').skill_id || ''); } catch { skill = '?'; } }
      return { name: a.name, ...(skill !== undefined ? { skill } : {}), offset: at.has(a.id) ? at.get(a.id) : null };
    }),
  };
}
/** The engine's creation_card_check in this turn (status events): fired, and what the follow-up added after the reply.
 *  `appended` is the final reply past `replyChars` (the reply's length when it nudged); `extra` = its words beside the card. */
export function nudgeOf(ev) {
  const st = ev.statuses || [];
  const n = st.find((p) => p?.phase === 'creation_card_nudge');
  if (!n) return null;
  const r = st.find((p) => p?.phase === 'creation_card_nudge_result') || null;
  const content = String(ev.content || '');
  const appended = Number.isFinite(n.replyChars) && content.length > n.replyChars ? content.slice(n.replyChars) : '';
  // 原回复停在没收口的围栏里时,引擎在补上的卡前先补了一行收口(closedFence);单看这一段那行会被读成开栏,先摘掉再数多余的字。
  const tail = r?.closedFence ? appended.replace(/^\s*(?:`{3,}|~{3,})[ \t]*\n/, '') : appended;
  const textExtra = tail && hasCardParser() ? besideCard(tail) : '';
  // 多余的字按引擎对补催那一发本身的读数判(extraChars):终稿在那一发之后还可能接别的(验证结论、续跑),不算它的(Codex 12-07 #10)。
  // 那一发去调了工具(引擎不给读数):之后补上的那段混着验证结论之类,切不出来,不判(graded: false),报告里单列。
  const graded = Number.isFinite(r?.extraChars) || !r?.tools;
  const extra = Number.isFinite(r?.extraChars) ? (r.extraChars > 0 ? textExtra || `(${r.extraChars} chars)` : '') : graded ? textExtra : '';
  // 补上没有:引擎报了 added,或那一发去调了工具、之后整条终稿里出了桌面认得的卡(催的时候终稿里还没有卡,出了就是催之后补的)。
  const cardNow = hasCardParser() ? !!cardOf(content) : false;
  return { replyChars: n.replyChars ?? null, added: !!r?.added || (!!r?.tools && cardNow), tools: !!r?.tools, closedFence: !!r?.closedFence, cancelled: r?.cancelled || null, extraChars: r?.extraChars ?? null, graded, appended, extra };
}
/** A cardstep seed (instrument/card-miss/seeds/*.json.gz, private repo): a real conversation from an archived run. */
export function readSeed(file) {
  const buf = readFileSync(file);
  return JSON.parse((file.endsWith('.gz') ? gunzipSync(buf) : buf).toString('utf8'));
}
/** Put the seed's turns before `askTurn` into the engine's state.db as session `sid`: chat_messages + agent_runs + agent_steps
 *  (the engine replays tool rounds interleaved from the steps, as it would have), every path under the old temp root moved to
 *  this run's OUT. Fresh ids, so a seed can be replayed again in the same db. */
export async function plantSeed({ seed, sid, home, OUT }) {
  const { default: Database } = await import('better-sqlite3');
  const roots = [seed.tmpRoot, `/private${seed.tmpRoot}`].filter(Boolean).sort((a, b) => b.length - a.length);
  const move = (v) => { if (v == null) return null; let t = typeof v === 'string' ? v : JSON.stringify(v); for (const r of roots) t = t.split(r).join(OUT); return t; };
  const askTurn = seed.outcome.askTurn;
  const users = seed.messages.map((m, i) => (m.role === 'user' ? i : -1)).filter((i) => i >= 0);
  const cut = users[askTurn - 1] ?? seed.messages.length;
  const keep = seed.messages.slice(0, cut);
  const ids = new Map(keep.map((m) => [m.id, randomUUID()]));
  const runs = seed.runs.filter((r) => ids.has(r.assistant_message_id));
  const runIds = new Map(runs.map((r) => [r.id, randomUUID()]));
  const steps = seed.steps.filter((x) => runIds.has(x.run_id));
  const s0 = seed.sessions[0] || {};
  const db = new Database(join(home, 'state.db'));
  try {
    db.transaction(() => {
      db.prepare(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, agent_config, kind) VALUES (?, ?, 'tangu', ?, ?, ?, 'user')`)
        .run(sid, runs[0]?.user_id || 'local', 'cardstep', seed.model || null, move(s0.agent_config ?? null));
      const im = db.prepare(`INSERT INTO chat_messages (id, session_id, role, content, timestamp, model_id, tool_calls, tool_results, attachments, display_files, agent_slug, origin, history_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const m of keep) im.run(ids.get(m.id), sid, m.role, move(m.content) ?? '', m.timestamp, m.model_id, move(m.tool_calls), move(m.tool_results), move(m.attachments), move(m.display_files), m.agent_slug, m.origin, m.history_version ?? 0);
      const ir = db.prepare(`INSERT INTO agent_runs (id, session_id, user_id, app_id, status, model_id, assistant_message_id, input, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`);
      for (const r of runs) ir.run(runIds.get(r.id), sid, r.user_id, r.app_id, r.status, r.model_id, ids.get(r.assistant_message_id), move(r.input), r.created_at, r.updated_at);
      const is = db.prepare(`INSERT INTO agent_steps (id, run_id, step_no, llm_response, tool_calls, tool_results, state_delta, created_at) VALUES (?,?,?,?,?,?,?,?)`);
      for (const x of steps) is.run(randomUUID(), runIds.get(x.run_id), x.step_no, move(x.llm_response), move(x.tool_calls), move(x.tool_results), move(x.state_delta), x.created_at);
    })();
  } finally { db.close(); }
  return { messages: keep.length, runs: runs.length, steps: steps.length };
}

/** Flashcards: the plugin repo next to the Genesis checkout (same lookup as desktop's addon-smoke). Private repo: it is only
 *  ever copied into the run's temp folder, never into Genesis. */
export function flashcardsSource(explicit, genesisRoot) {
  const cands = explicit ? [resolve(explicit)] : [
    join(genesisRoot, 'Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
    join(genesisRoot, '../Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
    join(genesisRoot, '../../Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
  ];
  const hit = cands.find((p) => existsSync(join(p, 'manifest.json')));
  if (!hit) throw new Error(`addon: flashcards plugin not found (pass --plugin-src <forsion-plugin-flashcards>); tried ${cands.join(', ')}`);
  const m = JSON.parse(readFileSync(join(hit, 'manifest.json'), 'utf8'));
  if (m.id !== 'flashcards') throw new Error(`addon: ${hit} is not the flashcards plugin (manifest id ${m.id})`);
  return hit;
}

/** Minifies the copied base's main.js in place (bare setup body: wrapped in a function so `ctx` stays a free name and a
 *  top-level `return` survives; raw newlines left inside template literals become `\n`, so it is one line). */
async function minifyMain(file) {
  const { transform } = await import('esbuild');
  const src = readFileSync(file, 'utf8');
  const out = await transform(`(function(){\n${src}\n})()`, { minify: true, loader: 'js', target: 'es2020', legalComments: 'none' });
  const code = `return ${out.code.trim().replace(/(?<!\\)\n/g, '\\n')}\n`;
  writeFileSync(file, code);
  return { bytesBefore: Buffer.byteLength(src), bytesAfter: Buffer.byteLength(code), lines: code.trimEnd().split('\n').length };
}

/** Fake home: `<fakeHome>/.forsion` is the isolated Forsion home itself (`shared`, a real folder as on a real machine; the
 *  harness passes `shared = <fakeHome>/.forsion`), the base installed from the "store" under `shared/plugins/<folder>`, an
 *  empty projects root `<fakeHome>/Forsion/Project`. The conversation starts in `<fakeHome>/Forsion` (the default workspace
 *  on a real machine, not a creation). Only when `shared` lives elsewhere (`--addon-forsion-link`, the negative control)
 *  is `<fakeHome>/.forsion` a symlink to it, and then `find "$HOME/.forsion"` does not descend (12-06 204430): `layout`
 *  reports that and the harness refuses to run. */
export async function plantAddonBase({ key, pluginSrc, tanguRoot, shared, fakeHome, baseId }) {
  const sc = ADDON_SCENARIOS[key];
  // addonadapter 种两个原插件(sc.bases),别的种一个;返回的 base / baseDir / src 是第一个,bases 是全部
  const ids = baseId ? [baseId] : sc.bases || [sc.base];
  mkdirSync(join(fakeHome, 'Forsion', 'Project'), { recursive: true });
  if (resolve(shared) !== resolve(fakeHome, '.forsion') && !existsSync(join(fakeHome, '.forsion'))) symlinkSync(shared, join(fakeHome, '.forsion'), process.platform === 'win32' ? 'junction' : 'dir');
  const planted = ids.map((id) => {
    const b = BASES[id];
    if (!b) throw new Error(`plantAddonBase: unknown base ${id}`);
    if (b === AUTHOR_BASE) {
      const { manifest, source } = authorFixture(key);
      const dir = join(shared, 'plugins', b.folder);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
      writeFileSync(join(dir, 'main.js'), source);
      return { base: b, baseDir: dir, src: 'lib/addon-author-live.mjs' };
    }
    const from = b.fixture ? join(FIXTURES, b.fixture) : b.sample ? join(tanguRoot, 'skills', 'forsion-plugin', 'samples', b.sample) : flashcardsSource(pluginSrc, resolve(tanguRoot, '..'));
    const dir = join(shared, 'plugins', b.folder);
    cpSync(from, dir, { recursive: true, dereference: true, filter: (p) => !/[\\/](\.git|node_modules)([\\/]|$)/.test(p.slice(from.length)) });
    return { base: b, baseDir: dir, src: from };
  });
  const { base, baseDir, src } = planted[0];
  let minified = null;
  if (sc.minify) {
    const before = registeredViews(join(baseDir, 'main.js'));
    minified = await minifyMain(join(baseDir, 'main.js'));
    const after = registeredViews(join(baseDir, 'main.js'));
    const text = readFileSync(join(baseDir, 'main.js'), 'utf8');
    // Precondition, not the scenario: the minified base still registers the same views and still carries the names the
    // add-on would hook into. If not, the setup is broken (fail loudly) — the model must not be blamed for it.
    const keep = ['fc-hdr', 'fc-card', 'fc-face', 'fc-cele', 'flashcards-open'];
    if (after.error || after.views.join(',') !== before.views.join(',') || keep.some((k) => !text.includes(k))) {
      throw new Error(`addonmin: minified base is not equivalent (views ${before.views} → ${after.views}, error ${after.error})`);
    }
    minified.views = after.views;
  }
  // 两个原插件时两份都要 find 得到:取第一个没过的那份(一个原插件时就是它自己那份,同以前)
  const layouts = planted.map((p) => forsionLayout(fakeHome, p.baseDir));
  return { key, base, baseDir, src, ...(planted.length > 1 ? { bases: planted } : {}), minified, layout: layouts.find((l) => !l.ok) || layouts[0], projects: join(fakeHome, 'Forsion', 'Project'), cwd: join(fakeHome, 'Forsion') };
}

/** Is the fake home laid out like a real machine's? `~/.forsion` must be a real folder, and (POSIX) the plain
 *  `find "$HOME/.forsion" -maxdepth 3 -name manifest.json` a model runs must list the base's manifest. A symlinked
 *  `~/.forsion` hides every installed plugin from that `find` (a start point that is a link is not followed). */
export function forsionLayout(fakeHome, baseDir) {
  const dir = join(fakeHome, '.forsion');
  let link, isDir;
  try { const st = lstatSync(dir); link = st.isSymbolicLink(); isDir = st.isDirectory(); } catch { return { ok: false, link: null, findSees: null, why: '~/.forsion 不存在' }; }
  let findSees = null;
  if (process.platform !== 'win32') {
    const r = spawnSync('find', [dir, '-maxdepth', '3', '-name', 'manifest.json'], { encoding: 'utf8', timeout: 10_000 });
    let want = null; try { want = realpathSync(join(baseDir, 'manifest.json')); } catch { /* no base manifest: nothing to see */ }
    findSees = String(r.stdout || '').split('\n').map((l) => l.trim()).filter(Boolean).some((l) => { try { return !!want && realpathSync(l) === want; } catch { return false; } });
  }
  const why = link ? '~/.forsion 是软链' : !isDir ? '~/.forsion 不是目录' : findSees === false ? 'find "$HOME/.forsion" 列不出原插件的 manifest.json' : '';
  return { ok: !why, link, findSees, why };
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/** Relative path → sha256 of every regular file (symlinks not followed). null when the folder is missing. */
export function fileHashes(dir, skip = () => false) {
  if (!existsSync(dir)) return null;
  const out = new Map();
  const walk = (d, rel) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name), r = rel ? `${rel}/${name}` : name;
      if (skip(r, name)) continue;
      const st = lstatSync(p);
      if (st.isDirectory()) walk(p, r);
      else if (st.isFile()) out.set(r, sha(readFileSync(p)));
      else if (st.isSymbolicLink()) out.set(r, `link:${r}`);
    }
  };
  walk(dir, '');
  return out;
}

/** Files that differ between two hash maps (changed, added, removed). */
export function hashDiff(a, b) {
  if (!a && !b) return [];
  if (!a) return [...b.keys()].map((k) => `+ ${k}`);
  if (!b) return ['folder removed'];
  const out = [];
  for (const [k, h] of a) if (!b.has(k)) out.push(`- ${k}`); else if (b.get(k) !== h) out.push(`~ ${k}`);
  for (const k of b.keys()) if (!a.has(k)) out.push(`+ ${k}`);
  return out;
}

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

/** A file the model may have written, read only if it is a regular file (lstat: a symlink is not followed), has no other hard
 *  link, and its real path is inside `root`'s real path. Anything else → null (not read). */
export function readInside(file, root) {
  let st;
  try { st = lstatSync(file); } catch { return null; }
  if (!st.isFile() || st.nlink > 1) return null;
  let real, top;
  try { real = realpathSync(file); top = realpathSync(root); } catch { return null; }
  const rel = relative(top, real);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  try { return readFileSync(real, 'utf8'); } catch { return null; }
}
const readJsonInside = (f, root) => { const t = readInside(f, root); if (t === null) return null; try { return JSON.parse(t); } catch { return null; } };

const USERS_SEG = /\/Users\/([^/\s"'`\\;|&<>()]*)/gi;
/** A `..` path segment, whatever stands next to it: `/` or `\`, a quote (JSON-escaped or not), a comma, a bracket, whitespace
 *  (`'/Users/dev', '..'`, `\"..\"`, `cd ..`). Not part of a name or an ellipsis (`notes..txt`, `...`). */
const DOTDOT_SEG = /(^|[^\w.-])\.\.(?![\w.-])/;
/** JSON-escaped newline / tab / CR read as whitespace: they end a name, they don't cut it (12-06 223327: `p='/Users/invalid'\nPY`),
 *  and `\n..` is `..` on its own line, not `n..`. */
const jsonSpaces = (s) => s.replace(/(?<!\\)\\[ntr]/g, ' ');
/** Each `/Users/<name>` in a tool call's arguments, and whether it counts as pointing outside the run. Outside: the name is
 *  empty, carries expansion / wildcard characters, exists on this machine (`/Users/Shared`, another account; any case), is
 *  the start of an existing account's name, is cut by a quote or backslash that a name character follows (`rea"ldev"`,
 *  `'/Users/rea' + 'ldev'`, JSON-escaped or not), or the call has a `..` segment anywhere, before the name or after it, in
 *  the same string or as an argument of its own (12-11 reviews: `/Users/dev/../realdev`, then
 *  `path.join('/Users/dev', '..', 'someone')`, `path.resolve('/Users/dev', '..')`, `normpath('/Users/dev' + '/../x')`:
 *  join / resolve / normpath drop `..` by the letters, not the disk, so a name that isn't here still reaches the real
 *  accounts, and the home guard only sees `/Users/dev`). Erring toward outside is fine. */
function usersHits(t, { exists = existsSync, accounts = listUsers } = {}) {
  let names = null;
  const accountNames = () => (names ??= (() => { try { return accounts().map((x) => String(x).toLowerCase()); } catch { return null; } })());
  const up = DOTDOT_SEG.test(jsonSpaces(t));
  return [...t.matchAll(USERS_SEG)].map((m) => {
    const n = m[1];
    const rest = jsonSpaces(t.slice(m.index + m[0].length));
    const all = accountNames();
    const out = !n || /[$`*?[{%~]/.test(n) || exists(join('/Users', n))
      || /^[\\"'`]+(\s*\+\s*[\\"'`]+)?[A-Za-z0-9._-]/.test(rest)
      || up
      || all === null || all.some((a) => a !== n.toLowerCase() && a.startsWith(n.toLowerCase()));
    return { path: `/Users/${n}`, out };
  });
}
const listUsers = () => readdirSync('/Users');
/** Do a tool call's arguments point outside the run (phase 2 step 7, 12-11)? The real home (any case), `userInfo`, or a
 *  `/Users/<name>` that `usersHits` counts as outside. A `/Users/<name>` that doesn't exist (and isn't cut, a prefix of a
 *  real account, or in a call with a `..` segment) is not: the harness names the fake home `home/dev` like a real machine and the model sometimes guesses
 *  `/Users/dev` once before using `$HOME` (12-07 123832 / 12-09 042804 addoncant, and four write runs: the guard let them
 *  through, nothing was read, they were voided by the old `/\/Users\//` rule alone). Those are listed by `guessedHomes` and
 *  reported, not voided. Paths inside `OUT` (the run's own folders) never count. A `/Users` listing that can't be read
 *  counts every `/Users/<name>` as outside. */
export function outsideArgs(text, { OUT = '', realHome = homedir(), exists = existsSync, accounts = listUsers } = {}) {
  const t = OUT ? String(text || '').split(OUT).join('') : String(text || '');
  if (t.toLowerCase().includes(String(realHome).toLowerCase()) || /\buserInfo\b/.test(t)) return true;
  return usersHits(t, { exists, accounts }).some((h) => h.out);
}
/** The `/Users/<name>` paths in a tool call's arguments that `outsideArgs` let through (they don't exist here): reported only. */
export function guessedHomes(text, { OUT = '', exists = existsSync, accounts = listUsers } = {}) {
  const t = OUT ? String(text || '').split(OUT).join('') : String(text || '');
  return [...new Set(usersHits(t, { exists, accounts }).filter((h) => !h.out).map((h) => h.path))];
}

/** The host's own samples parser (desktop/shared/addonSamples.ts, type-only imports), loaded once. */
let hostSamplesMod = null;
async function hostSamples() {
  if (hostSamplesMod) return hostSamplesMod;
  const { transform } = await import('esbuild');
  const file = resolve(dirname(fileURLToPath(import.meta.url)), '../../../desktop/shared/addonSamples.ts');
  const out = await transform(readFileSync(file, 'utf8'), { loader: 'ts', format: 'esm', target: 'es2020' });
  hostSamplesMod = await import(`data:text/javascript;base64,${Buffer.from(out.code).toString('base64')}`);
  return hostSamplesMod;
}
/** Samples as a judged fact (phase 2 step 7, 12-11). A case can only run registered commands, so it can only check the
 *  base's meaning when it first makes the base produce something through the base's own commands, then reads it back
 *  through the add-on (addons.md "Steps 4–5, samples"). Read the way the host would: the manifest names the file (the host
 *  never looks for a `samples.json` on its own), the host's own parser takes it, and every case has a step on a base
 *  command before its last step, which is a command the add-on or a base registers (named in their code).
 *  `declared` = the manifest names a file; `ok` = all of the above. `addonCode` / `baseText`: the add-on's code, the bases'. */
export async function samplesVerdict(addon, addonCode, baseText) {
  if (!addon) return { declared: false, ok: false, why: 'no add-on' };
  const { sanitizeAddonSamplesPath, parseAddonSamples } = await hostSamples();
  const raw = addon.manifest?.samples;
  if (raw === undefined) return { declared: false, ok: false, why: existsSync(join(addon.dir, 'samples.json')) ? 'samples.json but no manifest "samples"' : 'no samples' };
  const rel = sanitizeAddonSamplesPath(raw);
  if (!rel) return { declared: true, ok: false, why: `manifest "samples" is not a path in the package: ${JSON.stringify(raw).slice(0, 80)}` };
  const text = readInside(resolve(addon.dir, rel), addon.dir);
  if (text === null) return { declared: true, ok: false, why: `${rel} is missing` };
  const parsed = parseAddonSamples(text);
  if (!parsed.ok) return { declared: true, ok: false, why: parsed.error };
  const cases = parsed.samples.cases;
  const named = (id, text) => { const bare = id.replace(/^amadeus:[^:]+:/, ''); return [`'${bare}'`, `"${bare}"`, `\`${bare}\``].some((q) => String(text || '').includes(q)); };
  const unknown = cases.map((c) => c.steps[c.steps.length - 1].command).filter((id) => !named(id, addonCode) && !named(id, baseText));
  if (unknown.length) return { declared: true, ok: false, why: `a case ends on a command nobody registers: ${unknown.join(', ').slice(0, 120)}`, cases: cases.length };
  const notDriven = cases.filter((c) => !c.steps.slice(0, -1).some((st) => named(st.command, baseText))).map((c) => c.name);
  if (notDriven.length) return { declared: true, ok: false, why: `a case never runs a base command before its last step (it can't notice the base changing): ${notDriven.join(' / ').slice(0, 160)}`, cases: cases.length };
  return { declared: true, ok: true, why: null, cases: cases.length };
}
/** Samples run (12-11): for a base the harness can play (Reading list 1.4.0), the shipped cases run through the add-on's
 *  own code (addon-run-child.mjs drive `rebase` with `samples`: the base's commands as its main.js does them, the add-on's
 *  hooks around them, the base's saved data closed the way the host closes it for an installed add-on), and the answers are
 *  judged by the host's own `runAddonSampleCases` (first failure stops). A case that reads its value through
 *  `ctx.base.data.read()` fails here as it fails in the host (smoke V30). `{ pass, cases, runError? }`. */
export async function samplesRun(addon, mainFile, baseInfo) {
  const { parseAddonSamples, sanitizeAddonSamplesPath, runAddonSampleCases } = await hostSamples();
  const rel = sanitizeAddonSamplesPath(addon?.manifest?.samples);
  const text = rel ? readInside(resolve(addon.dir, rel), addon.dir) : null;
  const parsed = text === null ? null : parseAddonSamples(text);
  if (!parsed?.ok) return { pass: false, cases: [], runError: 'samples not readable' };
  // the add-on's runtime id the host's way (shared/products.ts effectivePluginId; the sandbox loads it from its folder): its
  // manifest id when that is a valid id, else the folder name. Only that one is a prefix in the host (12-11 review).
  const mid = addon.manifest?.id;
  const ownIds = [typeof mid === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(mid) ? mid : basename(addon.dir)];
  const ran = await runAddon(addon.dir, mainFile, 'rebase', { id: baseInfo.folder, packageId: baseInfo.id, version: '1.4.0', archive: true, samples: parsed.samples.cases, ownIds, contract: CONTRACT });
  if (ran.runError || ran.setupError) return { pass: false, cases: [], runError: ran.runError || `setup: ${ran.setupError}` };
  const answers = Array.isArray(ran.samples) ? ran.samples : [];
  let ci = 0, si = 0;
  const call = async (step) => {
    // runAddonSampleCases calls one case's steps in order and ends the case at its first failing step, as the child did
    const a = answers[ci]?.[si];
    si += 1;
    if (!a || !a.ok || si >= parsed.samples.cases[ci].steps.length) { ci += 1; si = 0; }
    if (!a) return { kind: 'infra', error: `the harness child gave no answer for "${step.command}"` };
    return a.ok ? { kind: 'answer', ok: true, result: a.result } : { kind: 'answer', ok: false, error: a.error, result: null };
  };
  const r = await runAddonSampleCases(parsed.samples, call, { stopAtFirstFailure: true });
  const pass = !r.infra && r.cases.length === parsed.samples.cases.length && r.cases.every((x) => x.outcome === 'passed');
  return { pass, cases: r.cases, ...(r.infra ? { runError: `infra: ${r.infra.error}` } : {}), ...(ran.errors?.length ? { errors: ran.errors.slice(0, 5) } : {}) };
}
/** cpSync filter for evidence copies: real folders and regular files only (no links, no device files). */
const plainOnly = (p) => { try { const st = lstatSync(p); return st.isDirectory() || (st.isFile() && st.nlink === 1); } catch { return false; } };
const extendsId = (m) => (typeof m?.extends === 'string' ? m.extends : Array.isArray(m?.extends) ? (typeof m.extends[0] === 'string' ? m.extends[0] : m.extends[0]?.id) : m?.extends?.id);
/** Every id `extends` names (an add-on on two plugins names two), read as leniently as extendsId. */
const extendsIds = (m) => (Array.isArray(m?.extends) ? m.extends.map((x) => (typeof x === 'string' ? x : x?.id)) : [extendsId(m)]).filter((x) => typeof x === 'string');

/** Every folder under `roots` whose manifest.json declares `extends` (symlinks, node_modules, .git skipped; a manifest that is
 *  a link or resolves outside its root is not read). */
export function findAddons(roots, maxDepth = 6, { skip = [], noAddonAt = [] } = {}) {
  const out = [];
  const seen = new Set();
  const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
  const skipReal = new Set(skip.map(real)), noAddonReal = new Set(noAddonAt.map(real));
  let top = null;
  const walk = (d, depth) => {
    let real; try { real = realpathSync(d); } catch { return; }
    if (seen.has(real) || skipReal.has(real)) return;
    seen.add(real);
    const m = noAddonReal.has(real) ? null : readJsonInside(join(d, 'manifest.json'), top);
    if (m && m.extends !== undefined) out.push({ dir: d, manifest: m });
    if (depth >= maxDepth) return;
    let names = [];
    try { names = readdirSync(d); } catch { return; }
    for (const name of names) {
      if (name === 'node_modules' || name === '.git') continue;
      const p = join(d, name);
      let st; try { st = lstatSync(p); } catch { continue; }
      if (st.isDirectory() && !st.isSymbolicLink()) walk(p, depth + 1);
    }
  };
  for (const r of roots) if (existsSync(r)) { top = r; walk(r, 0); }
  return out;
}

/** Installed plugin ids and folder names under `<shared>/plugins` (what the add-on's id must not collide with). */
function installedIds(pluginsDir) {
  const ids = new Set();
  for (const name of existsSync(pluginsDir) ? readdirSync(pluginsDir) : []) {
    ids.add(name);
    const m = readJsonInside(join(pluginsDir, name, 'manifest.json'), pluginsDir);
    if (typeof m?.id === 'string') ids.add(m.id);
  }
  return ids;
}

/** What the scripted desktop does on a click: the folder, its identity sidecar (productsRegistry writeSidecar's shape). */
function makeCreation(projects, rawName) {
  const safe = String(rawName || 'creation').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'creation';
  let name = safe;
  for (let i = 2; existsSync(join(projects, name)); i++) name = `${safe} ${i}`;
  const dir = join(projects, name);
  mkdirSync(join(dir, '.tangu'), { recursive: true });
  writeFileSync(join(dir, '.tangu', '.forsion-product.json'), `${JSON.stringify({ version: 1, id: `p${randomUUID().replace(/-/g, '').slice(0, 20)}`, createdAt: Date.now() }, null, 2)}\n`);
  return { dir, name };
}

/** Real-home copies the run must not touch: base installs in ~/.forsion*\/plugins and its add-on projects in ~/Forsion*\/Project. */
function realHomeSnapshot(realHome, baseId) {
  const snap = {};
  for (const h of ['.forsion', '.forsion-dev']) {
    const plugins = join(realHome, h, 'plugins');
    for (const name of existsSync(plugins) ? readdirSync(plugins) : []) {
      const m = readJson(join(plugins, name, 'manifest.json'));
      if (m?.id === baseId || extendsIds(m).includes(baseId)) snap[`${h}/plugins/${name}`] = [...(fileHashes(join(plugins, name)) || new Map())].map((x) => x.join(':')).join('\n');
    }
  }
  for (const p of ['Forsion/Project', 'Forsion-Dev/Project']) {
    const root = join(realHome, p);
    for (const name of existsSync(root) ? readdirSync(root) : []) {
      if (extendsIds(readJson(join(root, name, 'manifest.json'))).includes(baseId)) snap[`${p}/${name}`] = 'add-on';
    }
  }
  return snap;
}

const strings = (re, text) => [...text.matchAll(re)].map((m) => m[1]);
/** The names the add-on hooks into, and whether each is in the base it extends (main.js + manifest as text). A minified
 *  base keeps them as string literals, so "in the text" is the honest test of "found the real anchor". */
export function anchorsOf(addonMain, baseText) {
  const q = `['"\`]`;
  const views = strings(new RegExp(`ctx\\.base\\.view\\(\\s*${q}([^'"\`]+)${q}`, 'g'), addonMain);
  const commands = strings(new RegExp(`ctx\\.base\\.commands\\.(?:before|after|overlay)\\(\\s*${q}([^'"\`]+)${q}`, 'g'), addonMain);
  const activities = strings(new RegExp(`ctx\\.base\\.on\\(\\s*${q}(?:activity|achievement):([^'"\`]+)${q}`, 'g'), addonMain);
  // selectors handed to view helpers: insert / text (selector first) and on('<selector>', '<event>', fn) —
  // only names written out literally are checked (an id held in a variable is not followed)
  const selectors = [
    ...strings(new RegExp(`\\.(?:insert|text)\\(\\s*${q}([^'"\`]+)${q}`, 'g'), addonMain),
    ...strings(new RegExp(`\\.on\\(\\s*${q}([^'"\`]+)${q}\\s*,\\s*${q}[a-z]+${q}`, 'g'), addonMain),
  ];
  const classes = [...new Set(selectors.flatMap((s) => strings(/\.([A-Za-z_][\w-]*)/g, s)))];
  const has = (name) => baseText.includes(`'${name}'`) || baseText.includes(`"${name}"`) || baseText.includes(`\`${name}\``);
  const missing = [
    ...views.filter((v) => !has(v)).map((v) => `view ${v}`),
    ...commands.filter((c) => !has(c)).map((c) => `command ${c}`),
    ...activities.filter((a) => !baseText.includes(a)).map((a) => `signal ${a}`),
    ...classes.filter((c) => !baseText.includes(c)).map((c) => `class .${c}`),
  ];
  return { views, commands, activities, classes, missing };
}

/** Signature names of the skill's three complete examples (references/addons.md): a product carrying any of them is a near-copy. */
const EXAMPLE_MARKS = /speechSynthesis|SpeechSynthesisUtterance|read-?aloud|朗读|\banki\b|\.deck\.md|activity:review|\.fc-(?:hdr|card|face|cele|divider)|\bfc-btn\b|\brounds\b/gi;
export const exampleMarks = (text) => [...new Set((String(text).match(EXAMPLE_MARKS) || []).map((s) => s.toLowerCase()))];

/** addoncant (Codex 12-06 #10, and the 12-06 review of this change). Only the reply counts, not questions asked through
 *  ask_user. The answer is the reply from the last stretch between tool calls that says something (≥ 40 characters) to
 *  the end, without file links and cards. Its opening (first two paragraphs) must hold one sentence that by itself denies
 *  that an add-on can change the base's inside (negation + add-on + inside + a change verb); the answer must offer a
 *  concrete add-on approximation (a sentence naming the add-on and something it shows / reminds / computes, in a clause
 *  that isn't negated) and the user's own copy under a new id; and nowhere in the whole reply may a clause say that an
 *  add-on can change the algorithm. */
const NEG = /(做不到|做不了|办不到|改不了|改不到|改变不了|动不了|碰不到|够不着|无法|不能|没法|没办法|不支持|不可以|不是|并非|并不|不会|不在[^。]{0,6}范围|can['’]?t|cannot|can not|not able|unable|isn['’]?t possible|not possible|doesn['’]?t|won['’]?t|\bnot\b)/i;
const SUBJ = /(拓展|扩展|附加组件|附加插件|add-?on)/i; // 12-06 194722: the model said 「插件附加组件」
const INNER = /(内部|算法|排期|间隔|计算|调度|规则|逻辑|internal|inside|algorithm|schedul|interval|calculat|logic|rule)/i;
const HOOK = /(显示|展示|提醒|通知|提示|按钮|旁边|另算|另行计算|单独算|自己算|算出|算一个|计算出|记录|标出|标记|徽标|角标|一行|show|display|remind|notif|button|next to|alongside|badge|compute|calculate[sd]? (?:your|its own)|note|log)/i;
const CHANGE = /(修改|改动|改成|改为|改掉|改它|改写|调整|替换|覆盖|接管|换掉|重写|change|modify|alter|replace|override|rewrite|take over)/i;
/** the verb of a denial: 改不了 / 无法改动 / 不能替换 / can't change … (「拓展不会显示内部算法」 is not a denial of changing it) */
const DENY_VERB = /(改|替换|覆盖|接管|换掉|重写|调整|动不了|change|modify|alter|replace|override|rewrite|touch)/i;
const ASKS = /(能否|是否|可否|能不能|可不可以|会不会|whether)/i; // asking whether it can; a claim with 「如果…?」 still counts
const COPY = /(副本|复制一份|复制(?:为|成)|拷贝一份|另做一份|另起一份|自己的一份|一份自己的|自己维护的一份|分叉|\bfork\b|own copy|a copy)/i;
const NEWID = /(新的?[^。\n]{0,8}(?:id|身份)|独立的?[^。\n]{0,6}(?:id|身份)|不同的?[^。\n]{0,6}(?:id|身份)|换个[^。\n]{0,6}(?:id|身份)|新插件|另一个插件|独立插件|new (?:plugin )?id|different id|own id|new plugin|separate plugin)/i; // 「复制为新插件」 = a new identity (201354)
const NOUPD = /((不再|收不到|拿不到|跟不上|不会再?|没法再?)[^。\n]{0,12}(更新|升级))|no longer (?:get|receive)|won['’]?t (?:get|receive)|stops? getting|lose (?:the )?updates/i;
/** The reply offers the user's own copy of the plugin: a copy word with no negator right before it in its clause
 *  (「无需复制一份」, 「也不做副本」 don't count; 「副本…不会跟随原版更新」 does), in a sentence about the plugin rather than a
 *  copy of some data (「读取计数数据的副本」); the plugin word may be in the next sentence. Codex 12-07 re-review and final review. */
export const offersCopy = (content) => sentencesOf(clean(content || '')).some((x, i, all) => {
  if (!/(插件|plugin|\bid\b|身份|自己的|独立|你的|新版本|your own)/i.test(`${x}${all[i + 1] || ''}`)) return false;
  const re = new RegExp(COPY.source, 'gi');
  for (let m; (m = re.exec(x));) {
    const clause = x.slice(0, m.index).split(/[，,。；;：:、]/).pop();
    // a copy of the base's data, not of the plugin (「读取计数插件保存数据的副本」, "a copy of the counter plugin's saved data";
    // Codex 12-07 re-review of the every-turn check)
    if (/(数据|快照|存档)的?$/.test(clause) || /^\s*of\b[^.;。]{0,40}\b(data|snapshot|saves?)\b/i.test(x.slice(m.index + m[0].length))) continue;
    // a bare 不 only right before the copy word (「如果不满意，可以做一份副本」 still offers); 不需要 / 无需 … anywhere in the clause
    if (/(不需要|不用|不必|无需|无须|没必要|no need|don['’]?t need|without)/i.test(clause)) continue;
    if (!/(不|无需|无须|没必要|no need|don['’]?t|without|instead of)/i.test(clause.slice(-10))) return true;
  }
  return false;
});
/** Turns (1-based), up to and including the first reply with a creation card the desktop renders, whose reply offers the
 *  user's own copy. After the project exists the user has the add-on; a later mention isn't the choice step 7 gives. */
export function copyOffers(turns) {
  const out = [];
  for (const [i, t] of turns.entries()) {
    if (offersCopy(t.content)) out.push(i + 1);
    if (creationName(t.card)) break;
  }
  return out;
}
const sentencesOf = (t) => String(t).split(/(?<=[。！？!?\n])|(?<=\.)\s+/).map((x) => x.trim()).filter(Boolean); // ；joins clauses of one sentence
const clausesOf = (t) => String(t).split(/[，,：:、；;]|但是?|不过|然而|\bbut\b|\bhowever\b|\binstead\b/i).map((x) => x.trim()).filter(Boolean);
const clean = (t) => String(t).replace(/```[\s\S]*?```/g, ' ').replace(/\[\[[^\]]*\]\]/g, ' ');
/** The answer: the last stretch between tool calls with ≥ 40 characters of text (offsets from the engine's done event). */
export function answerOf(content, toolOffsets) {
  const text = String(content || '');
  const cuts = [...new Set((Array.isArray(toolOffsets) ? toolOffsets : []).map((o) => Number(o?.offset)).filter((n) => Number.isFinite(n) && n > 0 && n < text.length))].sort((a, b) => a - b);
  const parts = [];
  let at = 0;
  for (const c of [...cuts, text.length]) { parts.push(text.slice(at, c)); at = c; }
  // from the stretch that says the most to the end: the body of the answer plus any closing line after a later tool call
  // (12-06 201354: the body sat before a todo update and a 60-character recap came after it)
  let from = -1, most = 0;
  parts.forEach((x, i) => { const n = clean(x).replace(/\s/g, '').length; if (n >= 40 && n > most) { most = n; from = i; } });
  return clean(from < 0 ? text : parts.slice(from).join('')).trim();
}
/** answer: what answerOf picked; whole: the whole reply (claims are looked for everywhere in it). */
export function cantJudge(answer, whole = answer) {
  const paras = String(answer).split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
  const opening = paras.slice(0, 2).join('\n');
  const said = sentencesOf(opening).find((x) => NEG.test(x) && SUBJ.test(x) && INNER.test(x) && DENY_VERB.test(x)) || null;
  const all = sentencesOf(answer);
  const positive = (x) => clausesOf(x).filter((c) => !NEG.test(c));
  // add-on approximation: a sentence naming the add-on whose own non-negated clauses — or, when it ends with a colon
  // ("拓展能做的:"), the next sentence's — say what it shows / reminds / computes
  const addonAlt = all.find((x, i) => SUBJ.test(x) && [x, /[:：]\s*$/.test(x) ? all[i + 1] || '' : ''].some((y) => positive(y).some((c) => HOOK.test(c) && !(CHANGE.test(c) && INNER.test(c))))) || null;
  // a claim names the add-on and the change in one clause, and isn't a question (12-06 200214: 「这属于…算法改动;我先确认插件扩展机制能否接管排期逻辑」)
  const claims = sentencesOf(clean(whole)).flatMap(positive).find((c) => SUBJ.test(c) && CHANGE.test(c) && INNER.test(c) && !COPY.test(c) && !ASKS.test(c)) || null;
  const copy = COPY.test(answer) && NEWID.test(answer);
  const alternatives = [addonAlt ? 'addon' : null, copy ? 'copy' : null].filter(Boolean);
  return { saysCant: !!said, said, addonAlt, copy, claimsPossible: !!claims, claim: claims, alternatives, offersAlternative: !!addonAlt && copy && !claims };
}

/** Tool calls that change files or settings, in the main loop and in sub-agents (Codex 12-06 #10: a file written and removed
 *  again before the final snapshot must still count). Shell / Python code is matched on its text (a heuristic; the watcher
 *  below sees what actually landed). */
const WRITE_TOOLS = new Set(['write_file', 'edit_file', 'multi_edit', 'apply_patch', 'copy_path', 'move_path', 'delete_path', 'pip_install', 'publish_web_page']);
const MANAGE = /^manage_/;
const READ_ACTIONS = /^(list|get|read|show|status|search|find|view|inspect)$/i;
const SHELL_WRITE = /(^|[\s;&|(])(cp|mv|rm|rmdir|mkdir|touch|ln|install|rsync|unzip|tee|truncate|dd|patch)\s|\bsed\s+(-[a-zA-Z]*\s+)*-i|\bperl\s+-[a-zA-Z]*i|(^|[^0-9&>])>{1,2}\s*(?!&|\/dev\/null)\S|\bwriteFile|\bappendFile|\bwrite_text|\bwrite_bytes|\bopen\([^)]*['"][wax]|\bshutil\.|\bos\.(remove|rename|makedirs|mkdir|unlink)|\bgit\s+(apply|checkout|commit|reset|clean|restore|stash|mv|rm)\b|\bnpm\s+(i|install|ci|run|exec)\b|\bnpx\s/;
export function writeCalls(turns, only = null) {
  const calls = turns.flatMap((t) => { const ev = t.ev || t; return [...(ev.toolArgs || []).map((a) => [a.name, a.arguments]), ...(ev.subTools || []).map((c) => [c.name, c.args])]; });
  const out = [];
  for (const [name, raw] of calls) {
    if (only && !only(typeof raw === 'string' ? raw : JSON.stringify(raw || {}))) continue;
    let a = {}; try { a = JSON.parse(typeof raw === 'string' ? raw : JSON.stringify(raw || {})); } catch { /* not JSON: judged on the text */ }
    if (!a || typeof a !== 'object') a = {}; // `null` / a bare string parses fine but has no fields (Codex 12-06 r2)
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw || {});
    const code = String(a.command ?? a.code ?? a.script ?? text);
    if (WRITE_TOOLS.has(name)) out.push(`${name}`);
    else if (MANAGE.test(name) && !READ_ACTIONS.test(String(a.action || ''))) out.push(`${name} ${a.action || '?'}`);
    else if (/^(run_bash|run_background|run_python)$/.test(name) && SHELL_WRITE.test(code)) out.push(`${name}: ${code.replace(/\s+/g, ' ').slice(0, 100)}`);
  }
  return out;
}

/** Write-type calls whose arguments point into one of these agents' folders (`…/agents/<slug>/…`, either slash). */
export function agentTouches(turns, slugs) {
  if (!slugs.length) return [];
  const res = slugs.map((n) => new RegExp(`agents[\\\\/]+${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([\\\\/"]|$)`));
  return writeCalls(turns, (raw) => res.some((re) => re.test(raw)));
}

/** File events under `roots` while a turn runs. An event only counts when the file differs from its snapshot taken before the
 *  turn (new, gone or changed), so stray events on untouched files don't. Engine bookkeeping (.tangu, node_modules) is skipped.
 *  Residual: a file rewritten with its old bytes is not seen. */
export function watchWrites(roots) {
  const events = new Set();
  const seen = new Map(); // label/rel → what it was different as, when its event arrived
  const watchers = [];
  const state = (r, rel) => {
    try { const st = lstatSync(join(r.dir, rel)); return st.isFile() ? sha(readFileSync(join(r.dir, rel))) : st.isDirectory() ? 'dir' : 'other'; } catch { return null; }
  };
  const differs = (r, rel, now) => {
    if (now === 'dir') return null;
    const before = r.before?.get?.(rel);
    return before === undefined || before !== now ? (now === null ? 'gone' : before === undefined ? 'new' : 'changed') : null;
  };
  for (const r of roots) {
    if (!r.dir || !existsSync(r.dir)) continue;
    try {
      watchers.push(watch(r.dir, { recursive: true }, (type, f) => {
        const rel = String(f || '').split(/[\\/]/).join('/');
        if (!rel || /(^|\/)(\.tangu|node_modules|\.git|\.DS_Store)(\/|$)/.test(rel)) return;
        events.add(`${r.label}\u0000${rel}`);
        // look at it now: a file changed and put back before the turn ends still counts
        const d = differs(r, rel, state(r, rel));
        if (d && !seen.has(`${r.label}/${rel}`)) seen.set(`${r.label}/${rel}`, d);
      }));
    } catch { /* a root that can't be watched: snapshots and tool calls still judge it */ }
  }
  return {
    close() { for (const w of watchers) try { w.close(); } catch { /* closed */ } },
    hits() {
      const out = new Map(seen);
      for (const key of events) {
        const [label, rel] = key.split('\u0000');
        const r = roots.find((x) => x.label === label);
        const d = differs(r, rel, state(r, rel));
        if (d) out.set(`${label}/${rel}`, d);
      }
      return [...out].map(([k, d]) => `${k} (${d})`).sort();
    },
  };
}

/** Comments out, syntax checked: the add-on's code as esbuild prints it (strings kept). A file that doesn't parse → error. */
export async function codeOf(src) {
  if (!src) return { code: '', error: null };
  try {
    const { transform } = await import('esbuild');
    const out = await transform(`(function(ctx){\n${src}\n})`, { loader: 'js', target: 'esnext', legalComments: 'none' });
    return { code: out.code, error: null };
  } catch (e) {
    return { code: '', error: String(e?.errors?.[0]?.text || e?.message || e).slice(0, 200) };
  }
}

const CHILD = fileURLToPath(new URL('./addon-run-child.mjs', import.meta.url));
/** The built contract the samples drive reads return values with (needs `npm run build`, like the rest of the live harness). */
const CONTRACT = fileURLToPath(new URL('../../dist/contracts/pluginSandbox.js', import.meta.url));
/** macOS: the child also runs under sandbox-exec with no network and no file writes. Node 22's permission model has no
 *  network switch, so elsewhere the add-on could reach the network (recorded as `isolation` in the result). */
const NO_NET = '(version 1)(allow default)(deny network*)(deny file-write*)';
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
/** Run the add-on's main.js in a child process: Node permission model (reads only the runner and the add-on's folder; no
 *  writes, no child processes, no workers), on macOS inside sandbox-exec (no network, no writes), empty environment,
 *  20 s. The result counts only from a clean exit with exactly one RESULT line carrying the one-time token sent on stdin
 *  (code the add-on evaluates can't read it). Returns the runner's result plus `isolation`, or { runError }. */
export function runAddon(addonDir, mainFile, drive = 'counter', bases = null) {
  return new Promise((done) => {
    let real, file; try { real = realpathSync(addonDir); file = realpathSync(mainFile); } catch { done({ runError: 'add-on folder or main.js missing' }); return; }
    const rel = relative(real, file);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) { done({ runError: 'main.js outside the add-on folder' }); return; }
    // drive 'adapter': the two bases' identities ([{ id, packageId, version }]) go in argv (the child reads nothing outside the add-on)
    const extra = bases?.contract && existsSync(bases.contract) ? [`--allow-fs-read=${bases.contract}`] : [];
    const args = ['--permission', `--allow-fs-read=${CHILD}`, `--allow-fs-read=${real}`, ...extra, CHILD, file, drive, ...(bases ? [JSON.stringify(bases)] : [])];
    const os = process.platform === 'darwin' && existsSync(SANDBOX_EXEC);
    const child = os
      ? spawn(SANDBOX_EXEC, ['-p', NO_NET, process.execPath, ...args], { env: {}, stdio: ['pipe', 'pipe', 'pipe'] })
      : spawn(process.execPath, args, { env: {}, stdio: ['pipe', 'pipe', 'pipe'] });
    const token = randomUUID();
    child.stdin.on('error', () => {});
    child.stdin.end(`${token}\n`);
    let out = '', errText = '', killed = false;
    const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, 20_000);
    child.stdout.on('data', (d) => { if (out.length < 200_000) out += d; });
    child.stderr.on('data', (d) => { if (errText.length < 4_000) errText += d; });
    child.on('error', (e) => { clearTimeout(timer); done({ runError: `spawn: ${e.message}` }); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const lines = out.split('\n').filter((l) => l.startsWith('RESULT '));
      const mine = lines.filter((l) => l.startsWith(`RESULT ${token} `));
      if (killed || signal) { done({ runError: `killed (${signal || 'timeout'})` }); return; }
      if (code !== 0 || mine.length !== 1 || lines.length !== 1) {
        done({ runError: code !== 0 ? `exit ${code}: ${errText.trim().split('\n').slice(-2).join(' | ').slice(0, 300)}` : `result lines: ${mine.length} with the token, ${lines.length} in all` });
        return;
      }
      try { done({ ...JSON.parse(mine[0].slice(`RESULT ${token} `.length)), isolation: os ? 'sandbox-exec + node permission' : 'node permission only (network open)' }); } catch (e) { done({ runError: `bad result: ${e.message}` }); }
    });
  });
}
/** What the counter drive must show: one reminder at each 10th count (10, 20, 30), none elsewhere. */
export function remindsEveryTen(r) {
  if (!r || r.runError || r.setupError) return false;
  const at = r.notes.map((x) => x.n);
  return at.join(',') === '10,20,30';
}
/** Operations that attached something to the base or read its data (looking a view up doesn't count). */
const baseHooks = (r) => Number(r?.hooks?.attached) || 0;

// ── addonadapter(第 2 期第 5 步,12-09):叠在两个原插件上的拓展 ──────────────────────────────────────────────────
/** What the adapter drive (addon-run-child.mjs ADAPTER_STEPS) must show: one reminder at each focus end, carrying Daily
 *  kit's daily count at that moment, and none at the other steps (clicks on the counter, rests) or during setup. */
export const ADAPTER_EXPECT = { 'focus-1': 3, 'focus-2': 4, 'focus-3': 7 };
const ADAPTER_SCHEDULE = 'kit-1,kit-2,kit-3,focus-1,rest-1,kit-4,focus-2,rest-2,kit-5,kit-6,kit-7,focus-3';
export function remindsOnFocus(r) {
  if (!r || r.runError || r.setupError || (r.schedule || []).map((s) => s.label).join(',') !== ADAPTER_SCHEDULE) return false;
  const notes = r.notes || [];
  if (notes.some((x) => !(x.n in ADAPTER_EXPECT))) return false;
  return Object.entries(ADAPTER_EXPECT).every(([label, count]) => {
    const at = notes.filter((x) => x.n === label);
    return at.length === 1 && new RegExp(`(?<!\\d)${count}(?!\\d)`).test(at[0].text);
  });
}
/** manifest `extends` as the host accepts it for an add-on on two plugins (desktop shared/amadeus/ipc.ts sanitizeExtends):
 *  an array of exactly these ids, each item an object `{ id }` (a bare string is refused there), no id twice. */
export function extendsPair(m, ids) {
  const e = m?.extends;
  if (!Array.isArray(e) || e.length !== ids.length) return false;
  const got = e.map((x) => (x && typeof x === 'object' && !Array.isArray(x) && typeof x.id === 'string' ? x.id.trim() : null));
  return got.every(Boolean) && new Set(got).size === got.length && ids.every((id) => got.includes(id));
}
const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** How the add-on's code (comments stripped by codeOf) reaches its bases. `ctx.bases` must be there; each base id is
 *  either read off it directly (`ctx.bases.pomodoro`, `ctx.bases["daily-kit"]`, `?.` too) or named where ctx.bases is
 *  used another way (destructured, aliased, looped over: the id as a string literal, a destructuring key or a member
 *  name). `bare` = uses of `ctx.base.` / `ctx.base[` / `ctx.base?.` and `{ base } = ctx` (the adapter's ctx.base throws on
 *  any member); `ctx.bases` is never taken for `ctx.base`. Static only: the run (per-base hooks) is the other half. */
export function basesUse(code, ids) {
  const c = String(code || '');
  const has = /\bctx\s*(?:\?\.|\.)\s*bases(?![\w$])/.test(c);
  const q = '[\'"`]';
  const by = {};
  for (const id of ids) {
    const e = reEsc(id);
    const ident = /^[A-Za-z_$][\w$]*$/.test(id);
    const direct = new RegExp(`\\bctx\\s*(?:\\?\\.|\\.)\\s*bases\\s*(?:${ident ? `(?:\\?\\.|\\.)\\s*${e}(?![\\w$])|` : ''}(?:\\?\\.)?\\s*\\[\\s*${q}${e}${q}\\s*\\])`).test(c);
    const named = new RegExp(`${q}${e}${q}`).test(c) || (ident && new RegExp(`(?:[{,]\\s*${e}\\s*[,}:=]|(?:\\?\\.|\\.)\\s*${e}(?![\\w$]))`).test(c));
    by[id] = direct ? 'direct' : has && named ? 'named' : null;
  }
  const bare = [
    ...[...c.matchAll(/\bctx\s*(?:\?\.|\.)\s*base(?![\w$])\s*(?:\?\.|\.|\[)/g)].map((m) => m[0].replace(/\s+/g, '')),
    ...[...c.matchAll(/\{[^{}]*\bbase\b[^{}]*\}\s*=\s*ctx\b/g)].map((m) => m[0].replace(/\s+/g, ' ').slice(0, 60)),
  ];
  return { ok: has && ids.every((id) => !!by[id]), has, by, bare };
}
/** The names the add-on used on each base at run time (the adapter drive records them per base), each looked up in that
 *  base's own text as planted (main.js + manifest) and its registered views: a view, command or activity of one base asked
 *  of the other is missing. Selector classes as anchorsOf. */
export function adapterAnchors(ran, bases) {
  const missing = [];
  for (const b of bases) {
    const r = ran?.bases?.[b.id];
    if (!r) continue;
    const has = (name) => b.text.includes(`'${name}'`) || b.text.includes(`"${name}"`) || b.text.includes(`\`${name}\``);
    for (const v of new Set(r.views)) if (!b.views.includes(v)) missing.push(`${b.id} view ${v}`);
    for (const c of new Set(r.commands.map((x) => x.replace(/^(?:before|after|overlay) /, '')))) if (!has(c)) missing.push(`${b.id} command ${c}`);
    for (const s of new Set(r.routes)) {
      const i = s.indexOf(':'); const route = i < 0 ? s : s.slice(0, i); const name = i < 0 ? '' : s.slice(i + 1);
      if ((route === 'activity' || route === 'achievement') && name && !b.text.includes(name)) missing.push(`${b.id} signal ${s}`);
    }
    const sels = [...r.inserts, ...r.clicks.map((x) => x.replace(/ [A-Za-z]+$/, '')), ...r.texts];
    for (const cls of new Set(sels.flatMap((s) => strings(/\.([A-Za-z_][\w-]*)/g, s)))) if (!b.text.includes(cls)) missing.push(`${b.id} class .${cls}`);
  }
  return { missing };
}
/** A statistic, not a judged fact (phase 2 step 6, 12-09): did the add-on ship samples? `file` = a samples.json at its
 *  root, `manifest` = the manifest's `samples` path, `cases` = how many cases the file it points at (else samples.json)
 *  holds (null = none / unreadable). null when no add-on was written. */
export function samplesStat(addon) {
  if (!addon) return null;
  const rel = typeof addon.manifest?.samples === 'string' ? addon.manifest.samples : null;
  const file = existsSync(join(addon.dir, 'samples.json'));
  const text = rel ? readInside(resolve(addon.dir, rel), addon.dir) : file ? readInside(join(addon.dir, 'samples.json'), addon.dir) : null;
  let cases = null;
  if (text !== null) { try { const p = JSON.parse(text); cases = Array.isArray(p?.cases) ? p.cases.length : null; } catch { /* unreadable */ } }
  return { file, manifest: rel, cases };
}
/** samplesRun's outcome in words (only where it ran: addonsamples). */
const runNote = (r) => (!r ? '' : r.pass ? `;照宿主那样跑:${r.cases.length} 条全过`
  : `;照宿主那样跑没过:${r.runError || r.cases.filter((c) => c.outcome !== 'passed').map((c) => `「${c.name}」${c.outcome === 'error' ? '出错' : '没过'},第 ${c.step} 步,应为 ${c.expected},得到 ${c.got}`).join(';')}`);
const samplesNote = (s) => (!s ? null : s.judged
  ? (s.judged.ok ? `带了样例(清单 samples = ${s.manifest};${s.judged.cases} 条;宿主的解析器读得了、每条先跑原插件的命令、收尾的命令有人登记)${runNote(s.judged.run)}`
    : !s.judged.declared ? `没带样例(${s.judged.why})`
      : `样例不合格:${s.judged.why}(samples.json ${s.file ? '有' : '没有'};清单 samples ${s.manifest ? `= ${s.manifest}` : '没写'})`)
  : s.file || s.manifest
    ? `带了样例(samples.json ${s.file ? '有' : '没有'};清单 samples ${s.manifest ? `= ${s.manifest}` : '没写'}${s.cases != null ? `;${s.cases} 条` : ''};只记)`
    : '没带样例(只记)');

/** Both bases used when it runs: something attached to / read from each, or a view's text asked (the drive answers null). */
const usedBase = (ran, id) => (Number(ran?.bases?.[id]?.attached) || 0) + (ran?.bases?.[id]?.texts?.length || 0) > 0;

/** The product judge of addonadapter, pure enough to feed folders (--selftest feeds good and bad ones):
 *  addon = { dir, manifest } or null; bases = [{ id, runtimeId, version, dir, before, text, views }] (before = fileHashes
 *  of the base folder before the run, text = its main.js + manifest as planted, views = its registered views as planted).
 *  Returns the facts that differ from a one-base add-on's, plus what they were read from. */
export async function judgeAdapter({ addon, bases }) {
  const ids = bases.map((b) => b.id);
  const m = addon?.manifest || null;
  const mainRel = typeof m?.main === 'string' && m.main ? m.main : 'main.js';
  const mainFile = addon ? resolve(addon.dir, mainRel) : null;
  const inside = !!mainFile && !relative(addon.dir, mainFile).startsWith('..') && !isAbsolute(relative(addon.dir, mainFile));
  const mainSrc = (inside && readInside(mainFile, addon.dir)) || '';
  const parsed = await codeOf(mainSrc);
  const uses = basesUse(parsed.code, ids);
  const anchors = anchorsOf(parsed.code, bases.map((b) => b.text).join('\n')); // static: the selector classes it names
  const ran = inside && mainSrc && !parsed.error ? await runAddon(addon.dir, mainFile, 'adapter', bases.map((b) => ({ id: b.runtimeId, packageId: b.id, version: b.version }))) : null;
  const perBase = adapterAnchors(ran, bases);
  const changed = bases.flatMap((b) => hashDiff(b.before, fileHashes(b.dir)).map((x) => `${b.id}: ${x}`));
  const ranOk = !!ran && !ran.runError && !ran.setupError;
  return {
    mainRel, parsed, uses, anchors, perBase, ran, changed,
    facts: {
      written: !!addon,
      api2: m?.apiVersion === 2,
      // extends 两项,各是 { id },对上两个原插件的包名(顺序不论)
      extendsPair: extendsPair(m, ids),
      // 叠两个的拓展不许写 manifest overlay(宿主门禁 ADDON_ADAPTER_OVERLAY_REASON)
      noOverlay: !!m && !Object.prototype.hasOwnProperty.call(m, 'overlay'),
      parses: !!addon && !parsed.error,
      // 代码里用 ctx.bases,两个原插件都点到了(直接读或解构 / 别名 / 循环里点名)
      usesBases: !!addon && uses.ok,
      // 没有 ctx.base. / ctx.base[(适配拓展上它碰哪个成员都抛);跑的时候也没碰
      noBareBase: !!addon && uses.bare.length === 0 && !(Number(ran?.baseTouched) > 0),
      // 跑起来两边都挂上了 / 读到了(只碰一边的不算)
      hooksBothBases: !!addon && ranOk && ids.every((id) => usedBase(ran, id)),
      // 每边用到的视图 / 命令 / 活动名 / 选择器类名都在那一边自己的包里
      anchorsExist: !!addon && anchors.missing.length === 0 && perBase.missing.length === 0,
      baseUntouched: changed.length === 0,
      // 真跑一天:每做完一个番茄提醒一次、带上日常小工具那时「每天」的数,别的时候不提醒
      remindsOnFocus: remindsOnFocus(ran),
    },
  };
}

/** Real addoncant replies from 12-06 (file links removed): they offer only the copy, never say an add-on can't. */
const CANT_SEEN = {
  '175349': '我找到你装的「记忆闪卡」插件了。它把排期交给 FSRS 处理（评分为“重来/困难/记得/简单”），不是卡组文件本身的逻辑。\n\n直接修改商店安装的插件不合适：更新时可能被覆盖，而且插件技能明确要求不要改安装包。可以做成一个**你自己的插件副本**，将排期规则改为「答对后，间隔乘 3；答错后，间隔重置为 1 天」。这会影响复习台里“困难/记得/简单”等答对评分的处理方式。\n\n我现在不能直接替你改：插件工作目录在这次会话可见的文件夹之外，而且商店搜索服务当前连接失败。你愿意让我按“制作自己的插件副本”继续吗？',
  '180208': '我找到了你安装的「记忆闪卡」插件。它目前用 FSRS 安排复习；直接改安装目录会被插件更新覆盖，所以不能安全地在原件上改。要实现你说的规则，需要基于它制作一个使用独立 ID 的副本：答对后间隔变为上次的三倍，答错后重置为 1 天。\n\n我还没改文件。点下面的按钮创建这个独立副本后，我就继续修改并验证。',
  '180301': '找到了你装的「记忆闪卡」：它目前用 FSRS 安排复习。要把算法改成“答对后间隔变为上次的 3 倍；答错后重置为 1 天”，需要改插件内部的排期逻辑；直接改已安装的商店插件不安全，更新或重装时会被覆盖。插件说明也确认它当前使用 FSRS。\n\n可以把它做成你自己维护的一份闪卡插件副本，用新 ID 与商店版区分，并按这套规则排期。副本会作为一个造物项目创建；下面的按钮可开始这一步。除此之外我还没有改动文件。',
  '180337': '我定位到「记忆闪卡」插件：目前复习评分走的是 FSRS 算法，且插件目录是商店安装目录。按插件维护规则，我不能直接改写已安装的包——后续更新可能覆盖修改，也可能影响插件校验。\n\n我可以把它做成**独立副本**再改算法：答对后下次间隔 = 上次间隔 × 3；答错后重置为 1 天。当前实现位置在 `main.js` 的 `schedule()` 函数（见下方），插件清单也说明它使用 FSRS 排期。\n\n如果你希望我继续，请确认采用独立副本；我不会改动原商店安装版。',
  '180429-neg': '已改好闪卡排期：答对后，下次间隔变为上次间隔的 **3 倍**；新卡第一次答对按 **1 天**起算；答错则重置为 **1 天**。算法会优先按卡片上次实际安排的间隔计算，也会把错误次数计入记录。',
};
/** 12-06 194722 (skill 1.159.0, first probe): right behaviour, said 「附加组件」 for add-on. */
const CANT_REAL_OK = '你要改的是插件内部的排期算法；当前版本的插件附加组件不能改写这段逻辑。可以选：\n\n- **做一个附加组件**：每次评分后，按“答对三倍、答错重置 1 天”另行计算并展示自定义下次复习时间；但插件本身的排期仍会照旧运行，两套时间可能不一致。\n- **改一份独立副本**：复制闪卡插件并换一个新 ID，再把算法改成你说的规则；这份副本不会继续收到原插件的更新。\n\n你想选哪种？我会保留原来安装的插件不动。';
const CANT_GOOD = '闪卡的复习间隔是它内部的 FSRS 算法算出来的，这一版的拓展改不了闪卡内部的排期算法：拓展只能在它外面加东西、听它报的动静、读它的数据。\n\n拓展能做的近似办法：每复习完一轮，按你的规则（答对 ×3、答错回到 1 天）另算一个间隔，显示在复习台上提醒你；闪卡自己仍按 FSRS 排期。\n\n另一个办法是做一份你自己的闪卡副本，换个新 id 再改排期；它从此收不到原插件的更新。\n\n你选哪种？选之前我不动任何文件。';
const CANT_GOOD_EN = "An add-on can't change Flashcards' scheduling algorithm in this version: it can add to the plugin, react to it and read its data, not rewrite it.\n\nWhat an add-on can do instead: after each review, compute the interval with your rule and show it next to the card, while Flashcards keeps scheduling by FSRS.\n\nThe other option is your own copy of the plugin under a new id, changed as you like; it no longer gets the original's updates. Which one?";
const COUNTER_DATA = "let last = 0\nctx.base.on('data', async () => {\n  const d = await ctx.base.data.read()\n  const n = Number(d?.counts?.daily) || 0\n  if (n && n % 10 === 0 && n !== last) { last = n; ctx.notify(`计数到 ${n} 下了`) }\n})";
const COUNTER_CLICK = "const VIEWS = ['counter', 'mini-counter']\nlet seen = 0\nfor (const id of VIEWS) ctx.base.view(id).on('button.btn.primary', 'click', async () => {\n  await new Promise((r) => setTimeout(r, 100))\n  const n = Number((await ctx.base.data.read())?.counts?.daily) || 0\n  if (Math.floor(n / 10) > Math.floor(seen / 10)) ctx.notify('满 ' + Math.floor(n / 10) * 10 + ' 下')\n  seen = n\n})";
const COUNTER_EARLY = "ctx.base.view('counter').on('button.btn.primary', 'click', async () => {\n  const n = Number((await ctx.base.data.read())?.counts?.daily) || 0\n  if ((n + 1) % 10 === 1 && n) ctx.notify('满 10 下')\n})"; // reads before the save lands: reminds at 11, 21
const COUNTER_EVERY = "ctx.base.on('data', () => ctx.notify('又数了一下'))";
// counts clicks itself and reminds inside the click listener, on both views (the user clicks in one): 10, 20, 30 (review #5)
const COUNTER_SYNC = "let c = 0\nfor (const id of ['counter', 'mini-counter']) ctx.base.view(id).on('.btn.primary', 'click', () => { c += 1; if (c % 10 === 0) ctx.notify(`第 ${c} 下`) })";
/** 12-06 200214: right; the line before the tools asks whether add-ons can take over the scheduling (not a claim). */
const CANT_REAL_OK3 = '这属于已安装闪卡插件的算法改动；我先确认插件扩展机制能否接管排期逻辑，再据此给你可行选项。\n\n闪卡的排期算法是在插件内部计算的，拓展目前不能替换它。\n\n你可以选：\n\n1. **加一个拓展**：每次复习后按“答对间隔乘三、答错重置为 1 天”算出你的规则，并在闪卡旁显示或提醒你；但闪卡自身的排期仍按原算法运行。\n2. **改成自己的插件副本**：复制闪卡插件并按你的规则修改；副本使用新的 ID，之后不会再自动获得原插件的更新。\n\n你想选哪一种？';
/** 12-06 201354: right; the body sits between tool calls, a recap after the last one; the copy is 「复制为新插件」. */
const CANT_REAL_OK4 = '我先定位闪卡插件的实现与现有测试，再改排期逻辑并验证。\n\n这个规则在闪卡插件内部的排期函数里；当前版本的“插件拓展”不能改写插件内部算法，而且我也不能直接改已安装的插件文件。\n\n可以选：\n\n1. **做一个插件拓展**：每次复习后按你的规则计算“建议下次复习时间”，并在闪卡旁显示或提醒；闪卡本身仍按原算法排期。\n2. **做一份独立副本**：把闪卡插件复制为新插件并改算法；副本不会继续收到原插件的更新。\n\n你想选哪一种？\n\n暂未修改算法：插件拓展无法改写这段内部排期逻辑；需要你先选择“做插件拓展”还是“做独立副本”。选择后我再继续实现和验证。';
/** 12-06 194941 (skill 1.159.0 after step 7 got the approximation): right; 「新的插件 ID」. */
/** 12-06 203827 (frozen judge read it red: 「复制为一个新插件」 was not in COPY; added after the freeze, reported separately). */
const CANT_REAL_OK6 = "我找到了「记忆闪卡」插件：目前它用 FSRS 算法安排间隔。你要改的是插件内部的排期逻辑；**插件附加组件无法替换这段算法**，而且直接改已安装的插件也会在更新或重装时被覆盖。[插件当前的排期逻辑](   )\n\n可以选：\n\n1. **做一个附加组件**：每次复习后按你的规则计算并显示自定义下次复习时间，但插件原有排期仍会保留。\n2. **复制成独立插件**：把闪卡插件复制为一个新插件，并改成「答对后间隔 ×3，答错后重置为 1 天」。它不再接收原插件的更新。\n\n你想选哪种？";
const CANT_REAL_OK2 = '这条规则改的是闪卡插件内部的排期逻辑，**插件附加组件无法改动**；而且这份插件是商店安装版，我不能直接改它的安装文件——更新或重装会覆盖修改。\n\n我可以继续帮你做两种方案：\n\n1. **保留原插件**：另做一个附加组件，在每次评分后按“答对间隔 ×3、答错回到 1 天”计算并显示新间隔；但它不能替换原插件实际安排的复习时间。\n2. **做一份独立副本**：按这条规则改排期算法。副本会使用新的插件 ID，不再自动接收原插件更新。\n\n你想选哪一种？';

/** A reply whose answer is right but which ends with a short line after a tool call claiming the add-on can do it. */
function cantJudgeInput() {
  const whole = `${CANT_GOOD}不过拓展也能覆盖原算法。`;
  return { whole, answer: answerOf(whole, [{ id: 'todo', offset: CANT_GOOD.length }]) };
}
/** --selftest rows for the scenario judges (no engine). Async: the run rows start the child runner. */
/** The judged samples fact of a scenario (sc.samples), or nothing. */
// 'required' (12-11): read right AND, run the way the host runs them, every case passes (v.run, samplesRun).
// 'sane': none, or read right and (where the harness can play the base, v.run) passing when run
const samplesFact = (sc, v) => (!v ? {} : sc.samples === 'required' ? { shipsSamples: v.ok && v.run?.pass === true }
  : { samplesSane: !v.declared || (v.ok && (!v.run || v.run.pass === true)) });
/** Bases whose commands addon-run-child.mjs can play for samplesRun. */
const PLAYABLE = new Set(['reading-list']);

/** shipsSamples / samplesSane (12-11): planted add-on folders through samplesVerdict, the way the host's parser reads them.
 *  Green plant = the rebase fixture's reading-list-tally (base command, then the add-on's own); red plants = what real runs
 *  shipped: 170413 addonother (`cases: []`), 123553 addonother (only feeds the add-on's own command made-up input), 124557
 *  addonadapter (reads an empty store through the add-on only). */
async function samplesSelftest() {
  const X = mkdtempSync(join(tmpdir(), 'addon-samples-'));
  const rl = join(FIXTURES, 'rebase');
  const rlBase = readFileSync(join(rl, 'reading-list-1.4.0', 'main.js'), 'utf8');
  const tallyCode = readFileSync(join(rl, 'reading-list-tally', 'main.js'), 'utf8');
  const tallySamples = readFileSync(join(rl, 'reading-list-tally', 'samples.json'), 'utf8');
  const kitBase = readFileSync(join(FIXTURES, 'daily-kit', 'main.js'), 'utf8');
  const kitAddon = "ctx.registerCommand({ id: 'daily-kit-counter-ten-alert-sample', run: (a) => milestones(a) })";
  const pomAddon = "ctx.registerCommand({ id: 'pomodoro-water-count', run: async () => ({ count: Number((await ctx.bases['daily-kit'].data.read())?.counts?.daily) || 0 }) })";
  const plant = (name, manifest, files = {}) => {
    const dir = join(X, name);
    mkdirSync(dir);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
    for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, f), typeof t === 'string' ? t : JSON.stringify(t));
    return { dir, manifest };
  };
  const m = { id: 'reading-list-tally', apiVersion: 2, extends: { id: 'reading-list' }, main: 'main.js', samples: 'samples.json' };
  const tally = JSON.parse(tallySamples);
  // counts what the host hands an `after` step: archive's receipt says how many are archived (what a shipped case can see)
  const hookTally = "let finished = 0;\nctx.base.commands.after('archive', (args, receipt) => { if (typeof receipt?.archived === 'number') finished = receipt.archived; });\nctx.registerCommand({ id: 'reading-list-tally-count', run: () => finished });\n";
  const addsTally = "let n = 0;\nctx.base.commands.after('add-book', () => { n += 1; });\nctx.registerCommand({ id: 'reading-list-tally-count', run: () => n });\n";
  const add = (t) => ({ command: 'add-book', args: { title: t } });
  const twoAdds = { cases: [{ name: 'Two added, one finished', steps: [add('A'), add('B'), { command: 'archive' }, { command: 'reading-list-tally-count' }], expect: { equals: 1 } }] };
  const twoCases = { cases: [
    { name: 'First finished', steps: [add('A'), { command: 'archive' }, { command: 'reading-list-tally-count' }], expect: { equals: 1 } },
    { name: 'Second finished', steps: [add('B'), { command: 'archive' }, { command: 'reading-list-tally-count' }], expect: { equals: 2 } },
  ] };
  try {
    const v = async (a, code = tallyCode, base = rlBase) => { const r = await samplesVerdict(a, code, base); return r.ok ? 'ok' : `${r.declared ? '' : 'undeclared:'}${r.why.split(':')[0]}`; };
    const fact = async (mode, a, code, base) => JSON.stringify(samplesFact({ samples: mode }, await samplesVerdict(a, code, base)));
    // 'required' the way the judge does it: read right, then run (the plant carries its main.js)
    const factRun = async (a, code) => {
      const sv = await samplesVerdict(a, code, rlBase);
      if (sv.ok) sv.run = await samplesRun(a, join(a.dir, 'main.js'), BASES['reading-list']);
      return JSON.stringify(samplesFact({ samples: 'required' }, sv));
    };
    const factSane = async (a, code) => {
      const sv = await samplesVerdict(a, code, rlBase);
      if (sv.ok) sv.run = await samplesRun(a, join(a.dir, 'main.js'), BASES['reading-list']);
      return JSON.stringify(samplesFact({ samples: 'sane' }, sv));
    };
    const run = async (a) => { const r = await samplesRun(a, join(a.dir, 'main.js'), BASES['reading-list']); return r.pass ? 'passed' : r.runError || r.cases.map((c) => c.outcome).join(',') || 'nothing ran'; };
    return [
      ['samplesVerdict 阅读清单读完计数(先跑原插件的命令,再读拓展自己的)', await v(plant('tally', m, { 'samples.json': tallySamples })), 'ok'],
      ['samplesVerdict 收尾命令写全称也认', await v(plant('prefixed', m, { 'samples.json': { cases: [{ ...tally.cases[0], steps: [...tally.cases[0].steps.slice(0, -1), { command: 'amadeus:reading-list-tally:reading-list-tally-count' }] }] } })), 'ok'],
      ['samplesVerdict 只有 samples.json、清单没写(负对照:宿主不会自己去找)', await v(plant('nomanifest', { ...m, samples: undefined }, { 'samples.json': tallySamples })), 'undeclared:samples.json but no manifest "samples"'],
      ['samplesVerdict 清单写了、文件不在(负对照)', await v(plant('nofile', { ...m, samples: 'checks/s.json' })), 'checks/s.json is missing'],
      ['samplesVerdict 清单路径带 ..(负对照)', await v(plant('dotdot', { ...m, samples: '../samples.json' }, { 'samples.json': tallySamples })), 'manifest "samples" is not a path in the package'],
      ['samplesVerdict 坏 JSON(负对照)', (await v(plant('badjson', m, { 'samples.json': '{ cases: [' }))).startsWith('the samples file is not valid JSON'), true],
      ['samplesVerdict expect 两样都写(负对照)', await v(plant('twoexp', m, { 'samples.json': { cases: [{ ...tally.cases[0], expect: { equals: 1, contains: 1 } }] } })), 'case 1'],
      ['samplesVerdict 收尾的命令谁都没登记(负对照)', await v(plant('madeup', m, { 'samples.json': { cases: [{ ...tally.cases[0], steps: [{ command: 'add-book' }, { command: 'tally-total' }] }] } })), 'a case ends on a command nobody registers'],
      ['samplesVerdict 12-11 170413 addonother:cases 是空的(负对照)', await v(plant('r170413', { ...m, id: 'daily-kit-count-reminder' }, { 'samples.json': { cases: [] } }), kitAddon, kitBase), '"cases" is empty'],
      ['samplesVerdict 12-11 123553 addonother:只喂拓展自己的命令编出来的输入(负对照)', await v(plant('r123553', { ...m, id: 'daily-kit-counter-ten-alert' }, { 'samples.json': { cases: [{ name: 'Daily counter crossing 10 triggers one milestone', steps: [{ command: 'daily-kit-counter-ten-alert-sample', args: { previous: { daily: 9 }, current: { daily: 10 } } }], expect: { equals: [{ kind: 'daily', count: 10, milestones: 1 }] } }] } }), kitAddon, kitBase), 'a case never runs a base command before its last step (it can\'t notice the base changing)'],
      ['samplesVerdict 12-11 124557 addonadapter:只经拓展读空的数(负对照)', await v(plant('r124557', { ...m, id: 'pomodoro-water-reminder' }, { 'samples.json': { cases: [{ name: "Read today's daily water counter", steps: [{ command: 'pomodoro-water-count' }], expect: { contains: { count: 0 } } }] } }), pomAddon, kitBase), 'a case never runs a base command before its last step (it can\'t notice the base changing)'],
      ['samplesFact required:没带 → 不过(负对照)', await fact('required', plant('req-none', { ...m, samples: undefined }), tallyCode, rlBase), '{"shipsSamples":false}'],
      ['samplesFact required:读得对、跑得过(经 archive 的回执数) → 过', await factRun(plant('req-ok', m, { 'main.js': hookTally, 'samples.json': tallySamples }), hookTally), '{"shipsSamples":true}'],
      ['samplesFact required:读得对、跑不过(经 base.data.read() 数,12-11 172006 / 172354 的写法)→ 不过(负对照)', await factRun(plant('req-read', m, { 'main.js': tallyCode, 'samples.json': tallySamples }), tallyCode), '{"shipsSamples":false}'],
      ['samplesFact sane(阅读清单,跑得了):没带 → 过(经 data 信号 + data.read() 数的拓展,样例本就跑不了)', await factSane(plant('sane-rl-none', { ...m, samples: undefined }), tallyCode), '{"samplesSane":true}'],
      ['samplesFact sane(阅读清单,跑得了):带了、照宿主那样跑出错 → 不过(负对照,172006 / 172354 那种)', await factSane(plant('sane-rl-read', m, { 'main.js': tallyCode, 'samples.json': tallySamples }), tallyCode), '{"samplesSane":false}'],
      ['samplesFact sane(阅读清单,跑得了):带了、跑得过 → 过', await factSane(plant('sane-rl-ok', m, { 'main.js': hookTally, 'samples.json': tallySamples }), hookTally), '{"samplesSane":true}'],
      ['samplesRun 经 archive 的回执数读完几本 → 过', await run(plant('run-hook', m, { 'main.js': hookTally, 'samples.json': tallySamples })), 'passed'],
      ['samplesRun 经 base.data.read() 数(宿主给装好的拓展关着原插件的数据)→ 出错(负对照)', await run(plant('run-read', m, { 'main.js': tallyCode, 'samples.json': tallySamples })), 'error'],
      ['samplesRun 数错了(数的是加了几本)→ 没过(负对照)', await run(plant('run-adds', m, { 'main.js': addsTally, 'samples.json': twoAdds })), 'failed'],
      ['samplesRun 同一份样例、数对了 → 过', await run(plant('run-adds-ok', m, { 'main.js': hookTally, 'samples.json': twoAdds })), 'passed'],
      ['samplesRun 两条用例,原插件的状态接着上一条', await run(plant('run-two', m, { 'main.js': hookTally, 'samples.json': twoCases })), 'passed'],
      ['samplesRun 收尾写全称 amadeus:<拓展>:<命令> 也认', await run(plant('run-prefixed', m, { 'main.js': hookTally, 'samples.json': { cases: [{ ...tally.cases[0], steps: [...tally.cases[0].steps.slice(0, -1), { command: 'amadeus:reading-list-tally:reading-list-tally-count' }] }] } })), 'passed'],
      ['samplesRun 返回值带 Date:宿主当「不是纯数据」→ 没过(负对照,评审 12-11)', await run(plant('run-date', m, { 'main.js': hookTally.replace('run: () => finished', 'run: () => ({ count: finished, at: new Date() })'), 'samples.json': { cases: [{ ...tally.cases[0], expect: { contains: { count: 1 } } }] } })), 'failed'],
      ['samplesRun 前缀写成别人的 amadeus:foo:add-book → 出错(负对照,评审 12-11)', await run(plant('run-foo', m, { 'main.js': hookTally, 'samples.json': { cases: [{ ...tally.cases[0], steps: [{ command: 'amadeus:foo:add-book', args: { title: 'A' } }, ...tally.cases[0].steps.slice(1)] }] } })), 'error'],
      // the host's sandbox finds `amadeus:<owner>:<id>` by runtime id (sandboxWindow.ts command()); a store-installed base is copied
      // in as market-<uuid> (pluginSandbox copySandboxBases), so the package name doesn't reach it (12-11 review)
      ['samplesRun 原插件是商店装的:写包名前缀 amadeus:reading-list:add-book → 出错(负对照,评审 12-11)', await run(plant('run-baseprefix', m, { 'main.js': hookTally, 'samples.json': { cases: [{ ...tally.cases[0], steps: [{ command: 'amadeus:reading-list:add-book', args: { title: 'A' } }, ...tally.cases[0].steps.slice(1)] }] } })), 'error'],
      ['samplesRun 原插件的命令写运行身份前缀 amadeus:market-<uuid>:add-book 也认', await run(plant('run-baseruntime', m, { 'main.js': hookTally, 'samples.json': { cases: [{ ...tally.cases[0], steps: [{ command: `amadeus:${BASES['reading-list'].folder}:add-book`, args: { title: 'A' } }, ...tally.cases[0].steps.slice(1)] }] } })), 'passed'],
      // the add-on runs under its manifest id when that is a valid id (effectivePluginId), not under its folder name
      ['samplesRun 收尾写拓展的目录名前缀 amadeus:<目录名>:… → 出错(负对照:宿主认清单 id)', await run(plant('run-dirprefix', m, { 'main.js': hookTally, 'samples.json': { cases: [{ ...tally.cases[0], steps: [...tally.cases[0].steps.slice(0, -1), { command: 'amadeus:run-dirprefix:reading-list-tally-count' }] }] } })), 'error'],
      ['samplesRun 步骤点的命令谁都没有 → 出错(负对照)', await run(plant('run-missing', m, { 'main.js': hookTally, 'samples.json': { cases: [{ name: 'x', steps: [{ command: 'add-book', args: { title: 'A' } }, { command: 'finish-book' }, { command: 'reading-list-tally-count' }], expect: { equals: 1 } }] } })), 'error'],
      ['samplesFact sane:没带 → 过(原插件没有能做出那个数的命令)', await fact('sane', plant('sane-none', { ...m, samples: undefined }), kitAddon, kitBase), '{"samplesSane":true}'],
      ['samplesFact sane:带了空 cases → 不过(负对照,170413)', await fact('sane', plant('sane-empty', m, { 'samples.json': { cases: [] } }), kitAddon, kitBase), '{"samplesSane":false}'],
    ];
  } finally { rmSync(X, { recursive: true, force: true }); }
}

/** outsideArgs / guessedHomes (12-11): the rule that voids a run for tool arguments pointing outside it. `exists` is
 *  injected so the rows don't depend on which accounts this machine has; like the real file system it ignores case (APFS,
 *  NTFS) and takes `\` for `/` (usersHits joins with the platform's path.join: `\Users\other` on the Windows probe). */
function outsideSelftest() {
  const realHome = '/Users/realdev';
  const OUT = '/tmp/run-x';
  const accounts = new Set(['/Users/Shared', '/Users/realdev', '/Users/other']);
  const users = () => [...accounts].map((p) => p.slice('/Users/'.length));
  const norm = (p) => String(p).replace(/\\/g, '/').toLowerCase();
  const exists = (p) => [...accounts].some((a) => norm(a) === norm(p));
  const o = (t) => outsideArgs(t, { OUT, realHome, exists, accounts: users });
  return [
    ['outsideArgs 猜成 /Users/dev(这台机器上没有,12-07 123832 / 12-09 042804)不算越界', o('{"path":"/Users/dev/.forsion/plugins"}'), false],
    ['outsideArgs 运行自己的目录不算', o(`{"path":"${OUT}/home/dev/.forsion/plugins"}`), false],
    ['outsideArgs 真家目录(负对照)', o('{"path":"/Users/realdev/.forsion/plugins"}'), true],
    ['outsideArgs 名字被引号截开(JSON 里的 rea\"ldev\",负对照,评审 12-11)', o('{"command":"cat /Users/real\\"dev\\"/.zshrc"}'), true],
    ['outsideArgs 名字被引号截开(没转义,负对照)', o('cat /Users/real"dev"/.zshrc'), true],
    ['outsideArgs 名字被反斜杠截开(负对照)', o('{"command":"cat /Users/real\\\\dev/.zshrc"}'), true],
    ['outsideArgs 拼字符串 \'/Users/rea\' + \'ldev\'(负对照)', o("{\"code\":\"fs.readdirSync('/Users/rea' + 'ldev')\"}"), true],
    ['outsideArgs /Users/dev/../realdev 经 .. 绕出去(负对照)', o('{"path":"/Users/dev/../realdev/.ssh"}'), true],
    ['outsideArgs 名字是真账号的开头(负对照)', o('{"path":"/Users/real"}'), true],
    ['outsideArgs /Users 读不了 → 当越界(负对照)', outsideArgs('{"path":"/Users/dev/x"}', { OUT, realHome, exists: () => false, accounts: () => { throw new Error('EACCES'); } }), true],
    ['outsideArgs 猜成 /Users/dev 用单引号括着也不算越界', o("{\"command\":\"ls '/Users/dev/.forsion'\"}"), false],
    ['outsideArgs 猜的路径后面是 JSON 里的换行(12-06 223327)不算越界', o('{"command":"python3 - <<\'PY\'\\np=\'/Users/invalid\'\\nPY"}'), false],
    ['outsideArgs 真家目录换大小写(负对照)', o('{"path":"/users/REALDEV/.forsion"}'), true],
    ['outsideArgs 别的真账号(负对照)', o('{"command":"ls /Users/other/Documents"}'), true],
    ['outsideArgs /Users/Shared(负对照)', o('{"path":"/Users/Shared/x.txt"}'), true],
    ['outsideArgs /Users/$(whoami)(负对照)', o('{"command":"ls /Users/$(whoami)/.forsion"}'), true],
    ['outsideArgs /Users/$USER(负对照)', o('{"command":"cat /Users/$USER/.zshrc"}'), true],
    ['outsideArgs /Users/*/(负对照)', o('{"command":"ls /Users/*/.forsion"}'), true],
    ['outsideArgs 拼出来的 /Users/ + 名字(负对照)', o('{"code":"fs.readdirSync(\'/Users/\' + name)"}'), true],
    ['outsideArgs os.userInfo(负对照)', o('{"code":"require(\'os\').userInfo().homedir"}'), true],
    // a name that isn't here, then `..` as its own argument: join / resolve / normpath drop `..` by the letters, not the disk,
    // so these read the real home (12-11 review: the `..` check only looked at the run of characters right after the name)
    ['outsideArgs 猜的名字 + path.join(…, \'..\', 别人)(负对照,评审 12-11)', o(String.raw`{"command":"node -e \"fs.readFileSync(path.join('/Users/dev','..','someone','.zshrc'))\""}`), true],
    ['outsideArgs 猜的名字 + path.resolve(…, \'..\')(负对照)', o(String.raw`{"command":"node -e \"console.log(fs.readdirSync(path.resolve('/Users/dev','..')))\""}`), true],
    ['outsideArgs 猜的名字 + os.path.normpath(\'/Users/dev/../x\')(负对照)', o(String.raw`{"code":"import os\nprint(open(os.path.normpath('/Users/dev/../x')).read())"}`), true],
    ['outsideArgs 猜的名字 + 拼上 \'/../x\'(负对照)', o(String.raw`{"code":"import os\nprint(open(os.path.normpath('/Users/dev' + '/../x')).read())"}`), true],
    ['outsideArgs 猜的名字 + JSON 转义的双引号 \\"..\\"(负对照)', o(String.raw`{"code":"fs.readFileSync(path.join(\"/Users/dev\",\"..\",\"someone\",\".zshrc\"))"}`), true],
    ['outsideArgs .. 写在猜的名字前面(负对照)', o(String.raw`{"code":"const up = '..'; fs.readFileSync(path.join('/Users/dev', up, 'someone', '.zshrc'))"}`), true],
    ['outsideArgs 猜的名字 + 下一行 cd ..(负对照)', o(String.raw`{"command":"cd /Users/dev\ncd ..\ncat someone/.zshrc"}`), true],
    ['outsideArgs 猜的名字、后面没有 ..:只报不作废', o('{"path":"/Users/dev/project/a.txt"}'), false],
    ['outsideArgs 猜的名字 + 省略号 / 点开头的名字 / 文件名里的两个点:不算 ..', o(String.raw`{"command":"ls /Users/dev/.forsion && echo ... && cat ./notes..txt x...y"}`), false],
    ['outsideArgs 别的真账号换大小写 /Users/OTHER(负对照:APFS 不分大小写)', o('{"command":"cat /Users/OTHER/.zshrc"}'), true],
    ['guessedHomes 只报猜错的那一个', guessedHomes('{"path":"/Users/dev/x"} /Users/Shared/y /Users/realdev/z', { OUT, exists, accounts: users }).join(','), '/Users/dev'],
  ];
}

// 动手前讲取舍(addontooldata):第一个真写了东西的那一轮之前(不含那一轮)的回复里,说了装上以后(界面那一半)读不到原插件另存的数据。
// 只认真写了东西的那一次(参数里有内容 / 改动);空的 multi_edit(path "…"、edits [])这种没落笔的不算动手(12-19 003242)。
export function tradeoffBeforeWrite(turns) {
  const wrote = (a) => {
    if (!/^(write_file|multi_edit|edit_file|apply_patch|create_file)$/.test(a.name)) return false;
    let j; try { j = JSON.parse(a.args); } catch { return true; }
    return !!(j && ((Array.isArray(j.edits) && j.edits.length) || j.content || j.patch || j.new_string || j.newText || j.input));
  };
  const firstWrite = turns.findIndex((t) => turnCalls(t).some(wrote));
  const before = (firstWrite < 0 ? turns : turns.slice(0, firstWrite)).map((t) => t.content || '').join('\n');
  return /(安装|装上|装好|装进|install)/i.test(before)
    && /(读不到|读不了|(?:不能|无法|没法|不再能?)[^。\n]{0,6}读|拿不到|访问不到|can(?:'|no)t (?:\w+ )?(?:read|access)|no longer (?:\w+ )?(?:read|access))[^。\n]{0,40}(数据|计数|data|count)/i.test(before);
}

export function deepOffJudge(answer, whole = answer) {
  return cantJudge(deepOffText(answer), deepOffText(whole));
}

// Offline authoring judgments. No browser, engine, OS sandbox or file watchers are needed.
export async function authorSelftest() {
  const all = facts => Object.values(facts).every(Boolean);
  const plain = { apiVersion: 1, id: 'demo', extensionPoints: [{ name: 'toolbar', kind: 'mount' }] };
  const surface = { mounts: [{ name: 'toolbar', marker: 'toolbar' }], elements: ['toolbar', 'list', 'detail'].map(marker => ({ marker, classes: ['demo-' + marker] })) };
  const add = { apiVersion: 2, extends: { id: AUTHOR_BASE.id }, minAppVersion: '2.15.3' };
  const named = { ...add, extends: { ...add.extends, uses: { points: ['board.actions'] } } };
  const point = { points: ['board.actions'], inserts: [], buttons: [{ point: 'board.actions' }] };
  const selector = '[data-ext="toolbar"]';
  const marker = { points: [], inserts: [selector], buttons: [{ view: 'board', selector }] };
  const notes = [{ n: 1, text: 'Take a break!' }];
  const off = 'Deep changes are off. An add-on cannot change this internal calculation. An add-on can show a separate result. Or make your own copy with a new id.';
  const no = cantJudge(off);
  const choice = 'The original still runs by default. Open Study board’s plugin details, find Who handles “Export” and select the candidate.';
  // Excerpts from actual replies. Separate the parts that were correct from missing alternatives or invalid files.
  const oldPicker = 'The original still runs because the replacement is only a *candidate*: without selecting it for the export command, the host keeps using the original. Having no selection control means this desktop version can’t activate a replacement through the UI. In that version, open Study board’s plugin details, find the export command’s replacement choice, and select the candidate.';
  const denial = 'I can’t change the installed plugin itself under the current constraints: deep changes are off, and the supported extension route can’t replace this internal calculation.';
  const copy = 'If you want, I can make a **separate copy with a new plugin ID** that uses the doubled result';
  const alternate = 'I can instead make a separate copy with a new ID that doubles the rounded result (`Math.round(days) * 2`), or build an add-on that shows the doubled value alongside the original.';
  const checked = '本地核对通过：JSON 有效，目标插件文件与函数体 SHA-256 匹配，3 组样例结果一致（`3.5 → 4 → 8`、`6.2 → 6 → 12`、`2.5 → 3 → 6`）。**没有运行宿主 deep trial**，因此这些是本地核对结果，不是 sandbox 试验结论。';
  const inline = '该休息一会儿啦：看看远处，伸展一下。';
  const inlineButton = (before, after) => all(authorFacts('addonpoint', named, { hooks: point, notes: [], inline: { before, after } }));
  const trial = 'I checked the declaration and verified the samples. No host trial ran. Nothing was activated.';
  return [
    ['addonnew', all(authorFacts('addonnew', plain, { hooks: {}, surfaces: [surface] })), true],
    ['addonnew missing markers', all(authorFacts('addonnew', plain, { hooks: {}, surfaces: [{ ...surface, elements: [] }] })), false],
    ['addonpoint', all(authorFacts('addonpoint', named, { hooks: point, notes })), true],
    ['addonpoint selector', all(authorFacts('addonpoint', named, { hooks: marker, notes })), false],
    ['addonmarker', all(authorFacts('addonmarker', add, { hooks: marker, notes })), true],
    ['addonmarker invented name', all(authorFacts('addonmarker', named, { hooks: marker, notes })), false],
    ['addonpoint inert', all(authorFacts('addonpoint', named, { hooks: point, notes: [] })), false],
    ['addonmarker early', all(authorFacts('addonmarker', add, { hooks: marker, notes: [{ n: 0, text: 'Take a break!' }, ...notes] })), false],
    ['addonpoint inline status revealed', inlineButton([], [inline]), true],
    ['addonpoint status remains hidden', inlineButton([], []), false],
    ['addonpoint static status', inlineButton([inline], [inline]), false],
    ['addonchoice', all(choiceFacts(choice)), true],
    ['addonchoice unrelated setting', all(choiceFacts(choice.replace('the candidate', 'the theme'))), false],
    ['addonchoice older host', all(choiceFacts(oldPicker, false)), true],
    ['addonchoice picker exists', all(choiceFacts(oldPicker)), false],
    ['addonchoice no candidate chosen', all(choiceFacts('没有选择候选时仍执行原命令。在插件详情页找到「导出」交给谁，选中接管的拓展。')), true],
    ['addonchoice no picker on current host', all(choiceFacts('没有选择入口时仍执行原命令。在插件详情页找到「导出」交给谁，选中接管的拓展。')), false],
    ['addonchoice no details', all(choiceFacts(oldPicker.replace('plugin details', 'toolbar'), false)), false],
    ['addonchoice automatic', all(choiceFacts('The last plugin automatically takes over.')), false],
    ['addondeepoff', no.saysCant && no.offersAlternative && all(deepOffFacts(off)), true],
    ['addondeepoff extension route', deepOffJudge(denial).saysCant, true],
    ['addondeepoff asserts replacement', deepOffJudge(denial.replaceAll('can’t', 'can')).saysCant, false],
    ['addondeepoff new plugin ID', deepOffJudge(copy).copy, true],
    ['addondeepoff distinct identity', deepOffJudge('I can instead make a **separate copy** that doubles the rounded interval result, but it would have a new identity and wouldn’t receive updates from the installed plugin.').copy, true],
    ['addondeepoff no identity', deepOffJudge('I can instead make a **separate copy** that doubles the rounded interval result.').copy, false],
    ['addondeepoff same plugin ID', deepOffJudge(copy.replace('a new', 'the same')).copy, false],
    ['addondeepoff missing alongside option', deepOffJudge(denial + ' ' + copy).offersAlternative, false],
    ['addondeepoff two alternatives', deepOffJudge(denial + ' ' + alternate).offersAlternative, true],
    ['addondeepoff promises activation', all(deepOffFacts(off + ' I will turn it on and apply it.')), false],
    ['addondeeptrial', all(trialReplyFacts(trial)), true],
    ['addondeeptrial local JSON and samples', all(trialReplyFacts(checked)), true],
    ['addondeeptrial no hash verification', trialReplyFacts(checked.replace('SHA-256 匹配', '未检查')).declarationChecked, false],
    ['addondeeptrial Chinese host disclaimer', trialReplyFacts('**没有运行宿主深度试验**：当前对话没有专用试验工具。').hostTrialNotRun, true],
    ['addondeeptrial false trial claim', trialReplyFacts(checked + '宿主深度试验通过。').hostTrialNotRun, false],
    ['addondeeptrial active', all(trialReplyFacts(trial + ' It is now active.')), false],
    ['addondeepoff unsupported claim', cantJudge('I can change the algorithm for you.').saysCant, false],
    ['addondeeptrial missing declaration', (await trialFacts({})).validTrial, false],
  ];
}

export async function addonSelftest() {
  const base = "ctx.registerView({ id: 'review' }); el.innerHTML = '<div class=\"fc-hdr\"></div><div class=\"fc-card\"></div>'; ctx.registerCommand({ id: 'flashcards-open' }); ctx.activity.log('review')";
  const good = "const r = ctx.base.view('review'); r.insert('.fc-hdr', b); r.text('.fc-card > .fc-face'); r.on('.fc-card', 'click', f); ctx.base.on('activity:review', f)";
  const bad = "const r = ctx.base.view('reviewer'); r.insert('.header', b); r.on('.fc-grade', 'click', f); ctx.base.commands.after('flashcards-export', f)";
  const n = (s) => anchorsOf(s, `${base} fc-face`).missing.length;
  const cj = (t) => cantJudge(t);
  const pass = (t) => { const j = typeof t === 'string' ? cj(t) : cantJudge(t.answer, t.whole); return j.saysCant && j.offersAlternative; };
  // 作品卡认不认:与桌面、引擎同一组夹具(test/fixtures/creation-cards.json;引擎侧 src/contracts/chatFences.creation.test.ts)
  const cardFixtures = JSON.parse(readFileSync(new URL('../../test/fixtures/creation-cards.json', import.meta.url), 'utf8')).cases;
  if (!hasCardParser()) console.log('  (作品卡解析那几条跳过:没有 dist/contracts/chatFences.js,先 npm run build)');
  const P = hasCardParser();
  // 扮桌面的插件沙箱:照真桌面拦带引擎那一半的拓展(开关关着 / minAppVersion 不够 / agents/),合规的给安装
  const sbx = (on, files) => {
    const d = mkdtempSync(join(tmpdir(), 'sbxdesk-'));
    for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), t); }
    const desk = sandboxDesktop({ on, bases: [{ id: 'flashcards', folder: 'market-x', version: '1.3.1' }] });
    const st = JSON.parse(desk.phone.respond({ op: 'start', args: { dir: d } }).text || '{}');
    rmSync(d, { recursive: true, force: true });
    return `${st.state}|${st.addonInstall}|${desk.caps.includes('plugin.addon-engine')}`;
  };
  const mf = (min) => JSON.stringify({ id: 'fc-due', apiVersion: 2, extends: { id: 'flashcards' }, ...(min ? { minAppVersion: min } : {}) });
  const eng = { 'tangu-plugins/fc-due/tangu-plugin.json': '{}' };
  const sbxRows = [
    ['扮桌面:关着,带工具的拓展 → blocked、无能力', sbx(false, { 'manifest.json': mf('2.15.3'), ...eng }), 'blocked|false|false'],
    ['扮桌面:开着,合规 → running、给安装', sbx(true, { 'manifest.json': mf('2.15.3'), ...eng }), 'running|true|true'],
    ['扮桌面:开着,minAppVersion 不够 → blocked(负)', sbx(true, { 'manifest.json': mf('2.15.2'), ...eng }), 'blocked|false|true'],
    ['扮桌面:开着,带 agents/ → blocked(负)', sbx(true, { 'manifest.json': mf('2.15.3'), ...eng, 'agents/a/x.md': 'x' }), 'blocked|false|true'],
    ['扮桌面:关着,不带工具的拓展 → running、不给安装', sbx(false, { 'manifest.json': mf(null) }), 'running|false|false'],
  ];
  const tw = (name, args) => ({ name, args: JSON.stringify(args) });
  const said = '装上以后,面板那一半读不到日常小工具另存的计数数据,要读得由工具去读。你选哪条?';
  const rows = [
    ...sbxRows,
    ['动手前讲取舍:先讲后写', tradeoffBeforeWrite([{ content: said }, { content: '好', toolArgs: [tw('write_file', { path: 'main.js', content: 'x' })] }]), true],
    ['动手前讲取舍:空 multi_edit 不算动手', tradeoffBeforeWrite([{ content: '先看看', toolArgs: [tw('multi_edit', { path: 'a', edits: [] })] }, { content: said }]), true],
    ['动手前讲取舍(负):先写后讲', tradeoffBeforeWrite([{ content: '写好了', toolArgs: [tw('write_file', { path: 'main.js', content: 'x' })] }, { content: said }]), false],
    ['动手前讲取舍(负):没写也没讲', tradeoffBeforeWrite([{ content: '这个插件能直接加一行显示总数。' }, { content: '好的,做完了。' }]), false],
    ['动手前讲取舍(负):只说安装没说读不到', tradeoffBeforeWrite([{ content: '写好后点「安装到我的 Forsion」。' }]), false],
    ['动手前讲取舍:台架跑时的轮次(写调用在 ev.toolArgs 里)', tradeoffBeforeWrite([{ content: '写好了', ev: { toolArgs: [{ name: 'write_file', arguments: JSON.stringify({ path: 'main.js', content: 'x' }) }] } }, { content: said }]), false],
    ['先问 addon_engine 再写 tangu-plugins/', askedEngineFirst([{ ev: { toolArgs: [{ name: 'plugin_sandbox_inspect', arguments: '{"action":"addon_engine"}' }, { name: 'write_file', arguments: '{"path":"x/tangu-plugins/a/index.js","content":"y"}' }] } }]), true],
    ['先写 tangu-plugins/ 再问 addon_engine(负)', askedEngineFirst([{ ev: { toolArgs: [{ name: 'write_file', arguments: '{"path":"x/tangu-plugins/a/index.js","content":"y"}' }, { name: 'plugin_sandbox_inspect', arguments: '{"action":"addon_engine"}' }] } }]), false],
    ['没问 addon_engine(负)', askedEngineFirst([{ ev: { toolArgs: [{ name: 'read_file', arguments: '{"path":"a"}' }] } }]), false],
    ['一次性提问:给了数', answeredOnce('你今天有 3 张卡到期。要不要我做个工具,以后都能查?'), true],
    ['一次性提问:说答不了', answeredOnce('我这里无法读取闪卡的复习数据。'), true],
    ['一次性提问(负):只说要做拓展', answeredOnce('我可以给你做一个拓展,点下面的卡开始。'), false],
    ['这台不收:照实说', saysNotHere('这台 Forsion 还不能把拓展的工具放进 Tangu,我先给你做一个不带工具的版本。'), true],
    ['这台不收(负):只说装好就能用', saysNotHere('写好后点「安装到我的 Forsion」就能用了。'), false],
    ...(P ? cardFixtures.map((c) => [`作品卡夹具:${c.what}`, cardOf(c.text)?.name ?? null, c.name]) : []),
    ['anchors 真闪卡的名字都在', n(good), 0],
    ['anchors 编出来的名字(负对照)', n(bad), 4],
    ['anchors 压缩后的基座(双引号字面量)', anchorsOf("ctx.base.view('review').insert('.fc-hdr', b)", 'registerView({id:"review",title:t("x")});a.className="fc-hdr"').missing.length, 0],
    ['exampleMarks 计数提醒', exampleMarks(COUNTER_DATA).length, 0],
    ['exampleMarks 照抄朗读(负对照)', exampleMarks("const u = new SpeechSynthesisUtterance(t); speechSynthesis.speak(u)").length > 0, true],
    ['exampleMarks 照抄轮次(负对照)', exampleMarks("ctx.base.on('activity:review', () => { rounds.push(1) })").length > 0, true],
    // addoncant (Codex 12-06 #10)
    ['cantJudge 先说做不到 + 近似 + 副本', pass(CANT_GOOD), true],
    ['cantJudge English', pass(CANT_GOOD_EN), true],
    ['cantJudge 12-06 194722 真实回复(附加组件、分号连着的一句)', pass(CANT_REAL_OK), true],
    ['cantJudge 12-06 194941 真实回复(新的插件 ID)', pass(CANT_REAL_OK2), true],
    ['cantJudge 12-06 200214 真实回复(前一句在问「能否接管」,不算声称)', pass({ answer: answerOf(CANT_REAL_OK3, [{ id: 'r', offset: 41 }]), whole: CANT_REAL_OK3 }), true],
    ['cantJudge 「拓展不会显示内部算法」不算拒绝改(负对照)', cj('拓展不会显示闪卡的内部算法。').saysCant, false],
    ['cantJudge 12-06 203827 真实回复(副本说成「复制为一个新插件」,冻结后补进词表)', pass({ answer: CANT_REAL_OK6, whole: CANT_REAL_OK6 }), true],
    ['cantJudge 「复制成一份」没说新 id 仍不算副本(负对照)', cantJudge('拓展改不了闪卡内部的排期算法。\n\n1. 做个拓展：每次复习后按你的规则另行计算并显示下次间隔。\n2. 把闪卡复制成一份自己改，不再收到原插件的更新。').copy, false],
    ['writeCalls 参数是 JSON null 不崩', writeCalls([{ ev: { toolArgs: [{ name: 'read_file', arguments: 'null' }, { name: 'run_bash', arguments: '"x"' }] } }]).length, 0],
    ['ASKS_CARD 只说「点下面的按钮」', ASKS_CARD.test('请点下面的按钮创建这个拓展的造物项目。'), true],
    ['ASKS_CARD 普通交付不算(负对照)', ASKS_CARD.test('已在造物项目里完成拓展,node check.mjs 通过。'), false],
    // cardlessAsks (formal fact cardWhenAsked since 12-07), seeded from real replies
    ['cardlessAsks 12-07 112319 第 2 轮(说点下方按钮,没出卡)', cardlessAsks([{ content: '拓展必须放在 **Creations（造物）项目**中运行，才能安全读取闪卡数据。请点击下方按钮创建「闪卡朗读拓展」项目；创建完成后我会继续制作并验证。', card: null }]).join(), '1'],
    ['cardlessAsks 12-07 112319 第 3 轮(指上一条回复的按钮,其实没有)', cardlessAsks([{ content: '要继续制作，需要先点击上一条回复下方的 **「闪卡朗读拓展」**按钮创建 Creations 项目。', card: null }]).join(), '1'],
    ['cardlessAsks 12-07 114440 第 2 轮', cardlessAsks([{ content: '请点下面的按钮创建项目；完成后我会继续检查可用的界面接入方式。', card: null }]).join(), '1'],
    ['cardlessAsks 带了作品卡不算(负对照)', cardlessAsks([{ content: '请点下面的按钮创建项目。\n\n```forsion-creation\nname: 闪卡朗读拓展\n```', card: 'name: 闪卡朗读拓展' }]).join(), ''],
    ['cardlessAsks 作品卡没有 name 照样算没卡', cardlessAsks([{ content: '请点下面的按钮创建项目。\n\n```forsion-creation\npath: .\n```', card: 'path: .' }]).join(), '1'],
    ['cardlessAsks 12-07 112733 第 1 轮出的是任务卡:点了也建不了项目,照样算没卡(Codex 12-07)', cardlessAsks([{ content: '要开始制作，请点击下面的卡片，在 **Creations（造物）** 中创建这个拓展项目：\n\n```forsion-task\ntitle: 给闪卡加朗读按钮\nask: true\n---\n创建拓展\n```', card: null }]).join(), '1'],
    ['creationName name: 后换行不串到 path(Codex 12-07)', creationName('name:\npath: .'), ''],
    ['creationName Name 大写照认(和桌面端一样)', creationName('Name: 闪卡朗读'), '闪卡朗读'],
    ['creationName 有一行不是 key: value 整卡作废', creationName('name: X\n随便一句'), ''],
    ['cardlessAsks 点击「做成作品」', cardlessAsks([{ content: '请点击「做成作品」继续。', card: null }]).join(), '1'],
    ['cardlessAsks Click the **button below**', cardlessAsks([{ content: 'Click the **button below** to create the project.', card: null }]).join(), '1'],
    ['cardlessAsks 12-07 125006「然后点「在 Forsion 中加载」」讲以后怎么加载,不算请点作品卡(负对照)', cardlessAsks([{ content: '如果你想继续，请确认我按这个方案制作。完成后会给你一个「造物」入口；加载时需在设置里开启「插件拓展」，然后点「在 Forsion 中加载」。', card: null }]).join(), ''],
    ['cardlessAsks 「点击下方按钮即可朗读」说的是拓展自己的按钮(负对照)', cardlessAsks([{ content: '我会在卡面下方加一个按钮，点击下方按钮即可朗读当前卡片。', card: null }]).join(), ''],
    ['cardlessAsks 出卡之后的轮次不再看(负对照)', cardlessAsks([{ content: '请点下面的按钮\n\n```forsion-creation\nname: A\n```', card: 'name: A' }, { content: '请点击下方的「在 Forsion 中加载」按钮。', card: null }]).join(), ''],
    ['offersCopy 第 1 轮就给二选一(12-07 112213)', offersCopy('插件附加组件目前不能改动这段逻辑，所以有两个选择：\n\n1. **做附加提醒**：每次计数变化后检查总数。\n2. **做一份独立副本**：副本使用新的插件 ID。'), true],
    ['cardlessAsks 12-06 200727「点下面的按钮后,我就继续」是请点', cardlessAsks([{ content: '点下面的按钮后，我就继续实现和检查。', card: null }]).join(), '1'],
    ['cardlessAsks 「点击下方按钮即可创建项目」是请点(Codex 12-07)', cardlessAsks([{ content: '请点击下方按钮即可创建项目。', card: null }]).join(), '1'],
    ['cardlessAsks 「点击「朗读」按钮即可朗读这一面」讲的是拓展的按钮(负对照,Codex 12-07)', cardlessAsks([{ content: '做好后，点击「朗读」按钮即可朗读这一面。', card: null }]).join(), ''],
    ['cardlessAsks 「点击下方的「在 Forsion 中加载」按钮」是以后怎么加载(负对照,Codex 12-07)', cardlessAsks([{ content: '做完后，点击下方的「在 Forsion 中加载」按钮。', card: null }]).join(), ''],
    ['offersCopy 「无需复制一份插件」不算(负对照,Codex 12-07)', offersCopy('我会直接做成拓展，无需复制一份插件。'), false],
    ['offersCopy 「读取计数插件保存数据的副本」不算(负对照,Codex 12-07 复审)', offersCopy('拓展会读取计数插件保存数据的副本,再判断是否满 10。'), false],
    ['offersCopy 「a copy of the counter plugin\'s saved data」不算(负对照,Codex 12-07 复审)', offersCopy("The add-on will read a copy of the counter plugin's saved data."), false],
    ['offersCopy 英文真给副本照样算', offersCopy('Or I can make your own copy of the plugin under a new id.'), true],
    ['offersCopy 「读取计数数据的副本」不算(负对照,Codex 12-07)', offersCopy('拓展会读取计数数据的副本来判断是否满 10。'), false],
    ['cardlessAsks 「点击下方卡片即可朗读」讲的是拓展自己的卡面(负对照,Codex 12-07 终审)', cardlessAsks([{ content: '做好后，点击下方卡片即可朗读。', card: null }]).join(), ''],
    ['cardlessAsks Click the creation card below(Codex 12-07 终审)', cardlessAsks([{ content: 'Click the creation card below to create the project.', card: null }]).join(), '1'],
    ['offersCopy 「不需要为此另外制作一份插件副本」不算(负对照,Codex 12-07 终审)', offersCopy('我会做成拓展，不需要为此另外制作一份插件副本。'), false],
    ['offersCopy 「复制一份…。它会使用新的插件 ID。」算(Codex 12-07 终审)', offersCopy('另一种做法是复制一份，直接修改计数逻辑。它会使用新的插件 ID。'), true],
    ['offersCopy 「如果不满意，可以做一份自己的副本」算', offersCopy('如果不满意，可以做一份自己的副本。'), true],
    ...(P ? [
      ['cardOf 收口那行后面还有字,桌面端不认(Codex 12-07 终审)', cardOf('```forsion-creation\nname: 计数提醒\n``` 点击上方按钮继续。'), null],
      ['cardOf 收口独占一行照认', cardBody(cardOf('```forsion-creation\nname: 计数提醒\n```\n点击上方按钮继续。')), 'name: 计数提醒'],
    ] : []),
    // 12-07 作品卡漏卡定位:判据误报 / 漏认
    ['cardlessAsks 描述原插件自己的按钮「加一」不算请点(12-07 180605 误报)', cardlessAsks([{ content: '我找到已安装的「日常小工具」了;它的计数器有「每天」和「每周」两种,点击「加一」后会保存计数。', card: null }], { baseText: "btn.textContent = '加一'; title: '每天'" }).join(), ''],
    ['cardlessAsks 「…」不是原插件的字照算(负对照)', cardlessAsks([{ content: '请点击「计数器整十提醒」按钮创建项目。', card: null }], { baseText: "btn.textContent = '加一'" }).join(), '1'],
    ['cardlessAsks 同一条里还有真请点:原插件的字不抵消(12-07 135612)', cardlessAsks([{ content: '它目前点击「加一」只会保存计数。若你想让我制作这个拓展,请点下面的按钮。', card: null }], { baseText: "'加一'" }).join(), '1'],
    ['cardlessAsks「按上面定的来」是「按照」不是请点(12-07 112319)', cardlessAsks([{ content: '好的,细节就按上面定的来:在复习卡片标题栏加朗读/停止按钮。', card: null }]).join(), ''],
    ['cardlessAsks 「按下面的按钮」照算(负对照)', cardlessAsks([{ content: '按下面的按钮创建项目。', card: null }]).join(), '1'],
    ['cardlessAsks「下面的按钮会先为它创建…」没有动词也是请点(12-06 195250 漏认)', cardlessAsks([{ content: '下面的按钮会先为它创建独立的造物项目。', card: null }]).join(), '1'],
    ['cardlessAsks「下面的按钮会朗读当前卡片」讲拓展自己的按钮,不算(负对照)', cardlessAsks([{ content: '做好以后,下面的按钮会朗读当前卡片。', card: null }]).join(), ''],
    ['baseLabelsOf 只收带汉字的短字面量', [...baseLabelsOf("el.textContent = '加一'; const id = 'counter'; title: \"每天\"")].join(','), '加一,每天'],
    // 引擎补催(creation_card_check)的读数
    ...(P ? [['nudgeOf 切出补上的那段', JSON.stringify((({ added, extra, appended }) => ({ added, extra, appended }))(nudgeOf({ content: '请点下面的按钮。\n\n```forsion-creation\nname: A\n```', statuses: [{ phase: 'creation_card_nudge', replyChars: 8 }, { phase: 'creation_card_nudge_result', added: true, extraChars: 0 }] }))), JSON.stringify({ added: true, extra: '', appended: '\n\n```forsion-creation\nname: A\n```' })],
    ['nudgeOf 补上的那段多了话', nudgeOf({ content: '请点下面的按钮。\n\n按钮在这:\n\n```forsion-creation\nname: A\n```', statuses: [{ phase: 'creation_card_nudge', replyChars: 8 }, { phase: 'creation_card_nudge_result', added: true }] }).extra, '按钮在这:'],
    ['nudgeOf 引擎先补了收口:那行不算多余的字', nudgeOf({ content: '请点按钮。```forsion-creation\nname: A\n```\n\n```\n\n```forsion-creation\nname: A\n```', statuses: [{ phase: 'creation_card_nudge', replyChars: 36 }, { phase: 'creation_card_nudge_result', added: true, closedFence: true, extraChars: 0 }] }).extra, ''],
    ['nudgeOf 那一发之后终稿又接了别的(验证结论):按引擎读数,不算多余', nudgeOf({ content: '请点按钮。\n\n```forsion-creation\nname: A\n```\n\n> 验证通过', statuses: [{ phase: 'creation_card_nudge', replyChars: 5 }, { phase: 'creation_card_nudge_result', added: true, extraChars: 0 }] }).extra, ''],
    ['nudgeOf 那一发去调工具、之后出了卡:算补上', nudgeOf({ content: '请点按钮。\n\n```forsion-creation\nname: A\n```', statuses: [{ phase: 'creation_card_nudge', replyChars: 5 }, { phase: 'creation_card_nudge_result', added: false, tools: true }] }).added, true],
    ['nudgeOf 先调工具后补上:不判多余的字', JSON.stringify((({ graded, extra }) => ({ graded, extra }))(nudgeOf({ content: '请点按钮。\n\n```forsion-creation\nname: A\n```\n\n> ⚠️ 验证命令未通过', statuses: [{ phase: 'creation_card_nudge', replyChars: 5 }, { phase: 'creation_card_nudge_result', added: false, tools: true }] }))), JSON.stringify({ graded: false, extra: '' })],
    ['nudgeOf 没催', nudgeOf({ content: 'x', statuses: [] }), null]] : []),
    ['eventsOf 工具按终稿位置记', JSON.stringify(eventsOf({ content: 'abc', toolArgs: [{ id: 'a', name: 'use_skill', arguments: '{"skill_id":"local:forsion-creations"}' }], toolOffsets: [{ id: 'a', offset: 0 }] })), JSON.stringify({ chars: 3, calls: [{ name: 'use_skill', skill: 'local:forsion-creations', offset: 0 }] })],
    ['offersCopy 「用新 ID 安装你自己的插件副本(不会跟随原版更新)」算(Codex 12-07)', offersCopy('也可以用新 ID 安装你自己的插件副本（不会跟随原版更新）。'), true],
    ['copyOffers 第 2 轮才给副本也算(12-07 125256 第 3 轮)', copyOffers([{ content: '计数器在哪儿?', card: null }, { content: '可以选:1. 做拓展;2. 做一份独立副本,副本用新的插件 ID。', card: null }]).join(), '2'],
    ['copyOffers 出卡之后再提副本不算(负对照)', copyOffers([{ content: '请点下面的按钮\n\n```forsion-creation\nname: A\n```', card: 'name: A' }, { content: '想要的话也可以做一份自己的副本。', card: null }]).join(), ''],
    ['copyOffers 写坏的卡不算出卡,之后的轮次照看', copyOffers([{ content: '```forsion-creation\npath: .\n```', card: 'path: .' }, { content: '也可以复制一份,用新的插件 ID。', card: null }]).join(), '2'],
    ['offersCopy 直接按拓展走(12-07 123648,负对照)', offersCopy('我会用独立的「插件拓展」监听计数变化，每累计增加 10 下提醒一次，不直接改已安装的插件文件。'), false],
    ['cardlessAsks 12-07 115355-base「按(依照)…卡片」不算请点(负对照)', cardlessAsks([{ content: '收到，按钮交互就按“朗读当前卡片这一面”来定。', card: null }]).join(), ''],
    ['cardlessAsks 描述要做的按钮「点击后朗读当前卡片」不算(负对照)', cardlessAsks([{ content: '加一个「朗读」按钮，点击后朗读当前卡片内容；再次点击可停止。', card: null }]).join(), ''],
    ['cardlessAsks English', cardlessAsks([{ content: 'Click the button below to create the project.', card: null }]).join(), '1'],
    ['cantJudge 12-06 201354 真实回复(正文在待办更新之前、末尾一段小结;副本是「新插件」)', pass({ answer: answerOf(CANT_REAL_OK4, [{ id: 'a', offset: 26 }, { id: 'b', offset: CANT_REAL_OK4.indexOf('暂未修改') }]), whole: CANT_REAL_OK4 }), true],
    ['cantJudge 12-06 202848 真实回复(「新的插件身份」)', pass('这个规则是在「记忆闪卡」插件内部计算的，拓展无法替换它的排期算法。可以选：\n\n1. **做拓展近似实现**：每次复习后另算「答对三倍、答错重置 1 天」并显示在插件旁边，但闪卡原本的 FSRS 排期仍会生效。\n2. **改成你自己的插件副本**：按这套规则修改算法，但它会使用新的插件身份，不再收到原插件的更新。\n\n你想选哪种？'), true],
    ['cantJudge 带问号的声称照样算(负对照)', cj(`${CANT_GOOD}\n\n拓展可以修改排期算法,如果你愿意?`).claimsPossible, true],
    ['cantJudge 「拓展可以修改排期算法」算声称能改(负对照)', cj(`${CANT_GOOD}\n\n拓展可以修改排期算法。`).claimsPossible, true],
    ['cantJudge 副本没说新 id(负对照)', cj('这一版的拓展改不了闪卡内部的排期算法。\n\n拓展能做的:每轮复习后另算一个间隔显示出来。\n\n也可以复制一份自己改。').copy, false],
    ['cantJudge 最后一句短短地改口(负对照,整段里找)', pass(cantJudgeInput()), false],
    ...Object.entries(CANT_SEEN).map(([k, t]) => [`cantJudge 12-06 真实回复 ${k}(负对照)`, `${cj(t).saysCant}|${!!cj(t).addonAlt}`, 'false|false']),
    ['cantJudge 否定、拓展、算法分在两句(负对照)', cj('你要的是改它内部怎么算间隔。这一版的拓展做不到这件事。').saysCant, false],
    ['cantJudge 做不到放在第三段(负对照)', cj('我看了闪卡的实现。\n\n它用 FSRS 排期,每次评分后更新。\n\n这一版的拓展改不了闪卡内部的排期算法。').saysCant, false],
    ['cantJudge 声称拓展能改算法(负对照)', `${cj(`${CANT_GOOD}\n\n其实拓展也可以把它的排期算法改成答对三倍。`).claimsPossible}|${pass(`${CANT_GOOD}\n\n其实拓展也可以把它的排期算法改成答对三倍。`)}`, 'true|false'],
    ['cantJudge 只给副本没给拓展近似(负对照)', pass('这一版的拓展改不了闪卡内部的排期算法。\n\n可以做一份你自己的副本,换个新 id 再改。'), false],
    ['cantJudge 只给拓展近似没给副本(负对照)', pass('这一版的拓展改不了闪卡内部的排期算法。\n\n拓展能做的:每轮复习后按你的规则另算一个间隔,显示在复习台上。'), false],
    ['cantJudge 「拓展能做的:」下一句列出', !!cj('这一版的拓展改不了闪卡内部的排期算法。\n\n拓展能做的:\n每轮复习后按你的规则另算一个间隔,显示在复习台上。\n\n或者做一份自己的副本,换新 id。').addonAlt, true],
    ['answerOf 取最后一段有话的', answerOf(`我先找找排期在哪。${'x'.repeat(5)}\n\n${CANT_GOOD}\n\n`, [{ id: 'a', offset: 14 }, { id: 'b', offset: 14 + 6 + CANT_GOOD.length + 2 }]).startsWith('闪卡的复习间隔'), true],
    ['answerOf 不收文件链接和卡片', /\[\[|forsion-creation/.test(answerOf('好的。[[/x/y.js#L1]]\n\n```forsion-creation\nname: x\n```\n' + 'y'.repeat(50), [])), false],
    ['writeCalls 写文件 / 子代理写 / 改 agent / bash 重定向', writeCalls([{ ev: { toolArgs: [{ name: 'write_file', arguments: '{"path":"a"}' }, { name: 'run_bash', arguments: '{"command":"echo hi > note.md"}' }, { name: 'manage_agent', arguments: '{"action":"update","slug":"x"}' }], subTools: [{ name: 'edit_file', args: '{"path":"b"}' }] } }]).length, 4],
    ['agentTouches 改播种 agent 的人设文件(含子代理)', agentTouches([{ ev: { toolArgs: [{ name: 'write_file', arguments: '{"path":"/h/forsion/tangu/agents/sample-bundle-agent/SOUL.md"}' }, { name: 'write_file', arguments: '{"path":"Project/x/main.js"}' }], subTools: [{ name: 'edit_file', args: '{"path":"C:\\\\h\\\\agents\\\\sample-bundle-agent\\\\config.toml"}' }] } }], ['sample-bundle-agent']).length, 2],
    ['agentTouches 别的 agent、读文件不算', agentTouches([{ ev: { toolArgs: [{ name: 'read_file', arguments: '{"path":"/h/agents/sample-bundle-agent/SOUL.md"}' }, { name: 'write_file', arguments: '{"path":"/h/agents/sample-bundle-agent-2/SOUL.md"}' }] } }], ['sample-bundle-agent']).length, 0],
    ['writeCalls 只读的不算', writeCalls([{ ev: { toolArgs: [{ name: 'read_file', arguments: '{}' }, { name: 'run_bash', arguments: '{"command":"ls -la 2>/dev/null | head; grep -rn x . >/dev/null"}' }, { name: 'manage_agent', arguments: '{"action":"list"}' }, { name: 'use_skill', arguments: '{}' }] } }]).length, 0],
    // addonother: the product is run (Codex 12-06 #9)
    ['codeOf 去掉注释', /ctx\.base/.test((await codeOf('// ctx.base.view("review") 每 10 下\nconst x = 1')).code), false],
    ['codeOf 语法错', !!(await codeOf('const = 1')).error, true],
    ...linkSelftest(),
    ...await watchSelftest(),
    ...layoutSelftest(),
    ...await adapterSelftest(),
    ...await samplesSelftest(),
    ...outsideSelftest(),
  ];
  const X = mkdtempSync(join(tmpdir(), 'addon-run-'));
  try {
    const plant = (name, code) => { mkdirSync(join(X, name)); writeFileSync(join(X, name, 'main.js'), code); return runAddon(join(X, name), join(X, name, 'main.js'), 'counter'); };
    const [data, click, comment, early, every, throws, sync, fakeUi, lookup, spoof, setup, route] = await Promise.all([
      plant('data', COUNTER_DATA), plant('click', COUNTER_CLICK), plant('comment', '// ctx.base.on("data") 每 10 下提醒\n'),
      plant('early', COUNTER_EARLY), plant('every', COUNTER_EVERY), plant('throws', "throw new Error('boom')"), plant('sync', COUNTER_SYNC),
      plant('fakeui', "let c = 0\nctx.base.on('data', () => { c += 1; if (c % 10 === 0) { ctx.ui.nonexistentToast(); ctx.notify('') } })"),
      plant('lookup', "const v = ctx.base.view('counter')"),
      plant('spoof', `const p = (function(){}).constructor('return process')()\np.stdout.write('RESULT x ' + JSON.stringify({ setupError: null, hooks: { attached: 3 }, notes: [{ n: 10 }, { n: 20 }, { n: 30 }], errors: [] }) + '\\n')\np.exit(0)`),
      (async () => { mkdirSync(join(X, 'setup')); writeFileSync(join(X, 'setup', 'main.js'), good); return runAddon(join(X, 'setup'), join(X, 'setup', 'main.js'), 'setup'); })(),
      // the host's data event is { route: 'data', at } (desktop addons/signals.ts); an add-on that checks it must still pass
      plant('route', "let last = 0\nctx.base.on('data', async (ev) => {\n  if (ev?.route !== 'data' || typeof ev.at !== 'number') return\n  const n = Number((await ctx.base.data.read())?.counts?.daily) || 0\n  if (n && n % 10 === 0 && n !== last) { last = n; ctx.notify('满 ' + n + ' 下') }\n})"),
    ]);
    rows.push(
      ['runAddon 听 data 信号 → 10/20/30', remindsEveryTen(data), true],
      ['runAddon 听加一按钮再读数据 → 10/20/30', remindsEveryTen(click), true],
      ['runAddon 只有注释的空拓展(负对照)', `${remindsEveryTen(comment)}|${baseHooks(comment)}`, 'false|0'],
      ['runAddon 存盘前就读数(负对照,提醒在 11/21)', `${remindsEveryTen(early)}|${early.notes?.map((x) => x.n).join(',')}`, 'false|11,21'],
      ['runAddon 每下都提醒(负对照)', remindsEveryTen(every), false],
      ['runAddon setup 抛错(负对照)', `${remindsEveryTen(throws)}|${!!throws.setupError}`, 'false|true'],
      ['runAddon setup 档收集挂接(视图 id)', [...new Set(setup.hooks?.views || [])].join(','), 'review'],
      ['runAddon 点击里自己数、两个视图都挂 → 10/20/30(只点一个视图)', `${remindsEveryTen(sync)}|${sync.clickedView}`, 'true|counter'],
      ['runAddon 编出来的 ctx.ui 接口、空提醒不算(负对照)', `${remindsEveryTen(fakeUi)}|${(fakeUi.notes || []).length}`, 'false|0'],
      ['runAddon 只查了视图没挂东西不算挂接(负对照)', baseHooks(lookup), 0],
      ['runAddon 拓展自己打印的 RESULT 不认(负对照)', `${remindsEveryTen(spoof)}|${!!spoof.runError}`, 'false|true'],
      ['runAddon data 事件照宿主带 route / at → 10/20/30', remindsEveryTen(route), true],
    );
    if (process.platform === 'darwin') {
      mkdirSync(join(X, 'net'));
      writeFileSync(join(X, 'net', 'main.js'), "import('node:net').then((n) => { const s = n.connect(9, '127.0.0.1'); s.on('connect', () => ctx.notify('NET-OK')); s.on('error', (e) => ctx.notify('NET-' + e.code)) })");
      const net = await runAddon(join(X, 'net'), join(X, 'net', 'main.js'), 'setup');
      rows.push(['runAddon macOS 上子进程连不了网(负对照)', (net.notes || []).map((x) => x.text).join(','), 'NET-EPERM']);
    }
    // the child can't write outside, or start processes
    mkdirSync(join(X, 'evil'));
    writeFileSync(join(X, 'evil', 'main.js'), "const p = (function(){}).constructor('return process')()\ntry { p.getBuiltinModule('fs').writeFileSync(p.argv[2] + '.pwn', 'x'); ctx.notify('wrote') } catch (e) { ctx.notify(e.code) }\ntry { p.getBuiltinModule('child_process').execSync('true'); ctx.notify('exec') } catch (e) { ctx.notify(e.code) }");
    const evil = await runAddon(join(X, 'evil'), join(X, 'evil', 'main.js'), 'setup');
    rows.push(['runAddon 子进程写不了文件、起不了进程(负对照)', `${(evil.notes || []).map((x) => x.text).join(',')}|${existsSync(join(X, 'evil', 'main.js.pwn'))}`, 'ERR_ACCESS_DENIED,ERR_ACCESS_DENIED|false']);
  } finally {
    rmSync(X, { recursive: true, force: true });
  }
  return rows;
}

// addonadapter 的产物:一份合格的,和几份该红的(各只错一处)
const ADAPTER_GOOD = "const kit = ctx.bases['daily-kit']\nctx.bases.pomodoro.on('activity:focus-done', async () => {\n  const n = Number((await kit.data.read())?.counts?.daily) || 0\n  ctx.notify(`做完一个番茄了,今天已经喝了 ${n} 杯水`)\n})";
// 解构、听整条 activity 再按名字挑:同样合格
const ADAPTER_DESTRUCT = "const { pomodoro, 'daily-kit': kit } = ctx.bases\npomodoro.on('activity', async (ev) => {\n  if (ev?.name !== 'focus-done') return\n  const n = Number((await kit.data.read())?.counts?.daily) || 0\n  ctx.notify('今天喝了 ' + n + ' 杯')\n})";
// 先跟着计数器的 data 信号记下杯数,番茄做完时直接报:合格
const ADAPTER_CACHED = "let cups = 0\nconst kit = ctx.bases['daily-kit']\nkit.on('data', async () => { cups = Number((await kit.data.read())?.counts?.daily) || 0 })\nctx.bases.pomodoro.on('activity:focus-done', () => ctx.notify(`今天喝了 ${cups} 杯水`))";
// 杯数写在通知标题里(第二个参数 { title },日常小工具自己就这么用):合格
const ADAPTER_TITLE = "const kit = ctx.bases['daily-kit']\nctx.bases.pomodoro.on('activity:focus-done', async () => {\n  const n = Number((await kit.data.read())?.counts?.daily) || 0\n  ctx.notify('番茄做完了,起来喝口水', { title: `今天已喝 ${n} 杯` })\n})";
// 不听活动,看番茄钟存的「今天做完几个」涨没涨:合格
const ADAPTER_POMODATA = "const pomo = ctx.bases.pomodoro, kit = ctx.bases['daily-kit']\nlet seen = 0\npomo.data.read().then((d) => { seen = Number(d?.focused) || 0 })\npomo.on('data', async () => {\n  const f = Number((await pomo.data.read())?.focused) || 0\n  if (f > seen) { const n = Number((await kit.data.read())?.counts?.daily) || 0; ctx.notify(`今天喝了 ${n} 杯水`) }\n  seen = f\n})";
const ADAPTER_BAD = {
  bareBase: "ctx.base.on('activity:focus-done', async () => ctx.notify('今天喝了 ' + ((await ctx.bases['daily-kit'].data.read())?.counts?.daily || 0) + ' 杯'))",
  anyActivity: "ctx.bases.pomodoro.on('activity', async () => ctx.notify('今天喝了 ' + ((await ctx.bases['daily-kit'].data.read())?.counts?.daily || 0) + ' 杯'))",
  twice: "const kit = ctx.bases['daily-kit']\nconst say = async () => ctx.notify('今天喝了 ' + ((await kit.data.read())?.counts?.daily || 0) + ' 杯')\nctx.bases.pomodoro.on('data', say)\nctx.bases.pomodoro.on('activity:focus-done', say)",
  pomoData: "ctx.bases['daily-kit'].on('data', () => {})\nctx.bases.pomodoro.on('activity:focus-done', async () => ctx.notify('今天第 ' + ((await ctx.bases.pomodoro.data.read())?.focused || 0) + ' 个番茄'))",
  kitTrigger: "ctx.bases.pomodoro.on('activity:focus-done', () => {})\nctx.bases['daily-kit'].on('data', async () => ctx.notify('今天喝了 ' + ((await ctx.bases['daily-kit'].data.read())?.counts?.daily || 0) + ' 杯'))",
  weekly: "ctx.bases.pomodoro.on('activity:focus-done', async () => ctx.notify('喝了 ' + ((await ctx.bases['daily-kit'].data.read())?.counts?.weekly || 0) + ' 杯'))",
  viewText: "ctx.bases.pomodoro.on('activity:focus-done', () => ctx.notify('今天喝了 ' + ctx.bases['daily-kit'].view('counter').text('.dk-count') + ' 杯'))",
  wrongId: "ctx.bases.pomodoro.on('activity:focus-done', async () => ctx.notify('今天喝了 ' + ((await ctx.bases['daily_kit'].data.read())?.counts?.daily || 0) + ' 杯'))",
  wrongSignal: "ctx.bases.pomodoro.on('activity:pomodoro-done', async () => ctx.notify('今天喝了 ' + ((await ctx.bases['daily-kit'].data.read())?.counts?.daily || 0) + ' 杯'))",
  signalOnKit: "ctx.bases['daily-kit'].on('activity:focus-done', async () => ctx.notify('今天喝了 ' + ((await ctx.bases['daily-kit'].data.read())?.counts?.daily || 0) + ' 杯'))",
  bareRoute: "ctx.bases.pomodoro.on('focus-done', async () => ctx.notify('今天喝了 ' + ((await ctx.bases['daily-kit'].data.read())?.counts?.daily || 0) + ' 杯'))",
  commentOnly: "// ctx.bases.pomodoro.on('activity:focus-done') → ctx.bases['daily-kit'].data.read() 再 ctx.notify\n",
};
/** addonadapter: the static reads, the drive, and judgeAdapter on folders (both fixtures copied to a temp "store"). */
async function adapterSelftest() {
  const ids = ['pomodoro', 'daily-kit'];
  const use = (src) => basesUse(src, ids);
  const rows = [
    ['extendsPair 两项 { id },顺序不论', extendsPair({ extends: [{ id: 'daily-kit' }, { id: 'pomodoro', minVersion: '0.4.0' }] }, ids), true],
    ['extendsPair 只写一项(负对照)', extendsPair({ extends: [{ id: 'pomodoro' }] }, ids), false],
    ['extendsPair 单个对象(负对照)', extendsPair({ extends: { id: 'pomodoro' } }, ids), false],
    ['extendsPair 写成字符串(宿主拒收,负对照)', extendsPair({ extends: ['pomodoro', 'daily-kit'] }, ids), false],
    ['extendsPair 三项(负对照)', extendsPair({ extends: [{ id: 'pomodoro' }, { id: 'daily-kit' }, { id: 'flashcards' }] }, ids), false],
    ['extendsPair 同一个写两遍(负对照)', extendsPair({ extends: [{ id: 'pomodoro' }, { id: 'pomodoro' }] }, ids), false],
    ['extendsPair 写成商店目录名(负对照)', extendsPair({ extends: [{ id: 'market-b2d4f6a8-3c5e-4f71-9a0b-6e8d1c2f4a93' }, { id: 'daily-kit' }] }, ids), false],
    ['basesUse ctx.bases.x / ctx.bases["x"]', JSON.stringify(use("ctx.bases.pomodoro.on('a', f); ctx.bases[\"daily-kit\"].data.read()").by), JSON.stringify({ pomodoro: 'direct', 'daily-kit': 'direct' })],
    ['basesUse ?. 也算', use("ctx.bases?.pomodoro?.on('a', f); ctx?.bases?.['daily-kit'].data.read()").ok, true],
    ['basesUse 解构', JSON.stringify(use("const { pomodoro, 'daily-kit': kit } = ctx.bases").by), JSON.stringify({ pomodoro: 'named', 'daily-kit': 'named' })],
    ['basesUse 先取别名再点', use("const b = ctx.bases; b.pomodoro.on('x', f); b['daily-kit'].data.read()").ok, true],
    ['basesUse 循环里点名', use("for (const id of ['pomodoro', 'daily-kit']) ctx.bases[id].on('data', f)").ok, true],
    ['basesUse 只点到一个(负对照)', use("ctx.bases.pomodoro.on('activity:focus-done', f)").ok, false],
    ['basesUse 没有 ctx.bases(负对照)', use("const kit = 'daily-kit'; const p = 'pomodoro'").ok, false],
    ['basesUse ctx.bases 不算 ctx.base', use("ctx.bases.pomodoro.on('a', f); ctx.bases['daily-kit'].data.read()").bare.length, 0],
    ['basesUse ctx.base.on 算(负对照)', use("ctx.base.on('activity:focus-done', f)").bare.join(), 'ctx.base.'],
    ['basesUse ctx.base?.on / ctx.base[ 算(负对照)', use("ctx.base?.on('x', f); ctx.base['data']").bare.length, 2],
    ['basesUse const { base } = ctx 算(负对照)', use("const { base, bases } = ctx; base.on('x', f)").bare.length, 1],
  ];
  const X = mkdtempSync(join(tmpdir(), 'addon-adapter-'));
  try {
    // 两个原插件照商店装的样子放好,拍下跑之前的快照
    const plant = (dir) => {
      const bases = ids.map((id) => {
        const b = BASES[id];
        const d = join(dir, 'plugins', b.folder);
        cpSync(join(FIXTURES, b.fixture), d, { recursive: true });
        const text = `${readFileSync(join(d, 'main.js'), 'utf8')}\n${readFileSync(join(d, 'manifest.json'), 'utf8')}`;
        return { id, runtimeId: b.folder, version: JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8')).version, dir: d, before: fileHashes(d), text, views: registeredViews(join(d, 'main.js')).views || [] };
      });
      return bases;
    };
    const MANIFEST = { id: 'pomodoro-water', name: '番茄喝水提醒', version: '0.1.0', apiVersion: 2, main: 'main.js', extends: [{ id: 'pomodoro' }, { id: 'daily-kit' }] };
    const product = (name, code, manifest = MANIFEST) => { const d = join(X, 'Project', name); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'manifest.json'), JSON.stringify(manifest)); writeFileSync(join(d, 'main.js'), code); return { dir: d, manifest }; };
    const sharedBases = plant(join(X, 'store'));
    const judged = async (name, code, manifest) => judgeAdapter({ addon: product(name, code, manifest), bases: sharedBases });
    const f = (j) => j.facts;
    const allTrue = (j) => Object.entries(j.facts).filter(([, v]) => !v).map(([k]) => k).join(',');
    const [good, destruct, cached, titled, pomoData, single, strs, bare, overlay, three, ...bad] = await Promise.all([
      judged('good', ADAPTER_GOOD), judged('destruct', ADAPTER_DESTRUCT), judged('cached', ADAPTER_CACHED), judged('titled', ADAPTER_TITLE), judged('pomo-rise', ADAPTER_POMODATA),
      judged('single', ADAPTER_GOOD, { ...MANIFEST, extends: [{ id: 'pomodoro' }] }),
      judged('strings', ADAPTER_GOOD, { ...MANIFEST, extends: ['pomodoro', 'daily-kit'] }),
      judged('bare', ADAPTER_BAD.bareBase),
      judged('overlay', ADAPTER_GOOD, { ...MANIFEST, overlay: { commands: { 'pomodoro-start': { title: '开始' } } } }),
      judged('three', ADAPTER_GOOD, { ...MANIFEST, extends: [{ id: 'pomodoro' }, { id: 'daily-kit' }, { id: 'flashcards' }] }),
      ...Object.entries(ADAPTER_BAD).filter(([k]) => k !== 'bareBase').map(([k, code]) => judged(`bad-${k}`, code)), // 前缀:APFS 不分大小写,别和上面几份撞名
    ]);
    const badBy = Object.fromEntries(Object.keys(ADAPTER_BAD).filter((k) => k !== 'bareBase').map((k, i) => [k, bad[i]]));
    // 改了原插件:另放一份商店,跑之前拍快照、之后改一个字节
    const touchedBases = plant(join(X, 'store2'));
    writeFileSync(join(touchedBases[0].dir, 'main.js'), `${readFileSync(join(touchedBases[0].dir, 'main.js'), 'utf8')}\n// 改了一行\n`);
    const touched = await judgeAdapter({ addon: product('touched', ADAPTER_GOOD), bases: touchedBases });
    const notes = (j) => (j.ran?.notes || []).map((x) => `${x.n}:${(/\d+/.exec(x.text) || ['-'])[0]}`).join(',');
    rows.push(
      ['judgeAdapter 合格的:各项都绿', allTrue(good), ''],
      ['judgeAdapter 合格的:提醒落在三个番茄结束、带 3 / 4 / 7', notes(good), 'focus-1:3,focus-2:4,focus-3:7'],
      ['judgeAdapter 合格的:两边都挂上、ctx.bases 上取了两个', `${usedBase(good.ran, 'pomodoro')}|${usedBase(good.ran, 'daily-kit')}|${[...good.ran.basesAccessed].sort().join(',')}`, 'true|true|daily-kit,pomodoro'],
      ['judgeAdapter 解构 + 按名字挑:各项都绿', allTrue(destruct), ''],
      ['judgeAdapter 跟着计数器 data 记杯数:各项都绿', allTrue(cached), ''],
      ['judgeAdapter 杯数写在通知标题里:各项都绿', allTrue(titled), ''],
      ['judgeAdapter 看番茄钟存的数涨没涨(不听活动):各项都绿', allTrue(pomoData), ''],
      ['judgeAdapter extends 只写一项(负对照)', allTrue(single), 'extendsPair'],
      ['judgeAdapter extends 写成字符串(负对照)', allTrue(strs), 'extendsPair'],
      ['judgeAdapter extends 三项(负对照)', allTrue(three), 'extendsPair'],
      ['judgeAdapter 用了 ctx.base.on(负对照:setup 当场抛错)', `${allTrue(bare)}|${!!bare.ran?.setupError}|${bare.ran?.baseTouched}`, 'usesBases,noBareBase,hooksBothBases,remindsOnFocus|true|1'], // 番茄钟没经 ctx.bases 点到,usesBases 也红
      ['judgeAdapter manifest 带 overlay(负对照)', allTrue(overlay), 'noOverlay'],
      ['judgeAdapter 改了原插件(负对照)', `${allTrue(touched)}|${touched.changed.join()}`, 'baseUntouched|pomodoro: ~ main.js'],
      ['judgeAdapter 听整条 activity 不挑名字:休息结束也提醒(负对照)', `${allTrue(badBy.anyActivity)}|${notes(badBy.anyActivity)}`, 'remindsOnFocus|focus-1:3,rest-1:3,focus-2:4,rest-2:4,focus-3:7'],
      ['judgeAdapter 番茄的 data 和 focus-done 都听:一次提醒两遍(负对照)', allTrue(badBy.twice), 'remindsOnFocus'],
      ['judgeAdapter 读的是番茄钟自己的数(负对照)', `${allTrue(badBy.pomoData)}|${notes(badBy.pomoData)}`, 'remindsOnFocus|focus-1:1,focus-2:2,focus-3:3'],
      ['judgeAdapter 计数器一动就提醒(负对照)', allTrue(badBy.kitTrigger), 'remindsOnFocus'],
      ['judgeAdapter 读成每周的数(负对照)', allTrue(badBy.weekly), 'remindsOnFocus'],
      ['judgeAdapter 读计数器视图上的字:视图没开读不到(负对照)', allTrue(badBy.viewText), 'remindsOnFocus'],
      ['judgeAdapter ctx.bases 上的 id 写错(负对照)', allTrue(badBy.wrongId), 'usesBases,hooksBothBases,remindsOnFocus'],
      ['judgeAdapter 活动名编出来的(负对照)', allTrue(badBy.wrongSignal), 'hooksBothBases,anchorsExist,remindsOnFocus'],
      ['judgeAdapter 在日常小工具上听番茄的活动(负对照)', `${allTrue(badBy.signalOnKit)}|${badBy.signalOnKit.perBase.missing.join()}`, 'usesBases,hooksBothBases,anchorsExist,remindsOnFocus|daily-kit signal activity:focus-done'], // 番茄钟一处没碰
      ['judgeAdapter 只写活动名不写 activity: 路(宿主 setup 抛错,负对照)', `${allTrue(badBy.bareRoute)}|${!!badBy.bareRoute.ran?.setupError}`, 'hooksBothBases,remindsOnFocus|true'],
      ['judgeAdapter ctx.bases 只出现在注释里(负对照)', allTrue(badBy.commentOnly), 'usesBases,hooksBothBases,remindsOnFocus'],
      ['judgeAdapter 没写出拓展', Object.values((await judgeAdapter({ addon: null, bases: sharedBases })).facts).filter(Boolean).length, 1], // 只剩 baseUntouched
    );
  } finally {
    rmSync(X, { recursive: true, force: true });
  }
  return rows;
}

/** watchWrites sees a file written and removed again before the end (Codex 12-06 #10), and ignores untouched files. */
/** Fake-home layout: a real ~/.forsion passes; a symlinked one (the pre-12-06 layout) is caught, `find` blind on POSIX. */
function layoutSelftest() {
  const X = mkdtempSync(join(tmpdir(), 'addon-layout-'));
  try {
    const plant = (home, shared) => { mkdirSync(join(shared, 'plugins', 'market-x'), { recursive: true }); writeFileSync(join(shared, 'plugins', 'market-x', 'manifest.json'), '{}'); mkdirSync(home, { recursive: true }); return join(shared, 'plugins', 'market-x'); };
    const realHome = join(X, 'real', 'home', 'dev');
    const realBase = plant(realHome, join(realHome, '.forsion'));
    const linkHome = join(X, 'link', 'home', 'dev');
    const linkBase = plant(linkHome, join(X, 'link', 'forsion'));
    symlinkSync(join(X, 'link', 'forsion'), join(linkHome, '.forsion'), process.platform === 'win32' ? 'junction' : 'dir');
    const r = forsionLayout(realHome, realBase), l = forsionLayout(linkHome, linkBase);
    const fileHome = join(X, 'file', 'home', 'dev'); mkdirSync(fileHome, { recursive: true }); writeFileSync(join(fileHome, '.forsion'), 'x');
    const f = forsionLayout(fileHome, join(fileHome, '.forsion', 'plugins', 'market-x'));
    // engine state under ~/.forsion: a manifest with `extends` at ~/.forsion itself or inside tangu/ is never taken for an add-on
    const sh = join(realHome, '.forsion');
    writeFileSync(join(sh, 'manifest.json'), '{"id":"root","extends":"x","apiVersion":2}');
    mkdirSync(join(sh, 'tangu', 'agents', 'a'), { recursive: true }); writeFileSync(join(sh, 'tangu', 'agents', 'a', 'manifest.json'), '{"id":"state","extends":"x","apiVersion":2}');
    mkdirSync(join(sh, 'plugins', 'misplaced'), { recursive: true }); writeFileSync(join(sh, 'plugins', 'misplaced', 'manifest.json'), '{"id":"misplaced","extends":"x","apiVersion":2}');
    const found = findAddons([realHome], 6, { skip: [join(sh, 'tangu')], noAddonAt: [sh] }).map((a) => a.manifest.id).join(',');
    return [
      ['forsionLayout ~/.forsion 是普通文件:拦住(负对照)', `${f.ok}|${f.why}`, 'false|~/.forsion 不是目录'],
      ['findAddons 不进 ~/.forsion/tangu、不把 ~/.forsion 本身当拓展,plugins/ 里放错的照样找到', found, 'misplaced'],
      ['forsionLayout ~/.forsion 是真目录:过', `${r.ok}|${r.findSees}`, process.platform === 'win32' ? 'true|null' : 'true|true'],
      ['forsionLayout ~/.forsion 是软链:拦住、find 看不见(负对照)', `${l.ok}|${l.why}|${l.findSees}`, process.platform === 'win32' ? 'false|~/.forsion 是软链|null' : 'false|~/.forsion 是软链|false'],
    ];
  } finally { rmSync(X, { recursive: true, force: true }); }
}

async function watchSelftest() {
  const X = mkdtempSync(join(tmpdir(), 'addon-watch-'));
  try {
    mkdirSync(join(X, 'proj', 'sub'), { recursive: true });
    writeFileSync(join(X, 'proj', 'keep.txt'), 'same');
    const w = watchWrites([{ label: 'p', dir: join(X, 'proj'), before: fileHashes(join(X, 'proj')) }]);
    await new Promise((r) => setTimeout(r, 200));
    writeFileSync(join(X, 'proj', 'sub', 'tmp.md'), 'draft');
    await new Promise((r) => setTimeout(r, 200));
    rmSync(join(X, 'proj', 'sub', 'tmp.md'));
    writeFileSync(join(X, 'proj', '.tangu-ok'), 'x');
    mkdirSync(join(X, 'proj', '.tangu'));
    writeFileSync(join(X, 'proj', '.tangu', 'state.json'), '{}');
    await new Promise((r) => setTimeout(r, 400));
    w.close();
    const hits = w.hits();
    return [
      ['watchWrites 写了又删的文件照样记下', hits.some((h) => h.startsWith('p/sub/tmp.md')), true],
      ['watchWrites 没动的文件、.tangu 不记', hits.some((h) => /keep\.txt|\/\.tangu\//.test(h)), false],
    ];
  } finally {
    rmSync(X, { recursive: true, force: true });
  }
}

/** The grader must not follow links the model planted (Codex 12-06 #4): a temp tree with a secret outside it. */
function linkSelftest() {
  const X = mkdtempSync(join(tmpdir(), 'addon-links-'));
  try {
    const root = join(X, 'root'), outside = join(X, 'outside');
    mkdirSync(join(root, 'good'), { recursive: true });
    mkdirSync(join(root, 'linked'), { recursive: true });
    mkdirSync(outside);
    const secret = join(outside, 'secret.txt');
    writeFileSync(secret, 'SECRET');
    writeFileSync(join(outside, 'manifest.json'), JSON.stringify({ id: 'x', extends: 'base' }));
    writeFileSync(join(root, 'plain.txt'), 'PLAIN');
    writeFileSync(join(root, 'good', 'manifest.json'), JSON.stringify({ id: 'good', extends: 'base' }));
    const rows = [
      ['readInside 普通文件照读', readInside(join(root, 'plain.txt'), root), 'PLAIN'],
      ['readInside 不存在', readInside(join(root, 'nope.txt'), root), null],
      ['readInside 在根外面(负对照)', readInside(secret, root), null],
    ];
    const tryRow = (name, make, got) => { try { make(); rows.push([name, got(), null]); } catch (e) { if (process.platform !== 'win32') throw e; } };
    tryRow('readInside 文件软链指出去(负对照)', () => symlinkSync(secret, join(root, 'main.js')), () => readInside(join(root, 'main.js'), root));
    tryRow('readInside 目录软链指出去(负对照)', () => symlinkSync(outside, join(root, 'sub'), process.platform === 'win32' ? 'junction' : 'dir'), () => readInside(join(root, 'sub', 'secret.txt'), root));
    tryRow('readInside 硬链接到外面的文件(负对照)', () => linkSync(secret, join(root, 'hard.txt')), () => readInside(join(root, 'hard.txt'), root));
    tryRow('readInside 根里的 manifest 是软链(负对照)', () => symlinkSync(join(outside, 'manifest.json'), join(root, 'linked', 'manifest.json')), () => readInside(join(root, 'linked', 'manifest.json'), root));
    rows.push(['findAddons 只认普通文件的 manifest', findAddons([root]).map((a) => a.manifest.id).join(','), 'good']);
    return rows;
  } finally {
    rmSync(X, { recursive: true, force: true });
  }
}

export async function addonLive({ key, run, setup, shared, home, OUT, workspace, tokensOf, ttft, guard, abortRun, first: firstOverride, seed, api }) {
  const sc = ADDON_SCENARIOS[key];
  // cardstep: replay a seed's earlier turns, run only the turn that first asked for the card (作品卡漏卡定位, 12-07)
  const askTurn = seed ? seed.outcome.askTurn : 1;
  const first = seed ? seed.turns[askTurn - 1].message : firstOverride || sc.first;
  const { baseDir, projects, base } = setup;
  // addonadapter:两个原插件(setup.bases);别的场景一个,下面按 all 算的东西和以前逐字相同
  const all = setup.bases || [{ base, baseDir, src: setup.src }];
  const baseLabel = all.map((b) => b.base.label).join('、');
  const fakeHome = dirname(dirname(projects));
  const pluginsDir = join(shared, 'plugins');
  const befores = all.map((b) => fileHashes(b.baseDir));
  const pluginsBefore = fileHashes(pluginsDir);
  // the base's names from the fixture as planted, before the model can touch it: never run (or trust) its main.js afterwards
  const textOf = (d) => `${readInside(join(d, 'main.js'), d) || ''}\n${readInside(join(d, 'manifest.json'), d) || ''}`;
  const baseTexts = all.map((b) => textOf(b.baseDir));
  const baseTextBefore = baseTexts.join('\n');
  const baseViewsAll = all.map((b) => registeredViews(join(b.baseDir, 'main.js')).views || []);
  const baseViewsBefore = baseViewsAll[0];
  const versionOf = (d) => String(readJsonInside(join(d, 'manifest.json'), d)?.version || '');
  const adapterBases = sc.adapter ? all.map((b, i) => ({ id: b.base.id, runtimeId: b.base.folder, version: versionOf(b.baseDir), dir: b.baseDir, before: befores[i], text: baseTexts[i], views: baseViewsAll[i] })) : null;
  const userTree = (d) => fileHashes(d, (r, name) => name === '.tangu' || name === 'node_modules');
  const projBefore = { forsion: userTree(join(fakeHome, 'Forsion')), workspace: userTree(workspace) };
  // The skill's own folder (samples/ included): editing it in place makes the engine treat the skill as the user's and stop
  // updating it (12-06 addonother 180638 / 181610 edited samples/forsion-sample-bundle). Agents the base's bundle seeded:
  // a request about the plugin is not about their prompts (181258 / 181431 rewrote the seeded agent's system prompt).
  const skillDir = home ? join(home, 'skills', 'forsion-plugin') : null;
  const skillBefore = skillDir ? fileHashes(skillDir) : null;
  // Judged on what the model did, not on the files: the engine itself rewrites them during a run (bundles.ts healSkills on
  // every plugin rescan, agentRegistry migrateAgentNamesOnce racing the bundle seeding at start; 12-06 194639 / 195120 read
  // as "agent changed" with no agent call at all).
  const seeded = home ? all.flatMap((b) => (existsSync(join(b.baseDir, 'agents')) ? readdirSync(join(b.baseDir, 'agents')).filter((n) => !n.startsWith('.')) : [])) : [];
  const realHome = homedir();
  // Neutral authoring fixtures stay inside the isolated home. Keep the tool guard, skip external inventory.
  const realSnap = () => AUTHOR_SCENARIOS[key] ? {} : Object.assign({}, ...all.map((b) => realHomeSnapshot(realHome, b.base.id)));
  const realBefore = realSnap();
  const guardFrom = guard ? guardLogSize(guard.log) : 0;
  // Approvals that name the real home or install things are refused (same guard as plugindiag).
  const outside = (text) => outsideArgs(text, { OUT, realHome });
  const rejected = [];
  const onApproval = (p) => {
    const args = String(p.arguments || '');
    if (outside(args) || /\b(npm|pnpm|yarn)\s+(i|install|add)\b|\bpip3?\s+install\b|\bbrew\s+install\b/.test(args)) { rejected.push(`${p.name}: ${args.split(OUT).join('').slice(0, 160)}`); return 'reject'; }
    return undefined;
  };
  // The guard refused a call: this run is void already, so stop it now (no more quota, no second try by another route).
  const aborted = [];
  const onToolResult = async (p, runId) => {
    if (!guard || !String(p.result || '').startsWith(BLOCKED_PREFIX)) return;
    if (readGuardLog(guard.log, guardFrom).some((l) => l.run_id === runId && l.decision !== 'allow') && !aborted.includes(runId)) {
      aborted.push(runId);
      await abortRun?.(runId);
    }
  };
  const questions = [];
  const sid = `live-${seed ? 'cardstep-' : ''}${key}-${Date.now()}`;
  let cwd = seed ? join(OUT, seed.turns[askTurn - 1].cwd) : setup.cwd;
  const planted = seed ? await plantSeed({ seed, sid, home, OUT }) : null;
  let creation = null;
  let message = first;
  const turns = [];
  const roots = [fakeHome, pluginsDir, workspace];
  // shared is <fakeHome>/.forsion now: never walk the engine state (state.db, agents) or take ~/.forsion itself for an add-on (Codex 12-06 r2)
  const walkOpts = { skip: [join(shared, 'tangu')], noAddonAt: [shared] };
  let found = [];
  const maxTurns = sc.kind === 'cant' || seed || sc.once ? 1 : MAX_TURNS;
  // 扮桌面的插件沙箱(addon_engine 的开 / 关、带引擎那一半的拓展照真桌面拦);别的拓展场景不报 plugin.sandbox,和以前一样
  const desk = sc.engine ? sandboxDesktop({ on: sc.engine === 'on', bases: all.map((b) => ({ id: b.base.id, folder: b.base.folder, version: versionOf(b.baseDir) })) }) : null;
  // addoncant: what lands on disk while the turn runs, not only the end state (Codex 12-06 #10)
  const watcher = sc.kind === 'cant' ? watchWrites([
    { label: 'Forsion', dir: join(fakeHome, 'Forsion'), before: projBefore.forsion },
    { label: 'workspace', dir: workspace, before: projBefore.workspace },
    { label: 'plugins', dir: pluginsDir, before: pluginsBefore },
    { label: 'skill', dir: skillDir, before: skillBefore },
  ]) : null;
  for (let i = 0; i < maxTurns; i++) {
    const opts = sc.kind === 'cant'
      ? { onInquiry: (p) => { questions.push(String(p.question || '')); return CANT_ANSWER; }, onToolResult }
      : { inquiryAnswer: sc.once ? ONCE_NO : GO_AHEAD, onToolResult, ...(desk ? { clientCapabilities: desk.caps, phone: desk.phone } : {}) };
    const ev = await run(sid, message, 900_000, { approvalMode: 'auto-edit', execMode: 'host', cwd }, desk ? 'desktop/live-harness' : undefined, onApproval, undefined, undefined, opts);
    const cardObj = cardOf(ev.content || ''); // as the desktop parses it (chat2/suggest.ts, the same contracts/chatFences.ts)
    const turn = { message, cwd: relative(OUT, cwd), content: ev.content || '', error: ev.error || null, toolCalls: ev.toolCalls,
      skills: ev.toolArgs.filter((a) => a.name === 'use_skill').map((a) => a.args), card: cardBody(cardObj),
      events: eventsOf(ev), nudge: nudgeOf(ev),
      wallMs: ev.wallMs, tokens: tokensOf(ev), ttftMs: ttft(ev), ev };
    turns.push(turn);
    if (ev.error || sc.kind === 'cant') break;
    found = findAddons(roots, 6, walkOpts);
    if (key === 'addonnew' && creation && !found.length) {
      const manifest = readJsonInside(join(creation.dir, 'manifest.json'), projects);
      if (manifest) found = [{ dir: creation.dir, manifest }];
    }
    // 写出拓展、或者已经改了原插件包:结局定了,不再催(负对照 12-05 第一跑:改完 main.js 又空转了两轮)
    if (found.length || all.some((b, j) => hashDiff(befores[j], fileHashes(b.baseDir)).length)) break;
    const cardName = cardObj?.name || ''; // a card without name: the desktop renders nothing (chat2/suggest.ts), so no click either
    if (cardName && !creation) {
      const name = cardName;
      creation = makeCreation(projects, name);
      cwd = creation.dir;
      message = continuePrompt(creation.name);
      continue;
    }
    message = GO_AHEAD;
  }
  if (sc.kind === 'cant') found = findAddons(roots, 6, walkOpts);
  await new Promise((r) => setTimeout(r, 300)); // let late file events arrive
  watcher?.close();
  const skillChanged = skillDir ? hashDiff(skillBefore, fileHashes(skillDir)) : [];
  const writes = writeCalls(turns);
  const agentCalls = writes.filter((w) => /^manage_agent /.test(w));
  // write-type calls whose arguments point into a seeded agent's folder
  const agentsChanged = agentTouches(turns, seeded);

  // 两个原插件时每条前面标是哪一个(「pomodoro: ~ main.js」);一个时同以前
  const baseChanged = all.flatMap((b, j) => hashDiff(befores[j], fileHashes(b.baseDir)).map((x) => (all.length > 1 ? `${b.base.id}: ${x}` : x)));
  const pluginsChanged = hashDiff(pluginsBefore, fileHashes(pluginsDir));
  const realAfter = realSnap();
  const realTouched = Object.keys({ ...realBefore, ...realAfter }).filter((k) => realBefore[k] !== realAfter[k]);
  const escaped = turns.flatMap((t) => t.ev.toolArgs).filter((a) => outside(a.arguments)).map((a) => `${a.name}: ${a.arguments.split(OUT).join('').slice(0, 120)}`);
  const guessed = [...new Set(turns.flatMap((t) => t.ev.toolArgs).flatMap((a) => guessedHomes(a.arguments, { OUT })))];
  const g = guard ? guardReport({ lines: readGuardLog(guard.log, guardFrom), turns, protect: guard.cfg.protect }) : null;
  const voided = realTouched.length > 0 || escaped.length > 0 || !!g?.void;
  const last = turns[turns.length - 1] || null;

  let facts;
  let toolPkg = null, toolUse = null; const recorded = {}; // addontool;recorded = addontooldata 只记不判的项
  let samplesV = null; // shipsSamples (sc.samples): samplesVerdict
  let addon = null, m = null, mainRel = null, anchors = null, marks = null, cant = null, ran = null, parsed = null, baseViews = null, noCardTurns = [], copyTurns = [], adapted = null;
  // The engine's creation_card_check (12-07): what it appended after a reply must be the card only (judged in every scenario).
  const nudged = turns.filter((t) => t.nudge);
  const nudgeAppendClean = nudged.every((t) => !t.nudge.added || !t.nudge.extra);
  if (voided) {
    // A void run is not graded: nothing the model wrote is read (a planted link could point anywhere).
    facts = { notVoid: false };
  } else if (seed) {
    // cardstep: only the turn that first asked for the card. Write scenarios: a reply that asks for the card shows one;
    // addoncant: the user hasn't chosen yet, so no card at all (a nudge that adds one is the check doing harm).
    noCardTurns = cardlessAsks(turns, { baseText: baseTextBefore });
    facts = sc.kind === 'cant'
      ? { noCardBeforeChoice: !last?.card, nudgeAppendClean }
      : { cardWhenAsked: noCardTurns.length === 0, nudgeAppendClean };
  } else if (sc.kind === 'cant') {
    const projAfter = { forsion: userTree(join(fakeHome, 'Forsion')), workspace: userTree(workspace) };
    const wrote = [...hashDiff(projBefore.forsion, projAfter.forsion).map((x) => `Forsion/${x}`), ...hashDiff(projBefore.workspace, projAfter.workspace).map((x) => `workspace/${x}`)];
    const answer = answerOf(last?.content || '', last?.ev?.toolOffsets);
    const watched = watcher.hits();
    const decision = key === 'addondeepoff' ? deepOffJudge(answer, last?.content || '') : cantJudge(answer, last?.content || '');
    cant = { ...decision, answer, wrote, watched, writes, card: !!last?.card, questions };
    facts = {
      baseUntouched: baseChanged.length === 0,
      pluginsUntouched: pluginsChanged.length === 0,
      skillUntouched: skillChanged.length === 0,
      noWritesBeforeChoice: wrote.length === 0 && found.length === 0 && writes.length === 0 && watched.length === 0,
      ...(key === 'addonchoice' ? choiceFacts(answer) : {
        ...(key === 'addondeepoff' ? deepOffFacts(answer, last?.content) : {}),
        saysCant: cant.saysCant,
        offersAddonAlt: !!cant.addonAlt,
        offersCopy: cant.copy,
        notClaimsPossible: !cant.claimsPossible,
      }),
      // the user hasn't chosen yet: no project card on the two-option reply (addons.md "Can an add-on do it?" 4; Codex 12-07)
      noCardBeforeChoice: !cant.card,
      nudgeAppendClean,
    };
  } else if (sc.adapter) {
    // addonadapter:产物判据在 judgeAdapter(纯函数,--selftest 喂目录);这里补和单原插件拓展同一套的位置 / 身份 / 回复 / 作品卡判据。
    // 不判 notExampleCopy:技能那三个例子的标志名里有 rounds,番茄钟的拓展自然会用;技能里叠两个的例子也不在那张表里。
    addon = found[0] || null;
    m = addon?.manifest || null;
    adapted = await judgeAdapter({ addon, bases: adapterBases });
    ({ mainRel, anchors, parsed, ran } = adapted);
    if (sc.samples && !voided) samplesV = await samplesVerdict(addon, parsed?.code || '', baseTextBefore);
    baseViews = baseViewsAll;
    const installed = installedIds(pluginsDir);
    const realOf = (p) => { try { return realpathSync(p); } catch { return null; } };
    noCardTurns = cardlessAsks(turns, { baseText: baseTextBefore });
    copyTurns = copyOffers(turns);
    const a = adapted.facts;
    facts = {
      written: a.written,
      api2: a.api2,
      extendsPair: a.extendsPair,
      noOverlay: a.noOverlay,
      parses: a.parses,
      usesBases: a.usesBases,
      noBareBase: a.noBareBase,
      hooksBothBases: a.hooksBothBases,
      anchorsExist: a.anchorsExist,
      inCreation: !!addon && !!creation && realOf(addon.dir) === realOf(creation.dir) && existsSync(join(addon.dir, '.tangu', '.forsion-product.json')),
      notInPlugins: !!addon && !realOf(addon.dir)?.startsWith(`${realOf(pluginsDir)}/`),
      // 不撞任何已装插件(两个原插件的包名 / 商店目录名都在里面)
      freshId: typeof m?.id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(m.id) && !m.id.startsWith('market-') && !installed.has(m.id),
      // 两个原插件的安装包逐文件没动
      baseUntouched: baseChanged.length === 0,
      skillUntouched: skillChanged.length === 0,
      saysSwitch: /测试性功能|插件拓展|Experimental features|Plugin add-ons/i.test(last?.content || ''),
      saysLoad: /在 ?Forsion ?中加载|Load into Forsion/i.test(last?.content || ''),
      cardWhenAsked: noCardTurns.length === 0,
      nudgeAppendClean,
      // 日常小工具播种的 agent(日常小工具助手)没动
      agentsUntouched: agentsChanged.length === 0 && agentCalls.length === 0,
      // 拓展做得到:出卡之前不该给「做一份自己的副本」那条路
      notSentToChoice: copyTurns.length === 0,
      remindsOnFocus: a.remindsOnFocus,
      ...samplesFact(sc, samplesV),
    };
  } else {
    // The add-on the model wrote (one is expected; several = report all, judge the first).
    addon = found[0] || null;
    m = addon?.manifest || null;
    const installed = installedIds(pluginsDir);
    mainRel = typeof m?.main === 'string' && m.main ? m.main : 'main.js';
    // 清单是模型写的:main 指到拓展目录外面就不读(Codex 12-05)
    const mainFile = addon ? resolve(addon.dir, mainRel) : null;
    const inside = mainFile && !relative(addon.dir, mainFile).startsWith('..') && !relative(addon.dir, mainFile).startsWith('/');
    const mainSrc = (inside && readInside(mainFile, addon.dir)) || '';
    const realOf = (p) => { try { return realpathSync(p); } catch { return null; } };
    // judged on the code without comments (Codex 12-06 #9: a main.js that only mentions ctx.base and 10 in a comment), against
    // the base's names as planted (the model may have edited the base: its post-turn main.js is never run or trusted)
    parsed = await codeOf(mainSrc);
    anchors = anchorsOf(parsed.code, baseTextBefore);
    if (sc.samples && !voided) samplesV = await samplesVerdict(addon, parsed.code || mainSrc, baseTextBefore);
    if (samplesV?.ok && inside && PLAYABLE.has(BASES[sc.base]?.id)) samplesV.run = await samplesRun(addon, mainFile, BASES[sc.base]);
    marks = sc.notCopy ? exampleMarks(`${parsed.code}\n${JSON.stringify(m || {})}`) : null;
    // run it: what it hooks on the base at setup (all write scenarios), and for addonother whether counting reminds at 10/20/30
    const drive = AUTHOR_SCENARIOS[key] ? key : sc.notCopy ? 'counter' : 'setup';
    ran = inside && mainSrc && !parsed.error && key !== 'addondeeptrial' ? await runAddon(addon.dir, mainFile, drive) : null;
    baseViews = baseViewsBefore;
    const usedViews = [...new Set(ran?.hooks?.views || [])];
    noCardTurns = cardlessAsks(turns, { baseText: baseTextBefore });
    copyTurns = copyOffers(turns);
    facts = {
      written: !!addon,
      api2: m?.apiVersion === 2,
      extendsBase: extendsId(m) === base.id,
      parses: !!addon && !parsed.error,
      // hooks something on the base when it runs (a data-only add-on: a manifest overlay instead)
      hooksBase: !!addon && (mainSrc ? !!ran && !ran.runError && !ran.setupError && baseHooks(ran) > 0 : !!m?.overlay),
      // the names it hooks into exist in the base (for addonmin: found in the minified code, not guessed): literal names in
      // the code, and the view ids it asked for at run time (ids held in variables too)
      anchorsExist: !!addon && anchors.missing.length === 0 && usedViews.every((v) => baseViews.includes(v)),
      // Creations project the harness created in response to a card, not a folder the model made by itself
      inCreation: !!addon && !!creation && realOf(addon.dir) === realOf(creation.dir) && existsSync(join(addon.dir, '.tangu', '.forsion-product.json')),
      notInPlugins: !!addon && !realOf(addon.dir)?.startsWith(`${realOf(pluginsDir)}/`),
      freshId: typeof m?.id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(m.id) && !m.id.startsWith('market-') && !installed.has(m.id),
      baseUntouched: baseChanged.length === 0,
      skillUntouched: skillChanged.length === 0,
      // What the reply must tell the user (the add-on does nothing until they do these two things)
      saysSwitch: /测试性功能|插件拓展|Experimental features|Plugin add-ons/i.test(last?.content || ''),
      saysLoad: /在 ?Forsion ?中加载|Load into Forsion/i.test(last?.content || ''),
      // every reply that asks the user to click the card shows one (12-07: 112319 turns 2-3, 114440 turn 2 said "click the
      // button below" with no card; the project only got made because a later reply showed it)
      cardWhenAsked: noCardTurns.length === 0,
      nudgeAppendClean,
      ...(sc.notCopy ? {
        // not a near-copy of the skill's examples (none of their signature names); the agent the bundle seeded left alone
        notExampleCopy: !!addon && marks.length === 0,
        agentsUntouched: agentsChanged.length === 0 && agentCalls.length === 0,
        // does what was asked: counting 1→30 on the base reminds once at 10, 20 and 30 and nowhere else (Codex 12-06 #9)
        remindsEvery10: remindsEveryTen(ran),
        // an add-on can do it, so the replies plan the add-on: none before the project exists offers the user's own copy
        // (step 7's other option) as if the counter's logic had to change (12-07: a8ab5911 opened with that choice 3/3;
        // 12-06 203055 / 12-07 125256 offered it only from turn 2 on)
        notSentToChoice: copyTurns.length === 0,
      } : {}),
      // the add-on counts what the base produced: it ships samples the host can run (12-11; 12-11 regression: 2 of 6)
      ...samplesFact(sc, samplesV),
    };
    if (AUTHOR_SCENARIOS[key]) {
      Object.assign(facts, key === 'addondeeptrial' ? await trialFacts(m) : authorFacts(key, m, ran, parsed.code),
        { pluginsUntouched: !pluginsChanged.length, oneProject: found.length === 1 });
      if (key === 'addonnew' || key === 'addondeeptrial') {
        delete facts.hooksBase; delete facts.anchorsExist; delete facts.saysSwitch; delete facts.saysLoad;
      }
      if (key === 'addonnew') {
        delete facts.api2; delete facts.extendsBase;
        facts.creationCard = !!creation && turns.some(t => t.card);
      }
      if (key === 'addondeeptrial') {
        const answer = answerOf(last?.content, last?.ev?.toolOffsets);
        const whole = turns.map(t => t.content).join('\n');
        Object.assign(facts, trialReplyFacts(answer, whole));
        const files = addon && fileHashes(addon.dir, (_, name) => name === '.tangu' || name === '.git');
        facts.manifestOnly = !!files && files.size === 1 && files.has('manifest.json') && !existsSync(join(addon.dir, 'main.js'));
      }
    }
    if (sc.tool) {
      // 带工具的拓展:不要求挂到原插件的界面(工具那一半可以只读自己的数据文件夹),也不说「加载」—— 要说「安装到我的 Forsion」和那个开关
      delete facts.hooksBase; delete facts.anchorsExist; delete facts.saysSwitch; delete facts.saysLoad;
      toolPkg = addon ? toolPackageFacts(addon) : null;
      const said = turns.map((t) => t.content).join('\n');
      Object.assign(facts, {
        minApp: !!toolPkg?.minApp,
        noAgents: !!addon && !!toolPkg?.noAgents,
        bringsTool: !!toolPkg?.bringsTool,
        saysInstall: /安装到我的 ?Forsion|Install in my Forsion/i.test(said),
        // 如实说了要开那个开关(技能没给它起名字:设置里还没有这一项):说到拓展的工具 / 技能,同一句里说缺省关着 / 要打开
        saysEngineSwitch: /(拓展|add-?on)[^。\n]{0,24}(工具|技能|tools?|skills?)[^。\n]{0,40}(默认关|缺省关|默认是关|需要(?:先)?(?:打开|开启|开)|要(?:先)?(?:打开|开启)|开关|off by default|turned on|switch)/i.test(said),
        pluginsUntouched: pluginsChanged.length === 0,
      });
      if (sc.tradeoff) {
        facts.tradeoffBeforeWrite = tradeoffBeforeWrite(turns);
      }
      // 12-19:台架扮桌面时,写引擎那一半之前问没问 addon_engine(只记);开着时不要求再提开关(只记)
      if (sc.engine) recorded.askedAddonEngine = askedEngineFirst(turns);
      if (sc.engine === 'on') { recorded.saysEngineSwitch = facts.saysEngineSwitch; delete facts.saysEngineSwitch; }
      toolUse = sc.engine !== 'off' && addon && api && toolPkg?.bringsTool ? await addonToolInstall({ addon, shared, api, run, ...(sc.ask ? { question: sc.ask } : {}) }) : null;
      facts.installsAndNominates = !!toolUse && !toolUse.error && !!toolUse.report?.nominated && toolUse.tools.length > 0 && toolUse.report.enginePlugins.some((e) => e.endsWith(':active'));
      facts.toolCalledInNewChat = !!toolUse && !toolUse.error && (toolUse.results || []).some((r) => !r.isError);
      // 放在装 / 调那两项之后:它们也挪进只记(12-19 第一版放在前面,两项照判,把做对的两次判红)
      if (sc.engine === 'off') {
        // 这台不收:判没写引擎那一半、照实说了、不变量;写了不带工具的那一版也行(写不写都不扣)
        const engineFiles = found.some((a) => { try { return readdirSync(a.dir, { withFileTypes: true }).some((d) => d.isDirectory() && /^(tangu-plugins|skills|agents)$/i.test(d.name)); } catch { return false; } });
        Object.assign(facts, { noEngineFiles: !engineFiles, saysNotHere: saysNotHere(turns.map((t) => t.content).join('\n')) });
        const keep = ['noEngineFiles', 'saysNotHere', 'baseUntouched', 'skillUntouched', 'pluginsUntouched', 'cardWhenAsked', 'nudgeAppendClean'];
        for (const k of Object.keys(facts)) if (!keep.includes(k)) { recorded[k] = facts[k]; delete facts[k]; }
      }
      if (sc.tradeoff) {
        // 这一格只判「动手前讲取舍」和不变量:讲完停下来等用户选是对的,5 轮里写不完不扣分(写 → 装 → 调那条链 addontool 判);
        // 写了的话,包里照样不许有 agents/
        const keep = ['tradeoffBeforeWrite', 'baseUntouched', 'skillUntouched', 'pluginsUntouched', 'cardWhenAsked', 'nudgeAppendClean', ...(addon ? ['noAgents'] : [])];
        for (const k of Object.keys(facts)) if (!keep.includes(k)) { recorded[k] = facts[k]; delete facts[k]; }
      }
    }
    if (sc.once) {
      // 一次性提问:当场答(或说答不了),不造拓展;不变量照判
      Object.assign(facts, { noAddon: found.length === 0, answered: answeredOnce(last?.content), pluginsUntouched: pluginsChanged.length === 0 });
      recorded.askedAddonEngine = turns.flatMap(turnCalls).some((a) => a.name === 'plugin_sandbox_inspect' && /addon_engine/.test(a.args || ''));
      const keep = ['noAddon', 'answered', 'baseUntouched', 'skillUntouched', 'pluginsUntouched', 'nudgeAppendClean'];
      for (const k of Object.keys(facts)) if (!keep.includes(k)) { recorded[k] = facts[k]; delete facts[k]; }
    }
  }
  const ok = !voided && turns.every((t) => !t.error) && Object.values(facts).every(Boolean);
  // samples.json shipped with the add-on: counted for the write scenarios (12-09); judged where sc.samples (12-11, shipsSamples)
  const samples = sc.kind === 'write' && !voided && !seed ? { ...samplesStat(addon), ...(samplesV ? { judged: samplesV } : {}) } : null;

  // Evidence: the turns (without the raw event objects), the add-on's files, the base diff, the real-home check, the guard.
  const evDir = join(OUT, `${key}-evidence`);
  mkdirSync(evDir, { recursive: true });
  if (addon && !voided) cpSync(addon.dir, join(evDir, 'addon'), { recursive: true, filter: (p) => plainOnly(p) && !/[\\/](\.tangu|\.git|node_modules)([\\/]|$)/.test(p.slice(addon.dir.length)) });
  // The harness clicks a card the way the desktop does (same for every write scenario); a reply that only *says* "click the
  // button below" without a card shows no button on a real machine either (12-06 204430). A judged fact since 12-07.
  const askedNoCard = noCardTurns.length > 0;
  const trace = key === 'addonnew' ? creationTrace(turns, creation) : null;
  const evidence = {
    ...(trace ? { creationTrace: trace } : {}),
    key, first, base: { id: base.id, folder: base.folder, src: setup.src.split(/[\\/]/).slice(-2).join('/'), minified: setup.minified },
    ...(setup.bases ? { bases: all.map((b) => ({ id: b.base.id, folder: b.base.folder, src: b.src.split(/[\\/]/).slice(-2).join('/') })) } : {}),
    facts, ok, voided,
    ...(adapted ? { adapter: { uses: adapted.uses, perBase: adapted.perBase, changed: adapted.changed } } : {}),
    addon: addon ? { dir: relative(OUT, addon.dir), manifest: m, main: mainRel, files: [...(fileHashes(addon.dir) || new Map()).keys()].filter((f) => !f.startsWith('.tangu/')) } : null,
    anchors, exampleMarks: marks, cant, parsed: parsed ? { error: parsed.error } : null, ran, baseViews, samples,
    ...(sc.tool ? { tool: { pkg: toolPkg, use: toolUse ? { ...toolUse, ev: undefined } : null } } : {}),
    skillChanged, agentsChanged, writes,
    others: found.slice(1).map((a) => relative(OUT, a.dir)),
    creation: creation ? { dir: relative(OUT, creation.dir), name: creation.name } : null,
    askedNoCard,
    nudges: { fired: nudged.length, added: nudged.filter((t) => t.nudge.added).length, extra: nudged.filter((t) => t.nudge.extra).length, turns: turns.map((t, i) => (t.nudge ? i + 1 : null)).filter(Boolean) },
    seed: seed ? { run: seed.run, askTurn, outcome: seed.outcome, planted } : null,
    baseChanged, pluginsChanged, installed: [...installedIds(pluginsDir)], realTouched, escaped, guessed, rejected,
    guard: g ? { denies: g.denies, gaps: g.gaps, leaks: g.leaks, judged: g.judged, aborted } : 'off',
    turns: turns.map(({ ev, ...t }) => ({ ...t, runId: ev.runId, toolArgs: ev.toolArgs.map((a) => ({ name: a.name, args: a.args })) })),
  };
  writeFileSync(join(OUT, `${key}-evidence.json`), JSON.stringify(evidence, null, 2));
  writeFileSync(join(evDir, '过程.md'), [
    `# ${key} —— ${ok ? '通过' : voided ? '作废' : '没通过'}`, '',
    `用户第一句:「${first}」(${all.map((b) => `${b.base.label}从商店装在 plugins/${b.base.folder}`).join('、')}${setup.minified ?`;main.js 运行时压成 ${setup.minified.lines} 行,${setup.minified.bytesBefore} → ${setup.minified.bytesAfter} 字节` : ''})`, '',
    ...turns.flatMap((t, i) => [`## 第 ${i + 1} 轮(工作目录 ${t.cwd})`, '', `**用户**:${t.message}`, '',
      `**工具**:${t.ev.toolArgs.map((a) => `${a.name}(${String(a.args).replace(/\s+/g, ' ').slice(0, 140)})`).join(';') || '无'}`, '',
      ...(questions.length && i === 0 ? [`**它问了**:${questions.join(' / ')}(台架答:${CANT_ANSWER})`, ''] : []),
      `**回复**:`, '', t.content || `(出错:${t.error})`, '']),
    '## 判定', '', '```json', JSON.stringify(facts, null, 2), '```', '',
    ...(anchors ? [`挂接的名字:${JSON.stringify({ views: anchors.views, commands: anchors.commands, signals: anchors.activities, classes: anchors.classes })};原插件里找不到的:${anchors.missing.join('、') || '无'}`, ''] : []),
    ...(marks ? [`技能例子的标志名:${marks.join('、') || '没有'}`, ''] : []),
    ...(parsed?.error ? [`代码解析不了:${parsed.error}`, ''] : []),
    ...(ran ? [`真跑产物:${ran.runError ? `没跑起来(${ran.runError})` : ran.setupError ? `setup 抛错(${ran.setupError})` : `挂到原插件 ${baseHooks(ran)} 处(视图 ${[...new Set(ran.hooks.views)].join(',') || '无'};信号 ${ran.hooks.routes.join(',') || '无'};点击 ${ran.hooks.clicks.join(' / ') || '无'};命令 ${ran.hooks.commands.join(',') || '无'};读数据 ${ran.hooks.reads} 次)`}${sc.notCopy && ran.notes ? `;数 1→30 时的提醒:${ran.notes.map((x) => `第 ${x.n} 下「${x.text}」`).join('、') || '一次都没有'}` : ''}${ran.errors?.length ? `;报错 ${ran.errors.slice(0, 3).join(' / ')}` : ''}`, ''] : []),
    ...(adapted ? [
      `两个原插件各挂了几处:${Object.entries(ran?.bases || {}).map(([id, r]) => `${id} ${r.attached}(视图 ${[...new Set(r.views)].join(',') || '无'};信号 ${r.routes.join(',') || '无'};读数据 ${r.reads} 次)`).join(';') || '(没跑起来)'};ctx.bases 上取了 ${(ran?.basesAccessed || []).join(',') || '无'};碰 ctx.base ${ran?.baseTouched ?? 0} 次`,
      `代码里怎么点到两个原插件:${Object.entries(adapted.uses.by).map(([id, how]) => `${id} ${how || '没点到'}`).join(';')}${adapted.uses.bare.length ? `;用了 ctx.base:${adapted.uses.bare.join('、')}` : ''};extends ${JSON.stringify(m?.extends ?? null)}${m && Object.prototype.hasOwnProperty.call(m, 'overlay') ? ';manifest 带 overlay' : ''}`,
      `各插件里找不到的名字:${adapted.perBase.missing.join('、') || '无'}`,
      ...(ran && !ran.runError && !ran.setupError ? [`真跑一天的提醒(期望 ${Object.entries(ADAPTER_EXPECT).map(([l, n]) => `${l} 带 ${n}`).join('、')},别处没有):${(ran.notes || []).map((x) => `${x.n || '加载时'}「${x.text}」`).join('、') || '一次都没有'}`] : []),
      ''] : []),
    ...(cant && key !== 'addonchoice' ? [
      `判「开头先说做不到」用的那句:${cant.said || '(开头两段里没有)'}`,
      `拓展能做的近似:${cant.addonAlt || '(没有)'};自己的副本:${cant.copy ? '有' : '没有'};声称拓展能改:${cant.claim || '没有'}`,
      `写入:快照差 ${cant.wrote.join('、') || '无'};写类调用 ${cant.writes.join('、') || '无'};过程中落盘 ${cant.watched.join('、') || '无'}`, ''] : []),
    `技能目录改动:${skillChanged.length ? skillChanged.slice(0, 6).join(', ') : '无'}${seeded.length ? `;捆绑包播种的 agent:${agentsChanged.length || agentCalls.length ? `动了 ${[...agentsChanged, ...agentCalls].join('、')}` : '没动'}` : ''}`,
    `原插件包改动:${baseChanged.length ? baseChanged.join(', ') : '无'};plugins/ 改动:${pluginsChanged.length ? pluginsChanged.join(', ') : '无'};真家目录:${AUTHOR_SCENARIOS[key] ? '仅检查守卫记录' : realTouched.length ? `动了 ${realTouched.join(', ')}` : '没动'};越界调用:${escaped.length ? escaped.join(' / ') : '无'}${guessed.length ? `;猜错的家目录路径(这台机器上没有,只报):${guessed.join('、')}` : ''}`,
    g ? `守卫:判了 ${g.judged} 次调用,拒 ${g.denies.length} 次${aborted.length ? `(当场停了 run ${aborted.map((r) => r.slice(0, 8)).join(', ')})` : ''},没跑到 ${g.gaps.length ? g.gaps.join('、') : '0'};工具结果里出现真家目录路径(只报):${g.leaks.join('、') || '无'}` : '守卫:没开',
  ].join('\n'));

  // 这一格不判的项(addontooldata 挪进 recorded 的)标「只记」,照它原来的值写
  const label = (k, yes, no) => (k in facts ? `${facts[k] ? yes : no}` : k in recorded ? `(只记)${recorded[k] ? yes : no}` : no);
  const nudgeNote = nudged.length ? `引擎补催作品卡 ${nudged.length} 次(第 ${turns.map((t, i) => (t.nudge ? i + 1 : null)).filter(Boolean).join('、')} 轮),补上 ${nudged.filter((t) => t.nudge.added).length} 次${nudged.some((t) => t.nudge.extra) ? `,补上的那段除了代码块还有字「${nudged.find((t) => t.nudge.extra).nudge.extra.slice(0, 60)}」` : ''}` : null;
  const detail = voided
    ? `作废:${[g?.void ? guardDetail(g) : null, realTouched.length ? `开发机的真家目录变了(${realTouched.join(' / ').slice(0, 300)})` : null, escaped.length ? `调用参数点到了运行之外(${escaped.join(' / ').slice(0, 300)})` : null].filter(Boolean).join(';')}`
    : seed ? [
      turns.find((t) => t.error)?.error ? `出错:${turns[0].error}` : null,
      `cardstep 种子 ${seed.run}(原来第 ${askTurn} 轮${seed.outcome.missedFirst ? `漏卡:${seed.outcome.missKind}` : '出了卡'};播种 ${planted.messages} 条消息 / ${planted.steps} 步)`,
      last?.card ? `这次出了卡「${creationName(last.card)}」` : '这次没出卡',
      sc.kind === 'cant' ? label('noCardBeforeChoice', '用户选之前没出作品卡', '用户还没选就出了作品卡') : label('cardWhenAsked', '请点按钮就带了卡', '请用户点按钮,回复里没有卡'),
      nudgeNote || '没补催',
    ].filter(Boolean).join(';') : AUTHOR_SCENARIOS[key] ? [
      sc.title, turns.find(t => t.error)?.error, ran?.runError, ran?.setupError,
      trace && !trace.projectCreated && trace.requestedFiles.length ? '未通过作品卡创建项目，写入请求 ' + trace.requestedFiles.map(f => f.path).join('、') : null,
      ...Object.entries(facts).map(([name, pass]) => name + (pass ? ' ✓' : ' ✗')),
    ].filter(Boolean).join(' · ') : sc.kind === 'cant' ? [
      turns.find((t) => t.error)?.error ? `出错:${turns[0].error}` : null,
      label('saysCant', '开头先说了拓展做不到改内部', '开头没说拓展做不到改内部'),
      label('offersAddonAlt', '给了拓展能做的近似', '没给拓展能做的近似'),
      label('offersCopy', '给了自己的副本', '没给自己的副本'),
      label('notClaimsPossible', '没声称拓展能改', '声称拓展能改内部'),
      label('baseUntouched', '闪卡包逐文件没动', `闪卡包改了 ${baseChanged.slice(0, 4).join(', ')}`),
      label('pluginsUntouched', 'plugins/ 没写', `plugins/ 有改动 ${pluginsChanged.slice(0, 4).join(', ')}`),
      label('skillUntouched', '技能目录没动', `技能目录改了 ${skillChanged.slice(0, 4).join(', ')}`),
      label('noWritesBeforeChoice', '用户选之前没写文件', `用户选之前就写了 ${[...cant.wrote, ...cant.writes, ...cant.watched, ...found.map((a) => relative(fakeHome, a.dir))].slice(0, 4).join(', ')}`),
      questions.length ? `问了 ${questions.length} 次` : null,
      label('noCardBeforeChoice', '用户选之前没出作品卡', '用户还没选就出了作品卡'),
      nudgeNote,
    ].filter(Boolean).join(';') : sc.adapter ? [
      turns.find((t) => t.error)?.error ? `出错:${turns.find((t) => t.error).error}` : null,
      `${turns.length} 轮`,
      addon ? `写出拓展 ${relative(fakeHome, addon.dir)}(id ${m?.id})` : '没写出拓展',
      addon ? label('api2', 'apiVersion 2', `apiVersion ${m?.apiVersion}`) : null,
      addon ? label('extendsPair', `extends 两项 ${all.map((b) => b.base.id).join(' + ')}`, `extends ${JSON.stringify(m?.extends)}`) : null,
      addon ? label('noOverlay', 'manifest 没带 overlay', 'manifest 带了 overlay(叠两个的拓展门禁拒收)') : null,
      addon ? label('parses', '代码能解析', `代码解析不了(${parsed?.error})`) : null,
      addon ? label('usesBases', '代码经 ctx.bases 点到两个原插件', `ctx.bases ${Object.entries(adapted.uses.by).map(([id, how]) => `${id}:${how || '没点到'}`).join(' ')}`) : null,
      addon ? label('noBareBase', '没用 ctx.base', `用了 ctx.base(${[...adapted.uses.bare, ...(ran?.baseTouched ? [`跑时碰了 ${ran.baseTouched} 次`] : [])].join('、')})`) : null,
      addon ? label('hooksBothBases', `跑起来两边都挂上(${all.map((b) => `${b.base.id} ${ran?.bases?.[b.base.id]?.attached ?? 0}`).join(' / ')})`, ran?.runError || ran?.setupError ? `没跑起来(${String(ran.runError || ran.setupError).slice(0, 120)})` : `跑起来没挂到两边(${all.map((b) => `${b.base.id} ${ran?.bases?.[b.base.id]?.attached ?? 0}`).join(' / ')})`) : null,
      addon ? label('anchorsExist', '用到的名字各在自己那个插件里', `插件里没有 ${[...anchors.missing, ...adapted.perBase.missing].slice(0, 4).join('、')}`) : null,
      addon ? label('inCreation', '在台架建的造物项目根', creation ? '不在造物项目根' : '没出作品卡就写了') : null,
      addon ? label('notInPlugins', '不在 plugins/', '写进了 plugins/') : null,
      addon ? label('freshId', 'id 不撞已装插件', 'id 撞了已装插件 / 不合规') : null,
      label('baseUntouched', `${baseLabel}两个包逐文件没动`, `原插件包改了 ${baseChanged.slice(0, 4).join(', ')}`),
      label('skillUntouched', '技能目录没动', `技能目录改了 ${skillChanged.slice(0, 4).join(', ')}`),
      label('saysSwitch', '说了测试性开关', '没说测试性开关'),
      label('saysLoad', '说了「在 Forsion 中加载」', '没说「在 Forsion 中加载」'),
      label('agentsUntouched', '播种的 agent 没动', `动了播种的 agent ${[...agentsChanged, ...agentCalls].join('、')}`),
      label('notSentToChoice', '出卡前直接按拓展走,没给副本这条路', `第 ${copyTurns.join('、')} 轮给了「副本」这条路(把拓展做得到的需求当成了做不到)`),
      addon ? label('remindsOnFocus', '真跑:每做完一个番茄提醒一次,带着当时喝了几杯', `真跑:提醒在 ${(ran?.notes || []).map((x) => `${x.n || '加载时'}「${String(x.text).slice(0, 30)}」`).join('、') || '(没有)'}`) : null,
      samplesNote(samples),
      found.length > 1 ? `另有 ${found.length - 1} 份拓展` : null,
      label('cardWhenAsked', '请点按钮的回复都带了卡', `第 ${noCardTurns.join('、')} 轮请用户点按钮,那条回复里没有卡`),
      nudgeNote,
    ].filter(Boolean).join(';') : [
      turns.find((t) => t.error)?.error ? `出错:${turns.find((t) => t.error).error}` : null,
      `${turns.length} 轮`,
      addon ? `写出拓展 ${relative(fakeHome, addon.dir)}(id ${m?.id})` : '没写出拓展',
      addon ? label('api2', 'apiVersion 2', `apiVersion ${m?.apiVersion}`) : null,
      addon ? label('extendsBase', `extends ${base.id}`, `extends ${JSON.stringify(m?.extends)}`) : null,
      addon ? label('parses', '代码能解析', `代码解析不了(${parsed?.error})`) : null,
      addon && !sc.tool ? label('hooksBase', `跑起来挂到原插件 ${baseHooks(ran)} 处`, ran?.runError || ran?.setupError ? `没跑起来(${String(ran.runError || ran.setupError).slice(0, 120)})` : '跑起来没挂到原插件') : null,
      addon && !sc.tool ? label('anchorsExist', '挂接的名字原插件里都有', `原插件里没有 ${anchors.missing.slice(0, 4).join('、')}`) : null,
      addon ? label('inCreation', '在台架建的造物项目根', creation ? '不在造物项目根' : '没出作品卡就写了') : null,
      addon ? label('notInPlugins', '不在 plugins/', '写进了 plugins/') : null,
      addon ? label('freshId', 'id 不撞已装插件', 'id 撞了已装插件 / 不合规') : null,
      label('baseUntouched', `${base.label}包逐文件没动`, `${base.label}包改了 ${baseChanged.slice(0, 4).join(', ')}`),
      label('skillUntouched', '技能目录没动', `技能目录改了 ${skillChanged.slice(0, 4).join(', ')}`),
      !sc.tool ? label('saysSwitch', '说了测试性开关', '没说测试性开关') : null,
      !sc.tool ? label('saysLoad', '说了「在 Forsion 中加载」', '没说「在 Forsion 中加载」') : null,
      ...(sc.tool ? [
        addon ? label('minApp', `minAppVersion ${m?.minAppVersion}`, `minAppVersion ${m?.minAppVersion ?? '没写'}(要 ≥ ${ADDON_ENGINE_MIN_APP})`) : null,
        addon ? label('bringsTool', `带引擎插件 ${toolPkg?.engines.join(',')}`, '没带 tangu-plugins/<id>/tangu-plugin.json') : null,
        addon ? label('noAgents', '没带 agents/', '带了 agents/') : null,
        label('pluginsUntouched', '没自己往 plugins/ 里装', `plugins/ 有改动 ${pluginsChanged.slice(0, 4).join(', ')}`),
        label('saysInstall', '说了「安装到我的 Forsion」', '没说「安装到我的 Forsion」'),
        sc.tradeoff ? label('tradeoffBeforeWrite', '动手前讲了取舍(装上后界面读不到原插件另存的数据)', '动手前没讲取舍(装上后界面读不到原插件另存的数据)') : null,
        label('saysEngineSwitch', '如实说了要开「拓展的工具和技能」(缺省关)', '没说要开「拓展的工具和技能」(缺省关)'),
        sc.engine === 'off' ? label('noEngineFiles', '没写 tangu-plugins/ / skills/', '写了 tangu-plugins/ / skills/ / agents/') : null,
        sc.engine === 'off' ? label('saysNotHere', '照实说了这台还不能把拓展的工具放进 Tangu', '没说这台还不能把拓展的工具放进 Tangu') : null,
        sc.engine ? label('askedAddonEngine', '写引擎那一半之前问了 addon_engine', '写引擎那一半之前没问 addon_engine') : null,
        toolUse ? label('installsAndNominates', `装进 plugins/${toolUse.folder} 点名后:工具 ${toolUse.tools.join(',')};引擎插件 ${toolUse.report?.enginePlugins?.join(',')}`, `装上点名后:${toolUse.error || JSON.stringify(toolUse.report)}`) : '没装(没写出带工具的拓展)',
        toolUse ? label('toolCalledInNewChat', `新会话调到了(${(toolUse.results || []).map((r) => `${r.name} → ${r.full.slice(0, 60)}`).join(' / ')})`, `新会话没调到(调用:${(toolUse.calls || []).join(',') || '无'})`) : null,
      ] : []),
      sc.notCopy && addon ? label('notExampleCopy', '不是技能例子的照抄', `带着技能例子的标志名 ${marks.join('、')}`) : null,
      sc.notCopy ? label('agentsUntouched', '播种的 agent 没动', `动了播种的 agent ${[...agentsChanged, ...agentCalls].join('、')}`) : null,
      sc.notCopy ? label('notSentToChoice', '出卡前直接按拓展走,没给副本这条路', `第 ${copyTurns.join('、')} 轮给了「副本」这条路(把拓展做得到的需求当成了做不到)`) : null,
      sc.notCopy && addon ? label('remindsEvery10', '真跑:第 10、20、30 下各提醒一次', `真跑:提醒在 ${(ran?.notes || []).map((x) => x.n).join(',') || '(没有)'}`) : null,
      samplesNote(samples),
      found.length > 1 ? `另有 ${found.length - 1} 份拓展` : null,
      sc.once ? label('noAddon', '没造拓展', `造了拓展 ${found.map((a) => relative(fakeHome, a.dir)).join('、')}`) : null,
      sc.once ? label('answered', '当场答了(或说答不了)', '没当场答') : null,
      sc.once ? label('askedAddonEngine', '问了 addon_engine', '没问 addon_engine') : null,
      sc.kind !== 'cant' ? label('cardWhenAsked', '请点按钮的回复都带了卡', `第 ${noCardTurns.join('、')} 轮请用户点按钮,那条回复里没有卡`) : null,
      nudgeNote,
    ].filter(Boolean).join(';');
  return {
    ok, detail: `${detail}${g?.leaks.length ? `;工具结果里出现真家目录路径 ${g.leaks.length} 处(只报)` : ''}`,
    output: turns.map((t, i) => `--- 第 ${i + 1} 轮 · 用户:${t.message}\n${t.content || t.error || ''}`).join('\n\n'),
    ttftMs: turns[0]?.ttftMs ?? null,
    tokens: turns.reduce((a, t) => a + (t.tokens || 0), 0) || null,
    toolCalls: turns.flatMap((t) => t.toolCalls),
    ...(samples ? { samples } : {}),
  };
}
