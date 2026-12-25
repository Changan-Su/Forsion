/**
 * 作品卡收尾检查(creation_card_check,12-07):这一轮装载了 forsion-creations、回复里却没有桌面认得的
 * ```forsion-creation 代码块 → 收尾前补催一次(和 plan_submit_check / visual_delivery_check / action_delivery_check 同一种做法)。
 *
 * 为什么:12-06、12-07 两天 303 次真模型台架里,「请用户点下面的按钮、回复里却没有代码块」34 次全在
 * 「本轮刚装载 forsion-creations、再写一小段请点收尾」这种经过里;当轮没装载的 44 次一次都没完全漏写。
 * 改技能文字试过两次都量不出效果(定位见仓根 harness-runs/2026-12-07/作品卡漏卡定位汇总.md)。
 *
 * 触发只看事实、不看措辞:本轮调过 use_skill 装载 forsion-creations + 整条终稿里没有桌面会渲染的作品卡 + 工作目录
 * 不在造物项目里。认卡和桌面用同一份解析(contracts/chatFences.ts 的 splitSuggestions)。
 * 补催之后那一发(followUpOutcome):带了卡 → 照常并进终稿;没带卡(模型说「不是在提议」或别的)→ 那一发的正文丢掉,
 * 用户只看到原来那条回复,不会多出一句「我没有在提议」。认没认上按拼进终稿之后的整段判(桌面看到的就是整段):
 * 原回复停在没收口的围栏里时先补一行收口,不然补上的卡会被吞进那个围栏。
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { splitSuggestions, unclosedFence } from '../contracts/chatFences.js';

export const CREATION_CARD_CHECK =
  '<creation_card_check>\nYou loaded the forsion-creations skill in this turn, but your reply above has no forsion-creation block, so the user sees no button to click. ' +
  'If that reply asks the user to create or add a creation (for example "click the button below"), reply now with only the block: the ```forsion-creation line, `name: <short name>` (plus `path:` if it applies) and the closing ``` — no other words before or after it. ' +
  'If you are not proposing a creation, end your turn without writing anything.\n</creation_card_check>';

/** 本轮装载过 forsion-creations(use_skill 的 skill_id:`local:forsion-creations`、不带前缀的名字或别的来源前缀)。 */
export function loadedCreationsSkill(calls: ReadonlyArray<{ function?: { name?: string; arguments?: string } } | null | undefined>): boolean {
  return calls.some((c) => {
    if (c?.function?.name !== 'use_skill') return false;
    try {
      const id = String(JSON.parse(c.function.arguments || '{}')?.skill_id ?? '').trim().toLowerCase();
      return /(?:^|[:/])forsion-creations$/.test(id);
    } catch { return false; }
  });
}

/** 正文里有没有桌面会渲染成作品卡的 forsion-creation 围栏(与 desktop chat2/suggest.ts 同一份解析)。 */
export function hasCreationCard(text: string): boolean {
  return splitSuggestions(String(text || ''), { kinds: ['creation'] }).creations.length > 0;
}

/** 摘掉认得出的作品卡之后还剩的字(补催那一发:除了代码块不该有别的)。 */
export function textBesideCreationCard(text: string): string {
  return splitSuggestions(String(text || ''), { kinds: ['creation'] }).text.trim();
}

/** 造物的身份文件(desktop/shared/products.ts PRODUCT_SIDECAR_PATHS 同序)。 */
const SIDECARS = ['.forsion-product.json', '.tangu/.forsion-product.json', '.forsion/.forsion-product.json'];

/** 工作目录已在造物项目里:托管根(~/Forsion/Project)下的某个产物里,或它 / 它的上级带造物身份文件。
 *  宿主侧登记才是真认定(desktop/electron/productTrust.ts);这里只用来「不催」,认多了顶多少催一次。 */
export function inCreationFolder(cwd: string | null | undefined, home: string = homedir()): boolean {
  if (!cwd || !isAbsolute(cwd)) return false;
  const dir = resolve(cwd);
  const root = resolve(join(home, 'Forsion', 'Project'));
  const rel = relative(root, dir);
  if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return true;
  const stop = resolve(home);
  let d = dir;
  for (let i = 0; i < 8; i++) {
    if (SIDECARS.some((s) => existsSync(join(d, s)))) return true;
    const up = dirname(d);
    if (up === d || d === stop) break;
    d = up;
  }
  return false;
}

export interface CreationCardGate {
  /** 本 run 调过的工具 */
  calls: ReadonlyArray<{ function?: { name?: string; arguments?: string } } | null | undefined>;
  /** 到此为止的整条终稿(本 run 各段正文) */
  finalContent: string;
  cwd: string | null | undefined;
  /** 通道会话(纯文本,技能本身就说别写卡),绑定状态不明也算 */
  channel: boolean;
  planMode: boolean;
  /** 引擎在后台起的 run(Muse 周期、自动化草稿等):没人看着点按钮 */
  background: boolean;
  /** Muse(含和 Muse 聊天)与自动化来源的 run */
  muse: boolean;
  automation: boolean;
  /** 委派出去的子代理会话 */
  delegated: boolean;
  /** 下一发还有余量:不是最后一轮、也不是倒数第二轮(收尾轮不给工具,检查这里也不该占它) */
  roomForFollowUp: boolean;
  home?: string;
}

/** 该不该补催。排除项逐条见 CreationCardGate;只催一次由调用方记。 */
export function creationCardNudgeNeeded(g: CreationCardGate): boolean {
  if (g.channel || g.planMode || g.background || g.muse || g.automation || g.delegated || !g.roomForFollowUp) return false;
  if (!loadedCreationsSkill(g.calls)) return false;
  if (hasCreationCard(g.finalContent)) return false;
  return !inCreationFolder(g.cwd, g.home);
}

/** 和 agentLoop appendFinal 同一种拼法(无续写黏合时):两段之间空一行。 */
const joinFinal = (prior: string, next: string): string => (prior.trim() ? `${prior.trimEnd()}\n\n${next.trim()}` : next.trim());

export interface FollowUpOutcome {
  /** 并进终稿(false = 整段丢掉) */
  keep: boolean;
  /** 拼进终稿之后桌面认得出这张卡 */
  added: boolean;
  /** 补上的那段除了代码块还有多少字 */
  extraChars: number;
  /** 原回复停在没收口的围栏里,先补了一行收口 */
  closedFence: boolean;
  /** 要并进终稿的那段(keep 为 false 时是 '') */
  text: string;
}

/** 补催之后那一发怎么并进终稿:拼上之后桌面认得出卡 → 留下;认不出(没带卡、写坏了)→ 丢掉那一发的正文
 *  (用户不会看到「我没有在提议」)。prior = 到这一发为止的终稿。 */
export function followUpOutcome(prior: string, content: string): FollowUpOutcome {
  const raw = String(content || '');
  const none: FollowUpOutcome = { keep: false, added: false, extraChars: 0, closedFence: false, text: '' };
  const probe = splitSuggestions(raw, { kinds: ['creation'] }).creations[0];
  if (!probe) return none;
  const closer = unclosedFence(prior);
  const text = closer ? `${closer}\n\n${raw.trim()}` : raw;
  // 拼上之后桌面渲染的得是补上的这张:补收口可能把原回复里一张没写完的卡激活,一条消息又只渲染一张 → 那就不修,丢掉(Codex 12-07)
  const shown = splitSuggestions(joinFinal(prior, text), { kinds: ['creation'] }).creations;
  if (!shown.some((c) => c.name === probe.name && (c.path || '') === (probe.path || ''))) return none;
  return { keep: true, added: true, extraChars: textBesideCreationCard(raw).length, closedFence: !!closer, text };
}
