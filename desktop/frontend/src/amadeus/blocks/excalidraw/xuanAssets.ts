export function loadXuanAsset(url: string, kind: 'style' | 'script'): Promise<void> {
  return new Promise((resolve, reject) => {
    const node = kind === 'style' ? document.createElement('link') : document.createElement('script')
    if (node instanceof HTMLLinkElement) { node.rel = 'stylesheet'; node.href = url }
    else node.src = url
    node.dataset.xuanAsset = url
    node.onload = () => resolve()
    node.onerror = () => { node.remove(); reject(new Error('Forsion-Xuan: ' + url)) }
    document.head.appendChild(node)
  })
}
