import React, { forwardRef, type HTMLAttributes } from 'react'
import './surface.css'

export type SurfaceType = 'list' | 'card' | 'group'
export type SurfaceElevation = 'flat' | 'low' | 'raised'
export interface SurfaceProps extends HTMLAttributes<HTMLDivElement> {
  type: SurfaceType
  elevation?: SurfaceElevation
}

/** The single child is the content container. A group separates its direct rows. */
export const Surface = forwardRef<HTMLDivElement, SurfaceProps>(function Surface(
  { type, elevation = type === 'card' ? 'low' : 'flat', className, ...props }, ref,
) {
  return <div {...props} ref={ref} className={`lcl-surface ${className ?? ''}`}
    data-surface={type} data-elevation={elevation} />
})
