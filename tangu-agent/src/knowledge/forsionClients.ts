/**
 * 三端(桌面 App / 网页版 / 安卓 App)各有什么、没有什么 —— forsion_guide「This client」一节的唯一真源(12-18,仓谷查用户文档第 2 期)。
 *
 * 客户端从哪来:ToolContext.client(`<desktop|web|mobile|cli|tui>/<版本>`)。前端 desktop/frontend/src/services/agentRunService.ts
 * currentClientId() = platform.ts currentPlatform() + 版本,随 POST /agent/runs 的 `client` 上报;routes/runs.ts normalizeClientTag
 * 过白名单落 input.client,services/agentLoop.ts 放进工具上下文。网页 / 手机跑在云端 Worker 的同一套引擎上,带的是 web/… / mobile/…。
 * 认不出就当「不知道」,不输出这一节、不缺省成桌面:
 *   - 没有 tag(CLI / 通道 / Muse / 自动化 / 子代理);
 *   - desktop/… 但是远程来源(ctx.remote:设备页在别处的浏览器里也自报 desktop/…,见 routes/runs.ts 远程来源那段)。
 *
 * 每条都要有出处(文档页或代码里的平台判断),拿不准的不写。界面入口照文档原文,没有英文原文的只写中文。
 */
export type ClientKind = 'desktop' | 'web' | 'mobile';

export function clientKindOf(tag: string | undefined, remote: unknown): ClientKind | undefined {
  const m = /^(desktop|web|mobile)\//.exec(tag || '');
  if (!m) return undefined;
  if (m[1] === 'desktop' && remote) return undefined;
  return m[1] as ClientKind;
}

interface ClientFeature {
  /** 给模型看的英文名(中文界面名照原文附在后面)。 */
  name: string;
  /** 在哪些端有;partial = 有但不全。 */
  on: Partial<Record<ClientKind, true | 'partial'>>;
  /** 出处:文档页:行 或 代码位置。只给维护者看,不进提示词。 */
  source: string;
}

export const CLIENT_FEATURES: readonly ClientFeature[] = [
  {
    name: 'Mini Panel (the floating Mini window, ⌘/Ctrl+Shift+M)',
    on: { desktop: true },
    source: 'docs/spaces/mini-panel.md:3「桌面悬浮面板」;Mini 是 Electron 窗口(desktop/electron/main.ts、miniDockMotion.ts),web/src/webShim.ts、mobile/src/mobileShim.ts 都没有',
  },
  {
    name: 'local note vaults on this computer (本地笔记库)',
    on: { desktop: true },
    source: 'docs/reference/web-and-mobile.md:72',
  },
  {
    name: 'the built-in terminal, Computer Use and local file tools (内置终端 / Computer Use / 本地文件工具)',
    on: { desktop: true },
    source: 'docs/reference/web-and-mobile.md:73',
  },
  {
    name: 'automations, the inbox and Muse watching tasks (自动化 / 收件箱 / Muse 盯任务)',
    on: { desktop: true, web: 'partial', mobile: 'partial' },
    source: 'docs/reference/web-and-mobile.md:74',
  },
  {
    name: 'letting Tangu operate the phone: open apps, navigate, set alarms, draft messages (允许 Tangu 操作这台手机; off by default, turned on in 设置 → 高级 → 实验功能)',
    on: { mobile: true },
    source: 'docs/reference/web-and-mobile.md:49、:75(仅 Android)',
  },
];

const CLIENT_NAME: Record<ClientKind, string> = {
  desktop: 'the Forsion desktop app',
  web: 'Forsion Web, the browser version (网页版)',
  mobile: 'the Forsion Android app',
};

const WHERE: Record<ClientKind, string> = { desktop: 'desktop app', web: 'Web', mobile: 'Android app' };

/** 移动端的界面位置(docs/reference/web-and-mobile.md:23-35):入口和桌面不一样的几处。 */
const MOBILE_LAYOUT = 'On the phone the layout differs from the desktop: the top bar has the side-panel toggles, the tab button and the ⋯ menu (tap the avatar there for the account menu); the Space switcher, the account card and Settings are at the bottom of the left panel.';

/** forsion_guide 的「This client」一节;认不出客户端时返回空串(不输出)。 */
export function clientSection(kind: ClientKind | undefined): string {
  if (!kind) return '';
  const missing: string[] = [];
  const partial: string[] = [];
  const own: string[] = [];
  for (const f of CLIENT_FEATURES) {
    const here = f.on[kind];
    const elsewhere = (Object.keys(f.on) as ClientKind[]).filter((k) => k !== kind && f.on[k]);
    if (!here) missing.push(`${f.name}: only in the ${elsewhere.map((k) => WHERE[k]).join(' / ')}`);
    else if (here === 'partial') partial.push(f.name);
    else if (elsewhere.length === 0 && kind !== 'desktop') own.push(f.name);
  }
  const lines = [
    '## This client',
    `- The user is talking to you from ${CLIENT_NAME[kind]}.${kind === 'desktop' ? '' : ' It runs in cloud mode: chat, agents, memory and the cloud note vault work here; anything that touches the user\'s computer is only in the desktop app.'}`,
    ...(missing.length ? [`- Not on this client: ${missing.join('; ')}.`] : []),
    ...(partial.length ? [`- Only partly on this client: ${partial.join('; ')}.`] : []),
    ...(own.length ? [`- Only on this client: ${own.join('; ')}.`] : []),
    ...(kind === 'mobile' ? [`- ${MOBILE_LAYOUT}`] : []),
    '- Before you give any menu path, button or shortcut, check the feature against this section. If it is not on this client, say so first and plainly (for example "Mini Panel is only in the Forsion desktop app"), and do not walk the user through it as if it were here; you may then say where it is available. Menu paths elsewhere in this guide and in the docs describe the desktop app unless they say otherwise.',
  ];
  return lines.join('\n');
}
