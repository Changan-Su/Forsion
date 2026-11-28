/** Runs in the guest's isolated world. Element references are scoped to one live document and observation. */
export function browserControlPage(args: { action: string; state: string; ref?: string; text?: string; find?: string }) {
  const world = globalThis as typeof globalThis & { browserControlState?: { state: string; elements: { el: Element; identity: string }[] } }
  const compact = (s: string | null | undefined, limit = 180) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, limit)
  const visible = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible'
    && !el.closest('[inert], [aria-hidden="true"]')
  const inputType = (el: Element) => el instanceof HTMLInputElement ? el.type : ''
  const sensitive = (el: Element) => /\b(password|passwd|passcode|payment|card.?number|cvv|cvc|one.?time|otp)\b/i.test([
    inputType(el), el.getAttribute('autocomplete'), el.getAttribute('name'), el.getAttribute('id'),
    el.getAttribute('aria-label'), el.getAttribute('placeholder'),
  ].join(' ').replace(/[_-]/g, ' '))
  if (Array.from(document.querySelectorAll('input[type=password], input[autocomplete=one-time-code], input[autocomplete=cc-number], iframe[src*="checkout"], iframe[src*="payment"], iframe[src*="signin"]')).some(visible)) {
    return { handoff: true }
  }

  const rich = (el: Element) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
  const labels = (el: Element) => rich(el) ? Array.from(el.labels ?? []).map(x => x.textContent).join(' ') : ''
  const label = (el: Element) => compact(el.getAttribute('aria-label') || labels(el)
    || (el instanceof HTMLElement ? el.innerText : el.textContent) || el.getAttribute('placeholder')
    || el.getAttribute('title') || el.getAttribute('name'))
  const identity = (el: Element) => JSON.stringify([label(el), inputType(el), el.getAttribute('href'), el.getAttribute('formaction')])
  const disabled = (el: Element) => el.matches(':disabled, [aria-disabled="true"]')
  if (args.action === 'click' || args.action === 'fill') {
    const stored = world.browserControlState
    world.browserControlState = undefined
    const target = stored?.state === args.state && /^e[1-9]\d*$/.test(args.ref ?? '') ? stored.elements[Number(args.ref!.slice(1)) - 1] : undefined
    const el = target?.el
    if (!(el instanceof HTMLElement) || !el.isConnected || !visible(el) || disabled(el) || target?.identity !== identity(el)) {
      return { error: 'This control changed. Observe the same tab again.' }
    }
    if (sensitive(el) || /\b(place (?:your )?order|pay now|buy now|submit order|confirm (?:your )?(?:order|payment)|complete (?:order|purchase))\b/i.test(label(el))) return { handoff: true }
    if (args.action === 'click') {
      el.click()
    } else {
      if (!rich(el) || el.readOnly || (el instanceof HTMLInputElement && !['text', 'search', 'tel', 'url', 'number'].includes(el.type))) {
        return { error: 'This control is not a supported text field.' }
      }
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, args.text ?? '')
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }
    return { acted: true }
  }

  const body = document.body
  const lines = (body?.getClientRects().length ? body.innerText : '').split(/\n+/).map(line => compact(line, 400)).filter(Boolean)
  const selected = Array.from(document.querySelectorAll('a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=tab]'))
    .filter(el => visible(el) && !sensitive(el))
    .map(el => ({ el, name: label(el), role: el.getAttribute('role') || el.tagName.toLowerCase() }))
    .filter(row => row.name)
  if (!lines.length && !selected.length) {
    world.browserControlState = undefined
    return { pending: true }
  }
  const find = args.find?.toLocaleLowerCase()
  const matchingControls = find ? selected.filter(row => row.name.toLocaleLowerCase().includes(find)) : selected
  const rows = matchingControls.length > 80 ? [...matchingControls.slice(0, 35), ...matchingControls.slice(-45)] : matchingControls
  world.browserControlState = { state: args.state, elements: rows.map(({ el }) => ({ el, identity: identity(el) })) }
  const matches = find ? lines.filter(line => line.toLocaleLowerCase().includes(find)) : lines
  const text = matches.length > 125 ? [...matches.slice(0, 65), ...matches.slice(-60)] : matches
  return {
    controls: rows.map(({ el, name, role }, i) => ({ ref: 'e' + (i + 1), role, name, disabled: disabled(el) || undefined })),
    text: text.join('\n').slice(0, 14_000),
    narrowed: !!find,
  }
}
