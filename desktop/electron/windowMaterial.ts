/**
 * 桌面窗口材质桥:渲染层主题只声明「是否需要系统玻璃」,平台细节留在主进程。
 * 纯函数/结构类型刻意不 import electron,方便 Vitest 在 Node 环境验证。
 */

export type WindowMaterial = 'opaque' | 'system-glass'
export type WindowMaterialMode = 'light' | 'dark'

export interface WindowMaterialRequest {
  material: WindowMaterial
  mode: WindowMaterialMode
  /** 当前 skin 解析后的不透明舞台色；供非 macOS / 关闭玻璃时的原生窗口底同步。 */
  backgroundColor?: string
}

export interface MaterialWindow {
  isDestroyed(): boolean
  setBackgroundColor(color: string): void
  setVibrancy(
    type: 'sidebar' | null,
    options?: { animationDuration?: number },
  ): void
  /** Windows 11 22H2+ 的 DWM 系统背景材质(Electron ≥24)。 */
  setBackgroundMaterial?(material: 'none' | 'acrylic'): void
}

/** 应用结果:native = 这扇窗现在真有原生玻璃垫底;supported = 这台机器能开(给设置开关显示原因)。 */
export interface WindowMaterialResult {
  native: boolean
  supported: boolean
}

/** Windows 的 DWM 背景材质要 Windows 11 22H2(内部版本 22621)起才有;更早的系统调了也不生效。 */
export function windowsSupportsBackdrop(release: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(release)
  if (!m) return false
  return Number(m[1]) > 10 || (Number(m[1]) === 10 && Number(m[3]) >= 22621)
}

export function nativeGlassSupported(platform: NodeJS.Platform, release: string): boolean {
  if (platform === 'darwin') return true
  if (platform === 'win32') return windowsSupportsBackdrop(release)
  return false
}

export function parseWindowMaterialRequest(input: unknown): WindowMaterialRequest | null {
  if (!input || typeof input !== 'object') return null
  const material = (input as Record<string, unknown>).material
  const mode = (input as Record<string, unknown>).mode
  const backgroundColor = (input as Record<string, unknown>).backgroundColor
  if (material !== 'opaque' && material !== 'system-glass') return null
  if (mode !== 'light' && mode !== 'dark') return null
  if (backgroundColor !== undefined && (typeof backgroundColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(backgroundColor))) return null
  return backgroundColor ? { material, mode, backgroundColor: backgroundColor.toLowerCase() } : { material, mode }
}

/**
 * macOS 用 sidebar 材质(高透、保留背景色映射的 NSVisualEffectView);Windows 11 22H2+ 用 DWM 的 Acrylic
 * (身后的窗口和壁纸都会被糊进来,最接近 mac 侧栏;Mica 只取壁纸色)。两者都只在页面透明的地方露出来,
 * 和 CSS backdrop-filter 仅取样当前页面内容不同。其余平台 / 旧版 Windows 保持实色窗口底。
 */
export function applyWindowMaterial(
  win: MaterialWindow | null | undefined,
  request: WindowMaterialRequest,
  platform: NodeJS.Platform = process.platform,
  transparentSurface = false,
  release = '',
): WindowMaterialResult {
  const supported = nativeGlassSupported(platform, release)
  if (!win || win.isDestroyed()) return { native: false, supported }
  // Mini draws its own rounded surface. An opaque native backing fills the cut-out
  // corners and the transparent area exposed by docking, regardless of CSS radius.
  if (transparentSurface) {
    if (platform === 'darwin') win.setVibrancy(null)
    win.setBackgroundColor('#00000000')
    return { native: false, supported }
  }
  const solid = request.backgroundColor ?? (request.mode === 'dark' ? '#252327' : '#fbf8f5')
  const wantsGlass = request.material === 'system-glass'

  if (platform === 'win32') {
    if (supported && wantsGlass && win.setBackgroundMaterial) {
      // 窗口底必须全透,DWM 材质才露得出来;页面里不透明的地方(主区纸面)照常盖住它。
      win.setBackgroundColor('#00000000')
      win.setBackgroundMaterial('acrylic')
      return { native: true, supported }
    }
    if (supported) win.setBackgroundMaterial?.('none')
    // 没有原生材质时窗口底跟随当前 skin,不能永远透出 cream 奶油色。
    win.setBackgroundColor(solid)
    return { native: false, supported }
  }

  if (platform !== 'darwin') {
    win.setBackgroundColor(solid)
    return { native: false, supported }
  }

  if (wantsGlass) {
    win.setBackgroundColor('#00000000')
    win.setVibrancy('sidebar', { animationDuration: 180 })
    return { native: true, supported }
  }

  // 先撤原生材质再恢复实色窗口底;主题自身的 body/shell 仍会正常绘制。
  win.setVibrancy(null, { animationDuration: 140 })
  win.setBackgroundColor(solid)
  return { native: false, supported }
}
