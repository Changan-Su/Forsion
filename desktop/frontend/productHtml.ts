
import type { ProductProfile } from '../shared/product'
import { listFonts } from './src/fontPresets'

/** Only a validated name, PNG and preset IDs enter HTML. Localized copy is rendered by React. */
export function productHtml(html: string, profile: ProductProfile): string {
  if (!profile.isolated || !html.includes('<!-- forsion-startup-runtime -->')) return html
  const name = profile.displayName
  if (!html.includes('<title>Forsion</title>')) throw new Error('Missing product title')
  html = html.replace('<title>Forsion</title>', () => '<title>' + name + '</title>')
  const brand = profile.branding
  if (!brand) return html
  const { logo, motion, background, skin, material, font } = brand
  const stacks = Object.fromEntries(listFonts('ui').filter(f => f.source === 'builtin').map(f => [f.id, f.stack]))
  const mark = /<svg class="tangu-splash-logo"[\s\S]*?<\/svg>/
  const icon = /<link rel="icon"[^>]*>/
  const marker = '/* product-appearance */ null'
  if (!mark.test(html) || !icon.test(html) || !html.includes(marker)) throw new Error('Missing product startup template')
  const caption = brand.attribution === 'splash'
    ? '<small><span lang="zh">由 Forsion 提供技术支持</span><span lang="en">Powered by Forsion</span></small>' : ''
  return html
    .replace(icon, () => '<link rel="icon" type="image/png" href="' + logo + '" />')
    .replace(marker, () => JSON.stringify({ background, skin, material, font, stacks }))
    .replace(mark, () => '<div class="product-start" data-product-motion="' + motion + '">' +
      '<img width="88" height="88" alt="" src="' + logo + '" /><strong>' + name + '</strong>' + caption + '</div>')
}
