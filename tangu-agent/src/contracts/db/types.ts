export type CellValue = string | number | boolean | string[] | null;

/** 单元格的求值类型;自定义列类型由调用方折算成其中一个。 */
export type ColumnType = 'text' | 'number' | 'checkbox' | 'date' | 'select' | 'multiselect' | 'url' | 'page';

/** 视图筛选条件(op 语义见 viewQuery.ts)。 */
export interface DbViewFilter {
  colId: string;
  op: string;
  /** empty / notempty / checked / unchecked 不用 value。 */
  value?: CellValue;
}

/** 与 desktop/shared/amadeus/db/schema.ts 的 DbColumn 对齐(引擎只认它需要的字段;字段语义见那边)。
 *  计算列(formula/lookup)相关字段给 共享的 lookup/formula物化用;multiple 给 coerceCell。 */
export interface DbColumn {
  id: string;
  name: string;
  type: string;
  options?: string[];
  width?: number;
  /** type='formula':表达式源码。 */
  formula?: string;
  /** type='rowlink':目标表路径;type='lookup' 反向模式(与 lookupBackCol 同在):要扫的目标表。 */
  refDb?: string;
  /** type='rowlink':多选(cell 为 string[]);缺 = 单选(cell 为 string)。 */
  multiple?: boolean;
  /** type='lookup' 正向:本表 rowlink 列 id。 */
  lookupRel?: string;
  /** type='lookup' 反向:目标表里指回本表的 rowlink 列 id。 */
  lookupBackCol?: string;
  /** type='lookup':目标表里要引用的列 id。 */
  lookupCol?: string;
  /** type='lookup':聚合方式(清单见 formula.ts 的 LOOKUP_AGGS);缺 = first。 */
  lookupAgg?: string;
  /** type='lookup' 反向模式:'links' = 可编辑投影列(值 = 指回本行的目标行 id 数组,cell 不落盘;
   *  动作写它 = 翻译成对侧表的 rowlink 写,见 automationDbAction)。 */
  lookupKind?: 'links';
  /** type='autonumber':显示前缀(cell 仍存纯数字)。 */
  prefix?: string;
  /** type='rowlink':目标行用哪一列当标题;缺 = 目标表首列。 */
  titleCol?: string;
  /** 选项值 → 显示名 / 颜色名(见 schema.ts)。 */
  optionLabels?: Record<string, string>;
  optionColors?: Record<string, string>;
  /** 数字显示格式(只影响显示)。 */
  precision?: number;
  unitPrefix?: string;
  unitSuffix?: string;
}
export interface DbRow {
  id: string;
  cells: Record<string, CellValue>;
  /** 记录页正文。 */
  body?: string;
}
export interface DbFile {
  version: number;
  name: string;
  /** 存在 = 「笔记视图」:行来自文件夹里的笔记,`rows` 恒为空。自动化一律拒绝这种库。 */
  source?: { folder: string };
  columns: DbColumn[];
  rows: DbRow[];
  views?: unknown[];
  /** Stable table identity (desktop schema DbFile.tableId); host-owned, keep it as read. */
  tableId?: string;
}
