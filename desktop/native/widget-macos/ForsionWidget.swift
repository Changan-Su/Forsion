// macOS 系统桌面小组件(WidgetKit 扩展)。打包见 desktop/build/widget-macos.cjs(swiftc 直编 + App Intents 元数据,入口 _NSExtensionMain)。
// 每个放在桌面上的实例在「编辑小组件」里选「显示 / Show」哪张(WidgetShared.swift 的 ShowWidgetIntent;没选过 = 今日待办)。
// 读主进程写下的 widget-snapshots.json(按组件键分开的数据脸,v2)与 widget-catalog.json(选单);还没有 v2 文件时
// 今日待办退回读旧的 widget-snapshot.json = {widgetId?, title?, lines, updatedAt}。
// 每份都是 App Group 容器(Developer ID 包由助手写)与扩展自身容器(ad-hoc 包由主进程写)各一份,取 updatedAt 新的。
// 颜色只用系统色 / 强调色;读不到快照显示上一份或「打开 Forsion」,不留空白。
import WidgetKit
import SwiftUI
import AppIntents
import Foundation

let legacyFile = "widget-snapshot.json"
/// 这版扩展认得的版式及版本(宿主 desktop/frontend/src/amadeus/plugins/widgetData.ts 的 WIDGET_LAYOUT_VERSIONS 同步;只加不改)。
let knownLayouts: [String: Int] = ["list": 1, "stat": 1, "progress": 1, "item": 1]

struct Snap: Codable {
  var widgetId: String?
  var title: String?
  var lines: [String]
  var updatedAt: String?
}

struct Row: Codable { var title: String; var time: String?; var meta: String?; var tone: String?; var done: Bool?; var url: String? }
struct Item: Codable {
  var layout: String
  var layoutVersion: Int?
  var title: String?
  var updatedAt: String?
  var `private`: Bool?
  var count: Int?
  var url: String?
  var rows: [Row]?
  var footer: String?
  var empty: String?
  var value: String?
  var unit: String?
  var label: String?
  var delta: String?
  var tone: String?
  var done: Double?
  var total: Double?
  var meta: String?
  var head: String?
  var text: String?
  var source: String?
  var time: String?
}
struct Snaps: Codable { var v: Int?; var updatedAt: String?; var items: [String: Item] }

nonisolated(unsafe) var lastSnaps: Snaps?

func loadLegacy() -> Snap? {
  loadNewest(Snap.self, file: legacyFile, group: extensionGroup(), own: ownDir(), stamp: { $0.updatedAt })
}
func loadSnaps() -> Snaps? {
  loadNewest(Snaps.self, file: snapshotsFile, group: extensionGroup(), own: ownDir(), stamp: { $0.updatedAt })
}

struct L10n {
  let zh: Bool
  var openForsion: String { zh ? "打开 Forsion" : "Open Forsion" }
  var openToUpdate: String { zh ? "打开 Forsion 后更新" : "Open Forsion to update" }
  var updateForsion: String { zh ? "更新 Forsion 后显示" : "Update Forsion to show this" }
  func count(_ n: Int) -> String { zh ? "\(n) 条" : (n == 1 ? "1 item" : "\(n) items") }
  func hoursAgo(_ h: Int) -> String { zh ? "\(h) 小时前" : "\(h)h ago" }
}

/// 超过 6 小时才写「N 小时前」;不到 6 小时 / 没有时间 → nil(不写)。
func staleText(_ updated: Date?, now: Date, _ t: L10n) -> String? {
  guard let updated else { return nil }
  let hours = Int(now.timeIntervalSince(updated) / 3600)
  return hours >= 6 ? t.hoursAgo(hours) : nil
}

/// 组件键的形态(主进程 desktopWidget.ts 的 ITEM_KEY_RE 同口径)。
let keyPattern = "^([A-Za-z0-9_:-]+(/[A-Za-z0-9_:-]+)?|pw:[a-z0-9][a-z0-9-]{0,63}/[a-z0-9][a-z0-9-]{0,47}~[A-Za-z0-9_-]*)$"

/// 点卡片的落点:forsion://widget/<编码后的组件键>(斜杠编码成 %2F 留在一段里);形态不对就 forsion://widget/(只回主页)。
func tapURL(_ key: String?) -> URL {
  var allowed = CharacterSet.alphanumerics
  allowed.insert(charactersIn: "-_~")
  if let key, !key.isEmpty, key.count <= 1600,
     key.range(of: keyPattern, options: .regularExpression) != nil,
     let enc = key.addingPercentEncoding(withAllowedCharacters: allowed),
     let u = URL(string: "forsion://widget/\(enc)") {
    return u
  }
  return URL(string: "forsion://widget/")!
}
func forsionURL(_ s: String?) -> URL? {
  guard let s, s.lowercased().hasPrefix("forsion://"), s.count <= 512 else { return nil }
  return URL(string: s)
}

struct Entry: TimelineEntry {
  let date: Date
  let key: String
  /// 这张的快照(v2);没有就 nil
  let item: Item?
  /// 只有今日待办在还没有 v2 文件时用:旧快照
  let legacy: Snap?
  /// 清单读得到且里面已经没有这张(插件停用)→ 显示最后一份 + 「打开 Forsion」
  let orphan: Bool
  let name: String?
  let zh: Bool
}

@available(macOS 14.0, *)
func makeEntry(_ key: String, date: Date) -> Entry {
  let cat = loadCatalog()
  // 这一次读不到(正被改名替换、磁盘忙)→ 用这个进程里上一次读到的,不闪回「打开 Forsion」
  let snaps = loadSnaps() ?? lastSnaps
  if snaps != nil { lastSnaps = snaps }
  let item = snaps?.items[key]
  let legacy = item == nil && key == tasksKey ? loadLegacy() : nil
  let builtin = key.hasPrefix("builtin:")
  let orphan = cat != nil && !builtin && cat?.name(for: key) == nil
  let zh = uiZh(cat)
  return Entry(date: date, key: key, item: item, legacy: legacy, orphan: orphan, name: cat?.name(for: key) ?? builtinName(key, zh: zh), zh: zh)
}

@available(macOS 14.0, *)
struct Provider: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> Entry {
    Entry(date: Date(), key: tasksKey, item: Item(layout: "list", title: "Forsion", rows: [Row(title: "—")]), legacy: nil, orphan: false, name: nil, zh: uiZh(nil))
  }
  // 小组件库(编辑小组件)里的预览不读真快照:不把待办标题摆进系统面板
  func snapshot(for configuration: ShowWidgetIntent, in context: Context) async -> Entry {
    context.isPreview ? placeholder(in: context) : makeEntry(choiceKey(configuration), date: Date())
  }
  func timeline(for configuration: ShowWidgetIntent, in context: Context) async -> Timeline<Entry> {
    // 主进程写完会 reloadAllTimelines;这里每 30 分钟自刷一次,只为让「N 小时前」走字
    Timeline(entries: [makeEntry(choiceKey(configuration), date: Date())], policy: .after(Date().addingTimeInterval(1800)))
  }
}

func toneColor(_ tone: String?) -> Color {
  switch tone {
  case "accent": return .accentColor
  case "warn": return .red
  default: return .secondary
  }
}

struct ForsionWidgetView: View {
  let entry: Entry
  @Environment(\.widgetFamily) var family
  var t: L10n { L10n(zh: entry.zh) }
  /// 各档最多几行:Small 3、Medium 4、Large(含 extraLarge)8
  var maxRows: Int { family == .systemSmall ? 3 : family == .systemMedium ? 4 : 8 }
  var textLines: Int { family == .systemSmall ? 2 : family == .systemMedium ? 3 : 8 }

  var title: String {
    if let s = entry.item?.title, !s.isEmpty { return s }
    if let s = entry.legacy?.title, !s.isEmpty { return s }
    return entry.name ?? "Forsion"
  }
  var updated: Date? { parseDate(entry.item?.updatedAt ?? entry.legacy?.updatedAt) }

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(alignment: .firstTextBaseline) {
        Text(title).font(.headline).lineLimit(1)
        Spacer(minLength: 4)
        if let stale = staleText(updated, now: entry.date, t) {
          Text(stale).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
        }
      }
      content
      Spacer(minLength: 0)
      if entry.orphan {
        Text(t.openForsion).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .containerBackground(.fill.tertiary, for: .widget)
    .widgetURL(tapURL(entry.key))
  }

  @ViewBuilder var content: some View {
    if let item = entry.item {
      if item.private == true {
        if let n = item.count { Text(t.count(n)).font(.title3).foregroundStyle(.secondary) }
      } else if let known = knownLayouts[item.layout], (item.layoutVersion ?? 1) <= known {
        layoutView(item)
      } else {
        // 认不出的版式 / 更高的版本:不报错、不当成空
        message(t.updateForsion)
      }
    } else if let legacy = entry.legacy, !legacy.lines.isEmpty {
      ForEach(Array(legacy.lines.prefix(maxRows).enumerated()), id: \.offset) { _, line in
        Text(line).font(.caption).lineLimit(1)
      }
    } else {
      message(entry.key == tasksKey && entry.legacy != nil ? t.openToUpdate : t.openForsion)
    }
  }

  func message(_ s: String) -> some View {
    Text(s).font(.caption).foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
  }

  @ViewBuilder func layoutView(_ item: Item) -> some View {
    switch item.layout {
    case "list": listView(item)
    case "stat": statView(item)
    case "progress": progressView(item)
    default: itemView(item)
    }
  }

  @ViewBuilder func listView(_ item: Item) -> some View {
    let rows = item.rows ?? []
    if rows.isEmpty {
      Text(item.empty ?? "—").font(.caption).foregroundStyle(.secondary).lineLimit(2)
    } else {
      ForEach(Array(rows.prefix(maxRows).enumerated()), id: \.offset) { _, row in
        rowView(row)
      }
      if let footer = item.footer, family != .systemSmall {
        Text(footer).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
      }
    }
  }

  @ViewBuilder func rowView(_ row: Row) -> some View {
    let line = HStack(spacing: 4) {
      if let done = row.done {
        Image(systemName: done ? "checkmark.circle.fill" : "circle").font(.caption2).foregroundStyle(done ? Color.accentColor : .secondary)
      }
      if let time = row.time, family != .systemSmall {
        Text(time).font(.caption2.monospacedDigit()).foregroundStyle(.secondary).lineLimit(1)
      }
      Text(row.title).font(.caption).lineLimit(1).strikethrough(row.done == true)
      Spacer(minLength: 2)
      if let meta = row.meta, family != .systemSmall {
        Text(meta).font(.caption2).foregroundStyle(toneColor(row.tone)).lineLimit(1)
      }
    }
    // 小号只能整张点一处;中、大号的行带 forsion:// 时单独点进去
    if family != .systemSmall, let u = forsionURL(row.url) { Link(destination: u) { line } } else { line }
  }

  @ViewBuilder func statView(_ item: Item) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 2) {
      Text(item.value ?? "—").font(.system(size: family == .systemSmall ? 32 : 40, weight: .semibold).monospacedDigit())
        .foregroundStyle(item.tone == "accent" ? Color.accentColor : item.tone == "warn" ? Color.red : Color.primary)
        .lineLimit(1).minimumScaleFactor(0.5)
      if let unit = item.unit { Text(unit).font(.callout).foregroundStyle(.secondary) }
    }
    if let label = item.label { Text(label).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
    if let delta = item.delta { Text(delta).font(.caption2).foregroundStyle(.secondary).lineLimit(1) }
  }

  @ViewBuilder func progressView(_ item: Item) -> some View {
    let total = max(item.total ?? 0, 0)
    let done = min(max(item.done ?? 0, 0), total)
    if let label = item.label { Text(label).font(.caption).lineLimit(2) }
    ProgressView(value: total > 0 ? done : 0, total: total > 0 ? total : 1).tint(.accentColor)
    HStack {
      Text("\(fmt(item.done ?? 0)) / \(fmt(item.total ?? 0))").font(.caption2.monospacedDigit()).foregroundStyle(.secondary)
      Spacer(minLength: 2)
      if let meta = item.meta, family != .systemSmall { Text(meta).font(.caption2).foregroundStyle(.secondary).lineLimit(1) }
    }
  }

  func fmt(_ n: Double) -> String { n == n.rounded() ? String(Int(n)) : String(format: "%.1f", n) }

  /// 单条(帖子 / 笔记):系统桌面上不画缩略图
  @ViewBuilder func itemView(_ item: Item) -> some View {
    if let head = item.head { Text(head).font(.subheadline.weight(.semibold)).lineLimit(2) }
    if let text = item.text { Text(text).font(.caption).foregroundStyle(.secondary).lineLimit(textLines) }
    let meta = [item.source, item.time].compactMap { $0 }.joined(separator: " · ")
    if !meta.isEmpty { Text(meta).font(.caption2).foregroundStyle(.secondary).lineLimit(1) }
  }
}

@available(macOS 14.0, *)
struct ForsionWidget: Widget {
  var body: some WidgetConfiguration {
    // kind 不改:#1500 起就放在桌面上的实例升级后还是这一个,没选过 = 今日待办
    AppIntentConfiguration(kind: "ForsionWidget", intent: ShowWidgetIntent.self, provider: Provider()) { ForsionWidgetView(entry: $0) }
      .configurationDisplayName("Forsion")
      .description(uiZh(nil) ? "在桌面上看 Forsion 的小组件,在「编辑小组件」里选显示哪张" : "See a Forsion widget on your desktop; pick which one in Edit Widget")
      .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .systemExtraLarge])
  }
}

@main
struct ForsionWidgetBundle: WidgetBundle { var body: some Widget { ForsionWidget() } }
