/** The compositor surface is fixed during a free Windows Mini grip gesture. */
export interface MiniFreeResizeLayout {
  id: number
  rect: { x: number; y: number; width: number; height: number } | null
  right?: number
  bottom?: number
  viewport?: { width: number; height: number }
  initial?: true
}
