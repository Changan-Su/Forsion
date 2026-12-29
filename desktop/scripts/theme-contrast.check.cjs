/**
 * Genesis 主题色契约：设计语言 × 配色 × 明暗的正文、弱信息、强调色和关键按钮都必须可读。
 * 这不是像素快照；它在 Chromium 中让 CSS 真正层叠/解析，再按 WCAG 2.x 相对亮度量最终 computed color。
 *
 * 跑：npm run check:themecontrast
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { chromium } = require('playwright-core')

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  const dirs = fs.readdirSync(root).filter((d) => d.startsWith('chromium-')).sort().reverse()
  for (const d of dirs) {
    for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
      const executable = path.join(root, d, 'chrome-mac-arm64', app)
      if (fs.existsSync(executable)) return executable
    }
  }
  throw new Error('找不到 chromium，设 CHROMIUM_EXE 环境变量')
}

const SRC = path.join(__dirname, '../frontend/src')
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8')
const zhiCandidate = path.resolve(__dirname, '../../../Forsion-Instrumentality-Project/forsion-theme-zhi/theme.css')
const hasZhiCandidate = fs.existsSync(zhiCandidate)
const LANGS = ['genesis-2', 'soft', ...(hasZhiCandidate ? ['zhi'] : [])]
const SKINS = ['cream', 'coral', 'teal', 'lavender', 'zhi', 'sage', 'ink', 'genesis2']
const COLOR_TOKENS = [
  'bg', 'bg-card', 'bg-glass', 'sidebar-bg', 'sidebar-card-bg', 'text', 'text-light', 'text-muted', 'text-faint', 'text-ghost',
  'border', 'shadow', 'accent', 'accent-ink', 'accent-hover', 'accent-light', 'accent-rgb', 'on-accent',
  'on-accent-ink', 'action-fill', 'action-fill-hover', 'on-action', 'green', 'danger', 'on-danger', 'danger-light', 'warning', 'warning-light', 'overlay-subtle', 'overlay-light', 'overlay-medium',
  'overlay-strong', 'overlay-scrim', 'user-bg', 'tool-bg', 'tool-text', 'glow',
]

// Origin 故意最后放：它的裸 [data-mode] 是实际串色来源。Genesis host bridge 必须靠更精确的 scope 赢回来。
const CSS = [
  read('styles/base.css'),
  read('theme/skins.css'),
  ...LANGS.map((id) => id === 'zhi' ? fs.readFileSync(zhiCandidate, 'utf8') : read(`theme/themes/${id}/theme.css`)),
  read('views/chat2/chat2.css'),
  fs.readFileSync(path.join(__dirname, '../../lcl/engine/singleColumn.css'), 'utf8'),
  read('amadeus-host.css'),
  read('amadeus/styles.css'),
  read('amadeus/blocks/markdown/colorPalette.css'),
  read('components/syncSettings.css'),
  read('components/IntelligentUi.css'),
  read('components/pluginManagement.css'),
  read('components/chatFileReference.css'),
  read('components/MarketUpgrade.css'),
  read('views/chat2/composer2.css'),
  fs.readFileSync(path.join(__dirname, '../../mobile/src/browserChrome.css'), 'utf8'),
  read('components/imageMarkup.css'),
  read('views/chat2/orbits.css'),
  read('styles/sidebar2.css'),
  read('components/componentGallery.css'),
  read('views/homeDialog.css'),
  read('amadeus/theme/themes/origin/theme.css'),
].join('\n')

require('sucrase/register/ts')
const { customAccentVars, customBgVars } = require(path.join(SRC, 'theme/lcl/lovableData.ts'))

const CUSTOM_ACCENTS = [
  { label: 'custom:purple', seed: '#8b7fd6' },
  { label: 'custom:white', seed: '#ffffff' },
  { label: 'custom:black', seed: '#000000' },
  { label: 'custom:red', seed: '#ff0000' },
  { label: 'custom:lime', seed: '#00ff00' },
]
const CUSTOM_BACKGROUNDS = [
  { label: 'custom:black', seed: '#000000' },
  { label: 'custom:white', seed: '#ffffff' },
]

function rgbChannels(value) {
  const values = String(value).match(/[\d.]+/g)?.slice(0, 3).map(Number)
  if (!values || values.length !== 3) throw new Error(`无法解析颜色: ${value}`)
  return values.map((channel) => channel / 255)
}

function okLab(value) {
  const [r, g, blue] = rgbChannels(value).map((channel) => (
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  ))
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * blue)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * blue)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * blue)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

/** OKLab 欧氏距离 ×100；3 左右已明显超过并排色块的刚可辨差异。 */
function perceptualDistance(a, b) {
  const x = okLab(a)
  const y = okLab(b)
  return Math.hypot(...x.map((channel, index) => (channel - y[index]) * 100))
}

function perceptualChroma(value) {
  const [, a, b] = okLab(value)
  return Math.hypot(a, b) * 100
}

function perceptualLightness(value) {
  return okLab(value)[0] * 100
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
${CSS}
* { transition: none !important; animation: none !important; }
body { margin: 0; background: var(--bg); color: var(--text); }
.matrix { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; padding: 20px; }
.surface { min-height: 110px; padding: 14px; border: 1px solid var(--border); }
.surface-bg { background: var(--bg); }
.surface-card { background: var(--bg-card); }
.surface-sidebar { background: var(--sidebar-bg); }
.probe { display: block; font: 14px/1.5 sans-serif; }
.text { color: var(--text); } .text-light { color: var(--text-light); }
.text-muted { color: var(--text-muted); } .text-faint { color: var(--text-faint); }
.accent-ink { color: var(--accent-ink); } .green { color: var(--green); } .danger { color: var(--danger); }
.tool { margin-top: 8px; padding: 5px; background: var(--tool-bg); color: var(--tool-text); }
.buttons { display: flex; gap: 8px; align-items: center; padding: 0 20px 20px; }
.buttons > * { position: static !important; width: auto !important; min-width: 44px; min-height: 32px; }
.accent-hover-fill { background: var(--accent-hover); color: var(--on-accent); }
.danger-solid { background: var(--danger); color: var(--on-danger); }
.am-contract { margin: 0 20px 20px; padding: 10px; }
.am-contract .am-bg { background: var(--bg); color: var(--text); }
.am-contract .am-muted { color: var(--text-muted); }
.am-contract .am-primary { background: var(--primary); color: var(--on-primary); }
</style></head><body>
<main class="matrix">
  <section class="surface surface-bg"><span class="probe text">正文</span><span class="probe text-light">次要正文</span><span class="probe text-muted">辅助信息</span><span class="probe text-faint">弱信息</span><span class="probe accent-ink">强调文字</span><span class="probe green">成功</span><span class="probe danger">危险</span></section>
  <section class="surface surface-card"><button class="settings-switch" role="switch" aria-checked="false"><span></span></button><span class="probe text">正文</span><span class="probe text-light">次要正文</span><span class="probe text-muted">辅助信息</span><span class="probe text-faint">弱信息</span><span class="probe accent-ink">强调文字</span><span class="probe green">成功</span><span class="probe danger">危险</span><div class="tool">工具信息</div></section>
  <aside class="surface surface-sidebar"><span class="probe text">正文</span><span class="probe text-light">次要正文</span><span class="probe text-muted">辅助信息</span><span class="probe text-faint">弱信息</span><span class="probe accent-ink">强调文字</span><span class="probe green">成功</span><span class="probe danger">危险</span></aside>
</main>
<div class="buttons surface-card">
  <button class="t2-btn primary">主要操作</button><button class="accent-hover-fill">悬停填充</button><button class="danger-solid">危险操作</button><button class="t2-send">发送</button><button class="t2-voice-play">播放</button><button class="sc-size on">字号</button>
</div>
<div class="am-app tangu-lovable amx-pane am-contract" data-mode="light"><div class="am-bg">编辑器正文 <span class="am-muted">编辑器辅助</span>
  <div class="highlight-fg"><span data-hlc="red" style="color:#c62222">红</span><span data-hlc="orange" style="color:#d34f0b">橙</span><span data-hlc="yellow" style="color:#b67c04">黄</span><span data-hlc="green" style="color:#149343">绿</span><span data-hlc="teal" style="color:#0782a0">青</span><span data-hlc="blue" style="color:#2159d3">蓝</span><span data-hlc="purple" style="color:#842ed3">紫</span><span data-hlc="magenta" style="color:#941555">品红</span><span data-hlc="grey" style="color:#7a7a7a">灰</span></div>
  <div class="highlight-bg"><mark data-hl="red" style="background:#fed5d5">红</mark><mark data-hl="orange" style="background:#fedfbb">橙</mark><mark data-hl="yellow" style="background:#fef3a1">黄</mark><mark data-hl="green" style="background:#e1fab1">绿</mark><mark data-hl="teal" style="background:#adf8e9">青</mark><mark data-hl="blue" style="background:#cce2fe">蓝</mark><mark data-hl="purple" style="background:#edddff">紫</mark><mark data-hl="magenta" style="background:#ffcece">粉</mark><mark data-hl="grey" style="background:#eaecef">灰</mark></div>
  <div class="ProseMirror highlight-bg"><mark data-hl="accent" data-amx-bg="var(--amx-accent-fill)" style="background:var(--amx-accent-fill)">跟随强调色</mark></div>
</div><button class="am-primary">编辑器主操作</button></div>
<div class="surface-card"><button class="ssync-link">冲突详情</button><span class="ssync-tag">刚刚添加</span></div>
<div class="surface-sidebar"><button class="t2o-row active"><span class="t2o-super">Super</span></button></div>
<div class="surface-card"><div class="chat-file-lines"><div data-hit><span>12</span>const line = 12</div></div>
  <span class="mk-compat is-compatible">Compatible</span><span class="mk-compat is-version">Version</span>
  <div class="mk-card-eyeline"><span class="mk-compat is-compatible">Compatible</span></div>
</div>
<div class="bmc-chrome">
  <nav class="bmc-dock"><span class="bmc-track" style="--bmc-at:0;--bmc-count:3"></span>
    <button class="bmc-destination" aria-current="page"><span class="bmc-destination-icon"><svg></svg></span><span>Chats</span></button>
  </nav>
  <nav class="bmc-rail"><div class="bmc-rail-cells">
    <button class="bmc-destination" aria-current="page"><span class="bmc-destination-icon"><svg></svg></span><span>Chats</span></button>
  </div></nav>
</div>
<div class="t2c-card--phone"><span class="model-pill-wrap is-plan"><button class="composer-chip model-pill-btn is-max is-ultra"><span class="t2c-plan-dot"></span></button></span></div>
<div class="plugin-card"><span class="plugin-addon-badge plugin-addon-badge--warn">Warning</span></div>
<div class="forsion-image-viewer"><div class="imk"><span class="imk-badge">1</span></div></div>
<div class="surface-bg intelligent-ui">
  <div class="iui-checklist" data-mode="row" data-open>
    <div class="iui-list-head"><button type="button" class="iui-list-row" aria-expanded="true">Tasks</button></div>
    <div class="iui-list-body"><div><div class="iui-check-rows">
      <label><input type="checkbox"><span>Review notes</span></label>
    </div></div></div>
  </div>
  <div class="iui-choice"><label><input type="checkbox">Choice</label></div>
  <div class="iui-form"><select><option>Option</option></select></div>
  <div class="iui-chart-plot"><svg><polyline points="0,20 40,0" /></svg></div>
  <div class="iui-chart-track"><span class="iui-chart-bar"></span></div></div>
<div class="t2o"><div class="t2s-srow active"><i class="t2s-dot running"></i></div></div>
<div class="surface-sidebar"><span class="t2s-st wait">等你 2</span></div>
<div class="surface-card"><i class="signal-fill-probe" style="color:var(--signal-fill)"></i><span class="cm-effort"><i class="signal-fill-probe" style="color:var(--effort-fill-light)"></i></span>
  <div class="cm-effort"><span class="effort-ink" style="color:var(--effort-ink-fill)">Max</span><span class="effort-ink" style="color:var(--effort-ink-violet)">Max</span><span class="effort-ink" style="color:var(--effort-ink-rose)">Ultra</span><span class="effort-ink" style="color:var(--effort-ink-orange)">Ultra</span></div></div>
<div class="home-dialog"><button class="home-option" aria-pressed="true"><svg></svg></button></div>
<div class="lcl-gallery-preview" data-skin="sage" data-bg="sage"><button class="settings-switch active"><span></span></button></div>
<i class="plugin-addon-row--drop-after"></i>
</body></html>`

const COLOR_UTILS = `
function parseColor(value) {
  const s = String(value)
  // 10-17 色彩体系的色阶在 oklab 里混色,computed 值序列化成 oklab(L a b):通道不是 RGB,交给 canvas 换算成 sRGB 字节。
  if (/^okl/.test(s)) { const x = document.createElement('canvas').getContext('2d'); x.fillStyle = s; x.fillRect(0, 0, 1, 1); const d = x.getImageData(0, 0, 1, 1).data; return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 } }
  const values = s.match(/-?[\\d.]+/g) || []
  const scale = /^color\\(/.test(s) ? 255 : 1
  return { r: (+values[0] || 0) * scale, g: (+values[1] || 0) * scale, b: (+values[2] || 0) * scale, a: values.length > 3 ? +values[3] : 1 }
}
function composite(fg, bg) {
  const f = typeof fg === 'string' ? parseColor(fg) : fg
  const b = typeof bg === 'string' ? parseColor(bg) : bg
  return { r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 }
}
function luminance(c) {
  const channel = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b)
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
function surfaceUnder(el) {
  const layers = []
  for (let node = el; node; node = node.parentElement) {
    const color = parseColor(getComputedStyle(node).backgroundColor)
    if (color.a > 0.001) layers.push(color)
    if (color.a > 0.999) break
  }
  let result = layers.pop() || { r: 255, g: 255, b: 255, a: 1 }
  while (layers.length) result = composite(layers.pop(), result)
  return result
}
function textRatio(el) {
  const bg = surfaceUnder(el)
  return contrast(composite(getComputedStyle(el).color, bg), bg)
}
`

function pass(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  | ${detail}` : ''}`)
  return ok
}

function filesUnder(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) filesUnder(file, out)
    else if (/\.(css|tsx?|jsx?)$/.test(entry.name)) out.push(file)
  }
  return out
}

;(async () => {
  // 随包的语言(Genesis / Genesis 2.0 / Soft)都是纯结构语言,一个配色 token 都不声明;
  // Genesis 2.0 要自己的配色也只走 theme.json 的 palette,不进 CSS。
  const axisLeaks = []
  for (const lang of LANGS) {
    const source = (lang === 'zhi' ? fs.readFileSync(zhiCandidate, 'utf8') : read(`theme/themes/${lang}/theme.css`)).replace(/\/\*[\s\S]*?\*\//g, '')
    for (const token of COLOR_TOKENS) {
      if (new RegExp(`--${token.replace(/-/g, '\\-')}\\s*:`).test(source)) axisLeaks.push(`${lang}/--${token}`)
    }
  }
  const axisOk = pass('双轴纪律：结构语言不声明配色 token', axisLeaks.length === 0, axisLeaks.join(', '))

  // 颜色轴又拆成 主题色([data-skin]) × 背景色([data-bg]),两轴自由组合的**前提**是各管各的 token。
  // 一旦同一个 --var 两边都声明,后写的那块就会按源码顺序压过另一块 —— 组合出来的颜色随文件排版漂移,
  // 而且不会有任何东西变红(值仍然是合法颜色)。所以这条只能静态钉:两轴的键集必须不相交。
  const { paletteAxes } = require('./lib/palette-axes.cjs')
  const { keys, missing, overlap } = paletteAxes(read('theme/skins.css'), SKINS)
  const disjointOk = pass('配色轴完整且主题色与背景色的 token 集不相交',
    !missing.length && !overlap.length,
    [missing.length && '缺少 ' + missing.join(', '), overlap.length && '重复 ' + overlap.join(', '),
      '主题色 ' + keys.skin.size + ' 个 / 背景色 ' + keys.bg.size + ' 个'].filter(Boolean).join(' · '))

  // raw accent 是按钮填充色；文字/细线必须走 accent-ink。否则珊瑚、薰衣草、白色 custom 等会直接掉到 2–4:1。
  const rawForegrounds = []
  for (const file of filesUnder(SRC).concat(filesUnder(path.join(__dirname, '../../lcl')))) {
    const source = fs.readFileSync(file, 'utf8')
    const patterns = [
      /(?:^|[;{])\s*color\s*:\s*var\(--accent(?:-hover)?(?:,|\))/gm,
      /\bcolor\s*:\s*['"]var\(--accent(?:-hover)?(?:,|\))/gm,
    ]
    for (const pattern of patterns) {
      for (const match of source.matchAll(pattern)) {
        const line = source.slice(0, match.index).split('\n').length
        rawForegrounds.push(`${path.relative(path.join(__dirname, '..'), file)}:${line}`)
      }
    }
  }
  const semanticOk = pass('语义纪律：raw accent 不直接充当文字色', rawForegrounds.length === 0, rawForegrounds.join(', '))

  // raw accent 也不能给“带内容的实心面”上色；否则只能配黑字勉强过线，珊瑚/柔青/薰衣草都会像搭反。
  // 纯装饰点、进度条、下划线仍可使用 raw accent。
  const rawContentFills = []
  for (const file of filesUnder(SRC).concat(filesUnder(path.join(__dirname, '../../lcl'))).filter((p) => p.endsWith('.css'))) {
    const source = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const body = match[2]
      const rawFill = /background(?:-color)?\s*:\s*(?:linear-gradient\([^;]*?)?var\(--accent(?:\)|,)/.test(body)
      const contentInk = /color\s*:\s*var\(--(?:on-accent|on-primary|bg)(?:\)|,)/.test(body)
      if (rawFill && contentInk) {
        const line = source.slice(0, match.index).split('\n').length
        rawContentFills.push(`${path.relative(path.join(__dirname, '..'), file)}:${line}`)
      }
    }
  }
  const fillSemanticOk = pass('语义纪律：带内容的实心交互使用 action-fill 配对', rawContentFills.length === 0, rawContentFills.join(', '))

  const mismatchedSurfaceInks = []
  for (const file of filesUnder(SRC).concat(filesUnder(path.join(__dirname, '../../lcl'))).filter((p) => p.endsWith('.css'))) {
    const source = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const body = match[2]
      const primaryWhite = /background(?:-color)?\s*:\s*var\(--primary\)/.test(body) && /color\s*:\s*(?:#fff(?:fff)?|white)\b/i.test(body)
      const dangerWrong = /background(?:-color)?\s*:\s*var\(--danger(?:\)|,)/.test(body)
        && /color\s*:\s*(?:#fff(?:fff)?|white|var\(--(?:on-accent|on-primary)(?:\)|,))/i.test(body)
      if (primaryWhite || dangerWrong) {
        const line = source.slice(0, match.index).split('\n').length
        mismatchedSurfaceInks.push(`${path.relative(path.join(__dirname, '..'), file)}:${line}`)
      }
    }
  }
  const surfaceInkOk = pass('语义纪律：primary / danger 实心面使用各自配对前景', mismatchedSurfaceInks.length === 0, mismatchedSurfaceInks.join(', '))

  const themeCardSource = read('components/ThemeCard.tsx')
  const previewOk = pass('主题卡只预览结构，颜色跟随当前 skin',
    themeCardSource.includes("'--theme-preview-accent': 'var(--accent-ink)'")
      && !themeCardSource.includes('preview.background')
      && !themeCardSource.includes('preview.swatches'))

  const browser = await chromium.launch({ executablePath: findChromium() })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 960, height: 520 } })
  await page.setContent(PAGE)
  await page.addScriptTag({ content: COLOR_UTILS })

  // 浅色大面积表面可以直接表达色相，仍要求彼此明显可辨。
  // 暗色相反：大面积底必须回到同一组炭黑中性色，只留轻微色温；颜色身份由设置页完整种子色点表达。
  // 这里量最终 computed surface，避免再次为了“可辨”把整页推成棕、绿、紫、蓝色房间。
  const backgroundSamples = {}
  for (const mode of ['light', 'dark']) {
    backgroundSamples[mode] = {}
    for (const bg of SKINS) {
      backgroundSamples[mode][bg] = await page.evaluate(({ bg, mode }) => {
        const root = document.documentElement
        root.dataset.theme = 'genesis-2'
        root.dataset.skin = 'cream'
        root.dataset.bg = bg
        root.dataset.mode = mode
        root.classList.toggle('dark', mode === 'dark')
        root.style.cssText = ''
        return {
          bg: getComputedStyle(document.querySelector('.surface-bg')).backgroundColor,
          card: getComputedStyle(document.querySelector('.surface-card')).backgroundColor,
          sidebar: getComputedStyle(document.querySelector('.surface-sidebar')).backgroundColor,
        }
      }, { bg, mode })
    }
  }
  const backgroundAestheticFailures = []
  let closestLightBackgrounds = { distance: Infinity, id: '' }
  for (let i = 0; i < SKINS.length; i++) {
    for (let j = i + 1; j < SKINS.length; j++) {
      const a = SKINS[i]
      const b = SKINS[j]
      const distance = perceptualDistance(backgroundSamples.light[a].bg, backgroundSamples.light[b].bg)
      if (distance < closestLightBackgrounds.distance) closestLightBackgrounds = { distance, id: `${a}-${b}` }
      // 10-17 色彩体系:门槛 3 → 1.5。3 只能靠抬彩度凑(当年的珊瑚 / 晴蓝就是这么来的);低彩纸面靠色相分辨,1.5 已一眼可分。
      // 墨色(ink)的身份在暗色(10-03 用户定 d1),浅色刻意只比经典略暖,照旧豁免。
      // Genesis 2.0(genesis2,12-11 用户定)的浅色就是经典原样,身份只在暗色,同样豁免。
      const darkOnly = (id) => id === 'ink' || id === 'genesis2'
      if (distance < 1.5 && !(darkOnly(a) || darkOnly(b))) backgroundAestheticFailures.push(`light/${a}-${b} distance=${distance.toFixed(2)}`)
    }
  }
  let darkestMaxChroma = { value: 0, id: '' }
  for (const bg of SKINS) {
    const sample = backgroundSamples.dark[bg]
    for (const surface of ['bg', 'card', 'sidebar']) {
      const chroma = perceptualChroma(sample[surface])
      if (chroma > darkestMaxChroma.value) darkestMaxChroma = { value: chroma, id: `${bg}/${surface}` }
      if (chroma > 1.5) backgroundAestheticFailures.push(`dark/${bg}/${surface} chroma=${chroma.toFixed(2)}`)
    }
    const baseL = perceptualLightness(sample.bg)
    const cardLift = perceptualLightness(sample.card) - baseL
    const sidebarLift = perceptualLightness(sample.sidebar) - baseL
    // 10-03 用户定:墨色是更深的一档(L≈24),下限放到 22;侧栏可以比主区暗(经典 d3 / 墨色都是侧栏最深),只要求与主区拉开 1.5–5。
    // 12-11 用户定 Genesis 2.0(参考 Claude 桌面端,主区 #1a1a1a 最深、侧栏亮一档):主区 L≈21.7、卡片台阶 ≈7.2,
    // 下限 22 → 21、卡片台阶上限 7 → 7.5。卡片那档是方案 E 刻意比 Claude(#303030)收小后的值,再压就读不出卡。
    if (baseL < 21 || baseL > 30) backgroundAestheticFailures.push(`dark/${bg}/base L=${baseL.toFixed(2)}`)
    if (cardLift < 3 || cardLift > 7.5) backgroundAestheticFailures.push(`dark/${bg}/card lift=${cardLift.toFixed(2)}`)
    if (Math.abs(sidebarLift) < 1.5 || Math.abs(sidebarLift) > 5) backgroundAestheticFailures.push(`dark/${bg}/sidebar lift=${sidebarLift.toFixed(2)}`)
  }
  const backgroundAestheticOk = pass('背景观感：浅色可辨，暗色保持低彩度炭黑层级', backgroundAestheticFailures.length === 0,
    backgroundAestheticFailures.length ? backgroundAestheticFailures.join(' ; ')
      : `浅色最近 ${closestLightBackgrounds.distance.toFixed(2)} @ ${closestLightBackgrounds.id}；暗色最高 C ${darkestMaxChroma.value.toFixed(2)} @ ${darkestMaxChroma.id}`)

  const accentCombos = [
    ...SKINS.map((skin) => ({ skin, label: skin })),
    ...CUSTOM_ACCENTS.map((item) => ({ skin: 'custom', ...item })),
  ]
  const backgroundCombos = [
    ...SKINS.map((bg) => ({ bg, label: bg })),
    ...CUSTOM_BACKGROUNDS.map((item) => ({ bg: 'custom', ...item })),
  ]
  const failures = []
  let worst = { ratio: Infinity, id: '' }
  let worstSwitch = { ratio: Infinity, id: '' }

  for (const lang of LANGS) {
    for (const accentCombo of accentCombos) {
      for (const backgroundCombo of backgroundCombos) {
        for (const mode of ['light', 'dark']) {
          const dark = mode === 'dark'
          const inlineVars = {
            ...(accentCombo.seed ? customAccentVars(accentCombo.seed, dark) : {}),
            ...(backgroundCombo.seed ? customBgVars(backgroundCombo.seed, dark, true) : {}),
          }
          await page.evaluate(({ lang, skin, bg, mode, inlineVars }) => {
          const root = document.documentElement
          root.dataset.theme = lang
          root.dataset.skin = skin
          root.dataset.bg = bg
          root.dataset.mode = mode
          root.classList.toggle('dark', mode === 'dark')
          root.style.cssText = ''
          for (const [key, value] of Object.entries(inlineVars || {})) root.style.setProperty(key, value)
          document.querySelector('.am-app').dataset.mode = mode
          }, { lang, skin: accentCombo.skin, bg: backgroundCombo.bg, mode, inlineVars })

          const probes = await page.evaluate(() => {
          const out = []
          for (const surface of ['surface-bg', 'surface-card', 'surface-sidebar']) {
            for (const token of ['text', 'text-light', 'text-muted', 'text-faint', 'accent-ink', 'green', 'danger']) {
              const el = document.querySelector(`.${surface} .${token}`)
              out.push({ id: `${surface}/${token}`, ratio: textRatio(el) })
            }
          }
          out.push({ id: 'tool/tool-text', ratio: textRatio(document.querySelector('.tool')) })
          for (const selector of ['.ssync-link', '.ssync-tag', '.t2o-super', '.plugin-addon-badge--warn', '.imk-badge', '.chat-file-lines [data-hit] > span', '.mk-compat.is-compatible', '.mk-compat.is-version', '.mk-card-eyeline .mk-compat.is-compatible']) {
            out.push({ id: selector, ratio: textRatio(document.querySelector(selector)) })
          }
          for (const selector of ['.t2-btn.primary', '.accent-hover-fill', '.danger-solid', '.t2-send', '.t2-voice-play', '.sc-size.on', '.am-primary']) {
            out.push({ id: selector, ratio: textRatio(document.querySelector(selector)) })
          }
          for (const el of document.querySelectorAll('.highlight-fg [data-hlc], .highlight-bg [data-hl]')) {
            out.push({ id: `rich-text/${el.dataset.hlc || `mark-${el.dataset.hl}`}`, ratio: textRatio(el) })
          }
          // The dock paints its selected wash behind the button using a moving
          // pseudo-element. The rail uses the button's own background.
          for (const kind of ['dock', 'rail']) {
            const parent = document.querySelector('.bmc-' + kind)
            const button = parent.querySelector('[aria-current]')
            let paper = surfaceUnder(parent)
            if (kind === 'dock') {
              const track = getComputedStyle(parent.querySelector('.bmc-track'), '::after')
              paper = composite(getComputedStyle(parent, '::before').backgroundColor, paper)
              const wash = parseColor(track.backgroundColor)
              if (track.content === 'none' || !wash.a) out.push({ id: 'dock/missing-track', ratio: 0 })
              paper = composite(wash, paper)
            }
            paper = composite(getComputedStyle(button).backgroundColor, paper)
            for (const [part, selector, min] of [['icon', 'svg', 3], ['label', 'span:last-child', 4.5]]) {
              const fg = getComputedStyle(button.querySelector(selector)).color
              out.push({ id: kind + '/' + part, min, ratio: contrast(composite(fg, paper), paper) })
            }
          }
          // Max/Ultra effects travel behind the marker. Its opaque surround
          // must isolate the dot even at the brightest point of the streak.
          const dot = getComputedStyle(document.querySelector('.t2c-plan-dot'))
          const surround = parseColor(dot.borderTopColor)
          out.push({ id: 'phone/plan', min: 3, ratio: parseFloat(dot.borderTopWidth) >= 1 && surround.a === 1
            ? contrast(parseColor(dot.backgroundColor), surround) : 0 })
          // 12-18 观感方案 1F / 3E-1:会话行尾「等你」= 强调色实底上写卡片色的字;思考档位条的填充 = 强调色提亮一档,
          // 对卡面要看得出(≥ 1.3),也不能亮到发白(亮度封顶:相对亮度 ≤ 0.65 ≈ oklch L 0.86)
          out.push({ id: 't2s/wait-tag', ratio: textRatio(document.querySelector('.t2s-st.wait')) })
          const fillEl = document.querySelector('.signal-fill-probe')
          const fill = parseColor(getComputedStyle(fillEl).color)
          out.push({ id: 'effort/fill-vs-card', min: 1.3, ratio: contrast(fill, surfaceUnder(fillEl)) })
          // 封顶对实际画出来的每个色标都成立:填充本身 + 普通档轨道的浅起点
          document.querySelectorAll('.signal-fill-probe').forEach((el, i) => out.push({ id: `effort/fill-lightness-cap-${i}`, min: 1, ratio: luminance(parseColor(getComputedStyle(el).color)) <= 0.65 ? 1 : 0 }))
          // 档名渐变字(Max / Ultra)最弱的那个色标也要 ≥ 4.5(写字用 --effort-ink-*,浅色往正文色压过)
          document.querySelectorAll('.effort-ink').forEach((el, i) => out.push({ id: `effort/name-stop-${i}`, ratio: textRatio(el) }))
          const plot = document.querySelector('.iui-chart-plot polyline')
          const bar = document.querySelector('.iui-chart-bar')
          const paper = surfaceUnder(plot)
          out.push({ id: 'chart/line', min: 3, ratio: contrast(composite(getComputedStyle(plot).stroke, paper), paper) })
          out.push({ id: 'chart/bar', min: 3, ratio: contrast(surfaceUnder(bar), surfaceUnder(bar.parentElement)) })
          for (const selector of ['.iui-list-head .iui-list-row', '.iui-check-rows input', '.iui-choice input', '.iui-form select']) {
            const control = document.querySelector(selector)
            control.focus({ preventScroll: true })
            const ring = control.closest('.iui-choice label') || control
            const style = getComputedStyle(ring)
            const bg = surfaceUnder(ring.parentElement)
            out.push({ id: 'card/focus/' + selector, min: 3, ratio: control.matches(':focus-visible') && style.outlineWidth === '1px'
              ? contrast(composite(style.outlineColor, bg), bg) : 0 })
          }
          // 设置开关「关」(走查续五 5.1 A):轨道(文字色实底合成到卡面后)对卡面 ≥ 1.6、旋钮对轨道 ≥ 3(非文字 UI,WCAG 1.4.11);
          // 只钉暗色(浅色靠旋钮阴影成形,白旋钮对浅轨道本来到不了 3:1,不在本契约内)
          if (document.documentElement.dataset.mode === 'dark') {
            const knob = document.querySelector('.surface-card .settings-switch > span')
            out.push({ id: 'switch-off/track-vs-card', min: 1.6, ratio: contrast(surfaceUnder(knob.parentElement), surfaceUnder(knob.parentElement.parentElement)) })
            out.push({ id: 'switch-off/knob-vs-track', min: 3, ratio: contrast(surfaceUnder(knob), surfaceUnder(knob.parentElement)) })
          }

          // Amadeus 内层必须和 Genesis 根契约一致；否则数字可能都过 AA，却还是串成另一套配色。
          const colorOf = (selector) => getComputedStyle(document.querySelector(selector)).color
          const backgroundOf = (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor
          const rootText = colorOf('.surface-bg .text')
          const rootMuted = colorOf('.surface-bg .text-muted')
          const rootBg = backgroundOf('.surface-bg')
          return {
            out,
            bridge: {
              text: colorOf('.am-bg') === rootText,
              muted: colorOf('.am-muted') === rootMuted,
              bg: backgroundOf('.am-bg') === rootBg,
            },
          }
        })

          const prefix = `${lang}/${accentCombo.label}+${backgroundCombo.label}/${mode}`
          for (const probe of probes.out) {
            if (!probe.min && probe.ratio < worst.ratio) worst = { ratio: probe.ratio, id: `${prefix}/${probe.id}` }
            if (probe.id.startsWith('switch-off/') && probe.ratio < worstSwitch.ratio) worstSwitch = { ratio: probe.ratio, id: `${prefix}/${probe.id}` }
            if (!Number.isFinite(probe.ratio) || probe.ratio < (probe.min ?? 4.5)) failures.push(`${prefix}/${probe.id}=${probe.ratio.toFixed(2)}`)
          }
          for (const [key, ok] of Object.entries(probes.bridge)) {
            if (!ok) failures.push(`${prefix}/amadeus-${key}=串色`)
          }
        }
      }
    }
  }

  // Compare an embedded palette with the same palette as host. A monochrome
  // host must not donate its fallback blue (or its resolved shades) to sage.
  for (const mode of ['light', 'dark']) {
    // 第四个 = 很浅的自定义强调色(浅黄,经 customAccentVars 收敛后的值,同 loader.signalPick):提亮一档后不能过亮(12-18)
    for (const pick of ['', mode === 'dark' ? '#dea182' : '#8c4e2c', customAccentVars('#ff00ff', mode === 'dark')['--accent-ink'], customAccentVars('#fff3b0', mode === 'dark')['--accent-ink']]) {
      const errors = await page.evaluate(({ mode, pick }) => {
        const root = document.documentElement
        const preview = document.querySelector('.lcl-gallery-preview')
        root.style.cssText = ''
        for (const node of [root, preview]) {
          node.dataset.mode = mode
          node.classList.toggle('dark', mode === 'dark')
          node.style.setProperty('--signal-pick', pick || 'initial')
        }
        const shade = (el, token) => {
          const sample = el.appendChild(document.createElement('i'))
          sample.style.color = 'var(' + token + ')'
          const color = getComputedStyle(sample).color
          sample.remove()
          return color
        }
        root.dataset.skin = root.dataset.bg = 'sage'
        const mark = shade(document.body, '--signal-mark')
        const errors = []
        const ink = shade(document.body, '--accent-ink')
        if (getComputedStyle(document.querySelector('.t2s-srow'), '::before').backgroundColor !== ink ||
            getComputedStyle(document.querySelector('.t2s-dot')).backgroundColor !== ink) errors.push('Tangu indicator')
        if (getComputedStyle(document.querySelector('.t2c-plan-dot')).backgroundColor !== shade(document.body, '--signal')) errors.push('phone plan')
        if (getComputedStyle(document.querySelector('.home-option svg')).color !== mark) errors.push('home check')
        if (!getComputedStyle(document.querySelector('.plugin-addon-row--drop-after')).boxShadow.includes(shade(document.body, '--signal-line'))) errors.push('drop line')
        root.dataset.skin = root.dataset.bg = 'genesis2'
        if (getComputedStyle(preview.querySelector('.settings-switch')).backgroundColor !== mark) errors.push('preview switch')
        if (textRatio(document.querySelector('.imk-badge')) < 4.5) errors.push('markup')
        root.dataset.skin = root.dataset.bg = 'sage'
        if (textRatio(document.querySelector('.t2s-st.wait')) < 4.5) errors.push('wait tag')
        const fillEl = document.querySelector('.signal-fill-probe')
        const fill = parseColor(getComputedStyle(fillEl).color)
        if (luminance(fill) > 0.65 || contrast(fill, surfaceUnder(fillEl)) < 1.3) errors.push('effort fill ' + getComputedStyle(fillEl).color)
        return errors
      }, { mode, pick })
      for (const error of errors) failures.push(mode + '/' + (pick || 'follow') + '/' + error)
    }
  }
  await browser.close()
  const total = LANGS.length * accentCombos.length * backgroundCombos.length * 2
  const matrixOk = pass(`主题可读性矩阵：${total} 个语言×主题色×背景色×明暗组合`, failures.length === 0,
    failures.length ? failures.slice(0, 10).join(' ; ') + (failures.length > 10 ? ` …共 ${failures.length} 条` : '')
      : `最低 ${worst.ratio.toFixed(2)}:1 @ ${worst.id};暗色开关「关」最低 ${worstSwitch.ratio.toFixed(2)}:1 @ ${worstSwitch.id}`)
  process.exit(axisOk && disjointOk && semanticOk && fillSemanticOk && surfaceInkOk && previewOk && backgroundAestheticOk && matrixOk ? 0 : 1)
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
