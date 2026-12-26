/**
 * 插件界面的宿主动效:data-motion="list" / "shake"、ctx.ui.slideFrom、减少动态效果时去掉延迟。
 *
 * 无头浏览器里放真的 base.css 和真的 pluginMotion.ts / pluginSurfaces.ts,在 100% 和 110% 界面缩放下量。
 * 数值按时间点把动画定住再量(currentTime),不受机器快慢影响;「减少动态效果」和「放完摘掉属性」看真的时间。
 *
 * 跑:npm run check:pluginmotion;负对照(每一条去掉一处实现,都必须变红):npm run check:pluginmotion -- --neg
 */
const fs = require('fs')
const path = require('path')
const esbuild = require('esbuild')
const { chromium } = require('playwright-core')

const DESKTOP = path.resolve(__dirname, '..')
const SRC = path.join(DESKTOP, 'frontend/src')
const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
const CSS = read(path.join(SRC, 'styles/base.css'))
const PARTS = ['engine/skeleton.css', 'components/uploadProgress.css'].map((f) => read(path.join(DESKTOP, '../lcl', f))).join('\n') // 靠延迟防闪的宿主零件

function bundle(patch = (s) => s) {
  return esbuild.buildSync({
    stdin: { contents: `export { slideFrom } from './pluginMotion'; export { markPluginSurface } from './pluginSurfaces'`, resolveDir: path.join(SRC, 'amadeus/plugins'), loader: 'ts' },
    bundle: true, format: 'iife', globalName: 'host', write: false, alias: { '@lcl': path.resolve(DESKTOP, '../lcl') },
  }).outputFiles.map((f) => patch(f.text))[0]
}

function boot() {
  const view = document.getElementById('view')
  host.markPluginSurface(view, 'test')
  const frame = () => new Promise(requestAnimationFrame)
  window.t = {
    view, frame,
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    rows: (n, attr = '') => `<div class="list" ${attr}>${Array.from({ length: n }, (_, i) => `<div class="row">${i}</div>`).join('')}</div>`,
    anims: (el) => el.getAnimations().filter((a) => !(a instanceof CSSTransition)).map((a) => a.animationName || 'slide'),
    // 定在 ms 这一刻,量元素离原位多远(元素自己的像素)和透明度
    at(el, ms) {
      const z = el.currentCSSZoom || 1, all = el.getAnimations()
      const home = () => { all.forEach((a) => { a.pause(); a.currentTime = 1e5 }); const r = el.getBoundingClientRect(); return [r.left, r.top] }
      const [x, y] = home()
      all.forEach((a) => { a.currentTime = ms })
      const r = el.getBoundingClientRect()
      return { x: +((r.left - x) / z).toFixed(2), y: +((r.top - y) / z).toFixed(2), o: +(+getComputedStyle(el).opacity).toFixed(3) }
    },
  }
}

async function suite(browser, { css = CSS, js = bundle() } = {}) {
  const fails = []
  let count = 0
  const eq = (name, got, want) => { count++; const g = JSON.stringify(got), w = JSON.stringify(want); if (g !== w) fails.push(`${name}\n      量到 ${g}\n      应为 ${w}`) }
  const near = (name, got, want, tol = 0.15) => { count++; if (!(Math.abs(got - want) <= tol)) fails.push(`${name}:量到 ${got},应为 ${want}`) }
  const open = async ({ zoom = 1, reduced = false, fade = false } = {}) => {
    const page = await browser.newPage({ viewport: { width: 900, height: 700 }, reducedMotion: reduced ? 'reduce' : 'no-preference' })
    await page.setContent('<!doctype html><body><div id="view" style="height:600px;overflow:auto"></div></body>')
    await page.addStyleTag({ content: css })
    await page.addStyleTag({ content: PARTS })
    await page.addStyleTag({ content: '.row{height:20px;width:200px} .own{animation:none} .late{animation:ui-fade-in .15s .3s backwards} .kept{animation:ui-fade-in .15s .3s backwards;animation-delay:.3s !important}' })
    await page.addScriptTag({ content: js })
    await page.evaluate(({ zoom, fade }) => { document.body.style.zoom = String(zoom); if (fade) document.documentElement.dataset.motionFade = 'on' }, { zoom, fade })
    await page.evaluate(boot)
    return page
  }

  for (const zoom of [1, 1.1]) {
    const page = await open({ zoom }), z = `${Math.round(zoom * 100)}%`
    const list = await page.evaluate(() => {
      t.view.innerHTML = t.rows(8, 'data-motion="list"')
      const rows = [...t.view.querySelectorAll('.row')]
      return { delays: rows.map((r) => r.getAnimations()[0]?.effect.getTiming().delay).map((v) => +v?.toFixed(3)), ends: rows.map((r) => Math.round(Number(r.getAnimations()[0]?.effect.getComputedTiming().endTime))), first: t.at(rows[0], 0), third: t.at(rows[2], 49), last: t.at(rows[7], 250) }
    })
    eq(`${z} 列表:每行晚 25ms,第 5 行往后同时`, list.delays, [0, 25, 50, 75, 100, 100, 100, 100])
    eq(`${z} 列表:每行放 150ms,250ms 全部停下`, list.ends, [150, 175, 200, 225, 250, 250, 250, 250])
    near(`${z} 列表:从下方 8px 上来`, list.first.y, 8); eq(`${z} 列表:从透明开始`, list.first.o, 0)
    eq(`${z} 列表:没轮到的行还看不见`, list.third.o, 0)
    eq(`${z} 列表:最后停在原位`, list.last, { x: 0, y: 0, o: 1 })

    const shake = await page.evaluate(() => {
      t.view.innerHTML = '<div class="row" data-motion="shake" style="transform:translateY(30px)">x</div>'
      const el = t.view.firstChild, d = el.getAnimations()[0]?.effect.getTiming().duration
      return { d, top: Math.round((el.getBoundingClientRect().top - t.view.getBoundingClientRect().top) / (el.currentCSSZoom || 1)), a: t.at(el, 60), b: t.at(el, 180), end: t.at(el, 240) }
    })
    near(`${z} 晃动:240ms`, shake.d ?? 0, 240, 0.01)
    near(`${z} 晃动:先左 4px`, shake.a.x, -4); near(`${z} 晃动:再右 4px`, shake.b.x, 4); near(`${z} 晃动:回到原位`, shake.end.x, 0)
    near(`${z} 晃动:元素自己的 transform 还在`, shake.top, 30)

    const slide = await page.evaluate(async () => {
      const at = (x, y) => { t.view.innerHTML = `<div class="row word" style="position:absolute;left:${x}px;top:${y}px">w</div>`; return t.view.firstChild }
      const was = at(40, 50).getBoundingClientRect(), el = at(240, 170)
      host.slideFrom(el, was)
      const [a] = el.getAnimations(); a?.pause(); if (a) a.currentTime = 0
      const r = el.getBoundingClientRect(), out = { gap: [r.left - was.left, r.top - was.top].map((v) => +v.toFixed(1)), d: a?.effect.getTiming().duration }
      if (a) a.currentTime = 100
      const mid = el.getBoundingClientRect(); el.style.left = '440px'
      host.slideFrom(el, mid) // 滑到一半又挪:从走到的地方接着走
      const [b, ...more] = el.getAnimations(); b?.pause(); if (b) b.currentTime = 0
      const r2 = el.getBoundingClientRect()
      out.again = [r2.left - mid.left, r2.top - mid.top].map((v) => +v.toFixed(1)); out.more = more.length
      a?.cancel(); b?.cancel()
      host.slideFrom(el, el.getBoundingClientRect()); host.slideFrom(el, undefined); host.slideFrom(null, was)
      out.none = el.getAnimations().length
      return out
    })
    eq(`${z} 换位置:第一帧就在旧位置`, slide.gap, [0, 0]); eq(`${z} 换位置:250ms`, slide.d, 250)
    eq(`${z} 换位置:滑到一半又挪,从半路接着走`, [slide.again, slide.more], [[0, 0], 0])
    eq(`${z} 换位置:没挪动、没有旧位置就不动`, slide.none, 0)
    await page.close()
  }

  const page = await open()
  const mix = await page.evaluate(async () => {
    const out = {}
    t.view.innerHTML = t.rows(3, 'data-motion="list"')
    const row = t.view.querySelectorAll('.row')[1], first = row.getAnimations()[0]
    row.dataset.motion = 'shake'
    out.both = t.anims(row); out.kept = row.getAnimations()[0] === first
    const hold = t.at(row, 60); out.x = hold.x; out.y = hold.y > 0
    t.view.innerHTML = '<div class="row" data-motion="enter shake">x</div>'; out.enter = t.anims(t.view.firstChild)
    t.view.innerHTML = '<div data-motion="list"><div class="row own">x</div></div>'; out.own = t.anims(t.view.querySelector('.own'))
    t.view.innerHTML = '<div data-motion="list"><i></i><div><div data-motion="list"><b class="row">x</b></div></div></div>'
    out.nested = t.view.querySelector('b').getAnimations()[0]?.effect.getTiming().delay
    return out
  })
  eq('还在进场就晃:两条同时在,进场没重来', [mix.both, mix.kept], [['ui-list-in', 'ui-shake'], true])
  eq('还在进场就晃:位移和晃动互不覆盖', [mix.x, mix.y], [-4, true])
  eq('enter shake 写在一起:两条都在', mix.enter, ['ui-enter', 'ui-shake'])
  eq('插件自己写的 animation 盖过宿主', mix.own, [])
  eq('列表套列表:里层不继承外层的延迟', mix.nested, 0)

  const once = await page.evaluate(async () => {
    const out = {}
    // 换页后又画了一遍同一页:属性只在刚发生的那次写
    const draw = (just) => { t.view.innerHTML = t.rows(5, just ? 'data-motion="list"' : ''); return [...t.view.querySelectorAll('.row')].flatMap(t.anims).length }
    out.redraw = [draw(true), draw(false)]
    // 容器一直留着、只重画里面:放完宿主把属性摘掉,之后随便怎么重画都不动
    t.view.innerHTML = t.rows(5, 'data-motion="list enterish"'); await t.wait(150)
    const box = t.view.firstChild; out.early = box.dataset.motion
    await t.wait(300); out.done = box.dataset.motion
    box.innerHTML = '<div class="row">1</div>'; out.after = t.anims(box.firstChild)
    // 晃完摘掉:同一个节点第二次答错还能晃;藏起来再显示不重放
    t.view.innerHTML = '<div class="row" data-motion="shake">x</div>'; const el = t.view.firstChild
    await t.wait(400); out.shaken = el.hasAttribute('data-motion')
    el.dataset.motion = 'shake'; out.again = t.anims(el); await t.wait(60)
    t.view.style.display = 'none'; await t.frame(); await t.frame(); t.view.style.display = ''; out.shown = t.anims(el)
    // 晃到一半又答错:插件自己摘了再挂,取消事件不能把新挂的摘掉
    el.dataset.motion = 'shake'; await t.wait(60); delete el.dataset.motion; void el.offsetWidth; el.dataset.motion = 'shake'; await t.wait(60); out.restart = t.anims(el)
    return out
  })
  eq('重画同一状态不重放', once.redraw, [5, 0])
  eq('列表:最后一行停下才摘掉 list,别的值留着', [once.early, once.done], ['list enterish', 'enterish'])
  eq('列表:摘掉以后往里加东西不动', once.after, [])
  eq('晃动:放完摘掉,同一个节点能再晃', [once.shaken, once.again], [false, ['ui-shake']])
  eq('晃到一半藏起来再显示:不重放', once.shown, [])
  eq('晃到一半重新挂:接着放新的一次', once.restart, ['ui-shake'])
  await page.close()

  for (const [name, opts] of [['减少动态效果', { reduced: true }], ['只淡入淡出', { fade: true }]]) {
    const p = await open(opts)
    const calm = await p.evaluate(async () => {
      const seen = (sel) => [...document.querySelectorAll(sel)].map((n) => +getComputedStyle(n).opacity)
      const out = {}, delay = (s, k = 'animationDelay') => getComputedStyle(t.view.querySelector(s))[k]
      t.view.innerHTML = t.rows(8, 'data-motion="list"') + '<div class="late">自己写的</div><div class="kept">防闪</div><div style="transition:opacity .2s .4s" class="tr"></div>'
        + '<div data-host-mount><div class="lcl-upring"></div><div class="late incard">插件交给宿主卡片的内容</div></div><div class="up" data-motion="list"><div class="lcl-upbar"></div><div class="sk"></div></div>'
      await t.frame(); await t.frame(); await t.frame()
      out.rows = seen('.row'); out.late = seen('.late')
      out.kept = delay('.kept'); out.host = [delay('.lcl-upring'), delay('.lcl-upbar'), delay('.sk')]; out.tr = delay('.tr', 'transitionDelay')
      const bare = document.body.appendChild(document.createElement('div')); bare.className = 'late'; out.outside = getComputedStyle(bare).animationDelay
      t.view.innerHTML = '<div class="row" data-motion="shake">x</div>'; await t.frame(); await t.frame(); out.shake = t.anims(t.view.firstChild)
      const was = { left: 300, top: 300 }; host.slideFrom(t.view.firstChild, was); out.slide = t.anims(t.view.firstChild)
      return out
    })
    eq(`${name}:每一行马上就在`, calm.rows, Array(8).fill(1))
    eq(`${name}:插件自己写的延迟也去掉`, [calm.late, calm.tr], [[1, 1], '0s'])
    eq(`${name}:插件写了 !important 的延迟留着`, calm.kept, '0.3s')
    eq(`${name}:宿主靠延迟防闪的零件不动(在卡片里、直接当列表的一行都算)`, calm.host, ['0.3s', '0.3s', opts.reduced ? '0s' : '0.15s'])
    eq(`${name}:插件界面之外的延迟不动`, calm.outside, '0.3s')
    eq(`${name}:不晃、不滑`, [calm.shake, calm.slide], [[], []])
    await p.close()
  }
  return { fails, count }
}

/** 每条去掉一处实现;名字 = 去掉了什么。 */
const drop = (css, re) => { const out = css.replace(re, ''); if (out === css) throw new Error(`负对照没找到要去掉的:${re}`); return out }
const swap = (from, to) => { const js = bundle((s) => s.split(from).join(to)); if (js === bundle()) throw new Error(`负对照没改到:${from}`); return js }
const NEG = {
  '去掉「减少动态效果时去延迟」': () => ({ css: CSS.replaceAll('animation-delay: 0s !important; transition-delay: 0s !important;', '') }),
  '不放过宿主靠延迟防闪的零件': () => ({ css: CSS.replaceAll(':not(.sk, .lcl-upring, .lcl-upbar, .lcl-up-late)', '') }),
  '去掉列表的错开': () => ({ css: drop(CSS, /:where\(\[data-motion~='list'\] > :nth-child\([^)]*\)\) \{[^}]*\}\n/g) }),
  '去掉列表动画': () => ({ css: drop(CSS, /@keyframes ui-list-in [^\n]*\n/) }),
  '去掉晃动': () => ({ css: drop(CSS, /@keyframes ui-shake [^\n]*\n/) }),
  '去掉「进场时晃动」的合写': () => ({ css: drop(CSS, /:where\(\[data-motion~='list'\] > \[data-motion~='shake'\]\) \{[^}]*\}\n/) }),
  '滑动不除界面缩放': () => ({ js: swap('.currentCSSZoom || 1', '.noZoom || 1') }),
  '放完不摘属性': () => ({ js: swap('el.addEventListener("animationend", over, true);', '').replace('el.addEventListener("animationcancel", over, true);', '') }),
}

;(async () => {
  const browser = await chromium.launch()
  let bad = 0
  try {
    const { fails, count } = await suite(browser)
    if (fails.length) { bad++; console.error(`✗ check:pluginmotion ${fails.length} / ${count} 项不对\n  · ${fails.join('\n  · ')}`) }
    else console.log(`✓ check:pluginmotion ${count} 项(100% / 110% 缩放、减少动态效果、只淡入淡出)`)
    if (process.argv.includes('--neg')) for (const [name, r] of await Promise.all(Object.entries(NEG).map(async ([name, make]) => [name, await suite(browser, make())]))) {
      if (!r.fails.length) bad++
      console.log(`${r.fails.length ? '✓ 会红' : '✗ 没红'} ${name}:${r.fails.length} 项 ${r.fails[0]?.split('\n')[0] ?? ''}`)
    }
  } finally { await browser.close() }
  process.exit(bad ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
