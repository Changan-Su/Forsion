/** UI within a View. Import this entry point rather than a View's private implementation. */
export { ChatBox, ChatBoxSurface, ChatBoxInput, ChatBoxToolbar, ChatBoxSubmit } from './ChatBox'
export type { ChatBoxProps, ChatBoxInputProps } from './ChatBox'
export { mountHostReact, claimHostMount } from './mountHostReact'
export type { HostReactMount } from './mountHostReact'
/** 只认真人按下去的那一下:会花钱、会放宽权限、会往用户智库里写东西的按钮用它,脚本点不动。 */
export { duringUserPress, isUserPress, useUserPress } from './userPress'
export { SelectionBar, SelectionBarActions, SelectionBarMoreList } from './SelectionBar'
export type { SelectionBarAction, SelectionBarTrigger, SelectionBarTool, SelectionBarOrder, SelectionBarMoreNotice } from './SelectionBar'
/** 看法胶囊 / 视图头行(真身在引擎:手机顶栏也要画它)。标准见 viewModes.tsx 顶注。 */
export { ViewModeSwitch, ViewHead } from '../engine/viewModes'
export type { ViewModeOption, ViewModesSpec } from '../engine/viewModes'
/** 提示框 / 悬停卡:300ms 才出、相邻接力不重播、键盘聚焦不做动画(真身在引擎 hoverSurface.ts)。插件走 ctx.ui.attachTooltip。 */
export { tooltipProps, attachTooltip, hideTooltip, useHoverCard } from './Tooltip'
export type { TooltipContent, TooltipLines, TooltipOptions, HoverCardOptions, HoverSide } from './Tooltip'
/** 落点提示:拖动排序 / 拖入时的那根线、那圈描边,换落点原地淡出淡入;松手后 land() 让被拖的那一个滑进新位置
 *  (真身在引擎 dropIndicator.ts)。插件走 ctx.ui.dropIndicator(句柄上的 land)。 */
export { createDropIndicator, dropRetarget, dropHide, land, landCancel, landWhenMoved, dragGrab, releasePoint } from '../engine/dropIndicator'
export type { DropIndicator, DropRect, DropShape, DropRetargetOptions, LandPoint, LandOptions } from '../engine/dropIndicator'

/** 折叠:宿主 base.css 的 data-motion="collapse" 的 React 壳(收起放完再卸载、首次挂上不播、展开完放开裁切)。
 *  插件不用 React 就直接写 data-motion="collapse" + data-open,箭头写 data-motion="chevron"。 */
export { AnimatedCollapse } from './Collapse'
export { UploadRing, UploadBar, createUploadRing, createUploadBar } from './UploadProgress'
/** 工具岛:视图顶上居中(窄了停底部)换工具的那颗胶囊,选中底块滑过去。按钮条 + toolIsland.css 的布局类;
 *  插件走 ctx.ui.mountToolIsland(宿主摆位置、那一排、四角)。 */
export { ToolIsland } from './ToolIsland'
export type { ToolIslandTool, ToolIslandItem } from './ToolIsland'
export { Surface } from './Surface'
export type { SurfaceProps, SurfaceType, SurfaceElevation } from './Surface'
