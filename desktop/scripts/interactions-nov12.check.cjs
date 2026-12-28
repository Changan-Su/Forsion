// Real UnifiedPage and SidebarPane, isolated browser fixtures and in-memory note IO.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')
const { findChromium } = require('./lib/find-chromium.cjs')
const origin = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const shots = process.env.SHOT_DIR || '/tmp/forsion-interactions-20261112'
fs.mkdirSync(shots, { recursive: true })
const errors = [], passes = []
const check = (name, value) => { assert.ok(value, name); passes.push(name); console.log('PASS', name) }
const pm = '.unified-body .ProseMirror'
const settle = p => p.waitForTimeout(250)
async function load(p, name, md) {
  await p.evaluate(({name,md}) => window.__upage.switchFile(name,md), {name,md})
  await settle(p)
}
async function select(p, text, caret = false) {
  return p.evaluate(({text,caret}) => {
    const v = window.__upage.probe.view(); let at = null
    v.state.doc.descendants((n,pos) => { if (at == null && n.isText && n.text.includes(text)) at = pos + n.text.indexOf(text) })
    if(at == null) throw Error('Missing text '+text)
    v.focus(); v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc, at, caret ? at : at + text.length)))
  },{text,caret})
}
async function hover(p, selector) {
  const r = await p.locator(selector).first().boundingBox()
  await p.mouse.move(r.x+12,r.y+Math.min(10,r.height/2)); await settle(p)
}
async function checkHighlights(p, saved) {
  const sample = saved + '\n<mark>Default</mark> <mark style="background:#fef3a1">Yellow</mark> ' +
    '<mark style="background:#223344">Dark</mark> <mark style="background:#fff0d1">Light</mark> ' +
    '<span style="color:#2159d3"><mark style="background:var(--amx-accent-fill)">Blue</mark></span> ' +
    '[<mark style="background:var(--amx-accent-fill)">Link</mark>](https://example.org)\n\n' +
    '<mark style="background:#223344ff">Opaque</mark> <mark style="background:navy">Navy</mark> ' +
    '<mark style="background:hsl(210,33%,20%)">HSL</mark> ' +
    '<span style="color:#b9450a"><mark style="background:#fff0d1">Orange</mark></span> ' +
    '<span style="color:#ffcc88"><mark style="background:#223344">Custom</mark></span>\n\n' +
    'See [[#Highlights|Alias]] and ==[[#Another|More]]==\n\n' +
    '<span style="color:#2159d3">Text [[Missing]]</span> <mark style="background:#fff0d1">[[#Bright]]</mark> ' +
    '<mark style="background:currentColor">[[#Dynamic]]</mark>\n'
  await load(p, 'Highlights.md', sample)
  await select(p, '[[#Highlights|Alias]]')
  await p.locator('[data-panel="color"]').click()
  await p.locator('.amx-color-popover [role="tab"]').nth(1).click()
  await p.locator('[data-color-value="accent"]').click()
  await settle(p)
  const highlighted = pm + ' mark[data-hl="accent"] .wikilink'
  check('highlight applies to the visible wiki alias', await p.locator(highlighted).textContent() === 'Alias')
  await p.keyboard.press('ControlOrMeta+z')
  await settle(p)
  check('undo removes the wiki highlight', await p.locator(highlighted).count() === 0)
  await p.keyboard.press('ControlOrMeta+Shift+z')
  await settle(p)
  const reopened = await p.evaluate(() => window.__upage.probe.serializeNow())
  check('redo preserves the wiki anchor and alias', reopened.includes('[[#Highlights|Alias]]</mark>'))
  await load(p, 'ReopenHighlights.md', reopened)
  const more = p.locator(pm + ' .wikilink.amx-obs-hl')
  const resting = await more.evaluate(e => getComputedStyle(e).backgroundColor)
  await select(p, '[[#Another|More]]')
  check('selection stays visible over ==wiki highlights==', await more.evaluate((e, bg) =>
    e.hasAttribute('data-range-selected') && getComputedStyle(e).backgroundColor !== bg, resting))
  await p.keyboard.press('ArrowRight')
  for (const mode of ['dark', 'light']) {
    await p.evaluate(async mode => {
      document.documentElement.style.removeProperty('--signal-pick')
      ;(await import('/src/theme/loader.ts')).applyTheme('genesis-2', 'cream', 'cream', mode)
      document.querySelector('.am-app').dataset.mode = mode
    }, mode)
    await settle(p)
    for (const surface of [pm, '[data-reading-surface] .ProseMirror']) {
      if (surface !== pm) await p.locator('[data-reading-toggle]').click()
      await p.locator(surface + ' mark').first().waitFor()
      const wiki = await p.locator(surface + ' .wikilink').evaluateAll(links => Object.fromEntries(links.map(el =>
        [el.textContent, { ink: getComputedStyle(el).color, parent: getComputedStyle(el.parentElement).color,
          fill: el.closest('mark')?.dataset.hl, obs: el.classList.contains('amx-obs-hl') }])))
      check(`${mode} ${surface} wiki highlights survive reopen`, wiki.Alias.fill === 'accent' && wiki.More.obs)
      check(`${mode} ${surface} wiki text respects foreground and fixed fill`,
        wiki.Missing.ink === wiki.Missing.parent && wiki.Bright.ink === 'rgb(0, 0, 0)')
      check(`${mode} ${surface} currentColor fill does not hide wiki text`, wiki.Dynamic.ink !== wiki.Dynamic.parent)
      const marks = await p.locator(surface + ' mark').evaluateAll(els => Object.fromEntries(els.map(el => [el.textContent, {
        ink: getComputedStyle(el).color, parent: getComputedStyle(el.parentElement).color, bg: getComputedStyle(el).backgroundColor,
      }])))
      for (const key of ['world', 'Default', 'Yellow', 'Blue', 'Link', 'Custom']) {
        check(`${mode} ${surface} ${key} keeps its text color`, marks[key].ink === marks[key].parent)
      }
      check(`${mode} ${surface} dark fills have light ink`, ['Dark', 'Opaque', 'Navy', 'HSL'].every(key => marks[key].ink === 'rgb(255, 255, 255)'))
      check(`${mode} ${surface} light fills keep dark ink`, ['Light', 'Orange'].every(key => marks[key].ink === 'rgb(0, 0, 0)'))
      if (surface === pm) {
        for (const key of ['Yellow', 'Blue', 'Link', 'Orange', 'Custom']) {
          await select(p, key)
          const { ink, bg } = marks[key]
          await p.waitForFunction(({ ink, bg }) => {
            const el = document.querySelector('.itb-color-cur')
            return el && getComputedStyle(el).color === ink && getComputedStyle(el).backgroundColor === bg
          }, { ink, bg }, { timeout: 3000 })
          check(`${mode} toolbar previews ${key} text and fill`, true)
        }
        await p.keyboard.press('ArrowRight')
      }
    }
    await p.evaluate(() => window.__upage.probe.setReading(false))
    await p.locator('[data-reading-surface]').waitFor({state:'detached'})
  }
}
async function main() {
  const browser = await chromium.launch({executablePath:findChromium(),headless:true})
  try {
    const p = await browser.newPage({locale:'zh-CN',viewport:{width:1200,height:850}})
    p.on('pageerror',e => { errors.push(e.message); console.error('renderer:',e.message) })
    await p.goto(origin+'?upage&upane&useed='+encodeURIComponent('# Acceptance\n\nHello world\n\nTail\n'))
    await p.waitForSelector(pm,{timeout:120000}); await settle(p)
    await select(p,'Hello')
    await p.locator('[data-panel="color"]').click()
    await p.locator('.amx-color-popover').waitFor()
    check('compact independent color popover', (await p.locator('.amx-color-popover').boundingBox()).width < 310)
    await settle(p); await p.screenshot({path:path.join(shots,'colors-light.png')})
    await p.locator('[data-color-value="accent"]').click()
    await settle(p)
    check('accent text applies to selected text', await p.locator(`${pm} [data-amx-fg="var(--signal)"]`).textContent() === 'Hello')
    await p.evaluate(()=>document.documentElement.style.setProperty('--signal-pick','#117733'))
    check('text accent follows the configured emphasis color', await p.locator(`${pm} [data-amx-fg="var(--signal)"]`).evaluate(e=>getComputedStyle(e).color)==='rgb(17, 119, 51)')
    await select(p,'world')
    await p.locator('[data-panel="color"]').click()
    await p.locator('.amx-color-popover [role="tab"]').nth(1).click()
    await p.locator('[data-color-value="accent"]').click()
    await settle(p)
    check('accent fill is semantic rather than a fixed blue', await p.locator(`${pm} [data-amx-bg="var(--amx-accent-fill)"]`).count() === 1)
    await p.waitForTimeout(1100)
    const saved = await p.evaluate(() => window.__upage.writes.at(-1)?.text)
    check('accent marks persist in Markdown', saved.includes('var(--signal)') && saved.includes('var(--amx-accent-fill)'))
    await load(p,'Reopen.md',saved)
    check('accent marks survive reopen', await p.locator(`${pm} [data-amx-bg]`).count() === 1)
    await select(p,'Hello'); await p.locator('[data-panel="color"]').focus(); await p.keyboard.press('Enter')
    await p.keyboard.press('End'); await p.keyboard.press('Enter')
    check('keyboard reaches custom colors', await p.locator('.amx-palette-custom').count()===1)
    await p.keyboard.press('Escape')
    await p.locator('[data-more]').click(); await p.locator('.amx-palette-custom input:not([type="color"])').fill('#123abc')
    check('custom input retains editor selection and palette', await p.locator('.amx-palette-custom').count() === 1)
    await p.keyboard.press('Escape'); check('custom Escape returns one level', await p.locator('[data-more]').count() === 1)
    await p.keyboard.press('Escape'); check('palette Escape restores editor focus', await p.locator(pm).evaluate(e=>e.contains(document.activeElement)))
    await checkHighlights(p, saved)
    await load(p,'Card.md','# Card\n\nWhole block\n')
    await hover(p,`${pm} > p`); await p.locator('.unified-gutter .drag-handle').click()
    await p.locator('[data-sub="turnInto"]').click(); await p.locator('.unified-block-submenu [data-kind="card"]').click()
    await settle(p); await hover(p,`${pm} .amx-ucard`); await p.locator('.unified-gutter .drag-handle').click()
    await p.locator('[data-act="blockColor"]').click(); await p.locator('[data-color-value="accent"]').click(); await settle(p)
    check('block accent applies through the existing card persistence', await p.locator('.amx-ucard[data-color="accent"]').count()===1)
    await p.waitForTimeout(1100)
    const cardSaved = await p.evaluate(()=>window.__upage.writes.at(-1)?.text)
    check('card accent saves in frontmatter', cardSaved.includes('accent'))
    await load(p,'CardReopen.md',cardSaved)
    check('card accent survives reopen', await p.locator('.amx-ucard[data-color="accent"]').count()===1)
    await load(p,'Plus.md','# Plus\n\nOriginal\n\nTail\n')
    await hover(p,`${pm} > p`); await p.locator('.unified-gutter .block-add:not(.block-fold)').click()
    await p.locator('.slash-query').waitFor(); await p.locator('.slash-query').fill('no matching query')
    check('plus picker query never enters document', !await p.locator(pm).textContent().then(t=>t.includes('/')||t.includes('matching')))
    await p.keyboard.press('Escape')
    check('cancel leaves an empty paragraph', await p.locator(`${pm} > p`).count() === 3)
    await p.keyboard.press('Meta+z'); await settle(p)
    check('one Undo removes the whole plus insertion', await p.locator(`${pm} > p`).count() === 2)
    await hover(p,`${pm} > p`); await p.locator('.unified-gutter .block-add:not(.block-fold)').click()
    await p.locator('.slash-query').fill('todo'); await p.keyboard.press('Enter'); await settle(p)
    check('picker applies an actual todo block', await p.locator(`${pm} li[data-checked]`).count() === 1)
    await load(p,'Lists.md','# Lists\n\n4. Alpha\n5. Beta\n\nInterlude\n\n1. Gamma\n2. Delta\n')
    await hover(p,`${pm} > ol:last-of-type li:first-child p`); await p.locator('.unified-gutter .drag-handle').click()
    await p.locator('[data-act="listContinue"]').click(); await settle(p)
    check('continue previous list starts at six', await p.locator(`${pm} > ol:last-of-type`).getAttribute('start') === '6')
    await p.waitForTimeout(1100)
    const listSaved = await p.evaluate(()=>window.__upage.writes.at(-1)?.text)
    check('continued number saved as Markdown', /6\.\s+Gamma/.test(listSaved))
    await load(p,'Math.md','# Formula\n\nValue $\\frac{x}{y} + \\alpha_1$ and text.\n')
    await select(p,'frac',true); await settle(p)
    check('math editing colors commands and delimiters', await p.locator('.math-source-command').count() === 2 && await p.locator('.math-source-delimiter').count() > 0)
    await p.screenshot({path:path.join(shots,'math-light.png')})
    for (const skin of ['coral','teal']) {
      await p.evaluate(async skin => (await import('/src/theme/loader.ts')).applyTheme('genesis-2',skin,skin,'dark'),skin)
      await select(p,'text'); await p.locator('[data-panel="color"]').click()
      await p.screenshot({path:path.join(shots,`colors-dark-${skin}.png`)})
      await p.keyboard.press('Escape')
    }
    await p.setViewportSize({width:390,height:844})
    await select(p,'text'); await p.locator('[data-panel="color"]').click(); await settle(p)
    const box = await p.locator('.amx-color-popover').boundingBox()
    check('phone color sheet fits screen bottom', box.x >= 0 && box.x+box.width<=391 && box.y>300)
    await p.screenshot({path:path.join(shots,'colors-phone.png')}); await p.close()
    const s = await browser.newPage({locale:'zh-CN',viewport:{width:850,height:750}})
    s.on('pageerror',e=>errors.push(e.message))
    await s.goto(new URL('/interactions-harness.html',origin).href)
    await s.locator('[data-sel-id="deep2"]').waitFor({timeout:120000})
    check('grandchildren stay inside recursive tree', await s.locator('[data-sel-id]').count() === 6)
    const pads=await s.locator('[data-sel-id]').evaluateAll(es=>Object.fromEntries(es.map(e=>[e.dataset.selId,parseFloat(getComputedStyle(e).paddingLeft)])))
    check('indent capped after three levels', pads.child>pads.root && pads.grand>pads.child && pads.deep===pads.deep2)
    await s.locator('[data-sel-id="child"] .t2s-kids').click(); await settle(s)
    check('collapse hides all descendants', await s.locator('[data-sel-id="deep2"]').count()===0)
    await s.evaluate(()=>window.__interactions.add()); await s.locator('[data-sel-id="new"]').waitFor()
    check('new branch reveals all ancestors', await s.locator('[data-sel-id="grand"]').isVisible())
    await s.waitForTimeout(1000); await s.screenshot({path:path.join(shots,'sessions-light.png')})
    await s.evaluate(()=>window.__interactions.filter(true)); await settle(s)
    check('filtered child exposes parent navigation', await s.locator('.t2s-branch-path button').count()===2)
    await s.locator('.t2s-branch-path button').last().click()
    check('source path navigates to actual parent', await s.locator('[data-sel-id="grand"].active').count()===0)
    await s.goto(new URL('/interactions-harness.html?phone&dark&skin=teal',origin).href)
    await s.setViewportSize({width:390,height:844}); await s.locator('.t2s-branch-open').first().waitFor()
    check('hidden phone branches surface running descendants', await s.locator('[data-sel-id="grand"] .t2s-st.run').count()===1)
    await s.evaluate(()=>window.__interactions.pin('child')); await settle(s)
    check('pinned phone child moves to pinned section', await s.locator('[data-sel-id]').first().getAttribute('data-sel-id')==='child')
    check('pinned child appears only once', await s.locator('[data-sel-id="child"]').count()===1)
    await s.evaluate(()=>window.__interactions.pin('child')); await settle(s)
    await s.locator('.t2s-branch-open').first().click(); await settle(s)
    check('phone opens a deeper branch with breadcrumb', await s.locator('.t2s-branch-path button').count()>0 && await s.locator('[data-sel-id="deep"]').isVisible())
    await s.screenshot({path:path.join(shots,'sessions-phone-dark.png')})
    await s.close(); check('no renderer errors', errors.length===0)
  } finally {
    fs.writeFileSync(path.join(shots,'report.json'),JSON.stringify({passes,errors},null,2))
    await browser.close()
  }
}
main().catch(e=>{console.error(e);process.exitCode=1})
