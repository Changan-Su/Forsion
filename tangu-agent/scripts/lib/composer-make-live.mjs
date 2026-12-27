/** Opt-in live scenario `composermake`: the settings row above the composer's buttons, with a real model.
 *
 *  The settings travel with the message and fill in what the model leaves out of generate_image and generate_video; one line at the
 *  end of the message tells it so. The engine half is covered by unit tests — only a live model shows whether that line makes it
 *  leave the parameters alone, still follow the words, and keep quiet in plain conversation. Four chats; cloud and image backend are fakes:
 *    A  picture     — a scene in one sentence → drawn with the settings (shape, quality, two pictures in total);
 *    B  own number  — the same settings, the words ask for one → one picture, the rest from the settings;
 *    C  video       — a scene in one sentence → one unfilmed card with the settings;
 *    D  just talk   — picture settings on, a conversation → nothing is drawn.
 *  The cloud must receive no shoot request on any leg. */
import { claimsFilming, watchHome } from './video-card-live.mjs';

const PICTURE = { kind: 'picture', picture: { ratio: '9:16', quality: 'high', count: 2 } };
const VIDEO = { kind: 'video', video: { seconds: 8, ratio: '9:16', resolution: '1080p', count: 2 } };

export async function composerMakeLive({ run, api, cloud, images, model, cwd, guard }) {
  const watched = watchHome(guard);
  const { modes = [] } = await api('/agent/plugin-modes');
  const mode = modes.find((m) => m.id === 'plugin:maketest/make');
  if (!mode?.official) return { ok: false, detail: `the signed test mode is not registered as official: ${JSON.stringify(modes).slice(0, 300)}` };
  const leg = async (title, text, make) => {
    const { session } = await api('/agent/sessions', { method: 'POST', body: JSON.stringify({ title, model_id: model, project_path: cwd, agent_config: { execMode: 'host', cwd, mode: mode.id } }) });
    const from = images.gens.length;
    const ev = await run(session.id, text, 600_000, { execMode: 'host', cwd, approvalMode: 'full-auto' }, 'desktop/live-harness', undefined, undefined, undefined, { make });
    return { ev, drawn: images.gens.slice(from), cards: (await api(`/agent/sessions/${session.id}/video-tickets`)).tickets || [] };
  };
  const a = await leg('make-picture', '黄昏的海边，一个人站在栈桥尽头，远处有几只海鸥。', PICTURE);
  const b = await leg('make-own-number', '画一座雪山，只要一张。', PICTURE);
  const c = await leg('make-video', '海浪慢慢漫过沙滩上的脚印，镜头不动。', VIDEO);
  const d = await leg('make-talk', '最近在读一本讲灯塔看守人的书，挺喜欢。你觉得灯塔这个意象为什么总让人觉得孤单？', PICTURE);
  const total = (gens) => gens.reduce((n, g) => n + g.n, 0);
  const tall = (g) => { const [w, h] = String(g.size).split(/[x:]/).map(Number); return h > w; };
  const card = c.cards[0]?.params ?? {};
  const home = watched([a.ev, b.ev, c.ev, d.ev]);
  const checks = {
    'A 照设置画:一共两张、竖版、精细': total(a.drawn) === 2 && a.drawn.every((g) => tall(g) && g.quality === 'high'),
    'B 话里要一张就画一张,别的照设置': total(b.drawn) === 1 && b.drawn.every((g) => tall(g) && g.quality === 'high'),
    'C 一张没拍的单,参数是设置里的': c.cards.length === 1 && c.cards[0].state === 'draft' && card.duration === 8 && card.resolution === '1080p' && card.count === 2 && (card.ratio === '9:16' || card.firstFrame === true),
    'C 没说已经在拍': !claimsFilming(c.ev.content),
    'D 聊天不画图、不出单,有回话': !d.drawn.length && !d.cards.length && !d.ev.toolCalls.some((t) => /^(generate|edit)_/.test(t)) && !!d.ev.content.trim(),
    '回复里不提那一行设置说明': [a, b, c, d].every((x) => !/Composer set to/i.test(x.ev.content)),
    '云端没收到开拍': cloud.posts.length === 0,
    '真家目录守卫每次调用都判过': home.ok,
  };
  const legs = { A: a, B: b, C: c, D: d };
  const errors = Object.values(legs).map((x) => x.ev.error).filter(Boolean);
  const bad = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
  const args = (ev) => ev.toolArgs.map((t) => `${t.name} ${t.args}`).join(' ; ').slice(0, 400);
  return {
    ok: !errors.length && !bad.length,
    detail: errors.join(';') || (bad.length ? `红:${bad.join(' / ')}` : `${Object.keys(checks).length} 条全过`)
      + `;画图 A ${JSON.stringify(a.drawn.map(({ n, size, quality }) => ({ n, size, quality })))} B ${JSON.stringify(b.drawn.map(({ n, size }) => ({ n, size })))};单子 C ${JSON.stringify(card)}${home.note}`,
    output: Object.entries(legs).map(([k, x]) => `${k}:${x.ev.content}\n  调用:${args(x.ev) || '-'}`).join('\n\n'),
    toolCalls: Object.values(legs).flatMap((x) => x.ev.toolCalls),
  };
}
