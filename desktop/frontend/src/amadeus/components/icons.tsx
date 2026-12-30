/** AFFiNE 图标子集 — 摘录自 @blocksuite/icons v2.2.17(toeverything,MIT License),
 *  经脚本静态渲染转为本地 React 组件:统一 24×24 viewBox、currentColor、1em 随字号。
 *  刻意不装 npm 依赖:渲染层三端共享(desktop/web/mobile),本地文件零外部解析。
 *  增补图标照原样从 @blocksuite/icons 摘录,保持 currentColor 不带死色。 */
import type { ComponentType, ReactElement, ReactNode, SVGProps } from 'react'
import {  Activity, Archive, ArchiveRestore, AtSign, AudioLines, Bell, BookOpen, Bot, Boxes, Briefcase, CalendarDays, Check, Circle, CircleCheck, Clipboard, ClipboardPaste, Clock, Cloud, Coins, Copy, Download, Ellipsis, Eraser, ExternalLink, FileText, FolderOpen, Gauge, Gift, GraduationCap, Globe, Hand, HardDrive, Hash, Heading4, Heading5, Heading6, Heart, Highlighter, Home, Inbox, Languages, Laptop, Layers, LayoutGrid, ListChecks, ListTodo, ListTree, Lock, Mail, MailOpen, MessageCircle, MessageSquare, Monitor, MousePointer2, Music, NotebookPen, NotebookText, Package, Palette, Pause, PenLine, Pencil, Play, Plug, RefreshCw, Reply, Scissors, Search, Server, ServerCog, Settings, Shapes, Shield, Smartphone, Sparkles, SquareUser, Star, StickyNote, Strikethrough, Tablet, Target, Tent, Terminal, TextQuote, Trash2, Type, Underline, Upload, User, Users, Video, Volume2, Workflow, X, Zap, type LucideIcon, type LucideProps  } from 'lucide-react'

const I = (children: ReactElement) => (props: SVGProps<SVGSVGElement>) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="1em" height="1em" fill="none" aria-hidden {...props}>
    {children}
  </svg>
)

export const TextIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M3.25 4A.75.75 0 0 1 4 3.25h16a.75.75 0 0 1 .75.75v2.667a.75.75 0 0 1-1.5 0V4.75h-6.5v14.5H16a.75.75 0 0 1 0 1.5H8a.75.75 0 0 1 0-1.5h3.25V4.75h-6.5v1.917a.75.75 0 0 1-1.5 0z" clipRule="evenodd"/></>)
export const Heading1Icon = I(<><path fill="currentColor" fillRule="evenodd" d="M17.926 6.578v10.898c0 .602.33.963.862.963.541 0 .862-.351.862-.963V5.726c0-.682-.451-1.153-1.093-1.153-.39 0-.742.15-1.373.622l-2.026 1.504c-.4.29-.591.561-.591.852 0 .38.3.692.672.692.22 0 .43-.08.721-.291l1.885-1.374zM4.42 4.903a.77.77 0 0 1 .77.77v5.35h6.168v-5.35a.77.77 0 1 1 1.54 0v12.242a.77.77 0 0 1-1.54 0v-5.351H5.19v5.351a.77.77 0 1 1-1.54 0V5.673a.77.77 0 0 1 .77-.77" clipRule="evenodd"/></>)
export const Heading2Icon = I(<><path fill="currentColor" fillRule="evenodd" d="M14.159 16c-.562.638-.725.905-.725 1.248 0 .553.439.886 1.135.886h6.289c.524 0 .829-.276.829-.724 0-.457-.324-.734-.83-.734H15.57v-.114l3.526-4.031c1.715-1.953 2.201-2.859 2.201-4.098 0-2.096-1.648-3.583-3.993-3.583-2.515 0-4.088 1.697-4.088 3.317 0 .514.305.867.772.867.39 0 .658-.258.791-.763.286-1.238 1.191-1.972 2.42-1.972 1.449 0 2.411.896 2.411 2.24 0 .895-.41 1.695-1.486 2.925zM3.419 5.364c.404 0 .731.327.731.731v5.087h5.863V6.095a.732.732 0 1 1 1.464 0v11.637a.732.732 0 0 1-1.464 0v-5.087H4.15v5.087a.732.732 0 1 1-1.463 0V6.095c0-.404.327-.731.732-.731" clipRule="evenodd"/></>)
export const Heading3Icon = I(<><path fill="currentColor" fillRule="evenodd" d="M4.05 5.856a.75.75 0 0 0-1.5 0v11.921a.75.75 0 1 0 1.5 0v-5.21h6.006v5.21a.75.75 0 0 0 1.5 0V5.856a.75.75 0 0 0-1.5 0v5.21H4.05zm9.479 9.234c-.418 0-.713.304-.713.732 0 1.454 1.796 2.936 4.248 2.936 2.642 0 4.486-1.558 4.486-3.782 0-1.635-1.226-3.041-2.832-3.222v-.095c1.321-.228 2.395-1.596 2.395-3.031 0-1.977-1.692-3.393-4.068-3.393-2.338 0-3.925 1.425-3.925 2.898 0 .476.285.79.723.79.37 0 .608-.2.798-.723.38-.979 1.235-1.54 2.366-1.54 1.454 0 2.433.875 2.433 2.177s-1.007 2.242-2.395 2.242h-1.121c-.456 0-.76.295-.76.713 0 .409.323.723.76.723h1.188c1.654 0 2.765.978 2.765 2.432s-1.083 2.386-2.784 2.386c-1.293 0-2.281-.57-2.775-1.587-.247-.485-.456-.656-.789-.656" clipRule="evenodd"/></>)
export const BulletedListIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M4.3 7.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2m4.033-1.75a.75.75 0 0 0 0 1.5l11.917.001a.75.75 0 0 0 0-1.5zm0 5.5a.75.75 0 1 0 0 1.5l11.917.002a.75.75 0 1 0 0-1.5zm0 5.5a.75.75 0 1 0 0 1.5l11.917.002a.75.75 0 0 0 0-1.5zM5.3 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0m-1 6.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2" clipRule="evenodd"/></>)
export const NumberedListIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M4.129 5.762a.6.6 0 0 0 .15-.08l.255-.177V7.64c0 .188.063.35.181.466a.66.66 0 0 0 .47.177c.186 0 .35-.061.468-.177a.64.64 0 0 0 .182-.466V4.934a.7.7 0 0 0-.197-.52c-.13-.13-.316-.195-.534-.195-.221 0-.434.022-.675.183l-.677.452a.53.53 0 0 0-.252.46c0 .273.203.472.464.472a.5.5 0 0 0 .165-.024m5.277-.16a.768.768 0 0 0 0 1.536h10.326a.768.768 0 1 0 0-1.536zm0 5.632a.768.768 0 0 0 0 1.536h10.326a.768.768 0 1 0 0-1.535zm0 5.633a.768.768 0 1 0 0 1.536h10.326a.768.768 0 1 0 0-1.536zm-2.782-5.753q.018-.099.018-.21c0-.678-.58-1.136-1.486-1.136-.652 0-1.176.277-1.373.721.197-.444.721-.72 1.373-.72.907 0 1.486.457 1.486 1.134q0 .112-.018.211m-1.5 1.64v.02h1.184c.274 0 .43.163.43.414 0-.25-.156-.414-.43-.414H5.126zm-1.384.237c.035-.14.126-.26.284-.393l1.026-.878c.338-.29.48-.453.523-.622-.042.17-.185.331-.523.622l-1.026.879c-.158.131-.25.253-.284.392m.763-1.81a.8.8 0 0 0 .251-.254.7.7 0 0 1 .184-.193.36.36 0 0 1 .202-.054c.113 0 .199.034.255.085.056.05.09.12.09.21 0 .17-.079.304-.502.667l-1.026.878c-.219.184-.336.365-.336.608 0 .156.045.303.152.412.108.108.265.164.463.164h2.073a.54.54 0 0 0 .389-.145.51.51 0 0 0 .142-.371.5.5 0 0 0-.142-.374.54.54 0 0 0-.39-.142h-.932l.496-.428c.287-.25.506-.447.651-.65.15-.207.221-.419.221-.691 0-.37-.16-.684-.442-.902-.281-.217-.677-.335-1.146-.335-.676 0-1.248.288-1.467.783a.7.7 0 0 0-.057.283c0 .155.05.29.152.387.1.095.24.142.4.142a.6.6 0 0 0 .32-.08m-.832 4.897c.152-.414.67-.853 1.557-.853.457 0 .865.096 1.16.29a1 1 0 0 1 .478.865c0 .483-.308.804-.692.941.234.05.43.143.576.279.184.17.285.404.285.687 0 .405-.174.737-.49.966-.313.228-.762.352-1.311.352-.96 0-1.495-.458-1.641-.868a.7.7 0 0 1-.04-.228.5.5 0 0 1 .155-.387.6.6 0 0 1 .413-.142q.174-.001.305.064.13.066.223.203a.8.8 0 0 0 .236.245c.09.055.206.087.377.087.278 0 .46-.165.46-.379a.33.33 0 0 0-.14-.288c-.096-.066-.242-.104-.444-.104H5.11a.48.48 0 0 1-.35-.122.44.44 0 0 1-.12-.323c0-.124.039-.236.12-.317.082-.08.2-.125.35-.125h.028c.178 0 .311-.038.399-.102a.32.32 0 0 0 .131-.268.32.32 0 0 0-.112-.258.5.5 0 0 0-.322-.098.57.57 0 0 0-.286.068.53.53 0 0 0-.198.207.7.7 0 0 1-.241.27.64.64 0 0 1-.343.082.55.55 0 0 1-.401-.144.5.5 0 0 1-.136-.363c0-.085.012-.153.042-.237" clipRule="evenodd"/></>)
export const CheckBoxCheckLinearIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M6 3.25A2.75 2.75 0 0 0 3.25 6v12A2.75 2.75 0 0 0 6 20.75h12A2.75 2.75 0 0 0 20.75 18V6A2.75 2.75 0 0 0 18 3.25zM4.75 6c0-.69.56-1.25 1.25-1.25h12c.69 0 1.25.56 1.25 1.25v12c0 .69-.56 1.25-1.25 1.25H6c-.69 0-1.25-.56-1.25-1.25zm11.78 3.53a.75.75 0 0 0-1.06-1.06l-4.97 4.97-1.47-1.47a.75.75 0 0 0-1.06 1.06l2 2a.75.75 0 0 0 1.06 0z" clipRule="evenodd"/></>)
export const CheckBoxCheckSolidIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M3.25 6A2.75 2.75 0 0 1 6 3.25h12A2.75 2.75 0 0 1 20.75 6v12A2.75 2.75 0 0 1 18 20.75H6A2.75 2.75 0 0 1 3.25 18zm13.28 3.53a.75.75 0 0 0-1.06-1.06l-4.97 4.97-1.47-1.47a.75.75 0 0 0-1.06 1.06l2 2a.75.75 0 0 0 1.06 0z" clipRule="evenodd"/></>)
export const QuoteIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M5 10.966v4.095c0 .565.458 1.024 1.024 1.024h4.095c.566 0 1.024-.459 1.024-1.024v-4.095c0-.566-.459-1.024-1.024-1.024H6.704A3.35 3.35 0 0 1 9.845 7.75v-1.5A4.845 4.845 0 0 0 5 10.966m8 0v4.095c0 .565.458 1.024 1.024 1.024h4.095c.566 0 1.024-.459 1.024-1.024v-4.095c0-.566-.459-1.024-1.024-1.024h-3.415a3.35 3.35 0 0 1 3.141-2.192v-1.5A4.845 4.845 0 0 0 13 10.966" clipRule="evenodd"/></>)
/** 折叠块:展开的 chevron + 两条内容行(与 callout `[!fold]-` 一套语义)。 */
export const FoldIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M4.47 7.47a.75.75 0 0 1 1.06 0L7.75 9.69l2.22-2.22a.75.75 0 1 1 1.06 1.06l-2.75 2.75a.75.75 0 0 1-1.06 0L4.47 8.53a.75.75 0 0 1 0-1.06M13 8.25a.75.75 0 0 0 0 1.5h7a.75.75 0 0 0 0-1.5zm-4 6a.75.75 0 0 0 0 1.5h11a.75.75 0 0 0 0-1.5zm0 4a.75.75 0 0 0 0 1.5h7a.75.75 0 0 0 0-1.5z" clipRule="evenodd"/></>)
export const CodeBlockIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M2.25 6A2.75 2.75 0 0 1 5 3.25h14A2.75 2.75 0 0 1 21.75 6v12A2.75 2.75 0 0 1 19 20.75H5A2.75 2.75 0 0 1 2.25 18zM5 4.75c-.69 0-1.25.56-1.25 1.25v12c0 .69.56 1.25 1.25 1.25h14c.69 0 1.25-.56 1.25-1.25V6c0-.69-.56-1.25-1.25-1.25zm5.53 4.62a.75.75 0 0 1 0 1.06l-1.59 1.591 1.59 1.591a.75.75 0 0 1-1.06 1.06l-2.122-2.12a.75.75 0 0 1 0-1.061L9.47 9.37a.75.75 0 0 1 1.06 0m2.94 1.06a.75.75 0 1 1 1.06-1.06l2.122 2.12a.75.75 0 0 1 0 1.062l-2.122 2.12a.75.75 0 1 1-1.06-1.06l1.59-1.59z" clipRule="evenodd"/></>)
export const TableIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M2.25 6A2.75 2.75 0 0 1 5 3.25h14A2.75 2.75 0 0 1 21.75 6v12A2.75 2.75 0 0 1 19 20.75H5A2.75 2.75 0 0 1 2.25 18zM5 4.75c-.69 0-1.25.56-1.25 1.25v2.25h4.5v-3.5zm-1.25 5h4.5v3.5h-4.5zm6 0v3.5h4.5v-3.5zm6 0v3.5h4.5v-3.5zm-1.5 5h-4.5v4.5h4.5zm1.5 4.5v-4.5h4.5V18c0 .69-.56 1.25-1.25 1.25zm0-11v-3.5H19c.69 0 1.25.56 1.25 1.25v2.25zm-1.5-3.5v3.5h-4.5v-3.5zm-10.5 10h4.5v4.5H5c-.69 0-1.25-.56-1.25-1.25z" clipRule="evenodd"/></>)
export const DividerIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M4 4.25a.75.75 0 0 1 .75.75v1c0 .69.56 1.25 1.25 1.25h12c.69 0 1.25-.56 1.25-1.25V5a.75.75 0 0 1 1.5 0v1A2.75 2.75 0 0 1 18 8.75H6A2.75 2.75 0 0 1 3.25 6V5A.75.75 0 0 1 4 4.25m0 15.5a.75.75 0 0 0 .75-.75v-1c0-.69.56-1.25 1.25-1.25h12c.69 0 1.25.56 1.25 1.25v1a.75.75 0 0 0 1.5 0v-1A2.75 2.75 0 0 0 18 15.25H6A2.75 2.75 0 0 0 3.25 18v1c0 .414.336.75.75.75m-1-8.5a.75.75 0 0 0 0 1.5h1.2a.75.75 0 0 0 0-1.5H3m3.45.75a.75.75 0 0 1 .75-.75h1.2a.75.75 0 0 1 0 1.5H7.2a.75.75 0 0 1-.75-.75m4.95-.75a.75.75 0 0 0 0 1.5h1.2a.75.75 0 0 0 0-1.5h-1.2m3.45.75a.75.75 0 0 1 .75-.75h1.2a.75.75 0 0 1 0 1.5h-1.2a.75.75 0 0 1-.75-.75m4.95-.75a.75.75 0 0 0 0 1.5H21a.75.75 0 0 0 0-1.5h-1.2" clipRule="evenodd"/></>)
export const TeXIcon = I(<><path fill="currentColor" fillRule="evenodd" d="m21.63 7.299-2.115 3.107 3.142 4.671c.284.41.428.481 1.343.481v.351c-.347-.028-1.061-.028-1.43-.028-.472 0-1.17 0-1.628.028v-.35c.5-.03.628-.28.628-.395 0-.043 0-.087-.112-.247l-2.486-3.714-2.286 3.39a.62.62 0 0 0-.142.395c0 .234.128.524.57.568v.35c-.356-.027-1.027-.027-1.413-.027h-.106l-.446 3.187H7.713v-.35c1.014 0 1.174 0 1.174-.654v-7.837c0-.653-.162-.653-1.174-.653v-.4h.752c-.183-2.354-.412-2.766-2.58-2.766h-.784c-.257.06-.257.234-.257.554v7.906c0 .525.042.685 1.228.685h.399v.35h-.015c-.68-.013-1.392-.027-2.085-.027s-1.4.014-2.079.027H2.27v-.35h.405c1.204 0 1.247-.16 1.247-.685V6.96c0-.334 0-.51-.273-.554H2.86c-2.216 0-2.418.421-2.603 2.827H0L.241 6.02h8.251l.23 3.152h6.226l.343 3.212h-.257c-.2-1.92-.458-2.813-2.67-2.813h-1.953c-.57 0-.598.073-.598.563v3.6h1.349c1.347 0 1.476-.493 1.476-1.698h.23v3.778h-.23c0-1.226-.128-1.728-1.476-1.728H9.814v4.06c0 .5.026.573.597.573h1.984c2.318 0 2.655-.996 2.939-2.84-.294.002-.621.008-.846.027v-.351c.273 0 1.202-.016 1.815-.919l2.486-3.69-2.757-4.115c-.315-.451-.572-.481-1.357-.481V6c.345.028 1.06.028 1.43.028.47 0 1.17 0 1.627-.028v.35c-.473.014-.63.262-.63.392 0 .044.015.09.114.248l2.114 3.145 1.887-2.78c.1-.145.17-.262.17-.436 0-.234-.112-.525-.57-.568V6c.357.028.943.028 1.414.028.343 0 .886 0 1.213-.028v.35c-1.168.016-1.6.639-1.812.945z" clipRule="evenodd"/></>)
export const LinkedPageIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M4.25 6A2.75 2.75 0 0 1 7 3.25h10A2.75 2.75 0 0 1 19.75 6v6a.75.75 0 0 1-1.5 0V6c0-.69-.56-1.25-1.25-1.25H7c-.69 0-1.25.56-1.25 1.25v12c0 .69.56 1.25 1.25 1.25h5a.75.75 0 0 1 0 1.5H7A2.75 2.75 0 0 1 4.25 18zm4 2A.75.75 0 0 1 9 7.25h3a.75.75 0 0 1 0 1.5H9A.75.75 0 0 1 8.25 8M9 10.75a.75.75 0 0 0 0 1.5h6a.75.75 0 0 0 0-1.5zM8.25 15a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5H9a.75.75 0 0 1-.75-.75m7.25-.75a.75.75 0 0 0 0 1.5h2.69l-3.72 3.72a.75.75 0 1 0 1.06 1.06l3.72-3.72v2.69a.75.75 0 0 0 1.5 0V15a.75.75 0 0 0-.75-.75z" clipRule="evenodd"/></>)
export const ImageIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M6 3.25A2.75 2.75 0 0 0 3.25 6v12A2.75 2.75 0 0 0 6 20.75h12A2.75 2.75 0 0 0 20.75 18V6A2.75 2.75 0 0 0 18 3.25zM4.75 18v-1.69l4.366-4.365a1.25 1.25 0 0 1 1.768 0l2.586 2.585 2 2a.75.75 0 1 0 1.06-1.06L15.06 14l1.056-1.056a1.25 1.25 0 0 1 1.768 0l1.366 1.367V18c0 .69-.56 1.25-1.25 1.25H6c-.69 0-1.25-.56-1.25-1.25m7.195-7.116L14 12.939l1.056-1.055a2.75 2.75 0 0 1 3.889 0l.305.305V6c0-.69-.56-1.25-1.25-1.25H6c-.69 0-1.25.56-1.25 1.25v8.19l3.305-3.306a2.75 2.75 0 0 1 3.89 0M14 9a1 1 0 1 0 0-2 1 1 0 0 0 0 2" clipRule="evenodd"/></>)
export const PenIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M19.279 4.721a1.614 1.614 0 0 0-2.28 0l-.885.883 2.278 2.273.887-.885a1.603 1.603 0 0 0 0-2.271M17.33 8.937l-2.277-2.273L4.25 17.445v2.305h2.245zm-1.39-5.278a3.114 3.114 0 0 1 4.398 0 3.103 3.103 0 0 1 0 4.395L7.335 21.03a.75.75 0 0 1-.53.22H3.5a.75.75 0 0 1-.75-.75v-3.367c0-.2.08-.39.22-.53z" clipRule="evenodd"/></>)
// 思维导图:左侧中心节点 + 两条分支到右侧子节点(自绘,@blocksuite/icons 无对应项;线宽/圆角照上面那批)。
export const MindmapIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M2.25 12A2.75 2.75 0 0 1 5 9.25h1.25a.75.75 0 0 1 0 1.5H5c-.69 0-1.25.56-1.25 1.25s.56 1.25 1.25 1.25h1.25a.75.75 0 0 1 0 1.5H5A2.75 2.75 0 0 1 2.25 12m6.5-5.25A1.75 1.75 0 0 0 7 8.5v7c0 .966.784 1.75 1.75 1.75h.5a.75.75 0 0 0 .75-.75v-3.75h1.75c.69 0 1.25.56 1.25 1.25v.5A2.75 2.75 0 0 0 15.75 17H17a.75.75 0 0 0 0-1.5h-1.25c-.69 0-1.25-.56-1.25-1.25v-.5a2.74 2.74 0 0 0-.53-1.625l.002-.002a2.74 2.74 0 0 0 .528-1.623v-.5c0-.69.56-1.25 1.25-1.25H17a.75.75 0 0 0 0-1.5h-1.25A2.75 2.75 0 0 0 13 10.25v.5c0 .69-.56 1.25-1.25 1.25H10V8.5a.75.75 0 0 0-.75-.75zM19.25 5.25a2.75 2.75 0 1 0 0 5.5 2.75 2.75 0 0 0 0-5.5m-1.25 2.75a1.25 1.25 0 1 1 2.5 0 1.25 1.25 0 0 1-2.5 0m1.25 5.25a2.75 2.75 0 1 0 0 5.5 2.75 2.75 0 0 0 0-5.5M18 16a1.25 1.25 0 1 1 2.5 0 1.25 1.25 0 0 1-2.5 0" clipRule="evenodd"/></>)
export const LayoutIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M3.25 5.74a2.49 2.49 0 0 1 2.49-2.49h3.52a2.49 2.49 0 0 1 2.49 2.49v12.52a2.49 2.49 0 0 1-2.49 2.49H5.74a2.49 2.49 0 0 1-2.49-2.49zm2.49-.99a.99.99 0 0 0-.99.99v12.52c0 .547.443.99.99.99h3.52a.99.99 0 0 0 .99-.99V5.74a.99.99 0 0 0-.99-.99zm7.51.99a2.49 2.49 0 0 1 2.49-2.49h2.52a2.49 2.49 0 0 1 2.49 2.49v3.52a2.49 2.49 0 0 1-2.49 2.49h-2.52a2.49 2.49 0 0 1-2.49-2.49zm2.49-.99a.99.99 0 0 0-.99.99v3.52c0 .547.443.99.99.99h2.52a.99.99 0 0 0 .99-.99V5.74a.99.99 0 0 0-.99-.99zm0 8.5a2.49 2.49 0 0 0-2.49 2.49v2.52a2.49 2.49 0 0 0 2.49 2.49h2.52a2.49 2.49 0 0 0 2.49-2.49v-2.52a2.49 2.49 0 0 0-2.49-2.49zm-.99 2.49a.99.99 0 0 1 .99-.99h2.52a.99.99 0 0 1 .99.99v2.52a.99.99 0 0 1-.99.99h-2.52a.99.99 0 0 1-.99-.99z" clipRule="evenodd"/></>)
export const NewPageIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M12 4.75a.75.75 0 0 1 .75.75v5.75h5.75a.75.75 0 0 1 0 1.5h-5.75v5.75a.75.75 0 0 1-1.5 0v-5.75H5.5a.75.75 0 0 1 0-1.5h5.75V5.5a.75.75 0 0 1 .75-.75" clipRule="evenodd"/></>)
export const PageIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M7 3.25A2.75 2.75 0 0 0 4.25 6v12A2.75 2.75 0 0 0 7 20.75h10A2.75 2.75 0 0 0 19.75 18V6A2.75 2.75 0 0 0 17 3.25zM5.75 6c0-.69.56-1.25 1.25-1.25h10c.69 0 1.25.56 1.25 1.25v12c0 .69-.56 1.25-1.25 1.25H7c-.69 0-1.25-.56-1.25-1.25zM9 7.25a.75.75 0 0 0 0 1.5h3.5a.75.75 0 0 0 0-1.5zm-.75 4.25a.75.75 0 0 1 .75-.75h6a.75.75 0 0 1 0 1.5H9a.75.75 0 0 1-.75-.75M9 14.25a.75.75 0 0 0 0 1.5h5a.75.75 0 0 0 0-1.5z" clipRule="evenodd"/></>)
export const DatabaseTableViewIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M3.25 6A2.75 2.75 0 0 1 6 3.25h12A2.75 2.75 0 0 1 20.75 6v12A2.75 2.75 0 0 1 18 20.75H6A2.75 2.75 0 0 1 3.25 18zM6 4.75c-.69 0-1.25.56-1.25 1.25v2.25h14.5V6c0-.69-.56-1.25-1.25-1.25zM4.75 18V9.75h3v9.5H6c-.69 0-1.25-.56-1.25-1.25m4.5 1.25H18c.69 0 1.25-.56 1.25-1.25V9.75h-10z" clipRule="evenodd"/></>)
export const DatabaseKanbanViewIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M5.5 3.75A1.75 1.75 0 0 0 3.75 5.5V18c0 .966.784 1.75 1.75 1.75h4A1.75 1.75 0 0 0 11.25 18V5.5A1.75 1.75 0 0 0 9.5 3.75zM5.25 5.5a.25.25 0 0 1 .25-.25h4a.25.25 0 0 1 .25.25V18a.25.25 0 0 1-.25.25h-4a.25.25 0 0 1-.25-.25zM14.5 3.75a1.75 1.75 0 0 0-1.75 1.75v7c0 .966.784 1.75 1.75 1.75h4a1.75 1.75 0 0 0 1.75-1.75v-7a1.75 1.75 0 0 0-1.75-1.75zm-.25 1.75a.25.25 0 0 1 .25-.25h4a.25.25 0 0 1 .25.25v7a.25.25 0 0 1-.25.25h-4a.25.25 0 0 1-.25-.25z" clipRule="evenodd"/></>)
export const ChartPanelIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M20.483 12.03a.506.506 0 0 0-.514-.53H12.53a.53.53 0 0 1-.531-.531V3.53a.506.506 0 0 0-.53-.514 8.5 8.5 0 1 0 9.013 9.014m-6.359-9.01a.5.5 0 0 0-.53.511v5.844c0 .293.238.531.531.531h5.844a.5.5 0 0 0 .51-.53 6.906 6.906 0 0 0-6.354-6.356" clipRule="evenodd"/></>)
export const DatabaseListViewIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M5 3.25A2.75 2.75 0 0 0 2.25 6v12A2.75 2.75 0 0 0 5 20.75h14A2.75 2.75 0 0 0 21.75 18V6A2.75 2.75 0 0 0 19 3.25zM3.75 6c0-.69.56-1.25 1.25-1.25h2.25v3.5h-3.5zm3.5 3.75h-3.5v3.5h3.5zm1.5 3.5v-3.5h11.5v3.5zm-1.5 1.5h-3.5V18c0 .69.56 1.25 1.25 1.25h2.25zm1.5 4.5v-4.5h11.5V18c0 .69-.56 1.25-1.25 1.25zm0-11v-3.5H19c.69 0 1.25.56 1.25 1.25v2.25z" clipRule="evenodd"/></>)
export const TemplateIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M4.5 7.25A2.25 2.25 0 0 0 2.25 9.5v9a2.25 2.25 0 0 0 2.25 2.25h13.36a2.25 2.25 0 0 0 2.168-1.648l1.667-6a2.25 2.25 0 0 0-1.05-2.556q.105-.508.105-1.046a5.25 5.25 0 0 0-8.586-4.054l-.91-1.874c-.45-.927-1.765-.942-2.236-.026L7.114 7.25zm0 1.5a.75.75 0 0 0-.75.75v4.998l.722-2.6c.146-.524.47-.962.896-1.254l.974-1.894zm-.25 9.55a.75.75 0 0 0 .723.95H17.86a.75.75 0 0 0 .723-.55l1.167-4.202.5-1.797a.746.746 0 0 0-.5-.917.8.8 0 0 0-.223-.034H6.64a.75.75 0 0 0-.723.55l-.393 1.416zm5.874-13.623.22.455.741 1.525.288.593.548 1.128.18.372.73 1.5H7.257l.771-1.5.771-1.5zM18.75 7.63a3.748 3.748 0 0 0-5.904-.78l.194.4.728 1.5.729 1.5h4.677a3.77 3.77 0 0 0-.424-2.62" clipRule="evenodd"/></>)
export const EmbedIcon = I(<><path fill="currentColor" d="M3.25 6A2.75 2.75 0 0 1 6 3.25h2.5a.75.75 0 0 1 0 1.5H6c-.69 0-1.25.56-1.25 1.25v2.5a.75.75 0 0 1-1.5 0zM14.75 4a.75.75 0 0 1 .75-.75H18A2.75 2.75 0 0 1 20.75 6v2.5a.75.75 0 0 1-1.5 0V6c0-.69-.56-1.25-1.25-1.25h-2.5a.75.75 0 0 1-.75-.75M11.884 12.116a1.25 1.25 0 0 0-1.768 0l-.55.55a.75.75 0 0 1-1.06-1.06l.55-.55a2.75 2.75 0 1 1 3.889 3.889l-2 2a2.75 2.75 0 0 1-3.89 0 .75.75 0 1 1 1.061-1.061 1.25 1.25 0 0 0 1.768 0l2-2a1.25 1.25 0 0 0 0-1.768"/><path fill="currentColor" d="M8.884 15.116a1.25 1.25 0 0 0-1.768 0l-2 2a1.25 1.25 0 0 0 1.768 1.768l.55-.55a.75.75 0 1 1 1.061 1.06l-.55.55a2.75 2.75 0 1 1-3.89-3.889l2-2a2.75 2.75 0 0 1 3.89 0 .75.75 0 0 1-1.061 1.061M20 14.75a.75.75 0 0 1 .75.75V18A2.75 2.75 0 0 1 18 20.75h-3a.75.75 0 0 1 0-1.5h3c.69 0 1.25-.56 1.25-1.25v-2.5a.75.75 0 0 1 .75-.75"/></>)
export const NumberIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M11.182 3.272a.75.75 0 0 1 .546.91L10.71 8.25h4.453l1.108-4.432a.75.75 0 0 1 1.456.364L16.71 8.25H20a.75.75 0 0 1 0 1.5h-3.664l-1.125 4.5H18a.75.75 0 1 1 0 1.5h-3.164l-1.108 4.432a.75.75 0 0 1-1.456-.364l1.017-4.068H8.836l-1.108 4.432a.75.75 0 0 1-1.456-.364L7.29 15.75H4a.75.75 0 0 1 0-1.5h3.664l1.125-4.5H6a.75.75 0 0 1 0-1.5h3.164l1.108-4.432a.75.75 0 0 1 .91-.546m-.846 6.478-1.125 4.5h4.453l1.125-4.5z" clipRule="evenodd"/></>)
export const DateTimeIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M8.205 2.787c.393 0 .712.319.712.712v.711h6.166V3.5a.712.712 0 0 1 1.423 0v.711h2.135a2.61 2.61 0 0 1 2.609 2.61v11.384a2.61 2.61 0 0 1-2.609 2.609H5.359a2.61 2.61 0 0 1-2.609-2.61V6.82A2.61 2.61 0 0 1 5.359 4.21h2.135V3.5c0-.393.318-.712.711-.712m6.878 2.846v.712a.712.712 0 0 0 1.423 0v-.712h2.135c.655 0 1.186.531 1.186 1.186v1.66H4.173V6.82c0-.655.531-1.186 1.186-1.186h2.135v.712a.712.712 0 1 0 1.423 0v-.712zm-10.91 4.27h15.654v8.3c0 .656-.531 1.187-1.186 1.187H5.359c-.655 0-1.186-.531-1.186-1.186z" clipRule="evenodd"/></>)
export const SingleSelectIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M3.75 12a8.25 8.25 0 1 1 16.5 0 8.25 8.25 0 0 1-16.5 0M12 2.25c-5.385 0-9.75 4.365-9.75 9.75s4.365 9.75 9.75 9.75 9.75-4.365 9.75-9.75S17.385 2.25 12 2.25m-2.47 8.22a.75.75 0 0 0-1.06 1.06l3 3a.75.75 0 0 0 1.06 0l3-3a.75.75 0 1 0-1.06-1.06L12 12.94z" clipRule="evenodd"/></>)
export const MultiSelectIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M7.53 6.03a.75.75 0 0 0-1.06-1.06l-1.5 1.5-.406-.464a.75.75 0 1 0-1.128.988l.933 1.067a.75.75 0 0 0 1.095.036zm0 5.5a.75.75 0 1 0-1.06-1.06l-1.5 1.5-.406-.464a.75.75 0 0 0-1.128.988l.933 1.066a.75.75 0 0 0 1.095.037zm0 4.44a.75.75 0 0 1 0 1.06l-2.066 2.067a.75.75 0 0 1-1.095-.037l-.933-1.066a.75.75 0 0 1 1.128-.988l.406.463 1.5-1.5a.75.75 0 0 1 1.06 0M10.5 5.25a.75.75 0 0 0 0 1.5h9.6a.75.75 0 0 0 0-1.5zM9.75 12a.75.75 0 0 1 .75-.75h9.6a.75.75 0 0 1 0 1.5h-9.6a.75.75 0 0 1-.75-.75m.75 5.25a.75.75 0 0 0 0 1.5h9.6a.75.75 0 0 0 0-1.5z" clipRule="evenodd"/></>)
export const LinkIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M18.428 5.572a2.806 2.806 0 0 0-3.967 0l-.978.977a.75.75 0 0 1-1.06-1.06l.977-.978a4.305 4.305 0 1 1 6.089 6.089l-3.556 3.556a4.306 4.306 0 0 1-6.089 0 .75.75 0 0 1 1.061-1.061 2.805 2.805 0 0 0 3.968 0l3.555-3.556a2.806 2.806 0 0 0 0-3.967m-5.333 5.333a2.805 2.805 0 0 0-3.968 0l-3.555 3.556a2.806 2.806 0 0 0 3.967 3.967l.98-.979a.75.75 0 0 1 1.06 1.06l-.979.98A4.305 4.305 0 1 1 4.511 13.4l3.556-3.556a4.306 4.306 0 0 1 6.089 0 .75.75 0 0 1-1.061 1.061" clipRule="evenodd"/></>)
export const TodayIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M8.205 2.787c.393 0 .712.319.712.712v.711h6.166V3.5a.712.712 0 0 1 1.423 0v.711h2.135a2.61 2.61 0 0 1 2.609 2.61v11.384a2.61 2.61 0 0 1-2.609 2.609H5.359a2.61 2.61 0 0 1-2.609-2.61V6.82A2.61 2.61 0 0 1 5.359 4.21h2.135V3.5c0-.393.318-.712.711-.712m6.878 2.846v.712a.712.712 0 0 0 1.423 0v-.712h2.135c.655 0 1.186.531 1.186 1.186v1.66H4.173V6.82c0-.655.531-1.186 1.186-1.186h2.135v.712a.712.712 0 1 0 1.423 0v-.712zm4.744 4.27H4.173v8.3c0 .656.531 1.187 1.186 1.187h13.282c.655 0 1.186-.531 1.186-1.186zm-12.57 1.47a.474.474 0 0 0-.475.475v1.423c0 .262.212.474.474.474H8.68a.474.474 0 0 0 .475-.474v-1.424a.474.474 0 0 0-.475-.474zm-.475 4.174c0-.261.212-.474.474-.474H8.68c.262 0 .475.213.475.474v1.424a.474.474 0 0 1-.475.474H7.256a.474.474 0 0 1-.474-.474zm4.459-4.174a.474.474 0 0 0-.474.475v1.423c0 .262.212.474.474.474h1.423a.474.474 0 0 0 .475-.474v-1.424a.474.474 0 0 0-.475-.474zm-.474 4.174c0-.261.212-.474.474-.474h1.423c.262 0 .475.213.475.474v1.424a.474.474 0 0 1-.475.474h-1.423a.474.474 0 0 1-.474-.474zm4.554-4.174a.474.474 0 0 0-.475.475v1.423c0 .262.213.474.474.474h1.424a.474.474 0 0 0 .474-.474v-1.424a.474.474 0 0 0-.474-.474z" clipRule="evenodd"/></>)
export const FolderIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M5 5.25c-.69 0-1.25.56-1.25 1.25V17c0 .69.56 1.25 1.25 1.25h14c.69 0 1.25-.56 1.25-1.25V8.5c0-.69-.56-1.25-1.25-1.25h-6.5a.75.75 0 0 1-.53-.22l-1.415-1.414a1.25 1.25 0 0 0-.883-.366zM2.25 6.5A2.75 2.75 0 0 1 5 3.75h4.672c.729 0 1.428.29 1.944.805l1.195 1.195H19a2.75 2.75 0 0 1 2.75 2.75V17A2.75 2.75 0 0 1 19 19.75H5A2.75 2.75 0 0 1 2.25 17z" clipRule="evenodd"/></>)
export const PlusIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M12 4.5c.46 0 .833.373.833.833v5.834h5.834a.833.833 0 0 1 0 1.666h-5.834v5.834a.833.833 0 0 1-1.666 0v-5.834H5.333a.833.833 0 0 1 0-1.666h5.834V5.333c0-.46.373-.833.833-.833" clipRule="evenodd"/></>)
export const MoreHorizontalIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M4.5 12a1.73 1.73 0 1 0 3.462 0A1.73 1.73 0 0 0 4.5 12m7.5 1.73a1.73 1.73 0 1 1 0-3.46 1.73 1.73 0 0 1 0 3.46m5.77 0a1.73 1.73 0 1 1 0-3.46 1.73 1.73 0 0 1 0 3.46" clipRule="evenodd"/></>)
export const AttachmentIcon = I(<><path fill="currentColor" fillRule="evenodd" d="m12.218 5.608-6.04 6.04a4.65 4.65 0 0 0 0 6.704c1.913 1.864 5.025 1.864 6.939 0l5.89-5.723a.75.75 0 1 1 1.045 1.076l-5.889 5.721c-2.496 2.432-6.536 2.432-9.032 0a6.15 6.15 0 0 1-.004-8.849l6.04-6.04c1.762-1.716 4.61-1.716 6.371 0a4.35 4.35 0 0 1 .004 6.256l-6.04 6.04c-1.027 1-2.683 1-3.71 0a2.55 2.55 0 0 1 0-3.667l6.2-6.037a.75.75 0 0 1 1.046 1.075l-6.199 6.037a1.05 1.05 0 0 0 0 1.518 1.17 1.17 0 0 0 1.613.003l6.04-6.04a2.85 2.85 0 0 0 0-4.11 3.086 3.086 0 0 0-4.275-.004" clipRule="evenodd"/></>)
export const FilterIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M3.75 12a8.25 8.25 0 1 1 16.5 0 8.25 8.25 0 0 1-16.5 0M12 2.25c-5.385 0-9.75 4.365-9.75 9.75s4.365 9.75 9.75 9.75 9.75-4.365 9.75-9.75S17.385 2.25 12 2.25m-4 6.5a.75.75 0 0 0 0 1.5h8a.75.75 0 0 0 0-1.5zm.25 3.75a.75.75 0 0 1 .75-.75h6a.75.75 0 0 1 0 1.5H9a.75.75 0 0 1-.75-.75M11 14.75a.75.75 0 0 0 0 1.5h2a.75.75 0 0 0 0-1.5z" clipRule="evenodd"/></>)
export const BookmarkIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M5 3.25A2.75 2.75 0 0 0 2.25 6v7a.75.75 0 0 0 1.5 0V6c0-.69.56-1.25 1.25-1.25h14c.69 0 1.25.56 1.25 1.25v12c0 .69-.56 1.25-1.25 1.25h-7a.75.75 0 0 0 0 1.5h7A2.75 2.75 0 0 0 21.75 18V6A2.75 2.75 0 0 0 19 3.25zm4.116 9.866a1.25 1.25 0 0 1 1.768 1.768l-2 2a1.25 1.25 0 0 1-1.768 0 .75.75 0 0 0-1.06 1.06 2.75 2.75 0 0 0 3.889 0l2-2a2.75 2.75 0 1 0-3.89-3.889l-.55.55a.75.75 0 1 0 1.061 1.06zm-3 3a1.25 1.25 0 0 1 1.768 0 .75.75 0 0 0 1.06-1.06 2.75 2.75 0 0 0-3.889 0l-2 2a2.75 2.75 0 1 0 3.89 3.889l.55-.551a.75.75 0 0 0-1.06-1.06l-.551.55a1.25 1.25 0 0 1-1.768-1.768z" clipRule="evenodd"/></>)
export const EditIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M18.303 4.498a.85.85 0 0 1 1.2 0c.33.33.33.863 0 1.192l-.43.428-1.196-1.195zm-1.488 1.485 1.197 1.195-7.086 7.072H9.75v-1.216zm3.747-2.547a2.35 2.35 0 0 0-3.318 0L8.47 12.192a.75.75 0 0 0-.22.531V15c0 .414.336.75.75.75h2.236a.75.75 0 0 0 .53-.22l8.796-8.778c.917-.915.917-2.4 0-3.316M4.75 6c0-.69.56-1.25 1.25-1.25h6a.75.75 0 0 0 0-1.5H6A2.75 2.75 0 0 0 3.25 6v12A2.75 2.75 0 0 0 6 20.75h12A2.75 2.75 0 0 0 20.75 18v-6a.75.75 0 0 0-1.5 0v6c0 .69-.56 1.25-1.25 1.25H6c-.69 0-1.25-.56-1.25-1.25z" clipRule="evenodd"/></>)
export const InformationIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M3.75 12a8.25 8.25 0 1 1 16.5 0 8.25 8.25 0 0 1-16.5 0M12 2.25c-5.385 0-9.75 4.365-9.75 9.75s4.365 9.75 9.75 9.75 9.75-4.365 9.75-9.75S17.385 2.25 12 2.25M13 8a1 1 0 1 1-2 0 1 1 0 0 1 2 0m-1 2.75a.75.75 0 0 1 .75.75v5a.75.75 0 0 1-1.5 0v-5a.75.75 0 0 1 .75-.75" clipRule="evenodd"/></>)
export const WarningIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M12 4.75a7.25 7.25 0 1 0 0 14.5 7.25 7.25 0 0 0 0-14.5M3.25 12a8.75 8.75 0 1 1 17.5 0 8.75 8.75 0 0 1-17.5 0M12 7.694a.75.75 0 0 1 .75.75V12a.75.75 0 0 1-1.5 0V8.444a.75.75 0 0 1 .75-.75m-.75 7.862a.75.75 0 0 1 .75-.75h.009a.75.75 0 1 1 0 1.5H12a.75.75 0 0 1-.75-.75" clipRule="evenodd"/></>)
export const PinIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M13.591 3.692a2.75 2.75 0 0 1 3.89 0l2.827 2.828a2.75 2.75 0 0 1 0 3.889l-5.328 5.329.884.884a.75.75 0 0 1-1.06 1.06L11.09 13.97l-4.925 4.924a.75.75 0 0 1-1.06-1.06l4.924-4.925-3.712-3.712a.75.75 0 0 1 1.06-1.06l.884.883zM9.323 10.08l4.596 4.596 5.329-5.329a1.25 1.25 0 0 0 0-1.767l-2.829-2.829a1.25 1.25 0 0 0-1.767 0z" clipRule="evenodd"/></>)
/** 上游名字是 SelectIcon(edgeless 的选择工具)——一枚光标箭头。这里当「可点击」用:按钮块的图标。 */
export const SelectIcon = I(<><path fill="currentColor" fillRule="evenodd" d="M4.012 4.35c-.17-1.5 1.514-2.496 2.748-1.625l13.222 9.336c1.383.976.712 3.15-.98 3.179l-6.661.11a.25.25 0 0 0-.213.127L9.066 20.88c-.836 1.475-3.071 1.019-3.261-.666zm1.883-.4a.25.25 0 0 0-.393.232l1.793 15.863a.25.25 0 0 0 .466.095l3.061-5.403a1.75 1.75 0 0 1 1.494-.887l6.66-.11a.25.25 0 0 0 .141-.454z" clipRule="evenodd"/></>)

/** 「谁发来的」三枚(2026-10-13,收件箱列表行首):取自 lucide,不照例从 @blocksuite/icons 摘 ——
 *  阅读面板头部画的就是 lucide 的这几枚,列表和头部要是同一个字形。尺寸与上面一样跟字号(1em)。 */
const L = (Icon: LucideIcon) => (props: SVGProps<SVGSVGElement>) => <Icon width="1em" height="1em" aria-hidden {...(props as LucideProps)} />
/** H4–H6(走查续六 6.14):@blocksuite/icons 只画到 H3,这三枚用 lucide 的 Heading4/5/6 —— 带级数的「H4」字形,
 *  和 H1–H3 一样一眼看出是第几级(此前是逐档缩小的「H」,分不清)。线宽压到 1.6 贴近上面实心字形的笔画。 */
const LH = (Icon: LucideIcon) => (props: SVGProps<SVGSVGElement>) => <Icon width="1em" height="1em" strokeWidth={1.6} aria-hidden {...(props as LucideProps)} />
export const Heading4Icon = LH(Heading4)
export const Heading5Icon = LH(Heading5)
export const Heading6Icon = LH(Heading6)

/** 蓬洲云的「祥云」(2026-10-23 图标方案 C,路径真源在仓根 docs/ToBeImproved/蓬洲云图标方案_2026-10-23/instrument/icons.cjs)。
 *  这是 ≤16px 用的小号版(没有云尾那道线、云身大一号):标签页、首登卡片都在 16px 上下。18px 的完整版随 Extend 包走(spaces/penzor/icon.svg)。 */
export const PenzorIcon = I(<path d="M3 18.5h13.5a4.25 4.25 0 0 0 0-8.5 4.75 4.75 0 0 0-9.5 0 2.5 2.5 0 0 0 5 0" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />)

/**
 * **插件图标词表** —— 公开契约。插件写 `icon: 'callout-warning'`,宿主查表画出上面那枚 SVG,
 * 于是插件项和内置项在 slash 菜单里是**同一套视觉**,而不是各自塞一个 emoji。
 *
 * 键是**语义名**不是组件名(组件名会随上游 @blocksuite/icons 改,语义名不会)。
 * 词表**只增不改不删**:名字一旦发布,外面的插件就照着写了,改掉等于让别人的插件掉图标。
 * 名字清单同步进 `docs/Function/生态内容制作指南.md`。
 */
export const PLUGIN_ICONS: Record<string, ComponentType<SVGProps<SVGSVGElement>>> = {
  text: TextIcon,
  'heading-1': Heading1Icon,
  'heading-2': Heading2Icon,
  'heading-3': Heading3Icon,
  'heading-4': Heading4Icon,
  'heading-5': Heading5Icon,
  'heading-6': Heading6Icon,
  'bulleted-list': BulletedListIcon,
  'numbered-list': NumberedListIcon,
  todo: CheckBoxCheckLinearIcon,
  'todo-done': CheckBoxCheckSolidIcon,
  quote: QuoteIcon,
  fold: FoldIcon,
  code: CodeBlockIcon,
  table: TableIcon,
  divider: DividerIcon,
  math: TeXIcon,
  'link-page': LinkedPageIcon,
  image: ImageIcon,
  pen: PenIcon,
  mindmap: MindmapIcon,
  layout: LayoutIcon,
  'new-page': NewPageIcon,
  page: PageIcon,
  database: DatabaseTableViewIcon,
  kanban: DatabaseKanbanViewIcon,
  'list-view': DatabaseListViewIcon,
  template: TemplateIcon,
  embed: EmbedIcon,
  number: NumberIcon,
  date: DateTimeIcon,
  'single-select': SingleSelectIcon,
  'multi-select': MultiSelectIcon,
  link: LinkIcon,
  today: TodayIcon,
  folder: FolderIcon,
  plus: PlusIcon,
  more: MoreHorizontalIcon,
  attachment: AttachmentIcon,
  filter: FilterIcon,
  bookmark: BookmarkIcon,
  edit: EditIcon,
  'callout-note': EditIcon,
  info: InformationIcon,
  'callout-info': InformationIcon,
  warning: WarningIcon,
  'callout-warning': WarningIcon,
  pin: PinIcon,
  cursor: SelectIcon,
  button: SelectIcon,
  cloud: L(Cloud),
  workflow: L(Workflow),
  agent: L(Bot),
  // 动作图标(ListAction.icon,2026-10-13):手机上一行的操作是只有图标的圆钮,动作得自己带图标
  mail: L(Mail),
  'mail-open': L(MailOpen),
  archive: L(Archive),
  unarchive: L(ArchiveRestore),
  trash: L(Trash2),
  refresh: L(RefreshCw),
  // 划线条上的工具(ctx.ui.mountSelectionBar 的 tools / 划线动作的 icon,2026-10-13):条上的工具只有图标,得自己带
  highlight: L(Highlighter),
  underline: L(Underline),
  strikethrough: L(Strikethrough),
  annotate: L(StickyNote),
  copy: L(Copy),
  cite: L(TextQuote),
  // 进度类列表的状态(使用指南的章节树,2026-10-17):没做完 / 做完 / 锁住。todo 是块菜单的「待办」图标(自带勾),当不了「没做完」
  circle: L(Circle),
  'circle-check': L(CircleCheck),
  lock: L(Lock),
  // 网盘一类的位置(蓬洲云「我的云盘」,2026-10-18)
  'hard-drive': L(HardDrive),
  // 蓬洲云自己的图标(2026-10-23,它主区视图的标签页用):别的插件别拿它指别的东西
  penzor: PenzorIcon,
  // 看法胶囊窄时只留图标(ctx.ui.setViewModes,2026-10-19;谛听的转写 / 笔记 / 纪要)
  'audio-lines': L(AudioLines),
  'notebook-pen': L(NotebookPen),
  // 设置页的分组面板(ctx.ui.mountSettingsPage 的 group.icon,2026-10-17):账号、额度、积分、通知这类设置页要的那几枚
  bell: L(Bell),
  gauge: L(Gauge),
  coins: L(Coins),
  clock: L(Clock),
  gift: L(Gift),
  tent: L(Tent),
  user: L(User),
  shield: L(Shield),
  package: L(Package),
  activity: L(Activity),
  message: L(MessageSquare),
  plug: L(Plug),
  'list-checks': L(ListChecks),
  // 一张词表(走查续八 8.17,2026-10-26):space.json 的 icon 认的那 30 个名字并进来,Space / 列表 / 菜单 / 设置 / 视图标签 /
  // ctx.ui.icon 从此同一份名字。同名的(folder / image / code / mail / cloud)Space 那边照旧画它自己那枚 lucide,别处画这里的。
  bot: L(Bot),
  inbox: L(Inbox),
  'notebook-text': L(NotebookText),
  'book-open': L(BookOpen),
  'graduation-cap': L(GraduationCap),
  briefcase: L(Briefcase),
  'calendar-days': L(CalendarDays),
  hash: L(Hash),
  users: L(Users),
  'at-sign': L(AtSign),
  'square-user': L(SquareUser),
  reply: L(Reply),
  ellipsis: L(Ellipsis),
  'message-circle': L(MessageCircle),
  'folder-open': L(FolderOpen),
  'file-text': L(FileText),
  star: L(Star),
  heart: L(Heart),
  home: L(Home),
  target: L(Target),
  zap: L(Zap),
  globe: L(Globe),
  music: L(Music),
  video: L(Video),
  terminal: L(Terminal),
  'layout-grid': L(LayoutGrid),
  sparkles: L(Sparkles),
  boxes: L(Boxes),
  'list-tree': L(ListTree),
  'list-todo': L(ListTodo),
  server: L(Server),
  'server-cog': L(ServerCog),
  // 插件按钮 / 菜单常用的几枚(8.16 菜单图标、8.17 插件自己的按钮):以前插件只能手抄 lucide 路径
  pencil: L(Pencil),
  'trash-2': L(Trash2),
  download: L(Download),
  upload: L(Upload),
  search: L(Search),
  check: L(Check),
  x: L(X),
  settings: L(Settings),
  'external-link': L(ExternalLink),
  // 剪贴板、设备与播放控制(2026-12-24)
  clipboard: L(Clipboard),
  'clipboard-paste': L(ClipboardPaste),
  smartphone: L(Smartphone),
  tablet: L(Tablet),
  laptop: L(Laptop),
  monitor: L(Monitor),
  layers: L(Layers),
  palette: L(Palette),
  play: L(Play),
  pause: L(Pause),
  scissors: L(Scissors),
  // 工具岛(ctx.ui.mountToolIsland,2026-11-04):PDF 批注 / 白板一类视图的工具,lucide 原名。highlight / annotate 是旧名,并存
  hand: L(Hand),
  'mouse-pointer-2': L(MousePointer2),
  highlighter: L(Highlighter),
  'sticky-note': L(StickyNote),
  type: L(Type),
  shapes: L(Shapes),
  'pen-line': L(PenLine),
  eraser: L(Eraser),
  // 划线条(2026-11-21):翻译、朗读(宿主自己那两枚和翻译插件同一个图)
  languages: L(Languages),
  volume: L(Volume2),
}

/** 词表键的形状。**未命中词表但长成这样**的字符串 = 插件在叫一个本宿主还不认识的名字。 */
const VOCAB_SHAPED = /^[a-z0-9-]+$/

/**
 * 插件的 `icon` 字段 → 可渲染节点。**三分流**:
 *   1. 命中词表          → 画 SVG
 *   2. 未命中,但长得像词表键(`[a-z0-9-]`)→ 兜底(调用方给的那个)
 *   3. 未命中,且不是词表键的形状(emoji / `✎` / `·`)→ 原样当字形
 *
 * 分支 3 的兼容是**刻意**的:词表键全是 `[a-z0-9-]`,emoji 永远命不中,于是已发布的老插件
 * 一行不改照跑(只是仍旧显示它自己的字形)。新插件写名字就能对齐视觉。
 *
 * 分支 2 是**版本偏斜的唯一出口**:插件没法探测宿主词表里有什么,一旦某版往词表里加了新键
 * (比如 `'bilibili'`),装在老宿主上就会把「bilibili」这几个**字**画进行首。宁可退兜底图标,
 * 也不许把键名当文案显示 —— 这也正是 plugins/types.ts 对 `ListItem.icon` 写明的契约。
 */
export function resolveIcon(icon: string | undefined, fallback: ReactNode = null): ReactNode {
  // 值是插件给的:不是字符串一律当没给(一个对象画进 JSX 会让 React 抛错,连带宿主那棵子树进错误边界);
  // 只认词表自己的键 —— 'constructor' 这类继承来的名字查出来是个函数,当组件渲染同样会崩。
  if (typeof icon !== 'string' || !icon) return fallback
  const Icon = Object.prototype.hasOwnProperty.call(PLUGIN_ICONS, icon) ? PLUGIN_ICONS[icon] : undefined
  if (Icon) return <Icon />
  return VOCAB_SHAPED.test(icon) ? fallback : icon
}
