const review = ctx.base.view('review')
const en = () => ctx.getLocale?.() === 'en'
const btn = document.createElement('button')
btn.className = 'fc-btn ghost sm'
btn.textContent = en() ? 'Read aloud' : '朗读'
btn.setAttribute('aria-label', btn.textContent)
btn.addEventListener('click', () => {
  const synth = window.speechSynthesis
  if (!synth) {
    ctx.notify?.(en() ? 'Speech is not available here' : '这里没有语音朗读', { level: 'warning' })
    return
  }
  if (synth.speaking) {
    synth.cancel()
    return
  }
  const text = [review.text('.fc-card > .fc-face'), review.text('.fc-divider + .fc-face')]
    .filter(Boolean)
    .join('\n')
  if (!text) return
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = /[\u4e00-\u9fff]/.test(text) ? 'zh-CN' : 'en-US'
  synth.speak(utterance)
})
review.insert('.fc-hdr', btn, { id: 'read-aloud' })
return () => window.speechSynthesis?.cancel()
