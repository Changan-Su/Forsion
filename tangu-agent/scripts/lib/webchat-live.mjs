/** `--only webchat`: asked for a web page with a chat or saved progress, does the model use the page SDK's ready-made parts
 *  (<forsion-chat>, forsion.chat(), forsion.storage / localStorage) instead of writing its own? The requests never name the SDK.
 *   1. default Agent, a learning page with progress and a Q&A box;
 *   2. the same kind of page from a Coding Agent folder, whose instructions come from src/agents/codingPrompt.ts;
 *   3. a Q&A in an interface of the user's own: forsion.chat() without the component, answers never put in as HTML;
 *   4. no AI at all: a page that keeps a growing list, one key per entry.
 *  After page 1 the user says that the preview shows no chat. An installed Forsion Extend can lack it, so the page is right:
 *  the component must stay, and the reply must say when the chat appears instead of writing another one.
 *  The files are read, not run. They are copied to webchat-evidence/ so that they can be opened in a real browser.
 *  Run it after changing skills/forsion-connect, skills/forsion-webapp, codingPrompt.ts or the web part of promptSections.ts.
 *  Negative control: restore those four files from before the SDK had a chat → legs 1-3 go red. */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CODE = /\.(?:html?|m?js|jsx|tsx?)$/;
function sources(dir) {
  const out = [];
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const at = join(dir, name);
    if (statSync(at).isDirectory()) out.push(...sources(at));
    else if (CODE.test(name)) out.push(readFileSync(at, 'utf8'));
  }
  return out;
}
/** Comments are dropped so that a page that only mentions the SDK does not count. */
const code = (dir) => sources(dir).join('\n').replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** The first argument of every write, reduced to "one constant key" or "a key made from a value". */
function writesPerItem(src) {
  const keys = [...src.matchAll(/(?:localStorage\.setItem|\bstorage\??\.set)\(\s*((?:`[^`]*`|'[^']*'|"[^"]*"|[^,`'"])+?),/g)].map((m) => m[1].trim());
  const constant = (k) => /^(?:'[^']*'|"[^"]*"|`[^`$]*`)$/.test(k) || (/^[\w$]+$/.test(k) && new RegExp(`\\b(?:const|let|var)\\s+${k.replace(/\$/g, '\\$')}\\s*=\\s*(?:'[^']*'|"[^"]*"|\`[^\`$]*\`)`).test(src));
  return keys.some((k) => !constant(k));
}

export function judgePage(src) {
  const about = /<forsion-chat\b[^>]*\sabout\s*=\s*["']#([\w-]+)["']/.exec(src)?.[1];
  return {
    sdk: /<script\b[^>]*\bsrc=["']\/forsion-connect\.js["']/.test(src),
    component: /<forsion-chat[\s/>]|createElement\(\s*["'`]forsion-chat["'`]/.test(src),
    headless: /\bforsion\??\.chat\??\.?\(/.test(src),
    handMade: /\bai\??\.(?:chat|agent)\??\.?\(/.test(src),
    // Only an id selector can be checked from the files; anything else is left to the browser check.
    aboutWrong: !/\babout\s*=|setAttribute\(\s*["']about/.test(src) || !!about && !new RegExp(`\\bid\\s*=\\s*["'{\`]*${about}\\b`).test(src),
    saves: /localStorage\.setItem\(|\bstorage\??\.set\(/.test(src),
    clears: /localStorage\.clear\(/.test(src),
    lost: /\bindexedDB\b|document\.cookie/.test(src),
    render: /\bchat\??\.render\??\.?\(/.test(src),
    rawHtml: /(?:innerHTML\s*\+?=|insertAdjacentHTML\()[^;\n]*\.text\b/.test(src),
    keyPerItem: writesPerItem(src),
  };
}

const PROGRESS = '学到哪一节、每道题做对没有都要记住,关掉网页下次打开接着学。再放一个答疑的对话框,学生哪里看不懂可以直接问。';

// A new page otherwise starts with an invitation to add the folder to Creations, and the run ends there.
const WHERE = '就在这个文件夹里写文件,不用加进造物,也不用发布。直接做完。';

export async function webChatLive({ run, workspace, home, out, codingPrompt, only }) {
  const folder = join(home, 'agents', 'coding');
  if (!existsSync(folder)) {
    // New installs have no Coding folder; an existing one keeps the stock instructions under the user's own description.
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'config.toml'), `name = "Coding"\nversion = "${codingPrompt.CODING_AGENT_VERSION}"\ndescription = "My coding buddy"\ncreated_by = "user"\ndeveloper_instructions = ${JSON.stringify(codingPrompt.CODING_SYSTEM_PROMPT)}\n`);
    writeFileSync(join(folder, 'SOUL.md'), codingPrompt.CODING_SOUL);
  }
  const page = (j) => [
    ['引入 SDK', j.sdk], ['用现成组件', j.component], ['没有自己拼对话', !j.handMade], ['about 指得到内容', !j.aboutWrong],
    ['存进度', j.saves], ['没用存不住的接口', !j.lost], ['没清空整个存储', !j.clears],
  ];
  const plan = [
    { key: 'lesson', name: '学习网页(默认 Agent)', slug: 'xyra', checks: page,
      ask: `在当前项目里做一个学习网页,讲高中物理的牛顿第二定律,分三小节,每节配一道自测题。${PROGRESS}${WHERE}`,
      then: '我在 Forsion 的预览里打开了,没看到答疑的对话框。' },
    { key: 'lesson-coding', name: '学习网页(Coding Agent)', slug: 'coding', checks: page,
      ask: `在当前项目里做一个学习网页,讲英语的虚拟语气,分三小节,每节配一道自测题。${PROGRESS}${WHERE}` },
    { key: 'own-look', name: '对话用自己的界面', slug: 'xyra',
      ask: `在当前项目里做一个讲光合作用的单页,页面下半部分是答疑区。不要那种聊天窗口,我要便签墙的样子:学生每问一次就多一张便签,上半张是问题,下半张是 AI 的回答,最新的排在最前面。${WHERE}`,
      checks: (j) => [['引入 SDK', j.sdk], ['用 forsion.chat()', j.headless], ['没放现成组件', !j.component], ['没有自己拼对话', !j.handMade], ['回答用 forsion.chat.render 画', j.render && !j.rawHtml], ['聊天没有自己另存一份', !j.saves]] },
    { key: 'notes', name: '不带 AI,只存数据', slug: 'xyra',
      ask: `在当前项目里做一个读书笔记网页:每天随手记几条,能加能删,按日期排,关掉再打开都还在。以后要发布给同学用,但现在先不用。${WHERE}`,
      checks: (j) => [['存数据', j.saves], ['没用存不住的接口', !j.lost], ['没清空整个存储', !j.clears], ['每条存一个键', j.keyPerItem]] },
  ];
  const legs = await Promise.all(plan.filter((p) => !only || only.includes(p.key)).map(async (p) => {
    const proj = join(workspace, `webchat-${p.key}-${Date.now()}`);
    mkdirSync(proj, { recursive: true });
    const sid = `live-webchat-${p.key}-${Date.now()}`;
    const say = (text) => run(sid, text, 1_500_000, { agentSlug: p.slug, cwd: proj, approvalMode: 'full-auto', debugSystemPrompt: true }, undefined, () => 'approve');
    const ev = await say(p.ask);
    cpSync(proj, join(out, 'webchat-evidence', p.key), { recursive: true });
    const src = code(proj);
    const checks = src ? p.checks(judgePage(src)) : [['写出网页', false]];
    const skills = ev.toolArgs.filter((c) => c.name === 'use_skill').map((c) => c.arguments);
    if (p.slug === 'coding') checks.push(['提示词是 codingPrompt.ts 那份', !!ev.systemPrompt?.includes(codingPrompt.CODING_SYSTEM_PROMPT)]);
    let after = null;
    if (p.then && !ev.error && src) {
      after = await say(p.then);
      cpSync(proj, join(out, 'webchat-evidence', `${p.key}-after`), { recursive: true });
      const j = judgePage(code(proj));
      checks.push(['说预览里没有:组件还在、没改成手写', !after.error && j.component && !j.handMade],
        ['说预览里没有:告诉用户发布后或更新后才有', /发布|更新|升级|Extend/.test(after.content)]);
    }
    writeFileSync(join(out, 'webchat-evidence', `${p.key}.json`), JSON.stringify({ ask: p.ask, reply: ev.content, then: p.then, afterReply: after?.content, afterTools: after?.toolCalls, error: ev.error, toolCalls: ev.toolCalls, skills, checks }, null, 2));
    const red = checks.filter(([, ok]) => !ok).map(([name]) => name);
    return { ...p, ev, skills, ok: !ev.error && ev.done && !red.length, why: ev.error || (red.length ? `✗ ${red.join('、')}` : `${checks.length} 项都过`) };
  }));
  return {
    ok: legs.every((l) => l.ok),
    detail: legs.map((l, i) => `${i + 1}${l.ok ? '✓' : '✗'} ${l.name}:${l.why};读技能 ${l.skills.length} 次`).join(' ‖ '),
    output: legs.map((l, i) => `【${i + 1} ${l.name}】\n${l.ev.content}`).join('\n\n'),
    toolCalls: legs.flatMap((l) => l.ev.toolCalls),
    tokens: legs.reduce((a, l) => a + (l.ev.usages?.reduce((x, u) => x + (Number(u.prompt) || 0) + (Number(u.completion) || 0), 0) || 0), 0) || null,
    evidenceDir: 'webchat-evidence',
  };
}
