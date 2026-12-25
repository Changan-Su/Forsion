/** Forsion 自己的窗口:焦点在哪种元素上。在**焦点所在的那个 frame** 里跑(插件 iframe 里的框也得到真答案);
 * 只有确认是可写文本框('text')才写 —— 'frame'(焦点在拿不到的子 frame 里)/ 探测失败都当看不清,不写(可能是密码框)。
 * 主世界里跑,插件能骗它,骗了也只是把字写进 Forsion 自己的窗口。 */
export const FIELD_PROBE = `(() => {
  let a = document.activeElement
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement
  if (!a || a === document.body || a === document.documentElement) return 'none'
  if (a.tagName === 'IFRAME' || a.tagName === 'WEBVIEW') return 'frame'
  if (a.tagName === 'INPUT') {
    const t = (a.getAttribute('type') || 'text').toLowerCase()
    if (t === 'password') return 'secure'
    return ['text', 'search', 'url', 'email', 'tel', ''].includes(t) && !a.readOnly && !a.disabled ? 'text' : 'none'
  }
  if (a.tagName === 'TEXTAREA') return a.readOnly || a.disabled ? 'none' : 'text'
  return a.isContentEditable ? 'text' : 'none'
})()`
