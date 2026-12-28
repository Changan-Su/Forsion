// @ts-nocheck
// Xyra 用折扇施法堆雪人的像素画。低分辨率索引画布，render(f) 是纯函数，第 TL 帧与第 0 帧相同。
// 类型和播放逻辑在 xyraSnowmanClock.ts；画面改动后要更新 xyraSnowmanClock.test.ts 里的摘要。
export const XyraFan = (() => {
  const W = 128,
    H = 80,
    GY = 68,
    SX = 84,
    TL = 384,
    STAND = 190,
    GO = 340,
    STILL = 240
  const PAL = {
    '.': null,
    o: '#3b364c',
    w: '#fbf6f3',
    h: '#ddd3da',
    H: '#b7a7b6',
    n: '#43435a',
    N: '#33334a',
    s: '#fdeee5',
    p: '#f3b3a8',
    e: '#2a282e',
    E: '#6f8bb8',
    g: '#d9a35c',
    G: '#fbe3b4',
    b: '#4d6796',
    B: '#3a4c78',
    r: '#cf4a42',
    S: '#eef4fd',
    T: '#cddaf0',
    U: '#a5b7da',
    V: '#6f82ae',
    F: '#f8f1e8',
    y: '#ffd982',
  }
  const HEAD = `
........wwwwwwwwww........
.....wwwwwwwwwwwwwwww.....
...wwwwwwwwwwwwwwwwwnnn...
..wwwwwwwwwwwhwwwwwwnnnn..
.wwwwwwwwwwwhwwwwwwwwnnnn.
.wwwwwwwwwwwhwwwwwwwwnnnn.
wwwwwwwhwwwwwwwwwwhwwwnnnn
wwwwwwhwwwwwwwwwwwwhwwnnnn
wwwwwwhwwwwwwwwwwwwhwwwnnn
wwwwwhwwwwwwwhwwwwwhwwwnnn
wwwwwhwwwhwwwhwwwhwwhwwnnn
wwwwhwwwhshwwhwwhshwwhwnnn
wwwwhwwhsssswwhhssshwhwnnn
wwwhwwhsssshhwhsssssshwnnn
wwwhwhssssssshssssssshwnnn
wwhwwhssssssssssssssshwnnn
wwhwwhssssssssssssssshwnnn
wwhwwhssssssssssssssshwnnn
wwhwwhssssssssssssssshwnnn
wwhwwhhssssssssssssshhwwnn
wwhwwwhhssssssssssshhwwwnn
wwhhwwwwhhssssssshhwwwwwnn`
    .trim()
    .split('\n')
  // 羽毛与金花，根部在右耳旁
  const PLUME = [
    '....w...',
    '...ww..w',
    '...wh.ww',
    '.w.wh.wh',
    '.wwwhwwh',
    '..wwhwh.',
    '..wwwwh.',
    '.g.wwh.g',
    '.GgwwgG.',
    '..GgGg..',
    '..gGGg..',
    '...gg...',
    '...G....',
    '...g....',
  ]
  // 白外袍、黑衣领与腰封、蓝黑尖角下摆、短裙、乐福鞋
  const BODY = `
.....wwnnbbnnww.....
....wwwwnbbnwwww....
....hwwwwnnwwwwh....
.....nnnngGnnnn.....
....nnnngGGgnnnn....
...nnwwwwggwwwwnn...
..nnbwwwwGwwwwwbnn..
..nbbwwhwgwwhwwbbn..
.nnbbbwwhwwhwwbbbnn.
.nbbgbbhbwwbhbbgbbn.
nnbg.nssss.sssn.gbnn
nbg...sss...sss..gbn
bg....sss...sss...gb
g.....nnn...nnn....g`
    .trim()
    .split('\n')
    .map((r) => r.padStart(20, '.'))
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v)),
    seg = (f, a, b) => clamp((f - a) / (b - a)),
    ease = (u) => u * u * (3 - 2 * u),
    lerp = (a, b, u) => a + (b - a) * u,
    R = Math.round,
    mod = (a, b) => ((a % b) + b) % b,
    bell = (f, a, b) => Math.sin(seg(f, a, b) * Math.PI)
  class Layer {
    constructor() {
      this.d = new Array(W * H).fill('.')
    }
    p(x, y, c) {
      x = R(x)
      y = R(y)
      if (x >= 0 && y >= 0 && x < W && y < H && c !== '.') this.d[y * W + x] = c
    }
    rect(x, y, w, h, c) {
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.p(x + i, y + j, c)
    }
    str(rows, x, y, shift) {
      rows.forEach((r, j) => [...r].forEach((c, i) => this.p(x + i + (shift ? shift(j, i) : 0), y + j, c)))
    }
    disc(cx, cy, r, fn) {
      for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y++)
        for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x++) {
          const dx = x - cx,
            dy = y - cy
          if (dx * dx + dy * dy <= r * r + r * 0.6) this.p(x, y, fn(dx, dy))
        }
    }
    outline(c) {
      const s = this.d.slice(),
        g = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? s[y * W + x] : '.')
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++)
          if (g(x, y) === '.' && (g(x - 1, y) !== '.' || g(x + 1, y) !== '.' || g(x, y - 1) !== '.' || g(x, y + 1) !== '.')) this.d[y * W + x] = c
    }
    over(l, dy = 0) {
      for (let y = 0; y < H - dy; y++)
        for (let x = 0; x < W; x++) {
          const c = l.d[y * W + x]
          if (c !== '.') this.d[(y + dy) * W + x] = c
        }
    }
  }
  function eyes(L, x, y, mode, gap = 8, h = 5, blue) {
    for (const ex of [x, x + gap]) {
      if (mode === 'happy') {
        L.p(ex - 1, y + 3, 'e')
        L.p(ex, y + 2, 'e')
        L.p(ex + 1, y + 2, 'e')
        L.p(ex + 2, y + 3, 'e')
      } else if (mode === 'blink') L.rect(ex - 1, y + 3, 3, 1, 'e')
      else {
        L.rect(ex, y, 2, h, 'e')
        if (blue) L.rect(ex, y + h - 2, 2, 2, 'E')
      }
    }
  }
  const CRANE = ['.......nn', 'rn...nnn.', '.nn.nnnn.', '..nnnnn..', '...nnn...', '....nn...']
  function fan(L, px, py, rot, open = 1, tassel) {
    // 折扇：扇轴在 (px,py)，rot=0 朝上，顺时针为正
    const r = 12,
      half = 1.12 * open + 0.11,
      C = Math.cos(rot),
      Sn = Math.sin(rot),
      l = new Layer()
    for (let y = -r - 1; y <= r + 1; y++)
      for (let x = -r - 1; x <= r + 1; x++) {
        const d = Math.hypot(x, y)
        if (d > r + 0.3) continue
        let a = Math.atan2(x, -y) - rot
        a = Math.atan2(Math.sin(a), Math.cos(a))
        if (Math.abs(a) > half && d > 1.2) continue
        const u = x * C + y * Sn,
          v = -x * Sn + y * C,
          k = open > 0.8 ? (CRANE[R(v) + 10] || '')[R(u) + 4] : 0,
          edge = (half - Math.abs(a)) * d < 1.1,
          stripe = open > 0.8 && Math.abs(Math.abs(a) - 0.72) * d < 0.5
        l.p(
          px + x,
          py + y,
          open < 0.25
            ? d < 3
              ? 'n'
              : a > 0.02
                ? 'n'
                : 'g'
            : k && k !== '.'
              ? k
              : edge
                ? 'n'
                : d < 4.6
                  ? R(a * 5) % 2
                    ? 'n'
                    : 'H'
                  : d < 5.5
                    ? 'g'
                    : stripe
                      ? 'b'
                      : 'F',
        )
      }
    l.outline('o')
    if (tassel != null) {
      l.p(px, py + 2, 'g')
      for (let i = 0; i < 5; i++) l.rect(R(px + (tassel * i) / 4), py + 3 + i, i > 1 ? 2 : 1, 1, i < 1 ? 'g' : 'b')
    }
    L.over(l)
  }
  function nose(L, x, y, tassel) {
    // 合拢的扇子当鼻子：(x,y) 是扇轴，往右越来越粗，插进雪里；金色扇面，下沿一道深色扇骨
    L.rect(x - 1, y, 2, 2, 'n')
    for (let i = 1; i < 10; i++) {
      const t = i < 3 ? 1 : i < 6 ? 2 : 3
      L.rect(x + i, y + 1 - (t > 1 ? t - 1 : 0), 1, t, 'g')
      if (t > 1) L.p(x + i, y + 1, 'n')
    }
    L.p(x - 1, y + 2, 'g')
    for (let i = 0; i < 4; i++) L.p(R(x - 1 + (tassel * i) / 3), y + 3 + i, 'b')
  }
  function sleeve(L, sx, sy, tx, ty) {
    // 宽袖：白面，越靠近手越宽、往下垂，袖口蓝黑压金线，手从袖口露出来
    const l = new Layer(),
      n = 20,
      D = Math.hypot(tx - sx, ty - sy) || 1,
      ux = (tx - sx) / D,
      uy = (ty - sy) / D,
      e = Math.max(0.5, 1 - 1.6 / D)
    l.rect(R(tx + ux * 0.4) - 1, R(ty + uy * 0.4) - 1, 2, 2, 's')
    for (let i = 0; i <= n; i++) {
      const v = i / n,
        u = v * e,
        x = lerp(sx, tx, u),
        y = lerp(sy, ty, u),
        w = 1.6 + v * 1.4,
        drop = 1.5 + v * 4 * (1 - Math.max(0, uy) * 0.55),
        c = v > 0.86 ? 'B' : v > 0.76 ? 'g' : 'w'
      for (let j = -w; j <= drop; j += 0.5)
        for (let k = -w; k <= w; k += 0.5)
          if (k * ux + j * Math.min(uy, 0) <= 1.2 || v < 0.7) l.p(x + k * (1 - Math.abs(ux) * 0.45), y + j, c === 'w' && j > drop - 1.2 ? 'h' : c)
    }
    l.rect(R(tx + ux * 0.8) - 1, R(ty + uy * 0.8) - (uy > 0.3 ? 0 : 1), 2, 2, 's')
    l.outline('o')
    L.over(l)
  }
  function girl(L, o) {
    // o:{x,y,look,step,eye,sway,ahoge,wind,hand,off,fan}
    const cx = R(o.x),
      x = cx - 13,
      base = R(o.y),
      bob = o.step != null && o.step % 2 ? 1 : 0,
      top = base - 34 - bob,
      bt = top + 21,
      k = o.look || 0,
      wd = o.wind || 0,
      sw = o.sway || 0
    const l = new Layer()
    // 身后的长发：左边白，右边内层黑发
    for (let j = 0; j < 14; j++) {
      const d = R((sw * j) / 7 - (wd * j) / 9),
        t = j > 9 ? j - 9 : 0
      l.rect(x + 1 + d + R(t * 0.4), top + 19 + j, Math.max(1, 5 - t), 1, j % 5 === 4 ? 'h' : 'w')
      l.rect(x + 18 + d, top + 19 + j, Math.max(1, 8 - t), 1, 'n')
      if (j < 12) l.p(x + 21 + d + (j > 5 ? 1 : 0), top + 19 + j, 'w')
    }
    const st = o.step == null ? 0 : [0, 1, 0, -1][mod(o.step, 4)]
    l.str(BODY, cx - 10, bt, (j, i) => (j > 7 && (i < 6 || i > 14) ? R((-wd * (j - 7)) / 3.2 + (o.step != null ? st * 0.6 : 0)) : 0))
    if (st) {
      const i = st > 0 ? 6 : 12,
        xx = cx - 10 + i
      l.rect(xx, bt + 12, 3, 2, 'n')
      l.rect(xx, bt + 13, 3, 1, '.')
    }
    // 头、呆毛、羽饰
    const a = clamp(o.ahoge || 0, -2.4, 2.4),
      A = [
        [13, 0],
        [12, -1],
        [12, -2],
        [13, -3],
        [14, -4],
        [15, -5],
        [16, -5],
        [17, -5],
        [18, -4],
        [19, -3],
        [19, -2],
      ]
    A.forEach(([ax, ay], i) => {
      const u = i / 10
      l.p(x + ax - u * a, top + ay + u * Math.abs(a) * 0.8, 'w')
      l.p(x + ax + 1 - u * a, top + ay + u * Math.abs(a) * 0.8, i > 6 ? 'h' : 'w')
    })
    l.str(HEAD, x, top)
    eyes(l, x + 9 + k, top + 13, o.eye, 8, 5, 1)
    l.rect(x + 6 + Math.max(k, 0), top + 18, 2, 1, 'p')
    l.rect(x + 19 + Math.min(k, 0), top + 18, 2, 1, 'p')
    if (o.eye === 'happy') l.rect(x + 13 + k, top + 19, 2, 1, 'p')
    l.outline('o')
    L.over(l)
    const m = new Layer()
    m.str(PLUME, x + 20, top + 3)
    m.outline('o')
    L.over(m)
    // 袖子和折扇
    const S = (h, side) => sleeve(L, cx + side * 5, bt + 2, cx + h[0], base - bob + h[1])
    S(o.off, -1)
    if (o.fan) {
      const hx = cx + o.hand[0],
        hy = base - bob + o.hand[1]
      if (o.fan.front) {
        S(o.hand, 1)
        fan(L, hx, hy, o.fan.rot, o.fan.open, o.fan.t || 0)
        const q = new Layer()
        q.rect(R(hx) - 1, R(hy), 3, 3, 's')
        q.outline('o')
        L.over(q)
      } else {
        fan(L, hx, hy, o.fan.rot, o.fan.open, o.fan.t || 0)
        S(o.hand, 1)
      }
    } else S(o.hand, 1)
  }
  function ball(L, cx, cy, r, roll) {
    const l = new Layer()
    r = Math.max(r, 0.8)
    l.disc(cx, cy, r, (dx, dy) => {
      const v = (dx * 0.5 + dy) / r
      return v > 0.72 ? 'U' : v > 0.2 ? 'T' : 'S'
    })
    if (r > 3)
      for (const a0 of [0, 2.1, 4.2]) {
        const a = a0 + roll,
          rr = r * 0.6
        l.p(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, 'U')
        l.p(cx + Math.cos(a) * rr + 1, cy + Math.sin(a) * rr, 'U')
      }
    l.outline('V')
    L.over(l)
  }
  function spark(L, x, y, u) {
    if (u <= 0 || u >= 1) return
    const r = u < 0.5 ? 1 + R(u * 4) : R((1 - u) * 4)
    for (let i = 0; i <= r; i++)
      for (const [a, b] of [
        [i, 0],
        [-i, 0],
        [0, i],
        [0, -i],
      ])
        L.p(x + a, y + b, i ? 'y' : 'S')
  }
  function puff(L, x, y, u, n = 6, s = 9) {
    if (u <= 0 || u >= 1) return
    for (let i = 0; i < n; i++) {
      const dir = (i / (n - 1) - 0.5) * 2,
        px = x + dir * s * (0.35 + u),
        py = y - Math.sin(u * Math.PI) * (3 + (i % 3) * 2)
      L.rect(px, py, u < 0.5 ? 2 : 1, u < 0.5 ? 2 : 1, i % 2 ? 'U' : 'T')
    }
  }
  const MAGIC = ['U', 'T', 'y', 'V', 'T', 'g', 'U', 'S']
  // 绕着球转的雪：half=-1 画在球后，1 画在球前；k 是强度
  function swirl(L, cx, cy, rx, ry, f, k, half) {
    if (k <= 0) return
    for (let i = 0; i < 26; i++) {
      if (i / 26 > k) continue
      const arm = i % 2,
        t = (i >> 1) / 13,
        a = f * 0.42 + arm * Math.PI - t * 2.7,
        z = Math.sin(a),
        q = 1 - 0.12 * t
      if ((z < 0 ? -1 : 1) !== half) continue
      const x = cx + Math.cos(a) * rx * q,
        y = cy + z * ry * q + (arm ? -1 : 1) * (t * 5 - 1)
      L.rect(x, y, t < 0.35 ? 2 : 1, t < 0.35 ? 2 : 1, MAGIC[i % 8])
    }
  }
  // 从扇面吹出去的一道雪带
  function stream(L, x0, y0, x1, y1, f, k, up = 6) {
    if (k <= 0) return
    for (let i = 0; i < 34; i++) {
      const u = mod(i / 34 + f * 0.075, 1)
      if (((i * 7) % 34) / 34 > k) continue
      const s = Math.sin(u * Math.PI),
        x = lerp(x0, x1, u),
        y = lerp(y0, y1, u) - s * up + Math.sin(u * 9 - f * 0.5 + (i % 3) * 2) * 2.6 * s
      L.rect(x, y, i % 3 ? 1 : 2, i % 3 ? 1 : 2, MAGIC[i % 8])
    }
  }
  // 扇子带起的弧光
  function arc(L, cx, cy, r, a0, a1, u) {
    if (u <= 0 || u >= 1) return
    const h = lerp(a0, a1, Math.min(1, u * 1.6)),
      t = lerp(a0, a1, Math.max(0, u * 1.6 - 0.6))
    for (let i = 0; i <= 24; i++) {
      const v = i / 24,
        a = lerp(t, h, v)
      for (let w = 0; w < 1 + v * 2; w++) L.p(cx + Math.sin(a) * (r - w), cy - Math.cos(a) * (r - w), w ? 'T' : v > 0.7 ? 'y' : 'U')
    }
  }
  // 关键帧：[帧, 手x, 手y, 扇子朝向, 开合, 另一只手x, 另一只手y]，手相对脚底中心
  const KEYS = [
    [0, 10, -6, 0.75, 0, -10, -5],
    [4, 13, -15, 0.35, 0, -10, -5],
    [7, 13, -15, 0.35, 1, -10, -5],
    [12, 13, -15, 0.35, 1, -10, -5],
    [17, 5, -7, 0.05, 1, -10, -5],
    [27, 5, -7, 0.05, 1, -10, -5],
    [32, 4, -13, -1.1, 1, -11, -8],
    [36, 15, -12, 1.2, 1, -12, -11],
    [42, 15, -12, 0.95, 1, -12, -11],
    [46, 16, -12, 1.3, 1, -12, -11],
    [52, 15, -12, 0.95, 1, -12, -11],
    [56, 16, -12, 1.3, 1, -12, -11],
    [61, 15, -12, 1.2, 1, -11, -8],
    [66, 14, -12, 1.35, 1, -11, -6],
    [71, 13, -21, 0.45, 1, -14, -14],
    [78, 14, -19, 0.75, 1, -14, -15],
    [84, 13, -22, 0.4, 1, -14, -14],
    [90, 14, -19, 0.75, 1, -14, -15],
    [97, 12, -24, 0.05, 1, -14, -15],
    [102, 16, -12, 1.35, 1, -11, -7],
    [110, 15, -11, 1.2, 1, -10, -5],
    [113, 16, -14, 0.8, 1, -10, -5],
    [116, 16, -12, 1.3, 1, -10, -5],
    [120, 16, -14, 0.8, 1, -10, -5],
    [123, 16, -12, 1.3, 1, -10, -5],
    [127, 13, -14, 0.6, 1, -10, -5],
    [132, 13, -14, 0.6, 0, -10, -5],
    [146, 12, -13, 0.8, 0, -10, -5],
    [153, 6, -14, 1.3, 0, -12, -7],
    [156, 6, -14, 1.39, 0, -12, -7],
    [160, 15, -21, 1.39, 0, -13, -10],
    [162, 15, -21, 1.39, 0, -13, -10],
  ]
  function key(f) {
    let i = 0
    while (i < KEYS.length - 2 && f >= KEYS[i + 1][0]) i++
    const a = KEYS[i],
      b = KEYS[i + 1],
      u = ease(seg(f, a[0], b[0]))
    return a.map((v, j) => lerp(v, b[j], u))
  }
  const X0 = 36,
    X1 = 59,
    X2 = 50,
    PLANT = 159,
    FX = SX - 10,
    FY = GY - 22,
    FROT = 1.39 // 扇子当鼻子：扇头插进雪里，扇轴和流苏露在外面，朝着她
  function pose(f) {
    const o = { x: X0, y: GY, look: 1, eye: 'open', sway: 0, ahoge: 0, step: null, wind: 0, hand: [9, -5], off: [-10, -5], fan: null }
    const walk = (a, b, x0, x1) => {
      const d = x1 > x0 ? 1 : -1
      o.x = lerp(x0, x1, seg(f, a, b))
      o.step = Math.floor((f - a) / 2)
      o.sway = -d * (0.6 + (o.step % 2) * 0.5)
      o.ahoge = d * (1.2 + (o.step % 2))
    }
    if (f < PLANT) {
      const k = key(f)
      o.hand = [k[1], k[2]]
      o.off = [k[5], k[6]]
      o.fan = { rot: k[3], open: k[4], t: Math.sin(f * 0.5) * 1.5, front: f >= 13 && f < 30 }
      if (f >= 13 && f < 30) {
        o.look = 0
        o.eye = f >= 20 && f < 23 ? 'blink' : 'open'
      }
      const g = Math.max(bell(f, 33, 62) ** 0.5 || 0, bell(f, 67, 106) ** 0.5 || 0)
      o.wind = g * (1.5 + Math.sin(f * 0.7) * 0.8)
      o.sway = 0
      o.ahoge = g * (1.4 + Math.sin(f * 0.8) * 0.8)
      if (f >= 66 && f < 104)
        o.y = GY - R(3 * ease(seg(f, 68, 76)) * (1 - ease(seg(f, 98, 103))) + (f > 76 && f < 98 ? Math.sin((f - 76) * 0.42) * 0.7 : 0))
      if (f >= 126 && f < 134) o.eye = 'happy'
      if (f >= 134 && f < 150) walk(134, 150, X0, X1)
      else if (f >= 150) o.x = X1
      if (f >= 156) o.y = GY - R(bell(f, 156, 166) * 2)
    } else if (f < 170) {
      o.x = X1
      o.y = GY - R(bell(f, 156, 166) * 2)
      const u = ease(seg(f, PLANT, 168))
      o.hand = [lerp(15, 10, u), lerp(-21, -5, u)]
      o.off = [lerp(-13, -10, u), lerp(-10, -5, u)]
      o.ahoge = f < 166 ? -1.5 : 1.5
    } else if (f < 178) {
      walk(170, 178, X1, X2)
      o.look = 0
    } else if (f < GO + 16) {
      o.x = X2
      const h = f - STAND,
        k = mod(h, 50)
      o.wind = 0.7 * Math.sin((k / 50) * Math.PI * 2) + 0.0
      o.ahoge = Math.sin((k / 50) * Math.PI * 4) * 0.8
      if (f < STAND) {
        o.eye = f >= 180 ? 'happy' : 'open'
        o.wind = 0
        o.ahoge = 0
      } else if (h < 150) {
        if (k === 20 || k === 21 || k === 24 || k === 25) o.eye = 'blink'
        if (k > 32 && k < 45) o.eye = 'happy'
        if (k >= 7 && k < 14) o.look = 0
      } else {
        const u = ease(seg(f, GO, GO + 5))
        o.wind = u
        o.hand = [lerp(9, 14, u), lerp(-5, -17, u)]
        if (f >= GO + 13) o.fan = { rot: lerp(0.5, 0.75, seg(f, GO + 13, GO + 16)), open: 0, t: 0 }
      }
    } else {
      const v = ease(seg(f, GO + 16, GO + 24))
      if (f < GO + 38) walk(GO + 16, GO + 38, X2, X0)
      else o.x = X0
      o.look = f < GO + 38 ? -1 : f < GO + 41 ? 0 : 1
      o.hand = [lerp(14, 10, v), lerp(-17, -6, v)]
      o.fan = { rot: 0.75, open: 0, t: 0 }
      if (f === GO + 40 || f === GO + 41) o.eye = 'blink'
    }
    return o
  }
  function render(f, opt = {}) {
    f = mod(f, TL)
    const L = new Layer(),
      o = pose(f),
      hx = o.x + o.hand[0],
      hy = o.y + o.hand[1]
    const gone = seg(f, GO + 8, GO + 22)
    // 雪球与雪人
    const r1 = 10 * ease(seg(f, 36, 60)),
      r2 = 7 * ease(seg(f, 72, 92)),
      fall = seg(f, 99, 105),
      h2 = f < 99 ? GY - 40 + R(Math.sin(f * 0.35)) : lerp(GY - 40, GY - 24, fall * fall) + (f >= 106 && f < 109 ? 1 : 0)
    const k1 = Math.min(seg(f, 34, 40), 1 - seg(f, 58, 66)),
      k2 = Math.min(seg(f, 70, 76), 1 - seg(f, 97, 103)),
      k3 = Math.min(seg(f, GO + 5, GO + 10), 1 - seg(f, GO + 18, GO + 26))
    swirl(L, SX, GY - 8, 16, 5, f, k1, -1)
    swirl(L, SX, GY - 40, 13, 4, f, k2, -1)
    swirl(L, SX, GY - 14, 17, 6, f, k3, -1)
    if (f >= 36 && gone < 1) {
      const M = new Layer()
      ball(M, SX, GY - r1, r1, f < 60 ? f * 0.12 : 7.2)
      if (f >= 72) {
        const wob = f >= PLANT && f < PLANT + 9 ? [0, 1, 0, -1][f % 4] : 0
        ball(M, SX + wob, h2, r2, f < 92 ? f * 0.15 : 1.2)
        const k = mod(f - STAND, 50),
          ey =
            f >= STAND && f < GO ? (k > 34 && k < 46 ? 'happy' : k === 30 || k === 31 ? 'blink' : 'open') : f >= 165 && f < STAND ? 'happy' : 'open'
        if (f >= 114) {
          const l = new Layer()
          eyes(l, SX - 4 + wob, h2 - 5, ey, 6, 4)
          if (f < 121) for (let y = 0; y < H; y++) for (let x = SX; x < W; x++) l.d[y * W + x] = '.'
          M.over(l)
        }
        if (f >= 126) {
          M.rect(SX - 6, h2 + 2, 2, 1, 'p')
          M.rect(SX + 4, h2 + 2, 2, 1, 'p')
        }
        if (f >= PLANT && f < GO + 3) nose(M, FX + wob, FY, f >= STAND ? 1.2 * Math.sin(((f - STAND) / 50) * Math.PI * 4) : wob * 1.5)
      }
      const dy = R(gone * gone * 42),
        C = new Layer()
      C.over(M, dy)
      for (let y = GY; y < H; y++) for (let x = 0; x < W; x++) C.d[y * W + x] = '.'
      L.over(C)
    }
    swirl(L, SX, GY - 8, 16, 5, f, k1, 1)
    swirl(L, SX, GY - 40, 13, 4, f, k2, 1)
    swirl(L, SX, GY - 14, 17, 6, f, k3, 1)
    {
      const G = new Layer()
      girl(G, o)
      for (let y = GY; y < H; y++) for (let x = 0; x < W; x++) G.d[y * W + x] = '.'
      L.over(G)
    }
    // 扇子飞回手里
    if (f >= GO + 3 && f < GO + 13) {
      const u = ease(seg(f, GO + 3, GO + 13)),
        x = lerp(FX, X2 + 14, u),
        y = lerp(FY, GY - 17, u) - Math.sin(u * Math.PI) * 12
      for (let i = 1; i < 7; i++) {
        const v = ease(seg(f - i * 0.9, GO + 3, GO + 13))
        L.p(lerp(FX, X2 + 14, v), lerp(FY, GY - 17, v) - Math.sin(v * Math.PI) * 12 - 5, i % 2 ? 'y' : 'U')
      }
      fan(L, x, y, FROT - (FROT + Math.PI * 2 - 0.5) * u, 0, 0)
    }
    // 仙术
    const tip = o.fan ? [hx + Math.sin(o.fan.rot) * 11, hy - Math.cos(o.fan.rot) * 11] : [hx, hy]
    stream(L, tip[0], tip[1], SX - 6, GY - 6, f, Math.min(seg(f, 35, 39), 1 - seg(f, 54, 60)))
    stream(L, tip[0], tip[1], SX - 4, GY - 40, f, Math.min(seg(f, 71, 75), 1 - seg(f, 88, 95)), 4)
    arc(L, o.x + 4, GY - 12, 24, -1.2, 1.7, seg(f, 32, 39))
    arc(L, o.x + 5, GY - 14, 24, 2.2, 0.3, seg(f, 66, 73))
    arc(L, o.x + 5, GY - 14, 24, 0, 1.8, seg(f, 98, 105))
    for (const [a, s] of [
      [113, -3],
      [120, 3],
    ]) {
      const u = seg(f, a - 1, a + 3)
      if (u > 0 && u < 1) {
        L.rect(lerp(tip[0], SX + s, u), lerp(tip[1], GY - 25, u) - 3 * Math.sin(u * Math.PI), 2, 2, 'y')
      }
      spark(L, SX + s, GY - 25, seg(f, a + 1, a + 6))
    }
    spark(L, hx + 9, hy - 11, seg(f, 6, 13))
    puff(L, SX, GY - 17, seg(f, 104, 112), 6, 9)
    puff(L, SX, GY, seg(f, 58, 66), 8, 13)
    puff(L, SX, GY - 1, seg(f, GO + 12, GO + 26), 8, 15)
    spark(L, SX - 10, GY - 32, seg(f, 161, 168))
    spark(L, SX + 11, GY - 35, seg(f, 164, 172))
    spark(L, SX + 13, GY - 24, seg(f, 170, 178))
    // 卡片上沿的薄雪
    for (let x = 8; x < W - 8; x++) {
      const e = Math.min(x - 8, W - 9 - x),
        h = (e > 16 ? 1 : e / 16) * (1.5 + 0.7 * Math.sin(x / 8.5 + 2) + 0.5 * Math.sin(x / 3.7))
      if (e < 14 && (x * 7 + 3) % 14 > e) continue
      L.p(x, GY, h > 0.9 ? 'S' : 'T')
      if (h > 1.75 && L.d[(GY - 1) * W + x] === '.') L.p(x, GY - 1, 'S')
      if (h > 0.9) L.p(x, GY + 1, h > 1.6 ? 'T' : 'U')
    }
    const sf = opt.sf ?? f
    for (let i = 0; i < (opt.still ? 0 : 12); i++) {
      const near = i % 3 === 0,
        n = near ? 5 : 3,
        y = mod(i * 37.7 + (sf / TL) * (n * 2 - 1) * (H + 4), H + 4) - 2,
        x = mod(i * 53.3 + Math.sin((sf / TL) * Math.PI * 2 * (2 + (i % 3)) + i) * 4, W)
      if (y < H) {
        L.p(x, y, near ? 'S' : 'T')
        if (near) L.p(x + 1, y, 'S')
      }
    }
    return L.d
  }
  return { W, H, TL, GY, PAL, STILL, render }
})()
