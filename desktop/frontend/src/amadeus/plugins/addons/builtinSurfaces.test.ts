// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountBuiltinSurface, type BuiltinSurfaceSpec, type BuiltinSurfaceState } from './builtinSurfaces'

const own = '[data-forsion-builtin-addon]'
const hidden = '[data-forsion-replaced]'
const pending = async (): Promise<void> => { for (let i = 0; i < 4; i++) await Promise.resolve() }
const releases: (() => void)[] = []
const badge = (text: string) => {
  const el = document.createElement('span')
  el.textContent = text
  return el
}
function mount(spec: Partial<BuiltinSurfaceSpec> = {}) {
  const states: BuiltinSurfaceState[] = []
  const error = vi.fn()
  const release = mountBuiltinSurface({
    selector: 'article > h2', position: 'after', render: () => badge('addon'),
    status: s => states.push(s), error, ...spec,
  })
  releases.push(release)
  return { states, error, release }
}
afterEach(() => {
  for (const release of releases.splice(0)) release()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('built-in UI add-ons', () => {
  it('removes the replacement if a later host class forces the original to be visible', async () => {
    document.body.innerHTML = '<article><h2>Native</h2></article>'
    const target = document.querySelector('h2')!
    const original = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
      el === target && el.classList.contains('visible') ? { display: 'flex' } as CSSStyleDeclaration : original(el, pseudo))
    const { states } = mount({ position: 'replace' })
    expect(states.at(-1)).toBe('attached')
    target.classList.add('visible')
    await pending()
    expect(states.at(-1)).toBe('faulted')
    expect(document.body.textContent).toBe('Native')
    expect(target.hasAttribute('data-forsion-replaced')).toBe(false)
  })

  it('follows a future page with no extension slots across redraws and portals', async () => {
    document.body.innerHTML = '<div id="root"></div>'
    const page = document.createElement('article')
    const ext = mount()
    document.getElementById('root')!.append(page)
    for (let i = 0; i < 24; i++) {
      page.innerHTML = `<h2>Page ${i}</h2>`
      await pending()
      expect(document.querySelectorAll(own)).toHaveLength(1)
      expect(page.querySelector('h2')!.nextElementSibling?.textContent).toBe('addon')
    }
    page.remove()
    await pending()
    expect(page.querySelector(own)).toBeNull()
    document.body.append(page)
    await pending()
    expect(ext.states).toEqual(['pending', 'attached', 'pending', 'attached'])
    ext.release()
    expect(page.innerHTML).toBe('<h2>Page 23</h2>')
  })

  it('restores the current original when a unique target becomes ambiguous or its guard changes', async () => {
    document.body.innerHTML = '<article><h2 role="heading">Old</h2></article>'
    const first = document.querySelector('h2')!
    const ext = mount({ position: 'replace', guard: '[role="heading"]' })
    expect(getComputedStyle(first).display).toBe('none')
    first.textContent = 'Updated'
    const other = first.cloneNode(true) as HTMLElement
    first.after(other)
    await pending()
    expect(ext.states.at(-1)).toBe('ambiguous')
    expect(document.querySelector(`${own}, ${hidden}`)).toBeNull()
    other.remove()
    await pending()
    expect(first.matches(hidden)).toBe(true)
    first.setAttribute('role', 'button')
    await pending()
    expect(ext.states.at(-1)).toBe('incompatible')
    expect(first.matches(hidden)).toBe(false)
    first.setAttribute('role', 'heading')
    await pending()
    first.style.display = 'flex'
    ext.release()
    expect(document.querySelector('h2')).toBe(first)
    expect(first.textContent).toBe('Updated')
    expect(getComputedStyle(first).display).toBe('flex')
  })

  it('invalidates only recycled rows and aborts their resources on disposal', async () => {
    document.body.innerHTML = '<ol><li data-book="A"></li><li data-book="B"></li></ol>'
    const [a, b] = [...document.querySelectorAll('li')]
    const stopped: string[] = []
    const ext = mount({
      selector: 'ol > li', position: 'end', each: true, keyAttribute: 'data-book',
      render: (row, signal) => {
        const id = row.dataset.book!
        signal.addEventListener('abort', () => stopped.push(id))
        return badge(id)
      },
    })
    const stable = b.firstElementChild
    document.querySelector('ol')!.prepend(b)
    a.dataset.book = 'C'
    await pending()
    expect(a.textContent).toBe('C')
    expect(b.firstElementChild).toBe(stable)
    expect(stopped).toEqual(['A'])
    b.remove()
    await pending()
    expect(stopped).toEqual(['A', 'B'])
    a.removeAttribute('data-book')
    await pending()
    expect(ext.states.at(-1)).toBe('incompatible')
    expect(stopped).toEqual(['A', 'B', 'C'])
    expect(a.childNodes.length).toBe(0)
    ext.release()
    expect(stopped).toHaveLength(3)
  })

  it('restores the original on simultaneous or overlapping replacements and resumes after resolution', () => {
    document.body.innerHTML = '<article><h2 id="title">Title</h2></article>'
    const first = mount({ position: 'replace' })
    const second = mount({ selector: '#title', position: 'replace' })
    expect(first.states.at(-1)).toBe('conflict')
    expect(second.states.at(-1)).toBe('conflict')
    expect(document.querySelector(`${own}, ${hidden}`)).toBeNull()
    second.release()
    expect(first.states.at(-1)).toBe('attached')
    const outer = mount({ selector: 'article', position: 'replace' })
    expect(outer.states.at(-1)).toBe('conflict')
    expect(first.states.at(-1)).toBe('conflict')
    expect(document.querySelector(`${own}, ${hidden}`)).toBeNull()
    first.release()
    expect(outer.states.at(-1)).toBe('attached')
    expect(document.querySelector('article')!.matches(hidden)).toBe(true)
  })

  it('lets multiple contributors share the same positions without recursion or deleting one another', async () => {
    document.body.innerHTML = '<article><h2>A</h2><h2>B</h2></article>'
    const ext = mount({ each: true, position: 'after', render: () => document.createElement('h2') })
    const other = mount({ each: true, position: 'after' })
    const inner = mount({ each: true, position: 'start' })
    const parent = mount({ selector: 'article', position: 'end' })
    await pending()
    expect(document.querySelectorAll(own)).toHaveLength(7)
    const headings = document.querySelectorAll('article > h2')
    document.querySelector('article')!.prepend(headings[2])
    await pending()
    expect(document.querySelectorAll(own)).toHaveLength(7)
    parent.release()
    ext.release()
    other.release()
    await pending()
    expect(document.querySelectorAll(`h2 > ${own}`)).toHaveLength(2)
    inner.release()
    expect(document.body.innerHTML).toBe('<article><h2>B</h2><h2>A</h2></article>')
  })

  it('blocks sensitive areas and relinquishes existing replacements when a protected descendant appears', async () => {
    document.body.innerHTML = '<section><article><h2>A</h2></article></section>'
    const ext = mount({ selector: 'section', position: 'replace' })
    const area = document.querySelector('article')!
    area.setAttribute('data-forsion-protected', '')
    await pending()
    expect(ext.states.at(-1)).toBe('incompatible')
    const render = vi.fn(() => badge('unsafe'))
    const deep = mount({ render })
    expect(deep.states).toEqual(['incompatible'])
    for (const cls of ['approval-card', 't2c-stop', 'settings-sub--amadeus-plugins', 'ribbon-account', 'cm-content', 'ProseMirror']) {
      area.className = cls
      area.removeAttribute('data-forsion-protected')
      await pending()
      expect(document.querySelector(`${own}, ${hidden}`)).toBeNull()
    }
    expect(render).not.toHaveBeenCalled()
    area.removeAttribute('class')
    await pending()
    expect(deep.states.at(-1)).toBe('attached')
  })

  it('never inserts into saved document content, void controls or the original-only entry', () => {
    document.body.innerHTML = [
      '<article contenteditable=""><h2>Note</h2></article>',
      '<article contenteditable="plaintext-only"><h2>Draft</h2></article>',
      '<article contenteditable="false"><h2>Outside</h2></article>',
      '<input/><textarea></textarea><img/>',
      '<aside><button aria-controls="settings-nav-subitems-amadeus-plugins">Settings</button></aside>',
    ].join('')
    const ext = mount({ position: 'end', each: true })
    expect(ext.states).toEqual(['attached'])
    expect(document.querySelectorAll(own)).toHaveLength(1)
    expect(document.querySelector('[contenteditable="false"]')!.querySelector(own)).toBeTruthy()
    expect(mount({ selector: 'input, textarea, img', each: true, position: 'start' }).states).toEqual(['incompatible'])
    expect(mount({ selector: 'aside', position: 'replace' }).states).toEqual(['incompatible'])
    expect(mount({ selector: 'aside > button', position: 'replace' }).states).toEqual(['incompatible'])
  })

  it('honors host display overrides and retries when the original can be hidden', async () => {
    document.body.innerHTML = '<article><h2 style="display:flex!important">Original</h2></article>'
    const ext = mount({ position: 'replace' })
    expect(ext.states).toEqual(['incompatible'])
    expect(document.querySelector(own)).toBeNull()
    const original = document.querySelector('h2')!
    original.style.removeProperty('display')
    await pending()
    expect(ext.states.at(-1)).toBe('attached')
    original.style.setProperty('display', 'grid', 'important')
    await pending()
    expect(ext.states.at(-1)).toBe('incompatible')
    expect(document.querySelector(own)).toBeNull()
    expect(original.style.display).toBe('grid')
  })

  it('tracks style guards and key changes, and discovers host nodes moved out of plug-in content', async () => {
    document.body.innerHTML = '<section data-forsion-addon="other"><article><h2>Note</h2></article></section>'
    const ext = mount({ guard: '[style]', keyAttribute: 'style', render: el => badge(el.style.display) })
    const original = document.querySelector('h2')!
    expect(ext.states).toEqual(['pending'])
    document.body.append(original.parentElement!)
    await pending()
    expect(ext.states.at(-1)).toBe('incompatible')
    original.style.display = 'flex'
    await pending()
    expect(document.querySelector(own)?.textContent).toBe('flex')
    original.style.display = 'grid'
    await pending()
    expect(document.querySelector(own)?.textContent).toBe('grid')
  })

  it('cleans copied markup on immediate teardown without deleting unrelated host nodes', () => {
    document.body.innerHTML = '<article><h2>Original</h2></article>'
    const ext = mount({ position: 'replace' })
    const clone = document.querySelector('article')!.cloneNode(true)
    document.body.append(clone)
    const unrelated = document.createElement('div')
    unrelated.innerHTML = '<span data-forsion-builtin-addon="host">Host</span><span data-forsion-replaced="host">Other</span>'
    document.body.append(unrelated)
    ext.release()
    expect(document.querySelectorAll('article')[1].innerHTML).toBe('<h2>Original</h2>')
    expect(unrelated.textContent).toBe('HostOther')
    expect(unrelated.querySelector(hidden)?.getAttribute('data-forsion-replaced')).toBe('host')
  })

  it('does not resurrect a rule disposed during its own render', async () => {
    let signal: AbortSignal | undefined
    const ext = mount({ render(_target, lifetime) {
      signal = lifetime
      ext.release()
      return badge('late')
    } })
    document.body.innerHTML = '<article><h2>Page</h2></article>'
    await pending()
    expect(signal?.aborted).toBe(true)
    expect(document.querySelector(own)).toBeNull()
    expect(ext.states).toEqual(['pending'])
  })

  it('reaches late matches through ancestor changes without scanning unrelated views', async () => {
    document.body.innerHTML = '<main><button data-key="A+~:B"></button></main><aside></aside>'
    const ext = mount({ selector: '.ready > [data-key="A+~:B"]', position: 'before' })
    const scan = vi.spyOn(document.body, 'querySelectorAll')
    document.querySelector('main')!.className = 'ready'
    await pending()
    expect(ext.states).toEqual(['pending', 'attached'])
    document.querySelector('aside')!.append(badge('unrelated'))
    await pending()
    expect(scan).not.toHaveBeenCalled()
    document.querySelector('main')!.className = ''
    await pending()
    expect(ext.states.at(-1)).toBe('pending')
  })

  it('does not hide the original when rendering fails, and leaves other rules active', () => {
    document.body.innerHTML = '<article><h2>A</h2></article>'
    const ext = mount({ position: 'replace', render: () => { throw new Error('broken') } })
    const bad = mount({ position: 'replace', render: () => document.querySelector('h2')! })
    const other = mount()
    expect(ext.states).toEqual(['faulted'])
    expect(ext.error).toHaveBeenCalledOnce()
    expect(bad.states).toEqual(['faulted'])
    expect(other.states).toEqual(['attached'])
    expect(document.querySelector(hidden)).toBeNull()
    expect(document.querySelector('h2')?.textContent).toBe('A')
  })

  it('rejects unstable selectors and nested controls, preserving host reactions', () => {
    document.body.innerHTML = '<button><span>Open</span></button>'
    for (const selector of ['button:first-child', 'button + button', 'button:has(span)', 'button ~ span']) {
      expect(mount({ selector }).states).toEqual(['faulted'])
    }
    expect(mount({ selector: 'button > span', render: () => document.createElement('button') }).states).toEqual(['faulted'])
    expect(document.body.innerHTML).toBe('<button><span>Open</span></button>')
  })

  it('stops a placement loop and tears down the observer after the last rule', async () => {
    document.body.innerHTML = '<article><h2>A</h2></article>'
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
    const loop = mount({ position: 'replace' })
    for (let i = 0; i < 110 && document.querySelector(own); i++) {
      document.querySelector(own)!.remove()
      await pending()
    }
    expect(loop.states.at(-1)).toBe('faulted')
    expect(loop.error).toHaveBeenCalledOnce()
    expect(document.querySelector(hidden)).toBeNull()
    expect(disconnect).toHaveBeenCalled()
  })
})
