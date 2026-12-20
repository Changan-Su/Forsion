/// <reference types="vite/client" />
/**
 * 主题注册表:**设计语言(data-theme)× 主题色(data-skin)× 背景色(data-bg)× 明暗(data-mode)**。
 * - 语言 = 文件夹主题(themes/<id>/{theme.json,theme.css}),构建期 import.meta.glob 收集,只管 UI 结构(圆角/字体/阴影/布局)。
 *   bundle 语言按目录自动发现,磁盘语言在运行时合并。
 * - 主题色 / 背景色 = 纯颜色,见 theme/skins.css 的 [data-skin] / [data-bg] 两组块(cream/coral/teal/lavender/zhi/sage/ink/genesis2);
 *   两轴各有 custom,走内联 seed 变量。**两轴同 id = 拆轴前的整套配色**,故老用户默认观感不变。
 * 旧单轴 preset(lovable/echo/qbird/dreamer/custom)首启自动迁移到 (lang, skin);背景色缺省承接 skin。
 */
import type { ThemeManifest, ThemeEntry } from './manifest';
import { guardThemeCss, verifyGuardedCss } from './motionGuard';
import { productBrand } from '../buildProduct';
import { migrateRetiredLanguages } from './retiredLanguage';

export type { ThemeManifest, ThemeEntry, ThemePreview } from './manifest';

const manifestModules = import.meta.glob<ThemeManifest>('./themes/*/theme.json', {
  eager: true,
  import: 'default',
});

const cssUrlModules = import.meta.glob<string>('./themes/*/theme.css', {
  eager: true,
  query: '?url',
  import: 'default',
});

function folderIdFromPath(path: string): string {
  const parts = path.split('/');
  const idx = parts.findIndex((p) => p === 'themes');
  return idx >= 0 && parts[idx + 1] ? parts[idx + 1] : '';
}

function buildRegistry(): Record<string, ThemeEntry> {
  const result: Record<string, ThemeEntry> = {};
  for (const [path, manifest] of Object.entries(manifestModules)) {
    const id = folderIdFromPath(path);
    if (!id) continue;
    const cssUrl = cssUrlModules[path.replace(/theme\.json$/, 'theme.css')];
    if (!cssUrl) {
      console.warn(`[themes] language "${id}" is missing theme.css — skipping.`);
      continue;
    }
    result[id] = { manifest: { ...manifest, id }, cssUrl };
  }
  return result;
}

/** 语言注册表:bundle 项(import.meta.glob,themes/ 下的各内置语言)+ 运行时合并进来的磁盘主题。**可变**。 */
export const themeRegistry: Record<string, ThemeEntry> = buildRegistry();

/** 合并磁盘主题(来自 window.tangu.listThemes,manifest 为不可信用户文件);bundle 项(有 cssUrl)不可被覆盖。
 *  CSS 先过动效收口(motionGuard.ts):动效 token 的声明删掉、主题自己的关键帧与层名加前缀、@import 删掉;
 *  再让浏览器自己读一遍收口后的文本(verifyGuardedCss),还漏着东西 / 收口本身出错就整套样式不加载(关着失败),设置里说一句。 */
export function mergeDiskThemes(list: Array<{ id: string; manifest: Record<string, unknown>; css: string }>): void {
  for (const t of list) {
    const id = String((t.manifest?.id as string) || t.id || '').trim();
    if (!id) continue;
    const existing = themeRegistry[id];
    if (existing && existing.cssUrl) continue; // bundle 项(Genesis / Genesis 2.0 等)不可被磁盘覆盖
    let guarded: ReturnType<typeof guardThemeCss> | null = null;
    let leaks: string[];
    try {
      guarded = guardThemeCss(String(t.css ?? ''), id);
      leaks = verifyGuardedCss(guarded.css, id);
    } catch (e) {
      leaks = [`(guard: ${String(e).slice(0, 80)})`];
    }
    if (leaks.length) console.warn('[theme] motion guard rejected theme CSS', id, leaks.slice(0, 8));
    themeRegistry[id] = {
      manifest: { ...t.manifest, id } as unknown as ThemeManifest,
      cssText: leaks.length || !guarded ? '' : guarded.css,
      motionIgnored: guarded?.report.tokens ?? [],
      ...(leaks.length ? { cssRejected: true } : {}),
    };
  }
}

/** 清掉所有磁盘主题项(cssText),保留 bundle 项。重载前调用(配合 loader.removeInjectedThemeStyles)。 */
export function clearDiskThemes(): void {
  for (const id of Object.keys(themeRegistry)) {
    if (themeRegistry[id].cssText !== undefined) delete themeRegistry[id];
  }
}

/** 从没选过语言的人落在这里(12-12 起 Genesis 2.0;Genesis 仍是可选内置语言)。
 *  只看 forsion_theme_lang / 旧 preset 两个键:存着任何语言(含 lovable、磁盘主题)都照旧。 */
export const DEFAULT_LANG = 'genesis-2';
/** 存着的语言当下不可用(磁盘主题还没合并、被删、已退场、存储读不了)时的落点:bundle 基底 Genesis。
 *  ⚠️别并回 DEFAULT_LANG:读不到 / 暂时没有 ≠ 没选过,那样会把选过别的语言的人挪进他没选过的 Genesis 2.0;
 *  首屏 main.tsx 的 applyTheme 还会把这个落点存盘,磁盘主题再读失败就永久停在那。 */
export const FALLBACK_LANG = 'lovable';
export const DEFAULT_SKIN = 'cream';
/** 换到带配色的语言之前那份配色(languagePalette.ts 读写;缺省落进 Genesis 2.0 时这里先种一份经典配色)。 */
export const PALETTE_STASH_KEY = 'forsion_theme_palette_before_lang';
export const DEFAULT_SEED = '#8b7fd6';

/** 配色条目(纯颜色;CSS 在 theme/skins.css)。**同一张表供两根轴用**:主题色轴取 `accent`,背景色轴取 `bg`
 *  —— 它们本来就是同一套调色板被拆成的两半。swatch 仅供设置面板色卡预览。custom 用 seed 动态取色。 */
export interface SkinInfo {
  id: 'cream' | 'coral' | 'teal' | 'lavender' | 'zhi' | 'sage' | 'ink' | 'genesis2' | 'custom';
  /** 强调色(主题色轴的色卡点) */
  accent: string;
  /** 暗色下的强调色 */
  accentDark: string;
  /** 舞台底色(背景色轴的色卡点) */
  bg: string;
  /** 暗色下的舞台底色 */
  bgDark: string;
  /** 背景家族的完整色度种子；设置面板用它表达颜色身份，不能拿近白/近黑的最终表面代替。 */
  bgSeed: string;
}

/** bg/bgDark 必须与 skins.css 的 --bg 对齐；bgSeed 是生成/辨认背景家族的原色，不直接铺满页面。 */
const SKINS: SkinInfo[] = [
  // 10-17 色彩体系:陶土 / 暮紫 / 雾蓝 / 苔绿 四套按 OKLCH 重生成(值见 skins.css),id 沿用;顺序照方案页。
  { id: 'cream', accent: '#1c1c1c', accentDark: '#f8f7f6', bg: '#f8f7f6', bgDark: '#2a292b', bgSeed: '#9a8f84' },
  { id: 'ink', accent: '#2b2723', accentDark: '#ecebe7', bg: '#f7f6f3', bgDark: '#201f1d', bgSeed: '#3a332b' },
  // 12-11:Genesis 2.0 —— 暗色参考 Claude(主区最深、侧栏亮一档),浅色同经典;设计语言 genesis-2 选中时自动切过来。
  { id: 'genesis2', accent: '#1c1c1c', accentDark: '#f1f1f1', bg: '#f8f7f6', bgDark: '#1a1a1a', bgSeed: '#6f6c68' },
  { id: 'teal', accent: '#4d8794', accentDark: '#5fa3b2', bg: '#dff1ea', bgDark: '#272a2a', bgSeed: '#4d8794' },
  { id: 'sage', accent: '#638c6d', accentDark: '#93bd9d', bg: '#ecf3e9', bgDark: '#232723', bgSeed: '#638c6d' },
  { id: 'zhi', accent: '#5485b0', accentDark: '#8db6db', bg: '#eaf3f9', bgDark: '#21272c', bgSeed: '#5485b0' },
  { id: 'lavender', accent: '#8177af', accentDark: '#b1a9dd', bg: '#f1edf7', bgDark: '#26252b', bgSeed: '#8177af' },
  { id: 'coral', accent: '#b36c46', accentDark: '#dea182', bg: '#f6ede6', bgDark: '#2b2520', bgSeed: '#b36c46' },
  { id: 'custom', accent: DEFAULT_SEED, accentDark: DEFAULT_SEED, bg: '#f6f6f7', bgDark: '#1b1b1d', bgSeed: DEFAULT_SEED },
];

/** 强调色(--signal)内置色卡:[亮, 暗]。柔蓝 = 经典 / 墨色的缺省伴色,其余 = 各彩色配色主题色的 ink。
 *  强调色的存值:'' = 跟随主题色 / 这里的 id / '#rrggbb' 自定义(loader 按明暗过一遍可读性)。 */
export const SIGNALS: ReadonlyArray<{ id: string; light: string; dark: string }> = [
  { id: 'blue', light: '#2c5f9e', dark: '#8fb4e3' },
  { id: 'teal', light: '#38636d', dark: '#72b4c1' },
  { id: 'sage', light: '#466a50', dark: '#93bd9d' },
  { id: 'zhi', light: '#38648a', dark: '#8db6db' },
  { id: 'lavender', light: '#615889', dark: '#b1a9dd' },
  { id: 'coral', light: '#8c4e2c', dark: '#dea182' },
]

/** 色卡取当前明暗那一面 —— 暗色下拿浅色底当背景色卡会骗人。 */
export function skinSwatch(sk: SkinInfo, dark: boolean, axis: 'accent' | 'bg'): string {
  if (axis === 'accent') return dark ? sk.accentDark : sk.accent;
  return dark ? sk.bgDark : sk.bg;
}

/** 背景色点同时展示「完整种子色」和「当前明暗的真实舞台面」。
 *  主段负责可辨认，右下小段负责诚实预告落地结果；不再把六个近白/近黑点摆成同一种颜色。 */
export function backgroundSwatch(sk: SkinInfo, dark: boolean, seed = sk.bgSeed): string {
  return `linear-gradient(135deg, ${seed} 0 64%, ${skinSwatch(sk, dark, 'bg')} 64% 100%)`
}

/** 全部语言:缺省语言(Genesis 2.0)殿前、bundle 基底 Genesis 第二,其余按 id 字母序(含磁盘主题)。 */
export function listLanguages(): ThemeEntry[] {
  const rank = (id: string): number => (id === DEFAULT_LANG ? 0 : id === FALLBACK_LANG ? 1 : 2);
  return Object.values(themeRegistry).slice().sort((a, b) =>
    rank(a.manifest.id) - rank(b.manifest.id) || a.manifest.id.localeCompare(b.manifest.id));
}

export function getLanguage(id: string): ThemeEntry | null {
  return Object.hasOwn(themeRegistry, id) ? themeRegistry[id] : null;
}

export function hasLanguage(id: string): boolean {
  return Object.hasOwn(themeRegistry, id);
}

/** 全部配色(含 custom 殿后)。主题色轴与背景色轴共用这张表。 */
export function listSkins(): SkinInfo[] {
  return SKINS;
}

export function hasSkin(id: string): boolean {
  return SKINS.some((s) => s.id === id);
}

/** 内置语言自带的配色 id(manifest.palette;languagePalette.ts 的 languagePalette 是它的公开入口)。
 *  **只认 bundle 项**(有 cssUrl):磁盘 / 商店主题写了也当没写;不认识的 id 与 custom 一律当没写。 */
export function bundleLanguagePalette(lang: string): string | undefined {
  const entry = getLanguage(lang);
  if (!entry?.cssUrl) return undefined;
  const id = entry.manifest.palette;
  return typeof id === 'string' && id !== 'custom' && hasSkin(id) ? id : undefined;
}

/** 旧单轴 preset → 新 (lang, skin) 迁移表。 */
const PRESET_MIGRATION: Record<string, { lang: string; skin: string }> = {
  lovable: { lang: 'lovable', skin: 'cream' },
  echo: { lang: 'lovable', skin: 'coral' },
  qbird: { lang: 'lovable', skin: 'teal' },
  dreamer: { lang: 'soft', skin: 'lavender' },
  custom: { lang: 'lovable', skin: 'custom' },
};

function legacyPreset(): { lang: string; skin: string } | null {
  try {
    const raw = localStorage.getItem('forsion_theme_preset');
    if (raw && PRESET_MIGRATION[raw]) return PRESET_MIGRATION[raw];
  } catch { /* private mode */ }
  return null;
}

function fallbackLang(): string {
  if (hasLanguage(FALLBACK_LANG)) return FALLBACK_LANG;
  if (hasLanguage(DEFAULT_LANG)) return DEFAULT_LANG;
  return Object.keys(themeRegistry)[0] ?? FALLBACK_LANG;
}

/** 语言是否「从没选过」:forsion_theme_lang 没存(或空串)且没有旧 preset。读不了存储 = 不知道,按选过算。
 *  ⚠️applyTheme 每次启动都会把语言存盘,所以这只对全新的配置(首次启动)成立 —— 老用户哪怕一直用缺省也算选过。 */
export function isLanguageUnchosen(): boolean {
  migrateRetiredLanguages();
  try {
    // Completed profiles with missing keys still need the previous default for upgrade rollback.
    if (localStorage.getItem('forsion_theme_lang')) return false;
    if (localStorage.getItem('forsion_tangu_onboarding_done') !== null &&
        localStorage.getItem('forsion.onboarding.genesis2.v1') === null) return false;
  } catch { return false; }
  return !legacyPreset();
}

/** 启动解析语言:新键 forsion_theme_lang 优先(当下不可用 → 基底 Genesis)→ 旧 preset 迁移 → 缺省 Genesis 2.0。 */
export function resolveInitialLang(): string {
  migrateRetiredLanguages(); // 退役语言(genesis-glass)一次性换成接手的语言,须在读任何外观键之前
  let raw: string | null;
  try {
    raw = localStorage.getItem('forsion_theme_lang');
  } catch { return fallbackLang(); } // 读不了 ≠ 没选过
  if (raw) return hasLanguage(raw) ? raw : fallbackLang();
  const migrated = legacyPreset();
  if (migrated) return hasLanguage(migrated.lang) ? migrated.lang : fallbackLang(); // 旧 preset = 选过,不走缺省
  if (isLanguageUnchosen() && hasLanguage(DEFAULT_LANG)) return DEFAULT_LANG;
  return fallbackLang();
}

/** 启动解析配色:新键 forsion_theme_skin 优先 → 旧 preset 迁移 → 默认。 */
export function resolveInitialSkin(): string {
  migrateRetiredLanguages();
  let raw: string | null = null;
  try {
    raw = localStorage.getItem('forsion_theme_skin');
    // 旧 zhi 语言在拆轴前会把 cream 的整套颜色强制成蓝色。只迁默认位一次；语言退场后仍保留旧配色观感。
    // 其余用户明确选过的 coral/teal/lavender/custom 保留，让它们从此按真正的配色轴完整生效。
    if (localStorage.getItem('forsion_theme_lang') === 'zhi' && raw === 'cream'
      && localStorage.getItem('forsion_theme_zhi_skin_v1') !== '1') {
      localStorage.setItem('forsion_theme_skin', 'zhi');
      localStorage.setItem('forsion_theme_zhi_skin_v1', '1');
      return 'zhi';
    }
    if (raw && hasSkin(raw)) return raw;
  } catch { /* private mode */ }
  const migrated = legacyPreset();
  if (migrated && hasSkin(migrated.skin)) return migrated.skin;
  if (productBrand && raw === null) return productBrand.skin;
  // 语言也没选过(全新配置)→ 落进缺省语言自带的配色,和用户手动选 Genesis 2.0 一样;
  // 同时把经典配色种成「换语言前的配色」,之后换到 Genesis 时还原成经典,而不是带着 2.0 配色过去。
  // 存过配色的人(哪怕语言没存)照旧用自己的。
  const palette = !raw && isLanguageUnchosen() ? bundleLanguagePalette(DEFAULT_LANG) : undefined;
  if (palette) {
    try {
      if (localStorage.getItem(PALETTE_STASH_KEY) === null) {
        // 单独存过背景色的,还原时留着它(换回 Genesis 不该把用户自己选的背景盖成经典)
        const storedBg = localStorage.getItem('forsion_theme_bg');
        const bg = storedBg && hasSkin(storedBg) ? storedBg : DEFAULT_SKIN;
        localStorage.setItem(PALETTE_STASH_KEY, JSON.stringify({ skin: DEFAULT_SKIN, bg }));
      }
    } catch { /* private mode */ }
    return palette;
  }
  return DEFAULT_SKIN;
}

/** 启动解析背景色:新键 forsion_theme_bg 优先 → **回退到主题色 id**(= 拆轴前的整套配色,老用户观感不变)。 */
export function resolveInitialBg(): string {
  try {
    const raw = localStorage.getItem('forsion_theme_bg');
    if (raw && hasSkin(raw)) return raw;
    if (productBrand && raw === null && !legacyPreset()) {
      return productBrand.background;
    }
  } catch { /* private mode */ }
  return resolveInitialSkin();
}

/** 明暗偏好(用户可选 system=跟随系统);真源 forsion_theme_pref,回退老键 forsion_theme(纯明暗)。 */
export function resolveInitialModePref(): 'light' | 'dark' | 'system' {
  migrateRetiredLanguages();
  try {
    const p = localStorage.getItem('forsion_theme_pref');
    if (p === 'light' || p === 'dark' || p === 'system') return p;
    const legacy = localStorage.getItem('forsion_theme'); // 老用户显式明暗,平滑迁移为等价偏好
    if (legacy === 'light' || legacy === 'dark') return legacy;
  } catch { /* private mode */ }
  return 'light';
}

/** system 偏好解析为当前系统明暗;非浏览器环境兜底 light。 */
export function systemMode(): 'light' | 'dark' {
  try { return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; }
  catch { return 'light'; }
}

/** 用户偏好解析后的明暗(偏好=system 时取系统值)。不含主题强制。 */
export function resolveInitialMode(): 'light' | 'dark' {
  const pref = resolveInitialModePref();
  return pref === 'system' ? systemMode() : pref;
}

/**
 * 首屏**落地**明暗:forced_scheme(上次会话锁定主题的强制值)> 用户偏好 > 老键。
 * bootstrap 与 store 初始 mode 都用它 —— 否则会先按用户偏好(忽略强制)渲染一帧,
 * 待磁盘 manifest 异步合并后才被 initThemes 纠回强制值 → 慢盘下可见闪(codex High-1)。
 * 与 index.html 首屏脚本同一优先级,保持一致。
 */
export function resolveInitialEffectiveMode(): 'light' | 'dark' {
  migrateRetiredLanguages();
  try {
    const forced = localStorage.getItem('forsion_theme_forced_scheme');
    if (forced === 'light' || forced === 'dark') return forced;
    if (forced === 'system') return systemMode();
  } catch { /* private mode */ }
  return resolveInitialMode();
}

/** 主题 manifest 锁定的 colorScheme(校验后;磁盘 manifest 不可信)。store 与设置面板共用,避免各判各的。 */
export function forcedSchemeForLanguage(lang: string): 'light' | 'dark' | 'system' | undefined {
  const cs = getLanguage(lang)?.manifest.colorScheme;
  return cs === 'system' || cs === 'light' || cs === 'dark' ? cs : undefined;
}
