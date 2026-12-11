// ⌘P 快速查找右栏:笔记 / 多维表 / 图片 / PDF / 文本的预览(12-11)。真 Electron + 桩引擎 + 临时库。断言:
//  A 只有名称结果(没有「对话内容」)时面板也放宽、出预览栏
//  B 选中笔记 → 渲染正文;正文里的 [[双链]] 悬停不弹全局浮卡;焦点一直在输入框;预览完盘上的 .md 一个字节没变(只读,不迁移)
//  C 选中多维表 → 列名 + 行;选中图片 → <img> 真画出来;选中 PDF → 第一页画到 canvas 上(有非白像素);选中文本 → 原文
//  D 选中不能预览的文件(.zip)→ 栏留着写「暂不支持」,面板宽度不跳
//  E 一路按方向键走过去,不会为每一行都读一遍文件(停手才读)
// 另存亮 / 暗截图(SHOT_DIR,缺省系统临时目录)。用法:npm run e2e:qfpreview(量的是 out/ 产物,改了源码先 npm run build)
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const U = require('./lib/uiux-electron.cjs')
const { sleep } = U

/** 64×40 的纯色 PNG(手搓,不进二进制夹具)。 */
function png(w, h, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td))
    return Buffer.concat([len, td, c])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

/** 一页的最小 PDF:一块黑色矩形 + 一行字(xref 偏移现算,pdf.js 不用走修复路径)。 */
function pdf() {
  const stream = 'BT /F1 28 Tf 60 700 Td (Preview page one) Tj ET 0 0 0 rg 60 500 300 120 re f'
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const offs = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

const DB = {
  version: 2, name: '预览任务表',
  columns: [{ id: 'c1', name: '名称', type: 'text' }, { id: 'c2', name: '状态', type: 'select', options: ['进行中', '完成'] }],
  rows: [{ id: 'r1', cells: { c1: '预览写完', c2: '完成' } }, { id: 'r2', cells: { c1: '截图自查', c2: '进行中' } }],
}

const rep = U.makeReporter()
const { check } = rep

;(async () => {
  let vaultDir = ''
  const NOTE = '# 预览笔记\n\n这是一篇用来看预览的笔记,里面有一个双链 [[预览另一篇]]。\n\n- 第一条\n- 第二条\n'
  const { app, win, close } = await U.launch({
    tag: 'qfpreview',
    fixtures: { agents: [], sessions: [] },
    beforeLaunch: ({ vault }) => {
      vaultDir = vault
      const put = (rel, data) => { fs.mkdirSync(path.dirname(path.join(vault, rel)), { recursive: true }); fs.writeFileSync(path.join(vault, rel), data) }
      put('预览/预览笔记.md', NOTE)
      put('预览/预览另一篇.md', '另一篇。\n')
      put('预览/预览任务表.db', JSON.stringify(DB))
      put('预览/预览图片.png', png(64, 40, [220, 80, 40]))
      put('预览/预览文档.pdf', pdf())
      put('预览/预览代码.ts', 'export const previewLine = 42\n// 预览文本第二行\n')
      put('预览/预览压缩包.zip', Buffer.from('PK\u0003\u0004 not really a zip'))
    },
  })
  const shots = U.shotDir('qfpreview')
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  /** 把选中行走到标题含 text 的那一行(按方向键,不用鼠标:鼠标悬停也会改选中)。 */
  const selectRow = async (text) => {
    for (let i = 0; i < 20; i++) await win.keyboard.press('ArrowUp') // 先回顶:要找的行可能在当前选中行上面
    for (let i = 0; i < 20; i++) {
      const cur = await win.evaluate(() => document.querySelector('.amx-qf-row.sel .amx-qf-title')?.textContent || '')
      if (cur.includes(text)) return true
      await win.keyboard.press('ArrowDown')
    }
    return false
  }
  const pv = () => win.evaluate(() => {
    const el = document.querySelector('[data-testid="qf-preview"]')
    const panel = document.querySelector('.amx-qf')
    return el && { kind: el.getAttribute('data-pv'), text: el.textContent, w: Math.round(panel.getBoundingClientRect().width), focus: document.activeElement?.className || '' }
  })
  try {
    await U.boot(app, win, { space: 'tangu', width: 1440, height: 900 })
    // 等库的文件索引就绪:⌘P 搜「预览」能看到笔记
    await win.keyboard.press(`${mod}+P`)
    await win.waitForSelector('.amx-qf-input', { timeout: 8000 })
    await win.locator('.amx-qf-input').fill('预览')
    await win.waitForFunction(() => [...document.querySelectorAll('.amx-qf-row .amx-qf-title')].some((x) => x.textContent.includes('预览任务表')), null, { timeout: 15_000 })

    // ── A ──
    const a = await pv()
    check('A1 只有名称结果也出预览栏', !!a, JSON.stringify(a))
    check('A2 面板放宽(> 680px)', !!a && a.w > 700, `w=${a?.w}`)

    // ── B ──
    check('B0 走到笔记', await selectRow('预览笔记'))
    await win.waitForFunction(() => /用来看预览/.test(document.querySelector('[data-testid="qf-preview"]')?.textContent || ''), null, { timeout: 8000 })
    const b = await pv()
    check('B1 笔记预览渲染了正文', b.kind === 'note' && /第二条/.test(b.text), b.text.slice(0, 80))
    check('B2 焦点还在输入框', /amx-qf-input/.test(b.focus), b.focus)
    await U.captureWindow(app, path.join(shots, 'qf-preview-note-light.png'))
    const link = win.locator('[data-testid="qf-preview"] .wikilink').first()
    if (await link.count()) {
      const box = await link.boundingBox()
      await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await sleep(700)
      check('B3 预览里悬停双链不弹全局浮卡', await win.locator('.amx-hoverprev').count() === 0)
    } else rep.note('B3', '预览里没渲染出 .wikilink 节点(只读编辑器不画双链部件时无从悬停)')
    await win.mouse.move(5, 5)
    check('B4 预览完笔记文件原样(只读)', fs.readFileSync(path.join(vaultDir, '预览/预览笔记.md'), 'utf8') === NOTE)

    // ── C ──
    check('C0 走到多维表', await selectRow('预览任务表'))
    await win.waitForFunction(() => document.querySelector('[data-testid="qf-preview"] .amx-qf-pv-db td'), null, { timeout: 8000 })
    const c = await pv()
    check('C1 多维表预览有列名和行', /名称/.test(c.text) && /截图自查/.test(c.text) && /共 2 行/.test(c.text), c.text.slice(0, 100))
    check('C2 走到图片', await selectRow('预览图片.png'))
    await win.waitForFunction(() => { const i = document.querySelector('[data-testid="qf-preview"] img'); return i && i.complete && i.naturalWidth > 0 }, null, { timeout: 8000 })
    check('C3 图片真画出来了', true)
    await U.captureWindow(app, path.join(shots, 'qf-preview-image-light.png'))
    check('C4 走到 PDF', await selectRow('预览文档.pdf'))
    const pdfInk = await win.waitForFunction(() => {
      const cv = document.querySelector('[data-testid="qf-preview"] canvas.amx-qf-pv-pdf')
      if (!cv || !cv.width) return false
      const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data
      let dark = 0; for (let i = 0; i < d.length; i += 16) if (d[i] < 80 && d[i + 3] > 200) dark++
      return dark > 50 ? dark : false
    }, null, { timeout: 10_000 }).then((h) => h.jsonValue()).catch(() => 0)
    check('C5 PDF 第一页画到 canvas(有深色像素)', pdfInk > 0, `dark=${pdfInk}`)
    await U.captureWindow(app, path.join(shots, 'qf-preview-pdf-light.png'))
    await win.evaluate(() => { document.documentElement.setAttribute('data-mode', 'dark'); document.documentElement.classList.add('dark') })
    await sleep(300)
    await U.captureWindow(app, path.join(shots, 'qf-preview-pdf-dark.png'))
    await win.evaluate(() => { document.documentElement.setAttribute('data-mode', 'light'); document.documentElement.classList.remove('dark') })
    check('C6 走到代码文件', await selectRow('预览代码.ts'))
    await win.waitForFunction(() => /previewLine = 42/.test(document.querySelector('[data-testid="qf-preview"]')?.textContent || ''), null, { timeout: 8000 })
    check('C7 文本预览是原文', true)

    // ── D ──
    const before = (await pv()).w
    check('D0 走到 zip', await selectRow('预览压缩包.zip'))
    await sleep(300)
    const d = await pv()
    check('D1 不能预览的文件:栏留着写「暂不支持」', d.kind === 'none' && /暂不支持预览/.test(d.text), d.text)
    check('D2 面板宽度不跳', d.w === before, `${before} → ${d.w}`)

    // ── E ──:回到第一行,一口气按到底,停手前不应该读文件
    await win.keyboard.press('Escape')
    await sleep(400) // 关掉时留 80ms 退场替身(useExitGhost),等它走了再开,否则同时有两个输入框
    await win.keyboard.press(`${mod}+P`)
    await win.locator('.amx-qf-input').fill('预览')
    await win.waitForFunction(() => document.querySelectorAll('.amx-qf-row').length >= 6, null, { timeout: 8000 })
    await sleep(600) // 起点那一行的预览先落定
    const mounted = await win.evaluate(async () => {
      let notes = 0 // 途经期间**新挂上**的笔记预览(起点那一行早已挂好,不算)
      const mo = new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && (n.matches('.amx-qf-pv-note-md') || n.querySelector('.amx-qf-pv-note-md'))) notes++ })
      mo.observe(document.body, { childList: true, subtree: true })
      const input = document.querySelector('.amx-qf-input')
      for (let i = 0; i < 6; i++) { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); await new Promise((r) => setTimeout(r, 40)) }
      mo.disconnect()
      return notes
    })
    check('E1 连按方向键时不为途经的笔记挂编辑器', mounted === 0, `mounted=${mounted}`)
    rep.note('截图', shots)
  } finally { await close() }
  const failed = rep.results.filter((r) => !r.ok).length
  console.log(`\n${rep.results.length - failed}/${rep.results.length} passed`)
  process.exit(failed ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
