import { describe, it, expect } from 'vitest'
import { menuViewport, clampMenu, edgeNudge, edgeVertical, fitAnchored, keptPlacement, nestedPanelPlacement, nestedPanelTop } from './menuAnchor'

// 视口 1000x800,菜单 200x300,margin 8
describe('clampMenu', () => {
  it('横向夹在给定边界里(划线菜单夹在编辑器面板内);边界比浮层窄时退回视口', () => {
    expect(clampMenu(300, 100, 200, 40, 1000, 800, { center: true, boundLeft: 260, boundRight: 900 }).left).toBe(268)
    expect(clampMenu(880, 100, 200, 40, 1000, 800, { center: true, boundLeft: 260, boundRight: 900 }).left).toBe(692)
    expect(clampMenu(300, 100, 200, 40, 1000, 800, { center: true, boundLeft: 260, boundRight: 400 }).left).toBe(200)
  })
  it('放得下时原样落在锚点', () => {
    expect(clampMenu(100, 100, 200, 300, 1000, 800)).toEqual({ left: 100, top: 100 })
  })
  it('alignEnd → 右缘对齐 x(「⋯」按钮下方往左展开),左边越界照样收进视口', () => {
    expect(clampMenu(600, 100, 200, 300, 1000, 800, { alignEnd: true }).left).toBe(400)
    expect(clampMenu(100, 100, 200, 300, 1000, 800, { alignEnd: true }).left).toBe(8)
  })
  it('横向溢出→左移收进视口', () => {
    // x=900 → right=1100>1000,应左移到 1000-200-8=792
    expect(clampMenu(900, 100, 200, 300, 1000, 800).left).toBe(792)
  })
  it('下方没空间→翻到锚点上方(不是压着锚点上移)', () => {
    // y=700 → bottom=1000>800;anchorTop 默认 = y,翻面后 top=700-300=400
    expect(clampMenu(100, 700, 200, 300, 1000, 800).top).toBe(400)
  })
  it('给了 anchorTop(slash 的光标行顶)→ 菜单底贴行顶,不盖住正在打字的那行', () => {
    // 光标行 top=690 bottom=706:下方放不下 → top=690-300=390
    expect(clampMenu(100, 706, 200, 300, 1000, 800, { anchorTop: 690 }).top).toBe(390)
  })
  it('flip:false(侧卡)→ 不翻到锚点上方,只把整张往上推回视口', () => {
    // y=700 放不下:翻面会得 400(卡片底贴锚点顶);不翻面则夹到 800-300-8=492
    expect(clampMenu(100, 700, 200, 300, 1000, 800, { flip: false }).top).toBe(492)
    expect(clampMenu(100, 100, 200, 300, 1000, 800, { flip: false }).top).toBe(100)
  })
  it('上下都放不下(菜单比视口还高)→ 顶到上边距,配合 CSS overflow 滚动', () => {
    expect(clampMenu(100, 700, 200, 900, 1000, 800).top).toBe(8)
  })
  it('锚点在负区→夹到边距', () => {
    expect(clampMenu(-50, -50, 200, 300, 1000, 800)).toEqual({ left: 8, top: 8 })
  })
  it("prefer:'above' → 默认展在锚点上方(行内工具栏)", () => {
    // 选区行 top=400 bottom=416:工具栏底贴 400-8 → top=392-300=92
    expect(clampMenu(500, 424, 200, 300, 1000, 800, { anchorTop: 392, prefer: 'above' }).top).toBe(92)
  })
  it("prefer:'above' 上方没空间 → 翻到下方", () => {
    expect(clampMenu(500, 60, 200, 300, 1000, 800, { anchorTop: 30, prefer: 'above' }).top).toBe(60)
  })
  it('center:水平以 x 为中心', () => {
    expect(clampMenu(500, 100, 200, 300, 1000, 800, { center: true }).left).toBe(400)
  })
  it('center 溢出右边→仍收进视口', () => {
    expect(clampMenu(980, 100, 200, 300, 1000, 800, { center: true }).left).toBe(792)
  })
  it('h 恰好等于一侧可用高度、只差浮点尾数 → 仍算放得下,不掉进夹取压住锚点(账号面板 110%,Codex 评审)', () => {
    // 头像上沿 605.21875、上边距 8:上方可用 597.21875;封顶后除 zoom 再乘回成了 597.2187500000001
    const h = (597.21875 / 1.1) * 1.1
    expect(h).toBeGreaterThan(597.21875)
    expect(clampMenu(10, 640, 320, h, 1200, 647, { anchorTop: 605.21875 }).top).toBeCloseTo(8, 6)
    // 超出半像素以上照旧判放不下(容差只吃浮点 / 取整的零头)
    expect(clampMenu(10, 640, 320, 598, 1200, 647, { anchorTop: 605.21875 }).top).toBeCloseTo(647 - 598 - 8, 6)
  })
})

// 锚定 absolute 菜单的横向兜底(useEdgeNudge 的算术核)。手机 390 宽 + body zoom 1.15 是真实工况。
describe('edgeNudge', () => {
  it('已在屏内 → 不动', () => {
    expect(edgeNudge(100, 200, 1000, 1)).toEqual({ dx: 0, maxWidth: undefined })
  })
  it('掉出左缘(ModelPill 菜单 right:0 + 224px 宽的真实症状)→ 推回边距内', () => {
    // 用户实报那张图:菜单左缘 -40 → 需要右推 48 才够 8px 边距
    expect(edgeNudge(-40, 224, 390, 1).dx).toBe(48)
  })
  it('捅出右缘 → 左推', () => {
    // left=300 width=264(ProjectSelector)→ right=564 > 390-8 → 推 -182
    expect(edgeNudge(300, 264, 390, 1).dx).toBe(-182)
  })
  it('⚠️ zoom≠1:dx 是局部 px,必须除以 zoom(手机 body zoom 恒 1.15,桌面恒 1 → 写错本地看不出来)', () => {
    expect(edgeNudge(-46, 224, 390, 1.15).dx).toBeCloseTo(46.956, 2)
  })
  it('比可用宽度还宽(mode 菜单 min-width:320 vs 手机可用 ~323)→ 给 maxWidth 且贴左边距', () => {
    const r = edgeNudge(60, 512, 390, 1)
    expect(r.maxWidth).toBe(374) // 390 - 2*8
    expect(r.dx).toBe(-52) // 收窄后按 374 宽重算,左缘落到 8
  })
  it('maxWidth 也是局部 px(同样除 zoom)', () => {
    expect(edgeNudge(60, 512, 390, 1.15).maxWidth).toBeCloseTo(325.217, 2)
  })
  it('⚠️ 隐藏中(display:none → rect 全零)不许推:否则一显示就整体歪掉 margin/zoom', () => {
    expect(edgeNudge(0, 0, 390, 1.15)).toEqual({ dx: 0 })
  })
})

describe('nestedPanelPlacement', () => {
  it('优先放右侧，右侧不够则翻到左侧', () => {
    expect(nestedPanelPlacement(300, 524, 200, 100, 1000)).toBe('right')
    expect(nestedPanelPlacement(760, 984, 200, 100, 1000)).toBe('left')
  })

  it('以 View 边界而不是 window 边界判断：窗口还有空间、View 已经没空间时必须叠放', () => {
    expect(nestedPanelPlacement(437, 661, 260, 354, 710)).toBe('stacked')
  })

  it('zoom≠1 时 panel / gap / margin 都换成视口 px 后再判断', () => {
    expect(nestedPanelPlacement(300, 524, 200, 100, 860, 1)).toBe('right')
    expect(nestedPanelPlacement(300, 524, 200, 100, 860, 1.6)).toBe('stacked')
  })
})

describe('nestedPanelTop', () => {
  it('优先把二级面板顶边贴住触发行，而不是固定沉到一级菜单底部', () => {
    expect(nestedPanelTop(360, 100, 300, 650, 0, 700)).toBe(60)
  })

  it('触发行太靠下时向上夹住，不越过一级菜单底边', () => {
    expect(nestedPanelTop(560, 180, 300, 650, 0, 700)).toBe(170)
  })

  it('同时尊重 View 顶边与累计 zoom，并返回局部 CSS px', () => {
    expect(nestedPanelTop(90, 100, 100, 500, 120, 700)).toBe(28)
    expect(nestedPanelTop(360, 100, 300, 650, 0, 700, 1.5)).toBe(40)
  })
})

// 视口 1200×720,浮层 260×346(日历待办的日期面板)
describe('fitAnchored(锚在元素上:翻面 + 按边封顶 maxHeight)', () => {
  const at = (top: number, left = 900) => ({ left, right: left + 28, top, bottom: top + 28 })
  it('下方放得下 → 贴锚点下沿', () => {
    expect(fitAnchored(at(100), 260, 346, 1200, 720).top).toBe(132)
  })
  it('锚点在窗口底部(吸底输入框)→ 翻到上方', () => {
    expect(fitAnchored(at(649), 260, 346, 1200, 720).top).toBe(649 - 4 - 346)
  })
  it("prefer:'above' 上方放不下 → 翻到下方", () => {
    expect(fitAnchored(at(100), 260, 346, 1200, 720, { prefer: 'above' }).top).toBe(132)
  })
  it('两侧都放不下 → 放在空间大的那侧,maxHeight 封顶到那侧可用高度', () => {
    const up = fitAnchored(at(400), 260, 900, 1200, 720)
    expect(up).toMatchObject({ top: 8, maxHeight: 388 })
    const down = fitAnchored(at(200), 260, 900, 1200, 720)
    expect(down.top).toBe(232)
    expect(down.top + down.maxHeight).toBe(712)
  })
  it('锚点自己被挤出窗口 → 浮层仍夹回窗口内', () => {
    expect(fitAnchored(at(734), 260, 346, 1200, 720).top + 346).toBeLessThanOrEqual(712)
    expect(fitAnchored(at(-60), 260, 346, 1200, 720).top).toBeGreaterThanOrEqual(8)
  })
  it('横向:夹进窗口;alignEnd 右缘对齐锚点右缘', () => {
    expect(fitAnchored(at(100, 1150), 260, 100, 1200, 720).left).toBe(932)
    expect(fitAnchored(at(100, 900), 260, 100, 1200, 720, { alignEnd: true }).left).toBe(668)
  })
})

// 划线条的 ⋯(划线菜单方案 B §7.5):钉住那一行,面板往远离选区的一侧长
describe('keptPlacement', () => {
  it('行在选区上方、上面放得下:整块往上长,行不动', () => {
    // 行摆在 200..238(选区上沿 246,gap 8 → anchorTop 238),面板 104 高
    expect(keptPlacement(200, 38, 104, 238)).toEqual({ top: 96, grow: 'up' })
  })
  it('行在选区上方、上面放不下面板:往下长(盖住选区),行照样不动', () => {
    expect(keptPlacement(40, 38, 104, 78)).toEqual({ top: 40, grow: 'down' })
  })
  it('行被挤到选区下方:往下长', () => {
    // 选区贴着顶,行翻到选区下方 300,anchorTop = 选区上沿 - gap = 280
    expect(keptPlacement(300, 38, 104, 280)).toEqual({ top: 300, grow: 'down' })
  })
})

// 可见区 0..800(margin 8 → 8..792);锚点 = 触发按钮 [600, 630],菜单贴上沿、间距 8
describe('edgeVertical(useEdgeNudge 纵向:用户 11-17「列表会被边界挡住」)', () => {
  const btn = { top: 600, bottom: 630 }
  it('首选侧(上方)放得下:不动', () => {
    expect(edgeVertical(600 - 8 - 300, 300, 0, 800, btn)).toEqual({ dy: 0 })
  })
  it('上方放不下、下方放得下:翻到下方,间距照原样', () => {
    const b = { top: 200, bottom: 230 }
    expect(edgeVertical(200 - 8 - 300, 300, 0, 800, b)).toEqual({ dy: 0, side: 'down', gap: 8 })
  })
  it('两侧都放不下:留在空间大的一侧并封顶(矮窗口里的项目菜单)', () => {
    // 窗口高 340,按钮在 [214, 242]:上方 214-8-8=198,下方 340-8-250=82 → 留上方,封到 198
    expect(edgeVertical(214 - 8 - 400, 400, 0, 340, { top: 214, bottom: 242 })).toEqual({ dy: 0, gap: 8, maxHeight: 198 })
    // 反过来下方更大:翻下去并封顶
    expect(edgeVertical(60 - 8 - 400, 400, 0, 340, { top: 60, bottom: 90 })).toEqual({ dy: 0, side: 'down', gap: 8, maxHeight: 234 })
  })
  it('裁切边界是祖先而不是视口:按祖先算可用高度', () => {
    // 祖先可见区 [150, 800]:上方只剩 600-8-158=434
    expect(edgeVertical(600 - 8 - 450, 450, 150, 800, btn)).toEqual({ dy: 0, gap: 8, maxHeight: 434 })
  })
  it('向下开的菜单同理:下方不够就翻上去', () => {
    expect(edgeVertical(630 + 6, 250, 0, 800, btn)).toEqual({ dy: 0, side: 'up', gap: 6 })
  })
  it('不贴锚点的(右键菜单 / 二级面板):平移回可见区,比可见区还高就贴顶封顶', () => {
    expect(edgeVertical(700, 200, 0, 800, null)).toEqual({ dy: -108 })
    expect(edgeVertical(-20, 100, 0, 800, null)).toEqual({ dy: 28 })
    expect(edgeVertical(100, 900, 0, 800, null)).toEqual({ dy: -92, maxHeight: 784 })
    expect(edgeVertical(100, 200, 0, 800, null)).toEqual({ dy: 0 })
  })
  it('隐藏中的(高 0)原样返回', () => {
    expect(edgeVertical(0, 0, 0, 800, btn)).toEqual({ dy: 0 })
  })
})

describe('menuViewport', () => {
  const bars = { left: 10, right: 20, top: 44, bottom: 48 }
  it('intersects a panned visual viewport with the remaining safe area only', () => {
    expect(menuViewport(1120, 800, { offsetLeft: 40, offsetTop: 28, width: 354, height: 196 }, bars))
      .toEqual({ left: 40, right: 394, top: 44, bottom: 224, width: 354, height: 180 })
  })
  it('falls back to layout bounds without a visual viewport', () => {
    expect(menuViewport(360, 800, null, bars))
      .toEqual({ left: 10, right: 340, top: 44, bottom: 752, width: 330, height: 708 })
  })
})

it('pins to the visible edge when the trigger is above or below the visual viewport', () => {
  expect(edgeVertical(350, 140, 20, 220, { top: 500, bottom: 530 })).toEqual({ dy: -278 })
  expect(edgeVertical(540, 400, 20, 220, { top: 500, bottom: 530 }))
    .toEqual({ dy: -278, gap: 10, side: 'up', maxHeight: 184 })
  expect(edgeVertical(60, 130, 120, 320, { top: 20, bottom: 50 })).toEqual({ dy: 68 })
})
