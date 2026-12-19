// 主进程(Electron)调不到 WidgetCenter / containerURL:包里带这个小助手(Contents/MacOS/forsion-widget-helper),
// 签名带 application-groups entitlement(desktop/build/widget-macos.cjs)。
//   forsion-widget-helper write                  从 stdin 读快照 JSON(≤64 KB、须是 {lines: [String], ...}),
//                                                原子写进 App Group 容器;group 取自同包扩展的 Info.plist,不收调用方给的;成功退出 0
//   forsion-widget-helper reload                 WidgetCenter.reloadAllTimelines()
// ad-hoc 签名的包写 group 会被拒(退出 1),主进程退回直接写扩展自身容器。
import WidgetKit
import Foundation

func fail(_ msg: String) -> Never {
  FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
  exit(1)
}

let args = CommandLine.arguments
guard args.count >= 2 else { fail("usage: forsion-widget-helper write | reload") }
switch args[1] {
case "write":
  // group 只认同一个包里扩展 Info.plist 写的那个(Contents/MacOS/<助手> → Contents/PlugIns/ForsionWidget.appex)
  let exe = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
  let appexInfo = exe.deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("PlugIns/ForsionWidget.appex/Contents/Info.plist")
  guard let info = NSDictionary(contentsOf: appexInfo), let group = info["ForsionAppGroup"] as? String, !group.isEmpty else {
    fail("no ForsionAppGroup in \(appexInfo.path)")
  }
  let data = FileHandle.standardInput.readData(ofLength: 65_537)
  guard data.count <= 65_536 else { fail("snapshot too large") }
  // 只放扩展读得懂的:{lines: [String], title?, widgetId?, updatedAt?};别的形状一律拒(不拿 {} 顶掉好快照)
  struct Snap: Decodable { let lines: [String]; let title: String?; let widgetId: String?; let updatedAt: String? }
  guard (try? JSONDecoder().decode(Snap.self, from: data)) != nil else { fail("bad snapshot json") }
  guard let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { fail("containerURL=nil") }
  do {
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    // atomic:先写临时文件再改名 —— 写失败旧快照原样留着
    try data.write(to: dir.appendingPathComponent("widget-snapshot.json"), options: .atomic)
    print("ok")
  } catch {
    fail("group write failed: \(error.localizedDescription)")
  }
case "reload":
  WidgetCenter.shared.reloadAllTimelines()
  // reloadAllTimelines 是异步投递给 chronod 的,立刻退出偶尔投不出去
  RunLoop.main.run(until: Date().addingTimeInterval(0.5))
  print("ok")
default:
  fail("unknown command \(args[1])")
}
