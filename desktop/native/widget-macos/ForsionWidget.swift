// macOS 系统桌面小组件(WidgetKit 扩展)。打包见 desktop/build/widget-macos.cjs(swiftc 直编,入口 _NSExtensionMain)。
// 只读主进程写下的快照 widget-snapshot.json = {widgetId?, title?, lines: [String], updatedAt: ISO8601}:
// 先读 App Group 容器(Developer ID 包由助手 forsion-widget-helper 写),读不到退回扩展自身容器
// (未沙盒的主进程直接写 ~/Library/Containers/<扩展 id>/Data/,ad-hoc 包走这条)。
import WidgetKit
import SwiftUI
import Foundation

let snapshotFile = "widget-snapshot.json"

struct Snap: Codable {
  var widgetId: String?
  var title: String?
  var lines: [String]
  var updatedAt: String?
}

func decodeSnap(_ url: URL?) -> Snap? {
  guard let url, let data = try? Data(contentsOf: url) else { return nil }
  return try? JSONDecoder().decode(Snap.self, from: data)
}

/// group 与自身容器两份都读,取 updatedAt 新的那份:某次助手失败时 group 里留着旧的,ad-hoc 包只有自身容器那份。
func loadSnap() -> Snap? {
  let group = Bundle.main.object(forInfoDictionaryKey: "ForsionAppGroup") as? String ?? ""
  let fromGroup = group.isEmpty ? nil
    : decodeSnap(FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.appendingPathComponent(snapshotFile))
  // 沙盒内 NSHomeDirectory() = ~/Library/Containers/<扩展 id>/Data
  let fromOwn = decodeSnap(URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent(snapshotFile))
  guard let a = fromGroup else { return fromOwn }
  guard let b = fromOwn else { return a }
  let ta = parseDate(a.updatedAt) ?? .distantPast
  let tb = parseDate(b.updatedAt) ?? .distantPast
  return tb > ta ? b : a
}

func parseDate(_ s: String?) -> Date? {
  guard let s else { return nil }
  let f = ISO8601DateFormatter()
  f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  if let d = f.date(from: s) { return d }
  f.formatOptions = [.withInternetDateTime]
  return f.date(from: s)
}

let zh = (Locale.preferredLanguages.first ?? "").hasPrefix("zh")

/// 超 6 小时写「N 小时前」;否则写时刻。没有时间 → nil(不显示)。
func ageText(_ updated: Date?, now: Date) -> String? {
  guard let updated else { return nil }
  let hours = Int(now.timeIntervalSince(updated) / 3600)
  if hours >= 6 {
    if hours >= 48 { let d = hours / 24; return zh ? "\(d) 天前" : "\(d)d ago" }
    return zh ? "\(hours) 小时前" : "\(hours)h ago"
  }
  let f = DateFormatter()
  f.dateFormat = "HH:mm"
  return f.string(from: updated)
}

/// 点卡片的落点:forsion://widget/<编码后的 id>(主页卡 id 形如 plugin:<插件>/<卡>,斜杠编码成 %2F 留在一段里);
/// 没有 id(或形态不对)就 forsion://widget/
func tapURL(_ snap: Snap?) -> URL {
  var allowed = CharacterSet.alphanumerics
  allowed.insert(charactersIn: "-_")
  if let id = snap?.widgetId, !id.isEmpty, id.count <= 128,
     id.range(of: "^[A-Za-z0-9_:-]+(/[A-Za-z0-9_:-]+)?$", options: .regularExpression) != nil,
     let enc = id.addingPercentEncoding(withAllowedCharacters: allowed),
     let u = URL(string: "forsion://widget/\(enc)") {
    return u
  }
  return URL(string: "forsion://widget/")!
}

struct Entry: TimelineEntry {
  let date: Date
  let snap: Snap?
}

struct Provider: TimelineProvider {
  func placeholder(in context: Context) -> Entry { Entry(date: Date(), snap: Snap(title: "Forsion", lines: ["—"], updatedAt: nil)) }
  // 小组件库(编辑小组件)里的预览不读真快照:不把待办标题摆进系统面板
  func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
    completion(context.isPreview ? placeholder(in: context) : Entry(date: Date(), snap: loadSnap()))
  }
  func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
    // 主进程写完会 reloadAllTimelines;这里每 30 分钟自刷一次,只为让「N 小时前」走字
    completion(Timeline(entries: [Entry(date: Date(), snap: loadSnap())], policy: .after(Date().addingTimeInterval(1800))))
  }
}

struct ForsionWidgetView: View {
  let entry: Entry
  @Environment(\.widgetFamily) var family
  var maxLines: Int { family == .systemSmall ? 3 : family == .systemMedium ? 4 : 10 }
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(entry.snap?.title?.isEmpty == false ? entry.snap!.title! : "Forsion").font(.headline).lineLimit(1)
      if let snap = entry.snap, !snap.lines.isEmpty {
        ForEach(Array(snap.lines.prefix(maxLines).enumerated()), id: \.offset) { _, line in
          Text(line).font(.caption).lineLimit(1)
        }
        Spacer(minLength: 0)
        if let age = ageText(parseDate(snap.updatedAt), now: entry.date) {
          Text(age).font(.caption2).foregroundStyle(.secondary)
        }
      } else {
        Spacer(minLength: 0)
        Text(zh ? "打开 Forsion 后更新" : "Open Forsion to update").font(.caption).foregroundStyle(.secondary)
        Spacer(minLength: 0)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .containerBackground(.fill.tertiary, for: .widget)
    .widgetURL(tapURL(entry.snap))
  }
}

struct ForsionWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "ForsionWidget", provider: Provider()) { ForsionWidgetView(entry: $0) }
      .configurationDisplayName("Forsion")
      .description(zh ? "在桌面上看 Forsion 主页小组件的最新内容" : "See the latest from your Forsion home widgets")
      .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
  }
}

@main
struct ForsionWidgetBundle: WidgetBundle { var body: some Widget { ForsionWidget() } }
