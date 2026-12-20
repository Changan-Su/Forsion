import type { ProductProfile } from '../../shared/product'

declare const __FORSION_PRODUCT__: ProductProfile | undefined

// Browser-provided runtime profiles must never enable a desktop entry or override its first frame.
export const buildProduct = typeof __FORSION_PRODUCT__ === 'undefined' ? undefined : __FORSION_PRODUCT__
export const isolatedDesktop = buildProduct?.isolated === true
export const productBrand = isolatedDesktop ? buildProduct?.branding : undefined
