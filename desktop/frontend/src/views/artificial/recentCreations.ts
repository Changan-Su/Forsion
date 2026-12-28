import type { ProductSummary } from '../../../../shared/products'
import type { ImageBoard } from '../imageStudio/model'
type Row = { product: ProductSummary } | { board: ImageBoard }
export function recentCreations(products: ProductSummary[], boards: ImageBoard[], filter: string, query: string): Row[] {
  const needle = query.trim().toLocaleLowerCase()
  return [
    ...products.map((product) => ({ item: product, kind: product.kind, row: { product } })),
    ...boards.map((board) => ({ item: board, kind: 'image', row: { board } })),
  ]
    .filter(({ item, kind }) => (filter === 'all' || filter === kind) && item.name.toLocaleLowerCase().includes(needle))
    .sort((a, b) => b.item.updatedAt - a.item.updatedAt || a.item.name.localeCompare(b.item.name))
    .map((entry) => entry.row)
}
