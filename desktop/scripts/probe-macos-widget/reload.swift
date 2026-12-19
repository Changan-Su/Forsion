// 主应用(Electron)没法直接调 WidgetCenter / containerURL:包里带这个小助手(签宿主同一份 app group entitlements)。
// 用法:widget-reload [<app group id> <快照 JSON>] —— 先试着把快照写进 App Group 容器,再刷新时间线。
import WidgetKit
import Foundation
let args = CommandLine.arguments
if args.count >= 3 {
  if let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: args[1]) {
    do { try args[2].write(to: url.appendingPathComponent("widget-snapshot.json"), atomically: true, encoding: .utf8); print("group write ok \(url.path)") }
    catch { print("group write FAIL \(url.path) \(error.localizedDescription)") }
  } else { print("group containerURL=nil") }
}
WidgetCenter.shared.reloadAllTimelines()
print("reloadAllTimelines called")
RunLoop.main.run(until: Date().addingTimeInterval(1))
