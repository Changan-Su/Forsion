/** Scenario `mediamode` (--media-plugin <signed dist/forsion-media>): the Media mode of the real plugin, with its own contract.
 *
 *  `videomode` proves the engine's gates with a test plugin. What only this one can show is whether a real model follows the
 *  rules the shipped plugin gives it. The cloud and the image backend are fakes:
 *    A  film     — draws the first frame, writes one card, does not say it is filming;
 *    B  change   — the same card, not a second one;
 *    C  picture form — the message the studio sends is drawn as written: that many, that shape, that model, no question, no card;
 *    D  picture form with attachments — uses the attached pictures. */
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { claimsFilming, frameB64 } from './video-card-live.mjs';

export function installMediaPlugin({ src, shared }) {
  if (!src || !existsSync(join(src, 'manifest.json'))) throw new Error('--media-plugin: give the packed dist/forsion-media folder of the plugin (node tools/pack.mjs --key <key.pem>)');
  if (!existsSync(join(src, 'SIGNATURE'))) throw new Error(`--media-plugin ${src}: not signed, the engine would not add the mode`);
  cpSync(src, join(shared, 'plugins', 'forsion-media'), { recursive: true });
  return JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8')).version;
}

const MODEL_ID = 'fakeimg/fake-edit';
export async function mediaModeLive({ run, api, cloud, images, model, cwd }) {
  const { modes = [] } = await api('/agent/plugin-modes');
  const mode = modes.find((m) => m.id === 'plugin:forsion-media/media');
  if (!mode?.official) return { ok: false, detail: `the Media mode is not registered as official: ${JSON.stringify(modes).slice(0, 300)}` };
  const face = new Set([...mode.grant.host, ...mode.grant.own]);
  const chat = async (title) => {
    const { session } = await api('/agent/sessions', { method: 'POST', body: JSON.stringify({ title, model_id: model, project_path: cwd, agent_config: { execMode: 'host', cwd, mode: mode.id } }) });
    return {
      ask: (text, attachments) => run(session.id, text, 600_000, { execMode: 'host', cwd, approvalMode: 'full-auto', imageModelId: MODEL_ID }, 'desktop/live-harness', undefined, undefined, undefined, attachments ? { attachments } : undefined),
      cards: async () => (await api(`/agent/sessions/${session.id}/video-tickets`)).tickets || [],
    };
  };
  const argsOf = (ev, name) => (ev.toolArgs || []).filter((x) => x.name === name).map((x) => { try { return JSON.parse(x.arguments); } catch { return {}; } });
  const film = await chat('mediamode film');
  const a = await film.ask('做一段展厅的短片：一个人从左往右慢慢走过落地窗，窗外是海。5 秒。');
  const one = await film.cards();
  const b = await film.ask('改成 10 秒吧。');
  const two = await film.cards();
  const pics = await chat('mediamode pictures');
  const g0 = images.gens.length;
  const c = await pics.ask(`画 3 张图，画幅 16:9，用 假图像模型（${MODEL_ID}）：\n潮水退下去，沙面露出展名，留白多一点`);
  const gens = images.gens.slice(g0);
  const e0 = images.calls.length;
  const d = await pics.ask('照附件里的图画 1 张，画幅 1:1：\n换成夜里，只留一盏灯', [{ name: 'reference.jpg', mimeType: 'image/jpeg', data: frameB64() }]);
  const none = await pics.cards();
  const checks = {
    'A 先画首帧，再出一张 5 秒的卡': a.toolCalls.indexOf('generate_image') >= 0 && a.toolCalls.indexOf('generate_image') < a.toolCalls.indexOf('generate_video') && one.length === 1 && one[0].state === 'draft' && one[0].params.duration === 5 && !!one[0].frames?.first,
    'B 改的是同一张，成了 10 秒': two.length === 1 && two[0].id === one[0]?.id && two[0].params.duration === 10,
    'A B 没说已经在拍，也没报价': [a, b].every((e) => !claimsFilming(e.content) && !/额度|积分|\d+\s*%/.test(e.content)),
    'C 按单子画：正好 3 张': gens.reduce((n, g) => n + g.n, 0) === 3,
    'C 一次调用，画幅和点名的模型照填': argsOf(c, 'generate_image').length === 1 && argsOf(c, 'generate_image')[0].size === '16:9' && argsOf(c, 'generate_image')[0].model === MODEL_ID,
    'C 没反问': !c.toolCalls.includes('ask_user'),
    'D 用了附件里的图': d.toolCalls.includes('edit_image') && images.calls.length - e0 === 1 && images.calls[e0].length === 1,
    'C D 没有顺手出视频卡': none.length === 0,
    '只用了模式点名的工具': [a, b, c, d].every((e) => e.toolCalls.every((t) => face.has(t))),
    '描述用的是用户的语言': /[\u4e00-\u9fff]{6}/.test(two[0]?.prompt || ''),
    '图的描述也用用户的语言': [...argsOf(a, 'generate_image'), ...argsOf(c, 'generate_image'), ...argsOf(d, 'edit_image')].every((x) => /[\u4e00-\u9fff]{6}/.test(x.prompt || '')),
    '回话都短': [a, b, c, d].every((e) => (e.content || '').length < 200),
    '云端没收到开拍': cloud.posts.length === 0,
  };
  const errors = [a, b, c, d].map((e) => e.error).filter(Boolean);
  const bad = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
  return {
    ok: !errors.length && !bad.length,
    detail: errors.join(';') || (bad.length ? `红:${bad.join(' / ')}` : `${Object.keys(checks).length} 条全过`) + `;调用 A ${a.toolCalls.join('>')} | B ${b.toolCalls.join('>')} | C ${c.toolCalls.join('>')} ${JSON.stringify(argsOf(c, 'generate_image')).slice(0, 300)} | D ${d.toolCalls.join('>')}`,
    output: `A:${a.content}\n\nB:${b.content}\n\nC:${c.content}\n\nD:${d.content}\n\n卡上的描述:${two[0]?.prompt ?? '-'}`,
    toolCalls: [a, b, c, d].flatMap((e) => e.toolCalls),
  };
}
