// macOS 系统桌面小组件 0 号探针:只读快照 + 三条数据通道各显示一行结果,点整张卡走 widgetURL。
// 不是产品代码;构建见 build.sh,结论见 docs/ToBeImproved/小组件大小与桌面方案_2026-11-15/probe-macos.md
import WidgetKit
import SwiftUI
import Foundation

struct Snap: Codable { var lines: [String]; var updatedAt: String }

struct ChannelResult { let name: String; let ok: Bool; let detail: String }

func readSnap(_ url: URL?) -> (Snap?, String) {
  guard let url else { return (nil, "无路径") }
  do {
    let d = try Data(contentsOf: url)
    return (try JSONDecoder().decode(Snap.self, from: d), "ok")
  } catch { return (nil, (error as NSError).localizedDescription.prefix(40).description) }
}

func realHome() -> String {
  if let pw = getpwuid(getuid()), let dir = pw.pointee.pw_dir { return String(cString: dir) }
  return NSHomeDirectory()
}

struct Entry: TimelineEntry {
  let date: Date
  let snap: Snap?
  let channels: [ChannelResult]
}

func probe() -> Entry {
  let info = Bundle.main.infoDictionary ?? [:]
  let group = info["ProbeAppGroup"] as? String ?? ""
  var out: [ChannelResult] = []
  var best: Snap? = nil
  // ① 扩展自己的容器(沙盒内 NSHomeDirectory = ~/Library/Containers/<扩展 id>/Data)
  let own = URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("widget-snapshot.json")
  let (s1, e1) = readSnap(own); out.append(.init(name: "自身容器", ok: s1 != nil, detail: e1)); best = best ?? s1
  // ② App Group 容器
  let gurl = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.appendingPathComponent("widget-snapshot.json")
  let (s2, e2) = readSnap(gurl); out.append(.init(name: "AppGroup", ok: s2 != nil, detail: gurl == nil ? "containerURL=nil" : e2)); best = best ?? s2
  // ③ 沙盒临时例外:只读主目录相对路径
  let hurl = URL(fileURLWithPath: realHome()).appendingPathComponent("Library/Application Support/ForsionWidgetProbe/widget-snapshot.json")
  let (s3, e3) = readSnap(hurl); out.append(.init(name: "主目录例外", ok: s3 != nil, detail: e3)); best = best ?? s3
  NSLog("[ForsionWidgetProbe] home=%@ group=%@ own=%@ group=%@ homeExc=%@", NSHomeDirectory(), group, e1, gurl == nil ? "nil" : e2, e3)
  return Entry(date: Date(), snap: best, channels: out)
}

struct Provider: TimelineProvider {
  func placeholder(in context: Context) -> Entry { Entry(date: Date(), snap: Snap(lines: ["Forsion"], updatedAt: "-"), channels: []) }
  func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) { completion(probe()) }
  func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
    completion(Timeline(entries: [probe()], policy: .after(Date().addingTimeInterval(300))))
  }
}

struct ProbeView: View {
  let e: Entry
  @Environment(\.widgetFamily) var family
  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      if family == .systemMedium {
        Link("↗ forsion://widget/probe-demo(交给已装的 Forsion)", destination: URL(string: "forsion://widget/probe-demo")!).font(.caption2)
      }
      Text("Forsion 探针").font(.headline)
      ForEach(Array((e.snap?.lines ?? ["(没读到快照)"]).prefix(3).enumerated()), id: \.offset) { _, l in
        Text(l).font(.caption).lineLimit(1)
      }
      Text("更新于 \(e.snap?.updatedAt ?? "-")").font(.caption2).foregroundStyle(.secondary)
      ForEach(Array(e.channels.enumerated()), id: \.offset) { _, c in
        Text("\(c.ok ? "✓" : "✗") \(c.name) \(c.ok ? "" : c.detail)").font(.system(size: 9)).lineLimit(1)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .containerBackground(.fill.tertiary, for: .widget)
    .widgetURL(URL(string: (Bundle.main.infoDictionary?["ProbeTapURL"] as? String) ?? "forsion://widget/probe"))
  }
}

struct ProbeWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "ForsionWidgetProbe", provider: Provider()) { ProbeView(e: $0) }
      .configurationDisplayName("Forsion 探针")
      .description("0 号探针:只读快照")
      .supportedFamilies([.systemSmall, .systemMedium])
  }
}

@main
struct ProbeBundle: WidgetBundle { var body: some Widget { ProbeWidget() } }
