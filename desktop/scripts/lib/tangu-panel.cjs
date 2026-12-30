/** Open an optional Tangu panel from the launcher, or select its existing tab. */
module.exports = async function openTanguPanel(win, type) {
  const names = { workspace: /^(文件|Files)$/, 'tangu-details': /^Tangu (详情|details)$/, outline: /^(大纲|Outline)$/ }
  const edge = win.locator('.dv-edge-right').first()
  if (await edge.getAttribute('aria-pressed') !== 'true') await edge.click()
  const tab = win.locator(`.dv-tab:has(.wb-tab--icon:not(.wb-tab--left)[data-view-type="${type}"])`).first()
  if (!(await tab.isVisible())) {
    await win.locator('.dv-new-tab:visible').first().click()
    await win.locator('.newtab:visible .nt-side .nt-pchip').filter({ hasText: names[type] }).click()
  }
  await tab.waitFor({ timeout: 5000 })
  if (!(await tab.evaluate(el => el.classList.contains('dv-active-tab')))) await tab.click()
  await win.locator(`.dv-active-tab .wb-tab--icon:not(.wb-tab--left)[data-view-type="${type}"]`).first().waitFor()
}
