import { it, expect } from 'vitest'
import type { ProductSummary } from '../../../../shared/products'
import { newBoard } from '../imageStudio/model'
import { recentCreations } from './recentCreations'

it('interleaves existing projects and boards without changing either source', () => {
  const app = { kind: 'web', name: 'Tides', updatedAt: 30 } as ProductSummary
  const plugin = { kind: 'plugin', name: 'Counter', updatedAt: 10 } as ProductSummary
  const board = { ...newBoard('Tides poster'), updatedAt: 20 }
  const products = [plugin, app]
  const get = (kind: string, q = '') => recentCreations(products, [board], kind, q)
  expect(get('all')).toEqual([{ product: app }, { board }, { product: plugin }])
  expect(products).toEqual([plugin, app])
  expect(get('image', ' TIDES ')).toEqual([{ board }])
  expect(get('plugin', 'Tides')).toEqual([])
  expect(get('web')).toEqual([{ product: app }])
  expect(recentCreations(products, [], 'all', 'poster')).toEqual([])
})
