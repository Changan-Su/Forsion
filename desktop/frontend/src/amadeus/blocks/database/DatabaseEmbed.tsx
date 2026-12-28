import { DatabaseDirectory } from './DatabaseDirectory'
import { useWorkspace } from '@lcl/engine'
import { CombinedView } from './CombinedView'
import { Binding, cellText, Projection, scopedRows, useBinding } from './linkedCards'
import { DashFiltersCtx, useDashFields } from '../../dashboard/dashFiltersCtx'
import { resolveDashFilters } from '@amadeus-shared/dashboardData'
import { basePair } from './combinedRows'
import { InDashboardCard, useDatabaseCore } from '../../plugins/databaseCore'
import { propagateDbViewRename } from '../../lib/dbViewRename'
import { fileReferenceKey } from '../../store/fileIdentity'
/** Database 嵌入(![[xxx.db]]):Notion 式可编辑表格,数据存 vault 内独立 .db JSON 文件。
 *  数据经 dbStore 按 ref 共享 → 同一 db 的多处嵌入(同页多块/多标签)实时互通、写穿防抖落盘。
 *  排序仅视图态不写盘(文件 rows 顺序即规范顺序);列类型切换非破坏(coerceForDisplay 宽容显示)。
 *  弹层(选项/列菜单)用 fixed 定位:表格外层是 overflow 滚动层,absolute 会被裁剪。 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ChangeEvent as ReactChangeEvent, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { createPortal, flushSync } from 'react-dom'
import {
  COLUMN_TYPES,
  DEFAULT_DB_VIEW,
  coerceForDisplay,
  dbId,
  sortsOf,
  viewsOf,
  resolveViewSelector,
  selectorForView,
  patchDbView,
  type CellValue,
  type ColumnType,
  type DbColumn,
  type DbFile,
  type DbRow,
  type DbView,
  type DbViewFilter,
  type DbViewForm,
  type DbViewGantt,
  type DbViewType,
} from '@amadeus-shared/db/schema'
import { FILTER_OPS, OP_LABEL, STAT_LABEL, UNARY_OPS, applyFilters, applySorts, computeStat, statOptionsFor } from '@amadeus-shared/db/viewQuery'
import { evalRowFormulas, isErrorValue, LOOKUP_AGGS, nowStr, renameColumnAndFormulas, todayStr } from '@amadeus-shared/db/formula'
import { computeRowsLookups, isBackLookup } from '@amadeus-shared/db/lookup'
import { backLinkEdit, backLinkSet, isLinksProjection, projectionIssue } from '@amadeus-shared/db/backlink'
import { orderColumns } from '@amadeus-shared/db/viewCols'
import { formatNumber, hasNumberFormat, PRECISION_MAX, PRECISION_MIN } from '@amadeus-shared/db/numberFormat'
import { addFileRefs, fileRefs, removeFileAt } from '@amadeus-shared/db/fileCell'
import { buildDbCsv, csvCellText, csvExportMode, exportCsvFile } from './csvExport'
import './cellFormat.css'
import './readOnlyCells.css'
import './cellInteraction.css'
import './menuSurface.css'
import { dbIcon } from './databaseIcons'
import './databaseSurface.css'
import { RowPeek } from './RowPeek'
import { optionColorClass, optionColorOf, withOptionColor, type OptionColorName } from './optionColors'
import { ListBody } from './ListBody'
import { CellHint, LeftoverText, isValueType, leftoverOf, noteCellValue, noteRaw } from './LeftoverText'
import { FrozenColumns } from './FrozenColumns'
import { copyColumn, insertColumn, renameColumnId } from '@amadeus-shared/db/columnOps'
import { LongTextInput } from './LongTextInput'
import { OptionMenu, type OptionTools } from './OptionMenu'
import { optionRanks } from './optionSort'
import { optionUsage } from '@amadeus-shared/db/options'
import { TypeChange, convertTarget, isConversion, wantsLook } from './TypeChange'
import { convertColumn, type ConvertOptions } from '@amadeus-shared/db/convert'
import { focusGridCell, gridDestination, inSelectGrid, leaveCell } from './cellFocus'
import { cellDraftValue, type GridMove } from './cellInteraction'
import { notifyApp } from '../../../stores/notificationStore'
import { isCoarsePointer } from '../../../touch'
import { BulkBar } from './BulkBar'
import { applyWrites, filterInitial, hasRepeatedIds, isBlank, rawCol, resolveWrites, titleLine, withNewOptions, withSeen, type CellWrite, type ClipGrid, type FitCtx } from './gridClipboard'
import { AllCheck, GridLayer, RowCheck } from './GridLayer'
import { slotOf, type GridShape, type GridSlot } from './gridSelection'
import { cellOfGridInput, useGridSelection } from './useGridSelection'
import { buildTree } from '@amadeus-shared/db/tree'
import { GROUP_TYPES, groupRows, visibleGroups, type RowGroup } from '@amadeus-shared/db/groupRows'
import { foldRows, foldSummary, resolveFold, type FoldUnit } from '@amadeus-shared/db/foldRows'
import { GroupMenu } from './GroupMenu'
import { FoldMenu, FoldMixedCell, foldMixedParts } from './FoldMenu'
import { TableSearch } from './TableSearch'
import { joinRel, toAssetUrl } from '@amadeus-shared/assets'
import { useShallow } from 'zustand/react/shallow'
import { parseCalDate, splitSide } from '@amadeus-shared/db/calDate'
import { fmtCalDateL } from '@amadeus/lib/calDateFmt'
import { cellToFmValue, deriveColumns } from '@amadeus-shared/db/pageFrontmatter'
import { allPropertyTypes, getPropertyType, isStamped, newRowCells, resolveBaseType, usePropertyTypesVersion } from './propertyTypes'
import { RelationPicker } from './propertyTypes.builtins'
import { linkTarget, resolvePageName } from '@amadeus-shared/links'
import { retryDbSave, useDbStore, writePinnedDb } from '../../store/dbStore'
import { forgetUndo, mutateWithUndo, undoGroup, withoutUndo } from '../../store/dbUndo'
import { mutateLinked, setNoteCell } from './undoableEdits'
import { handleUndoKey, keepFocus, useDbUndoKeys, withRowsDeleted, withUndoToast } from './dbUndoKeys'
import { renameDb } from '../../lib/dbFileOps'
import { useNoteViewStore } from '../../store/noteViewStore'
import { usePageStore, useScopedPageStore } from '../../store/pageStore'
import { amadeus } from '../../api'
import { AlertCircle, Settings2, ExternalLink, Plus, Paperclip, ArrowRightLeft, ChevronRight, Download, RotateCw } from 'lucide-react'
import { UploadRing } from '@lcl/components'
import { abandonFailures, forgetUpload, oneSaveAtATime, onBatchSettled, retryUpload, startUpload, uploadBusy, uploadFraction, useUploads } from '../../../services/uploads'
import { openDb } from '../../../amadeusNav'
import { newTabOf } from '../../../views/itemSelect'
import { registerMessages, translate, translateFor, useI18n } from '../../../i18n'
import { calendarSettingsSync, useCalendarConfig, memberOf } from '../../store/calendarConfigStore'
import { HUMAN_CAL } from '../../store/humanCalendarIo'
import { todoTitleColumn } from './todoTitle'
import { inlineMarkdownToPlain, parseInlineMarkdown } from '../../../components/chatbox/chatBoxMarkdown'
import { MemberColPicker } from '../../../views/calendar/MemberColPicker'
import { daysRange, monthGridDays, useWeekStart, weekdays } from '../../../views/calendar/dateUtils'
import { act, actDebounced, shortVal } from '../../../activity/log'
import { OverlayAt } from '../../lib/clampMenu'
import { dropAfter, dropAfterX, moveColumn, moveRow, sameOrder } from './rowOrder'
import { detachLookups, dropSelfRefs, isComputedCol, linkLabel, normDbPath, resolveTreeCol, rowLinkIds, titleColOf, treeColsOf } from './rowLink'
import './treeBody.css'
import {
  DatabaseListViewIcon, DatabaseTableViewIcon,
  FilterIcon, FolderIcon, PlusIcon,
} from '../../components/icons'
import { LostSource } from './LostSource'
import { ChartViewBody, resolveChartGroupCol } from './ChartBody'
import { FormBody } from './FormBody'
import { DbFormFace } from './DbFormFace'
import { FormEditor } from './FormEditor'
import { FormResults } from './FormResults'
import { nextColumnName, renameKeepingTitles } from './formEditorLogic'
import { FormModeSwitch, formScope, seedFormMode, useFormMode } from './formMode'
import { keptOf, useFormPublish } from './useFormPublish'
import { GanttBody } from './GanttBody'
import { ganttDateCols, ganttScaleOf, resolveGanttCols } from './ganttLogic'
import { formColumns, formFields, keepNewColumnsOut, pinFields, withKeep } from '@amadeus-shared/db/formView'
import { DbCompact, type CalendarCompact, type CompactCell, type DbCompactSpec, type KanbanCompact } from './DbCompact'
import { cardDay, staleCondition } from './dbCardParams'
import { DRAFT_VIEW_ID, fileHalf, localView, mergeLocalViews } from './draftViews'
import { CHART_AGGS, CHART_KINDS, chartAggOf, chartKindOf } from '@amadeus-shared/dashboardData'
import { autoColumnWidths, type AutoWidthSample } from './autoColumnWidth'
import { openAppRefInner } from '../../../components/appRefs'
import { firstBodyImage } from './galleryCover'
import { resolveFileLink } from '../../lib/vaultFiles'

registerMessages({
  'dbembed.directory': { zh: '切换多维表与视图', en: 'Open database view' },
  'dbembed.v3': { zh: '文件将升级至 v3，旧版无法打开', en: 'Upgrades file to v3. Older clients cannot open it.' },
  'dbembed.combined': { zh: '组合视图', en: 'Combined view' },
  'dbembed.inactive': { zh: '请启用多维表组合视图插件', en: 'Enable the combined database views plugin' },
  // 列类型 / 视图类型 / 聚合:模块级表只存**键**,文案在渲染时求值(写死字面量会冻在模块加载那一刻)
  'dbembed.type.text': { zh: '文本', en: 'Text' },
  'dbembed.type.number': { zh: '数字', en: 'Number' },
  'dbembed.type.checkbox': { zh: '勾选', en: 'Checkbox' },
  'dbembed.type.date': { zh: '日期', en: 'Date' },
  'dbembed.type.select': { zh: '单选', en: 'Select' },
  'dbembed.type.multiselect': { zh: '多选', en: 'Multi-select' },
  'dbembed.type.url': { zh: '链接', en: 'Link' },
  'dbembed.type.page': { zh: '页面名称', en: 'Page name' },
  'dbembed.type.file': { zh: '附件', en: 'Attachment' },
  'dbembed.type.formula': { zh: '公式', en: 'Formula' },
  'dbembed.type.rowlink': { zh: '关联表', en: 'Relation' },
  'dbembed.type.lookup': { zh: '引用', en: 'Lookup' },
  'dbembed.view.list': { zh: '列表', en: 'List' },
  'dbembed.view.table': { zh: '表格', en: 'Table' },
  'dbembed.view.kanban': { zh: '看板', en: 'Board' },
  'dbembed.view.calendar': { zh: '日历', en: 'Calendar' },
  'dbembed.view.gallery': { zh: '画廊', en: 'Gallery' },
  'dbembed.view.chart': { zh: '图表', en: 'Chart' },
  'dbembed.view.form': { zh: '表单', en: 'Form' },
  'dbembed.view.gantt': { zh: '甘特', en: 'Gantt' },
  'dbembed.agg.first': { zh: '首个', en: 'First' },
  'dbembed.agg.count': { zh: '计数', en: 'Count' },
  'dbembed.agg.sum': { zh: '求和', en: 'Sum' },
  'dbembed.agg.avg': { zh: '平均', en: 'Average' },
  'dbembed.agg.join': { zh: '拼接', en: 'Join' },
  'dbembed.agg.showunique': { zh: '去重后拼接', en: 'Join unique values' },
  'dbembed.agg.unique': { zh: '去重计数', en: 'Count unique values' },
  'dbembed.agg.empty': { zh: '空值计数', en: 'Count empty' },
  'dbembed.agg.notempty': { zh: '非空计数', en: 'Count not empty' },
  'dbembed.agg.pctempty': { zh: '空值占比', en: 'Percent empty' },
  'dbembed.agg.pctnotempty': { zh: '非空占比', en: 'Percent not empty' },
  'dbembed.agg.median': { zh: '中位数', en: 'Median' },
  'dbembed.agg.min': { zh: '最小值', en: 'Min' },
  'dbembed.agg.max': { zh: '最大值', en: 'Max' },
  'dbembed.agg.earliest': { zh: '最早日期', en: 'Earliest date' },
  'dbembed.agg.latest': { zh: '最晚日期', en: 'Latest date' },
  'dbembed.agg.checked': { zh: '已勾选计数', en: 'Count checked' },
  'dbembed.agg.unchecked': { zh: '未勾选计数', en: 'Count unchecked' },
  'dbembed.agg.pctchecked': { zh: '已勾选占比', en: 'Percent checked' },
  'dbembed.agg.pctunchecked': { zh: '未勾选占比', en: 'Percent unchecked' },
  'dbembed.chartKind.bar': { zh: '条形', en: 'Bar' },
  'dbembed.chartKind.line': { zh: '折线', en: 'Line' },
  'dbembed.chartKind.donut': { zh: '环形', en: 'Donut' },
  'dbembed.chartAgg.count': { zh: '计数行', en: 'Count rows' },
  'dbembed.chartAgg.sum': { zh: '求和', en: 'Sum' },
  'dbembed.chartAgg.avg': { zh: '平均', en: 'Average' },
  // 加载 / 损坏态
  'dbembed.loading': { zh: '读取多维表…', en: 'Loading database…' },
  'dbembed.renaming': { zh: '正在重命名多维表…', en: 'Renaming database…' },
  'dbembed.missing': { zh: '多维表文件缺失：', en: 'Database file is missing: ' },
  'dbembed.unreadable': { zh: '暂时读不到多维表「{name}」。', en: 'Can’t read “{name}” right now.' },
  'dbembed.retry': { zh: '重试', en: 'Retry' },
  'dbembed.corrupt': { zh: '多维表文件已损坏，已进入只读保护。', en: 'This database file is corrupted — it is now read-only.' },
  'dbembed.corruptDetail': { zh: '多维表文件已损坏（{detail}），已进入只读保护。', en: 'This database file is corrupted ({detail}) — it is now read-only.' },
  'dbembed.reveal': { zh: '在文件管理器中显示', en: 'Show in file manager' },
  // 表头 / 工具栏
  'dbembed.namePlaceholderView': { zh: '未命名视图', en: 'Untitled view' },
  'dbembed.namePlaceholderDb': { zh: '未命名多维表', en: 'Untitled database' },
  'dbembed.folderPick': { zh: '选择数据来源文件夹（行 = 该文件夹里的笔记）', en: 'Choose the source folder (each row is a note inside it)' },
  'dbembed.wholeVault': { zh: '整库', en: 'Whole vault' },
  'dbembed.rowCount': { zh: '{n} 行', en: '{n} rows' },
  'dbembed.viewTabHint': { zh: '再次点击配置视图（改名/布局/分组/删除）', en: 'Click again to configure this view (rename, layout, group, delete)' },
  'dbembed.addView': { zh: '添加视图', en: 'Add view' },
  'dbembed.filter': { zh: '筛选', en: 'Filter' },
  'dbembed.filterThisView': { zh: '筛选（本视图）', en: 'Filter (this view)' },
  'dbembed.layout': { zh: '布局', en: 'Layout' },
  'dbembed.changeLayout': { zh: '更改布局', en: 'Change layout' },
  'dbembed.backToSettings': { zh: '返回表格设置', en: 'Back to view settings' },
  'dbembed.autoSize': { zh: '自适应', en: 'Auto size' },
  'dbembed.autoSizeOn': { zh: '自适应列宽已开启：按表头与主内容计算，副内容不参与', en: 'Auto-size is on: widths follow headers and primary content; secondary text is ignored' },
  'dbembed.autoSizeOff': { zh: '自适应列宽已关闭：使用手动列宽', en: 'Auto-size is off: use manual column widths' },
  'dbembed.searchPlaceholder': { zh: '搜索…', en: 'Search…' },
  'dbembed.searchRows': { zh: '搜索行', en: 'Search rows' },
  'dbembed.openAsPage': { zh: '在新标签打开为页面', en: 'Open as a page in a new tab' },
  'dbembed.exportFail': { zh: '导出失败：{msg}', en: 'Export failed: {msg}' },
  'dbembed.exportCsv': { zh: '导出 CSV（当前视图 {cols} 列 × {rows} 行）', en: 'Export CSV ({cols} columns × {rows} rows in this view)' },
  'dbembed.viewSettings': { zh: '视图设置', en: 'View settings' },
  'dbembed.new': { zh: '新建', en: 'New' },
  'dbembed.renameFail': { zh: '重命名失败：{msg}', en: 'Rename failed: {msg}' },
  'dbembed.deleteNoteConfirm': { zh: '删除此行会一并删除对应的笔记文件和它的子页面，确定？', en: 'Deleting this row also deletes its note file and any subpages. Continue?' },
  'dbembed.deleteNotesConfirm': { zh: '删除这 {n} 行会一并删除对应的笔记文件和它们的子页面，确定？', en: 'Deleting these {n} rows also deletes their note files and any subpages. Continue?' },
  'dbgrid.failed1': { zh: '有 1 格填不进去，原来的内容没动', en: 'Couldn’t update 1 cell. Its original value was kept.' },
  'dbgrid.failed': { zh: '有 {n} 格填不进去，原来的内容没动', en: 'Couldn’t update {n} cells. Their original values were kept.' },
  'dbgrid.droppedCol': { zh: '右边放不下，少贴了 1 列', en: '1 column didn’t fit and was left out' },
  'dbgrid.droppedCols': { zh: '右边放不下，少贴了 {n} 列', en: '{n} columns didn’t fit and were left out' },
  'dbgrid.droppedRow': { zh: '下面放不下，少贴了 1 行', en: '1 row didn’t fit and was left out' },
  'dbgrid.droppedRows': { zh: '下面放不下，少贴了 {n} 行', en: '{n} rows didn’t fit and were left out' },
  'dbgrid.repeatedIds': { zh: '这张表里有重复的行编号或列编号，分不清要改哪一行，没有动', en: 'Some rows or columns in this table share the same ID, so nothing was changed.' },
  'dbgrid.input': { zh: '选中的单元格', en: 'Selected cells' },
  'dbgrid.at': { zh: '{col}，{row}，{value}', en: '{col}, {row}, {value}' },
  // 表体
  'dbembed.noColumns': { zh: '没有列。', en: 'No columns yet.' },
  'dbembed.newColName': { zh: '列 {n}', en: 'Column {n}' },
  'dbembed.addColumn': { zh: '＋ 添加列', en: '＋ Add column' },
  'dbembed.addColumnTitle': { zh: '添加列', en: 'Add column' },
  'dbembed.addRow': { zh: '＋ 新行', en: '＋ New row' },
  'dbembed.groupNone': { zh: '未设置', en: 'Not set' },
  'dbembed.laneNone': { zh: '未分组', en: 'No group' },
  'dbembed.treeToggle': { zh: '折叠 / 展开子任务', en: 'Collapse / expand subtasks' },
  'dbembed.deleteRow': { zh: '删除行', en: 'Delete row' },
  'dbembed.dragRow': { zh: '拖拽调整行顺序', en: 'Drag to reorder rows' },
  'dbembed.dragRowBlocked': { zh: '有排序/筛选/搜索/分组/层级时不能手动调顺序 —— 先清掉', en: 'Manual ordering is off while sorting, filtering, search, grouping or hierarchy is on — clear them first' },
  'dbembed.colMenuHint': { zh: '{type} · 点击打开列菜单 · 拖拽调整列顺序', en: '{type} · click to open the column menu · drag to reorder columns' },
  'dbembed.colMenuHintFixed': { zh: '{type} · 点击打开列菜单（首列是标题列，位置固定）', en: '{type} · click to open the column menu (the first column is the title column and stays put)' },
  'dbembed.resizeHint': { zh: '拖拽切换到手动列宽 · 双击恢复自适应', en: 'Drag to use manual widths · double-click to restore auto-size' },
  'dbembed.statTitle': { zh: '页脚统计（本视图，基于筛选后的行）', en: 'Footer summary (this view, over the filtered rows)' },
  'dbembed.stat': { zh: '统计', en: 'Summary' },
  'dbembed.statSec': { zh: '页脚统计 · {col}', en: 'Footer summary · {col}' },
  'dbembed.statNone': { zh: '无', en: 'None' },
  // 单元格
  'dbembed.propTaken': { zh: '笔记里已经有叫「{name}」的属性，换个名字', en: 'A note already has a property named “{name}”. Pick another name' },
  'dbembed.openRow': { zh: '打开详情', en: 'Open details' },
  'dbembed.searchOptions': { zh: '搜索或创建选项…', en: 'Search or create an option…' },
  'dbcol.name': { zh: '列名', en: 'Column name' },
  'dbcol.type': { zh: '类型', en: 'Type' },
  'dbcol.moreTypes': { zh: '更多类型', en: 'More types' },
  'dbcol.insertLeft': { zh: '在左边插入', en: 'Insert left' },
  'dbcol.insertRight': { zh: '在右边插入', en: 'Insert right' },
  'dbcol.copy': { zh: '复制这一列', en: 'Duplicate column' },
  'dbcol.hide': { zh: '在视图里隐藏', en: 'Hide in this view' },
  'dbcol.show': { zh: '在视图里显示', en: 'Show in this view' },
  'dbcol.freeze': { zh: '冻结到这一列', en: 'Freeze up to this column' },
  'dbcol.unfreeze': { zh: '取消冻结', en: 'Unfreeze columns' },
  'dbembed.createOption': { zh: '创建「{name}」', en: 'Create “{name}”' },
  'dbembed.duplicateView': { zh: '复制视图', en: 'Duplicate view' },
  'dbembed.viewCopyName': { zh: '{name} 副本', en: '{name} copy' },
  'dbembed.sort': { zh: '排序', en: 'Sort' },
  'dbembed.edit': { zh: '编辑', en: 'Edit' },
  'dbembed.clickToEdit': { zh: '点击编辑', en: 'Click to edit' },
  'dbembed.blank': { zh: '空', en: 'Empty' },
  'dbembed.editUrl': { zh: '编辑链接', en: 'Edit link' },
  'dbembed.untitled': { zh: '未命名', en: 'Untitled' },
  'dbembed.openNote': { zh: '打开 {name}', en: 'Open {name}' },
  'dbembed.renameNote': { zh: '重命名笔记', en: 'Rename note' },
  // 关联表 / 投影列
  'dbembed.pickTargetDb': { zh: '在列菜单里选择目标表', en: 'Pick a target table in the column menu' },
  'dbembed.noTargetDb': { zh: '未设目标表', en: 'No target table' },
  'dbembed.relateRows': { zh: '关联 {name} 的行', en: 'Link rows from {name}' },
  'dbembed.targetLoading': { zh: '目标表读取中…', en: 'Loading the target table…' },
  'dbembed.lost': { zh: '已失联', en: 'Missing' },
  'dbembed.openTargetDb': { zh: '打开目标表', en: 'Open target table' },
  'dbembed.projectionPending': { zh: '待配置', en: 'Needs setup' },
  'dbembed.backRows': { zh: '{name} 里指回本行的行（点开增删）', en: 'Rows in {name} that point back here (click to add or remove)' },
  // 目标行选择器
  'dbembed.searchRowsPlaceholder': { zh: '搜索行…', en: 'Search rows…' },
  'dbembed.noMatchingRows': { zh: '无匹配行', en: 'No matching rows' },
  'dbembed.clearRelation': { zh: '清空关联', en: 'Clear links' },
  // 附件
  'dbembed.uploadFail': { zh: '上传失败：{msg}', en: 'Upload failed: {msg}' },
  'dbembed.uploadAttachment': { zh: '上传附件（可多选）', en: 'Upload attachments (multiple allowed)' },
  'dbembed.appendAttachment': { zh: '追加附件', en: 'Add another attachment' },
  'dbembed.retryUpload': { zh: '重试上传', en: 'Retry upload' },
  'dbembed.dropUpload': { zh: '不传了', en: 'Discard upload' },
  'dbembed.removeAttachment': { zh: '移除该附件（不删文件）', en: 'Remove this attachment (the file stays)' },
  // 选项弹层
  'dbembed.optMulti': { zh: '多选（点击切换）', en: 'Multi-select (click to toggle)' },
  'dbembed.optSingle': { zh: '选择一项', en: 'Pick one' },
  'dbembed.optColorOf': { zh: '「{name}」的颜色', en: 'Color of “{name}”' },
  'dbembed.optColorAuto': { zh: '自动（按选项顺序）', en: 'Automatic (by option order)' },
  'dbembed.optColor.red': { zh: '红', en: 'Red' },
  'dbembed.optColor.orange': { zh: '橙', en: 'Orange' },
  'dbembed.optColor.yellow': { zh: '黄', en: 'Yellow' },
  'dbembed.optColor.green': { zh: '绿', en: 'Green' },
  'dbembed.optColor.teal': { zh: '青', en: 'Teal' },
  'dbembed.optColor.blue': { zh: '蓝', en: 'Blue' },
  'dbembed.optColor.purple': { zh: '紫', en: 'Purple' },
  'dbembed.optColor.magenta': { zh: '粉', en: 'Pink' },
  'dbembed.optColor.grey': { zh: '灰', en: 'Gray' },
  'dbembed.optColor.brown': { zh: '棕', en: 'Brown' },
  'dbembed.backToOptions': { zh: '返回选项', en: 'Back to options' },
  'dbembed.optEmpty': { zh: '还没有选项，在下面输入并回车创建。', en: 'No options yet — type below and press Enter to create one.' },
  'dbembed.clear': { zh: '清空', en: 'Clear' },
  'dbembed.optNewPlaceholder': { zh: '回车新增选项…', en: 'Press Enter to add an option…' },
  // 列菜单
  'dbembed.sortSec': { zh: '排序', en: 'Sort' },
  'dbembed.sortAsc': { zh: '升序', en: 'Ascending' },
  'dbembed.sortDesc': { zh: '降序', en: 'Descending' },
  'dbembed.clearSort': { zh: '清除排序', en: 'Clear sorting' },
  'dbembed.colOrderFixed': { zh: '标题列 · 位置固定', en: 'Title column · fixed position' },
  'dbembed.colOrder': { zh: '列顺序', en: 'Column order' },
  'dbembed.moveLeft': { zh: '左移', en: 'Move left' },
  'dbembed.moveRight': { zh: '右移', en: 'Move right' },
  'dbembed.formulaSec': { zh: '公式', en: 'Formula' },
  'dbembed.formulaSecHint': { zh: '公式（列引用写 {列名}）', en: 'Formula (reference a column as {column name})' },
  'dbembed.formulaPlaceholder': { zh: '如 {单价}*{数量} 或 if（{完成},"✓","…"）', en: 'e.g. {unit price}*{item count} or if({is done},"✓","…")' },
  'dbembed.formulaHelp': { zh: '支持 + - * / % 比较逻辑与 if / ifs / round / len / concat / contains 等；日期用 today / now / dateAdd / dateBetween / format，如 dateAdd({开始日期}, 7, "days")', en: 'Supports + - * / %, comparisons and logic, plus if / ifs / round / len / concat / contains and more. For dates: today / now / dateAdd / dateBetween / format, e.g. dateAdd({start date}, 7, "days")' },
  'dbembed.numFmtSec': { zh: '数字格式', en: 'Number format' },
  'dbembed.precision': { zh: '小数位', en: 'Decimals' },
  'dbembed.precisionPlaceholder': { zh: '跟随原值', en: 'Match the value' },
  'dbembed.prefix': { zh: '前缀', en: 'Prefix' },
  'dbembed.prefixPlaceholder': { zh: '如 ¥', en: 'e.g. $' },
  'dbembed.suffix': { zh: '后缀', en: 'Suffix' },
  'dbembed.suffixPlaceholder': { zh: '如 元 / % / 台', en: 'e.g. kg / % / pcs' },
  'dbembed.numFmtSample': { zh: '示例：{sample}', en: 'Example: {sample}' },
  'dbembed.numFmtNone': { zh: '仅改变显示格式，编辑时保留原值。', en: 'Formatting changes appearance. Editing keeps the raw value.' },
  'dbembed.relTargetSec': { zh: '目标多维表', en: 'Target database' },
  'dbembed.relTargetSecHint': { zh: '目标表（单元格关联它的行）', en: 'Target table (cells link to its rows)' },
  'dbembed.relSelf': { zh: '本表', en: 'This table' },
  'dbembed.relSelfHint': { zh: '本表（自指 · 可做层级树的父列）', en: 'This table (self-reference · can be the parent column of a hierarchy)' },
  'dbembed.noOtherDb': { zh: '库里没有其他多维表', en: 'No other databases in this vault' },
  'dbembed.multiSec': { zh: '多选', en: 'Multiple' },
  'dbembed.allowMulti': { zh: '允许关联多条记录', en: 'Allow multiple records' },
  'dbembed.allowMultiHint': { zh: '允许多选（一格关联多行）', en: 'Allow multiple (link several rows in one cell)' },
  'dbembed.chipColSec': { zh: '显示名称', en: 'Display name' },
  'dbembed.chipColSecHint': { zh: '芯片显示列（目标表的哪一列当文案；缺省首列）', en: 'Chip label column (which target column to show; the first column by default)' },
  'dbembed.refFilterSec': { zh: '筛选关联记录', en: 'Filter linked records' },
  'dbembed.refFilterSecHint': { zh: '限定候选（选择器只列满足条件的目标行）', en: 'Limit candidates (the picker only lists target rows that match)' },
  'dbembed.lookupDirSec': { zh: '引用方向', en: 'Lookup direction' },
  'dbembed.forward': { zh: '正向', en: 'Forward' },
  'dbembed.backward': { zh: '反向', en: 'Reverse' },
  'dbembed.lookupRelSec': { zh: '关联属性', en: 'Relation property' },
  'dbembed.lookupRelSecHint': { zh: '沿哪个关联列（本表的关联表列）', en: 'Along which relation (a relation column on this table)' },
  'dbembed.lookupPending': { zh: '待重新配置：请选一个关联列', en: 'Needs reconfiguring: pick a relation column' },
  'dbembed.lookupPendingStale': { zh: '待重新配置：原关联列已失效（改回关联表类型即恢复），请选一个关联列', en: 'Needs reconfiguring: the original relation column is no longer valid (switch it back to the relation type to restore it) — pick a relation column' },
  'dbembed.needRelCol': { zh: '先建一个「关联表」列', en: 'Create a Relation column first' },
  'dbembed.backTargetSec': { zh: '目标多维表', en: 'Target database' },
  'dbembed.backTargetSecHint': { zh: '目标表（扫它的行）', en: 'Target table (its rows get scanned)' },
  'dbembed.backColSec': { zh: '指回本表的属性', en: 'Relation to this table' },
  'dbembed.backColSecHint': { zh: '目标表的哪一列指回本表（它的关联表列）', en: 'Which target column points back here (a relation column on it)' },
  'dbembed.backColBad': { zh: '这一列不指回本表，不能作反向引用', en: 'This column does not point back here, so it cannot drive a reverse lookup' },
  'dbembed.backHere': { zh: '→ 本表', en: '→ this table' },
  'dbembed.noBackCols': { zh: '目标表里还没有「关联表」列（或还没读取完）', en: 'The target table has no Relation column yet (or it is still loading)' },
  'dbembed.projSec': { zh: '引用方式', en: 'Lookup mode' },
  'dbembed.projSecHint': { zh: '用途（投影 = 关联本身，可点开增删；普通引用 = 沿关联取值 / 聚合）', en: 'Purpose (projection = the link itself, editable in place; plain lookup = pull values or aggregate along the link)' },
  'dbembed.projToggle': { zh: '作为可编辑关联', en: 'Use as an editable relation' },
  'dbembed.projToggleHint': { zh: '作为可编辑关联（投影）：显示指回本行的目标行，真值只存目标表', en: 'Use as an editable link (projection): shows target rows pointing back here; the real value lives only in the target table' },
  'dbembed.lookupColSec': { zh: '引用属性', en: 'Property to look up' },
  'dbembed.lookupColSecHint': { zh: '引用目标表的哪一列', en: 'Which target column to pull' },
  'dbembed.targetNotReady': { zh: '目标表还没就绪（先给关联列选目标表）', en: 'The target table is not ready yet (give the relation column a target table first)' },
  'dbembed.aggSec': { zh: '聚合', en: 'Aggregate' },
  'dbembed.identityLocked': { zh: '首列（Name）不可删除 · 不可改类型', en: 'The first column (Name) cannot be deleted or retyped' },
  'dbembed.typeSec': { zh: '类型', en: 'Type' },
  'dbembed.changeType': { zh: '更改类型', en: 'Change type' },
  'dbembed.backToProperty': { zh: '返回属性设置', en: 'Back to property settings' },
  'dbembed.deleteCol': { zh: '删除列', en: 'Delete column' },
  // 数据来源文件夹
  'dbembed.folderSec': { zh: '数据来源文件夹', en: 'Source folder' },
  'dbembed.folderSecHint': { zh: '数据来源文件夹（行 = 其中的笔记）', en: 'Source folder (rows are the notes inside it)' },
  'dbembed.loadingShort': { zh: '读取中…', en: 'Loading…' },
  'dbembed.vaultRoot': { zh: '整库（顶层笔记）', en: 'Whole vault (top-level notes)' },
  // 视图菜单
  'dbembed.kanbanGroupSec': { zh: '分组列（单选）', en: 'Group by (a select column)' },
  'dbembed.noSelectCol': { zh: '还没有单选列', en: 'No select column yet' },
  'dbembed.treeSec': { zh: '层级', en: 'Hierarchy' },
  'dbembed.noTreeCol': { zh: '添加指向本表的关联属性后可启用。', en: 'Add a relation to this table to enable hierarchy.' },
  'dbembed.treeOff': { zh: '关闭层级', en: 'Turn off hierarchy' },
  'dbembed.groupSecBlocked': { zh: '分组 · 请先关闭层级', en: 'Group · turn off hierarchy first' },
  'dbembed.groupSec': { zh: '分组', en: 'Group' },
  'dbembed.noGroupCol': { zh: '还没有单选列或日期列', en: 'No select or date column yet' },
  'dbembed.groupOff': { zh: '关闭分组', en: 'Turn off grouping' },
  'dbembed.groupUnitSec': { zh: '日期分组档位', en: 'Date grouping unit' },
  'dbembed.byDay': { zh: '按日', en: 'By day' },
  'dbembed.byMonth': { zh: '按月', en: 'By month' },
  'dbembed.dateColSec': { zh: '日期列', en: 'Date column' },
  'dbembed.noDateCol': { zh: '还没有日期列', en: 'No date column yet' },
  'dbembed.ganttStartSec': { zh: '开始日期', en: 'Start date' },
  'dbembed.noCalDateCol': { zh: '还没有日历日期列', en: 'No calendar-date column yet' },
  'dbembed.ganttEndSec': { zh: '结束日期', en: 'End date' },
  'dbembed.ganttEndSame': { zh: '结束列同开始列', en: 'End column same as start' },
  'dbembed.ganttScaleSec': { zh: '刻度', en: 'Scale' },
  'dbembed.scaleDay': { zh: '日', en: 'Day' },
  'dbembed.scaleWeek': { zh: '周', en: 'Week' },
  'dbembed.chartKindSec': { zh: '图形', en: 'Chart type' },
  'dbembed.chartGroupSec': { zh: '分组列', en: 'Group by' },
  'dbembed.noColumn': { zh: '还没有列', en: 'No columns yet' },
  'dbembed.needNumberCol': { zh: '需要一个数字列', en: 'Needs a number column' },
  'dbembed.chartValueSec': { zh: '数值列（{agg}）', en: 'Value column ({agg})' },
  'dbembed.noNumberCol': { zh: '还没有数字列', en: 'No number column yet' },
  'dbembed.formAfterSec': { zh: '提交后', en: 'After submitting' },
  'dbembed.formStay': { zh: '留在表单', en: 'Stay on the form' },
  'dbembed.formGoTable': { zh: '跳到表格', en: 'Go to the table' },
  'dbembed.ownColsSec': { zh: '列序 / 列宽', en: 'Column order / width' },
  'dbembed.ownColsOn': { zh: '关：本视图回到跟全局列序/列宽', en: 'Turn off: this view goes back to the global column order and widths' },
  'dbembed.ownColsOff': { zh: '开：把当前列序/列宽拷成本视图专属，之后拖列拖宽只改本视图', en: 'Turn on: copy the current order and widths into this view; dragging then changes this view only' },
  'dbembed.ownCols': { zh: '独立列布局', en: 'Independent column layout' },
  'dbembed.colVisSec': { zh: '显示属性', en: 'Visible properties' },
  'dbembed.sortViewSec': { zh: '排序优先级', en: 'Sort order' },
  'dbembed.sortViewHint': { zh: '点击属性依次切换升序、降序和取消；支持多列排序。', en: 'Click a property to cycle through ascending, descending and off. Multiple sorts are supported.' },
  'dbembed.notesUnread': { zh: '现在读不到这个文件夹里的笔记', en: "Can't read the notes in this folder right now" },
  'dbembed.draftStale': { zh: '有条件用不了，现在列出的不是这次查的结果', en: "Some filters can't be applied, so these aren't the query's results" },
  'dbembed.draftNote': { zh: '条件没存', en: 'Unsaved filters' },
  'dbembed.draftHint': { zh: '这里的筛选、排序和视图设置只在这一页有效，不会存进表；改格子照常保存。', en: 'Filters, sorting and view settings here apply to this page only and are not saved to the table. Cell edits are saved as usual.' },
  'dbembed.filterMore': { zh: '筛选…', en: 'Filter…' },
  'dbembed.calendarSettings': { zh: '日历设置', en: 'Calendar settings' },
  'dbembed.addToCalendar': { zh: '添加到日历 Space', en: 'Add to Calendar Space' },
  'dbembed.deleteView': { zh: '删除视图', en: 'Delete view' },
  'dbembed.lastViewLocked': { zh: '最后一个视图不可删除', en: 'The last view cannot be deleted' },
  // 条件行编辑器
  'dbembed.filterAll': { zh: '全部满足', en: 'Match all' },
  'dbembed.filterAny': { zh: '任一满足', en: 'Match any' },
  'dbembed.valuePlaceholder': { zh: '值…', en: 'Value…' },
  'dbembed.removeCondition': { zh: '移除条件', en: 'Remove condition' },
  'dbembed.noConditions': { zh: '还没有条件。', en: 'No conditions yet.' },
  'dbembed.addCondition': { zh: '添加条件', en: 'Add condition' },
  'dbembed.clearAll': { zh: '清除全部', en: 'Clear all' },
  // 看板 / 日历 / 画廊
  'amadeus.default.statusColumn': { zh: '状态', en: 'Status' },
  'amadeus.default.statusTodo': { zh: '待办', en: 'To do' },
  'amadeus.default.statusInProgress': { zh: '进行中', en: 'In progress' },
  'amadeus.default.statusDone': { zh: '完成', en: 'Done' },
  'amadeus.default.dateColumn': { zh: '日期', en: 'Date' },
  'dbembed.kanbanNeedSelect': { zh: '看板按单选列分组，这张表还没有单选列。', en: 'Board view groups by a select column, and this table has none yet.' },
  'dbembed.addStatusCol': { zh: '＋ 添加「状态」单选列', en: '＋ Add a Status select column' },
  'dbembed.newCard': { zh: '新卡片', en: 'New card' },
  'dbembed.calendarNeedDate': { zh: '日历需要一个日期列（日期 / 日历日期）。', en: 'Calendar view needs a date column (date or calendar date).' },
  'dbembed.addDateCol': { zh: '＋ 添加「日期」列', en: '＋ Add a Date column' },
  'dbembed.calMonth': { zh: '{y} 年 {m} 月', en: '{m} / {y}' },
  'dbembed.today': { zh: '今天', en: 'Today' },
  'dbembed.calDateColHint': { zh: '日历所用的日期列（在视图 tab 菜单里换）', en: 'The date column this calendar uses (switch it in the view tab menu)' },
  'dbembed.addOnDay': { zh: '在这天新建', en: 'New row on this day' },
})

/** ⚠️ 模块级表只存**键**:文案在渲染时 t(labelKey) 求值。写字面量会冻在模块加载那一刻,切语言不跟。 */
const TYPE_META: Record<ColumnType, { icon: ReactNode; labelKey: string }> = {
  text: { icon: dbIcon('text'), labelKey: 'dbembed.type.text' },
  number: { icon: dbIcon('number'), labelKey: 'dbembed.type.number' },
  checkbox: { icon: dbIcon('checkbox'), labelKey: 'dbembed.type.checkbox' },
  date: { icon: dbIcon('date'), labelKey: 'dbembed.type.date' },
  select: { icon: dbIcon('select'), labelKey: 'dbembed.type.select' },
  multiselect: { icon: dbIcon('multiselect'), labelKey: 'dbembed.type.multiselect' },
  url: { icon: dbIcon('url'), labelKey: 'dbembed.type.url' },
  page: { icon: dbIcon('page'), labelKey: 'dbembed.type.page' },
}

/** 内置扩展类型(住嵌入层不进插件注册表:公式/关联/引用需要整表与跨表上下文,PropCellProps 给不了)。
 *  file=附件(cell 存相对 .db 的路径或 URL);formula/lookup=计算列只读;rowlink=关联另一张 .db 的行。 */
const EXTRA_TYPES = ['file', 'formula', 'rowlink', 'lookup'] as const
const EXTRA_META: Record<string, { icon: ReactNode; labelKey: string }> = {
  file: { icon: dbIcon('file'), labelKey: 'dbembed.type.file' },
  formula: { icon: dbIcon('formula'), labelKey: 'dbembed.type.formula' },
  rowlink: { icon: dbIcon('rowlink'), labelKey: 'dbembed.type.rowlink' },
  lookup: { icon: dbIcon('lookup'), labelKey: 'dbembed.type.lookup' },
}
/** 计算列(公式/引用):单元格只读,值由渲染管道物化,不落盘(判据单源在 rowLink.ts,芯片显示列禁选也用它)。 */
const isComputed = isComputedCol
/** 只对日期 / 勾选 / 数字目标列有意义的汇总方式;其余的对任何列都能算。 */
const DATE_AGGS = new Set<string>(['earliest', 'latest'])
const CHECK_AGGS = new Set<string>(['checked', 'unchecked', 'pctchecked', 'pctunchecked'])
const NUMBER_AGGS = new Set<string>(['sum', 'avg', 'median', 'min', 'max'])
/** 汇总方式的名字;不认识的(新版本写的)显示原文。 */
const aggLabel = (agg: string, t: (key: string) => string): string => ((LOOKUP_AGGS as readonly string[]).includes(agg) ? t(`dbembed.agg.${agg}`) : agg)
/** 汇总菜单列哪些方式:按目标列类型滤掉一定算不出东西的;公式列的结果类型说不准,全列。
 *  notempty 与 count 算出来是同一个数,所以平时只列 count;当前值是 notempty 或不认识的方式时照列,菜单里总要有当前值。 */
const lookupAggsFor = (target: DbColumn | undefined, current: string): string[] => {
  const base = target ? resolveBaseType(target.type) : null
  const any = !target || target.type === 'formula'
  const date = !!target && isDateish(target)
  const list = LOOKUP_AGGS.filter((a) => a === current
    || (a !== 'notempty'
      && (!DATE_AGGS.has(a) || any || date || base === 'text')
      && (!CHECK_AGGS.has(a) || any || base === 'checkbox')
      && (!NUMBER_AGGS.has(a) || any || (!date && base !== 'checkbox'))))
  return (list as string[]).includes(current) ? list : [...list, current]
}
const IMG_EXT_RE = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i

/** 列元数据(图标/名):自定义注册类型优先,否则内置扩展/primitive,再否则回退显示 type 字符串。 */
const colMeta = (type: string): { icon: ReactNode; labelKey: string } => {
  const custom = getPropertyType(type)
  // 插件注册类型 / 未知类型:labelKey 位置直接放成品文案 —— t() 查不到的键原样返回,正好当兜底。
  if (custom) return { icon: custom.icon, labelKey: custom.label }
  return EXTRA_META[type] ?? TYPE_META[type as ColumnType] ?? { icon: dbIcon('page'), labelKey: type }
}

// ── 多视图(AFFiNE/Notion 式):views 存 .db;缺 = 单「表格」默认视图(旧文件零迁移;
//    viewsOf/DEFAULT_DB_VIEW 单源在 shared/db/schema —— 仪表盘快捷加卡也要物化默认视图) ──
const VIEW_META: Record<DbViewType, { icon: ReactNode; labelKey: string }> = {
  table: { icon: dbIcon('table'), labelKey: 'dbembed.view.table' },
  list: { icon: dbIcon('list'), labelKey: 'dbembed.view.list' },
  kanban: { icon: dbIcon('kanban'), labelKey: 'dbembed.view.kanban' },
  calendar: { icon: dbIcon('calendar'), labelKey: 'dbembed.view.calendar' },
  gallery: { icon: dbIcon('gallery'), labelKey: 'dbembed.view.gallery' },
  chart: { icon: dbIcon('chart'), labelKey: 'dbembed.view.chart' },
  form: { icon: dbIcon('form'), labelKey: 'dbembed.view.form' },
  gantt: { icon: dbIcon('gantt'), labelKey: 'dbembed.view.gantt' },
}
/** 未知视图类型(前向兼容)回退表格观感的元数据。 */
const viewMeta = (type: string): { icon: ReactNode; labelKey: string } => VIEW_META[type as DbViewType] ?? VIEW_META.table
/** 同一个视图能互相换的布局。表单不在内:它发布出去是问卷链接,换进换出会让发过的链接失效。 */
const LAYOUTS = (Object.keys(VIEW_META) as DbViewType[]).filter((type) => type !== 'form')
const canChangeLayout = (view: DbView): boolean => (LAYOUTS as string[]).includes(view.type)
/** 换布局后的视图名:名字还是旧布局的缺省名(任一语言,可带序号)才跟着换,用户起的名字不动。 */
const layoutName = (views: DbView[], view: DbView, type: DbViewType, t: (key: string) => string): string => {
  const key = viewMeta(view.type).labelKey
  const auto = (['zh', 'en'] as const).some((locale) => {
    const label = translateFor(locale, key)
    return view.name === label || (view.name.startsWith(label + ' ') && /^\d{1,2}$/.test(view.name.slice(label.length + 1)))
  })
  if (!auto) return view.name
  const base = t(VIEW_META[type].labelKey)
  let name = base
  for (let i = 2; (resolveViewSelector(views, name)?.id ?? view.id) !== view.id; i++) name = `${base} ${i}`
  return name
}
const CHART_KIND_KEY: Record<string, string> = { bar: 'dbembed.chartKind.bar', line: 'dbembed.chartKind.line', donut: 'dbembed.chartKind.donut' }
const CHART_AGG_KEY: Record<string, string> = { count: 'dbembed.chartAgg.count', sum: 'dbembed.chartAgg.sum', avg: 'dbembed.chartAgg.avg' }
/** 日历可用的日期列:primitive/自定义 baseType=date,或内置 calendarDate / created(baseType=text 需点名;
 *  created 存 `YYYY-MM-DDTHH:mm` 与 calendarDate 单侧串同款,parseCalDate 直接认)。
 *  ⚠️ 「缺省挑第一个日期列」的地方用 firstDateish:created 只当兜底,别抢在真日期列前面。 */
const isDateish = (c: DbColumn): boolean => resolveBaseType(c.type) === 'date' || c.type === 'calendarDate' || c.type === 'created'
const firstDateish = (cols: DbColumn[]): DbColumn | undefined =>
  cols.find((c) => isDateish(c) && c.type !== 'created') ?? cols.find(isDateish)

/** 按列名写入时优先匹配 ID，冲突重放时也要避开最新的列名和 ID。 */
const guideColumnName = (columns: DbColumn[], base: string): string => {
  const key = (s: string): string => s.trim().toLowerCase()
  const used = new Set(columns.flatMap((c) => [key(c.name), key(c.id)]))
  let name = base
  let n = 1
  while (used.has(key(name))) name = `${base} ${++n}`
  return name
}

/** 列的筛选/统计求值语义(按给定列集解析,本表与关联目标表都用它):日历日期列(基类 text)按 date 求值;
 *  关联表列按 select(单值)/ multiselect(多选)求值(值 = 目标行 id,FiltersPop 给标题 picker);其余走 baseType。 */
export const kindOfIn = (cols: DbColumn[]) => (colId: string): ColumnType | null => {
  const c = cols.find((x) => x.id === colId)
  if (!c) return null
  if (c.type === 'rowlink') return c.multiple ? 'multiselect' : 'select'
  if (isLinksProjection(c)) return 'multiselect' // 投影列(可编辑反向关联):值 = 指回本行的目标行 id 数组
  return isDateish(c) ? 'date' : resolveBaseType(c.type)
}

/** 选项缺省色的取色顺序(走查续六 6.11 A,用户定):灰 → 蓝 → 绿 → 黄 → 紫 → 橙 → 青 → 粉 → 红(第 9 个才用到红)。
 *  下标是 amadeus-host.css 里 .amx-chip-c* 的编号(c0 红 c1 橙 c2 黄 c3 绿 c4 青 c5 蓝 c6 紫 c7 粉 c8 灰;c9 透明不进来)。 */
const CHIP_ORDER = [8, 5, 3, 2, 6, 1, 4, 7, 0]
/** chip 色板类。select / 多选:按选项在列选项池里的**顺序**取色(第一个选项一般是起点「计划中 / 待办」,给中性灰);
 *  拖动选项顺序就换色。不在池里的值(老数据、关联行标题)照旧按 label 字符串哈希 → 同名恒同色。
 *  色板是内容色(区分选项)而非主题色,定义在 amadeus-host.css 的 .amx-db 段;宿主给了 meta.tone 的不走这里。
 *  colors = 列上的自选颜色(DbColumn.optionColors),选过的压过上面两条。 */
export const chipClass = (label: string, options?: readonly string[], colors?: Record<string, string>): string => {
  const picked = optionColorOf(label, colors)
  if (picked) return optionColorClass(picked)
  const i = options ? options.indexOf(label) : -1
  if (i >= 0) return `amx-chip-c${CHIP_ORDER[i % CHIP_ORDER.length]}`
  let h = 0
  for (let i = 0; i < label.length; i++) h = (h * 31 + label.charCodeAt(i)) | 0
  return `amx-chip-c${Math.abs(h) % 10}`
}

/** 计算列(公式 / 引用)一格的显示文字:数字照本列的显示格式,日期时刻的 T 换成空格(同「创建时间」列),其余原样。 */
const computedText = (raw: CellValue | undefined, col: DbColumn): string =>
  raw == null ? '' : Array.isArray(raw) ? raw.join(', ') : typeof raw === 'boolean' ? (raw ? '✓' : '✗')
  : typeof raw === 'number' ? formatNumber(raw, col) : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw) ? raw.replace('T', ' ') : String(raw)

/** 列宽夹取:太窄列头没法点,太宽失控;与 CSS 弹性列 minmax(140px,1fr) 并存。 */
const clampW = (w: number): number => Math.min(800, Math.max(100, w))

/** 行标题 = 首列(身份列)显示值:看板/日历/画廊的卡片标题、工具栏搜索。
 *  ⚠️ 关联侧(别的表的 rowlink 芯片 / 选择器 / 排序键)**不走这里**,走 rowLink.linkLabel(按列的 titleCol,缺省才是首列)。 */
const dbRowTitle = (d: DbFile, r: DbRow): string => {
  const c0 = d.columns[0]
  if (!c0) return ''
  const v = coerceForDisplay(r.cells[c0.id], resolveBaseType(c0.type))
  const s = Array.isArray(v) ? v.join(', ') : v == null ? '' : String(v)
  return s.trim() // 空 = 由调用方按当前语言补「未命名」(模块级不能调 hook)
}
const dirOf = (p: string): string => p.replace(/\\/g, '/').split('/').slice(0, -1).join('/')
/** 附件 cell 值 → 可显示 src(URL 直用;相对路径按 .db 所在目录解析成 asset URL)。 */
const fileSrc = (dbPath: string, raw: string): string =>
  /^https?:\/\//i.test(raw) ? raw : toAssetUrl(joinRel(dirOf(dbPath), raw))

/** 单元格环境:附件列要 .db 路径定位资源,关联表列要目标库数据(注册表 PropCellProps 给不了这些)。 */
interface CellEnv {
  dbPath: string
  /** 只读挂载:附件上传/移除这类**不经 setCell** 的入口自己关(RowEditor 那条路会用到)。 */
  readOnly?: boolean
  /** 关联表列 / 投影列(反向 lookup)的目标库(未加载给 null)。 */
  targetOf(col: DbColumn): { path: string; db: DbFile } | null
  /** 投影列(可编辑反向关联)专用写口:让**目标表** targetRowId 那行的 backCol 含 / 不含本行 —— 对侧表一次 mutate(见 db/backlink.ts)。 */
  backLinkEdit(col: DbColumn, rowId: string, targetRowId: string, add: boolean): void
  /** 投影列配置体检文案(null = 配好了,渲 chip;否则渲提示)。 */
  projectionIssue(col: DbColumn): string | null
}

/** `.amx-db-pop` 的 portal 落点。宿主容器带 `container-type`(插件面板就是)时,`position:fixed` 的包含块
 *  变成那个容器 —— 弹层会锚到面板而不是视口,还被面板的 overflow 裁掉。给了落点就整个弹层壳(遮罩 + 浮层)
 *  一起 portal 出去:**只搬浮层不搬遮罩**的话,「点面板外面」关不掉菜单。
 *  ⚠️ 点外关闭走的是遮罩的 React onMouseDown —— 合成事件穿 portal 照常冒泡到 DbTable,所以 portal 之后
 *  「点弹层里面」仍被 stopPropagation 挡住,不会被当成外面。 */
const PopHostCtx = createContext<HTMLElement | null>(null)
/** 这一格在「点一下选中」的表里。记录页、触屏上的表不在。 */
const InGridCtx = createContext(false)
/** The column whose text is inline Markdown (a todo list's title column, written by the todo Chat Box with
 *  `format: 'inline'`): table cells show the formatting, the other layouts read it as plain text. null = none. */
const MarkdownTitleColCtx = createContext<string | null>(null)
function PopLayer({ children }: { children: ReactNode }): ReactNode {
  const host = useContext(PopHostCtx)
  return host ? createPortal(children, host) : children
}

interface Pop {
  kind: 'options' | 'colmenu' | 'folder' | 'viewmenu' | 'addview' | 'row' | 'filters' | 'stat' | 'calendar' | 'groups' | 'fold' | 'sorts'
  colId?: string
  rowId?: string
  viewId?: string
  x: number
  y: number
  /** 触发按钮的上沿:弹层在下方放不下时翻到它之上(见 engine/menuAnchor)。 */
  anchorTop?: number
  /** 刚加的列:菜单只问名字和类型,列名已选中。 */
  naming?: boolean
}

/** 只读单元格的**装饰**数据:宿主(插件表)按 rowId/colId 给,不进 DbFile 的 cells ——
 *  cells 只放参与排序/筛选的原始值,富文本(头像/双行/色调/动作按钮)一律走这里。 */
export interface CellMeta {
  /** 覆盖显示文本(复合格:cell 里放的是排序键,屏幕上另有其字)。 */
  text?: string
  /** 第二行弱化文字。 */
  sub?: string
  tone?: 'muted' | 'green' | 'red' | 'amber' | 'blue' | 'accent'
  dot?: 'green' | 'red' | 'yellow' | 'gray'
  mono?: boolean
  title?: string
  /** 头像:src 缺失/加载失败回落字母(两者互为 hidden,宿主的 data-hook 探针成对可见)。 */
  avatar?: { src?: string | null; letter?: string; attrs?: Record<string, string> }
  href?: string
  /** 日期列的显示档位(date 列的落盘串可能是 ISO datetime,coerceForDisplay 会判空)。 */
  format?: 'datetime' | 'day'
  attrs?: Record<string, string>
  actions?: Array<{ act: string; label: string; tone?: 'muted' | 'red' | 'primary'; attrs?: Record<string, string>; disabled?: boolean; title?: string }>
}
/** rowId → colId → 装饰。 */
export type DbCellMeta = Record<string, Record<string, CellMeta>>
/** 动作列的固定列 id:这一列不渲值,渲 meta.actions 的按钮(原生 <button>,宿主的委托监听照常收得到)。 */
export const ACTIONS_COL_ID = '__actions'
/** 内存源没有磁盘锚,给一个合成 ref 只为当 React key / 自引用判据用(store 里永远查不到它,也不该去查)。 */
const MEM_REF = '__mem__'

/** 内存源 / 只读 / 行点击 等「宿主挂载面」用的可选 prop(4 个既有消费者一个都不传 → 零破坏)。 */
interface DbSurfaceProps {
  placement?: string
  /** 内存源:给了就整段绕过 dbStore(不 load、不查 entries、不 mutate),行列由 props 给,视图态存本地。 */
  db?: DbFile
  /** 只读闸,**UI 层**:写口在函数体首行 return,绝不指望 store 自己 no-op(合成 ref 的 mutate 是静默失败的)。 */
  readOnly?: boolean
  /** 给了则表格行可点/可回车开行,并接管卡片视图的 openRow(不再弹 RowEditor)。 */
  onRowOpen?: (row: DbRow) => void
  /** 额外挂在行元素上的属性(宿主用 `[data-act]` 之类做事件委托)。 */
  rowAttrs?: (row: DbRow) => Record<string, string>
  cellMeta?: DbCellMeta
  /** `.amx-db-pop` 的 portal 落点:宿主容器带 container-type 时 fixed 会锚到容器而不是视口。 */
  popHost?: HTMLElement | null
  /** 隐藏标题行 + 新建/加视图/以页面打开(筛选、搜索、视图菜单照留 —— 那才是用原生表的理由)。 */
  hideHead?: boolean
  /** 藏掉视图条整条工具栏(视图 tab / 筛选 / 搜索 / 导出 / 视图设置):数据只是分页的一片时这些功能会说谎。 */
  hideTools?: boolean
  /** 高亮行(`.amx-db-row--selected`)。 */
  selectedRowId?: string | null
  /** 初始排序(只在挂载时吃一次;之后表头点击就地重排)。 */
  initialSort?: { colId: string; dir: 'asc' | 'desc' } | null
  /** 排序变化回调(宿主要跟着记状态,免得它自己重渲一次就把排序丢了)。 */
  onSort?: (s: { colId: string; dir: 'asc' | 'desc' } | null) => void
  /** 规则行折叠的汇总行装饰:宿主按成员行给(colId → 装饰),给了的列压过通用汇总的显示(排序键仍是通用汇总值)。
   *  渲染期按**当前**成员调 —— 筛选会改成员,预先算好的一份会对不上。 */
  foldMeta?: (rows: DbRow[]) => Record<string, CellMeta>
  /** 视图条右端、「视图设置」旁边的宿主按钮(单独打开的多维表放「共享 / 发布」)。 */
  viewActions?: (view: DbView) => ReactNode
  /** 打开这张视图的发布设置(问卷编辑页的状态条用)。没有 = 不给入口。 */
  onPublishView?: (e: ReactMouseEvent, view: DbView) => void
  /** 一份没存的视图(聊天表格卡「打开原表」停在的条件)。给了 = 排在最前、缺省选中,而且这处挂载里**所有**视图配置只在本地,
   *  格子、行、列照常写回文件(draftViews.ts)。 */
  draftView?: DbView
  /** 给了 = 只列编号在里面的行,而且只能改格子、删行:加行、加列、改列、改选项的入口和写口都关掉(问卷结果点开的表格)。 */
  onlyRows?: ReadonlySet<string>
  /** 紧凑档(聊天表格卡的卡身和卡底):只读、固定高度,行和合计仍走这里同一条管线。停在问卷时能填能交,只有「加这一行」一个写口。 */
  compact?: DbCompactSpec
  /** 挂上就打开这一行的记录页(换了值再开一次)。 */
  openRowId?: string | null
  /** 那条记录已经打开:调用方把 openRowId 清掉,重挂时才不会再弹,下次点同一条也还能开。 */
  onRowOpened?: () => void
}

/** 分发器:内存源直挂 DbTable,其余走 store 四态分支。
 *  ⚠️ 这里**一个 hook 都不能有** —— 条件调用 hook 会炸(check:hooks),所以 store 那半整体挪进 StoreDatabaseEmbed。 */
export function DatabaseEmbed({ target, pagePath, initialView, onViewChange, db, ...surface }: {
  target?: string
  pagePath?: string
  /** 嵌入语法 `![[db|视图名]]` 里的激活视图名(存笔记 md,每处嵌入各记各的;不落 .db、不参与云同步)。 */
  initialView?: string | null
  /** 用户切视图时回写笔记的嵌入块 md(改成 `![[db|新视图名]]`);null = 回到默认(去掉管道段)。 */
  onViewChange?: (viewName: string | null) => void
} & DbSurfaceProps) {
  if (db) {
    return <DbTable {...surface} dbRef={target || MEM_REF} db={db} pagePath={pagePath ?? ''} memory initialView={initialView} onViewChange={onViewChange} />
  }
  return <StoreDatabaseEmbed {...surface} target={target ?? ''} pagePath={pagePath ?? ''} initialView={initialView} onViewChange={onViewChange} />
}

function StoreDatabaseEmbed({ target: file, pagePath, initialView, onViewChange, ...surface }: {
  target: string
  pagePath: string
  initialView?: string | null
  onViewChange?: (viewName: string | null) => void
} & Omit<DbSurfaceProps, 'db'>) {
  const { t } = useI18n()
  const card = useContext(Binding)
  // 公开分享页按视图取表:同一张表嵌两个视图是两份内容
  const target = initialView && amadeus.hostCaps?.dbViewRefs ? `${file}|${initialView}` : file
  const entry = useDbStore((s) => s.entries[fileReferenceKey(pagePath, target)])
  // gen:缓存被整片作废(切库 / 启动时 vault 落地)后重读 —— 见 dbStore 的 gen 注释。
  const gen = useDbStore((s) => s.gen)
  const renaming = useDbStore((s) => !!entry?.path && s.renaming.has(entry.path))
  useEffect(() => {
    void useDbStore.getState().load(pagePath, target)
  }, [pagePath, target, gen])

  if (renaming) return <div className="amx-db amx-db-state">{t('dbembed.renaming')}</div>
  if (!entry || entry.status === 'loading') {
    return <div className="amx-db amx-db-state">{t('dbembed.loading')}</div>
  }
  if (entry.status === 'missing') {
    if (card && entry.reason !== 'unknown') return <LostSource path={file} table={card.opts.dashTableId} card />
    return (
      <div className="amx-db amx-db-state">
        {entry.reason === 'unknown' ? t('dbembed.unreadable', { name: target }) : <>{t('dbembed.missing')}<code>{target}</code></>}
        <button className="amx-db-linkbtn" onClick={() => void useDbStore.getState().reload(pagePath, target)}>{t('dbembed.retry')}</button>
      </div>
    )
  }
  if (entry.status === 'corrupt' || !entry.data) {
    return (
      <div className="amx-db amx-db-state">
        {entry.message ? t('dbembed.corruptDetail', { detail: entry.message }) : t('dbembed.corrupt')}
        {entry.path && (
          <button className="amx-db-linkbtn" onClick={() => void amadeus.revealInFileManager(entry.path!)}>
            {t('dbembed.reveal')}
          </button>
        )}
        <button className="amx-db-linkbtn" onClick={() => void useDbStore.getState().reload(pagePath, target)}>{t('dbembed.retry')}</button>
      </div>
    )
  }
  const dbRef = entry.identity ?? fileReferenceKey(pagePath, target)
  return <>
    {entry.saveFailed && (
      <div className="mk-notice is-error db-savebar" data-save="failed" data-motion="enter" role="alert">
        <AlertCircle size={15} />
        <div className="mk-notice-body"><span>{t(entry.needsRefresh ? 'dbstore.unconfirmed' : 'dbstore.unsaved', { name: entry.data.name || entry.path })}</span></div>
        <button type="button" className="btn sm" onClick={() => retryDbSave(dbRef)}>{t('dbembed.retry')}</button>
      </div>
    )}
    {/* 有草稿时，表或草稿条件变化会重挂；提示条显隐和数据刷新保留本地视图。 */}
    <DbTable key={surface.draftView ? JSON.stringify([target, surface.draftView]) : undefined} {...surface} dbRef={dbRef} db={entry.data} pagePath={pagePath} initialView={initialView} onViewChange={onViewChange} />
  </>
}

/** initialSort 只作用在**首个视图**上(内存表恒一个视图;真文件挂只读时也只可能看首个)。 */
const applyInitialSort = (d: DbFile, s?: { colId: string; dir: 'asc' | 'desc' } | null): DbFile => {
  if (!s) return d
  return { ...d, views: viewsOf(d).map((v, i) => (i === 0 ? { ...v, sorts: [{ ...s }], sort: { ...s } } : v)) }
}
/** props 换了新数据时的合流:**行列来自 props、视图态与列宽来自本地** —— 唯一不会二选一出事的切法
 *  (整份 db 塞本地 → 轮询回来要么冲掉用户排序、要么冲不掉新数据)。 */
const hostFoldOf = (d: DbFile): string => JSON.stringify(viewsOf(d)[0]?.fold ?? null)
const mergeIncoming = (next: DbFile, prev: DbFile, prevProp: DbFile): DbFile => ({
  ...next,
  // 视图态归本地,**唯一例外是折叠规则**:宿主(面板工具条上的时间窗)改了它就跟宿主走 —— 否则 update() 永远
  // 换不了窗口;宿主没改则本地的照留(用户在表里自己调的折叠不被一次数据刷新冲掉)。
  views: hostFoldOf(next) === hostFoldOf(prevProp) ? prev.views
    : viewsOf(prev).map((v, i) => (i === 0 ? { ...v, fold: viewsOf(next)[0]?.fold } : v)),
  columns: next.columns.map((c) => ({ ...c, width: prev.columns.find((p) => p.id === c.id)?.width ?? c.width })),
})

function DbTable({ placement, dbRef, db: dbProp, pagePath, initialView, onViewChange: onViewChangeProp, memory, readOnly, onRowOpen, rowAttrs, cellMeta, popHost, hideHead, hideTools, selectedRowId, initialSort, onSort, foldMeta, viewActions: viewActionsProp, onPublishView: onPublishViewProp, draftView, onlyRows, onRowOpened, openRowId, compact }: {
  dbRef: string
  db: DbFile
  pagePath: string
  initialView?: string | null
  onViewChange?: (viewName: string | null) => void
  /** 内存源(由 DatabaseEmbed 分发器置):dbStore 整段不碰。 */
  memory?: boolean
} & Omit<DbSurfaceProps, 'db'>) {
  const { t } = useI18n()
  // 本地数据:内存源自不必说;真文件**只读挂载**也走本地 —— 排序/筛选/隐藏列/列宽这些「视图手势」在
  // 现行实现里全是落盘配置(patchView→m),只读挂载下它们必须可用又绝不能改到别人的文件。
  const { card, point, mine } = useBinding()
  const opts = card?.opts
  const revision = useDbStore(s => opts?.dashRevision ? s.entries[dbRef]?.version : undefined)
  const [writeFailed, setWriteFailed] = useState(false)
  // 紧凑档没有任何写手势,直接跟着文件走:存一份本地的话,别处改了视图这张卡就不知道了
  const localMode = !compact && (!!memory || !!readOnly || !!opts?.dashRevision)
  const [local, setLocal] = useState<DbFile>(() => applyInitialSort(draftView ? { ...dbProp, views: [draftView, ...viewsOf(dbProp)] } : dbProp, initialSort))
  const lastProp = useRef(dbProp)
  if (lastProp.current !== dbProp) {
    const prevProp = lastProp.current
    lastProp.current = dbProp
    if (localMode) setLocal((prev) => mergeIncoming(dbProp, prev, prevProp))
  }
  // 没存的视图这一档:视图配置归本地,行列归文件。localMode(整份都归本地)优先。
  const draftMode = !!draftView && !localMode
  /** 视图配置只在本地 = 不许把视图名写回嵌入 / 标签参数,也不许去改全库里引用这个视图的地方。 */
  const viewsLocal = localMode || draftMode
  /** 行和列的结构不许动。 */
  const fixed = !!readOnly || !!onlyRows
  const onViewChange = draftMode ? undefined : onViewChangeProp
  const viewActions = draftMode ? undefined : viewActionsProp
  const onPublishView = draftMode ? undefined : onPublishViewProp
  const touchedViews = useRef<Set<string>>(new Set())
  const [draftViews, setDraftViews] = useState<DbView[]>(() => (draftView ? [draftView, ...viewsOf(dbProp)].map((v) => localView(dbProp, v)) : []))
  const lastFileViews = useRef(dbProp.views)
  let ownViews = draftViews
  if (draftMode && lastFileViews.current !== dbProp.views) {
    lastFileViews.current = dbProp.views
    ownViews = mergeLocalViews(dbProp, draftViews, touchedViews.current)
    setDraftViews(ownViews)
  }
  const draftDb = useMemo(() => (draftMode ? { ...dbProp, views: ownViews } : dbProp), [draftMode, dbProp, ownViews])
  const db = localMode ? local : draftDb
  const [directory, setDirectory] = useState(false)
  const [pop, setPop] = useState<Pop | null>(null)
  const tableRef = useRef<HTMLDivElement>(null)
  const scopedPages = useScopedPageStore()
  const [q, setQ] = useState('') // 工具栏搜索:按行标题过滤
  // 拖拽改宽的过程态:pointermove 只写这里驱动 gridTemplateColumns 即时反馈,pointerup 才落进 column。
  const [liveWidths, setLiveWidths] = useState<Record<string, number>>({})
  usePropertyTypesVersion() // 三方插件注册/卸载属性类型 → 列菜单与单元格分发即时刷新

  // 笔记视图(Bases):db.source.folder 存在 → 行 = 该文件夹里的笔记(实时,来自 noteViewStore),
  // 不走 .db rows;列(视图定义)仍存 .db。首列恒为不可删的 Name 身份列(普通表=text,笔记视图=page)。
  const noteFolder = db.source?.folder
  const isNoteView = noteFolder !== undefined
  /** 记录页里当大标题编辑的列:首列是文本才行(笔记视图的首列是 page 链接,照旧标题 + 属性行)。 */
  const peekTitleCol = db.columns[0] && resolveBaseType(db.columns[0].type) === 'text' ? db.columns[0].id : undefined
  const nv = (): ReturnType<typeof useNoteViewStore.getState> => useNoteViewStore.getState()
  const nvProps = useNoteViewStore((s) => (isNoteView ? s.folders[noteFolder as string]?.props : undefined))
  const noteViewFailed = useNoteViewStore((s) => isNoteView && s.folders[noteFolder as string]?.status === 'error' && !s.folders[noteFolder as string]?.props.length)
  useEffect(() => {
    if (isNoteView) void useNoteViewStore.getState().load(noteFolder as string)
  }, [isNoteView, noteFolder])

  /** 撤销记在哪张表名下;改动不落盘的挂法没有撤销。 */
  const undoRef = localMode || compact ? undefined : dbRef
  useDbUndoKeys(tableRef, undoRef)
  /** record = false:不进撤销(正文有编辑器自己的撤销;换数据来源不是改表)。
   *  refs = 改的是选项名、列名这类被各视图引用的东西:草稿视图里也要把文件自己的视图一起改,不然那边的筛选、分组和问卷题目还指着旧名字。 */
  const m = (fn: (d: DbFile) => DbFile, { record = true, refs = false } = {}): void => {
    const write = (next: (d: DbFile) => DbFile): void => { if (record) mutateWithUndo(dbRef, next); else useDbStore.getState().mutate(dbRef, next) }
    if (compact) return
    if (localMode) { setLocal(fn); return } // 内存源 / 只读挂载:视图态写本地,永不落盘
    if (draftMode) {
      const nextViews = viewsOf(fn(db))
      const before = new Map(ownViews.map((v) => [v.id, v]))
      if (!refs) {
        for (const v of nextViews) { if (before.get(v.id) !== v) touchedViews.current.add(v.id); before.delete(v.id) }
        for (const id of before.keys()) touchedViews.current.add(id) // 在这处删掉的
      }
      setDraftViews((prev) => viewsOf(fn({ ...dbProp, views: prev })).map((v) => localView(dbProp, v)))
      const half = refs ? fn : fileHalf(fn, ownViews)
      // 只动了视图就别排队:mutate 无条件进重放队列,空改动会在冲突后变成一次多余的写。
      if (half(dbProp) !== dbProp) write((d) => keepNewColumnsOut(d, half(d)))
      return
    }
    const next = (d: DbFile): DbFile => keepNewColumnsOut(d, fn(d))
    write(opts?.dashTableId ? d => d.tableId === opts.dashTableId ? next(d) : d : next)
  }
  const dbPath = useDbStore((s) => (memory ? undefined : s.entries[dbRef]?.path)) ?? dbRef // 规范文件路径(= 日历成员键 / openDb 用)
  const vault = usePageStore((s) => s.vaultRoot) ?? ''
  const calByVault = useCalendarConfig((s) => s.byVault)
  useEffect(() => {
    if (!vault || memory || dbRef === HUMAN_CAL) return
    return calendarSettingsSync.acquire(() => vault)
  }, [vault, memory, dbRef])
  // Todo lists = calendar members with a done column (and the default calendar): their title column is the todo box's Markdown.
  const mdTitleCol = todoTitleColumn(vault, calByVault, dbRef === HUMAN_CAL ? HUMAN_CAL : dbPath, db.columns)

  const identityId = db.columns[0]?.id
  const isIdentity = (colId: string): boolean => colId === identityId

  // 视图:激活项是本嵌入的局部态(同 db 多处嵌入各看各的,切 tab 不写盘);视图定义存 .db。
  // 激活视图初值:从嵌入语法的视图名(initialView)按名字解析;找不到=null(回退首个视图)。
  const [viewId, setViewId] = useState<string | null>(() => (draftView ? DRAFT_VIEW_ID : resolveViewSelector(viewsOf(db), initialView)?.id ?? null))
  // External embed changes (including undo) update the view without remounting its React root.
  useEffect(() => {
    if (draftView) return
    setViewId(resolveViewSelector(viewsOf(db), initialView)?.id ?? null)
    // View/data edits must not reset a local tab selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialView])
  const views = viewsOf(db)
  const selected = resolveViewSelector(views, initialView)
  const upgraded = selected && initialView && selected.previousNames?.includes(initialView) ? selectorForView(views, selected) : undefined
  useEffect(() => {
    if (!viewsLocal && upgraded && upgraded !== initialView && !card?.opts.dashViewId) onViewChange?.(upgraded)
  }, [viewsLocal, initialView, upgraded, onViewChange, card?.opts.dashViewId])
  const bound = opts?.dashViewId ? views.find(v => v.id === opts.dashViewId) : undefined
  const view = bound ?? views.find((v) => v.id === (compact ? compact.viewId : viewId)) ?? views[0]
  const formView = view.type === 'form' && !readOnly
  const cardForm = !!compact && view.type === 'form'
  const [formMode, setFormMode] = useFormMode(formScope(dbPath, pagePath), view, formScope(dbPath, pagePath) !== dbPath)
  /** 结果页自己写着算了几份,页头那个行数的范围不一样,这时不写。 */
  const resultsOn = formView && formMode === 'results' && !localMode && !hideTools && !opts
  const formPublish = useFormPublish(cardForm || (formView && !viewsLocal) ? dbPath : null, view.id, !!view.form?.fields)
  const invalidBinding = opts && (!opts.dashTableId && (!opts.dashRevision || opts.dashRevision !== revision))
    || (opts?.dashViewId && !bound) || (opts?.dashTableId && db.tableId !== opts.dashTableId)
    || (initialView && !selected && !bound && !draftView)
  const pageFilters = useContext(DashFiltersCtx)
  const { locale: cardLocale } = useI18n()
  const inCard = useContext(InDashboardCard)
  const databaseCore = useDatabaseCore(state => state.context)
  const combined = view.type === 'combined' && !memory
  const addCombined = () => {
    if (viewsLocal || !databaseCore) return
    const title = t('dbembed.combined')
    let name = title
    for (let i = 2; views.some(v => v.name === name); i++) name = title + ' ' + i
    const next: DbView = { id: dbId(), name, type: 'combined', combined: basePair }
    m(d => ({ ...d, views: [...viewsOf(d), next] }))
    pickView(next)
    setPop(null)
  }
  // 用户显式切/建视图:置激活 + 把视图名回写进笔记的嵌入块 md(持久化,每处嵌入各记各的)。
  const pickView = (v: DbView): void => { setViewId(v.id); onViewChange?.(selectorForView(views.some(existing => existing.id === v.id) ? views : [...views, v], v)) }
  const addView = (type: DbViewType): void => {
    if (readOnly) return
    const v: DbView = { id: dbId(), name: t(VIEW_META[type].labelKey), type }
    if (type === 'form') seedFormMode(formScope(dbPath, pagePath), v.id, 'edit')
    m((d) => ({ ...d, views: [...viewsOf(d), type === 'form' ? pinFields(d.columns, v) : v] }))
    pickView(v)
    setPop(null)
  }
  const duplicateView = (source: DbView): void => {
    if (readOnly) return
    const baseName = t('dbembed.viewCopyName', { name: source.name })
    let name = baseName
    let suffix = 2
    while (views.some((candidate) => candidate.name === name)) name = `${baseName} ${suffix++}`
    const copy: DbView = { ...structuredClone(source), previousNames: undefined, id: dbId(), name }
    m((d) => ({ ...d, views: [...viewsOf(d), copy] }))
    pickView(copy)
    setPop(null)
  }
  /** rebase:冲突重放时按最新的视图列表重算 patch;缺 = 原样套上。 */
  const patchView = (id: string, patch: Partial<DbView>, rebase?: (latest: DbView[]) => Partial<DbView>): void => {
    m((d) => ({ ...d, views: patchDbView(viewsOf(d), id, rebase ? rebase(viewsOf(d)) : patch) }))
    const previous = views.find(v => v.id === id)
    if (!patch.name || !previous || previous.name === patch.name) return
    const updated = patchDbView(views, id, patch)
    const selector = selectorForView(updated, updated.find(v => v.id === id)!)
    if (id === view.id) onViewChange?.(selector)
    if (!viewsLocal && vault && resolveViewSelector(views, previous.name)?.id === id) {
      void propagateDbViewRename(vault, dbPath, id, previous.name)
    }
  }
  /** 只换布局(和跟着它走的缺省名);筛选、排序、隐藏列和各布局自己的配置都留着,换回来照旧。 */
  const changeLayout = (target: DbView, type: DbViewType): void => {
    if (readOnly || target.type === type || !canChangeLayout(target)) return
    const was = target.name
    const name = layoutName(views, target, type, t)
    patchView(target.id, { type, name }, (latest) => {
      const now = latest.find((v) => v.id === target.id)
      if (!now || now.name === was) return { type, name }
      // 别处刚改过名:留它的名字。嵌入可能已经写成 name,记进曾用名才找得到
      return name === was || resolveViewSelector(latest, name) ? { type } : { type, previousNames: [...(now.previousNames ?? []), name] }
    })
  }
  const delView = (id: string): void => {
    if (readOnly) return
    m((d) => {
      const rest = viewsOf(d).filter((v) => v.id !== id)
      return { ...d, views: rest.length ? rest : [DEFAULT_DB_VIEW] }
    })
    if (viewId === id) { setViewId(null); onViewChange?.(null) } // 删的是活动视图 → 嵌入回到默认(去管道段)
    setPop(null)
  }
  // 排序自 2.7 起落盘在视图上;2.8 起支持多列(sorts),写端保持 sort = sorts[0] 镜像供旧应用读。
  // eslint-disable-next-line react-hooks/exhaustive-deps -- sortsOf 只读这两个字段
  const sorts = useMemo(() => sortsOf(view), [view.sorts, view.sort])
  const sortOf = (colId: string): { dir: 'asc' | 'desc'; idx: number } | null => {
    const i = sorts.findIndex((s) => s.colId === colId)
    return i < 0 ? null : { dir: sorts[i].dir, idx: i }
  }
  const kindOf = kindOfIn(db.columns)
  /** 本视图可见列:先按视图独立列序(view.order,缺 = 全局序;首列恒 0 位)排,再滤隐藏列;首列(身份列)恒可见。
   *  投影列(lookupKind='links')与普通列一样参与排序,不特殊对待。 */
  const visCols = orderColumns(db.columns, view.order).filter((c, i) => i === 0 || !(view.hidden ?? []).includes(c.id))

  // 关联表(rowlink)目标库 + 反向引用(lookup 带 refDb+lookupBackCol)要扫的目标库:按需加载 + 窄订阅
  // (只跟这些路径的 entry.data 引用变化,别的库编辑不扰动本嵌入)。
  // ⚠️ 反向 lookup 列自己带 refDb 却不是 rowlink —— 漏收它 = 目标库永不加载、rollup 恒空且不刷新。
  const refPaths = useMemo(
    () => [...new Set(db.columns.filter((c) => (c.type === 'rowlink' || isBackLookup(c)) && c.refDb).map((c) => c.refDb as string))],
    [db.columns],
  )
  useEffect(() => {
    if (memory) return // 内存源没有磁盘锚:关联列的目标库无从加载,也不该去动 store
    for (const p of refPaths) void useDbStore.getState().load(p, p)
  }, [memory, refPaths])
  const refDbs = useDbStore(useShallow((s) => refPaths.map((p) => s.entries[p]?.data ?? null)))
  const targetOf = (col: DbColumn): { path: string; db: DbFile } | null => {
    // 反向 lookup(含投影列)的 refDb 也在 refPaths 里:投影 cell 渲 chip / 开 picker 要目标库整份
    if (!(col.type === 'rowlink' || isBackLookup(col)) || !col.refDb) return null
    const d = refDbs[refPaths.indexOf(col.refDb)]
    return d ? { path: col.refDb, db: d } : null
  }
  /** 按路径取目标库(computeRowsLookups 的 getDb 契约;未收进 refPaths / 未加载 → null)。 */
  const refDbByPath = (p: string): DbFile | null => {
    const i = refPaths.indexOf(p)
    return i < 0 ? null : (refDbs[i] ?? null)
  }

  const isTableLike = !combined && !['list', 'kanban', 'calendar', 'gallery', 'chart', 'form', 'gantt'].includes(view.type)
  // 层级树(2.9):view.treeCol 指本表的自指关联列时,表格体按父子缩进渲染。判据单源在 rowLink.resolveTreeCol
  // (列还在且仍是 rowlink+refDb 指回本表);按 db.columns 解析而不是 visCols —— 把父列隐藏只看缩进是常见用法。
  const treeCol = isTableLike ? resolveTreeCol(db.columns, view.treeCol, [dbPath, dbRef]) : null
  // 表格按属性值分组；支持的基类见 groupRows.ts，日期档位见 view.groupUnit。
  // ⚠️ 与层级树**互斥,树优先**:树序是全表一条链,再切成组只会让父子跨组分离(父在别组 = 孤儿 = 整表退平铺,
  //    白开一场)。菜单里分组区在开了树时灰掉并写明理由。
  const groupKind = (c: DbColumn): string => isDateish(c) ? 'date' : resolveBaseType(c.type)
  const groupColumns = db.columns.filter((c) => c.id !== '__actions' && !['rowlink', 'lookup', 'file'].includes(c.type) && GROUP_TYPES.has(groupKind(c)))
  const tableGroupCol = isTableLike && view.groupBy && !treeCol
    ? (groupColumns.find((c) => c.id === view.groupBy) ?? null)
    : null
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  // ponytail: 树节点折叠态只存内存(与分组折叠同款),**不落盘** —— 它是「我现在想看哪块」的临时视线,
  // 不是视图配置;落盘会让同一视图的多处嵌入/多标签互相抢折叠状态。键带 view.id:切视图自动复位。
  const [collapsedNodes, setCollapsedNodes] = useState<Set<string>>(new Set())
  // 规则行折叠:与层级树互斥(树优先,同分组那条的理由:树序是一条链,折进汇总行父子就散了);可与属性分组叠加(组内折叠)。
  // 展开态同样只存内存、键带 view.id;**缺省全折** —— 折叠就是为了先看汇总。
  const foldRule = useMemo(
    () => (isTableLike && !treeCol ? resolveFold(view.fold, db.columns) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只读 view.fold 与列集
    [isTableLike, treeCol, view.fold, db.columns],
  )
  const [expandedFolds, setExpandedFolds] = useState<Set<string>>(new Set())

  // 行数据源:笔记视图从 store 合成(cell key = 列 id = frontmatter 键;page 列 = 笔记标题)。
  const baseRows: DbRow[] = useMemo(() => {
    if (!isNoteView) return db.rows
    return (nvProps ?? []).map((p) => ({
      id: p.path,
      cells: Object.fromEntries(db.columns.map((c) => [c.id, c.type === 'page' ? p.title : noteCellValue(p.fm[c.id], c)])),
    }))
  }, [isNoteView, db.rows, db.columns, nvProps])
  /** 笔记视图里是属性的原值:换类型前的预览按它算,和换完显示的才一致。 */
  const rawRows: DbRow[] = useMemo(() => (isNoteView
    ? (nvProps ?? []).map((p) => ({ id: p.path, cells: Object.fromEntries(db.columns.map((c) => [c.id, c.type === 'page' ? p.title : noteRaw(p.fm[c.id])])) }))
    : db.rows), [isNoteView, db.rows, db.columns, nvProps])

  /** 投影列(可编辑反向关联)的唯一写口:真值在目标表(refDb)的 backCol rowlink cell,所以对**目标表**做一次 mutate
   *  (单文件、原子、无跨文件事务);先 load 确认目标库在 store 里。fn 在回调内按最新目标表算(CAS 冲突重放语义),
   *  不用渲染期闭包里的 ids;没变化返 null → 不产生保存/撤销点。本表磁盘永不落投影 cell。 */
  const mutateBackLinks = (col: DbColumn, fn: (target: DbFile) => DbRow[] | null): void => {
    if (readOnly || memory) return // ⚠️ 它**不经 m**,直调 store 写的还是**另一张表** —— 必须自己带闸
    const ref = col.refDb as string
    mutateLinked(ref, dbRef, (t) => { const rows = fn(t); return rows ? { ...t, rows } : t })
  }
  const editBackLink = (col: DbColumn, rowId: string, targetRowId: string, add: boolean): void =>
    mutateBackLinks(col, (t) => backLinkEdit(t, col.lookupBackCol as string, rowId, targetRowId, add))

  const setCell = (rowId: string, colId: string, v: CellValue | undefined): void => {
    if (readOnly) return // ⚠️ 必须在下面的活动日志之前:否则只读表也会记一串幽灵编辑
    const col0 = db.columns.find((c) => c.id === colId)
    const colType = col0?.type ?? ''
    // 投影列:isComputed 闸对它放行到专用写口(整格赋值 = 指回本行的目标行集合恰好 = v 里的 id;undefined/[] = 全摘);其余计算列照旧拒
    if (col0 && isLinksProjection(col0)) { mutateBackLinks(col0, (t) => backLinkSet(t, col0.lookupBackCol as string, rowId, rowLinkIds(v))); return }
    if (isComputed(colType)) return // 计算列只读,物化值绝不落盘
    if (isIdentity(colId) && typeof v === 'string') v = titleLine(v)
    if (isStamped(colType)) return // 盖章列(自动编号/创建时间)建行即定,之后只读(Cell 不给入口只是纪律,这里才是护栏)
    // 活动日志:行属性变更(通用,任何列类型)——row.edit db+p=列名+v=新值+行标题,同格 10s 防抖取末态。
    // 身份列变更 text=新标题;其余列行名从合成 baseRows 取(笔记视图 db.rows 不是显示行)。
    const actCol = db.columns.find((c) => c.id === colId)
    if (actCol) {
      const idColId = db.columns[0]?.id ?? ''
      const name = colId === idColId ? shortVal(v) : shortVal(baseRows.find((r) => r.id === rowId)?.cells[idColId])
      actDebounced('row.edit', { db: dbRef, p: actCol.name, v: shortVal(v), text: name }, `${dbRef}|${rowId}|${colId}`)
    }
    if (isNoteView) {
      if (localMode) return // 内存表不落盘,笔记文件也不能动
      const col = db.columns.find((c) => c.id === colId)
      if (col?.type === 'page') {
        // Page Name = 文件名:提交即重命名笔记(不落 frontmatter)。
        if (v != null && String(v).trim()) void nv().renameNote(noteFolder as string, rowId, String(v))
        return
      }
      setNoteCell(dbRef, noteFolder as string, rowId, colId, v, resolveBaseType(col?.type ?? 'text'))
      return
    }
    m((d) => ({
      ...d,
      rows: d.rows.map((r) => {
        if (r.id !== rowId) return r
        const cells = { ...r.cells }
        if (v === undefined) delete cells[colId]
        else cells[colId] = v
        return { ...r, cells }
      }),
    }))
  }
  /** 新行,可带初值(看板加卡入组/日历日格加行);笔记视图 = 建笔记后逐键写 frontmatter。 */
  const addRow = (initial?: Record<string, CellValue>): void => {
    if (fixed) return // ⚠️ 同 setCell:要在下面的 act() 之前
    insertRow(initial, m)
  }
  /** 聊天卡里交一份问卷。卡是只读的,m 和 addRow 都关着:只有这里直接写,而且只认编号对得上的这张表。 */
  const submitCardForm = (cells: Record<string, CellValue>): void =>
    insertRow(cells, (fn) => useDbStore.getState().mutate(dbRef, (d) => (d.tableId === db.tableId ? keepNewColumnsOut(d, fn(d)) : d)))
  const insertRow = (initial: Record<string, CellValue> | undefined, write: (fn: (d: DbFile) => DbFile) => void): void => {
    // 活动日志:含 todo 列=任务、日期列=日程,其余=普通行(标题此刻必空,由 setCell 的 task.name 补)
    // created(创建时间)虽算日期列,但一张只有它的表不是日程表 → 不算 event.new
    act(db.columns.some((c) => c.type === 'todo') ? 'task.new' : db.columns.some((c) => isDateish(c) && c.type !== 'created') ? 'event.new' : 'row.new', { db: dbRef })
    if (isNoteView) {
      if (localMode) return
      void nv().addNote(noteFolder as string).then((p) => {
        if (!initial) return
        for (const [k, v] of Object.entries(initial)) {
          const col = db.columns.find((c) => c.id === k)
          if (col && col.type !== 'page') nv().setProp(noteFolder as string, p, k, v, resolveBaseType(col.type))
        }
      }, () => { /* 没建成:birthNoteFile 已提示 */ })
      return
    }
    // ⚠️ id 必须在回调**外**定下:冲突重放会重跑这个回调(见 dbStore 的 pendingOps),
    // 回调内生成 = 每次重放换一个新 id,后续那条「往这行填内容」的 op 就找不到目标了。
    const rowId = dbId()
    // 而盖章(自动编号 max+1 / 创建时间)恰好相反,必须在回调**内**按 d.rows 算:重放时 d 是重读后的最新
    // 磁盘行,引擎刚加进来的那行也在里面 → 编号不撞;initial(看板分组值/日历日期)压在盖章之后。
    // 盖章压在**最后**(与 dbAggregateStore.createAggEvent 同序):看板/日历给的 initial 只会是分组列或日期列,
    // 与盖章键不重叠时照常保留;若用户把日历锚在 created 列上,点击日不得伪造创建时间(codex 抓的)。
    write((d) => ({ ...d, rows: [...d.rows, { id: rowId, cells: { ...(initial ?? {}), ...newRowCells(d) } }] }))
    if (view.type !== 'form') requestAnimationFrame(() => {
      const cell = tableRef.current?.querySelector<HTMLElement>(`[data-row="${rowId}"] [data-db-cell]`)
      if (cell) focusGridCell(cell, true)
      else setPop({ kind: 'row', rowId, x: 0, y: 0 })
    })
  }
  /** 拖拽重排:把 dragId 挪到 targetId 之前/之后。顺序就是 db.rows 的数组序,直接落盘。 */
  const reorderRow = (dragId: string, targetId: string, after: boolean): void => {
    if (fixed) return
    m((d) => {
      const rows = moveRow(d.rows, dragId, targetId, after)
      return rows === d.rows ? d : { ...d, rows } // 引用没变 = 没动 → 不产生保存/撤销点
    })
  }
  const delRow = (rowId: string): void => { delRows([rowId]) }
  /** false = 没删,比如笔记视图里问过之后点了取消。 */
  const delRows = (ids: string[]): boolean => {
    if (readOnly || !ids.length) return false
    if (isNoteView) {
      if (localMode || !window.confirm(t(ids.length > 1 ? 'dbembed.deleteNotesConfirm' : 'dbembed.deleteNoteConfirm', { n: ids.length }))) return false
      void nv().deleteNotes(noteFolder as string, ids)
      return true
    }
    const gone = new Set(ids)
    // 同文件内的自引用(本表 rowlink 指回本表)顺手摘掉;跨文件悬空刻意不级联(见 rowLink.dropSelfRefs)。
    // 在回调内按 d 算(CAS 重放语义),不用渲染期闭包的 rows:重放时只删还在的行;表在别处换成了笔记视图就不动。
    withRowsDeleted(undoRef, ids.length, () => m((d) => {
      const here = d.source?.folder === undefined ? d.rows.filter((r) => gone.has(r.id)) : []
      return here.length ? here.reduce((acc, r) => dropSelfRefs(acc, r.id, [dbPath, dbRef]), { ...d, rows: d.rows.filter((r) => !gone.has(r.id)) }) : d
    }))
    keepFocus(tableRef.current)
    return true
  }
  /** 加一列(给了 at 就挨着那一列),跟着打开它的菜单、选中列名,接着就能起名和选类型。
   *  笔记视图的列编号 = 笔记里的属性名,要看着最新的列取一个没用过的,只能在函数里定。 */
  const addCol = (e: ReactMouseEvent | null, at?: { colId: string; side: 'left' | 'right' }): void => {
    if (fixed) return
    const r = (e?.currentTarget as HTMLElement | undefined)?.getBoundingClientRect()
    const rid = dbId() // 同 addRow:回调外定 id,重放才是确定的
    let newId = rid
    m((d) => {
      // 普通表的缺省显示名按当前语言给(落盘后就是普通用户数据,之后改语言不动它);笔记视图那支恒中文不可翻。
      let col: DbColumn = { id: rid, name: nextColumnName(d.columns, (n) => t('dbembed.newColName', { n })), type: 'text' }
      if (isNoteView) {
        const have = new Set(d.columns.map((c) => c.id))
        newId = '属性'
        for (let i = 2; have.has(newId); i++) newId = `属性${i}`
        col = { id: newId, name: newId, type: 'text' }
      }
      return at ? insertColumn(d, view.id, col, at.colId, at.side) : { ...d, columns: [...d.columns, col] }
    })
    if (!isTableLike) return
    setPop({ kind: 'colmenu', colId: newId, naming: true, ...(at && pop ? { x: pop.x, y: pop.y, anchorTop: pop.anchorTop } : r ? { x: r.left, y: r.bottom + 4, anchorTop: r.top } : { x: 0, y: 0 }) })
  }
  /** 连数据复制一列。笔记视图的数据在各篇笔记里,不给这一项。 */
  const duplicateCol = (col: DbColumn): void => {
    if (fixed || isNoteView) return
    const newId = dbId(), name = t('dbembed.viewCopyName', { name: col.name })
    m((d) => copyColumn(d, view.id, col.id, newId, name))
  }
  /** 改列配置的唯一写口(改名/改类型/列菜单各项都经这里)。
   *  关联列**换目标表** → 依赖它的正向 lookup 作废(lookupRel/lookupCol 置空,ColMenu 显示「待重新配置」:lookupCol 是旧目标表的列 id,
   *  留着必悬空),本列的 titleCol/refFilter 同理一并清。
   *  ⚠️ 关联列**改成别的类型不清**:切类型本就是非破坏式的(列自己的 refDb 留着),依赖它的 lookup 只是**休眠**——lookup.ts 只沿
   *  type==='rowlink' 的列取值,期间显示空、ColMenu 提示「原关联列已失效」;改回关联表即原样恢复。之前一改类型就清是不可逆的
   *  (Codex 评审抓的),真正的 detach 只剩换 refDb 与删列(delCol)两处。 */
  const patchCol = (colId: string, patch: Partial<DbColumn>): void => {
    if (fixed) return
    m((d) => {
      const old = d.columns.find((c) => c.id === colId)
      if (!old) return d
      let columns = d.columns.map((c) => (c.id === colId ? { ...c, ...patch } : c))
      const refDbChanged = old.type === 'rowlink' && 'refDb' in patch && patch.refDb !== old.refDb
      if (refDbChanged) columns = detachLookups(columns.map((c) => (c.id === colId ? { ...c, titleCol: undefined, refFilter: undefined, refFilterMode: undefined } : c)), colId)
      return { ...d, columns }
    })
  }
  const setColType = (col: DbColumn, type: string, opts: ConvertOptions = {}): void => {
    if (fixed || col.type === type) return
    withUndoToast(undoRef, t('dbundo.typeChanged', { name: col.name, type: t(colMeta(type).labelKey) }), () => {
      if (!isConversion(col.type, type)) { patchCol(col.id, { type }); return }
      // 笔记视图的格子在笔记里:只借它们算出要新加哪些选项,行不写进表文件
      m((d) => isNoteView
        ? { ...convertColumn({ ...d, rows: rawRows }, col.id, convertTarget(type)), rows: d.rows }
        : convertColumn(d, col.id, convertTarget(type), opts))
    })
  }
  // 列改名:笔记视图的属性列 → 跨该文件夹所有笔记重写 frontmatter 键(列 id = 键);其余仅改显示名。
  const renameCol = (col: DbColumn, name: string): void => {
    if (fixed) return
    if (isNoteView && col.type !== 'page' && name !== col.id) {
      // 目标属性已经有了(包括没列出来的):改过去会盖掉笔记里它自己的值
      if (db.columns.some((c) => c.id === name) || nvProps?.some((p) => Object.hasOwn(p.fm, name))) { notifyApp({ text: t('dbembed.propTaken', { name }) }); return }
      // 不进撤销:它改写整个文件夹的笔记,这之间笔记可能又被改过,倒着改一遍会搬走别人写的值
      withoutUndo(() => m((d) => renameColumnId(d, col.id, name), { refs: true }))
      void nv().renameProp(noteFolder as string, col.id, name)
      forgetUndo(dbRef)
      setPop((p) => (p?.colId === col.id ? { ...p, colId: name } : p))
    } else {
      m((d) => renameKeepingTitles(d, col.id, name), { refs: true })
    }
  }
  /**
   * 列重排:列顺序就是 `db.columns` 的数组序(**没有每视图的列序**,visCols 只是在它上面滤掉隐藏列),
   * 所以直接复用行拖拽那份 moveRow。
   *
   * ⚠️ 首列是**标题列**:`dbRowTitle` 恒取 `columns[0]`,看板/日历/画廊的卡片标题、以及**别的表
   * rowlink 芯片上显示的文字**(linkLabel 在没设 titleCol 时的缺省)全从它来。所以它既不能被拖走、别的列也不能
   * 落到它前面 —— 否则拖一下列顺序,全库的关联芯片会集体改名。这道闸在这里(权威),不只在 UI 上灰掉。
   */
  /** 视图带独立列序时的落点:在 orderColumns 的**结果**上跑 moveColumn(这样它看到的 [0] 才是首列,闸才成立;
   *  直接把 order.map(id=>({id})) 喂给它,order 里首列不在 0 位时闸就失效),存回 id 序;没变 → null。 */
  const moveViewOrder = (columns: DbColumn[], order: string[], dragId: string, targetId: string, after: boolean): string[] | null => {
    const cur = orderColumns(columns, order)
    const next = moveColumn(cur, dragId, targetId, after)
    return sameOrder(next, cur) ? null : next.map((c) => c.id)
  }
  const reorderCol = (dragId: string, targetId: string, after: boolean): void => {
    if (readOnly) return
    // 先按当前快照挡掉「看着什么也没发生」的手势(拖到自己身上、拖到已相邻的那一侧)。必须挡在 m()
    // **之前**:mutate 是无条件把回调排进 pendingOps 的,而 pendingOps 会在 CAS 冲突后重放到别人
    // 刚写的新数据上 —— 一次视觉空操作到那时就成了真改动,把对方的列序顶回去(Codex 抓的)。
    const noop = view.order
      ? moveViewOrder(db.columns, view.order, dragId, targetId, after) === null
      : sameOrder(moveColumn(db.columns, dragId, targetId, after), db.columns)
    if (noop) return
    // 首列闸在 moveColumn 里、按它拿到的那份 columns 判 —— 本回调会被重放到重读后的新数据上,
    // 判据必须跟着那份数据走,不能用渲染期闭包里的 identityId(见 moveColumn 的注释)。
    // 「写视图还是写全局」同理按 d 里的视图判,不吃渲染期的 view.order。
    m((d) => {
      const v = viewsOf(d).find((x) => x.id === view.id)
      if (v?.order) {
        const order = moveViewOrder(d.columns, v.order, dragId, targetId, after)
        return order ? { ...d, views: viewsOf(d).map((x) => (x.id === v.id ? { ...x, order } : x)) } : d
      }
      const columns = moveColumn(d.columns, dragId, targetId, after)
      return sameOrder(columns, d.columns) ? d : { ...d, columns }
    })
  }
  /** 列菜单的「← 左移 / 右移 →」:按**可见**相邻列算落点,否则相邻列恰好被隐藏时点了看着像没反应。 */
  const moveColBy = (colId: string, dir: -1 | 1): void => {
    if (readOnly) return
    const i = visCols.findIndex((c) => c.id === colId)
    const target = visCols[i + dir]
    if (i < 0 || !target) return
    reorderCol(colId, target.id, dir > 0)
  }
  const delCol = (colId: string): void => {
    if (fixed) return
    if (isIdentity(colId)) return // 首列(Name)不可删除
    const gone = db.columns.find((c) => c.id === colId)?.name ?? ''
    withUndoToast(undoRef, t('dbundo.colDeleted', { name: gone }), () => m((d) => ({
      ...d,
      columns: detachLookups(d.columns.filter((c) => c.id !== colId), colId), // 删的是关联列 → 沿它取值的 lookup 待重新配置
      rows: d.rows.map((r) => {
        if (!(colId in r.cells)) return r
        const cells = { ...r.cells }
        delete cells[colId]
        return { ...r, cells }
      }),
    })))
    keepFocus(tableRef.current)
  }
  const createOption = (colId: string, label: string): void => {
    if (fixed) return
    m((d) => ({
      ...d,
      columns: d.columns.map((c) =>
        c.id === colId && !(c.options ?? []).includes(label) ? { ...c, options: [...(c.options ?? []), label] } : c,
      ),
    }))
  }

  const setOptionColor = (colId: string, label: string, color?: OptionColorName): void => {
    if (fixed) return
    m((d) => ({ ...d, columns: d.columns.map((c) => (c.id === colId ? { ...c, optionColors: withOptionColor(c.optionColors, label, color) } : c)) }))
  }

  const optionTools: OptionTools = {
    usage: (colId) => optionUsage(isNoteView ? { ...db, rows: baseRows } : db, colId),
    edit: (fn, toast) => { if (toast) withUndoToast(undoRef, t(toast.key, toast.vars), () => m(fn, { refs: true })); else m(fn, { refs: true }) },
    group: (act) => { if (undoRef === undefined) act(); else undoGroup(undoRef, undefined, act) },
    canRename: !isNoteView,
    fixed: !!onlyRows,
  }

  /** 卡片/事件标题 = 首列(身份列)显示值;待办清单的标题列是行内 Markdown,这里读纯文字(不露 `**`)。 */
  const rowTitle = (r: DbRow): string => (mdTitleCol ? inlineMarkdownToPlain(dbRowTitle(db, r)) : dbRowTitle(db, r)) || t('dbembed.untitled')
  /** 单元格环境(附件/关联表列用);env 身份跟 refDbs 走,目标库更新时 Cell 重渲染。 */
  // eslint-disable-next-line react-hooks/exhaustive-deps -- targetOf 闭包依赖 refPaths/refDbs/db.columns(已在列)
  const cellEnv = useMemo<CellEnv>(() => ({
    dbPath,
    readOnly: readOnly && !cardForm, // 问卷里传附件只动草稿行
    targetOf,
    backLinkEdit: editBackLink,
    projectionIssue: (c) => projectionIssue(c, refDbByPath, [dbPath, dbRef])?.detail ?? null,
  }), [dbPath, readOnly, cardForm, refDbs, refPaths, db.columns])
  const allFiles = usePageStore((s) => s.files)
  const dbFiles = useMemo(() => allFiles.filter((f) => /\.db$/i.test(f) && f !== dbPath), [allFiles, dbPath])
  /** 目标表列清单(lookup 配置用;目标库没加载完给空)。 */
  const targetColsOf = (refDb: string): DbColumn[] => useDbStore.getState().entries[refDb]?.data?.columns ?? []
  /** 画廊封面:首个附件列里**第一张图片**(仅图片扩展名;URL 直用);附件列里没有图 → 取行正文里的第一张图
   *  (`![[库内路径]]` 按双链文件口径解析,`![](url)` 同附件格:URL 直用、相对路径按 .db 所在目录)。
   *  ⚠️ 走 fileRefs 而不是 `typeof raw === 'string'`:多附件格是数组,老写法会让这类行的封面整个消失。 */
  const coverOf = (r: DbRow): ReactNode => {
    const fc = visCols.find((c) => c.type === 'file')
    const raw = fc ? fileRefs(r.cells[fc.id]).find((x) => IMG_EXT_RE.test(x.split('?')[0])) : undefined
    const src = raw ? fileSrc(dbPath, raw) : bodyCoverSrc(r.body)
    if (!src) return null
    return <img className="amx-db-card-cover" src={src} alt="" loading="lazy" />
  }
  const bodyCoverSrc = (body: string | undefined): string | null => {
    const img = firstBodyImage(body)
    if (!img) return null
    if (img.kind === 'md') { // Markdown 目标是 URL 编码的(`My%20Photo.png`),附件格存的是字面文件名:本地路径先解码再按附件格的规则取
      if (/^https?:\/\//i.test(img.src)) return img.src
      let raw = img.src
      try { raw = decodeURI(img.src) } catch { /* 编码坏了就照原样 */ }
      return fileSrc(dbPath, raw)
    }
    const hit = resolveFileLink(img.target, allFiles, dbPath)
    return hit ? toAssetUrl(hit) : img.target.includes('/') ? toAssetUrl(img.target) : null // 文件清单还没载入时,带路径的照路径取
  }
  /** 弹层落点 = 按钮下沿(放不下时 OverlayAt 自会翻到 anchorTop=按钮上沿之上)。
   *  ⚠️别在这里按「估算高度」预夹 y:预夹过的 y 会被当成真锚点再翻一次面(codex#2)。 */
  const openRow = (e: ReactMouseEvent, rowId: string): void => {
    // 宿主接管开行(插件面板打开自己的编辑抽屉):一处分流,看板/日历/画廊/甘特四个既有调用点自动跟上。
    if (onRowOpen) {
      const r = rows.find((x) => x.id === rowId)
      if (r) onRowOpen(r)
      return
    }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setPop({ kind: 'row', rowId, x: r.left, y: r.bottom + 4, anchorTop: r.top })
  }
  /** 笔记视图列 id 是固定的 frontmatter 键。列名和选项在点击时翻译，保存冲突重放时沿用。 */
  const addStatusCol = (): void => {
    if (fixed) return
    const rid = dbId()
    const baseName = translate('amadeus.default.statusColumn')
    const options = [
      translate('amadeus.default.statusTodo'),
      translate('amadeus.default.statusInProgress'),
      translate('amadeus.default.statusDone'),
    ]
    m((d) => {
      const id = isNoteView ? '状态' : rid
      if (isNoteView && d.columns.some((c) => c.id === id)) return d
      const name = guideColumnName(d.columns, baseName)
      return { ...d, columns: [...d.columns, { id, name, type: 'select', options }] }
    })
  }
  const addDateCol = (): void => {
    if (fixed) return
    const rid = dbId()
    const baseName = translate('amadeus.default.dateColumn')
    m((d) => {
      const id = isNoteView ? '日期' : rid
      if (isNoteView && d.columns.some((c) => c.id === id)) return d
      const name = guideColumnName(d.columns, baseName)
      return { ...d, columns: [...d.columns, { id, name, type: 'calendarDate' }] }
    })
  }

  // 笔记视图:切换数据来源文件夹 → 并集推导列(导入该文件夹笔记的 frontmatter 键)。
  const setFolder = async (folder: string): Promise<void> => {
    if (fixed) return
    const props = await amadeus.listPageProps(folder)
    m((d) => ({ ...d, source: { folder }, columns: deriveColumns(d.columns, props.map((p) => p.fm)) }), { record: false })
    void nv().refresh(folder)
    setPop(null)
  }

  /** 单列排序入口(列菜单/表头):设为唯一排序;null = 清空。多列走 cycleSort。 */
  const setColSort = (colId: string, dir: 'asc' | 'desc' | null): void => {
    patchView(view.id, dir === null ? { sorts: undefined, sort: undefined } : { sorts: [{ colId, dir }], sort: { colId, dir } })
    onSort?.(dir === null ? null : { colId, dir }) // 宿主自己也记一份:它重渲一次不至于把排序丢了
  }
  /** 只读表的表头左键:就地循环 升→降→清(配置项都收进了右键的列菜单)。 */
  const cycleColSortLocal = (colId: string): void => {
    const cur = sortOf(colId)
    setColSort(colId, cur === null ? 'asc' : cur.dir === 'asc' ? 'desc' : null)
  }
  /** 视图菜单多列排序:点击循环 升→降→移除;新列追加末位。sort 恒 = sorts[0] 镜像。 */
  const cycleSort = (colId: string, targetView = view): void => {
    const sorts = sortsOf(targetView)
    const i = sorts.findIndex((s) => s.colId === colId)
    const next =
      i < 0 ? [...sorts, { colId, dir: 'asc' as const }]
      : sorts[i].dir === 'asc' ? sorts.map((s, j) => (j === i ? { ...s, dir: 'desc' as const } : s))
      : sorts.filter((_, j) => j !== i)
    patchView(targetView.id, { sorts: next.length ? next : undefined, sort: next[0] })
  }
  const clearSorts = (targetView = view): void => patchView(targetView.id, { sorts: undefined, sort: undefined })

  // today() 的换日键:跨午夜后计算列不该继续显示昨天的结果 —— 到点换键,memo 随之重算。
  const [dayKey, setDayKey] = useState(todayStr)
  useEffect(() => {
    const now = new Date()
    const msToMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime()
    const timer = setTimeout(() => setDayKey(todayStr()), msToMidnight + 1000)
    return () => clearTimeout(timer)
  }, [dayKey])

  // now() 按分钟换键;没有公式用到它(含引用列指到的目标表)就不起计时器,省得整表每分钟白算一遍。
  const usesNow = [db, ...(db.columns.some((c) => c.type === 'lookup') ? refDbs : [])]
    .some((d) => d?.columns.some((c) => c.type === 'formula' && /\bnow\s*\(/i.test(c.formula ?? '')))
  const [nowKey, setNowKey] = useState(nowStr)
  useEffect(() => {
    if (!usesNow) return
    setNowKey(nowStr())
    const timer = setInterval(() => setNowKey(nowStr()), 15_000)
    return () => clearInterval(timer)
  }, [usesNow])
  const minuteKey = usesNow ? nowKey : undefined

  // 计算列物化:lookup 先(公式可引用其结果)再整行公式;只进呈现管道,绝不落盘。
  const compRows: DbRow[] = useMemo(() => {
    const lookupCols = db.columns.filter((c) => c.type === 'lookup')
    if (!lookupCols.length && !db.columns.some((c) => c.type === 'formula')) return baseRows
    // 正向/多值/反向三种 lookup 都在 shared/db/lookup.ts(引擎物化同一份);这里只负责喂目标库。
    const opts = { today: dayKey, now: minuteKey }
    const lookups = lookupCols.length ? computeRowsLookups(db, baseRows, refDbByPath, opts) : null
    return baseRows.map((r, i) => {
      const cells = { ...r.cells, ...lookups?.[i] }
      return { ...r, cells: { ...cells, ...evalRowFormulas(db.columns, cells, opts) } }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refDbByPath 只依赖 refPaths/refDbs(已在列)
  }, [baseRows, db.columns, refDbs, refPaths, dayKey, minuteKey])

  // 行管道:每视图筛选(AND/OR)→ 每视图排序(多列逐层;都存在视图配置里,不动文件 rows 顺序)。
  // 行拖拽重排。⚠️ 只在「无排序、无筛选/搜索、无分组、无层级」时开放:呈现出来的 rows 是合成结果,
  // 它的相邻关系和 db.rows 的数组序对不上,拿屏幕上的落点去改数组只会把顺序改乱。
  // 树序更是如此(父子交错),把落点当数组下标会把整棵树打散。
  // 笔记视图的行是文件夹里的笔记,没有数组序可言,一并排除。
  const [drag, setDrag] = useState<{ id: string; overId: string; after: boolean } | null>(null)
  const canReorder = !opts && !fixed && !isNoteView && !sorts.length && !q.trim() && !(view.filters ?? []).length && !tableGroupCol && !treeCol && !foldRule
  // 列拖拽:与行不同,**不受排序/筛选/分组影响** —— 列序是 db.columns 的数组序,和呈现出来的行没关系。
  const [colDrag, setColDrag] = useState<{ id: string; overId: string; after: boolean } | null>(null)

  const placementKey = vault && !readOnly ? JSON.stringify([vault, inCard ? 'card' : 'note', inCard || pagePath, placement, dbPath, view.id]) : ''
  const projected = !!opts && opts.dashFace !== 'native'
  const field = opts?.dashField || db.columns[0]?.id
  const invalidField = !combined && opts && !db.columns.some(c => c.id === field)
  useDashFields(opts && !combined && !invalidBinding && !invalidField && (projected || view.type !== 'chart') ? db.columns : undefined)
  const combinedSelf = useMemo(() => combined ? {
    path: dbPath, name: db.name, kind: isNoteView ? 'notes' as const : 'table' as const,
    columns: db.columns.map(c => ({ ...c, base: resolveBaseType(c.type) })),
    rows: compRows.map(r => ({ id: r.id, name: rowTitle(r), cells: r.cells })),
  } : null, [combined, dbPath, db.name, db.columns, isNoteView, compRows, t])
  const rows = useMemo(() => {
    const base = applyFilters(onlyRows ? compRows.filter((r) => onlyRows.has(r.id)) : compRows, view.filters, kindOf, view.filterMode)
    const af = opts && !combined ? scopedRows(applyFilters(base, resolveDashFilters(pageFilters, db.columns), kindOf), db, opts,
      mine ? undefined : point) : base
    const needle = q.trim().toLowerCase()
    const filtered = needle ? af.filter((row) => db.columns.some((col) => {
      if (col.type === 'rowlink' || isLinksProjection(col)) {
        const target = targetOf(col)
        return rowLinkIds(row.cells[col.id]).some((id) => {
          const related = target?.db.rows.find((candidate) => candidate.id === id)
          return related && linkLabel(target!.db, related, col.titleCol).toLocaleLowerCase().includes(needle)
        })
      }
      const value = row.cells[col.id]
      return (Array.isArray(value) ? value.join(' ') : String(value ?? '')).toLocaleLowerCase().includes(needle)
    })) : af
    if (!sorts.length && !foldRule) return filtered
    const ranks = new Map<string, (row: DbRow) => number>()
    const keyOf = (r: DbRow, colId: string): string | number => {
      const col = db.columns.find((c) => c.id === colId)
      if (!col) return ''
      const custom = getPropertyType(col.type)
      if (custom?.sortValue) return custom.sortValue(r.cells[col.id] ?? null)
      // 计算列:物化值直接当键(数字按数值比,其余按文本);投影列与关联表列同款按目标行标题排。
      if (isComputed(col.type) && !isLinksProjection(col)) {
        const raw = r.cells[col.id]
        return typeof raw === 'number' ? raw : Array.isArray(raw) ? raw.join(', ') : String(raw ?? '')
      }
      const base = resolveBaseType(col.type)
      const v = coerceForDisplay(r.cells[col.id], base)
      if (base === 'number') return typeof v === 'number' ? v : Number.NEGATIVE_INFINITY
      if (base === 'checkbox') return v === true ? 1 : 0
      if (col.type === 'select') {
        let rank = ranks.get(col.id)
        if (!rank) ranks.set(col.id, rank = optionRanks(compRows, col, (x) => String(coerceForDisplay(x, 'select') ?? '')))
        return rank(r)
      }
      return Array.isArray(v) ? v.join(', ') : String(v ?? '')
    }
    const linkCols = new Map<string, DbColumn>()
    for (const { colId } of sorts) {
      const col = db.columns.find((c) => c.id === colId)
      if (!col || (col.type !== 'rowlink' && !isLinksProjection(col))) continue
      if (!getPropertyType(col.type)?.sortValue) linkCols.set(colId, col)
    }
    // 折叠单元和成员共用行索引。列配置变化时目标行数组可能不变，标题只在本次排序内有效。
    const indexes = new Map<DbRow[], Map<string, DbRow>>()
    const sortLabel = (target: DbFile | undefined, id: string, titleCol?: string): string => {
      if (!target) return id
      let byId = indexes.get(target.rows)
      if (!byId) {
        byId = new Map()
        for (const row of target.rows) {
          const key = row.id
          if (!byId.has(key)) byId.set(key, row) // 重复 ID 取首行，与 find 一致。
        }
        indexes.set(target.rows, byId)
      }
      const hit = byId.get(id)
      return hit ? linkLabel(target, hit, titleCol) : id
    }
    const tiedGroups = (rows: DbRow[], keys: Map<DbRow, string | number>): DbRow[][] => {
      const byKey = new Map<string, DbRow[]>()
      let hasText = false
      for (const row of rows) {
        const key = keys.get(row)!
        if (typeof key === 'string') hasText = true
        const label = String(key)
        const group = byKey.get(label)
        if (group) group.push(row)
        else byKey.set(label, [row])
      }
      // applySorts 遇到文本时按中文排序规则比较，编码不同的字符串也可能相等。
      if (hasText) {
        const labels = [...byKey.keys()].sort((a, b) => a.localeCompare(b, 'zh'))
        let first = labels[0]
        for (const label of labels.slice(1)) {
          if (first.localeCompare(label, 'zh') !== 0) { first = label; continue }
          const group = byKey.get(first)!
          for (const row of byKey.get(label)!) group.push(row)
          byKey.delete(label)
        }
      }
      // 两个空数字相减得到 NaN，applySorts 在这一列停止比较。
      return [...byKey.values()].filter((group) => group.length > 1 &&
        group.some((row) => typeof keys.get(row) === 'string' || Number.isFinite(keys.get(row))))
    }
    const sortRows = (batch: DbRow[]): DbRow[] => {
      if (!linkCols.size || batch.length < 2) return applySorts(batch, sorts, keyOf)
      const sortKeys = new Map<string, Map<DbRow, string | number>>()
      let groups = [batch]
      let remaining = linkCols.size
      for (const { colId } of sorts) {
        if (sortKeys.has(colId)) continue
        const col = linkCols.get(colId)
        const target = col && targetOf(col)?.db
        const keys = new Map<DbRow, string | number>()
        for (const group of groups) {
          for (const row of group) {
            keys.set(row, col
              ? rowLinkIds(row.cells[colId]).map((id) => sortLabel(target, id, col.titleCol)).join(', ')
              : keyOf(row, colId))
          }
        }
        sortKeys.set(colId, keys)
        if (col) remaining--
        if (!remaining) break

        groups = groups.flatMap((group) => tiedGroups(group, keys))
        if (!groups.length) break
      }
      return applySorts(batch, sorts, (row, id) => sortKeys.get(id)?.get(row) ?? keyOf(row, id))
    }
    if (!foldRule) return sortRows(filtered)
    // 行折叠:排序作用在**折叠单元**上(汇总行的值:数字 = 求和、日期 = 最晚),成员在单元内部按同一排序 ——
    // 逐行排再折会把「这半小时一共花了多少」排成「这半小时里最贵的那一条」。产出仍是平铺的成员行(单元相邻),
    // 分组 / 统计 / 导出照旧吃 rows,渲染处再按同一规则折一遍。
    const units = foldRows(filtered, foldRule)
    const unitOf = new Map<string, FoldUnit>()
    const heads = units.map((u) => {
      const head = u.rows.length > 1 ? foldSummary(u, db.columns, groupKind).row : u.rows[0]
      unitOf.set(head.id, u)
      return head
    })
    return sortRows(heads).flatMap((h) => sortRows(unitOf.get(h.id)!.rows))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- kindOf/rowTitle/groupKind 只依赖 db.columns,targetOf 只依赖 refPaths/refDbs(都已在列)
  }, [onlyRows, compRows, db.columns, sorts, view.filters, view.filterMode, q, refDbs, refPaths, foldRule, pageFilters, combined, opts, mine, point])

  const tableGroups = tableGroupCol ? groupRows(rows, tableGroupCol, groupKind(tableGroupCol), view, compRows) : []
  const shownGroups = visibleGroups(tableGroups, view)
  // Hidden groups are excluded from counts, statistics and export; collapsed groups remain included.
  const displayRows = tableGroupCol ? [...new Map(shownGroups.flatMap((g) => g.rows).map((r) => [r.id, r])).values()] : rows
  const groupLabel = (g: RowGroup): string => g.value === null ? t('dbgroup.empty')
    : typeof g.value === 'boolean' ? t(g.value ? 'dbgroup.checked' : 'dbgroup.unchecked')
    : tableGroupCol?.optionLabels?.[String(g.value)] ?? String(g.value)

  /** 层级树摊平(纯逻辑 db/tree.ts;喂的是筛选 + 排序**之后**的 rows —— 所以用户排序只在兄弟节点之间生效)。
   *  环 / 超深 / 重复行 id → tree.flat=true,渲染自动回到平铺,一行不少。
   *  **孤儿(父被筛/搜没了)当根**,树照渲(裁决理由见 tree.ts 文件头);数量经 data-orphans 出到 DOM 上
   *  —— 没这个属性的话「孤儿当根」与「父格本来就是空的」在 DOM 里逐字节同款,仪器会是假绿。 */
  const tree = useMemo(() => buildTree(rows, treeCol?.id), [rows, treeCol?.id])
  /** 折叠后真正上屏的节点:某节点折叠 → 跳过其后所有更深的节点,直到深度回到它自己这一层。 */
  const treeNodes = useMemo(() => {
    if (tree.flat) return null // 平铺(含没配树列)→ 走原来的 rows 路径,零改动
    const out: typeof tree.nodes = []
    let hideBelow = Number.POSITIVE_INFINITY
    for (const n of tree.nodes) {
      if (n.depth > hideBelow) continue
      hideBelow = Number.POSITIVE_INFINITY
      out.push(n)
      if (n.hasKids && collapsedNodes.has(`${view.id}|${n.row.id}`)) hideBelow = n.depth
    }
    return out
  }, [tree, collapsedNodes, view.id])

  /** 表格视图今天没有开行入口(行首 28px 那格只放拖柄和勾选(触屏上是删除),再塞第二个子元素会让表头/统计行错列)。
   *  所以只读表把「开行」挂到整行上:点/回车即开,落在按钮/链接/输入控件上的那些不算。 */
  const canOpenRow = !!readOnly && !!onRowOpen
  const hitInteractive = (e: ReactMouseEvent): boolean => {
    const el = (e.target as HTMLElement).closest('button,a,input,select,textarea,[data-act]')
    return !!el && el !== e.currentTarget // rowAttrs 可能就把 data-act 挂在行上 —— 命中行自己不算「点了控件」
  }

  /** 汇总行「混合值」格里的一个成员值 → 文案。样本成员行的宿主装饰(meta)优先:复合格的显示文案 / 选项 label / 日期档
   *  都在那儿,这里再按列类型格式化一遍就和成员行对不上了。 */
  const fmtFoldValue = (col: DbColumn, v: CellValue, meta?: CellMeta): string => {
    if (meta?.text !== undefined) return String(meta.text)
    if (v === null || v === '') return ''
    if (typeof v === 'boolean') return v ? '✓' : '✗'
    if (isDateish(col)) {
      if (meta?.format) return fmtMetaDate(v, meta.format)
      return col.type === 'calendarDate' ? fmtCalDateL(parseCalDate(typeof v === 'string' ? v : '')) : String(v)
    }
    if (col.type === 'rowlink' || isLinksProjection(col)) {
      const tgt = targetOf(col)
      return rowLinkIds(v).map((id) => { const hit = tgt?.db.rows.find((x) => x.id === id); return hit ? linkLabel(tgt!.db, hit, col.titleCol) : id }).join(', ')
    }
    if (Array.isArray(v)) return v.join(', ')
    if (typeof v === 'number') return formatNumber(v, col)
    return col.optionLabels?.[v] ?? v
  }
  /** 汇总行里**单一值**的格:借首个成员行的装饰(头像 / 色调 / label / 日期档),看起来与成员行同款。
   *  两处必须剥:① 数字(求和)与多选(并集)的值已不是样本行的值,显示类字段不能跟;② attrs 是宿主的测试钩子 / 懒加载探针,
   *  照抄会让同一个 data-hook 在 DOM 里出现两次。 */
  const foldSingleMeta = (meta: CellMeta | undefined, kind: string): CellMeta | undefined => {
    if (!meta) return undefined
    const { attrs: _a, actions: _b, ...rest } = meta
    if (kind === 'number' || kind === 'multiselect') return { tone: rest.tone, mono: rest.mono, format: rest.format }
    return { ...rest, avatar: rest.avatar ? { src: rest.avatar.src, letter: rest.avatar.letter } : undefined }
  }

  /** 显示出来的每一处行,按屏幕上的顺序。折叠着的组和汇总行不算,同一行在几个组里就有几处。 */
  const gridShape = (): GridShape => {
    const folded = (list: DbRow[], group?: string): GridSlot[] => (foldRule
      ? foldRows(list, foldRule).flatMap((u) => (u.rows.length === 1 || expandedFolds.has(`${view.id}|${u.key}`) ? u.rows : []))
      : list).map((r) => slotOf(r.id, group))
    return {
      scope: view.id, cols: visCols.map((c) => c.id),
      ...(tableGroupCol ? { folded: shownGroups.filter((g) => collapsedGroups.has(`${view.id}|${tableGroupCol.id}|${g.key}`)).map((g) => g.key) } : {}),
      slots: treeNodes ? treeNodes.map((n) => slotOf(n.row.id)) : !tableGroupCol ? folded(rows)
        : shownGroups.flatMap((g) => (collapsedGroups.has(`${view.id}|${tableGroupCol.id}|${g.key}`) ? [] : folded(g.rows, g.key))),
    }
  }
  /** 按编号找行。成片复制、写入要找几千次,一次画面里只建一回索引。 */
  const byId = (list: () => readonly DbRow[]): ((id: string) => DbRow | undefined) => {
    let index: Map<string, DbRow> | undefined
    return (id) => (index ??= new Map(list().map((r) => [r.id, r]))).get(id)
  }
  const shownRow = byId(() => [...baseRows, ...compRows]), storedRow = byId(() => rawRows)
  /** 某一组末尾加行时带的初值。按月分的组、创建时间说不定是哪一天,不带。 */
  const groupInitial = (g: { value: CellValue }): Record<string, CellValue> | undefined => {
    if (!tableGroupCol) return undefined
    const kind = groupKind(tableGroupCol)
    if (tableGroupCol.type === 'created' || (kind === 'date' && view.groupUnit === 'month')) return undefined
    return { [tableGroupCol.id]: kind === 'multiselect' ? (g.value == null ? [] : [String(g.value)]) : g.value }
  }
  // 笔记视图的「笔记」列是文件名,成片改等于成片重命名文件,不收
  const gridFit: FitCtx = {
    baseOf: resolveBaseType, locked: (c) => isComputed(c.type) || isStamped(c.type) || (isNoteView && c.type === 'page'), stamp: newRowCells,
    self: [dbPath, dbRef], tree: treeCol?.id, noNewOptions: !!onlyRows,
  }
  /** 老表里有重复的编号时,成片写入和批量删都分不清是哪一行。 */
  const gridBlocked = (): boolean => {
    if (!hasRepeatedIds({ columns: db.columns, rows: rawRows })) return false
    notifyApp({ text: t('dbgrid.repeatedIds'), receipt: true })
    return true
  }
  /** 粘贴、清空、向下填、批量改都走这里:一次写完,撤销算一步。 */
  const gridWrite = (writes: readonly CellWrite[], newRows: readonly string[] = []): void => {
    if (readOnly || !writes.length || (isNoteView && localMode) || gridBlocked()) return
    const now: DbFile = { ...db, rows: rawRows }, all = withSeen(writes, now)
    const lastGroup = newRows.length ? gridShape().slots.at(-1)?.group : undefined, into = lastGroup === undefined ? undefined : shownGroups.find((g) => g.key === lastGroup)
    const fit: FitCtx = newRows.length ? { ...gridFit, initial: { ...filterInitial(view, db.columns, gridFit), ...(into && groupInitial(into)) } } : gridFit
    const plan = resolveWrites(now, all, newRows, fit), cols = new Map(db.columns.map((c) => [c.id, c]))
    let failed = plan.failed
    const run = (): void => {
      if (isNoteView) {
        const props = new Map((nvProps ?? []).map((p) => [p.path, p.fm])), todo = plan.cells.filter((c) => {
          const col = cols.get(c.colId)!, raw = props.get(c.rowId)?.[c.colId]
          if (JSON.stringify(raw) === JSON.stringify(cellToFmValue(c.value, resolveBaseType(col.type)))) return false
          // 属性里有东西、格子里却显示不出来(一段对象、一个列表):用户没看见它,不能悄悄删掉
          const shown = noteCellValue(raw, col), hidden = raw !== undefined && raw !== null && raw !== '' && !(Array.isArray(raw) && !raw.length) && (isBlank(shown) || (shown === false && typeof raw === 'object'))
          if (hidden) failed++
          return !hidden
        })
        if (plan.options.size) m((d) => withNewOptions(d, plan.options))
        for (const c of todo) setCell(c.rowId, c.colId, c.value)
        return
      }
      if (applyWrites(now, all, newRows, fit) === now) return // 一格都没变就不碰表,免得冲突重放时写出一次撤销里没有的改动
      const idCol = db.columns[0]?.id ?? '', hits = new Map<string, typeof plan.cells>()
      for (const c of plan.cells) { const list = hits.get(c.colId); if (list) list.push(c); else hits.set(c.colId, [c]) }
      for (const [colId, list] of hits) act('row.edit', { db: dbRef, p: cols.get(colId)!.name, v: shortVal(list[0].value), text: `${shortVal(shownRow(list[0].rowId)?.cells[idCol])}${list.length > 1 ? ` +${list.length - 1}` : ''}` })
      m((d) => (d.source?.folder === undefined ? applyWrites(d, all, newRows, fit) : d)) // 表在别处换成了笔记视图,行就不归它存了
    }
    if (undoRef === undefined) run(); else undoGroup(undoRef, undefined, run)
    if (failed) notifyApp({ text: t(failed === 1 ? 'dbgrid.failed1' : 'dbgrid.failed', { n: failed }), receipt: true })
  }
  const gridCopy = (slots: readonly GridSlot[], colIds: readonly string[]): ClipGrid => {
    const cols = colIds.flatMap((id) => db.columns.find((c) => c.id === id) ?? []), of = slots.map((s) => shownRow(s.rowId))
    return {
      text: of.map((r) => cols.map((c) => (r ? csvCellText(r, c, { targetDb: refDbByPath }) : ''))),
      raw: { table: dbPath, cols: cols.map(rawCol), cells: of.map((r) => cols.map((c) => r?.cells[c.id])) },
    }
  }
  const lost = (n: number, one: string, many: string): string | false => n > 0 && t(n === 1 ? one : many, { n })
  const grid = useGridSelection(tableRef, {
    enabled: isTableLike && !compact && !onRowOpen && !isCoarsePointer(), table: dbRef,
    readOnly: !!readOnly, shape: gridShape, columns: db.columns, valueOf: (rowId, colId) => storedRow(rowId)?.cells[colId], copyOf: gridCopy,
    write: gridWrite, newId: isNoteView || onlyRows ? null : dbId,
    remove: (slots) => !gridBlocked() && delRows(slots.map((s) => s.rowId)),
    describe: (at) => {
      const row = at && shownRow(at.rowId), col = at && db.columns.find((c) => c.id === at.col), first = db.columns[0]
      if (!row || !col || !first) return t('dbgrid.input')
      const text = (c: DbColumn): string => csvCellText(row, c, { targetDb: refDbByPath }) || t('dbembed.blank')
      return t('dbgrid.at', { col: col.name, row: text(first), value: text(col) })
    },
    onDropped: (cols, rows) => notifyApp({ text: [lost(cols, 'dbgrid.droppedCol', 'dbgrid.droppedCols'), lost(rows, 'dbgrid.droppedRow', 'dbgrid.droppedRows')].filter(Boolean).join(' · '), receipt: true }),
  })

  const openPop = (e: ReactMouseEvent, p: Omit<Pop, 'x' | 'y' | 'anchorTop'>): void => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setPop({ ...p, x: r.left, y: r.bottom + 4, anchorTop: r.top })
  }

  /** title 提交(blur/Enter)→ 文件名跟随(renameDb:文件+内部name+全库引用+日历配置一起动)。
   *  onChange 仍只走内存防抖;空名/同名 no-op(空名=文件留旧名,title 显示空由 placeholder 兜)。 */
  const commitTitleRename = (): void => {
    if (readOnly || memory) return
    const path = useDbStore.getState().entries[dbRef]?.path
    if (!path) return
    const name = db.name.trim().replace(/[\\/]/g, '')
    const curBase = (path.split(/[\\/]/).pop() || path).replace(/\.db$/i, '')
    if (!name || name === curBase) return
    void renameDb(path, name).catch((e: unknown) => window.alert(t('dbembed.renameFail', { msg: e instanceof Error ? e.message : String(e) })))
  }

  /** 自适应宽只保护表头与主内容。这里刻意不读取 meta.sub：第二行说明可以省略号，不能反客为主撑宽整列。 */
  const autoWidths = useMemo(() => {
    const depthByRow = new Map((treeNodes ?? []).map((node) => [node.row.id, node.depth]))
    // 行折叠:成员行展开后在首列缩进一级(与树的 depth=1 同款占位);汇总行另算一遍(见下),两者取大
    const sampleOf = (row: DbRow, col: DbColumn, meta: CellMeta | undefined): AutoWidthSample => {
      const common = {
        mono: !!meta?.mono,
        avatar: !!meta?.avatar,
        dot: !!meta?.dot,
        leading: col.id !== identityId ? 0 : treeNodes ? (depthByRow.get(row.id) ?? 0) * 14 + 20 : foldRule ? 34 : 0,
      }
      if (col.id === ACTIONS_COL_ID) {
        return { ...common, kind: 'actions', pieces: (meta?.actions ?? []).map((action) => action.label) }
      }
      const base = resolveBaseType(col.type)
      const raw = row.cells[col.id]
      const value = coerceForDisplay(raw, base)
      const kept = meta?.text === undefined ? leftoverOf(raw, col) : null
      if (kept !== null) return { ...common, dot: true, text: kept }
      if (base === 'checkbox') return { ...common, kind: 'checkbox' }
      if (base === 'select') {
        const text = meta?.text !== undefined ? String(meta.text) : String(value ?? '')
        return { ...common, kind: 'chips', pieces: text ? [text] : [] }
      }
      if (meta?.text !== undefined) return { ...common, text: String(meta.text) }
      if (col.type === 'rowlink' || isLinksProjection(col)) {
        const target = targetOf(col)
        const pieces = rowLinkIds(raw).map((id) => {
          const hit = target?.db.rows.find((targetRow) => targetRow.id === id)
          return hit && target ? linkLabel(target.db, hit, col.titleCol) : id
        })
        return { ...common, kind: 'chips', pieces }
      }
      if (col.type === 'file') {
        return { ...common, text: fileRefs(raw).map((ref) => ref.replace(/\\/g, '/').split('/').pop() || ref).join(', ') }
      }
      if (isComputed(col.type)) {
        return { ...common, text: computedText(raw, col) }
      }
      if (base === 'number') {
        const number = value as number | null
        const plain = col.precision == null && !col.unitPrefix && !col.unitSuffix
        return { ...common, text: number === null ? '' : plain ? number.toLocaleString() : formatNumber(number, col) }
      }
      if (base === 'multiselect') return { ...common, kind: 'chips', pieces: value as string[] }
      if (base === 'date') {
        const text = meta?.format ? fmtMetaDate(raw, meta.format)
          : col.type === 'calendarDate' ? fmtCalDateL(parseCalDate(typeof raw === 'string' ? raw : ''))
          : String(value ?? '')
        return { ...common, text }
      }
      return { ...common, text: Array.isArray(value) ? value.join(', ') : String(value ?? '') }
    }
    const base = autoColumnWidths(db.columns, rows, (row, col) => sampleOf(row, col, cellMeta?.[row.id]?.[col.id]))
    if (!foldRule) return base
    // 汇总行的主内容比任何成员行都宽(「最早 – 最晚」、列出的混合值、首列的折叠钮 + 行数徽标):不算进来,
    // 自适应列宽就按成员行估 —— 汇总行恰恰是折叠态下**唯一**上屏的行,整行都会被截成省略号(2026-09-21 截图自查抓到的)。
    const sums = foldRows(rows, foldRule).filter((u) => u.rows.length > 1)
      .map((u) => ({ u, sum: foldSummary(u, db.columns, groupKind), host: foldMeta?.(u.rows) ?? {} }))
    const extra = autoColumnWidths(db.columns, sums, ({ u, sum, host }, col): AutoWidthSample => {
      const lead = col.id === identityId ? 56 : 0 // 折叠钮 16 + 行数徽标 ~30 + 间距
      const mixed = host[col.id] ? undefined : sum.mixed[col.id]
      if (!mixed) {
        const one = sampleOf(sum.row, col, host[col.id] ?? foldSingleMeta(cellMeta?.[u.rows[0].id]?.[col.id], groupKind(col)))
        return { ...one, leading: lead }
      }
      const kind = groupKind(col)
      const { range, parts, rest } = foldMixedParts(kind, mixed, (x) => fmtFoldValue(col, x.value, cellMeta?.[x.rowId]?.[col.id]) || t('dbgroup.empty'))
      const more = rest > 0 ? [t('dbfold.more', { n: rest })] : []
      if (kind === 'select' || kind === 'checkbox') return { kind: 'chips', pieces: [...parts, ...more], leading: lead }
      // 各值是并排的 flex 子项(gap 4px,分隔点两侧留白按 pre 渲染):逐段补 6px,否则估宽恰好短一个字
      return { text: range ? range.text : [...parts, ...more].join(' · '), leading: lead + (parts.length + more.length) * 6 }
    })
    return Object.fromEntries(db.columns.map((c) => [c.id, Math.max(base[c.id] ?? 0, extra[c.id] ?? 0)]))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- targetOf 只依赖 refPaths/refDbs；其余格式化函数是模块级纯函数
  }, [db.columns, rows, cellMeta, identityId, treeNodes, refDbs, refPaths, foldRule, foldMeta])
  /** 缺省即开启，让既有 .db 与插件内存表无需迁移就修正旧的等分列宽。 */
  const autoSize = view.autoSize !== false

  /** 切到手动模式时把当前观感复制进本视图 widths：不会瞬间跳回旧宽，也不改其他视图的全局列宽。 */
  const setAutoSizing = (on: boolean): void => {
    if (on) { patchView(view.id, { autoSize: true }); return }
    m((d) => ({
      ...d,
      views: viewsOf(d).map((candidate) => candidate.id === view.id
        ? { ...candidate, autoSize: false, widths: { ...autoWidths } }
        : candidate),
    }))
  }

  /** 本视图对某列生效的落盘宽:视图带 widths 时**只**看视图(没条目 = 弹性,不回落全局),否则看 column.width。 */
  const widthOf = (c: DbColumn): number | undefined => (view.widths ? view.widths[c.id] : c.width)
  /** 落盘一列宽(undefined = 恢复弹性):当前视图有 widths 写视图,否则写全局 column.width(现状)。
   *  「写哪边」按 m() 拿到的那份数据判(与 reorderCol 同理:回调会重放到重读后的数据上)。 */
  const setColWidth = (colId: string, w: number | undefined): void =>
    m((d) => {
      const v = viewsOf(d).find((x) => x.id === view.id)
      if (v?.widths) {
        const widths = { ...v.widths }
        if (w === undefined) delete widths[colId]
        else widths[colId] = w
        return { ...d, views: viewsOf(d).map((x) => (x.id === v.id ? { ...x, widths } : x)) }
      }
      return { ...d, columns: d.columns.map((c) => (c.id === colId ? { ...c, width: w } : c)) }
    })
  /** 视图菜单「本视图独立列序/列宽」开关:开 = 把当前全局序 / 全局宽拷进视图(从此拖列拖宽只写视图);关 = 清掉两字段回到跟全局。 */
  const toggleOwnCols = (viewId: string): void => {
    if (readOnly) return
    m((d) => {
      const v = viewsOf(d).find((x) => x.id === viewId)
      if (!v) return d
      const on = v.order !== undefined || v.widths !== undefined
      const patch: Partial<DbView> = on
        ? { order: undefined, widths: undefined }
        : { order: d.columns.map((c) => c.id), widths: Object.fromEntries(d.columns.filter((c) => c.width !== undefined).map((c) => [c.id, c.width as number])) }
      return { ...d, views: viewsOf(d).map((x) => (x.id === viewId ? { ...x, ...patch } : x)) }
    })
  }

  /** 列宽拖拽:实时改宽即反馈(ponytail:不做 AFFiNE 的全局竖直指示线);pointerup 经与列改名
   *  同一条 mutate 写路径把 width 落进 column / 视图 widths(复用 500ms 防抖落盘);双击命中区清除 width 恢复弹性。 */
  const startResize = (e: ReactPointerEvent, col: DbColumn): void => {
    e.preventDefault()
    const grip = e.currentTarget as HTMLElement
    // 起点宽:自适应态取当前计算宽；首次拖拽同时切到手动并把全列宽复制进本视图，观感不跳。
    const startW = liveWidths[col.id] ?? (autoSize ? autoWidths[col.id] : widthOf(col)) ?? (grip.parentElement?.getBoundingClientRect().width || 140)
    if (autoSize) setAutoSizing(false)
    const startX = e.clientX
    grip.setPointerCapture(e.pointerId)
    grip.setAttribute('data-active', '')
    const onMove = (ev: PointerEvent): void =>
      setLiveWidths((m) => ({ ...m, [col.id]: clampW(startW + ev.clientX - startX) }))
    const onUp = (ev: PointerEvent): void => {
      grip.removeEventListener('pointermove', onMove)
      grip.removeEventListener('pointerup', onUp)
      grip.removeAttribute('data-active')
      setColWidth(col.id, clampW(startW + ev.clientX - startX))
      setLiveWidths((m) => {
        const n = { ...m }
        delete n[col.id]
        return n
      })
    }
    grip.addEventListener('pointermove', onMove)
    grip.addEventListener('pointerup', onUp)
  }

  // 自适应态每列都是按主内容算出的固定 px；手动态沿用旧契约（已拖 px，没拖 minmax 弹性）。
  const colW = (c: DbColumn): string => {
    const w = liveWidths[c.id] ?? (autoSize ? autoWidths[c.id] : widthOf(c))
    return w === undefined ? 'minmax(140px, 1fr)' : `${clampW(w)}px`
  }
  const draftStale = draftMode && view.id === DRAFT_VIEW_ID && !!staleCondition(view, db, kindOf)
  // 冻结到的那一列藏起来时,它前面的照样冻着
  const frozenAt = view.freezeCol ? orderColumns(db.columns, view.order).findIndex((c) => c.id === view.freezeCol) : -1
  const frozenCols = frozenAt < 0 ? 0 : orderColumns(db.columns, view.order).slice(0, frozenAt + 1).filter((c) => visCols.includes(c)).length
  const gridCols = `28px ${visCols.map(colW).join(' ')} 36px`
  const popCol = pop ? db.columns.find((c) => c.id === pop.colId) : undefined
  // 从合成后的 rows 找(而非 db.rows):笔记视图的行 id = 笔记路径,db.rows 恒空,
  // 旧写法让笔记视图的 select 选项弹层永远开不出来。
  useEffect(() => {
    if (openRowId) { setPop({ kind: 'row', rowId: openRowId, x: 0, y: 0 }); onRowOpened?.() }
  }, [openRowId])
  const renderColMenu = (col: DbColumn, at: Pick<Pop, 'x' | 'y' | 'anchorTop' | 'naming'>, close: () => void, inRecord = false): ReactNode => (
    <PopShell x={at.x} y={at.y} anchorTop={at.anchorTop} onClose={close}>
      <ColMenu
        key={col.id} // 引用列的正/反向模式是本地 state:换列打开菜单必须重挂,别把上一列的模式带过来
        col={col}
        sort={sortOf(col.id)?.dir ?? null}
        onSort={(dir) => { setColSort(col.id, dir); close() }}
        onRename={(name) => renameCol(col, name)}
        onSetType={(type, opts) => setColType(col, type, opts)}
        rows={rawRows}
        canSplit={!isNoteView}
        onDelete={() => { delCol(col.id); close() }}
        naming={at.naming}
        onDone={close}
        onInsert={(side) => addCol(null, { colId: col.id, side })}
        onCopy={isNoteView ? undefined : () => { duplicateCol(col); close() }}
        frozen={view.freezeCol === col.id}
        onFreeze={isTableLike && visCols.some((c) => c.id === col.id) ? () => { patchView(view.id, { freezeCol: view.freezeCol === col.id ? undefined : col.id }); close() } : undefined}
        inRecord={inRecord}
        hidden={!!view.hidden?.includes(col.id)}
        onToggleHidden={() => { const cur = view.hidden ?? [], next = cur.includes(col.id) ? cur.filter((x) => x !== col.id) : [...cur, col.id]; patchView(view.id, { hidden: next.length ? next : undefined }); close() }}
        locked={isIdentity(col.id)}
        readOnly={fixed}
        onMove={(dir) => moveColBy(col.id, dir)}
        canMoveLeft={!isIdentity(col.id) && visCols.findIndex((c) => c.id === col.id) > 1}
        canMoveRight={!isIdentity(col.id) && visCols.findIndex((c) => c.id === col.id) < visCols.length - 1}
        columns={db.columns}
        dbPath={dbPath}
        dbFiles={dbFiles}
        targetColsOf={targetColsOf}
        targetDbOf={(p) => useDbStore.getState().entries[p]?.data ?? null}
        onPatchCol={(patch) => patchCol(col.id, patch)}
      />
    </PopShell>
  )
  const popRow = pop?.rowId ? compRows.find((r) => r.id === pop.rowId) : undefined
  if (invalidBinding || invalidField) {
    if (opts?.dashTableId && db.tableId !== opts.dashTableId) return <LostSource path={dbPath} table={opts.dashTableId} card />
    const gone = invalidBinding ? opts && !opts.dashTableId ? 'dblost.changed' : 'dblost.view' : 'dblost.column'
    return <div className="amx-db-state" role="status" data-db-lost={gone.slice(7)}>{t(gone, { name: db.name })}</div>
  }
  if (opts && isNoteView && !nvProps) return <div className="amx-db-state">{t('dbembed.loading')}</div>
  if (projected && !combined) {
    const check = !localMode && db.columns.find(c => c.id === opts?.dashCheck && c.type === 'checkbox')
    return <>{writeFailed && <div role="alert">{cardLocale === 'zh' ? '写入未确认，请刷新后重试。' : 'Write not confirmed. Refresh and retry.'}</div>}
      <Projection name={view.name} field={field} toggle={item => item.toggle?.()}
      rows={rows.map(r => ({ key: r.id, title: rowTitle(r), group: cellText(r.cells[field]),
        item: check ? { key: r.id, title: rowTitle(r), source: dbPath, via: [], day: '', time: '',
          done: r.cells[check.id] === true, toggle: () => {
            const expected = r.cells[check.id]
            const table = opts!.dashTableId
            void writePinnedDb(dbPath, original => {
              const target = original.rows.find(x => x.id === r.id)
              if (!table || original.tableId !== table || !target || target.cells[check.id] !== expected ||
                !original.columns.some(c => c.id === check.id && c.type === 'checkbox')) return null
              const cells = {...target.cells}
              if (expected === true) delete cells[check.id]
              else cells[check.id] = true
              return {table,next:{...original, rows:original.rows.map(x => x === target ? {...target,cells} : x)}}
            }, Date.now()+8000).then(result => setWriteFailed(result.status !== 'ok'), () => setWriteFailed(true))
            return true
          } } : undefined }))}/></>
  }
  if (compact) {
    if (isNoteView && !nvProps) return <div className="dbc-face" aria-busy="true" />
    if (noteViewFailed) return <div className="dbc-face"><div className="dbc-mid" role="status">{t('dbembed.notesUnread')}</div></div>
    if (cardForm) {
      const kept = withKeep(view, keptOf(formPublish))
      return <PopHostCtx.Provider value={popHost ?? null}>
        <DbFormFace key={view.id} spec={compact} questions={formFields(formColumns(db), kept).length} answers={baseRows.length}>
          <FormBody db={db} view={kept} ownTitle memo={compact.form.memo} colIcon={(ct) => colMeta(ct).icon}
            renderCell={(row, col, sc, openOptions) => <Cell row={row} col={col} pagePath={pagePath} env={cellEnv} setCell={sc} openOptions={openOptions} />}
            renderOptions={(p) => <OptionsPop x={p.x} y={p.y} anchorTop={p.anchorTop} col={p.col} row={p.row} setCell={p.setCell} createOption={createOption} setOptionColor={setOptionColor} tools={optionTools} onClose={p.onClose} />}
            onSubmit={submitCardForm} onGoTable={compact.form.onGoTable} />
        </DbFormFace>
      </PopHostCtx.Provider>
    }
    const cellOf = (row: DbRow, col: DbColumn): CompactCell => {
      const raw = row.cells[col.id]
      const base = resolveBaseType(col.type)
      if (col.type === 'rowlink' || isLinksProjection(col)) {
        const target = targetOf(col)
        return { text: rowLinkIds(raw).flatMap((id) => { const hit = target?.db.rows.find((x) => x.id === id); return hit ? [linkLabel(target!.db, hit, col.titleCol)] : [] }).join(', ') }
      }
      if (col.type === 'file') return { text: fileRefs(raw).map((ref) => ref.replace(/\\/g, '/').split('/').pop() || ref).join(', ') }
      if (isComputed(col.type)) return { text: computedText(raw, col) }
      if (isDateish(col)) return { text: typeof raw !== 'string' ? '' : col.type === 'calendarDate' && raw.length > 10 ? fmtCalDateL(parseCalDate(raw)) : cardDay(raw) }
      const v = coerceForDisplay(raw, base)
      if (base === 'checkbox') return { text: v === true ? '✓' : '' }
      const chip = (label: string): { label: string; className: string } => ({ label: col.optionLabels?.[label] ?? label, className: chipClass(label, col.options, col.optionColors) })
      if (base === 'select') return { text: '', chips: v ? [chip(v as string)] : [] }
      if (base === 'multiselect') return { text: '', chips: (v as string[]).map(chip) }
      return { text: typeof v === 'number' ? formatNumber(v, col) : Array.isArray(v) ? v.join(', ') : String(v ?? '') }
    }
    const open = (rowId: string): void => compact.onOpen(rowId)
    const shared = { db, rows, view, addRow: () => {}, openRow: (_e: ReactMouseEvent, id: string) => open(id), rowTitle, readOnly: true }
    return <DbCompact key={view.id} spec={compact} db={db} rows={displayRows} allRows={baseRows.length} view={view} visCols={visCols} kindOf={kindOf} rowTitle={rowTitle} cellOf={cellOf} openRow={open}
      dateCol={db.columns.find((c) => c.id === view.dateCol && isDateish(c)) ?? firstDateish(db.columns)}
      settled={refPaths.every((_, i) => refDbs[i])}
      coverOf={(r) => { // 封面在外网的不画:聊天里翻到这张卡,不该替用户去请求外面的地址
        const fc = visCols.find((c) => c.type === 'file')
        const files = fileRefs(fc ? r.cells[fc.id] : undefined)
        const inBody = files.length ? undefined : firstBodyImage(r.body)
        return [...files, inBody?.kind === 'md' ? inBody.src : ''].some((x) => /^https?:/i.test(x)) ? null : coverOf(r)
      }}
      renderKanban={(p) => <KanbanBody {...shared} {...p} visCols={visCols} setCell={() => {}} addStatusCol={() => {}} />}
      renderCalendar={(p) => <CalendarBody {...shared} {...p} addDateCol={() => {}} />} />
  }
  const popView = pop?.viewId ? views.find((v) => v.id === pop.viewId) : undefined

  return (
    <PopHostCtx.Provider value={popHost ?? null}><MarkdownTitleColCtx.Provider value={mdTitleCol}>
    <div className="amx-db" ref={tableRef}>
      {/* hideHead:插件面板自己有标题栏,再顶一行库名 + 行数只是重复(筛选/搜索/视图菜单照留,那才是用原生表的理由)。 */}
      {!hideHead && !projected && (
      <div className="amx-db-head">
        {databaseCore && !memory && !readOnly ? (
          <button className="amx-db-linkbtn" title={t('dbembed.directory')} aria-label={t('dbembed.directory')} onClick={() => setDirectory(true)}>
            {isNoteView ? <DatabaseListViewIcon /> : <DatabaseTableViewIcon />} ▾
          </button>
        ) : <span className="amx-db-headicon" aria-hidden>{isNoteView ? <DatabaseListViewIcon /> : <DatabaseTableViewIcon />}</span>}
        {directory && databaseCore && <DatabaseDirectory current={dbPath} close={() => setDirectory(false)}
          choose={(path, target, selector) => {
            if (path === dbPath) pickView(target)
            else useWorkspace.getState().openView('amadeus-db', { dbPath: path, view: selector }, 'main', { newTab: true })
          }}/>}
        <input
          className="amx-db-name"
          value={db.name}
          readOnly={readOnly}
          placeholder={isNoteView ? t('dbembed.namePlaceholderView') : t('dbembed.namePlaceholderDb')}
          onChange={(e) => m((d) => ({ ...d, name: e.target.value }))}
          onBlur={commitTitleRename}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
        />
        {isNoteView && (
          <button className="amx-db-linkbtn" onClick={(e) => openPop(e, { kind: 'folder' })} title={t('dbembed.folderPick')}>
            <FolderIcon /> {noteFolder || t('dbembed.wholeVault')}
          </button>
        )}
        {!combined && !resultsOn && <span className="amx-db-count">{t('dbembed.rowCount', { n: displayRows.length })}</span>}
      </div>
      )}

      {!hideTools && !opts && (
      <div className="amx-db-viewbar">
        <div className="amx-db-viewtabs" role="tablist">
        {/* 只读且只有一个视图:tab 条只剩一枚假 tab,不如不占一行 */}
        {!(readOnly && views.length === 1) && views.map((v) => (
          <button
            key={v.id}
            className="amx-db-viewtab"
            role="tab"
            aria-selected={v.id === view.id}
            data-active={v.id === view.id || undefined}
            onClick={(e) => { if (v.id === view.id) openPop(e, { kind: 'viewmenu', viewId: v.id }); else pickView(v) }}
            onContextMenu={(e) => { e.preventDefault(); pickView(v); openPop(e, { kind: 'viewmenu', viewId: v.id }) }}
            title={v.id === view.id ? t('dbembed.viewTabHint') : v.name}
          >
            {v.type === 'combined' ? dbIcon('kanban') : viewMeta(v.type).icon}
            <span>{v.name}</span>
          </button>
        ))}
        {!readOnly && !hideHead && (
          <button className="amx-db-viewadd" onClick={(e) => openPop(e, { kind: 'addview' })} title={t('dbembed.addView')} aria-label="add view">
            <PlusIcon />
          </button>
        )}
        </div>
        {draftMode && <span className="amx-db-draftnote" title={t('dbembed.draftHint')} role={draftStale ? 'alert' : undefined}>{t(draftStale ? 'dbembed.draftStale' : 'dbembed.draftNote')}</span>}
        {!combined && <div className="amx-db-viewtools">
        {formView ? <FormModeSwitch mode={formMode} onChange={setFormMode} results={!localMode} /> : <>
        <button
          className="amx-db-filterbtn"
          data-on={(view.filters?.length ?? 0) > 0 || undefined}
          onClick={(e) => openPop(e, { kind: 'filters' })}
          title={t('dbembed.filterThisView')}
        >
          <FilterIcon />
          {t('dbembed.filter')}{(view.filters?.length ?? 0) > 0 && ` ${view.filters!.length}`}
        </button>
        <button className="amx-db-filterbtn amx-db-sortbtn" data-on={sorts.length > 0 || undefined}
          onClick={(event) => openPop(event, { kind: 'sorts' })} title={t('dbembed.sort')}>
          <ArrowRightLeft size={14} />{t('dbembed.sort')}{sorts.length > 0 ? ` ${sorts.length}` : ''}
        </button>
        <TableSearch value={q} onChange={setQ} />
        {/* 内存源没有 dbPath 可开;插件面板里这颗按钮也只会把用户弹去别处;公开链接的访客页(dbViewRefs)没有工作台 */}
        {!memory && !hideHead && !amadeus.hostCaps?.dbViewRefs && (
          <button className="amx-db-iconbtn" onClick={(e) => openDb(dbPath, newTabOf(e))} title={t('dbembed.openAsPage')} aria-label="open as page"><ExternalLink size={15} /></button>
        )}
        {/* 导出 CSV:导的是**当前视图看到的那张表**(visCols × 已筛选/排序的 rows),不是整表。
            移动端 csvExportMode()='off' → 整个按钮不渲染(WebView 里 `<a download>` 不落盘,留个死按钮更糟)。 */}
        {csvExportMode() !== 'off' && (
          <button
            className="amx-db-iconbtn"
            onClick={() => void exportCsvFile(db.name, buildDbCsv(visCols, displayRows, { targetDb: refDbByPath }))
              .catch((e: unknown) => window.alert(t('dbembed.exportFail', { msg: e instanceof Error ? e.message : String(e) })))}
            title={t('dbembed.exportCsv', { cols: visCols.length, rows: displayRows.length })}
            aria-label="export csv"
          ><Download size={15} /></button>
        )}
        </>}
        <button className="amx-db-iconbtn" onClick={(e) => openPop(e, { kind: 'viewmenu', viewId: view.id })} title={t('dbembed.viewSettings')} aria-label="view settings"><Settings2 size={15} /></button>
        {viewActions?.(view)}
        {/* 表单视图没有通用「新建」:直接 addRow() 会绕过表单的必填与默认值,建行只走 FormBody 的提交(Codex 评审抓的) */}
        {view.type !== 'form' && !readOnly && <button className="amx-db-newbtn" onClick={() => addRow()} title={t('dbembed.new')}><Plus size={14} /> {t('dbembed.new')}</button>}
        </div>}
        {combined && viewActions && <div className="amx-db-viewtools">{viewActions(view)}</div>}
      </div>
      )}

      {combined ? databaseCore ? (
        <CombinedView Menu={PopShell} key={placementKey || JSON.stringify([vault, dbPath, view.id])} context={databaseCore}
          placement={placementKey} self={combinedSelf!}
          reference={'![[' + dbPath + '|' + selectorForView(views, view) + ']]'}
          embedded={pagePath !== dbPath || !!inCard}
          spec={view.combined ?? basePair}
          save={localMode ? undefined : patch => m(d => ({ ...d, views: viewsOf(d).map(v =>
            v.id === view.id && v.type === 'combined' ? { ...v, combined: { ...(v.combined ?? basePair), ...patch } } : v) }))}
          open={rowId => {
            const r = tableRef.current?.getBoundingClientRect()
            setPop({ kind: 'row', rowId, x: r?.left ?? 0, y: r?.top ?? 0 })
          }} />
      ) : <div className="amx-db-state">{t('dbembed.inactive')}</div> : db.columns.length === 0 ? (
        <div className="amx-db-state">
          {t('dbembed.noColumns')}
          {!readOnly && <button className="amx-db-linkbtn" onClick={(e) => addCol(e)}>{t('dbembed.addColumn')}</button>}
        </div>
      ) : view.type === 'list' ? (
        <ListBody rows={rows} columns={visCols} titleOf={rowTitle} onOpen={openRow} onAdd={readOnly ? undefined : () => addRow()}
          renderProperty={(row, col) => cellPreview(col, row.cells[col.id])} rowAttrs={rowAttrs} />
      ) : view.type === 'kanban' ? (
        <KanbanBody db={db} rows={rows} view={view} visCols={visCols} setCell={setCell} addRow={addRow} openRow={openRow} rowTitle={rowTitle} addStatusCol={addStatusCol} readOnly={readOnly} rowAttrs={rowAttrs} />
      ) : view.type === 'calendar' ? (
        <CalendarBody db={db} rows={rows} view={view} addRow={addRow} openRow={openRow} rowTitle={rowTitle} addDateCol={addDateCol} readOnly={readOnly} rowAttrs={rowAttrs} />
      ) : view.type === 'gallery' ? (
        <GalleryBody db={db} rows={rows} visCols={visCols} addRow={addRow} openRow={openRow} rowTitle={rowTitle} coverOf={coverOf} readOnly={readOnly} rowAttrs={rowAttrs} />
      ) : view.type === 'chart' ? (
        <ChartViewBody db={db} rows={rows} view={view} kindOf={kindOf} />
      ) : view.type === 'gantt' ? (
        <GanttBody db={db} rows={rows} view={view} openRow={openRow} rowTitle={rowTitle} addDateCol={addDateCol} patchView={(p) => patchView(view.id, p)} colIcon={(ct) => colMeta(ct).icon} />
      ) : formView && formMode === 'edit' && !hideTools && !opts ? (
        <FormEditor key={`${dbRef}:${view.id}`} db={db} view={view} publish={formPublish} mutate={m} undoKey={localMode ? undefined : dbRef} Menu={PopShell} rows={baseRows} localView={viewsLocal}
          colIcon={(ct) => colMeta(ct).icon} colLabel={(ct) => t(colMeta(ct).labelKey)}
          onPublish={onPublishView && ((e) => onPublishView(e, view))} />
      ) : resultsOn ? (
        <FormResults key={`${dbRef}:${db.tableId ?? ''}:${view.id}`} columns={db.columns} view={view} rows={isNoteView ? compRows : db.rows} ofNotes={isNoteView}
          manyForms={views.filter((v) => v.type === 'form').length > 1} keep={keptOf(formPublish)}
          renderTable={(draft, ids) => <DatabaseEmbed target={dbPath} pagePath={dbPath} draftView={draft} onlyRows={ids} hideHead hideTools popHost={popHost} />} />
      ) : formView ? ( // 只读不给表单视图:它渲的是可编辑 Cell,提交还会假报成功
        <FormBody
          key={`${dbRef}:${view.id}`}
          db={db}
          view={withKeep(view, keptOf(formPublish))}
          colIcon={(ct) => colMeta(ct).icon}
          renderCell={(row, col, sc, openOptions) => <Cell row={row} col={col} pagePath={pagePath} env={cellEnv} setCell={sc} openOptions={openOptions} />}
          renderOptions={(p) => <OptionsPop x={p.x} y={p.y} anchorTop={p.anchorTop} col={p.col} row={p.row} setCell={p.setCell} createOption={createOption} setOptionColor={setOptionColor} tools={optionTools} onClose={p.onClose} />}
          onSubmit={(draft) => withoutUndo(() => addRow(draft))}
          onGoTable={() => { const tv = views.find((v) => !['kanban', 'calendar', 'gallery', 'chart', 'form', 'gantt'].includes(v.type)); if (tv) pickView(tv) }}
        />
      ) : (
        <InGridCtx.Provider value={grid.enabled}><div
          className="amx-db-scroll"
          ref={grid.hostRef}
          data-grid={grid.enabled || undefined}
          data-tree={treeCol ? (tree.flat ? `flat:${tree.reason ?? ''}` : 'tree') : undefined}
          data-orphans={treeCol && tree.orphanIds.length ? String(tree.orphanIds.length) : undefined}
        >
          {frozenCols > 0 && <FrozenColumns count={frozenCols} layout={gridCols} />}
          <div className="amx-db-row amx-db-hrow" style={{ gridTemplateColumns: gridCols }}>
            {grid.enabled ? <div className="amx-db-rowgutter"><AllCheck grid={grid} /></div> : <div />}
            {visCols.map((col) => {
              const cs = sortOf(col.id)
              const typeLabel = t(colMeta(col.type).labelKey)
              return (
                <div
                  className="amx-db-th"
                  key={col.id}
                  data-drop={colDrag && colDrag.overId === col.id && colDrag.id !== col.id ? (colDrag.after ? 'right' : 'left') : undefined}
                  onDragOver={(e) => {
                    if (!colDrag) return // 别劫持外面的拖入(OS 文件、块拖拽)——只认本表头发起的那一次
                    e.preventDefault()
                    const r = e.currentTarget.getBoundingClientRect()
                    const after = isIdentity(col.id) ? true : dropAfterX(e.clientX, r)
                    if (colDrag.overId !== col.id || colDrag.after !== after) setColDrag({ ...colDrag, overId: col.id, after })
                  }}
                  onDrop={(e) => {
                    if (!colDrag) return
                    e.preventDefault()
                    // ⚠️ 落点按 **drop 自己的坐标**现算,不吃 colDrag.after —— 那是上一次 dragover
                    // 异步写进 state 的,快速掠过中线后立刻松手会用到旧值(Codex 抓的)。
                    // colDrag.after 只负责画预览竖线,不参与落盘判定。
                    reorderCol(colDrag.id, col.id, dropAfterX(e.clientX, e.currentTarget.getBoundingClientRect()))
                    setColDrag(null)
                  }}
                >
                  {/* draggable 挂在按钮上而不是整个 .amx-db-th:宽度拖杆是它的兄弟节点,整格可拖会和
                      拖宽抢 mousedown。放不动的首列不给 draggable(浏览器自己就不会起拖)。
                      只读表:左键就是排序(配置项都没了,再弹一个只剩排序的菜单纯属绕路),列菜单退到右键。 */}
                  <button
                    className="amx-db-thbtn"
                    draggable={!isIdentity(col.id) && !readOnly}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move'
                      e.dataTransfer.setData('text/plain', col.id)
                      setColDrag({ id: col.id, overId: col.id, after: false })
                    }}
                    onDragEnd={() => setColDrag(null)}
                    onClick={(e) => {
                      if (grid.enabled) grid.selectCol(col.id, e.shiftKey)
                      if (grid.enabled && e.shiftKey) return
                      if (readOnly) cycleColSortLocal(col.id)
                      else openPop(e, { kind: 'colmenu', colId: col.id })
                    }}
                    onContextMenu={readOnly ? (e) => { e.preventDefault(); openPop(e, { kind: 'colmenu', colId: col.id }) } : undefined}
                    title={isIdentity(col.id) ? t('dbembed.colMenuHintFixed', { type: typeLabel }) : t('dbembed.colMenuHint', { type: typeLabel })}
                  >
                    <span className="amx-db-th-icon" aria-hidden>{colMeta(col.type).icon}</span>
                    <span className="amx-db-th-name">{col.name}</span>
                    {cs && <span className="amx-db-th-sort">{cs.dir === 'asc' ? '↑' : '↓'}{sorts.length > 1 ? cs.idx + 1 : ''}</span>}
                  </button>
                  <div
                    className="amx-db-resize"
                    onPointerDown={(e) => startResize(e, col)}
                    onDoubleClick={() => setAutoSizing(true)}
                    title={t('dbembed.resizeHint')}
                  />
                </div>
              )
            })}
            {/* ⚠️ 只读也必须留一个末位子元素:`.amx-db-th:nth-last-child(2)` 的「末列不画竖线」靠它数位置 */}
            {fixed ? <div /> : <button className="amx-db-addcol" onClick={(e) => addCol(e)} title={t('dbembed.addColumnTitle')}>＋</button>}
          </div>

          {(() => {
            /** 树节点(平铺 / 非树时为 null):只影响首个数据格里的缩进条 + 折叠钮,行本身的结构一格不动。 */
            const rowDel = (id: string): ReactNode => !readOnly && <button className="amx-db-rowdel" onClick={() => delRow(id)} title={t('dbembed.deleteRow')} aria-label="delete row">✕</button>
            const renderRow = (row: DbRow, group?: string, node?: { depth: number; hasKids: boolean } | null): ReactNode => {
              // rowAttrs 里的 `class` 并进行的 className(与降级路径的 `<tr class>` 同语义),不能原样摊给 React。
              const { class: extraClass, ...extraAttrs } = (rowAttrs?.(row) ?? {}) as Record<string, string>
              return (
              <div
                {...extraAttrs}
                className={`amx-db-row${selectedRowId === row.id ? ' amx-db-row--selected' : ''}${extraClass ? ' ' + extraClass : ''}`}
                key={row.id}
                data-row={row.id}
                data-slot={grid.enabled ? slotOf(row.id, group).key : undefined}
                data-depth={node ? node.depth : undefined}
                data-haskids={node?.hasKids || undefined}
                style={{ gridTemplateColumns: gridCols }}
                role={canOpenRow ? 'button' : undefined}
                tabIndex={canOpenRow ? 0 : undefined}
                onClick={canOpenRow ? (e) => { if (!hitInteractive(e)) onRowOpen!(row) } : undefined}
                onKeyDown={canOpenRow ? (e: ReactKeyboardEvent<HTMLDivElement>) => { if (e.key === 'Enter' && e.target === e.currentTarget) onRowOpen!(row) } : undefined}
                data-drop={drag?.overId === row.id ? (drag.after ? 'below' : 'above') : undefined}
                onDragOver={canReorder ? (e) => {
                  if (!drag) return
                  e.preventDefault()
                  const r = e.currentTarget.getBoundingClientRect()
                  const after = dropAfter(e.clientY, r)
                  if (drag.overId !== row.id || drag.after !== after) setDrag({ ...drag, overId: row.id, after })
                } : undefined}
                onDrop={canReorder ? (e) => {
                  e.preventDefault()
                  if (drag) reorderRow(drag.id, row.id, drag.after)
                  setDrag(null)
                } : undefined}
              >
                {/* 手柄和勾选(触屏上是删除)同处**一个**网格单元(首列 28px):行首必须只有一个子元素,
                    否则表头/统计行(各自只放一个占位 div)与数据行的列就错开了。
                    手柄单独 draggable、整行不 draggable —— 整行可拖会让单元格里的文字选不中。
                    ⚠️ 只读时这一格照样要在(空着),否则整行的网格轨道相对表头整体左移一格。 */}
                <div className="amx-db-rowgutter">
                  {!fixed && (
                  <div
                    className="amx-db-rowdrag"
                    draggable={canReorder}
                    title={canReorder ? t('dbembed.dragRow') : t('dbembed.dragRowBlocked')}
                    onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', row.id); setDrag({ id: row.id, overId: row.id, after: false }) }}
                    onDragEnd={() => setDrag(null)}
                  >
                    ⠿
                  </div>
                  )}
                  {grid.enabled ? <RowCheck grid={grid} slot={slotOf(row.id, group).key} /> : rowDel(row.id)}
                </div>
                {visCols.map((col, ci) => {
                  const meta = cellMeta?.[row.id]?.[col.id]
                  return (
                  <div className="amx-db-cell" key={col.id} data-coltype={resolveBaseType(col.type)} {...(meta?.attrs ?? {})}
                    data-gcol={grid.enabled ? col.id : undefined} data-db-cell={readOnly ? undefined : col.id} tabIndex={readOnly ? undefined : grid.enabled ? -1 : 0}
                    onKeyDown={readOnly ? undefined : gridCellKeyDown}>

                    {/* 缩进条 + 折叠钮只挂在**首个数据格**(标题列):行首 28px 那格已被拖柄和勾选占满,
                        再塞东西会让表头/统计行与数据行的网格轨道对不上(E9 那条对齐断言守的就是它)。 */}
                    {node && ci === 0 && (
                      <span className="amx-db-treelead" style={{ paddingLeft: node.depth * 14 }}>
                        {node.hasKids ? (
                          <button
                            className="amx-db-treecaret"
                            data-row={row.id}
                            data-open={!collapsedNodes.has(`${view.id}|${row.id}`) || undefined}
                            aria-expanded={!collapsedNodes.has(`${view.id}|${row.id}`)}
                            title={t('dbembed.treeToggle')}
                            onClick={() => setCollapsedNodes((s) => {
                              const n = new Set(s)
                              const k = `${view.id}|${row.id}`
                              if (n.has(k)) n.delete(k)
                              else n.add(k)
                              return n
                            })}
                          >
                            {/* 用矢量 ChevronRight 而不是 `▸` 字形:10-11px 的 ▸ 在真截图里就是个句点大小的小点,
                                根本看不出是个可点的控件(2026-09-02 自查截图抓到的,几何断言全绿也照样漏)。 */}
                            <ChevronRight size={13} strokeWidth={2.5} aria-hidden />
                          </button>
                        ) : (
                          <span className="amx-db-treedot" aria-hidden />
                        )}
                      </span>
                    )}
                    {readOnly
                      ? <ReadOnlyCell row={row} col={col} env={cellEnv} meta={meta} pagePath={pagePath} />
                      : <Cell row={row} col={col} pagePath={pagePath} env={cellEnv} setCell={setCell} openOptions={(e) => openPop(e, { kind: 'options', colId: col.id, rowId: row.id })} />}
                    {ci === 0 && !readOnly && <button className="amx-db-rowopen" title={t('dbembed.openRow')} aria-label={t('dbembed.openRow')} onClick={(event) => {
                      event.stopPropagation()
                      if (isNoteView) void scopedPages.getState().loadPage(row.id)
                      else openRow(event, row.id)
                    }}><ExternalLink size={13} /></button>}
                  </div>
                  )
                })}
                {grid.enabled ? <div className="amx-db-rowtail">{rowDel(row.id)}</div> : <div />}
              </div>
              )
            }
            /** 规则行折叠:一个单元 = 一条汇总行(点整行 / 折叠钮展开)+ 展开后的成员行(借树的缩进条,depth=1)。
             *  汇总行是合成的:恒只读(可编辑表里也是)、不给拖柄 / 删除 / rowAttrs / 开行;单成员的单元照常渲染成普通行。 */
            const renderFolded = (list: DbRow[], group?: string): ReactNode[] => {
              if (!foldRule) return list.map((r) => renderRow(r, group))
              return foldRows(list, foldRule).flatMap((u) => {
                if (u.rows.length === 1) return [renderRow(u.rows[0], group)]
                const fKey = `${view.id}|${u.key}`
                const open = expandedFolds.has(fKey)
                const toggle = (): void => setExpandedFolds((prev) => {
                  const n = new Set(prev)
                  if (n.has(fKey)) n.delete(fKey)
                  else n.add(fKey)
                  return n
                })
                const sum = foldSummary(u, db.columns, groupKind)
                const hostMeta = foldMeta?.(u.rows) ?? {}
                const head = (
                  <div
                    className="amx-db-row amx-db-row--fold"
                    key={sum.row.id}
                    data-fold={u.key}
                    data-foldcount={u.rows.length}
                    style={{ gridTemplateColumns: gridCols }}
                    role="button"
                    tabIndex={0}
                    aria-expanded={open}
                    title={t('dbfold.toggle', { n: u.rows.length })}
                    onClick={(e) => { if (!hitInteractive(e)) toggle() }}
                    onKeyDown={(e: ReactKeyboardEvent<HTMLDivElement>) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); toggle() } }}
                  >
                    <div className="amx-db-rowgutter" />
                    {visCols.map((col, ci) => {
                      const meta = hostMeta[col.id]
                      const mixed = meta ? undefined : sum.mixed[col.id]
                      const kind = groupKind(col)
                      return (
                        <div className="amx-db-cell" key={col.id} data-coltype={resolveBaseType(col.type)}>
                          {ci === 0 && (
                            <span className="amx-db-treelead">
                              <button className="amx-db-treecaret" data-open={open || undefined} aria-expanded={open} title={t('dbfold.toggle', { n: u.rows.length })} onClick={toggle}>
                                <ChevronRight size={13} strokeWidth={2.5} aria-hidden />
                              </button>
                              <span className="amx-db-foldcount" title={t('dbfold.count', { n: u.rows.length })}>{u.rows.length}</span>
                            </span>
                          )}
                          {mixed
                            ? <FoldMixedCell kind={kind} values={mixed} fmt={(v, rowId) => fmtFoldValue(col, v, cellMeta?.[rowId]?.[col.id])} toneOf={(rowId) => cellMeta?.[rowId]?.[col.id]?.tone} />
                            : <ReadOnlyCell row={sum.row} col={col} env={cellEnv} meta={meta ?? foldSingleMeta(cellMeta?.[u.rows[0].id]?.[col.id], kind)} pagePath={pagePath} />}
                        </div>
                      )
                    })}
                    <div />
                  </div>
                )
                return open ? [head, ...u.rows.map((r) => renderRow(r, group, { depth: 1, hasKids: false }))] : [head]
              })
            }
            // 层级树:按树序渲染(父在前、子紧随、折叠隐藏后代)。treeNodes=null 即 buildTree 判了平铺 —— 走下面的老路。
            if (treeNodes) {
              return (
                <>
                  {treeNodes.map((n) => renderRow(n.row, undefined, n))}
                  {!fixed && <button className="amx-db-addrow" onClick={() => addRow()}>{t('dbembed.addRow')}</button>}
                </>
              )
            }
            if (!tableGroupCol) {
              return (
                <>
                  {renderFolded(rows)}
                  {!fixed && <button className="amx-db-addrow" onClick={() => addRow()}>{t('dbembed.addRow')}</button>}
                </>
              )
            }
            return shownGroups.map((g) => {
              const gKey = `${view.id}|${tableGroupCol.id}|${g.key}`
              const collapsed = collapsedGroups.has(gKey)
              const add = groupInitial(g)
              return (
                <div key={gKey} className="amx-db-group" data-group={g.key}>
                  <button
                    className="amx-db-grouphead"
                    onClick={() => setCollapsedGroups((s) => {
                      const n = new Set(s)
                      if (n.has(gKey)) n.delete(gKey)
                      else n.add(gKey)
                      return n
                    })}
                    aria-expanded={!collapsed}
                  >
                    <span className="amx-db-groupcaret" data-open={!collapsed || undefined}>▸</span>
                    <span className={g.value === null ? 'amx-db-lane-none' : `amx-db-chip ${typeof g.value === 'string' ? chipClass(g.value, tableGroupCol?.options, tableGroupCol?.optionColors) : chipClass(groupLabel(g))}`}>{groupLabel(g)}</span>
                    <span className="amx-db-lane-count">{g.rows.length}</span>
                  </button>
                  {!collapsed && renderFolded(g.rows, g.key)}
                  {!collapsed && !fixed && (
                    <button className="amx-db-addrow" onClick={() => addRow(add)}>{t('dbembed.addRow')}</button>
                  )}
                </div>
              )
            })
          })()}

          <div className="amx-db-row amx-db-statsrow" style={{ gridTemplateColumns: gridCols }}>
            <div />
            {visCols.map((col) => {
              const stat = view.stats?.[col.id]
              const kind = kindOf(col.id) ?? 'text'
              return (
                <button
                  key={col.id}
                  className="amx-db-stat"
                  data-on={stat || undefined}
                  onClick={(e) => openPop(e, { kind: 'stat', colId: col.id })}
                  title={t('dbembed.statTitle')}
                >
                  {stat ? `${STAT_LABEL[stat] ?? stat} ${computeStat(displayRows, col.id, kind, stat)}` : t('dbembed.stat')}
                </button>
              )
            })}
            <div />
          </div>
          {grid.enabled && <GridLayer store={grid.store} inputRef={grid.inputRef} readOnly={!!readOnly} />}
        </div></InGridCtx.Provider>
      )}
      {grid.enabled && <BulkBar grid={grid} readOnly={!!readOnly} chip={(c, label) => chipClass(label, c.options, c.optionColors)}
        columns={() => visCols.filter((c) => !gridFit.locked(c) && c.type !== 'rowlink' && c.type !== 'file').map((col) => ({ col, base: resolveBaseType(col.type), icon: colMeta(col.type).icon }))}
        onSet={(list, col, to) => gridWrite(list.map((r) => ({ rowId: r.rowId, colId: col.id, picked: true, ...('text' in to ? to : { raw: { ...rawCol(col), value: to.value } }) })))}
        renderPop={(at, close, children) => <PopShell x={at.x} y={at.y} anchorTop={at.anchorTop} prefer="above" onClose={close}>{children}</PopShell>} />}

      {pop && popCol && pop.kind === 'colmenu' && renderColMenu(popCol, pop, () => setPop(null))}
      {pop && popCol && popRow && pop.kind === 'options' && (
        <OptionsPop x={pop.x} y={pop.y} anchorTop={pop.anchorTop} col={popCol} row={popRow} setCell={setCell} createOption={createOption} setOptionColor={setOptionColor} tools={optionTools} onClose={() => setPop(null)} />
      )}
      {pop && pop.kind === 'folder' && (
        <PopShell x={pop.x} y={pop.y} anchorTop={pop.anchorTop} onClose={() => setPop(null)}>
          <FolderPopover current={noteFolder ?? ''} onPick={(f) => void setFolder(f)} />
        </PopShell>
      )}
      {pop && pop.kind === 'viewmenu' && popView && (
        <PopShell x={pop.x} y={pop.y} anchorTop={pop.anchorTop} onClose={() => setPop(null)}>
          <ViewMenu
            view={popView}
            columns={db.columns}
            sorts={sortsOf(popView)}
            chartGroupCol={popView.type === 'chart' ? resolveChartGroupCol(db, popView)?.id : undefined}
            treeCols={treeColsOf(db.columns, [dbPath, dbRef])}
            onCycleSort={(colId) => cycleSort(colId, popView)}
            onClearSorts={() => clearSorts(popView)}
            onRename={(name) => patchView(popView.id, { name })}
            onPatch={(patch) => patchView(popView.id, patch)}
            onPatchForm={(patch) => m((d) => ({ ...d, views: viewsOf(d).map((v) => (v.id === popView.id ? { ...v, form: { ...v.form, ...patch } } : v)) }))}
            onPickGroupBy={(id) => patchView(popView.id, { groupBy: id })}
            onPickDateCol={(id) => patchView(popView.id, { dateCol: id })}
            onToggleHidden={(colId) => {
              const cur = popView.hidden ?? []
              const next = cur.includes(colId) ? cur.filter((x) => x !== colId) : [...cur, colId]
              patchView(popView.id, { hidden: next.length ? next : undefined })
            }}
            onToggleOwnCols={draftMode ? undefined : () => toggleOwnCols(popView.id)}
            onOpenFilters={() => setPop({ kind: 'filters', x: pop.x, y: pop.y })}
            onOpenGroups={() => { pickView(popView); setPop({ kind: 'groups', x: pop.x, y: pop.y, anchorTop: pop.anchorTop }) }}
            onPickLayout={readOnly || !canChangeLayout(popView) ? undefined : (type) => changeLayout(popView, type)}
            onOpenFold={() => { pickView(popView); setPop({ kind: 'fold', x: pop.x, y: pop.y, anchorTop: pop.anchorTop }) }}
            onAutoSizingChange={setAutoSizing}
            onOpenCalendar={() => setPop({ kind: 'calendar', x: pop.x, y: pop.y })}
            calendarActive={!!memberOf(vault, calByVault, dbPath)}
            readOnly={readOnly}
            onDuplicate={() => duplicateView(popView)}
            onDelete={views.length > 1 && !readOnly ? () => delView(popView.id) : undefined}
          />
        </PopShell>
      )}
      {pop?.kind === 'groups' && <PopShell x={pop.x} y={pop.y} anchorTop={pop.anchorTop} onClose={() => setPop(null)}>
        <button className="amx-db-opt amx-db-menu-back" onClick={() => setPop({ kind: 'viewmenu', viewId: view.id, x: pop.x, y: pop.y, anchorTop: pop.anchorTop })}>
          {dbIcon('moveLeft')}{t('dbembed.backToSettings')}
        </button>
        <GroupMenu columns={groupColumns} view={view} groups={tableGroups} labelOf={groupLabel} blocked={!!treeCol} dateGroup={!!tableGroupCol && isDateish(tableGroupCol)}
          onPatch={(patch) => patchView(view.id, patch)} onCollapse={(collapse) => setCollapsedGroups((prev) => {
            const next = new Set(prev)
            for (const g of tableGroups) { const key = `${view.id}|${tableGroupCol?.id}|${g.key}`; if (collapse) next.add(key); else next.delete(key) }
            return next
          })} />
      </PopShell>}
      {pop?.kind === 'fold' && <PopShell x={pop.x} y={pop.y} anchorTop={pop.anchorTop} onClose={() => setPop(null)}>
        <button className="amx-db-opt amx-db-menu-back" onClick={() => setPop({ kind: 'viewmenu', viewId: view.id, x: pop.x, y: pop.y, anchorTop: pop.anchorTop })}>
          {dbIcon('moveLeft')}{t('dbembed.backToSettings')}
        </button>
        <FoldMenu view={view} keyCols={groupColumns.filter((c) => !isDateish(c))} timeCols={db.columns.filter(isDateish)} blocked={!!treeCol}
          onPatch={(patch) => patchView(view.id, patch)} onExpandAll={(expand) => setExpandedFolds((prev) => {
            const next = new Set(prev)
            if (foldRule) for (const u of foldRows(rows, foldRule)) { const key = `${view.id}|${u.key}`; if (expand) next.add(key); else next.delete(key) }
            return next
          })} />
      </PopShell>}
      {pop && pop.kind === 'calendar' && (
        <PopShell x={pop.x} y={pop.y} anchorTop={pop.anchorTop} onClose={() => setPop(null)}>
          <MemberColPicker
            key={JSON.stringify([vault, dbPath])}
            vault={vault}
            dbPath={dbPath}
            dbName={db.name}
            columns={db.columns}
            initial={memberOf(vault, calByVault, dbPath)}
            onCancel={() => setPop(null)}
            onSaved={() => setPop(null)}
          />
        </PopShell>
      )}
      {pop?.kind === 'sorts' && <PopShell x={pop.x} y={pop.y} anchorTop={pop.anchorTop} onClose={() => setPop(null)}>
        <div className="amx-db-pop-sec" title={t('dbembed.sortViewHint')}>{t('dbembed.sortViewSec')}</div>
        <div className="amx-db-pop-list">{db.columns.map((col) => {
          const selected = sortOf(col.id)
          return <button className="amx-db-opt" key={col.id} onClick={() => cycleSort(col.id)}>
            <span className="amx-db-th-icon">{colMeta(col.type).icon}</span>{col.name}
            {selected && <span className="amx-db-opt-check">{dbIcon(selected.dir === 'asc' ? 'sortAsc' : 'sortDesc')} {selected.idx + 1}</span>}
          </button>
        })}</div>
        {sorts.length > 0 && <button className="amx-db-opt amx-db-opt-clear" onClick={() => clearSorts()}>{dbIcon('clear')}{t('dbembed.clearSort')}</button>}
      </PopShell>}
      {pop && pop.kind === 'filters' && (
        <PopShell x={pop.x} y={pop.y} anchorTop={pop.anchorTop} onClose={() => setPop(null)}>
          <FiltersPop
            view={view}
            columns={db.columns}
            kindOf={kindOf}
            targetOf={targetOf}
            onChange={(filters) => patchView(view.id, { filters: filters.length ? filters : undefined })}
            onMode={(m) => patchView(view.id, { filterMode: m === 'or' ? 'or' : undefined })}
          />
        </PopShell>
      )}
      {pop && popCol && pop.kind === 'stat' && (
        <PopShell x={pop.x} y={pop.y} anchorTop={pop.anchorTop} onClose={() => setPop(null)}>
          <div className="amx-db-pop-sec">{t('dbembed.statSec', { col: popCol.name })}</div>
          <div className="amx-db-pop-list">
            <button
              className="amx-db-opt"
              onClick={() => {
                const s = { ...view.stats }
                delete s[popCol.id]
                patchView(view.id, { stats: Object.keys(s).length ? s : undefined })
                setPop(null)
              }}
            >
              {t('dbembed.statNone')}
              {!view.stats?.[popCol.id] && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
            </button>
            {statOptionsFor(kindOf(popCol.id) ?? 'text').map((s) => (
              <button key={s} className="amx-db-opt" onClick={() => { patchView(view.id, { stats: { ...view.stats, [popCol.id]: s } }); setPop(null) }}>
                {STAT_LABEL[s]}
                {view.stats?.[popCol.id] === s && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
              </button>
            ))}
          </div>
        </PopShell>
      )}
      {pop && pop.kind === 'addview' && (
        <PopShell x={pop.x} y={pop.y} anchorTop={pop.anchorTop} onClose={() => setPop(null)}>
          <div className="amx-db-pop-sec">{t('dbembed.addView')}</div>
          <div className="amx-db-pop-list">
            {databaseCore && !viewsLocal && <button className="amx-db-opt" onClick={addCombined}>
              <span className="amx-db-th-icon">{dbIcon('kanban')}</span>
              <span>{t('dbembed.combined')}{db.version < 3 && <small className="cv-version">{t('dbembed.v3')}</small>}</span>
            </button>}
            {(Object.keys(VIEW_META) as DbViewType[]).map((vt) => (
              <button key={vt} className="amx-db-opt" onClick={() => addView(vt)}>
                <span className="amx-db-th-icon" aria-hidden>{VIEW_META[vt].icon}</span>
                {t(VIEW_META[vt].labelKey)}
              </button>
            ))}
          </div>
        </PopShell>
      )}
      {pop && pop.kind === 'row' && popRow && (
        <RowPeek
          title={rowTitle(popRow)} titleInProperties={!!peekTitleCol} databaseName={db.name} bodyKey={popRow.id}
          mode={view.openMode ?? (['gallery', 'calendar'].includes(view.type) ? 'center' : 'side')}
          onModeChange={(openMode) => patchView(view.id, { openMode })}
          onClose={() => setPop(null)}
          onPrevious={rows.findIndex((r) => r.id === popRow.id) > 0 ? () => setPop({ ...pop, rowId: rows[rows.findIndex((r) => r.id === popRow.id) - 1].id }) : undefined}
          onNext={rows.findIndex((r) => r.id === popRow.id) >= 0 && rows.findIndex((r) => r.id === popRow.id) < rows.length - 1 ? () => setPop({ ...pop, rowId: rows[rows.findIndex((r) => r.id === popRow.id) + 1].id }) : undefined}
          body={isNoteView ? undefined : popRow.body}
          onBodyChange={isNoteView || readOnly ? undefined : (body) => m((d) => ({ ...d, version: Math.max(d.version, 2), rows: d.rows.map((r) => r.id === popRow.id ? { ...r, body } : r) }), { record: false })}
          readOnly={readOnly}
          linkSource={vault && !readOnly && !memory ? dbPath : undefined}
          onKey={undoRef === undefined ? undefined : (e) => { handleUndoKey(e, undoRef) }}
        >
          <RowEditor key={popRow.id}
            db={db} row={popRow} pagePath={pagePath} env={cellEnv} setCell={setCell}
            createOption={createOption} setOptionColor={setOptionColor} optionTools={optionTools} colMenu={fixed ? undefined : (at, close) => { const col = db.columns.find((c) => c.id === at.colId); return col ? renderColMenu(col, at, close, true) : null }} readOnly={readOnly} titleColId={peekTitleCol}
            onDelete={() => { delRow(popRow.id); setPop(null) }}
          />
        </RowPeek>
      )}
    </div>
    </MarkdownTitleColCtx.Provider></PopHostCtx.Provider>
  )
}

// ── 单元格(七/八类型) ────────────────────────────────────────────────────────

const CELL_WIKI_RE = /(\[\[[^\]\n]+\]\])/
/** `[[双链]]` 富文本片段(展示态与只读态共用一份;点击冒泡挡在按钮上,免得连带触发外层的进编辑/开行)。 */
const wikiSegments = (s: string, onOpen: (inner: string, nt?: { newTab: true }) => void): ReactNode[] =>
  s.split(CELL_WIKI_RE).map((seg, i) => {
    const m = /^\[\[([^\]\n]+)\]\]$/.exec(seg)
    if (!m) return <span key={i}>{seg}</span>
    const inner = m[1]
    const label = (inner.split('|')[1] ?? inner.split('|')[0]).trim()
    return (
      <button key={i} className="amx-db-wikilink" onClick={(e) => { e.stopPropagation(); onOpen(inner, newTabOf(e)) }} title={inner}>
        {label}
      </button>
    )
  })
/** 行内 Markdown 片段(待办标题列):加粗 / 斜体 / 删除线 / 代码 / 链接照格式画,`[[双链]]` 同 wikiSegments 可点。
 *  外链只放行 http(s) / mailto,别的协议画成文字。 */
const inlineMdSegments = (s: string, onOpen: (inner: string, nt?: { newTab: true }) => void): ReactNode[] =>
  parseInlineMarkdown(s).map((tok, i) => {
    let node: ReactNode = tok.wiki !== undefined
      ? <button className="amx-db-wikilink" onClick={(e) => { e.stopPropagation(); onOpen(tok.wiki!, newTabOf(e)) }} title={tok.wiki}>{tok.text}</button>
      : tok.text
    if (tok.code) node = <code>{node}</code>
    if (tok.strike) node = <del>{node}</del>
    if (tok.em) node = <em>{node}</em>
    if (tok.strong) node = <strong>{node}</strong>
    if (tok.href !== undefined && tok.wiki === undefined) {
      node = /^(https?:|mailto:)/i.test(tok.href)
        ? <a className="amx-db-url" href={tok.href} target="_blank" rel="noreferrer" title={tok.href} onClick={(e) => e.stopPropagation()}>{node}</a>
        : node
    }
    return <span key={i}>{node}</span>
  })
/** `[[目标]]` 点击:linkTarget 剥 |别名 与 #锚点(与 Markdown 块同语义);已存在页面优先
 *  (v2.1 这类带点号页名不被误判为附件),未命中且带非 .md/.db 扩展名才当附件系统打开
 *  (.db 落给 openWikiLink 的文件分支 → 应用内 db tab,不再被系统程序打开原始 JSON)。 */
const openCellLink = (ps: ReturnType<typeof useScopedPageStore>, pagePath: string, raw: string, nt?: { newTab: true }): void => {
  if (openAppRefInner(raw)) return // 应用 / 窗口引用:切过去,不找笔记
  const target = linkTarget(raw)
  const st = ps.getState()
  if (resolvePageName(target, st.pages, pagePath)) return void st.openWikiLink(target.replace(/\.md$/i, ''), pagePath, nt)
  if (/\.[a-z0-9]{1,8}$/i.test(target) && !/\.(md|db)$/i.test(target)) return void amadeus.openAttachment(pagePath, target)
  st.openWikiLink(target.replace(/\.md$/i, ''), pagePath, nt) // 未解析 → 询问创建(源 = 本 .db 所在处)
}
/** 光标处一对**未闭合**的 [[(中文输入法打出的【【同收):补全触发判据 + 选中后被替换的那一段。 */
const WIKI_OPEN_RE = /(?:\[\[|【【)([^[\]【】\n]*)$/

function gridCellKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
  if (event.target !== event.currentTarget || event.nativeEvent.isComposing || event.keyCode === 229) return
  const moves: Record<string, GridMove> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Tab: event.shiftKey ? 'previous' : 'next' }
  const move = moves[event.key]
  if (move) {
    const target = gridDestination(event.currentTarget, move)
    if (target) { event.preventDefault(); event.stopPropagation(); focusGridCell(target) }
  } else if (event.key === 'Enter' || event.key === 'F2') {
    event.preventDefault(); event.stopPropagation()
    if (event.metaKey || event.ctrlKey) event.currentTarget.closest('[data-row]')?.querySelector<HTMLButtonElement>('.amx-db-rowopen')?.click()
    else if (event.currentTarget.querySelector('[data-db-value]')) focusGridCell(event.currentTarget, true)
    else event.currentTarget.querySelector<HTMLButtonElement | HTMLInputElement>('button.amx-db-cellbtn, input.amx-db-checkbox')?.click()
  } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey && event.currentTarget.querySelector('[data-db-value]')) {
    event.preventDefault(); event.stopPropagation(); focusGridCell(event.currentTarget, true, event.key)
  }
}

/** Values stay as a local draft until commit. This keeps sorted/filtered rows stable while typing,
 * gives Escape a real cancel operation, and writes only one change to undo/history. */
function ValueCell({ row, col, pagePath, setCell }: {
  row: DbRow; col: DbColumn; pagePath: string
  setCell: (rowId: string, colId: string, value: CellValue | undefined) => void
}) {
  const { t } = useI18n()
  const ps = useScopedPageStore()
  const mdCol = useContext(MarkdownTitleColCtx)
  const inGrid = useContext(InGridCtx)
  const value = coerceForDisplay(row.cells[col.id], resolveBaseType(col.type))
  const kept = leftoverOf(row.cells[col.id], col)
  const textValue = kept ?? (value == null ? '' : String(value))
  const [hint, setHint] = useState<{ x: number; y: number; anchorTop: number } | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(textValue)
  const [wikiPick, setWikiPick] = useState<{ x: number; y: number; anchorTop: number; caret: number } | null>(null)
  const host = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement | HTMLTextAreaElement>(null)
  const finished = useRef(false)
  const opened = useRef(textValue)
  const begin = (seed?: string): void => {
    finished.current = false
    opened.current = textValue // seed 是用户打的字,不算打开时的内容
    setDraft(seed ?? textValue)
    setEditing(true)
  }
  useEffect(() => {
    const el = host.current
    // 当场换出编辑框:晚一拍的话,回车后紧跟着打的字会落在外面,被当成「直接打字」盖掉整格
    const edit = (event: Event): void => flushSync(() => begin((event as CustomEvent<string | undefined>).detail))
    el?.addEventListener('db-cell-edit', edit)
    return () => el?.removeEventListener('db-cell-edit', edit)
  }, [textValue])
  const commit = (cancel = false, raw = draft): void => {
    if (finished.current) return
    finished.current = true
    setEditing(false)
    setWikiPick(null)
    // 打开时填进草稿的是按列类型折算后的显示文字,没改过也可能和原值不同(换过类型的列、没写协议的网址)。
    // 拿它和原值比会把「没改」当成「改了」,原值就丢了,所以先看文字和打开时是否一样。
    if (cancel || raw === opened.current) return
    if (col.type === 'number' && raw.trim() && !Number.isFinite(Number(raw.trim()))) {
      const rect = host.current?.getBoundingClientRect()
      if (rect) setHint({ x: rect.left, y: rect.bottom + 4, anchorTop: rect.top })
      return
    }
    const next = cellDraftValue(col.type, raw, row.cells[col.id])
    if (next !== row.cells[col.id]) setCell(row.id, col.id, next)
  }
  const keyDown = (event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>): void => {
    event.stopPropagation()
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    // 记录页的文本属性里 Shift+回车换行;表格里它是「写完往上走」,标题只有一行
    if (event.key === 'Enter' && event.shiftKey && col.type === 'text' && event.currentTarget.closest('.amx-db-rowed-field:not(.amx-db-rowed-title)')) return
    if (!['Enter', 'Tab', 'Escape'].includes(event.key)) return
    leaveCell(event, () => commit(event.key === 'Escape'))
  }
  const isText = !['number', 'date', 'url', 'page'].includes(col.type)
  const onDraft = (event: ReactChangeEvent<HTMLInputElement | HTMLTextAreaElement>): void => {
      const next = event.target.value
      setDraft(next)
      const caret = event.target.selectionStart ?? next.length
      if (isText && WIKI_OPEN_RE.test(next.slice(0, caret))) {
        const rect = event.target.getBoundingClientRect()
        setWikiPick({ x: rect.left, y: rect.bottom + 4, anchorTop: rect.top, caret })
      } else setWikiPick(null)
  }
  const shown = col.type === 'number' && typeof value === 'number' ? formatNumber(value, col) : textValue
  return (
    <div className="amx-db-value" data-db-value="" data-editing={editing || undefined} ref={host}>
      {editing && col.type === 'text' ? <LongTextInput
        ref={(el) => { input.current = el }}
        aria-label={col.name} autoFocus value={draft} onChange={onDraft}
        onBlur={() => { if (!wikiPick) commit() }} onKeyDown={keyDown}
      /> : editing ? <input
        ref={(el) => { input.current = el }}
        className="amx-db-input"
        type={col.type === 'date' && kept === null ? 'date' : 'text'}
        inputMode={col.type === 'number' ? 'decimal' : undefined}
        aria-label={col.name}
        autoFocus
        value={draft}
        onChange={onDraft}
        onBlur={() => { if (!wikiPick) commit() }}
        onKeyDown={keyDown}
      /> : <div className="amx-db-value-display" onClick={() => begin()} title={inGrid ? undefined : t('dbembed.clickToEdit')}>
        <span className="amx-db-value-text">
          {kept !== null ? <LeftoverText text={kept} type={t(colMeta(col.type).labelKey)} /> : shown ? (isText ? (col.id === mdCol ? inlineMdSegments : wikiSegments)(shown, (raw, nt) => openCellLink(ps, pagePath, raw, nt)) : shown) : <span className="amx-db-blank">{t('dbembed.blank')}</span>}
        </span>
        {col.type === 'url' && /^https?:\/\//i.test(textValue) && <a
          className="amx-db-value-link" href={textValue} target="_blank" rel="noreferrer"
          title={textValue} onClick={(event) => event.stopPropagation()}><ExternalLink size={13} /></a>}
      </div>}
      {hint && <PopLayer><CellHint {...hint} onDone={() => setHint(null)} /></PopLayer>}
      {wikiPick && <RelationPicker
        x={wikiPick.x} y={wikiPick.y} anchorTop={wikiPick.anchorTop}
        onClose={() => { setWikiPick(null); input.current?.focus() }}
        onPick={(inner) => {
          const head = draft.slice(0, wikiPick.caret).replace(WIKI_OPEN_RE, inner ? `[[${inner}]]` : '')
          commit(false, head + draft.slice(wikiPick.caret))
          requestAnimationFrame(() => focusGridCell(host.current?.closest<HTMLElement>('[data-db-cell]') ?? null))
        }} />}
    </div>
  )
}

function Cell({
  row,
  col,
  pagePath,
  env,
  setCell,
  openOptions,
}: {
  row: DbRow
  col: DbColumn
  pagePath: string
  env: CellEnv
  setCell: (rowId: string, colId: string, v: CellValue | undefined) => void
  openOptions: (e: ReactMouseEvent) => void
}) {
  const { t } = useI18n()
  const custom = getPropertyType(col.type)
  const v = coerceForDisplay(row.cells[col.id], resolveBaseType(col.type))

  const kept = leftoverOf(row.cells[col.id], col)
  const keptText = kept === null ? null : <LeftoverText text={kept} type={t(colMeta(col.type).labelKey)} />
  const keptClearable = kept === null ? null : <LeftoverText text={kept} type={t(colMeta(col.type).labelKey)} onClear={() => setCell(row.id, col.id, undefined)} />

  // 自定义注册类型:交给注册表的 Cell(value 已按 baseType 折算)。
  if (custom) {
    const Custom = custom.Cell
    return <><Custom value={v} column={col} onChange={(nv) => setCell(row.id, col.id, nv)} />{col.type !== 'calendarDate' && keptClearable /* 日期自己画了原文和清除 */}</>
  }

  switch (col.type) {
    case 'formula':
    case 'lookup': {
      // 投影列(可编辑反向关联):照关联表 cell 渲 chip + picker,写口是目标表(见 BackLinkCell)
      if (isLinksProjection(col)) return <BackLinkCell row={row} col={col} env={env} setCell={setCell} />
      // 计算列:物化值只读展示(#错误/#循环 是哨兵,标红;公式源挂 title 便于排查)。
      const raw = row.cells[col.id]
      const s = computedText(raw, col)
      const bad = isErrorValue(raw)
      return (
        <span className="amx-db-computed" data-err={bad || undefined} title={bad && col.type === 'formula' ? col.formula : undefined}>
          {s || <span className="amx-db-blank">–</span>}
        </span>
      )
    }
    case 'rowlink':
      return <RowLinkCell row={row} col={col} env={env} setCell={setCell} />
    case 'file':
      return <FileCell row={row} col={col} env={env} setCell={setCell} />

    case 'text':
    case 'number':
    case 'date':
    case 'url':
    case 'page':
      return <ValueCell row={row} col={col} pagePath={pagePath} setCell={setCell} />
    case 'checkbox':
      return (
        <>
          <input
            className="amx-db-checkbox"
            type="checkbox"
            checked={v === true}
            onChange={(e) => setCell(row.id, col.id, e.target.checked ? true : undefined)}
          />
          {keptClearable}
        </>
      )
    case 'select': {
      const s = v as string
      return (
        <button className="amx-db-cellbtn" onClick={openOptions}>
          {s ? <span className={`amx-db-chip ${chipClass(s, col.options, col.optionColors)}`}>{s}</span> : keptText ?? <span className="amx-db-blank">{t('dbembed.blank')}</span>}
        </button>
      )
    }
    case 'multiselect': {
      const arr = v as string[]
      return (
        <button className="amx-db-cellbtn" onClick={openOptions}>
          {arr.length ? arr.map((tag) => <span key={tag} className={`amx-db-chip ${chipClass(tag, col.options, col.optionColors)}`}>{tag}</span>) : keptText ?? <span className="amx-db-blank">{t('dbembed.blank')}</span>}
        </button>
      )
    }
    default:
      return <ValueCell row={row} col={col} pagePath={pagePath} setCell={setCell} />
  }
}

/** `YYYY-MM-DD` / ISO 串按 cellMeta.format 显示(coerceForDisplay 的 'date' 只认纯日期,ISO datetime 会被判空)。 */
const fmtMetaDate = (raw: CellValue | undefined, format: 'datetime' | 'day'): string => {
  if (typeof raw !== 'string' || !raw) return ''
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00` : raw)
  if (Number.isNaN(d.getTime())) return raw // 解析不了就原样给,绝不吞数据
  const day = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
  return format === 'day' ? day : `${day} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** 只读单元格。两条纪律:
 *  ① **绝不分发给自定义注册类型**(PropCellProps 没有 readOnly 字段,老插件照样会写)—— 零信任,这里自己渲;
 *  ② 值只从 cells 取,富文本(头像/双行/色调/状态点/动作按钮)一律从 cellMeta 叠 —— cells 只放参与排序的原始值。 */
function ReadOnlyCell({ row, col, env, meta, pagePath }: {
  row: DbRow
  col: DbColumn
  env: CellEnv
  meta?: CellMeta
  pagePath: string
}) {
  const { t } = useI18n()
  const ps = useScopedPageStore()
  const mdCol = useContext(MarkdownTitleColCtx)
  // 动作列:不渲值,渲原生 <button> —— 宿主挂在祖先上的委托监听照常收得到。
  // 刻意**不** stopPropagation:开行那侧自己按 closest('button,a,input,…') 忽略。
  if (col.id === ACTIONS_COL_ID) {
    return (
      <span className="amx-db-rocell amx-db-roactions">
        {(meta?.actions ?? []).map((a, i) => (
          <button
            key={`${a.act}#${i}`}
            {...(a.attrs ?? {})}
            type="button"
            className="amx-db-actbtn"
            data-act={a.act}
            data-tone={a.tone}
            disabled={a.disabled}
            title={a.title}
          >
            {a.label}
          </button>
        ))}
      </span>
    )
  }
  const base = resolveBaseType(col.type)
  const raw = row.cells[col.id]
  const v = coerceForDisplay(raw, base)
  const kept = leftoverOf(raw, col)
  const blank = kept === null ? <span className="amx-db-blank">{t('dbembed.blank')}</span> : <LeftoverText text={kept} type={t(colMeta(col.type).labelKey)} />
  // from = 选项所在的列:select / 多选按自选颜色或选项顺序取色(chipClass);关联行标题没有选项列,按文字哈希取色。
  const chips = (arr: string[], from?: DbColumn): ReactNode => arr.map((x) => <span key={x} className={`amx-db-chip ${chipClass(x, from?.options, from?.optionColors)}`}>{x}</span>)

  const body = ((): ReactNode => {
    // select 芯片:meta.text 只换文案(option 的 label),不换形态 —— 放在下面那条短路之前,否则「显示 label」把芯片压成裸文本。
    // 宿主声明了 option 颜色(meta.tone)就按语义色取芯片底色,别按 label 哈希 —— 「失败」落到绿芯片是真事故。
    if (base === 'select') {
      const label = meta?.text !== undefined ? String(meta.text) : (v as string)
      if (!label) return blank
      if (meta?.tone) return <span className={`amx-db-chip amx-db-chip--${meta.tone}`}>{label}</span>
      // 取色按存的选项值(meta.text 只换文案),换了显示名颜色不跟着变。
      return <span className={`amx-db-chip ${chipClass((v as string) || label, col.options, col.optionColors)}`}>{label}</span>
    }
    // meta.text 压过一切:复合格(cell 里放的是排序键)的显示只能由宿主给。
    if (meta?.text !== undefined) return String(meta.text)
    if (col.type === 'rowlink' || isLinksProjection(col)) {
      const tgt = env.targetOf(col)
      const ids = rowLinkIds(raw)
      // ponytail: 只读态只渲芯片、不给选择器/↗ —— 换目标行是编辑动作。
      return ids.length ? chips(ids.map((id) => { const hit = tgt?.db.rows.find((x) => x.id === id); return hit ? linkLabel(tgt!.db, hit, col.titleCol) : id })) : blank
    }
    if (col.type === 'file') {
      // ponytail: 只读态渲文件名,不给上传/移除/缩略图点击(内存源根本没有磁盘锚可解析)。
      const refs = fileRefs(raw)
      return refs.length ? refs.map((r, i) => <span className="amx-db-rofile" key={`${r}#${i}`}>{r.replace(/\\/g, '/').split('/').pop() || r}</span>) : blank
    }
    if (isComputed(col.type)) {
      return computedText(raw, col) || blank
    }
    // ⚠️ checkbox 给了 checked 就必须给 onChange:`readOnly` 只对文本框消警,勾选框照样每次渲染都往控制台
    //    刷一条 React 警告(插件面板里 = check:extendview 的「零 console 错误」直接红)。空 onChange 是正解,
    //    defaultChecked 不行 —— props 换新数据时同 key 的行会显示陈旧勾选。
    if (base === 'checkbox') return <><input className="amx-db-checkbox" type="checkbox" checked={v === true} disabled onChange={() => undefined} />{kept !== null && blank}</>
    // 只读数字:列没配数字格式就按本地千分位分组(与 panel-lib 回落路径的 num() 同口径);配了格式照 formatNumber。
    if (base === 'number') {
      if (v === null) return blank
      const plain = col.precision == null && !col.unitPrefix && !col.unitSuffix
      return plain && typeof v === 'number' ? v.toLocaleString() : formatNumber(v as number, col)
    }
    if (base === 'multiselect') return (v as string[]).length ? chips(v as string[], col) : blank
    if (base === 'date') {
      if (meta?.format) return fmtMetaDate(raw, meta.format) || blank
      if (col.type === 'calendarDate') return fmtCalDateL(parseCalDate(typeof raw === 'string' ? raw : '')) || blank
      return (v as string) || blank
    }
    if (base === 'url') {
      const href = meta?.href ?? (v as string)
      if (!href) return blank
      return /^https?:\/\//i.test(href)
        ? <a className="amx-db-url" href={href} target="_blank" rel="noreferrer" title={href}>{(v as string) || href}</a>
        : <span className="amx-db-urltext">{(v as string) || href}</span>
    }
    const sV = v as string
    // text:富文本展示照留(链接可点),只是没有编辑入口。
    if (col.id === mdCol && sV) return <span className="amx-db-richtext">{inlineMdSegments(sV, (r, nt) => openCellLink(ps, pagePath, r, nt))}</span>
    if (CELL_WIKI_RE.test(sV)) return <span className="amx-db-richtext">{wikiSegments(sV, (r, nt) => openCellLink(ps, pagePath, r, nt))}</span>
    return sV || blank
  })()

  const avatar = meta?.avatar
  // data-hook 留给 img / 字母面那对探针;其余 attrs(如懒加载的 data-avatar)一律落在**恒可见的外壳**上 ——
  // 落在 hidden 的 img 上 IntersectionObserver 永远不相交,懒加载头像一张都不会来。
  const { 'data-hook': fbHook, ...avatarAttrs } = (avatar?.attrs ?? {}) as Record<string, string>
  return (
    <span
      className={`amx-db-rocell${meta?.tone ? ` amx-db-tone-${meta.tone}` : ''}${meta?.mono ? ' amx-db-romono' : ''}`}
      title={meta?.title}
    >
      {avatar && (
        <span className="amx-db-avatar" {...avatarAttrs}>
          {/* img 与字母回落成对渲染、互为 hidden:onError 一到就换面(宿主的 data-hook 探针两侧都在 DOM 里)。 */}
          <img
            src={avatar.src ?? ''}
            alt=""
            hidden={!avatar.src}
            loading="lazy"
            {...(fbHook ? { 'data-hook': fbHook } : {})}
            onError={(e) => {
              const img = e.currentTarget
              img.hidden = true
              const fb = img.nextElementSibling as HTMLElement | null
              if (fb) fb.hidden = false
            }}
          />
          <span className="amx-db-avatar-fb" hidden={!!avatar.src} {...(fbHook ? { 'data-hook': `${fbHook}-fb` } : {})}>
            {avatar.letter ?? ''}
          </span>
        </span>
      )}
      <span className="amx-db-rotext">
        <span className="amx-db-roprimary">
          {meta?.dot && <span className={`amx-db-dot amx-db-dot--${meta.dot}`} aria-hidden />}
          {body}
        </span>
        {meta?.sub && <span className="amx-db-rosub">{meta.sub}</span>}
      </span>
    </span>
  )
}

/** 关联表单元格:cell 存目标 .db 的行 id(单选 string / 多选 string[]);每个 id 一枚 chip 显示目标行标题,
 *  点开选择器换行(多选 = 切换、不关弹层),↗ 打开目标表。
 *  ⚠️ 数组值必须先归一再渲染 —— 旧版按 `typeof === 'string'` 判,数组会落到「空」:数据在盘上、界面说空。 */
function RowLinkCell({ row, col, env, setCell }: {
  row: DbRow
  col: DbColumn
  env: CellEnv
  setCell: (rowId: string, colId: string, v: CellValue | undefined) => void
}) {
  const { t } = useI18n()
  const trigger = useRef<HTMLElement | null>(null)
  const closePicker = (): void => {
    setPos(null)
    requestAnimationFrame(() => { if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true }) })
  }
  const [pos, setPos] = useState<{ x: number; y: number; anchorTop: number } | null>(null)
  const tgt = env.targetOf(col)
  if (!col.refDb) return <span className="amx-db-blank" title={t('dbembed.pickTargetDb')}>{t('dbembed.noTargetDb')}</span>
  const ids = rowLinkIds(row.cells[col.id])
  const open = (e: ReactMouseEvent): void => {
    trigger.current = e.currentTarget as HTMLElement
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setPos({ x: r.left, y: r.bottom + 4, anchorTop: r.top })
  }
  /** 多选切换:读回当前数组、增删该 id,**造新数组**写回(dbAggregateStore 复制/恢复行是浅拷贝 cells,
   *  原地 push/splice 会连带改到副本行);空了写 undefined(删键)。 */
  const toggle = (id: string): void => {
    const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]
    setCell(row.id, col.id, next.length ? next : undefined)
  }
  return (
    <>
      <div className="amx-db-urlcell">
        <button className="amx-db-cellbtn" onClick={open} title={tgt ? t('dbembed.relateRows', { name: tgt.db.name }) : t('dbembed.targetLoading')}>
          {ids.length === 0 ? <span className="amx-db-blank">{t('dbembed.blank')}</span>
            : ids.map((id) => {
              const hit = tgt ? tgt.db.rows.find((r) => r.id === id) : null
              const label = hit && tgt ? linkLabel(tgt.db, hit, col.titleCol) : ''
              return hit
                ? <span key={id} className={`amx-db-chip ${chipClass(label)}`}>{label}</span>
                : <span key={id} className="amx-db-blank">{tgt ? t('dbembed.lost') : '…'}</span>
            })}
        </button>
        <button className="amx-db-edit" onClick={(e) => openDb(col.refDb!, newTabOf(e))} title={t('dbembed.openTargetDb')} aria-label="open target db">↗</button>
      </div>
      {pos && tgt && (
        <RowLinkPicker
          x={pos.x}
          y={pos.y}
          anchorTop={pos.anchorTop}
          target={tgt.db}
          multi={!!col.multiple}
          titleCol={col.titleCol}
          refFilter={col.refFilter}
          refFilterMode={col.refFilterMode}
          selected={ids}
          onClose={closePicker}
          onPick={(id) => {
            if (col.multiple) {
              if (id === null) { setCell(row.id, col.id, undefined); closePicker() } // 清空关联
              else toggle(id)
              return
            }
            setCell(row.id, col.id, id ?? undefined)
            closePicker()
          }}
        />
      )}
    </>
  )
}

/** 投影列单元格(真双向关联的反向侧):值 = 目标表里 backCol 指回本行的行 id 数组(compRows 物化,磁盘无 cell),
 *  每个 id 一枚 chip(文案走目标表 titleCol,与关联表 cell 同一套 linkLabel);点开选择器列**目标表**的行(候选可用本列 refFilter 限定),
 *  永远是多选切换 —— 多个目标行都可以指回本行,backCol 单值时 add = 把那一行的关联覆盖成本行(backlink.ts 口径)。
 *  写口:env.backLinkEdit(对目标表一次 mutate);「清空关联」走 setCell(undefined) → 专用写口全摘。配置半残 → 提示不渲 chip。 */
function BackLinkCell({ row, col, env, setCell }: {
  row: DbRow
  col: DbColumn
  env: CellEnv
  setCell: (rowId: string, colId: string, v: CellValue | undefined) => void
}) {
  const { t } = useI18n()
  const trigger = useRef<HTMLElement | null>(null)
  const closePicker = (): void => {
    setPos(null)
    requestAnimationFrame(() => { if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true }) })
  }
  const [pos, setPos] = useState<{ x: number; y: number; anchorTop: number } | null>(null)
  const issue = env.projectionIssue(col)
  if (issue) return <span className="amx-db-blank" title={issue}>{t('dbembed.projectionPending')}</span>
  const tgt = env.targetOf(col)
  const ids = rowLinkIds(row.cells[col.id])
  const open = (e: ReactMouseEvent): void => {
    trigger.current = e.currentTarget as HTMLElement
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setPos({ x: r.left, y: r.bottom + 4, anchorTop: r.top })
  }
  return (
    <>
      <div className="amx-db-urlcell" data-backlink>
        <button className="amx-db-cellbtn" onClick={open} title={tgt ? t('dbembed.backRows', { name: tgt.db.name }) : t('dbembed.targetLoading')}>
          {ids.length === 0 ? <span className="amx-db-blank">{t('dbembed.blank')}</span>
            : ids.map((id) => {
              const hit = tgt ? tgt.db.rows.find((r) => r.id === id) : null
              const label = hit && tgt ? linkLabel(tgt.db, hit, col.titleCol) : ''
              return hit
                ? <span key={id} className={`amx-db-chip ${chipClass(label)}`}>{label}</span>
                : <span key={id} className="amx-db-blank">{tgt ? t('dbembed.lost') : '…'}</span>
            })}
        </button>
        <button className="amx-db-edit" onClick={(e) => openDb(col.refDb!, newTabOf(e))} title={t('dbembed.openTargetDb')} aria-label="open target db">↗</button>
      </div>
      {pos && tgt && (
        <RowLinkPicker
          x={pos.x}
          y={pos.y}
          anchorTop={pos.anchorTop}
          target={tgt.db}
          multi
          titleCol={col.titleCol}
          refFilter={col.refFilter}
          refFilterMode={col.refFilterMode}
          selected={ids}
          onClose={closePicker}
          onPick={(id) => {
            if (id === null) { setCell(row.id, col.id, undefined); closePicker(); return } // 清空:全部目标行不再指回本行
            env.backLinkEdit(col, row.id, id, !ids.includes(id)) // 切换一行:对侧表一次 mutate,不关弹层
          }}
        />
      )}
    </>
  )
}

/** 目标表行选择器:先按列的 refFilter 限定候选(对目标表**磁盘行**筛,算子与视图筛选同一套),再按芯片文案模糊搜索
 *  (与 RelationPicker 同观感,但目标是行不是笔记)。已选但被 refFilter 剔掉的行不在列表里(chip 仍显示,清空走「清空关联」)。
 *  multi = 多选模式:已选项置顶并打勾,点击/Enter 只切换、不关弹层(关闭交给点外/Esc);单选保持原样。 */
function RowLinkPicker({ x, y, anchorTop, target, multi, titleCol, refFilter, refFilterMode, selected, onPick, onClose }: {
  x: number
  y: number
  anchorTop?: number
  target: DbFile
  multi?: boolean
  /** 芯片显示列 / 候选限定(都来自 rowlink 列配置;缺 = 首列 / 全部行)。 */
  titleCol?: string
  refFilter?: DbViewFilter[]
  refFilterMode?: string
  /** 当前已选的行 id(多选打勾用;单选也可传,标出当前行)。 */
  selected?: string[]
  onPick: (rowId: string | null) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const [q, setQ] = useState('')
  const sel = new Set(selected ?? [])
  // 无搜索词时已选项置顶再截 12:否则多选下已选但不在前 12 的行看不见、也取消不了。
  // 有搜索词就不置顶 —— Enter 取 items[0],置顶会让「搜到的第一个匹配」变成已选项、一回车反而把它取消。
  const needle = q.trim().toLowerCase()
  const items = applyFilters(target.rows, refFilter, kindOfIn(target.columns), refFilterMode)
    .map((r) => ({ id: r.id, title: linkLabel(target, r, titleCol), on: sel.has(r.id) }))
    .filter((it) => !needle || it.title.toLowerCase().includes(needle))
    .sort((a, b) => (needle ? 0 : Number(b.on) - Number(a.on)))
    .slice(0, 12)
  return (
    <PopLayer>
    <div className="amx-db-popwrap" onMouseDown={onClose} onKeyDown={(e) => {
      if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); onClose() }
    }}>
      <OverlayAt className="amx-db-pop" x={x} y={y} anchorTop={anchorTop} onMouseDown={(e) => e.stopPropagation()}>
        <input
          className="amx-db-pop-input"
          autoFocus
          placeholder={t('dbembed.searchRowsPlaceholder')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter' && items[0]) { e.preventDefault(); e.stopPropagation(); onPick(items[0].id) }
          }}
        />
        <div className="amx-db-pop-list">
          {items.map((it) => (
            <button key={it.id} className="amx-db-opt" aria-pressed={multi ? it.on : undefined} onClick={() => onPick(it.id)}>
              {it.title}
              {it.on && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
            </button>
          ))}
          {items.length === 0 && <div className="amx-db-blank">{t('dbembed.noMatchingRows')}</div>}
        </div>
        <button className="amx-db-opt amx-db-opt-clear" onClick={() => onPick(null)}>{dbIcon('clear')}{t('dbembed.clearRelation')}</button>
      </OverlayAt>
    </div>
    </PopLayer>
  )
}

/** 附件单元格:cell 存相对 .db 的路径(saveAsset 落它旁边的 .amadeus/)或 http(s) URL。
 *  图片扩展名给缩略图,其余给文件名按钮(系统默认程序打开);✕ 只清引用不删文件。 */
function FileCell({ row, col, env, setCell }: {
  row: DbRow
  col: DbColumn
  env: CellEnv
  setCell: (rowId: string, colId: string, v: CellValue | undefined) => void
}) {
  const { t } = useI18n()
  // 多附件:cell 是 `string`(旧单值)或 `string[]`,读端两形态都认(纯逻辑 shared/db/fileCell.ts)。
  // 旧单值不迁移:只有用户再次编辑这一格才升格成数组。
  const refs = fileRefs(row.cells[col.id])
  // 在传的附件:选完立刻出一枚芯片(图片带本地预览)+ 小环;失败的芯片变红,给重试 / 不传了(附件上传进度方案 r2)。
  const [pend, setPend] = useState<PendingFile[]>([])
  const rowRef = useRef(row)
  rowRef.current = row
  const pendRef = useRef(pend)
  pendRef.current = pend
  // 格子卸载:还挂着的(和之后才失败的)失败项没人点得到了,放弃它们,好让同一批里传成功的照样写进格子
  useEffect(() => () => abandonFailures(pendRef.current.map((p) => p.id)), [])
  const up = (files: File[]): void => {
    const items = files.map((f): PendingFile => {
      const item: PendingFile = { id: '', name: f.name, preview: IMG_EXT_RE.test(f.name) ? URL.createObjectURL(f) : null, rel: null }
      item.id = startUpload(f.name, f.size, async ({ stage, progress }) => {
        stage('uploading')
        const bytes = new Uint8Array(await f.arrayBuffer())
        item.rel = await oneSaveAtATime(() => amadeus.saveAsset(env.dbPath, f.name, bytes, (sent, total) => progress(total > 0 ? (sent / total) * f.size : null)))
      })
      return item
    })
    setPend((p) => [...p, ...items])
    // ⚠️ 全部落定再写一次:逐个 setCell 会各自读到同一份陈旧 row.cells,最后只剩一个附件。
    onBatchSettled(items.map((i) => i.id), (done) => {
      const rels = items.filter((i) => done.includes(i.id) && i.rel).map((i) => i.rel!)
      if (rels.length) setCell(rowRef.current.id, col.id, addFileRefs(rowRef.current.cells[col.id], rels))
      for (const i of items) if (i.preview) URL.revokeObjectURL(i.preview)
      setPend((p) => p.filter((x) => !items.includes(x)))
    })
  }
  const pick = (e: ReactChangeEvent<HTMLInputElement>): void => {
    const files = [...(e.target.files ?? [])]
    if (files.length) up(files)
    e.target.value = ''
  }
  const addBtn = (label: string): ReactNode => (
    env.readOnly ? null : (
    <label className={label ? 'amx-db-cellbtn amx-db-fileadd' : 'amx-db-filemore'} title={label ? t('dbembed.uploadAttachment') : t('dbembed.appendAttachment')}>
      {label ? <><Paperclip size={13} /> {label}</> : '＋'}
      <input type="file" hidden multiple onChange={pick} />
    </label>
    )
  )
  if (!refs.length && !pend.length) return addBtn(t('dbembed.type.file'))
  const openFile = (ref: string): void => {
    if (/^https?:\/\//i.test(ref)) window.open(ref, '_blank', 'noreferrer')
    else void amadeus.openAttachment(env.dbPath, ref)
  }
  return (
    <div className="amx-db-urlcell amx-db-files">
      {refs.map((ref, i) => {
        const base = ref.replace(/\\/g, '/').split('/').pop() || ref
        return (
          <span className="amx-db-file" key={`${ref}#${i}`}>
            {IMG_EXT_RE.test(ref.split('?')[0]) ? (
              <img className="amx-db-filethumb" src={fileSrc(env.dbPath, ref)} alt={base} title={base} onClick={() => openFile(ref)} loading="lazy" />
            ) : (
              <button className="amx-db-wikilink" onClick={() => openFile(ref)} title={ref}><Paperclip size={12} /> {base}</button>
            )}
            {/* 删到空写 undefined(删键),不是空数组:见 shared/db/fileCell.ts 的口径说明 */}
            {!env.readOnly && <button className="amx-db-edit" onClick={() => setCell(row.id, col.id, removeFileAt(row.cells[col.id], i))} title={t('dbembed.removeAttachment')} aria-label="clear file">✕</button>}
          </span>
        )
      })}
      {pend.map((p) => <PendingFileChip key={p.id} file={p} />)}
      {addBtn('')}
    </div>
  )
}

interface PendingFile { id: string; name: string; preview: string | null; rel: string | null }

/** 在传的那枚附件芯片:外形同已有的(缩略图 / 文件名),后面一颗小环;失败的变红,给重试 / 不传了。 */
function PendingFileChip({ file }: { file: PendingFile }) {
  const { t } = useI18n()
  const e = useUploads((all) => all[file.id])
  if (!e) return null
  const failed = e.phase === 'failed'
  return (
    <span className={`amx-db-file amx-db-file--up${failed ? ' is-failed' : ''}`} role="status" title={failed ? e.error : file.name}>
      {file.preview
        ? <img className="amx-db-filethumb" src={file.preview} alt={file.name} />
        : <span className="amx-db-wikilink"><Paperclip size={12} /> {file.name}</span>}
      {failed ? (
        <>
          <button className="amx-db-edit" onClick={() => retryUpload(file.id)} title={t('dbembed.retryUpload')} aria-label={t('dbembed.retryUpload')}><RotateCw size={11} /></button>
          <button className="amx-db-edit" onClick={() => forgetUpload(file.id)} title={t('dbembed.dropUpload')} aria-label={t('dbembed.dropUpload')}>✕</button>
        </>
      ) : uploadBusy(e) && <UploadRing value={uploadFraction(e)} size={12} />}
    </span>
  )
}

// ── 弹层(fixed;点外关闭) ────────────────────────────────────────────────────

/** pickOnce:点一下就选好并关掉的单选格。双击它时第一下打开弹层,第二下落在遮罩上,不能又把它关了。 */
function PopShell({ x, y, anchorTop, prefer, alignEnd, pickOnce, onClose, children }: { x: number; y: number; anchorTop?: number; prefer?: 'above'; alignEnd?: boolean; pickOnce?: boolean; onClose: () => void; children: ReactNode }) {
  const shell = useRef<HTMLDivElement>(null)
  const trigger = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null)
  useEffect(() => () => {
    const target = trigger.current?.closest<HTMLElement>('[data-db-cell]') ?? trigger.current
    if (target?.isConnected) target.focus({ preventScroll: true })
  }, [])
  // 从表格里打开的菜单要把焦点拿过来:焦点还留在选中的格子上,Esc 和 Tab 就到不了这里
  useEffect(() => { if ((document.activeElement as HTMLElement | null)?.dataset.gridInput !== undefined) shell.current?.focus({ preventScroll: true }) }, [])
  // 关闭前先 blur 聚焦元素:React 同步卸载会赶在浏览器焦点转移前,被卸载的 input 不派发 blur,
  // ColMenu 重命名这类「onBlur 提交」的草稿会静默丢失——手动 blur 让 focusout 在卸载前发出。
  const close = (): void => {
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    onClose()
  }
  return (
    <PopLayer>
      <div ref={shell} tabIndex={-1} className="amx-db-popwrap" onMouseDown={(event) => { if (!pickOnce || event.detail < 2) close() }} onKeyDown={(event) => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.defaultPrevented) return
        if (event.key === 'Escape') { event.preventDefault(); close() }
        if (event.key === 'Tab') {
          const cell = trigger.current?.closest<HTMLElement>('[data-db-cell]') ?? cellOfGridInput(trigger.current)
          if (cell) {
            event.preventDefault()
            const next = gridDestination(cell, event.shiftKey ? 'previous' : 'next')
            close()
            requestAnimationFrame(() => focusGridCell(next, !inSelectGrid(next)))
          } else {
            // 整行、整列的菜单没有「下一格」,Tab 就在菜单里转
            const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input, select, textarea, a[href]')], last = event.shiftKey ? items[0] : items[items.length - 1]
            if (items.length && (document.activeElement === last || document.activeElement === event.currentTarget)) { event.preventDefault(); (event.shiftKey ? items[items.length - 1] : items[0]).focus() }
          }
        }
      }}>
        <OverlayAt className="amx-db-pop" alignEnd={alignEnd} x={x} y={y} anchorTop={anchorTop} prefer={prefer} onMouseDown={(e) => e.stopPropagation()}>
          {children}
        </OverlayAt>
      </div>
    </PopLayer>
  )
}

function ColMenu({
  col,
  sort,
  onSort,
  onRename,
  onSetType,
  rows,
  canSplit,
  onDelete,
  naming: startNaming,
  onDone,
  onInsert,
  onCopy,
  frozen,
  onFreeze,
  inRecord,
  hidden,
  onToggleHidden,
  locked,
  onMove,
  canMoveLeft,
  canMoveRight,
  columns,
  dbPath,
  dbFiles,
  targetColsOf,
  targetDbOf,
  onPatchCol,
  readOnly,
}: {
  col: DbColumn
  sort: 'asc' | 'desc' | null
  onSort: (dir: 'asc' | 'desc' | null) => void
  onRename: (name: string) => void
  onSetType: (t: string, opts?: ConvertOptions) => void
  rows: DbRow[]
  /** 换多选时能不能拆开格子里的字。 */
  canSplit: boolean
  onDelete: () => void
  /** 刚加的列:只问名字和类型。 */
  naming?: boolean
  /** 名字定了,收起菜单。 */
  onDone: () => void
  onInsert: (side: 'left' | 'right') => void
  /** 缺 = 不给复制。 */
  onCopy?: () => void
  frozen: boolean
  /** 缺 = 这个视图冻不了列。 */
  onFreeze?: () => void
  /** 从记录页的属性名打开:没有表头可参照,排序、挪位置、插入这些收掉。 */
  inRecord?: boolean
  hidden: boolean
  onToggleHidden: () => void
  /** 首列(Name)身份列:锁定类型 + 禁删 + 位置固定。 */
  locked: boolean
  /** 列序左右挪一格(拖拽之外的入口:触屏拖不动,键盘也够得着)。 */
  onMove: (dir: -1 | 1) => void
  canMoveLeft: boolean
  canMoveRight: boolean
  /** 本表全列(lookup 选关联列用)。 */
  columns: DbColumn[]
  /** 本表路径(反向引用时标出目标表里「指回本表」的关联列)。 */
  dbPath: string
  /** 库里其他 .db(rowlink / 反向引用选目标表用;vault 相对路径)。 */
  dbFiles: string[]
  /** 目标表列清单(lookup 选目标列用;未加载完给空)。 */
  targetColsOf: (refDb: string) => DbColumn[]
  /** 目标库整份(rowlink 的芯片显示列 / 候选限定要目标表的列与行;未加载给 null)。 */
  targetDbOf: (refDb: string) => DbFile | null
  onPatchCol: (patch: Partial<DbColumn>) => void
  /** 只读表:只留排序区(改名/移动/类型/公式/关联/删除全砍)。 */
  readOnly?: boolean
}) {
  const { t } = useI18n()
  const [typesOpen, setTypesOpen] = useState(false)
  /** 选了公式、关联这些还要接着配置的类型,就换成完整的菜单。 */
  const [naming, setNaming] = useState(!!startNaming)
  const chooseType = (ty: string, opts?: ConvertOptions): void => { onSetType(ty, opts); if (!isValueType(ty)) setNaming(false) }
  /** 选了哪个类型、正在看换过去是什么样。 */
  const [look, setLook] = useState<string | null>(null)
  const [aggsOpen, setAggsOpen] = useState(false)
  const aggTrigger = useRef<HTMLButtonElement>(null)
  const closeAggs = (): void => {
    setAggsOpen(false)
    requestAnimationFrame(() => aggTrigger.current?.focus())
  }
  // Keep the unfinished lookup direction when visiting the type submenu and returning.
  const [lookupBack, setLookupBack] = useState(() => isBackLookup(col) || (!!col.refDb && !col.lookupRel))
  const typeTrigger = useRef<HTMLButtonElement>(null)
  const typeBack = useRef<HTMLButtonElement>(null)
  const closeTypes = (): void => {
    setTypesOpen(false)
    requestAnimationFrame(() => typeTrigger.current?.focus())
  }
  useEffect(() => { if (typesOpen && look === null) typeBack.current?.focus() }, [typesOpen, look])
  if (look !== null && !readOnly && !locked) return <TypeChange key={look} col={col} type={look} label={t(colMeta(look).labelKey)} rows={rows} split={canSplit}
    chip={(label, options) => chipClass(label, options, col.optionColors)} onBack={() => setLook(null)}
    onApply={(opts) => { chooseType(look, opts); setLook(null); closeTypes() }} />
  if (typesOpen && !readOnly && !locked) return <div className="amx-db-type-menu" onKeyDown={(event) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeTypes() }
  }}>
    <button ref={typeBack} className="amx-db-opt amx-db-menu-back" onClick={closeTypes}>
      {dbIcon('moveLeft')}{t('dbembed.backToProperty')}
    </button>
    <div className="amx-db-pop-list">
      {[...COLUMN_TYPES, ...EXTRA_TYPES, ...allPropertyTypes().map((p) => p.type)].filter((ty) => ty !== 'date' && ty !== 'todo').map((ty) => (
        <button key={ty} className="amx-db-opt" aria-pressed={col.type === ty} onClick={() => { if (wantsLook(rows, col, ty, canSplit)) setLook(ty); else { chooseType(ty); closeTypes() } }}>
          <span className="amx-db-th-icon" aria-hidden>{colMeta(ty).icon}</span>{t(colMeta(ty).labelKey)}
          {col.type === ty && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
        </button>
      ))}
    </div>
  </div>
  if (aggsOpen && !readOnly) {
    const refDb = lookupBack ? col.refDb : columns.find((c) => c.id === col.lookupRel && c.type === 'rowlink')?.refDb
    const target = refDb ? targetColsOf(refDb).find((c) => c.id === col.lookupCol) : undefined
    const current = col.lookupAgg ?? 'first'
    return <div className="amx-db-type-menu" onKeyDown={(event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeAggs() }
    }}>
      <button autoFocus className="amx-db-opt amx-db-menu-back" onClick={closeAggs}>
        {dbIcon('moveLeft')}{t('dbembed.backToProperty')}
      </button>
      <div className="amx-db-pop-sec">{t('dbembed.aggSec')}</div>
      <div className="amx-db-pop-list" data-sec="agg">
        {lookupAggsFor(target, current).map((a) => (
          <button key={a} className="amx-db-opt" data-agg={a} aria-pressed={current === a} onClick={() => { onPatchCol({ lookupAgg: a === 'first' ? undefined : a }); closeAggs() }}>
            {aggLabel(a, t)}
            {current === a && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
          </button>
        ))}
      </div>
    </div>
  }
  return (
    <>
      {!readOnly && (
      <input
        className="amx-db-pop-input"
        autoFocus
        aria-label={t('dbcol.name')} placeholder={t('dbcol.name')}
        onFocus={naming ? (e) => e.target.select() : undefined}
        defaultValue={col.name}
        onBlur={(e) => { const n = e.target.value.trim(); if (n && n !== col.name) onRename(n) }}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) { (e.target as HTMLInputElement).blur(); if (naming) onDone() } }}
      />
      )}
      {naming && !readOnly ? <>
        <div className="amx-db-pop-sec">{t('dbcol.type')}</div>
        <div className="amx-db-pop-list">
          {[...new Set(['text', 'number', 'select', 'multiselect', 'calendarDate', col.type])].map((ty) => <button key={ty} type="button" className="amx-db-opt" aria-pressed={col.type === ty} onClick={() => { if (ty === col.type) return; if (wantsLook(rows, col, ty, canSplit)) { setTypesOpen(true); setLook(ty) } else chooseType(ty) }}>
            <span className="amx-db-th-icon" aria-hidden>{colMeta(ty).icon}</span>{t(colMeta(ty).labelKey)}
            {col.type === ty && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
          </button>)}
          <button ref={typeTrigger} type="button" className="amx-db-opt" aria-expanded={typesOpen} onClick={() => setTypesOpen(true)}>
            {dbIcon('more')}{t('dbcol.moreTypes')}<span className="amx-db-opt-check">{dbIcon('submenu')}</span>
          </button>
        </div>
      </> : <>
      {!readOnly && !locked && <button ref={typeTrigger} className="amx-db-opt amx-db-type-trigger" aria-expanded={typesOpen} onClick={() => setTypesOpen(true)}>
        <span className="amx-db-th-icon" aria-hidden>{colMeta(col.type).icon}</span>{t('dbembed.changeType')}
        <span className="amx-db-opt-check">{dbIcon('submenu')}</span>
      </button>}
      {!inRecord && <>
      <div className="amx-db-pop-sec">{t('dbembed.sortSec')}</div>
      <div className="amx-db-pop-list">
        <button className="amx-db-opt" autoFocus={readOnly /* 没有列名框时焦点落在这里,按 Esc 才关得掉 */} onClick={() => onSort('asc')}>
          {dbIcon('sortAsc')}{t('dbembed.sortAsc')}{sort === 'asc' && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
        </button>
        <button className="amx-db-opt" onClick={() => onSort('desc')}>
          {dbIcon('sortDesc')}{t('dbembed.sortDesc')}{sort === 'desc' && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
        </button>
        {sort !== null && (
          <button className="amx-db-opt amx-db-opt-clear" onClick={() => onSort(null)}>{dbIcon('clear')}{t('dbembed.clearSort')}</button>
        )}
      </div>
      </>}
      {readOnly ? null : (
        <ColMenuConfig
          col={col} locked={locked} onRename={onRename} onDelete={onDelete}
          back={lookupBack} setBack={setLookupBack} aggTrigger={aggTrigger} onOpenAggs={() => setAggsOpen(true)}
          onMove={onMove} canMoveLeft={canMoveLeft} canMoveRight={canMoveRight}
          columns={columns} dbPath={dbPath} dbFiles={dbFiles} targetColsOf={targetColsOf} targetDbOf={targetDbOf} onPatchCol={onPatchCol}
          onInsert={onInsert} onCopy={onCopy} frozen={frozen} onFreeze={onFreeze} inRecord={inRecord} hidden={hidden} onToggleHidden={onToggleHidden}
        />
      )}
      </>}
    </>
  )
}

/** ColMenu 的配置区(改名之外的一切:列序/公式/数字格式/关联/引用/类型/删除)。只读表整段不渲染。 */
function ColMenuConfig({ col, locked, onDelete, onMove, canMoveLeft, canMoveRight, columns, dbPath, dbFiles, targetColsOf, targetDbOf, onPatchCol, back, setBack, aggTrigger, onOpenAggs, onInsert, onCopy, frozen, onFreeze, inRecord, hidden, onToggleHidden }: {
  col: DbColumn
  locked?: boolean
  onRename: (name: string) => void
  onDelete: () => void
  onMove: (dir: -1 | 1) => void
  canMoveLeft: boolean
  canMoveRight: boolean
  columns: DbColumn[]
  dbPath: string
  dbFiles: string[]
  targetColsOf: (refDb: string) => DbColumn[]
  targetDbOf: (refDb: string) => DbFile | null
  onPatchCol: (patch: Partial<DbColumn>) => void
  back: boolean
  setBack: (back: boolean) => void
  aggTrigger: RefObject<HTMLButtonElement | null>
  onOpenAggs: () => void
  onInsert: (side: 'left' | 'right') => void
  onCopy?: () => void
  frozen: boolean
  onFreeze?: () => void
  inRecord?: boolean
  hidden: boolean
  onToggleHidden: () => void
}) {
  const { t } = useI18n()
  const relCols = columns.filter((c) => c.type === 'rowlink')
  // 引用列的正向/反向模式。isBackLookup 只认「配完了」的列(refDb+lookupBackCol 同在);半配置态(点了反向、
  // 还没选指回列)由 ColMenu 的 state 记住,切换类型子菜单再返回也不丢失。
  // 正向关联列**显式未选态**:不回落 relCols[0](回落只在菜单里装作选了、盘上没有 → 物化侧照样空)。
  const lookupRelCol = col.type === 'lookup' && !back ? relCols.find((c) => c.id === col.lookupRel) : undefined
  // 目标列不给嵌套 lookup(跨库链会引出环,物化侧也按 null 处理);公式列可选(读取时物化目标行)。
  const lookupTargetDb = back ? col.refDb : lookupRelCol?.refDb
  const lookupTargets = (lookupTargetDb ? targetColsOf(lookupTargetDb) : []).filter((c) => c.type !== 'lookup')
  const norm = normDbPath
  const backCols = (back && col.refDb ? targetColsOf(col.refDb) : [])
    .filter((c) => c.type === 'rowlink')
    .sort((a, b) => Number(!!b.refDb && norm(b.refDb) === norm(dbPath)) - Number(!!a.refDb && norm(a.refDb) === norm(dbPath)))
  /** 切模式:清掉另一模式的字段 + lookupCol,否则一列同时带 lookupRel 与 refDb+lookupBackCol,两边各解一半。 */
  const switchMode = (toBack: boolean): void => {
    if (toBack === back) return
    setBack(toBack)
    if (toBack) onPatchCol({ lookupRel: undefined, lookupCol: undefined })
    else onPatchCol({ refDb: undefined, lookupBackCol: undefined, lookupCol: undefined, lookupKind: undefined }) // 投影是反向模式专属,一起清
  }
  const isProj = col.lookupKind === 'links'
  return (
    <>
      {/* 列顺序(拖表头的等价入口:触屏拖不动、键盘也用得上;菜单不关,可以连点挪好几格) */}
      {inRecord ? !locked && <button className="amx-db-opt" data-act="hide" onClick={onToggleHidden}>{dbIcon(hidden ? 'visible' : 'hidden')}{t(hidden ? 'dbcol.show' : 'dbcol.hide')}</button> : <>
      <div className="amx-db-pop-sec">{locked ? t('dbembed.colOrderFixed') : t('dbembed.colOrder')}</div>
      {!locked && (
        <div className="amx-db-pop-list amx-db-pop-row">
          <button className="amx-db-opt" disabled={!canMoveLeft} onClick={() => onMove(-1)}>{dbIcon('moveLeft')}{t('dbembed.moveLeft')}</button>
          <button className="amx-db-opt" disabled={!canMoveRight} onClick={() => onMove(1)}>{dbIcon('moveRight')}{t('dbembed.moveRight')}</button>
        </div>
      )}
      <div className="amx-db-pop-list amx-db-col-ops">
        {!locked && <button className="amx-db-opt" data-act="insert-left" onClick={() => onInsert('left')}>{dbIcon('insertLeft')}{t('dbcol.insertLeft')}</button>}
        <button className="amx-db-opt" data-act="insert-right" onClick={() => onInsert('right')}>{dbIcon('insertRight')}{t('dbcol.insertRight')}</button>
        {onCopy && <button className="amx-db-opt" data-act="copy" onClick={onCopy}>{dbIcon('duplicate')}{t('dbcol.copy')}</button>}
        {onFreeze && <button className="amx-db-opt" data-act="freeze" onClick={onFreeze}>{dbIcon('pin')}{t(frozen ? 'dbcol.unfreeze' : 'dbcol.freeze')}</button>}
      </div>
      </>}
      {col.type === 'formula' && (
        <>
          <div className="amx-db-pop-sec" title={t('dbembed.formulaSecHint')}>{t('dbembed.formulaSec')}</div>
          <textarea
            className="amx-db-pop-input amx-db-formula-in"
            rows={3}
            defaultValue={col.formula ?? ''}
            placeholder={t('dbembed.formulaPlaceholder')}
            onBlur={(e) => { const v = e.target.value.trim(); if (v !== (col.formula ?? '')) onPatchCol({ formula: v || undefined }) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); (e.target as HTMLTextAreaElement).blur() } }}
          />
          <div className="amx-db-pop-sec">{t('dbembed.formulaHelp')}</div>
        </>
      )}
      {/* 数字显示格式:number 列 + 结果可能是数字的计算列。**只改显示**,落盘恒是原始数字。 */}
      {(col.type === 'number' || col.type === 'formula' || col.type === 'lookup') && (
        <>
          <div className="amx-db-pop-sec">{t('dbembed.numFmtSec')}</div>
          <div className="amx-db-pop-list amx-db-numfmt-cfg">
            <label>
              <span>{t('dbembed.precision')}</span>
              <input
                type="number"
                className="amx-db-pop-input"
                min={PRECISION_MIN}
                max={PRECISION_MAX}
                placeholder={t('dbembed.precisionPlaceholder')}
                defaultValue={col.precision ?? ''}
                aria-label="precision"
                onBlur={(e) => {
                  const raw = e.target.value.trim()
                  // 空 = 不设小数位(跟随原值);非法/越界一律夹回,别把坏值写进盘(zod 会整份拒读)
                  const next = raw === '' ? undefined : Math.min(PRECISION_MAX, Math.max(PRECISION_MIN, Math.trunc(Number(raw))))
                  const safe = next !== undefined && Number.isFinite(next) ? next : undefined
                  if (safe !== col.precision) onPatchCol({ precision: safe })
                  e.target.value = safe === undefined ? '' : String(safe)
                }}
                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
              />
            </label>
            <label>
              <span>{t('dbembed.prefix')}</span>
              <input
                className="amx-db-pop-input"
                placeholder={t('dbembed.prefixPlaceholder')}
                defaultValue={col.unitPrefix ?? ''}
                aria-label="unit prefix"
                onBlur={(e) => { const v = e.target.value; if (v !== (col.unitPrefix ?? '')) onPatchCol({ unitPrefix: v || undefined }) }}
                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
              />
            </label>
            <label>
              <span>{t('dbembed.suffix')}</span>
              <input
                className="amx-db-pop-input"
                placeholder={t('dbembed.suffixPlaceholder')}
                defaultValue={col.unitSuffix ?? ''}
                aria-label="unit suffix"
                onBlur={(e) => { const v = e.target.value; if (v !== (col.unitSuffix ?? '')) onPatchCol({ unitSuffix: v || undefined }) }}
                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
              />
            </label>
          </div>
          <div className="amx-db-pop-sec">
            {hasNumberFormat(col) ? t('dbembed.numFmtSample', { sample: formatNumber(-1234.5, col) }) : t('dbembed.numFmtNone')}
          </div>
        </>
      )}
      {col.type === 'rowlink' && (
        <>
          <div className="amx-db-pop-sec" title={t('dbembed.relTargetSecHint')}>{t('dbembed.relTargetSec')}</div>
          <div className="amx-db-pop-list">
            {/* 「本表(自指)」置顶:dbFiles 刻意排掉了本表,没有这一项就**没有任何入口**能建出
                父任务/子任务那种自指关联列,视图菜单的「层级」也就永远无列可选(判据 rowLink.isSelfRefCol)。 */}
            <button className="amx-db-opt" title={t('dbembed.relSelfHint')} data-selfref onClick={() => onPatchCol({ refDb: dbPath })}>
              {t('dbembed.relSelf')}
              {col.refDb && normDbPath(col.refDb) === normDbPath(dbPath) && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
            </button>
            {dbFiles.map((f) => (
              <button key={f} className="amx-db-opt" onClick={() => onPatchCol({ refDb: f })}>
                {f.replace(/\.db$/i, '')}
                {col.refDb === f && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
              </button>
            ))}
            {dbFiles.length === 0 && <div className="amx-db-blank">{t('dbembed.noOtherDb')}</div>}
          </div>
          <div className="amx-db-pop-sec">{t('dbembed.multiSec')}</div>
          <div className="amx-db-pop-list">
            {/* 切回单选不动已有数组数据(只改后续编辑/筛选口径),避免破坏性塌值 */}
            <button className="amx-db-opt" title={t('dbembed.allowMultiHint')} role="switch" aria-checked={!!col.multiple} onClick={() => onPatchCol({ multiple: col.multiple ? undefined : true })}>
              {t('dbembed.allowMulti')}
              {col.multiple && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
            </button>
          </div>
          {col.refDb && (() => {
            const tdb = targetDbOf(col.refDb)
            if (!tdb) return <div className="amx-db-blank">{t('dbembed.targetLoading')}</div>
            // 计算列磁盘无值:既不能当芯片文案,也不能当候选限定的条件列(picker 筛的是目标表磁盘行)
            const tcols = tdb.columns.filter((c) => !isComputed(c.type))
            const eff = titleColOf(tdb, col.titleCol)?.id
            return (
              <>
                <div className="amx-db-pop-sec" title={t('dbembed.chipColSecHint')}>{t('dbembed.chipColSec')}</div>
                <div className="amx-db-pop-list" data-sec="titlecol">
                  {tcols.map((c) => (
                    <button key={c.id} className="amx-db-opt" aria-pressed={eff === c.id} onClick={() => onPatchCol({ titleCol: c.id })}>
                      <span className="amx-db-th-icon" aria-hidden>{colMeta(c.type).icon}</span>
                      {c.name}
                      {eff === c.id && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
                    </button>
                  ))}
                </div>
                <div className="amx-db-pop-sec" title={t('dbembed.refFilterSecHint')}>{t('dbembed.refFilterSec')}</div>
                <FilterRowsEditor
                  filters={col.refFilter ?? []}
                  mode={col.refFilterMode ?? 'and'}
                  columns={tcols}
                  kindOf={kindOfIn(tdb.columns)}
                  targetOf={(c) => { const d = c.type === 'rowlink' && c.refDb ? targetDbOf(c.refDb) : null; return d ? { path: c.refDb as string, db: d } : null }}
                  onChange={(f) => onPatchCol({ refFilter: f.length ? f : undefined })}
                  onMode={(mode) => onPatchCol({ refFilterMode: mode === 'or' ? 'or' : undefined })}
                />
              </>
            )
          })()}
        </>
      )}
      {col.type === 'lookup' && (
        <>
          {/* 双列行里标签得短,长句会折行、✓ 挤到中间(截图抓的) */}
          <div className="amx-db-pop-sec">{t('dbembed.lookupDirSec')}</div>
          <div className="amx-db-pop-list amx-db-pop-row">
            <button className="amx-db-opt" data-dim={back || undefined} onClick={() => switchMode(false)}>
              {t('dbembed.forward')}{!back && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
            </button>
            <button className="amx-db-opt" data-dim={!back || undefined} onClick={() => switchMode(true)}>
              {t('dbembed.backward')}{back && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
            </button>
          </div>
          {!back && (
            <>
              <div className="amx-db-pop-sec" title={t('dbembed.lookupRelSecHint')}>{t('dbembed.lookupRelSec')}</div>
              {/* 有 lookupRel 却解析不到关联列 = 休眠/悬空(原关联列被改了类型或删了):就算本表已没有关联列也要说明白,别只剩「先建一个关联表列」 */}
              {!lookupRelCol && (relCols.length > 0 || col.lookupRel) && (
                <div className="amx-db-blank" data-pending>{col.lookupRel ? t('dbembed.lookupPendingStale') : t('dbembed.lookupPending')}</div>
              )}
              <div className="amx-db-pop-list">
                {relCols.map((c) => (
                  <button key={c.id} className="amx-db-opt" onClick={() => onPatchCol({ lookupRel: c.id })}>
                    {c.name}
                    {lookupRelCol?.id === c.id && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
                  </button>
                ))}
                {relCols.length === 0 && <div className="amx-db-blank">{t('dbembed.needRelCol')}</div>}
              </div>
            </>
          )}
          {back && (
            <>
              <div className="amx-db-pop-sec" title={t('dbembed.backTargetSecHint')}>{t('dbembed.backTargetSec')}</div>
              <div className="amx-db-pop-list">
                {dbFiles.map((f) => (
                  <button key={f} className="amx-db-opt" onClick={() => onPatchCol({ refDb: f, lookupBackCol: undefined, lookupCol: undefined })}>
                    {f.replace(/\.db$/i, '')}
                    {col.refDb === f && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
                  </button>
                ))}
                {dbFiles.length === 0 && <div className="amx-db-blank">{t('dbembed.noOtherDb')}</div>}
              </div>
              {col.refDb && (
                <>
                  <div className="amx-db-pop-sec" title={t('dbembed.backColSecHint')}>{t('dbembed.backColSec')}</div>
                  <div className="amx-db-pop-list">
                    {backCols.map((c) => {
                      // 不指回本表的关联列**禁用**(不是灰显可点):选了它 rollup 永远空,还会被 check:rowlink 报成悬空
                      const ok = !!c.refDb && norm(c.refDb) === norm(dbPath)
                      return (
                        <button key={c.id} className="amx-db-opt" disabled={!ok} title={ok ? undefined : t('dbembed.backColBad')} onClick={() => onPatchCol({ lookupBackCol: c.id })}>
                          {c.name}
                          {ok && <span className="amx-db-relpath">{t('dbembed.backHere')}</span>}
                          {col.lookupBackCol === c.id && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
                        </button>
                      )
                    })}
                    {backCols.length === 0 && <div className="amx-db-blank">{t('dbembed.noBackCols')}</div>}
                  </div>
                  {col.lookupBackCol && (
                    <>
                      {/* 语义分工:投影列 = 关联本身(可编辑,真值只存目标表的关联列);普通引用 = 沿关联取值/聚合 */}
                      <div className="amx-db-pop-sec" title={t('dbembed.projSecHint')}>{t('dbembed.projSec')}</div>
                      <div className="amx-db-pop-list" data-sec="projection">
                        <button className="amx-db-opt" role="switch" aria-checked={isProj} onClick={() => onPatchCol({ lookupKind: isProj ? undefined : 'links' })}>
                          <span title={t('dbembed.projToggleHint')}>{t('dbembed.projToggle')}</span>
                          {isProj && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}
            </>
          )}
          {(lookupRelCol || (back && col.refDb && col.lookupBackCol && !isProj)) && (
            <>
              <div className="amx-db-pop-sec" title={t('dbembed.lookupColSecHint')}>{t('dbembed.lookupColSec')}</div>
              <div className="amx-db-pop-list">
                {lookupTargets.map((c) => (
                  <button key={c.id} className="amx-db-opt" onClick={() => onPatchCol(back ? { lookupCol: c.id } : { lookupRel: lookupRelCol!.id, lookupCol: c.id })}>
                    {c.name}
                    {col.lookupCol === c.id && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
                  </button>
                ))}
                {lookupTargets.length === 0 && <div className="amx-db-blank">{t('dbembed.targetNotReady')}</div>}
              </div>
              <div className="amx-db-pop-sec">{t('dbembed.aggSec')}</div>
              <div className="amx-db-pop-list">
                <button ref={aggTrigger} className="amx-db-opt" data-sec="agg-trigger" onClick={onOpenAggs}>
                  {aggLabel(col.lookupAgg ?? 'first', t)}
                  <span className="amx-db-opt-check">{dbIcon('submenu')}</span>
                </button>
              </div>
            </>
          )}
        </>
      )}
      {locked ? (
        <div className="amx-db-pop-sec">{t('dbembed.identityLocked')}</div>
      ) : (
        <>
          <button className="amx-db-opt amx-db-opt-danger" onClick={onDelete}>{dbIcon('delete')}{t('dbembed.deleteCol')}</button>
        </>
      )}
    </>
  )
}

/** 笔记视图数据来源文件夹选择:列出全库子文件夹(+ 整库顶层)。切换即并集导入其笔记的属性。 */
function FolderPopover({ current, onPick }: { current: string; onPick: (f: string) => void }) {
  const { t } = useI18n()
  const [folders, setFolders] = useState<string[] | null>(null)
  useEffect(() => {
    void amadeus.listFolders().then((f) => setFolders(['', ...f]))
  }, [])
  return (
    <>
      <div className="amx-db-pop-sec" title={t('dbembed.folderSecHint')}>{t('dbembed.folderSec')}</div>
      <div className="amx-db-pop-list">
        {folders === null && <div className="amx-db-blank">{t('dbembed.loadingShort')}</div>}
        {folders?.map((f) => (
          <button key={f || '__root'} className="amx-db-opt" onClick={() => onPick(f)}>
            <span className="amx-db-th-icon" aria-hidden><FolderIcon /></span> {f || t('dbembed.vaultRoot')}
            {f === current && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
          </button>
        ))}
      </div>
    </>
  )
}

// ── 多视图:选项弹层复用 / 视图菜单 / 行编辑器 / 卡片 / 看板 / 日历 / 画廊 ─────────────

/** select/multiselect 选项弹层连同取值/切换/新增语义:表格单元格与行编辑器两处共用。 */
function OptionsPop({ x, y, anchorTop, col, row, setCell, createOption, setOptionColor, tools, onClose }: {
  x: number
  y: number
  anchorTop?: number
  col: DbColumn
  row: DbRow
  setCell: (rowId: string, colId: string, v: CellValue | undefined) => void
  createOption: (colId: string, label: string) => void
  setOptionColor: (colId: string, label: string, color?: OptionColorName) => void
  tools: OptionTools
  onClose: () => void
}) {
  const multi = col.type === 'multiselect'
  return (
    <PopShell x={x} y={y} anchorTop={anchorTop} pickOnce={!multi} onClose={onClose}>
      <OptionMenu
        tools={tools}
        chip={chipClass}
        col={col}
        value={coerceForDisplay(row.cells[col.id], resolveBaseType(col.type))}
        multi={multi}
        onPick={(label) => {
          setCell(row.id, col.id, label === '' ? undefined : label)
          onClose()
        }}
        onToggle={(label) => {
          const cur = coerceForDisplay(row.cells[col.id], 'multiselect') as string[]
          const next = cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]
          setCell(row.id, col.id, next.length ? next : undefined)
        }}
        onColor={(label, color) => setOptionColor(col.id, label, color)}
        onCreate={(label) => {
          createOption(col.id, label)
          if (multi) {
            const cur = coerceForDisplay(row.cells[col.id], 'multiselect') as string[]
            if (!cur.includes(label)) setCell(row.id, col.id, [...cur, label])
          } else {
            setCell(row.id, col.id, label)
            onClose()
          }
        }}
      />
    </PopShell>
  )
}

const TILES_PER_ROW = 4 // 与 menuSurface.css 的 .amx-db-layouts 列数一致
/** 视图设置里的布局方格。左右键只在本行内走。 */
function LayoutTiles({ current, onPick }: { current: string; onPick: (type: DbViewType) => void }) {
  const { t } = useI18n()
  return (
    <div className="amx-db-layouts" role="group" aria-label={t('dbembed.changeLayout')} onKeyDown={(e) => {
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -TILES_PER_ROW, ArrowDown: TILES_PER_ROW }[e.key]
      if (!step) return
      e.preventDefault()
      const tiles = [...e.currentTarget.querySelectorAll<HTMLElement>('button')]
      const from = tiles.indexOf(e.target as HTMLElement), to = from + step
      if (Math.abs(step) === 1 && Math.floor(from / TILES_PER_ROW) !== Math.floor(to / TILES_PER_ROW)) return
      tiles[to]?.focus()
    }}>
      {LAYOUTS.map((type) => (
        <button key={type} data-layout={type} aria-pressed={current === type} onClick={() => onPick(type)}>
          {VIEW_META[type].icon}<span>{t(VIEW_META[type].labelKey)}</span>
        </button>
      ))}
    </div>
  )
}

/** 视图 tab 菜单:改名 + 按类型的配置(看板/表格分组列/日历日期列)+ 列显隐 + 多列排序 + 删除。 */
function ViewMenu({ view, columns, sorts, chartGroupCol, treeCols, onCycleSort, onClearSorts, onRename, onPatch, onPatchForm, onPickGroupBy, onPickDateCol, onToggleHidden, onToggleOwnCols, onOpenFilters, onPickLayout, onOpenGroups, onOpenFold, onAutoSizingChange, onOpenCalendar, calendarActive, readOnly, onDelete, onDuplicate }: {
  view: DbView
  columns: DbColumn[]
  sorts: Array<{ colId: string; dir: 'asc' | 'desc' }>
  /** chart:当前生效的分组列 id(含缺省自动挑的那个,解析单源 resolveChartGroupCol)。 */
  chartGroupCol?: string
  /** table 层级树可选的父列(自指关联列;判据单源 rowLink.treeColsOf)。 */
  treeCols?: DbColumn[]
  /** 点击列循环 升→降→移除(多列排序;新列追加末位)。 */
  onCycleSort: (colId: string) => void
  onClearSorts: () => void
  onRename: (name: string) => void
  onPatch: (patch: Partial<DbView>) => void
  /** 只改 form 里的几项:在写入那一刻的配置上合并,不盖掉别处刚改的题目。 */
  onPatchForm: (patch: Partial<DbViewForm>) => void
  onPickGroupBy: (colId: string) => void
  onPickDateCol: (colId: string) => void
  onToggleHidden: (colId: string) => void
  /** 「本视图独立列序/列宽」开关(开 = 拷全局序/宽进视图;关 = 清掉 order/widths)。 */
  /** 没给 = 这一档里每份视图本来就各有列序列宽,开关不出。 */
  onToggleOwnCols?: () => void
  onOpenFilters: () => void
  /** 没给 = 这个视图不能换布局。 */
  onPickLayout?: (type: DbViewType) => void
  onOpenGroups: () => void
  onOpenFold: () => void
  onAutoSizingChange: (enabled: boolean) => void
  onOpenCalendar: () => void
  calendarActive: boolean
  /** 只读表:砍改名 / 「本视图独立列序」/「加入日历」/ 删除;分组、隐藏列、排序、筛选照留(纯视图态)。 */
  readOnly?: boolean
  onDelete?: () => void
  onDuplicate: () => void
}) {
  const { t } = useI18n()
  // 换布局会顺带改缺省名;输入框不跟上的话,失焦时会把旧名字又提交回去。正在改、还没提交的字不动。
  const nameInput = useRef<HTMLInputElement>(null)
  const shownName = useRef(view.name)
  useEffect(() => {
    const input = nameInput.current
    if (input && input.value.trim() === shownName.current.trim()) input.value = view.name
    shownName.current = view.name
  }, [view.name])
  const selectCols = columns.filter((c) => resolveBaseType(c.type) === 'select')
  const dateCols = columns.filter(isDateish)
  const numberCols = columns.filter((c) => resolveBaseType(c.type) === 'number')
  // 有效选中 = 视图记的列仍存在则用之,否则回落首个可用列(与视图体的解析一致)。
  const effective = (want: string | undefined, cands: DbColumn[]): string | undefined =>
    want && cands.some((c) => c.id === want) ? want : cands[0]?.id
  const pickList = (cands: DbColumn[], picked: string | undefined, onPick: (id: string) => void, empty: string, disabled?: boolean): ReactNode => (
    <div className="amx-db-pop-list">
      {cands.map((c) => (
        <button key={c.id} className="amx-db-opt" disabled={disabled} data-dim={disabled || undefined} onClick={() => onPick(c.id)}>
          <span className="amx-db-th-icon" aria-hidden>{colMeta(c.type).icon}</span>
          {c.name}
          {picked === c.id && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
        </button>
      ))}
      {cands.length === 0 && <div className="amx-db-blank">{empty}</div>}
    </div>
  )
  return (
    <>
      {!readOnly && (
      <input
        className="amx-db-pop-input"
        autoFocus
        ref={nameInput}
        defaultValue={view.name}
        onBlur={(e) => { const n = e.target.value.trim(); if (n && n !== view.name) onRename(n) }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
      />
      )}
      {onPickLayout && <LayoutTiles current={view.type} onPick={onPickLayout} />}
      {view.type !== 'combined' && <>
      {['table', 'list'].includes(view.type) && <>
        <div className="amx-db-pop-sec">{t('dbembed.layout')}</div>
        <div className="amx-db-pop-list">
          <button className="amx-db-opt amx-db-autosize" aria-pressed={view.autoSize !== false}
            title={t(view.autoSize !== false ? 'dbembed.autoSizeOn' : 'dbembed.autoSizeOff')}
            onClick={() => onAutoSizingChange(view.autoSize === false)}>
            {dbIcon('columns')}{t('dbembed.autoSize')}
            {view.autoSize !== false && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
          </button>
          <button className="amx-db-opt amx-db-groupbtn" data-on={!!view.groupBy || undefined} aria-label={t('dbgroup.title')}
            onClick={onOpenGroups}>
            {dbIcon('columns')}{t('dbgroup.title')}<span className="amx-db-opt-check">{dbIcon('submenu')}</span>
          </button>
          <button className="amx-db-opt amx-db-foldbtn" data-on={!!(view.fold?.by?.length || view.fold?.timeCol) || undefined}
            aria-label={t('dbfold.title')} onClick={onOpenFold}>
            {dbIcon('fold')}{t('dbfold.title')}<span className="amx-db-opt-check">{dbIcon('submenu')}</span>
          </button>
        </div>
      </>}
      {view.type === 'kanban' && (
        <>
          <div className="amx-db-pop-sec">{t('dbembed.kanbanGroupSec')}</div>
          {pickList(selectCols, effective(view.groupBy, selectCols), onPickGroupBy, t('dbembed.noSelectCol'))}
        </>
      )}
      {!['kanban', 'calendar', 'gallery', 'chart', 'form', 'gantt'].includes(view.type) && (() => {
        const tCols = treeCols ?? []
        // 树优先于分组；GroupMenu 禁用分组选择并说明原因，保留 groupBy 供关闭层级后恢复。
        return (
          <>
            <div className="amx-db-pop-sec">{t('dbembed.treeSec')}</div>
            {pickList(tCols, view.treeCol, (id) => onPatch({ treeCol: id }), t('dbembed.noTreeCol'))}
            {view.treeCol && (
              <button className="amx-db-opt amx-db-opt-clear" onClick={() => onPatch({ treeCol: undefined })}>{t('dbembed.treeOff')}</button>
            )}
          </>
        )
      })()}
      {view.type === 'calendar' && (
        <>
          <div className="amx-db-pop-sec">{t('dbembed.dateColSec')}</div>
          {pickList(dateCols, effective(view.dateCol, dateCols), onPickDateCol, t('dbembed.noDateCol'))}
        </>
      )}
      {view.type === 'gantt' && (() => {
        // 起止列只列 calendarDate;选中态与视图体同一解析(resolveGanttCols),别各解各的。嵌套配置每次写都要 spread,否则换档会把起止列冲掉。
        const gCols = ganttDateCols(columns)
        const cfg = view.gantt ?? {}
        const eff = resolveGanttCols(columns, view)
        const patchGantt = (p: Partial<DbViewGantt>): void => onPatch({ gantt: { ...cfg, ...p } })
        const scale = ganttScaleOf(cfg.scale)
        return (
          <>
            <div className="amx-db-pop-sec">{t('dbembed.ganttStartSec')}</div>
            {pickList(gCols, eff?.start.id, (id) => patchGantt({ startCol: id }), t('dbembed.noCalDateCol'))}
            <div className="amx-db-pop-sec">{t('dbembed.ganttEndSec')}</div>
            {pickList(gCols, eff?.end.id, (id) => patchGantt({ endCol: id }), t('dbembed.noCalDateCol'))}
            {cfg.endCol && <button className="amx-db-opt amx-db-opt-clear" onClick={() => patchGantt({ endCol: undefined })}>{t('dbembed.ganttEndSame')}</button>}
            <div className="amx-db-pop-sec">{t('dbembed.ganttScaleSec')}</div>
            <div className="amx-db-pop-list amx-db-pop-row">
              {(['day', 'week'] as const).map((s) => (
                <button key={s} className="amx-db-opt" data-dim={scale !== s || undefined} onClick={() => patchGantt({ scale: s })}>
                  {s === 'day' ? t('dbembed.scaleDay') : t('dbembed.scaleWeek')}
                  {scale === s && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
                </button>
              ))}
            </div>
          </>
        )
      })()}
      {view.type === 'chart' && (
        <>
          <div className="amx-db-pop-sec">{t('dbembed.chartKindSec')}</div>
          <div className="amx-db-pop-list amx-db-pop-row">
            {CHART_KINDS.map((k) => (
              <button key={k} className="amx-db-opt" data-dim={chartKindOf(view.chartKind) !== k || undefined} onClick={() => onPatch({ chartKind: k })}>
                {t(CHART_KIND_KEY[k])}
                {chartKindOf(view.chartKind) === k && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
              </button>
            ))}
          </div>
          <div className="amx-db-pop-sec">{t('dbembed.chartGroupSec')}</div>
          {pickList(columns, chartGroupCol, (id) => onPatch({ groupBy: id }), t('dbembed.noColumn'))}
          <div className="amx-db-pop-sec">{t('dbembed.aggSec')}</div>
          <div className="amx-db-pop-list amx-db-pop-row">
            {CHART_AGGS.map((a) => (
              <button
                key={a}
                className="amx-db-opt"
                data-dim={chartAggOf(view.agg) !== a || undefined}
                disabled={a !== 'count' && !numberCols.length}
                title={a !== 'count' && !numberCols.length ? t('dbembed.needNumberCol') : undefined}
                onClick={() => onPatch(a === 'count' ? { agg: a } : { agg: a, valueCol: view.valueCol ?? numberCols[0]?.id })}
              >
                {t(CHART_AGG_KEY[a])}
                {chartAggOf(view.agg) === a && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
              </button>
            ))}
          </div>
          {chartAggOf(view.agg) !== 'count' && (
            <>
              <div className="amx-db-pop-sec">{t('dbembed.chartValueSec', { agg: t(CHART_AGG_KEY[chartAggOf(view.agg)]) })}</div>
              {pickList(numberCols, effective(view.valueCol, numberCols), (id) => onPatch({ valueCol: id }), t('dbembed.noNumberCol'))}
            </>
          )}
        </>
      )}
      {view.type === 'form' && (() => {
        const cfg = view.form ?? {}
        const after = cfg.after === 'table' ? 'table' : 'stay'
        return (
          <>
            <div className="amx-db-pop-sec">{t('dbembed.formAfterSec')}</div>
            <div className="amx-db-pop-list amx-db-pop-row">
              {(['stay', 'table'] as const).map((a) => (
                <button key={a} className="amx-db-opt" data-dim={after !== a || undefined} onClick={() => onPatchForm({ after: a === 'stay' ? undefined : a })}>
                  {a === 'stay' ? t('dbembed.formStay') : t('dbembed.formGoTable')}
                  {after === a && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
                </button>
              ))}
            </div>
          </>
        )
      })()}
      {/* 表单没有列序、排序和筛选;放哪些题在编辑页里改 */}
      {view.type !== 'form' && <>
      {!readOnly && (() => {
        // 开态 = 两字段任一存在(`{}` 是「开了没拖过」,不是空值;别按键数判)
        const own = view.order !== undefined || view.widths !== undefined
        return (
          <>
            {onToggleOwnCols && <><div className="amx-db-pop-sec">{t('dbembed.ownColsSec')}</div>
            <button className="amx-db-opt" data-owncols={own ? 'on' : 'off'} data-dim={!own || undefined} onClick={onToggleOwnCols}
              title={own ? t('dbembed.ownColsOn') : t('dbembed.ownColsOff')}>
              {dbIcon('columns')}{t('dbembed.ownCols')}
              {own && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
            </button></>}
          </>
        )
      })()}
      {columns.length > 1 && (
        <>
          <div className="amx-db-pop-sec">{t('dbembed.colVisSec')}</div>
          <div className="amx-db-pop-list">
            {columns.slice(1).map((c) => {
              const hidden = (view.hidden ?? []).includes(c.id)
              return (
                <button key={c.id} className="amx-db-opt" onClick={() => onToggleHidden(c.id)} data-dim={hidden || undefined}>
                  <span className="amx-db-th-icon" aria-hidden>{colMeta(c.type).icon}</span>
                  {c.name}
                  {!hidden && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
                </button>
              )
            })}
          </div>
        </>
      )}
      <div className="amx-db-pop-sec" title={t('dbembed.sortViewHint')}>{t('dbembed.sortViewSec')}</div>
      <div className="amx-db-pop-list">
        {columns.map((c) => {
          const i = sorts.findIndex((s) => s.colId === c.id)
          const on = i >= 0
          return (
            <button key={c.id} className="amx-db-opt" data-dim={!on || undefined} onClick={() => onCycleSort(c.id)}>
              <span className="amx-db-th-icon" aria-hidden>{colMeta(c.type).icon}</span>
              {c.name}
              {on && <span className="amx-db-opt-check">{dbIcon(sorts[i].dir === 'asc' ? 'sortAsc' : 'sortDesc')}{sorts.length > 1 ? ` ${i + 1}` : ''}</span>}
            </button>
          )
        })}
        {sorts.length > 0 && <button className="amx-db-opt amx-db-opt-clear" onClick={onClearSorts}>{dbIcon('clear')}{t('dbembed.clearSort')}</button>}
      </div>
      <button className="amx-db-opt" onClick={onOpenFilters}>{dbIcon('filter')}{t('dbembed.filterMore')}{(view.filters?.length ?? 0) > 0 && <span className="amx-db-opt-check">{view.filters!.length}</span>}</button>
      </>}
      {!readOnly && <button className="amx-db-opt" onClick={onOpenCalendar}>{dbIcon('calendar')}{calendarActive ? t('dbembed.calendarSettings') : t('dbembed.addToCalendar')}</button>}
      </>}
      {!readOnly && <button className="amx-db-opt" onClick={onDuplicate}>{dbIcon('duplicate')}{t('dbembed.duplicateView')}</button>}
      {onDelete ? (
        <button className="amx-db-opt amx-db-opt-danger" onClick={onDelete}>{dbIcon('delete')}{t('dbembed.deleteView')}</button>
      ) : (
        !readOnly && <div className="amx-db-pop-sec">{t('dbembed.lastViewLocked')}</div>
      )}
    </>
  )
}

/** 每视图筛选编辑:条件行编辑器 + 「筛选(本视图)」标题;列源 = 本表列。 */
function FiltersPop({ view, columns, kindOf, targetOf, onChange, onMode }: {
  view: DbView
  columns: DbColumn[]
  kindOf: (colId: string) => ColumnType | null
  targetOf: (col: DbColumn) => { path: string; db: DbFile } | null
  onChange: (filters: DbViewFilter[]) => void
  onMode: (mode: 'and' | 'or') => void
}) {
  const { t } = useI18n()
  return (
    <>
      <div className="amx-db-pop-sec">{t('dbembed.filterThisView')}</div>
      <FilterRowsEditor filters={view.filters ?? []} mode={view.filterMode === 'or' ? 'or' : 'and'} columns={columns} kindOf={kindOf} targetOf={targetOf} onChange={onChange} onMode={onMode} />
    </>
  )
}

/** 条件行编辑器:扁平条件列表(列 / op / 值)+ 且/或切换,原生 select 走天下。视图筛选(FiltersPop)与
 *  关联列「限定候选」(ColMenu,列源 = 目标表列)共用 —— 同一套算子、同一套值控件,别造第二份。 */
function FilterRowsEditor({ filters, mode, columns, kindOf, targetOf, onChange, onMode }: {
  filters: DbViewFilter[]
  mode: 'and' | 'or'
  /** 可选的条件列(FiltersPop = 本表全列;限定候选 = 目标表非计算列)。 */
  columns: DbColumn[]
  kindOf: (colId: string) => ColumnType | null
  /** 关联表列的目标库(值控件列目标行标题,值 = 行 id;没有它 select/multiselect 会渲成空下拉)。 */
  targetOf: (col: DbColumn) => { path: string; db: DbFile } | null
  onChange: (filters: DbViewFilter[]) => void
  onMode: (mode: 'and' | 'or') => void
}) {
  const { t } = useI18n()
  const patch = (i: number, p: Partial<DbViewFilter>): void =>
    onChange(filters.map((f, j) => (j === i ? { ...f, ...p } : f)))
  const opsFor = (colId: string): string[] => FILTER_OPS[kindOf(colId) ?? 'text']
  return (
    <>
      {filters.length >= 2 && (
        <div className="amx-db-pop-list amx-db-pop-row">
          <button className="amx-db-opt" data-dim={mode !== 'and' || undefined} onClick={() => onMode('and')}>
            {t('dbembed.filterAll')}{mode === 'and' && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
          </button>
          <button className="amx-db-opt" data-dim={mode !== 'or' || undefined} onClick={() => onMode('or')}>
            {t('dbembed.filterAny')}{mode === 'or' && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
          </button>
        </div>
      )}
      {filters.map((f, i) => {
        const kind = kindOf(f.colId) ?? 'text'
        const col = columns.find((c) => c.id === f.colId)
        const unary = UNARY_OPS.has(f.op)
        return (
          <div key={i} className="amx-db-fltrow">
            <select
              className="amx-db-fltsel"
              value={f.colId}
              onChange={(e) => {
                const colId = e.target.value
                onChange(filters.map((x, j) => (j === i ? { colId, op: opsFor(colId)[0], value: undefined } : x)))
              }}
            >
              {columns.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
              {!col && <option value={f.colId}>({f.colId})</option>}
            </select>
            <select className="amx-db-fltsel" value={f.op} onChange={(e) => patch(i, { op: e.target.value, ...(UNARY_OPS.has(e.target.value) ? { value: undefined } : null) })}>
              {opsFor(f.colId).map((op) => (
                <option key={op} value={op}>{OP_LABEL[op] ?? op}</option>
              ))}
              {!opsFor(f.colId).includes(f.op) && <option value={f.op}>{OP_LABEL[f.op] ?? f.op}</option>}
            </select>
            {/* 关联表列先于 select/multiselect 判:它没有 options,值是目标行 id、显示目标行标题 */}
            {!unary && col?.type === 'rowlink' && (() => {
              const tgt = targetOf(col)
              const cur = String(f.value ?? '')
              return (
                <select className="amx-db-fltsel" value={cur} onChange={(e) => patch(i, { value: e.target.value || undefined })}>
                  <option value="">…</option>
                  {(tgt?.db.rows ?? []).map((r) => (
                    <option key={r.id} value={r.id}>{linkLabel(tgt!.db, r, col.titleCol)}</option>
                  ))}
                  {cur && !tgt?.db.rows.some((r) => r.id === cur) && <option value={cur}>({cur})</option>}
                </select>
              )
            })()}
            {!unary && col?.type !== 'rowlink' && kind === 'select' && (
              <select className="amx-db-fltsel" value={String(f.value ?? '')} onChange={(e) => patch(i, { value: e.target.value })}>
                <option value="">…</option>
                {(col?.options ?? []).map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            )}
            {!unary && col?.type !== 'rowlink' && kind === 'multiselect' && (
              <select className="amx-db-fltsel" value={String(f.value ?? '')} onChange={(e) => patch(i, { value: e.target.value })}>
                <option value="">…</option>
                {(col?.options ?? []).map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            )}
            {!unary && kind === 'date' && (
              <input className="amx-db-fltin" type="date" value={String(f.value ?? '')} onChange={(e) => patch(i, { value: e.target.value || undefined })} />
            )}
            {!unary && kind === 'number' && (
              <input className="amx-db-fltin" type="number" value={f.value == null ? '' : String(f.value)} onChange={(e) => patch(i, { value: e.target.value === '' ? undefined : Number(e.target.value) })} />
            )}
            {!unary && kind !== 'select' && kind !== 'multiselect' && kind !== 'date' && kind !== 'number' && (
              <input className="amx-db-fltin" value={String(f.value ?? '')} placeholder={t('dbembed.valuePlaceholder')} onChange={(e) => patch(i, { value: e.target.value || undefined })} />
            )}
            <button className="amx-db-fltdel" onClick={() => onChange(filters.filter((_, j) => j !== i))} title={t('dbembed.removeCondition')} aria-label="remove filter">✕</button>
          </div>
        )
      })}
      {filters.length === 0 && <div className="amx-db-blank">{t('dbembed.noConditions')}</div>}
      <button
        className="amx-db-opt"
        onClick={() => {
          const c = columns[0]
          if (c) onChange([...filters, { colId: c.id, op: opsFor(c.id)[0] }])
        }}
      >
        {dbIcon('add')}{t('dbembed.addCondition')}
      </button>
      {filters.length > 0 && (
        <button className="amx-db-opt amx-db-opt-clear" onClick={() => onChange([])}>{dbIcon('clear')}{t('dbembed.clearAll')}</button>
      )}
    </>
  )
}

/** 行详情编辑:全列纵排,复用表格同款 Cell(看板/日历/画廊点卡即编辑);select 选项开嵌套弹层。 */
interface PropMenu { colId: string; x: number; y: number; anchorTop: number }
function RowEditor({ db, row, pagePath, env, setCell, createOption, setOptionColor, optionTools, colMenu, readOnly, titleColId, onDelete }: {
  db: DbFile
  row: DbRow
  pagePath: string
  env: CellEnv
  setCell: (rowId: string, colId: string, v: CellValue | undefined) => void
  createOption: (colId: string, label: string) => void
  setOptionColor: (colId: string, label: string, color?: OptionColorName) => void
  optionTools: OptionTools
  /** 点属性名打开的列菜单,跟表头那张是同一个。 */
  /** 没有 = 属性名不能点。 */
  colMenu?: (at: PropMenu, close: () => void) => ReactNode
  /** 只读挂载:格子换只读渲染 + 砍掉删除行(只读表若没给 onRowOpen,卡片视图仍会开到这里)。 */
  readOnly?: boolean
  /** 记录页(走查续六 6.14):这一列就是页面大标题 —— 排第一、不写列名,标题本身就是它的编辑框(不再在属性里重复一行)。
   *  仍是 roweditor 里的一格(data-db-cell 照旧),Tab / 方向键从标题走到下一个属性。 */
  titleColId?: string
  onDelete: () => void
}) {
  const { t } = useI18n()
  const [menu, setMenu] = useState<PropMenu | null>(null)
  const [opt, setOpt] = useState<{ colId: string; x: number; y: number; anchorTop: number } | null>(null)
  const optCol = opt ? db.columns.find((c) => c.id === opt.colId) : undefined
  const titleCol = titleColId ? db.columns.find((c) => c.id === titleColId) : undefined
  const cols = titleCol ? [titleCol, ...db.columns.filter((c) => c !== titleCol)] : db.columns
  return (
    <div className="amx-db-roweditor">
      {cols.map((col) => (
        <div key={col.id} className={col === titleCol ? 'amx-db-rowed-field amx-db-rowed-title' : 'amx-db-rowed-field'} data-coltype={resolveBaseType(col.type)}
          {...(col === titleCol ? { role: 'heading', 'aria-level': 1 } : {})}>
          {col !== titleCol && (!colMenu ? <span className="amx-db-rowed-label">
            <span className="amx-db-th-icon" aria-hidden>{colMeta(col.type).icon}</span>
            {col.name}
          </span> : <button type="button" className="amx-db-rowed-label" onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setMenu({ colId: col.id, x: r.left, y: r.bottom + 4, anchorTop: r.top })
          }}>
            <span className="amx-db-th-icon" aria-hidden>{colMeta(col.type).icon}</span>
            {col.name}
          </button>)}
          <div className="amx-db-rowed-cell" data-db-cell={readOnly ? undefined : col.id}
            tabIndex={readOnly ? undefined : 0} onKeyDown={readOnly ? undefined : gridCellKeyDown}>
            {readOnly ? <ReadOnlyCell row={row} col={col} env={env} pagePath={pagePath} /> : (
            <Cell
              row={row}
              col={col}
              pagePath={pagePath}
              env={env}
              setCell={setCell}
              openOptions={(e) => {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                setOpt({ colId: col.id, x: r.left, y: r.bottom + 4, anchorTop: r.top - 4 }) // 落位交给 PopShell 里的 OverlayAt:量真实尺寸,下方放不下翻到格子上方(上下都留 4px)
              }}
            />
            )}
          </div>
        </div>
      ))}
      {!readOnly && <button className="amx-db-opt amx-db-opt-danger" onClick={onDelete}>{t('dbembed.deleteRow')}</button>}
      {menu && colMenu?.(menu, () => setMenu(null))}
      {opt && optCol && (
        <OptionsPop x={opt.x} y={opt.y} anchorTop={opt.anchorTop} col={optCol} row={row} setCell={setCell} createOption={createOption} setOptionColor={setOptionColor} tools={optionTools} onClose={() => setOpt(null)} />
      )}
    </div>
  )
}

/** 卡片上的只读属性预览:空值不占行;select/多选 → chips,勾选 → 只在为真时点名列名,
 *  calendarDate → 人类可读,其余 → 文本。 */
function cellPreview(col: DbColumn, v: CellValue | undefined): ReactNode | null {
  // ponytail: rowlink 存的是行 id、file 存的是路径,裸串上卡片只添乱 —— 预览先跳过,标题化再说。
  if (col.type === 'rowlink' || col.type === 'file') return null
  if (isComputed(col.type) && (typeof v === 'number' || typeof v === 'string')) return v === '' ? null : <span className="amx-db-card-text">{computedText(v, col)}</span>
  const kept = leftoverOf(v, col)
  if (kept !== null) return <LeftoverText text={kept} type={translate(colMeta(col.type).labelKey)} />
  const base = resolveBaseType(col.type)
  const d = coerceForDisplay(v, base)
  if (base === 'checkbox') return d === true ? <span className="amx-db-card-check">✓ {col.name}</span> : null
  if (base === 'select') return d ? <span className={`amx-db-chip ${chipClass(d as string, col.options, col.optionColors)}`}>{d as string}</span> : null
  if (base === 'multiselect') {
    const arr = d as string[]
    return arr.length ? <>{arr.map((t) => <span key={t} className={`amx-db-chip ${chipClass(t, col.options, col.optionColors)}`}>{t}</span>)}</> : null
  }
  let s = Array.isArray(d) ? d.join(', ') : d == null ? '' : String(d)
  if (col.type === 'calendarDate') s = fmtCalDateL(parseCalDate(s)) || s
  return s ? <span className="amx-db-card-text">{s}</span> : null
}

/** 看板/画廊共用卡片:可选封面 + 标题 + 前几个非空属性预览。 */
function RowCard({ db, row, title, onClick, cols, skipColId, max = 3, draggable, onDragStart, cover, attrs, unit }: {
  /** 数字带上列的单位和小数格式(紧凑档)。 */
  unit?: boolean
  db: DbFile
  row: DbRow
  title: string
  onClick: (e: ReactMouseEvent) => void
  /** 宿主挂在卡片上的属性(事件委托用;与表格行的 rowAttrs 同源)。 */
  attrs?: Record<string, string>
  /** 预览用的列集(视图可见列);缺 = 全列。首列(标题)恒跳过。 */
  cols?: DbColumn[]
  /** 不预览的列(看板分组列,泳道本身已表达)。 */
  skipColId?: string
  max?: number
  draggable?: boolean
  onDragStart?: (e: ReactDragEvent) => void
  /** 卡片封面(画廊:首个附件列的图片)。 */
  cover?: ReactNode
}) {
  const previews: ReactNode[] = []
  for (const col of (cols ?? db.columns).slice(1)) {
    if (previews.length >= max) break
    if (col.id === skipColId) continue
    const raw = row.cells[col.id]
    const node = unit && typeof raw === 'number' ? <span className="amx-db-card-text">{formatNumber(raw, col)}</span> : cellPreview(col, raw)
    if (!node) continue
    // 每行前面写列名(走查续六 6.10):「苏 / 8 / 2026-10-28」得知道是哪一列。彩色选项本身就是标签、勾选已写列名,不再加。
    const base = resolveBaseType(col.type)
    const named = base !== 'select' && base !== 'multiselect' && base !== 'checkbox'
    previews.push(<div className="amx-db-card-prop" key={col.id} data-named={named || undefined}>
      {named && <span className="amx-db-card-key" title={col.name}>{col.name}</span>}{node}
    </div>)
  }
  return (
    <div {...(attrs ?? {})} className="amx-db-card" role="button" tabIndex={0} draggable={draggable} onDragStart={onDragStart} onClick={onClick}>
      {cover}
      <div className="amx-db-card-title">{title}</div>
      {previews}
    </div>
  )
}

/** 看板:按单选列分组为泳道(选项序 + 未分组),HTML5 拖卡跨道改组值;组内顺序 = 行序。 */
function KanbanBody({ db, rows, view, visCols, setCell, addRow, openRow, rowTitle, addStatusCol, readOnly, rowAttrs, compact, valueCol }: {
  /** 紧凑档:没有卡的列不出,每列只露几张,每张留标题和 valueCol 一格。 */
  compact?: KanbanCompact
  valueCol?: DbColumn
  db: DbFile
  rows: DbRow[]
  view: DbView
  visCols: DbColumn[]
  setCell: (rowId: string, colId: string, v: CellValue | undefined) => void
  addRow: (initial?: Record<string, CellValue>) => void
  openRow: (e: ReactMouseEvent, rowId: string) => void
  rowTitle: (r: DbRow) => string
  addStatusCol: () => void
  readOnly?: boolean
  rowAttrs?: (row: DbRow) => Record<string, string>
}) {
  const { t } = useI18n()
  const groupCol =
    db.columns.find((c) => c.id === view.groupBy && resolveBaseType(c.type) === 'select') ??
    db.columns.find((c) => resolveBaseType(c.type) === 'select')
  if (!groupCol) {
    return (
      <div className="amx-db-state">
        {t('dbembed.kanbanNeedSelect')}
        <button className="amx-db-linkbtn" onClick={addStatusCol}>{t('dbembed.addStatusCol')}</button>
      </div>
    )
  }
  const opts = groupCol.options ?? []
  const lanes: Array<string | null> = [...opts, null] // null = 未分组(含选项已被删的孤值)
  const laneRows = (opt: string | null): DbRow[] =>
    rows.filter((r) => {
      const v = coerceForDisplay(r.cells[groupCol.id], 'select') as string
      return opt === null ? !v || !opts.includes(v) : v === opt
    })
  const onDrop = (opt: string | null, lane: DbRow[]) => (e: ReactDragEvent): void => {
    e.preventDefault()
    const id = e.dataTransfer.getData('text/plain')
    // 未分组也包含不在选项中的原值，同组放下不能清空它。
    if (id && !lane.some((r) => r.id === id)) setCell(id, groupCol.id, opt ?? undefined)
  }
  const shownLanes = compact ? lanes.filter((opt) => laneRows(opt).length).slice(0, compact.lanes) : lanes
  return (
    <div className="amx-db-kanban" data-compact={compact ? '' : undefined}>
      {shownLanes.map((opt) => {
        const all = laneRows(opt)
        const cards = compact ? all.slice(0, compact.cards) : all
        return (
          <div key={opt ?? '__none'} className="amx-db-lane" onDragOver={readOnly ? undefined : (e) => e.preventDefault()} onDrop={readOnly ? undefined : onDrop(opt, all)}>
            <div className="amx-db-lane-head">
              {opt ? <span className={`amx-db-chip ${chipClass(opt, groupCol.options, groupCol.optionColors)}`}>{opt}</span> : <span className="amx-db-lane-none">{t('dbembed.laneNone')}</span>}
              <span className="amx-db-lane-count">{all.length}</span>
            </div>
            <div className="amx-db-lane-cards">
              {cards.map((r) => (
                <RowCard
                  key={r.id}
                  db={db}
                  row={r}
                  title={rowTitle(r)}
                  cols={compact ? [db.columns[0], ...(valueCol ? [valueCol] : [])] : visCols}
                  skipColId={groupCol.id}
                  unit={!!compact}
                  attrs={rowAttrs?.(r)}
                  draggable={!readOnly}
                  onDragStart={(e) => { e.dataTransfer.setData('text/plain', r.id); e.dataTransfer.effectAllowed = 'move' }}
                  onClick={(e) => openRow(e, r.id)}
                />
              ))}
              {compact && all.length > cards.length && <div className="dbc-lane-more">{compact.more(all.length - cards.length)}</div>}
            </div>
            {!readOnly && (
              <button className="amx-db-lane-add" onClick={() => addRow(opt ? { [groupCol.id]: opt } : undefined)}>
                <PlusIcon /> {t('dbembed.newCard')}
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}

const pad2 = (n: number): string => String(n).padStart(2, '0')
const fmtYmd = (d: Date): string => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`

/** 日历:按日期列(date / calendarDate)铺月栅格,周首日与 Calendar Space 同源(dateUtils.weekStart);
 *  区间值逐日铺条;日格 ＋ 新行带当日初值。42 格恒定,月份切换高度不跳。 */
function CalendarBody({ db, rows, view, addRow, openRow, rowTitle, addDateCol, readOnly, rowAttrs, compact }: {
  /** 紧凑档:从 start 起两周,没有月份条(前后翻在卡底),一天只露几条。 */
  compact?: CalendarCompact
  db: DbFile
  rows: DbRow[]
  view: DbView
  addRow: (initial?: Record<string, CellValue>) => void
  openRow: (e: ReactMouseEvent, rowId: string) => void
  rowTitle: (r: DbRow) => string
  addDateCol: () => void
  readOnly?: boolean
  rowAttrs?: (row: DbRow) => Record<string, string>
}) {
  const { t } = useI18n()
  useWeekStart() // 订阅周首日(语言 / 日历设置)变化;月格与表头在渲染期现算
  const [ym, setYm] = useState(() => {
    const n = new Date()
    return { y: n.getFullYear(), m: n.getMonth() }
  })
  const dateCol = db.columns.find((c) => c.id === view.dateCol && isDateish(c)) ?? firstDateish(db.columns)
  if (!dateCol) {
    return (
      <div className="amx-db-state">
        {t('dbembed.calendarNeedDate')}
        <button className="amx-db-linkbtn" onClick={addDateCol}>{t('dbembed.addDateCol')}</button>
      </div>
    )
  }
  // 单日与区间统一走 parseCalDate('YYYY-MM-DD' 本身就是合法单日)。
  const spanOf = (r: DbRow): { s: string; e: string } | null => {
    const raw = r.cells[dateCol.id]
    const c = typeof raw === 'string' ? parseCalDate(raw) : null
    if (!c) return null
    const s = splitSide(c.start).date
    const e = c.end ? splitSide(c.end).date : s
    return { s, e: e >= s ? e : s }
  }
  // 月格与表头和日历 Space 同源(dateUtils):周首日跟语言 / 日历设置,不再在这里自算一套。
  const cells = compact ? daysRange(compact.start, 14) : monthGridDays(new Date(ym.y, ym.m, 1))
  const byDay = new Map<string, DbRow[]>()
  for (const r of rows) {
    const sp = spanOf(r)
    if (!sp) continue
    for (const d of cells) {
      const k = fmtYmd(d)
      if (k >= sp.s && k <= sp.e) {
        const arr = byDay.get(k)
        if (arr) arr.push(r)
        else byDay.set(k, [r])
      }
    }
  }
  const todayK = fmtYmd(new Date())
  return (
    <div className="amx-db-cal" data-compact={compact ? '' : undefined}>
      {!compact && <div className="amx-db-cal-nav">
        <button className="amx-db-cal-btn" onClick={() => setYm(({ y, m }) => (m === 0 ? { y: y - 1, m: 11 } : { y, m: m - 1 }))} aria-label="prev month">‹</button>
        <span className="amx-db-cal-title">{t('dbembed.calMonth', { y: ym.y, m: ym.m + 1 })}</span>
        <button className="amx-db-cal-btn" onClick={() => setYm(({ y, m }) => (m === 11 ? { y: y + 1, m: 0 } : { y, m: m + 1 }))} aria-label="next month">›</button>
        <button className="amx-db-linkbtn" onClick={() => { const n = new Date(); setYm({ y: n.getFullYear(), m: n.getMonth() }) }}>{t('dbembed.today')}</button>
        <span className="amx-db-cal-colhint" title={t('dbembed.calDateColHint')}>
          <span className="amx-db-th-icon" aria-hidden>{colMeta(dateCol.type).icon}</span>
          {dateCol.name}
        </span>
      </div>}
      <div className="amx-db-cal-grid">
        {weekdays().map((w) => (
          <div className="amx-db-cal-dow" key={w}>{w}</div>
        ))}
        {cells.map((d) => {
          const k = fmtYmd(d)
          const dayRows = byDay.get(k) ?? []
          const inMonth = !!compact || d.getMonth() === ym.m
          return (
            <div className={`amx-db-cal-day${inMonth ? '' : ' amx-db-cal-out'}${k === todayK ? ' amx-db-cal-today' : ''}`} key={k}>
              <div className="amx-db-cal-dayhead">
                <span className="amx-db-cal-num">{d.getDate()}</span>
                {compact && dayRows.length > compact.perDay && <span className="dbc-day-more">+{dayRows.length - compact.perDay}</span>}
                {!readOnly && (
                  <button className="amx-db-cal-add" onClick={() => addRow({ [dateCol.id]: k })} title={t('dbembed.addOnDay')} aria-label={`add row on ${k}`}>
                    <PlusIcon />
                  </button>
                )}
              </div>
              {(compact ? dayRows.slice(0, compact.perDay) : dayRows).map((r) => (
                <button {...(rowAttrs?.(r) ?? {})} className="amx-db-ev" key={r.id} onClick={(e) => openRow(e, r.id)} title={rowTitle(r)}>{rowTitle(r)}</button>
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** 画廊:卡片栅格,点卡开行编辑;首个附件列的图片作封面。 */
function GalleryBody({ db, rows, visCols, addRow, openRow, rowTitle, coverOf, readOnly, rowAttrs }: {
  db: DbFile
  rows: DbRow[]
  visCols: DbColumn[]
  addRow: (initial?: Record<string, CellValue>) => void
  openRow: (e: ReactMouseEvent, rowId: string) => void
  rowTitle: (r: DbRow) => string
  coverOf: (r: DbRow) => ReactNode
  readOnly?: boolean
  rowAttrs?: (row: DbRow) => Record<string, string>
}) {
  const { t } = useI18n()
  return (
    <div className="amx-db-gallery">
      {rows.map((r) => (
        <RowCard key={r.id} db={db} row={r} title={rowTitle(r)} cols={visCols} max={4} cover={coverOf(r)} attrs={rowAttrs?.(r)} onClick={(e) => openRow(e, r.id)} />
      ))}
      {!readOnly && (
        <button className="amx-db-card amx-db-card-add" onClick={() => addRow()}>
          <PlusIcon /> {t('dbembed.newCard')}
        </button>
      )}
    </div>
  )
}
