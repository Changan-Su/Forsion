/** One observer per renderer. New views and portals need no registration. */
export type BuiltinSurfaceState = 'attached' | 'pending' | 'ambiguous' | 'conflict' | 'incompatible' | 'faulted'
export type BuiltinSurfacePosition = 'before' | 'after' | 'start' | 'end' | 'replace'
export interface BuiltinSurfaceSpec {
  selector: string
  guard?: string
  position: BuiltinSurfacePosition
  each?: boolean
  keyAttribute?: string
  render(target: HTMLElement, signal: AbortSignal): HTMLElement
  status(state: BuiltinSurfaceState): void
  error(error: unknown): void
}

const OWN = 'data-forsion-builtin-addon'
const REPLACED = 'data-forsion-replaced'
const CONTRIBUTIONS = `[${OWN}], [data-forsion-addon]`
const PROTECTED = [
  '[data-forsion-protected]', '[data-plugin-view-host]', '[role="alertdialog"]', 'input[type="password"]',
  '[contenteditable]:not([contenteditable="false"])', '.ProseMirror', '.cm-content', '.monaco-editor',
  '.settings-sub--amadeus-plugins', '[aria-controls="settings-nav-subitems-amadeus-plugins"]',
  '[data-settings-tab="amadeus-plugins"]', '[data-settings-nav-child="pl-forsion"]', '[data-settings-sub="pl-forsion"]',
  '[data-setting-anchor="plugin-addons"]', '[data-plugin-addons]', '[data-plugin-addons-switch]', '[data-id="rb-settings"]',
  '.account-card', '.account-pop', '.ribbon-account', '.settings-sub--forsion', '[data-ob-account]', '.olk',
  '[data-connector-login]', '[data-connector-action="login"]', '.wechat-login-box', '.ssync-auth-code',
  '.t2c-stop', '.t2c-apv', '.approval-card', '.ibx-approval', '.apvr-modal', '.mode-approval-row', '[data-pane="approval"]',
  '[data-dm-shield]', '[data-ultra-confirm]', '.mk-src-confirm', '.mk-chat-confirm', '[data-grant-confirm]',
].join(',')
const INTERACTIVE = 'button, a[href], [role="button"], input, select, textarea, [contenteditable="true"]'
const UNSAFE_CONTENT = 'script, style, link, base, meta, iframe, object, embed, webview'
const NO_CHILDREN = 'input, textarea, select, option, area, br, col, hr, img, source, track, wbr'
const positions = new Set(['before', 'after', 'start', 'end', 'replace'])

interface Item {
  node: HTMLElement
  key: string | null
  controller: AbortController
}
interface Rule {
  spec: BuiltinSurfaceSpec
  matches: Set<HTMLElement>
  items: Map<HTMLElement, Item>
  state?: BuiltinSurfaceState
  writes: number
}

const rules = new Set<Rule>()
const owners = new Map<HTMLElement, Rule>()
const replaced = new Map<HTMLElement, Item>()
let sheet: HTMLStyleElement | undefined
let observer: MutationObserver | undefined
let reconciling = false
let queued = false
let resetScheduled = false
let marker = ''

// Positional selectors can point at a different host element after inserting a sibling.
// With static selectors only a changed element and its descendants can gain a match.
function checkSelector(selector: string): void {
  const syntax = selector.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '')
  if (!syntax.trim() || /[:+\\]|~(?!=)|\/\*/.test(syntax) || /data-forsion-(?:builtin-addon|replaced)/i.test(syntax)) {
    throw new TypeError('Use tags, classes, IDs, attributes, descendants or direct children in a built-in selector')
  }
  document.body.matches(selector)
}

function eligible(target: HTMLElement, position: BuiltinSurfacePosition): boolean {
  if (target.id === 'root' || target.closest(PROTECTED) || target.matches(UNSAFE_CONTENT)) return false
  if (position === 'start' || position === 'end') return !target.matches(NO_CHILDREN)
  if (position !== 'replace') return true
  if (target.hasAttribute(REPLACED) && target.getAttribute(REPLACED) !== marker) return false
  if (target.style.getPropertyPriority('display') === 'important' && target.style.display !== 'none') return false
  return !target.querySelector(PROTECTED)
}

function find(rule: Rule, roots: ReadonlySet<Element>): void {
  const { selector } = rule.spec
  for (const el of rule.matches) {
    if (!document.body.contains(el) || !el.matches(selector) || el.closest(CONTRIBUTIONS)) rule.matches.delete(el)
  }
  const add = (el: Element): void => {
    if (el instanceof HTMLElement && !el.closest(CONTRIBUTIONS)) rule.matches.add(el)
  }
  for (const root of roots) {
    if (root !== document.body && root.matches(selector)) add(root)
    for (const el of root.querySelectorAll(selector)) add(el)
  }
}

function remove(rule: Rule, target: HTMLElement, item: Item): void {
  rule.items.delete(target)
  owners.delete(item.node)
  if (replaced.get(target) === item) {
    replaced.delete(target)
    if (target.getAttribute(REPLACED) === marker) target.removeAttribute(REPLACED)
  }
  item.node.remove()
  item.controller.abort()
}

function release(rule: Rule): void {
  rules.delete(rule)
  for (const [target, item] of rule.items) remove(rule, target, item)
  rule.matches.clear()
  if (!replaced.size) { sheet?.remove(); sheet = undefined }
  if (!rules.size && observer) {
    const pending = observer.takeRecords()
    observer.disconnect()
    observer = undefined
    // A synchronous clone followed by immediate disable can precede observer delivery.
    for (const record of pending) for (const node of record.addedNodes) {
      if (node instanceof Element && document.body.contains(node)) cleanCopies(node)
    }
  }
}

function notify(rule: Rule, state: BuiltinSurfaceState): void {
  if (rule.state === state) return
  rule.state = state
  rule.spec.status(state)
}

function fault(rule: Rule, error: unknown): void {
  release(rule)
  notify(rule, 'faulted')
  rule.spec.error(error)
}

function create(rule: Rule, target: HTMLElement, key: string | null): Item | undefined {
  const { spec } = rule
  const controller = new AbortController()
  try {
    const node = spec.render(target, controller.signal)
    if (!rules.has(rule)) { controller.abort(); return }
    if (!(node instanceof HTMLElement) || node.ownerDocument !== document || node.parentNode || owners.has(node)
      || node.matches(UNSAFE_CONTENT) || node.querySelector(UNSAFE_CONTENT)) {
      throw new TypeError('A built-in add-on must return a fresh, detached HTML element without scripts, styles or embedded documents')
    }
    const parent = spec.position === 'start' || spec.position === 'end' ? target : target.parentElement
    if (parent?.closest(INTERACTIVE) && (node.matches(INTERACTIVE) || node.querySelector(INTERACTIVE))) {
      throw new TypeError('Cannot nest an interactive control inside another control')
    }
    node.setAttribute(OWN, marker)
    const item = { node, key, controller }
    rule.items.set(target, item)
    owners.set(node, rule)
    return item
  } catch (error) {
    controller.abort()
    throw error
  }
}

// Other contributions can share this position. Skip them when checking the nearest host sibling.
function place(position: BuiltinSurfacePosition, target: HTMLElement, item: Item): boolean {
  const { node } = item
  const inside = position === 'start' || position === 'end'
  const forward = position === 'start' || position === 'after'
  let next = inside ? (forward ? target.firstChild : target.lastChild) : (forward ? target.nextSibling : target.previousSibling)
  while (next instanceof HTMLElement && owners.has(next)) {
    if (next === node) return false
    next = forward ? next.nextSibling : next.previousSibling
  }
  switch (position) {
    case 'start': target.prepend(node); break
    case 'end': target.append(node); break
    case 'after': target.after(node); break
    default: target.before(node)
  }
  return true
}

function attach(rule: Rule, target: HTMLElement, verify: HTMLElement[]): boolean {
  const { position, keyAttribute } = rule.spec
  const key = keyAttribute ? target.getAttribute(keyAttribute) : null
  const prev = rule.items.get(target)
  if (prev && prev.key !== key) remove(rule, target, prev)
  if (!rules.has(rule)) return false
  const item = rule.items.get(target) ?? create(rule, target, key)
  if (!item || !rules.has(rule)) return false
  if (!document.body.contains(target)) return true // A render that keeps replacing the target also counts toward the loop limit.
  const moved = place(position, target, item)
  if (position !== 'replace' || !rules.has(rule)) return moved
  // React keeps updating the original, including its own hidden and display settings.
  if (!sheet?.isConnected) {
    sheet = document.createElement('style')
    sheet.textContent = `[${REPLACED}="${marker}"]{display:none!important}`
    document.head.append(sheet)
  }
  if (!item.node.isConnected) throw new Error('The replacement was removed while mounting')
  replaced.set(target, item)
  verify.push(target)
  if (target.hasAttribute(REPLACED)) return moved
  target.setAttribute(REPLACED, marker)
  return true
}

function burst(rule: Rule): void {
  if (++rule.writes > 100) throw new Error('The host repeatedly removed this built-in add-on in the same task')
  if (resetScheduled) return
  resetScheduled = true
  setTimeout(() => {
    resetScheduled = false
    for (const r of rules) r.writes = 0
  }, 0)
}

function reconcile(roots: ReadonlySet<Element> = new Set()): void {
  if (reconciling) {
    if (!queued) queueMicrotask(() => { queued = false; reconcile() })
    queued = true
    return
  }
  reconciling = true
  try {
    const plans = new Map<Rule, { targets: Set<HTMLElement>; state: BuiltinSurfaceState }>()
    const claims = new Map<HTMLElement, Rule[]>()
    for (const rule of [...rules]) {
      if (!rules.has(rule)) continue
      try {
        const { each, position, guard, keyAttribute } = rule.spec
        find(rule, rule.state ? roots : new Set([document.body]))
        const matches = [...rule.matches]
        const available = matches.filter(el => eligible(el, position))
        const state = !matches.length ? 'pending'
          : !each && matches.length > 1 ? 'ambiguous'
            : !available.length || available.some(el => (guard && !el.matches(guard)) || (keyAttribute && !el.hasAttribute(keyAttribute)))
              ? 'incompatible' : 'attached'
        const targets = new Set(state === 'attached' ? available : [])
        plans.set(rule, { targets, state })
        if (position === 'replace') for (const el of targets) {
          const list = claims.get(el) ?? []
          list.push(rule)
          claims.set(el, list)
        }
      } catch (error) { fault(rule, error) }
    }
    // Overlapping replacements have no safe order, even if the selectors differ.
    const conflict = (el: HTMLElement): void => {
      for (const rule of claims.get(el)!) {
        const plan = plans.get(rule)!
        plan.state = 'conflict'
        plan.targets.delete(el)
      }
    }
    for (const [el, list] of claims) {
      if (list.length > 1) conflict(el)
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (claims.has(p)) { conflict(p); conflict(el) }
      }
    }
    for (const [rule, { targets }] of plans) {
      for (const [target, item] of rule.items) if (!targets.has(target)) remove(rule, target, item)
    }
    for (const [rule, { targets, state }] of plans) {
      if (!rules.has(rule)) continue
      try {
        let wrote = false
        const verify: HTMLElement[] = []
        for (const target of targets) if (attach(rule, target, verify)) wrote = true
        // Batch style reads after all rows have been inserted, before reporting success.
        if (verify.some(el => replaced.has(el) && getComputedStyle(el).display !== 'none')) throw new Error('The original could not be hidden')
        if (wrote) burst(rule)
        if (rules.has(rule)) notify(rule, state)
      } catch (error) { fault(rule, error) }
    }
    if (!replaced.size) { sheet?.remove(); sheet = undefined }
  } finally { reconciling = false }
}

// Copied markup must not keep a stale add-on or hide an unowned copy of the original.
function cleanCopies(root: Element): void {
  const clean = (el: Element): void => {
    if (!(el instanceof HTMLElement)) return
    if (el.getAttribute(OWN) === marker && !owners.has(el)) el.remove()
    if (el.getAttribute(REPLACED) === marker && !replaced.has(el)) el.removeAttribute(REPLACED)
  }
  clean(root)
  for (const el of root.querySelectorAll(`[${OWN}],[${REPLACED}]`)) clean(el)
}

function changed(records: MutationRecord[]): void {
  let dirty = false
  const roots = new Set<Element>()
  for (const record of records) {
    const el = record.target
    if (!(el instanceof Element) || !document.body.contains(el)) continue
    if (el.closest(CONTRIBUTIONS) && record.attributeName !== 'data-forsion-addon') continue
    if (record.type === 'attributes') {
      if (record.attributeName === REPLACED && (el.getAttribute(REPLACED) === marker) === replaced.has(el as HTMLElement)) continue
      if (record.attributeName === 'style' && ![...rules].some(({ spec, matches }) =>
        /\[\s*style\b/i.test(spec.selector) || /\[\s*style\b/i.test(spec.guard ?? '') ||
        spec.keyAttribute?.toLowerCase() === 'style' || (spec.position === 'replace' && matches.has(el as HTMLElement)))) continue
      roots.add(el)
    } else {
      for (const added of record.addedNodes) {
        if (!(added instanceof Element) || (added instanceof HTMLElement && owners.has(added))) continue
        cleanCopies(added)
        if (document.body.contains(added)) roots.add(added)
      }
      if (record.removedNodes.length) dirty = true
    }
  }
  if (roots.size > 1) for (const root of roots) {
    for (let parent = root.parentElement; parent; parent = parent.parentElement) {
      if (roots.has(parent)) { roots.delete(root); break }
    }
  }
  if (dirty || roots.size) reconcile(roots)
}

export function mountBuiltinSurface(spec: BuiltinSurfaceSpec): () => void {
  const rule: Rule = { spec, matches: new Set(), items: new Map(), writes: 0 }
  try {
    if (!positions.has(spec.position)) throw new TypeError('Invalid built-in add-on position')
    checkSelector(spec.selector)
    if (spec.guard !== undefined) checkSelector(spec.guard)
    if (spec.keyAttribute !== undefined && !/^[a-zA-Z_][\w.-]*$/.test(spec.keyAttribute)) throw new TypeError('Invalid key attribute')
    if (!observer) {
      marker ||= crypto.randomUUID()
      observer = new MutationObserver(changed)
      observer.observe(document.body, { childList: true, attributes: true, subtree: true })
    }
    rules.add(rule)
    reconcile()
  } catch (error) { fault(rule, error) }
  return () => {
    if (!rules.has(rule)) return
    release(rule)
    if (rules.size) reconcile()
  }
}
