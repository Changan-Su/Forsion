// Forsion add-on entry. The host injects ctx and retains the returned disposer.
const review = ctx.base.view('review')
const button = document.createElement('button')
button.type = 'button'
button.className = 'fc-btn ghost sm'
const t = (zh, en) => ctx.getLocale?.() === 'en' ? en : zh
const warn = (zh, en) => ctx.notify(t(zh, en), { level: 'warning' })
let active = null
function render() {
  button.textContent = active ? t('停止', 'Stop') : t('朗读', 'Read aloud')
  button.setAttribute('aria-label', button.textContent)
}
function face() {
  return (review.text('.fc-divider + .fc-face') ?? review.text('.fc-card > .fc-face') ?? '').trim()
}
function finish(utterance, cancel) {
  if (!active || active.utterance !== utterance) return
  clearInterval(active.watch)
  active = null
  render()
  if (cancel) window.speechSynthesis?.cancel()
}
function unavailable() {
  warn('没有可用的本机语音，请检查系统语音设置。', 'No local voice is available. Check your system speech settings.')
}
function toggle() {
  if (active) return finish(active.utterance, true)
  const text = face()
  if (!text) return warn('当前卡面没有可朗读的文字。', 'There is no text to read on this face.')
  const synth = window.speechSynthesis
  if (!synth || !window.SpeechSynthesisUtterance) return unavailable()
  if (synth.speaking || synth.pending) return warn('请等其他朗读结束。', 'Wait for other speech to finish.')
  const language = /[\u3400-\u9fff]/.test(text) ? 'zh' : 'en'
  const voices = synth.getVoices().filter(v => v.localService && v.lang.toLowerCase().split(/[-_]/)[0] === language)
  const voice = voices.find(v => v.default) || voices[0]
  if (!voice) return unavailable()
  const utterance = new window.SpeechSynthesisUtterance(text)
  utterance.voice = voice
  utterance.lang = voice.lang
  utterance.onend = () => finish(utterance, false)
  utterance.onerror = () => {
    if (active?.utterance !== utterance) return
    finish(utterance, false)
    warn('朗读失败，请检查系统语音。', 'Playback failed. Check your system voices.')
  }
  // The base can replace the review DOM without remounting the add-on.
  const watch = setInterval(() => {
    if (!button.isConnected || face() !== text) finish(utterance, true)
  }, 150)
  active = { utterance, watch }
  render()
  try { synth.speak(utterance) } catch { utterance.onerror() }
}
render()
window.speechSynthesis?.getVoices() // Prime asynchronous voice discovery.
button.addEventListener('click', toggle)
review.insert('.fc-hdr', button, { id: 'read-aloud' })
const unsubscribe = ctx.subscribeLocale?.(render)
return () => {
  unsubscribe?.()
  button.removeEventListener('click', toggle)
  if (active) finish(active.utterance, true)
}
