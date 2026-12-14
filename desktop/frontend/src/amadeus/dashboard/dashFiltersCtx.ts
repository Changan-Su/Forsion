/** 仪表盘页面级筛选的下发接缝:宿主(DashboardGridView)供值,数据消费方(多维表 chart
 *  视图等)可选消费。默认空 = 非仪表盘宿主(笔记嵌入 / 独立 tab / 画布版)零感知。 */
import type { DbFile } from '@amadeus-shared/db/schema'
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { DashFilter } from '@amadeus-shared/dashboardData'

export const DashFiltersCtx = createContext<DashFilter[]>([])

type Fields = DbFile['columns']
type Subscribe = (columns: Fields) => () => void
export const DashFieldsCtx = createContext<Subscribe | null>(null)

// Report only mounted consumers. Unrelated tabs can retain entries in the
// global DB cache indefinitely, and a table can switch out of chart mode.
export function useDashFields(columns: Fields | undefined) {
  const register = useContext(DashFieldsCtx)
  const key = register && columns && JSON.stringify(columns.map(c => [c.name, c.type, c.options]))
  useEffect(() => {
    if (columns && register) return register(columns)
  }, [register, key]) // eslint-disable-line react-hooks/exhaustive-deps
}

export function useDashSources() {
  const [sources, set] = useState<Fields[]>([])
  const register = useCallback<Subscribe>(columns => {
    const fields = [...columns]
    set(prev => [...prev, fields])
    return () => set(prev => prev.filter(item => item !== fields))
  }, [])
  return { sources, register }
}
