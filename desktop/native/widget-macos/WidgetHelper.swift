// 主进程(Electron)调不到 WidgetCenter / containerURL:包里带这个小助手(Contents/MacOS/forsion-widget-helper),
// 签名带 application-groups entitlement(desktop/build/widget-macos.cjs)。和扩展共用 WidgetShared.swift(认得同一个配置意图)。
//   forsion-widget-helper write                  从 stdin 读旧快照 JSON(≤64 KB、须是 {lines: [String], ...}),原子写进 App Group 的 widget-snapshot.json
//   forsion-widget-helper write snapshots        同上,v2 各组件快照({v:2, items:{...}},≤256 KB)→ widget-snapshots.json
//   forsion-widget-helper write catalog          同上,选单清单({groups:[...]},≤256 KB)→ widget-catalog.json
//                                                group 取自同包扩展的 Info.plist,不收调用方给的;成功退出 0
//   forsion-widget-helper reload                 WidgetCenter.reloadAllTimelines()
//   forsion-widget-helper placed                 桌面上放着的每个实例 → stdout [{"key": 组件键, "family": "s"|"m"|"l"}];
//                                                没放 = [];读不到(系统拒绝 / 超时 / 低于 macOS 14)退出 1,不打 []
// ad-hoc 签名的包写 group 会被拒(退出 1),主进程退回直接写扩展自身容器。
import WidgetKit
import Foundation

func fail(_ msg: String) -> Never {
  FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
  exit(1)
}

struct LegacyShape: Decodable { let lines: [String]; let title: String?; let widgetId: String?; let updatedAt: String? }
struct SnapshotsShape: Decodable { let v: Int; let items: [String: ItemShape]; let updatedAt: String? }
struct ItemShape: Decodable { let layout: String }
struct CatalogShape: Decodable { let groups: [CatalogGroup] }

func writeGroup(file: String, limit: Int, valid: (Data) -> Bool) -> Never {
  // group 只认同一个包里扩展 Info.plist 写的那个(Contents/MacOS/<助手> → Contents/PlugIns/ForsionWidget.appex)
  let exe = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
  let appexInfo = exe.deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("PlugIns/ForsionWidget.appex/Contents/Info.plist")
  guard let info = NSDictionary(contentsOf: appexInfo), let group = info["ForsionAppGroup"] as? String, !group.isEmpty else {
    fail("no ForsionAppGroup in \(appexInfo.path)")
  }
  let data = FileHandle.standardInput.readData(ofLength: limit + 1)
  guard data.count <= limit else { fail("snapshot too large") }
  // 只放扩展读得懂的形状;别的一律拒(不拿 {} 顶掉好快照)
  guard valid(data) else { fail("bad \(file) json") }
  guard let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { fail("containerURL=nil") }
  do {
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    // atomic:先写临时文件再改名 —— 写失败旧文件原样留着
    try data.write(to: dir.appendingPathComponent(file), options: .atomic)
    print("ok")
    exit(0)
  } catch {
    fail("group write failed: \(error.localizedDescription)")
  }
}

func familyCode(_ f: WidgetFamily) -> String? {
  switch f {
  case .systemSmall: return "s"
  case .systemMedium: return "m"
  case .systemLarge, .systemExtraLarge: return "l"
  default: return nil
  }
}

@available(macOS 14.0, *)
func placed() -> Never {
  var result: Result<[WidgetInfo], Error>?
  WidgetCenter.shared.getCurrentConfigurations { result = $0 }
  let deadline = Date().addingTimeInterval(4)
  while result == nil && Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
  guard let result else { fail("currentConfigurations timed out") }
  let infos: [WidgetInfo]
  switch result {
  case .success(let v): infos = v
  case .failure(let e): fail("currentConfigurations failed: \(e.localizedDescription)")
  }
  var out: [[String: String]] = []
  for info in infos where info.kind == "ForsionWidget" {
    guard let family = familyCode(info.family) else { continue }
    // 没选过 / 解不开 = 今日待办(扩展那边同样按缺省显示它)
    out.append(["key": choiceKey(info.widgetConfigurationIntent(of: ShowWidgetIntent.self)), "family": family])
  }
  guard let json = try? JSONSerialization.data(withJSONObject: out), let text = String(data: json, encoding: .utf8) else { fail("encode failed") }
  print(text)
  exit(0)
}

@main
struct WidgetHelper {
  static func main() {
    let args = CommandLine.arguments
    guard args.count >= 2 else { fail("usage: forsion-widget-helper write [snapshots|catalog] | reload | placed") }
    switch args[1] {
    case "write":
      switch args.count >= 3 ? args[2] : "legacy" {
      case "legacy":
        writeGroup(file: "widget-snapshot.json", limit: 65_536) { (try? JSONDecoder().decode(LegacyShape.self, from: $0)) != nil }
      case "snapshots":
        writeGroup(file: snapshotsFile, limit: 262_144) { (try? JSONDecoder().decode(SnapshotsShape.self, from: $0))?.v == 2 }
      case "catalog":
        writeGroup(file: catalogFile, limit: 262_144) { (try? JSONDecoder().decode(CatalogShape.self, from: $0)) != nil }
      default:
        fail("unknown write target \(args[2])")
      }
    case "reload":
      WidgetCenter.shared.reloadAllTimelines()
      // reloadAllTimelines 是异步投递给 chronod 的,立刻退出偶尔投不出去
      RunLoop.main.run(until: Date().addingTimeInterval(0.5))
      print("ok")
    case "placed":
      if #available(macOS 14.0, *) { placed() } else { fail("placed needs macOS 14") }
    default:
      fail("unknown command \(args[1])")
    }
  }
}
