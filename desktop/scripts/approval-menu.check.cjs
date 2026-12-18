/**
 * 模式胶囊 / 审批档位菜单的布局契约检查(真 Chromium 断言)。B2(12-18)起四档收进「审批 ›」二级面板。
 *
 * 契约:
 *  A 宽栏模式胶囊像 ModelPill 一样直接展开到 224px,与菜单等宽、右缘对齐、中格(字 + 审批小图标)居中。
 *  B 一级没有小标题;「审批」行单行高,右端是当前档名;行和行容器不定位(二级面板的包含块仍是菜单)。
 *  C 二级面板里每档名字下面一行说明:字号 / 颜色弱一级、可折行不截断;完全放行整档红字,说明仍是中性弱字。
 *  D 药丸收窄:字收掉,模式图标和审批小图标两颗留着(容器 ≤480 与 data-compact 两条规则)。
 *
 * 页面注入仓里真实的 base.css + composer2.css,不复制样式。落位(右 / 左 / 叠放)是 JS 算的,由 check:teamdesk 6h / 7b 在真窗口里钉。
 * 跑:npm run check:approval   (需 playwright-core 自装的 chromium;CHROMIUM_EXE 可覆盖)
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { chromium } = require('playwright-core')

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  const dirs = fs.readdirSync(root).filter((d) => d.startsWith('chromium-')).sort()
  for (const d of dirs.reverse()) {
    for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
      const p = path.join(root, d, 'chrome-mac-arm64', app)
      if (fs.existsSync(p)) return p
    }
  }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE 环境变量')
}

const results = []
function check(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

const BASE_CSS = fs.readFileSync(path.join(__dirname, '../frontend/src/styles/base.css'), 'utf8')
const CHATBOX_CSS = fs.readFileSync(path.join(__dirname, '../../lcl/components/chatBox.css'), 'utf8')
const COMPOSER_CSS = fs.readFileSync(path.join(__dirname, '../frontend/src/views/chat2/composer2.css'), 'utf8')

// 复刻 Composer2 / ApprovalModeItem 的真实结构与文案。
const ROWS = [
  { id: 'readonly', title: '询问我批准', desc: '改文件、跑命令前都先问我' },
  { id: 'auto-edit', title: '替我批准', desc: '工作区内可直接改文件,跑命令、写工作区外才问我', active: true },
  { id: 'full-auto', title: '完全放行', desc: '不受限地访问网络和你电脑上的任何文件', danger: true },
  { id: 'custom', title: '自定义（config.json）', desc: '按 config.json 的 approval 段（allow / ask / deny）判定' },
]
const ic = (n, cls = '', attr = '') => `<svg class="${cls}" ${attr} width="${n}" height="${n}"><rect width="${n}" height="${n}"/></svg>`
const pill = (extra = '') => `<button class="t2c-pill mode-pill-btn capsule-pill"${extra}>
      ${ic(13)}
      <span class="t2c-pill-mid"><span class="t2c-pill-label">任务</span>${ic(12, 't2c-pill-mini', 'data-approval-mini="auto-edit"')}</span>
      ${ic(10)}
    </button>`

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  :root { --bg-card:#fff; --bg:#fff; --border:#ddd; --border-width:1px; --overlay-light:#eee;
          --radius-lg:12px; --radius-md:8px; --shadow:rgba(0,0,0,.15); --menu-shell-padding:5px; --menu-hover:#f0f0f0;
          --text:#111; --text-light:#222; --text-muted:#666; --text-faint:#999; --ui-font-meta:11px;
          --accent-ink:#3b5bdb; --danger:#e03131; --font-ui:system-ui; --signal-mark:#3b5bdb; }
  body { margin:0; font-family:var(--font-ui); }
  ${BASE_CSS}
  ${CHATBOX_CSS}
  ${COMPOSER_CSS}
  /* 药丸容器:菜单是它的 absolute 定位子级。 */
  .approval-stage { position:fixed; inset:0; padding:0; border:0; border-radius:0; background:transparent; box-shadow:none; }
  .anchor { margin:480px 0 0 80px; }
  .compact-stage { position:fixed; left:600px; top:40px; width:300px; }
</style></head><body>
<div class="approval-stage t2c-card">
  <span class="anchor mode-pill-wrap">
    ${pill()}
    <div class="composer-menu composer-menu--mode">
      <div class="mode-normal-row"><button class="menu-item active" data-normal-work>${ic(14)}<span class="grow">任务</span>${ic(13)}</button></div>
      <div class="mode-menu-gap" aria-hidden="true"></div>
      <button class="menu-item mode-switch-row" role="menuitemcheckbox" aria-checked="false" data-menu-item="plan-mode">${ic(14)}<span class="grow">计划模式</span><span class="switch" aria-hidden="true"></span></button>
      <button class="menu-item mode-switch-row" role="menuitemcheckbox" aria-checked="true" data-menu-item="no-child-sessions">${ic(14)}<span class="grow">不开子会话</span><span class="switch on" aria-hidden="true"></span></button>
      <button class="menu-item" data-menu-item="group-chat">${ic(14)}<span class="grow">团队模式…</span></button>
      <div class="mode-menu-gap" aria-hidden="true"></div>
      <div class="mode-approval-row">
        <button class="menu-item" data-approval-row aria-haspopup="menu" aria-expanded="true">${ic(14)}<span class="grow">审批</span><span class="menu-meta">替我批准</span>${ic(13)}</button>
        <div class="cm-sub right" data-pane="approval" role="menu">
          ${ROWS.map((r) => `
            <button data-id="${r.id}" role="menuitemradio" aria-checked="${!!r.active}" class="menu-item mode-approval-opt${r.active ? ' active' : ''}${r.danger ? ' danger' : ''}">
              ${ic(14, 'approval-ic')}
              <span class="grow mode-approval-text"><span class="nm">${r.title}</span><span class="mode-approval-desc">${r.desc}</span></span>
              ${r.active ? ic(13, 'approval-ck') : ''}
            </button>`).join('')}
        </div>
      </div>
    </div>
  </span>
</div>
<div class="compact-stage t2c-card"><div class="t2c-row" data-compact><span class="mode-pill-wrap">${pill()}</span></div></div>
</body></html>`

;(async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1000, height: 700 } })
  await page.setContent(html)
  const box = (sel) => page.evaluate((s) => {
    const r = document.querySelector(s).getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom, cx: r.left + r.width / 2 }
  }, sel)

  // A:打开/收回都必须真有中间宽度帧,不是瞬变。
  const closedW = (await box('.mode-pill-btn')).w
  const trace = (open) => page.evaluate((on) => new Promise((resolve) => {
    const wrap = document.querySelector('.mode-pill-wrap')
    const btn = document.querySelector('.mode-pill-btn')
    wrap.classList.toggle('is-open', on)
    btn.classList.toggle('is-open', on)
    const menu = document.querySelector('.composer-menu--mode')
    const out = []
    const t0 = performance.now()
    const tick = () => {
      out.push([performance.now() - t0, btn.getBoundingClientRect().width, menu.getBoundingClientRect().left])
      if (performance.now() - t0 < 240) requestAnimationFrame(tick)
      else resolve(out)
    }
    requestAnimationFrame(tick)
  }), open)
  const opening = await trace(true)
  const openW = opening.at(-1)[1]
  const mids = (frames) => frames.filter(([t, w]) => t > 35 && t < 155 && w > closedW + 8 && w < openW - 8).length
  check('宽栏模式胶囊展开补宽度，跟菜单进场同一只表(11-02 撤回走查续八 8.4)', mids(opening) > 0, `${closedW.toFixed(1)} → ${openW.toFixed(1)},中间帧 ${mids(opening)}`)
  const menuXs = opening.map((frame) => frame[2])
  const menuDrift = Math.max(...menuXs) - Math.min(...menuXs)
  check('胶囊展开时菜单锚点不横移（只从下方向上弹）', menuDrift < 8, `横向漂移 ${menuDrift.toFixed(1)}px`)
  const closing = await trace(false)
  check('宽栏模式胶囊收回补宽度，跟菜单退场同一只表', mids(closing) > 0, `${openW.toFixed(1)} → ${closedW.toFixed(1)},中间帧 ${mids(closing)}`)
  await page.evaluate(() => {
    document.querySelector('.mode-pill-wrap').classList.add('is-open')
    document.querySelector('.mode-pill-btn').classList.add('is-open')
    document.querySelectorAll('.mode-pill-btn,.composer-menu--mode').forEach((el) => el.getAnimations().forEach((a) => a.finish()))
  })

  const geo = await page.evaluate(() => {
    const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom, right: r.right, left: r.left, top: r.top } }
    const menu = document.querySelector('.approval-stage .composer-menu')
    const pill = document.querySelector('.approval-stage .mode-pill-btn')
    const mid = pill.querySelector('.t2c-pill-mid')
    const row = document.querySelector('[data-approval-row]')
    const sub = document.querySelector('.cm-sub[data-pane="approval"]')
    const probe = document.createElement('span'); probe.style.color = 'var(--danger)'; document.body.append(probe)
    const danger = getComputedStyle(probe).color; probe.remove()
    return {
      danger,
      menu: box(menu),
      pill: box(pill),
      centers: { pill: pill.getBoundingClientRect().left + pill.getBoundingClientRect().width / 2, mid: mid.getBoundingClientRect().left + mid.getBoundingClientRect().width / 2 },
      sections: menu.querySelectorAll(':scope > .menu-section').length,
      row: { ...box(row), pos: getComputedStyle(row).position, wrapPos: getComputedStyle(row.parentElement).position, meta: row.querySelector('.menu-meta').textContent, cls: row.className + ' ' + row.parentElement.className },
      gaps: [...menu.querySelectorAll(':scope > .mode-menu-gap')].map((g) => g.getBoundingClientRect().height),
      sub: { ...box(sub), offsetParentIsMenu: sub.offsetParent === menu },
      rows: [...sub.querySelectorAll('[data-id]')].map((el) => {
        const d = el.querySelector('.mode-approval-desc')
        const cs = getComputedStyle(d)
        return {
          id: el.dataset.id, h: el.getBoundingClientRect().height,
          titleColor: getComputedStyle(el.querySelector('.nm')).color,
          descColor: cs.color, descSize: parseFloat(cs.fontSize), nameSize: parseFloat(getComputedStyle(el.querySelector('.nm')).fontSize),
          descLines: Math.round(d.getBoundingClientRect().height / parseFloat(cs.lineHeight)), descClipped: d.scrollWidth > d.clientWidth + 1 || cs.textOverflow === 'ellipsis' && cs.whiteSpace === 'nowrap',
          role: el.getAttribute('role'),
        }
      }),
    }
  })

  const rows = geo.rows
  check('模式胶囊与菜单等宽且右缘对齐', Math.abs(geo.pill.w - geo.menu.w) < 1 && Math.abs(geo.pill.right - geo.menu.right) < 1,
    `pill=${geo.pill.w.toFixed(1)}/${geo.pill.right.toFixed(1)} menu=${geo.menu.w.toFixed(1)}/${geo.menu.right.toFixed(1)}`)
  check('展开后中格(字 + 审批小图标)保持居中', Math.abs(geo.centers.pill - geo.centers.mid) < 0.6, JSON.stringify(geo.centers))
  check('一级没有小标题,两处空一格(菜单内边距高)', geo.sections === 0 && geo.gaps.length === 2 && geo.gaps.every((h) => h >= 3 && h <= 6), JSON.stringify(geo.gaps))
  check('「审批」行单行高、右端写当前档名;行和行容器不定位、不带 .approval-item', geo.row.h < 34 && geo.row.meta === '替我批准' && geo.row.pos === 'static' && geo.row.wrapPos === 'static' && !/approval-item/.test(geo.row.cls),
    JSON.stringify(geo.row))
  check('二级面板的包含块是一级菜单,挂在菜单右侧', geo.sub.offsetParentIsMenu && geo.sub.left >= geo.menu.right, JSON.stringify({ sub: geo.sub, menuRight: geo.menu.right }))
  check('四档全在场,menuitemradio', rows.length === 4 && rows.map((r) => r.id).join(',') === 'readonly,auto-edit,full-auto,custom' && rows.every((r) => r.role === 'menuitemradio'),
    rows.map((r) => r.id).join(','))
  check('每档名字下面一行说明:--ui-font-meta 字号(不大于名字)、弱字色、折行不截断(长说明至少两行)', rows.every((r) => r.descSize <= r.nameSize && !r.descClipped) && rows.some((r) => r.descLines >= 2) && rows.every((r) => r.descColor === rows[0].descColor),
    rows.map((r) => `${r.id}:${r.descSize}/${r.nameSize} lines=${r.descLines} clip=${r.descClipped}`).join(' | '))
  const full = rows.find((r) => r.id === 'full-auto')
  const plain = rows.find((r) => r.id === 'readonly')
  check('完全放行整档 danger 强调,说明仍是中性弱字', full.titleColor !== plain.titleColor && full.titleColor === geo.danger && full.descColor === plain.descColor && full.descColor !== full.titleColor,
    `title=${full.titleColor}/${plain.titleColor} danger=${geo.danger} desc=${full.descColor}/${plain.descColor}`)

  // D 收窄:data-compact 行里药丸留模式图标 + 审批小图标;容器 ≤480 时收起态药丸的字收掉、小图标留着
  const compact = await page.evaluate(() => {
    const b = document.querySelector('.compact-stage .mode-pill-btn')
    const vis = (e) => !!e && e.getBoundingClientRect().width > 0 && getComputedStyle(e).display !== 'none'
    return { w: b.getBoundingClientRect().width, label: vis(b.querySelector('.t2c-pill-label')), mini: vis(b.querySelector('.t2c-pill-mini')), icon: vis(b.querySelector(':scope > svg')), chev: vis(b.querySelector(':scope > svg:last-child')) }
  })
  check('data-compact:药丸只剩模式图标和审批小图标', !compact.label && compact.mini && compact.icon && !compact.chev && compact.w > 28 && compact.w < 56, JSON.stringify(compact))
  await page.evaluate(() => {
    document.querySelector('.approval-stage .mode-pill-wrap').classList.remove('is-open')
    document.querySelector('.approval-stage .mode-pill-btn').classList.remove('is-open')
    const stage = document.querySelector('.approval-stage')
    Object.assign(stage.style, { inset: 'auto', left: '100px', top: '0', width: '420px', height: '700px' })
  })
  await page.waitForTimeout(300)
  const narrow = await page.evaluate(() => {
    const b = document.querySelector('.approval-stage .mode-pill-btn')
    const vis = (e) => !!e && e.getBoundingClientRect().width > 0 && getComputedStyle(e).display !== 'none'
    return { label: vis(b.querySelector('.t2c-pill-label')), mini: vis(b.querySelector('.t2c-pill-mini')), icon: vis(b.querySelector(':scope > svg')) }
  })
  check('容器 ≤480:收起态药丸字先收,模式图标和审批小图标留着', !narrow.label && narrow.mini && narrow.icon, JSON.stringify(narrow))

  await browser.close()
  const bad = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - bad}/${results.length} passed`)
  process.exit(bad ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
