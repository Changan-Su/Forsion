# Motion in the views you draw

Required for every view a plugin draws itself. Data-only themes, plugins that only add commands, and views made entirely of host parts need nothing extra.

## When something moves

| Moment | How | Written with |
|---|---|---|
| Next page, next question | the new content fades in and rises 8px; the old one is simply gone | keyframes; `data-motion="enter"` when it arrives as one block (the host's rises 4px) |
| A list arriving row by row after an action | the same, each row 25ms after the one before; from the sixth on together with the fifth | keyframes plus a delay |
| Right, wrong, done, failed | colour fades to its new value, the check mark fades in; a wrong row shakes sideways once (±4px) | keyframes |
| The same thing changing place | it slides from the old position to the new one | keyframes plus the distance |
| Progress | from the previous length to the new one | keep the node, `transition` |
| An image or content that arrives late | reserve its place, fade it in when it is there | `data-motion="enter"` |
| Opening / closing a block | expand / collapse | `data-motion="collapse"` and `"chevron"` |
| Playing, processing | its small icon loops while it lasts, then stops | looping keyframes |

Stays still: content that is there when the view opens, is restored or scrolls in; the view root (the host fades views in); menus, tooltips and dialogs of the host (they have their own motion).

The host attributes are described in [host-ui-mounts.md](host-ui-mounts.md), "Motion the host applies for you". Use them before writing keyframes.

## Rules

- Tokens only: `--duration-instant` / `--duration-fast` / `--duration-slow` (100 / 150 / 250ms); `--ease-surface` to appear, `--ease-exit` to leave, `--ease-calm` for colour and opacity, `--ease-drawer` for large layout moves.
- One change is over within 250ms, delays included. Loops are the exception.
- Never block input while something moves. A new action starts its own motion at once.
- Only what just happened moves. Ticking a row moves that row, not the page.
- Animate opacity, `translate`, `scale`, colour. Not width, height, margins. A custom property animates only after `@property` registers its type (rolling numbers, tints).
- Two animations on one element must not write the same property: the later one replaces the earlier one. Entrance on `translate`, shake on `transform`, both listed in one `animation` if they can overlap.
- No setting for motion strength or on / off: the user picks that in Settings › Appearance. Don't read or write `data-motion-theme` / `data-motion-fade` on `<html>`; `ctx.app.motion?.()` tells you what you need.

## Two traps

1. **A `transition` does nothing across a full redraw.** `el.innerHTML = …` replaces the nodes, and the new ones start in their final state: a progress bar with `transition: width .3s` in a page that is redrawn on every click has never moved. Build what changes continuously (a progress bar) once, outside the part you redraw, and change only its style; where you redraw, use keyframes and attach them only when the change has just happened. Without that check every later redraw plays them again. When a redraw lands in the middle of a motion, letting the new node start at its final state is fine; to carry on instead, read `row.getAnimations()[0]?.currentTime` before the redraw and subtract it from the delay afterwards (delays may be negative), not a clock of your own.
2. **Under reduced motion, staggered rows show up late.** With the system's reduced motion or Forsion's "Fade only" on, the host cuts durations to almost zero but leaves delays alone, so rows with a delay stay invisible until it is over. Attach none of it when `ctx.app.motion?.().reduce` is true (it covers both switches; older hosts: `prefers-reduced-motion`).

## Copy this

A list with pages, check marks and a progress bar. Use your own class and keyframe prefix.

```js
ctx.addStyle(`
.pk-bar { height: 6px; border-radius: var(--radius-pill); background: var(--overlay-medium); overflow: hidden; }
.pk-bar i { display: block; height: 100%; background: var(--accent); transform-origin: 0 0; transition: scale var(--duration-slow) var(--ease-surface); }
@keyframes pk-in { from { opacity: 0; translate: 0 8px; } }
.pk-row[data-in] { animation: pk-in var(--duration-fast) var(--ease-surface) calc(var(--i) * 25ms) backwards; }
`)
ctx.registerView({ id: 'packing', title: { zh: '行李清单', en: 'Packing list' }, mount(el) {
  const items = Array.from({ length: 12 }, (_, i) => ({ name: `Item ${i + 1}`, done: false }))
  const root = el.appendChild(document.createElement('div'))
  root.innerHTML = '<div class="pk-bar"><i></i></div><div class="pk-list"></div><button class="btn sm pk-next">Next page</button>'
  const bar = root.querySelector('i'), list = root.querySelector('.pk-list')
  let page = 0, just = null                       // just: what has just happened; the next redraw uses it up
  const calm = () => ctx.app.motion?.().reduce ?? matchMedia('(prefers-reduced-motion: reduce)').matches

  function draw() {
    const now = calm() ? null : just; just = null // cleared at once: drawing the same page again replays nothing
    bar.style.scale = `${items.filter((x) => x.done).length / items.length} 1` // always the same node, so a transition is enough
    list.innerHTML = items.slice(page * 5, page * 5 + 5)
      .map((x) => `<div class="pk-row"><button class="btn ghost sm">${x.done ? '✓' : '○'}</button> ${x.name}</div>`).join('')
    list.querySelectorAll('.pk-row').forEach((row, i) => {
      if (now === 'page') { row.style.setProperty('--i', Math.min(i, 4)); row.dataset.in = '' } // new page: one row after another
      if (now === i) row.firstChild.dataset.motion = 'enter' // ticked: only this mark, with the host's own motion
      row.onclick = () => { const x = items[page * 5 + i]; x.done = !x.done; just = i; draw() }
    })
  }
  root.querySelector('.pk-next').onclick = () => { page = (page + 1) % 3; just = 'page'; draw() }
  draw()
  return () => root.remove()
} })
```

The same thing changing place (a word sliding from the question to its card): measure before and after the redraw. The interface can be zoomed, so divide by `currentCSSZoom`.

```js
// CSS: @keyframes pk-move { from { translate: var(--dx) var(--dy); } }
//      .pk-word[data-move] { animation: pk-move var(--duration-slow) var(--ease-surface); }
const was = box.querySelector('.pk-word')?.getBoundingClientRect() // still moving from last time? this is where it is now, and it goes on from there
redraw()
const word = box.querySelector('.pk-word')
if (was && word && !calm()) {
  const is = word.getBoundingClientRect(), z = word.currentCSSZoom || 1
  word.style.setProperty('--dx', `${(was.left - is.left) / z}px`)
  word.style.setProperty('--dy', `${(was.top - is.top) / z}px`)
  word.dataset.move = ''
}
```

A wrong answer, and an icon while sound plays:

```css
@keyframes pk-shake { 25% { transform: translateX(-4px); } 75% { transform: translateX(4px); } }
.pk-row[data-wrong] { animation: pk-shake var(--duration-slow) var(--ease-calm); }          /* set it only on the redraw right after the answer */
@keyframes pk-pulse { 50% { opacity: 0.3; } }
.pk-speaker[data-playing] { animation: pk-pulse calc(var(--duration-slow) * 3) var(--ease-calm) infinite; } /* remove the attribute when it ends, fails or the view changes */
```

## Before handing over

- Go through every handler that changes what is shown: previous, next, filter, tick, delete, data arriving. Each one takes three steps, as in the example: change the data, set `just`, call the same `draw()`. Without `just` the content is still swapped at once, however good the other motion is. Patching only the clicked row instead of calling `draw()` leaves the progress bar and the count behind.
- `check-plugin.mjs --style` only sees whether there is any motion in the code, not which moment is missing. Don't report motion as done because of it.
- Look at the HTML you redraw: is the progress bar in there, or anything else with a `transition` on its size or position? It never moves. Take it out and build it once.
- Change one small thing (tick, rename): does any other row move?
- With "Fade only" on, is the next page there at once?
- Click "Next page" quickly: does it stall or lose a click?
