/** Run against a built Desktop with the devlock held. Optional argv[2] saves visual comparison crops. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { launch, boot } = require('./lib/uiux-electron.cjs')
const { NESTED_SANDBOX_ARGS } = require('./lib/launch-electron.cjs')

const longName = 'Deepseek 4.1 Flash (Fast) · Long Context Preview'
const models = [
  { id: 'm1', name: longName, provider: 'deepseek', source: 'forsion', modelType: 'llm', contextWindow: 512_000, maxContextWindow: 1_000_000, multiplier: 0.3, tags: [{ text: 'fast', color: 'amber' }] },
  { id: 'm2', name: 'Auto', provider: 'deepseek', source: 'forsion', modelType: 'llm', multiplier: 1 },
]
const session = {
  id: 'model-name-preview', title: 'Model name preview', summary: '', archived: false, model_id: 'm1',
  agent_config: { thinkingLevel: 'high' }, projectless: true, project_path: null, project_name: null,
  created_at: '2026-11-28 09:00:00', updated_at: '2026-11-28 09:00:00',
}

const geometry = locator => locator.evaluate(button => {
  const label = button.querySelector('.model-name')
  const outer = label.getBoundingClientRect()
  const inner = label.firstElementChild.getBoundingClientRect()
  return {
    spill: label.scrollWidth - label.clientWidth, clip: outer.right, end: inner.right,
    start: inner.left, mode: getComputedStyle(label).textOverflow,
    accessories: [...button.querySelectorAll('.model-tag, .model-multiplier, .mi-check, .pill-model-effort, svg')].map(el => {
      const box = el.getBoundingClientRect()
      return [box.x, box.width]
    }),
  }
})

async function main() {
  const { app, win, close } = await launch({
    tag: 'model-name-preview', overrideHome: true, fixtures: { agents: [], sessions: [session] },
    stubOverride: ({ path: route }) => route === '/agent/models' ? {
      models, defaultModelId: 'm1', directProviders: [], contextWindowCap: 272_000, modelOverridesWritable: true,
    } : undefined,
    args: ['--use-mock-keychain', ...NESTED_SANDBOX_ARGS],
  })
  try {
    await boot(app, win, { space: 'tangu', width: 1280, height: 820 })
    await win.locator('.t2s-srow, .t2o-row').filter({ hasText: session.title }).first().click()
    const pill = win.locator('.t2c-row .model-pill-btn:visible').first()
    await pill.getByText(longName, { exact: true }).waitFor()
    const menu = win.locator('.composer-menu--model:visible')
    const settings = menu.locator('.cm-model-row')
    const catalog = menu.locator('.cm-sub[data-pane="model"]')
    const choice = catalog.locator('.model-menu-option').filter({ hasText: longName })
    const short = catalog.locator('.model-menu-option').filter({ hasText: 'Auto' })
    const away = () => win.mouse.move(440, 54)
    const reveal = async (button, activate, key) => {
      const inner = button.locator('.model-name-text')
      const idle = await geometry(button)
      assert.ok(idle.spill > 1 && idle.mode === 'ellipsis', key + ' starts clipped with ellipsis')
      await activate()
      await button.locator('.model-name.is-scrolling').waitFor({ timeout: 4000 })
      const animations = await inner.evaluate(async node => {
        const active = node.getAnimations()
        await Promise.all(active.map(animation => animation.finished))
        return active.map(animation => animation.effect.getTiming().iterations)
      })
      assert.deepEqual(animations, [1], key + ' runs exactly once')
      const shown = await geometry(button)
      assert.ok(shown.start < idle.start && Math.abs(shown.end - shown.clip) <= 1.5, key + ' reaches the entire suffix: ' + JSON.stringify(shown))
      assert.deepEqual(shown.accessories, idle.accessories, key + ' leaves accessories in place')
    }

    await reveal(pill, () => pill.hover(), 'pill')
    await away()
    assert.equal(await pill.locator('.model-name.is-scrolling').count(), 0, 'leaving resets the capsule')
    await pill.click()
    await settings.waitFor()
    await win.waitForTimeout(500)
    await reveal(settings, () => settings.hover(), 'model settings row')
    await catalog.waitFor()
    await away()
    assert.equal(await settings.locator('.model-name.is-scrolling').count(), 0, 'leaving resets the settings row')
    await short.hover()
    await win.waitForTimeout(450)
    assert.equal(await short.locator('.model-name.is-scrolling').count(), 0, 'short names stay still')

    assert.ok(await choice.locator('.model-tag').isVisible())
    assert.equal(await choice.locator('.model-multiplier').innerText(), '0.30x')
    assert.equal(await choice.locator('.mi-check').innerText(), '✓')
    const focusChoice = async () => {
      await away()
      await short.focus()
      await win.keyboard.press('Shift+Tab')
      assert.equal(await choice.evaluate(node => node === document.activeElement), true)
    }
    await reveal(choice, focusChoice, 'keyboard-focused model option')
    await win.keyboard.press('Tab')
    assert.equal(await choice.locator('.model-name.is-scrolling').count(), 0, 'blur resets the model option')
    await away()

    const out = process.argv[2]
    if (out) {
      fs.mkdirSync(out, { recursive: true })
      for (const [mode, skin] of [['dark', 'ink'], ['light', 'cream'], ['light', 'sage']]) {
        await win.evaluate(({ mode, skin }) => {
          const root = document.documentElement
          root.classList.toggle('dark', mode === 'dark')
          root.dataset.mode = mode
          root.dataset.skin = skin
          root.dataset.bg = skin
        }, { mode, skin })
        await win.keyboard.press('Tab')
        await choice.hover()
        await choice.locator('.model-name.is-scrolling').waitFor({ timeout: 4000 })
        await choice.locator('.model-name-text').evaluate(node => node.getAnimations()[0].finished.then(() => {}))
        await win.locator('.t2-chat-view:visible').first().screenshot({ path: path.join(out, skin + '-name-end.png') })
        await away()
      }
    }

    await win.emulateMedia({ reducedMotion: 'reduce' })
    await choice.hover()
    const tip = win.locator('.model-name-tip[data-open]')
    await tip.waitFor()
    assert.equal(await tip.innerText(), longName)
    assert.equal(await choice.locator('.model-name.is-scrolling').count(), 0, 'reduced motion displays the complete name statically')
    await away()
    await tip.waitFor({ state: 'hidden' })
    await short.click()
    await pill.getByText('Auto', { exact: true }).waitFor()
    assert.equal(await pill.locator('.model-name.is-scrolling').count(), 0, 'selection updates the pill without animating a short name')
    console.log('PASS capsule, settings, model list, stable accessories, short names, keyboard, reduced motion, model selection')
  } finally {
    await close()
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
