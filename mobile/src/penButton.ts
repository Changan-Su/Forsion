/** 手写笔按键:原生侧(PenButtonPlugin.kt)读到按下 / 松开,转成页面事件给白板(Forsion-Xuan 的 src/penButton.ts 收,
 *  映射成哪个工具也在那里定)。白板开着时才让原生去听:平时笔发来的翻页键照旧是翻页键。
 *  浏览器、iOS、没有这个插件的旧原生壳:什么都不做,白板退回读笔自己的指针事件。 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'

interface PenButtonPlugin {
  listen(o: { on: boolean }): Promise<void>
  addListener(event: 'button', cb: (e: { id: 'primary' | 'secondary'; down: boolean }) => void): Promise<PluginListenerHandle>
}

export function installPenButton(plugin: PenButtonPlugin | null = Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('PenButton') ? registerPlugin<PenButtonPlugin>('PenButton') : null): void {
  if (!plugin) return
  void plugin.addListener('button', (e) => window.dispatchEvent(new CustomEvent('forsion:penbutton', { detail: { id: e.id, down: e.down } }))).catch(() => {})
  // 页面自己重载后原生还记着上一份文档的开关,先关掉
  void plugin.listen({ on: false }).catch(() => {})
  window.addEventListener('forsion:penbutton-want', (e) => {
    void plugin.listen({ on: (e as CustomEvent<{ on?: unknown }>).detail?.on === true }).catch(() => {})
  })
}
