/**
 * 侧栏连点不漂(真 Electron × 桩引擎 × 隔离 home)。10-20 用户实报「开关 left panel 会导致 main panel 一直向右偏移」:
 * 上一轮开合排着的 setTimeout(release) 晚到,拆掉了后一轮刚给对侧上的锁 → 补间中途对侧被挤,captureSideWidths 把挤出来的宽
 * 当成用户拖的记下 → 之后每次都按它钉、越漂越远。修在 dockviewStore 的 toggleReleases(只放一次)。
 *
 * 两侧都开着:左栏「点一下 → 隔 N ms → 再点一下」连做 4 轮,右栏宽度与存下的侧栏宽都不许变;右栏同理看左栏。
 * 左栏还要在同一屏幕坐标连续完成收起、展开，标签和导航留出点击空间。
 * 需先 npm run build。用法:npm run check:sidetoggle
 */
const path = require('node:path')
const { launch, boot, enterSpace, makeReporter, shotDir, sleep } = require('./lib/uiux-electron.cjs')

const R = makeReporter()
const widths = (win) => win.evaluate(() => {
  const w = (side) => {
    const overlay = document.querySelector(`.dv-render-overlay[data-lcl-loc="${side}"][data-lcl-visible="true"]`)
    const view = overlay ?? document.querySelector(`.wb-view--${side}`)?.closest('.dv-groupview')
    return Math.round(view?.getBoundingClientRect().width ?? 0)
  }
  const saved = Object.keys(localStorage).filter((k) => k.startsWith('lcl.sideWidth2.')).map((k) => JSON.parse(localStorage.getItem(k) || '{}'))
  return { left: w('left'), right: w('right'), saved: saved.some((v) => v.left != null || v.right != null) }
})
const near = (a, b) => Math.abs(a - b) <= 2

async function main() {
  const ctx = await launch({ tag: 'sidetoggle' })
  const { win } = ctx
  try {
    await boot(ctx.app, win, { space: 'tangu', width: 1512, height: 950 })
    await enterSpace(win, 'tangu'); await sleep(1500)
    const edge = { left: win.locator('.dv-edge-left'), right: win.locator('.dv-edge-right').first() }
    for (const s of ['left', 'right']) if ((await edge[s].getAttribute('aria-pressed')) !== 'true') { await edge[s].click(); await sleep(900) }
    const base = await widths(win)
    R.check('两侧都开着', base.left > 100 && base.right > 100, JSON.stringify(base))
    const bounds = await edge.left.boundingBox()
    const x = bounds.x + bounds.width / 2
    const y = bounds.y + bounds.height / 2
    for (const open of [false, true]) {
      await win.mouse.click(x, y)
      await sleep(450)
      const box = await edge.left.boundingBox()
      const now = await widths(win)
      const hit = await edge.left.evaluate((button, { x, y }) => button.contains(document.elementFromPoint(x, y)), { x, y })
      R.check(`同一点${open ? '展开' : '收起'}左侧栏，按钮不动`,
        (await edge.left.getAttribute('aria-pressed')) === String(open)
        && (open ? near(now.left, base.left) : now.left === 0)
        && hit && Math.abs(bounds.x - box.x) < 0.5 && Math.abs(bounds.y - box.y) < 0.5, JSON.stringify({ box, widths: now, hit }))
      const layout = await edge.left.evaluate((button) => {
        const buttonRect = button.getBoundingClientRect()
        const row = [...document.querySelectorAll('.dv-tabs-and-actions-container')].find((el) => {
          const r = el.getBoundingClientRect()
          return r.left <= buttonRect.left && r.right >= buttonRect.right && r.top <= buttonRect.top && r.bottom >= buttonRect.bottom
        })
        if (!row) return null
        const controls = [...row.querySelectorAll('.lcl-viewnav button, .dv-tab')].filter((el) => el.getBoundingClientRect().width > 0)
        const centerY = (el) => {
          const r = el.getBoundingClientRect()
          return r.top + r.height / 2
        }
        const icons = document.querySelectorAll('.dv-edge-left svg, .dv-edge-right svg')
        return {
          clear: controls.length > 0 && controls.every((control) => control.getBoundingClientRect().left >= buttonRect.right),
          rowY: centerY(row),
          iconY: [...icons].map(centerY)
        }
      })
      R.check('左侧标签和导航避开折叠钮', layout?.clear, JSON.stringify(layout))
      R.check('左右开关图标与标签行垂直居中', layout?.iconY.length === 2
        && layout.iconY.every((y) => Math.abs(y - layout.rowY) < 0.5), JSON.stringify(layout))
      if (process.env.SHOT_DIR) {
        const clip = { x: 0, y: 0, width: 540, height: 120 }
        await win.screenshot({ path: path.join(shotDir('sidetoggle'), `left-${open ? 'open' : 'closed'}.png`), clip })
      }
    }
    for (const [side, other] of [['left', 'right'], ['right', 'left']]) {
      for (const gap of [60, 260, 400]) {
        for (let i = 0; i < 4; i++) { await edge[side].click(); await sleep(gap); await edge[side].click(); await sleep(1000) }
        if ((await edge[side].getAttribute('aria-pressed')) !== 'true') { await edge[side].click(); await sleep(1000) } // 收起途中再点会再收一次(已知局限),摆回开着再量
        const now = await widths(win)
        R.check(`连点${side === 'left' ? '左' : '右'}栏(间隔 ${gap}ms × 4):${other === 'left' ? '左' : '右'}栏宽不变、${side === 'left' ? '左' : '右'}栏回到原宽、没记下侧栏宽`,
          near(now[other], base[other]) && near(now[side], base[side]) && !now.saved, `base=${JSON.stringify(base)} now=${JSON.stringify(now)}`)
      }
    }
  } finally {
    await ctx.close()
  }
  process.exitCode = R.summary() ? 1 : 0
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
