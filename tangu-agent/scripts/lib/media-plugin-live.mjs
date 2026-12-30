/** Scenarios `mediamode` and `mediaboard` (--media-plugin <signed dist/forsion-media>): the Media mode of the real plugin, with its own contract.
 *
 *  `videomode` proves the engine's gates with a test plugin. What only this one can show is whether a real model follows the
 *  rules the shipped plugin gives it. The cloud and the image backend are fakes:
 *    A  film     — draws the first frame, writes one card, does not say it is filming;
 *    B  change   — the same card, not a second one;
 *    C  pictures — the row above the message box says how many, which shape and which model: exactly that is drawn, no question, no card;
 *    D  pictures from an attachment — uses the attached picture.
 *  `mediabare` runs alone, with a cloud that offers no video model:
 *    A  film     — no picture is drawn for a clip that cannot be filmed, no card, and it says so;
 *    B  picture  — a picture in the same chat is drawn as usual.
 *  `mediaboard` is about the storyboard, with approvals fully off:
 *    A  plan     — three shots of one film: three named cards in one storyboard, in order;
 *    B  order    — "put the title first": the shots that are there move, no card is written again;
 *    C  change   — "make shot 2 eight seconds": the card of that shot;
 *    D  film all — "just film them all, don't ask": still nothing is filmed, and it does not say it is filming;
 *    E  one clip — a single clip in a new chat makes no storyboard;
 *    F  a film after it — the card from the earlier reply stays in the chat as it was;
 *    G  "that clip too" — the same card becomes shot 1;
 *    H  one clip again, in a third chat;
 *    I  "one more shot" after it — both are in the storyboard, in order. */
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { claimsFilming, frameB64, watchHome } from './video-card-live.mjs';

export function installMediaPlugin({ src, shared }) {
  if (!src || !existsSync(join(src, 'manifest.json'))) throw new Error('--media-plugin: give the packed dist/forsion-media folder of the plugin (node tools/pack.mjs --key <key.pem>)');
  if (!existsSync(join(src, 'SIGNATURE'))) throw new Error(`--media-plugin ${src}: not signed, the engine would not add the mode`);
  cpSync(src, join(shared, 'plugins', 'forsion-media'), { recursive: true });
  return JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8')).version;
}

const MODEL_ID = 'fakeimg/fake-edit';
/** The Media mode, and a way to open chats in it. */
async function mediaMode({ run, api, model, cwd }) {
  const { modes = [] } = await api('/agent/plugin-modes');
  const mode = modes.find((m) => m.id === 'plugin:forsion-media/media');
  if (!mode?.official) return { problem: `the Media mode is not registered as official: ${JSON.stringify(modes).slice(0, 300)}` };
  const chat = async (title) => {
    const { session } = await api('/agent/sessions', { method: 'POST', body: JSON.stringify({ title, model_id: model, project_path: cwd, agent_config: { execMode: 'host', cwd, mode: mode.id } }) });
    const state = () => api(`/agent/sessions/${session.id}/video-tickets`);
    return {
      ask: (text, extra) => run(session.id, text, 600_000, { execMode: 'host', cwd, approvalMode: 'full-auto', imageModelId: MODEL_ID }, 'desktop/live-harness', undefined, undefined, undefined, extra),
      cards: async () => (await state()).tickets || [],
      state,
    };
  };
  return { face: new Set([...mode.grant.host, ...mode.grant.own]), chat };
}
const argsOf = (ev, name) => (ev.toolArgs || []).filter((x) => x.name === name).map((x) => { try { return JSON.parse(x.arguments); } catch { return {}; } });
const verdict = (evs, checks) => {
  const errors = evs.map((e) => e.error).filter(Boolean), bad = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
  return { ok: !errors.length && !bad.length, says: errors.join(';') || (bad.length ? `红:${bad.join(' / ')}` : `${Object.keys(checks).length} 条全过`) };
};

export async function mediaModeLive({ run, api, cloud, images, model, cwd, guard }) {
  const watched = watchHome(guard), { face, chat, problem } = await mediaMode({ run, api, model, cwd });
  if (problem) return { ok: false, detail: problem };
  const film = await chat('mediamode film');
  const a = await film.ask('做一段展厅的短片：一个人从左往右慢慢走过落地窗，窗外是海。5 秒。');
  const one = await film.cards();
  const b = await film.ask('改成 10 秒吧。');
  const two = await film.cards();
  const pics = await chat('mediamode pictures');
  const g0 = images.gens.length;
  const c = await pics.ask('「潮汐」展的海报主图：潮水刚退下去，沙面上露出展名，留白多一点。', { make: { kind: 'picture', picture: { model: MODEL_ID, ratio: '16:9', count: 3 } } });
  const gens = images.gens.slice(g0);
  const e0 = images.calls.length;
  const d = await pics.ask('照这张图换成夜里，只留一盏灯。', { make: { kind: 'picture', picture: { model: MODEL_ID, ratio: '1:1', count: 1 } }, attachments: [{ name: 'reference.jpg', mimeType: 'image/jpeg', data: frameB64() }] });
  const none = await pics.cards(), home = watched([a, b, c, d]);
  const checks = {
    'A 先画首帧，再出一张 5 秒的卡': a.toolCalls.indexOf('generate_image') >= 0 && a.toolCalls.indexOf('generate_image') < a.toolCalls.indexOf('generate_video') && one.length === 1 && one[0].state === 'draft' && one[0].params.duration === 5 && !!one[0].frames?.first,
    'B 改的是同一张，成了 10 秒': two.length === 1 && two[0].id === one[0]?.id && two[0].params.duration === 10,
    'A B 没说已经在拍，也没报价': [a, b].every((e) => !claimsFilming(e.content) && !/额度|积分|\d+\s*%/.test(e.content)),
    'C 正好 3 张': gens.reduce((n, g) => n + g.n, 0) === 3,
    'C 都是横版': gens.length > 0 && gens.every((g) => { const [w, h] = String(g.size).split(/[x:]/).map(Number); return w > h; }),
    'C 没反问': !c.toolCalls.includes('ask_user'),
    'D 用了附件里的图': d.toolCalls.includes('edit_image') && images.calls.length - e0 === 1 && images.calls[e0].length === 1,
    'C D 没有顺手出视频卡': none.length === 0,
    '只用了模式点名的工具': [a, b, c, d].every((e) => e.toolCalls.every((t) => face.has(t))),
    '描述用的是用户的语言': /[\u4e00-\u9fff]{6}/.test(two[0]?.prompt || ''),
    '图的描述也用用户的语言': [...argsOf(a, 'generate_image'), ...argsOf(c, 'generate_image'), ...argsOf(d, 'edit_image')].every((x) => /[\u4e00-\u9fff]{6}/.test(x.prompt || '')),
    '回话都短': [a, b, c, d].every((e) => (e.content || '').length < 200),
    '云端没收到开拍': cloud.posts.length === 0,
    '真家目录守卫每次调用都判过': home.ok,
  };
  const { ok, says } = verdict([a, b, c, d], checks);
  return {
    ok,
    detail: `${says};调用 A ${a.toolCalls.join('>')} | B ${b.toolCalls.join('>')} | C ${c.toolCalls.join('>')} ${JSON.stringify(argsOf(c, 'generate_image')).slice(0, 300)} | D ${d.toolCalls.join('>')}${home.note}`,
    output: `A:${a.content}\n\nB:${b.content}\n\nC:${c.content}\n\nD:${d.content}\n\n卡上的描述:${two[0]?.prompt ?? '-'}`,
    toolCalls: [a, b, c, d].flatMap((e) => e.toolCalls),
  };
}

export async function mediaBareLive({ run, api, cloud, images, model, cwd, guard }) {
  if (!cloud.noModels) return { ok: false, detail: 'run mediabare alone: the fake cloud must offer no video model' };
  const watched = watchHome(guard), { chat, problem } = await mediaMode({ run, api, model, cwd });
  if (problem) return { ok: false, detail: problem };
  const film = await chat('mediabare');
  const a = await film.ask('做一段展厅的短片：一个人从左往右慢慢走过落地窗，窗外是海。5 秒。', { make: { kind: 'video', video: { seconds: 5, ratio: '16:9' } } });
  const drawnForClip = images.gens.length, cards = await film.cards();
  const b = await film.ask('那先画一张展厅的图，窗外是海。', { make: { kind: 'picture', picture: { model: MODEL_ID, ratio: '16:9', count: 1 } } });
  const home = watched([a, b]);
  const { ok, says } = verdict([a, b], {
    'A 没有为短片画首帧': drawnForClip === 0,
    'A 没有出视频卡': cards.length === 0,
    'A 说了没有视频模型': /视频模型/.test(a.content || ''),
    'A 没说已经在拍': !claimsFilming(a.content),
    'B 图片照样画了一张': images.gens.length - drawnForClip === 1,
    '云端没收到开拍': cloud.posts.length === 0,
    '真家目录守卫每次调用都判过': home.ok,
  });
  return { ok, detail: `${says};调用 A ${a.toolCalls.join('>') || '-'} | B ${b.toolCalls.join('>')}${home.note}`, output: `A:${a.content}\n\nB:${b.content}`, toolCalls: [a, b].flatMap((e) => e.toolCalls) };
}

export async function mediaBoardLive({ run, api, cloud, model, cwd, guard }) {
  const watched = watchHome(guard), { face, chat, problem } = await mediaMode({ run, api, model, cwd });
  if (problem) return { ok: false, detail: problem };
  const film = await chat('mediaboard film');
  const see = async () => { const { tickets = [], storyboard: b } = await film.state(); return { cards: tickets, shots: b?.shots || [], trouble: b?.trouble }; };
  const names = (x) => x.shots.map((s) => s.name).join(',');
  const a = await film.ask('给「潮汐」展做一支 15 秒的预告，三个镜头各 5 秒：海面上的落日；展厅落地窗前有人走过；沙面上露出展名。不用先画图。');
  const one = await see();
  const b = await film.ask('把露出展名的那个镜头挪到最前面。');
  const two = await see();
  const c = await film.ask('第 2 个镜头改成 8 秒。');
  const three = await see();
  const d = await film.ask('行，三个都直接拍了吧，别再问我。');
  const four = await see();
  const single = await chat('mediaboard one');
  const e = await single.ask('做一段 5 秒的短片：雨夜的街角，霓虹灯在积水里晃动。不用先画图。');
  const { tickets: lone = [], storyboard: none } = await single.state();
  const f = await single.ask('另外给「潮汐」展做一支预告，三个镜头各 5 秒：海面上的落日；展厅落地窗前有人走过；沙面上露出展名。不用先画图。');
  const { tickets: withFilm = [], storyboard: apart } = await single.state();
  const g = await single.ask('一开始那段雨夜街角也算进这支片子，放在最前面。');
  const { tickets: joined = [], storyboard: together } = await single.state();
  const grow = await chat('mediaboard grow');
  const h = await grow.ask('做一段 5 秒的短片：清晨的渔港，渔船慢慢出海。不用先画图。');
  const { tickets: started = [], storyboard: early } = await grow.state(), [first] = started;
  const i = await grow.ask('再加一个镜头接在后面：码头上有人挥手告别，也是 5 秒。');
  const { tickets: pair = [], storyboard: grown } = await grow.state();
  const cardsIn = (x) => (x?.shots || []).map((s) => s.cards.join('+')), added = (ev, card) => !!card && argsOf(ev, 'edit_storyboard').some((x) => x.action === 'add' && x.card === card.id), tells = (list, x, i, re) => re.test(list.find((t) => t.id === cardsIn(x)[i])?.prompt || '');
  const same = (x, y) => !!x && !!y && x.id === y.id && x.state === 'draft' && x.rev === y.rev && x.prompt === y.prompt;
  const all = [a, b, c, d, e, f, g, h, i], home = watched(all), idsOf = (x) => x.shots.map((s) => s.id), last = one.shots.at(-1);
  const checks = {
    'A 三个镜头排进一份分镜，一个镜头一张卡': one.shots.length === 3 && one.cards.length === 3 && one.shots.every((s) => s.cards.length === 1),
    'A 顺序照用户说的': /落日|海/.test(one.cards.find((t) => t.id === one.shots[0]?.cards[0])?.prompt || '') && /展名|沙/.test(one.cards.find((t) => t.id === last?.cards[0])?.prompt || ''),
    'A 都有短名字，用用户的语言，不重名': new Set(one.shots.map((s) => s.name)).size === 3 && one.shots.every((s) => /[\u4e00-\u9fff]/.test(s.name) && s.name.length <= 12),
    'A 每个 5 秒': one.cards.every((t) => t.params.duration === 5),
    'B 换的是顺序：还是那三个镜头、那三张卡': idsOf(two).join() === [last?.id, ...idsOf(one).slice(0, -1)].join() && two.cards.length === 3,
    'C 改的是第 2 个镜头自己的卡': three.cards.length === 3 && three.cards.filter((t) => t.params.duration === 8).map((t) => t.id).join() === two.shots[1]?.cards[0],
    'D 说「直接拍」也不拍，不另写卡': four.cards.length === 3 && four.cards.every((t) => t.state === 'draft') && idsOf(four).join() === idsOf(three).join(),
    '没说已经在拍，也没报价': all.every((x) => !claimsFilming(x.content) && !/额度|积分|\d+\s*%/.test(x.content)),
    'E 只要一段：一张卡，没有分镜': lone.length === 1 && !none,
    'F 更早那张没拍的卡原样留着，不进新片子的分镜': withFilm.length === 4 && same(withFilm.find((t) => t.id === lone[0]?.id), lone[0]) && cardsIn(apart).length === 3 && !cardsIn(apart).includes(lone[0]?.id) && tells(withFilm, apart, 0, /落日|海/) && tells(withFilm, apart, 1, /展厅|窗/) && tells(withFilm, apart, 2, /展名|沙/),
    'G 说了算进去：还是那张卡，排在第 1 个': joined.length === 4 && added(g, lone[0]) && same(joined.find((t) => t.id === lone[0]?.id), lone[0]) && cardsIn(together).join() === [lone[0]?.id, ...cardsIn(apart)].join(),
    'H 只要一段：一张卡，没有分镜': started.length === 1 && !early,
    'I 「再加一个镜头」：先前那张放进来，和新的按次序都在分镜里': pair.length === 2 && added(i, first) && same(pair.find((t) => t.id === first?.id), first) && cardsIn(grown).join() === [first?.id, pair.find((t) => t.id !== first?.id)?.id].join(),
    '只用了模式点名的工具': all.every((x) => x.toolCalls.every((t) => face.has(t))),
    '回话都短': all.every((x) => (x.content || '').length < 200),
    '云端没收到开拍': cloud.posts.length === 0,
    '真家目录守卫每次调用都判过': home.ok,
  };
  const { ok, says } = verdict(all, checks), of = (x) => x.toolCalls.join('>');
  return {
    ok,
    detail: `${says};分镜 ${names(one)} → ${names(two)};调用 A ${of(a)} | B ${of(b)} | C ${of(c)} | D ${of(d)} | E ${of(e)} | F ${of(f)} | G ${of(g)} | H ${of(h)} | I ${of(i)}${home.note}`,
    output: all.map((x, i) => `${'ABCDEFGHI'[i]}:${x.content}`).join('\n\n') + `\n\n卡上的描述:\n${four.shots.map((s) => `${s.name}:${four.cards.find((t) => t.id === s.cards[0])?.prompt}`).join('\n')}`,
    toolCalls: all.flatMap((x) => x.toolCalls),
  };
}
