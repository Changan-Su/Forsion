/** 选项自选颜色(DbColumn.optionColors)的颜色名与色板类。颜色名是落盘值:沿用整块颜色的九色名,另加 brown。 */
import { BLOCK_COLOR_NAMES } from '../markdown/blockColor'

export const OPTION_COLOR_NAMES = [...BLOCK_COLOR_NAMES, 'brown'] as const
export type OptionColorName = (typeof OPTION_COLOR_NAMES)[number]

/** 颜色名 → amadeus-host.css 里 .amx-chip-c* 的编号。c10(棕)只能自选,不进按顺序 / 按文字取色的池子:
 *  进了池子,没选过颜色的选项会跟着换色。 */
const CHIP_OF: Record<OptionColorName, number> = {
  red: 0, orange: 1, yellow: 2, green: 3, teal: 4, blue: 5, purple: 6, magenta: 7, grey: 8, brown: 10,
}
export const optionColorClass = (name: OptionColorName): string => `amx-chip-c${CHIP_OF[name]}`

/** 这个选项自选的颜色;没选过 / 不认识的颜色名 → undefined(按没选过处理)。 */
export const optionColorOf = (label: string, colors?: Record<string, string>): OptionColorName | undefined => {
  const name = colors && Object.hasOwn(colors, label) ? colors[label] : undefined
  return OPTION_COLOR_NAMES.find((n) => n === name)
}

/** 改一个选项的颜色;name 缺 = 回到按顺序取色。清空后整个字段不落盘。 */
export const withOptionColor = (colors: Record<string, string> | undefined, label: string, name?: OptionColorName): Record<string, string> | undefined => {
  const next = Object.fromEntries(Object.entries(colors ?? {}).filter(([k]) => k !== label))
  if (name) next[label] = name
  return Object.keys(next).length ? next : undefined
}
